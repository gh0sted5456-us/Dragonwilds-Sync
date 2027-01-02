//! Server access security: client device fingerprint bans (IP, computer name, region, MAC)
//! and broadcast/join IP & region blacklist/whitelist enforcement.
use crate::{db::Database, AppResult, AppState};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    net::IpAddr,
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};
use tauri::State;

const POLICY_SETTING: &str = "server-access-policy-v1";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerBanEntry {
    pub id: String,
    pub fingerprint_hash: String,
    pub profile_id: String,
    pub ip: String,
    pub computer_name: String,
    pub mac_hash: String,
    pub region: String,
    pub reason: String,
    pub banned_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ClientAccessRecord {
    pub ip: String,
    pub region: String,
    pub computer_name: String,
    pub mac_hash: String,
    pub profile_id: String,
    pub fingerprint_hash: String,
    pub last_seen: String,
    pub blocked: bool,
    pub block_reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ServerAccessPolicy {
    pub broadcast_mode: String, // "open" | "blacklist" | "whitelist"
    pub blocked_regions: Vec<String>,
    pub allowed_regions: Vec<String>,
    pub blocked_ips: Vec<String>,
    pub allowed_ips: Vec<String>,
    pub bans: Vec<ServerBanEntry>,
}

impl Default for ServerAccessPolicy {
    fn default() -> Self {
        Self {
            broadcast_mode: "open".into(),
            blocked_regions: Vec::new(),
            allowed_regions: Vec::new(),
            blocked_ips: Vec::new(),
            allowed_ips: Vec::new(),
            bans: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSecuritySnapshot {
    pub policy: ServerAccessPolicy,
    pub recent_clients: Vec<ClientAccessRecord>,
}

static RECENT_CLIENTS: Mutex<Vec<(ClientAccessRecord, Instant)>> = Mutex::new(Vec::new());
static CACHED_POLICY: RwLock<Option<Arc<ServerAccessPolicy>>> = RwLock::new(None);
const RECENT_CLIENT_DEDUP_WINDOW: Duration = Duration::from_secs(5);

pub fn load_policy(db: &Database) -> ServerAccessPolicy {
    load_policy_cached(db).as_ref().clone()
}

fn load_policy_cached(db: &Database) -> Arc<ServerAccessPolicy> {
    if let Ok(guard) = CACHED_POLICY.read() {
        if let Some(ref policy) = *guard {
            return Arc::clone(policy);
        }
    }
    let fresh = Arc::new(
        db.get_setting(POLICY_SETTING)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<ServerAccessPolicy>(&raw).ok())
            .unwrap_or_default(),
    );
    if let Ok(mut guard) = CACHED_POLICY.write() {
        *guard = Some(Arc::clone(&fresh));
    }
    fresh
}

pub fn save_policy(db: &Database, policy: &ServerAccessPolicy) -> AppResult<()> {
    let json = serde_json::to_string(policy)?;
    db.set_setting(POLICY_SETTING, &json)?;
    if let Ok(mut guard) = CACHED_POLICY.write() {
        *guard = Some(Arc::new(policy.clone()));
    }
    Ok(())
}

fn ip_matches(ip: &str, rule: &str) -> bool {
    let r = rule.trim();
    if r.is_empty() {
        return false;
    }
    if r.ends_with('*') {
        return ip.starts_with(r.trim_end_matches('*'));
    }
    if r.ends_with('.') || r.ends_with(':') {
        return ip.starts_with(r);
    }
    ip.eq_ignore_ascii_case(r)
}

fn region_matches(region: &str, list: &[String]) -> bool {
    let r = region.trim();
    if r.is_empty() {
        return false;
    }
    list.iter().any(|item| item.trim().eq_ignore_ascii_case(r))
}

#[derive(Debug, Clone, Default)]
pub struct IncomingClientMeta {
    pub ip: String,
    pub region: String,
    pub computer_name: String,
    pub mac_hash: String,
    pub profile_id: String,
    pub fingerprint_hash: String,
}

/// Evaluates both IP/region broadcast access policy and per-device fingerprint bans.
/// Returns `Ok(())` if allowed, or `Err(reason)` if blocked.
pub fn check_client_access(db: &Database, meta: &IncomingClientMeta, record_log: bool) -> Result<(), String> {
    // 1. Always allow loopback immediately before touching locks or policy.
    let is_loopback = meta
        .ip
        .parse::<IpAddr>()
        .map(|a| a.is_loopback())
        .unwrap_or(false);
    if is_loopback {
        return Ok(());
    }

    let policy = load_policy_cached(db);
    let block_reason = evaluate_policy(&policy, meta);

    if record_log {
        let now = Instant::now();
        if let Ok(mut list) = RECENT_CLIENTS.lock() {
            let blocked = block_reason.is_some();
            if let Some((first, seen_at)) = list.first_mut() {
                if first.ip == meta.ip
                    && first.fingerprint_hash == meta.fingerprint_hash
                    && first.computer_name == meta.computer_name
                    && first.blocked == blocked
                    && now.duration_since(*seen_at) < RECENT_CLIENT_DEDUP_WINDOW
                {
                    first.last_seen = Utc::now().to_rfc3339();
                    *seen_at = now;
                    return match block_reason {
                        Some(reason) => Err(reason),
                        None => Ok(()),
                    };
                }
            }
            list.retain(|(c, _)| {
                !(c.ip == meta.ip
                    && c.fingerprint_hash == meta.fingerprint_hash
                    && c.computer_name == meta.computer_name)
            });
            list.insert(
                0,
                (
                    ClientAccessRecord {
                        ip: meta.ip.clone(),
                        region: meta.region.clone(),
                        computer_name: meta.computer_name.clone(),
                        mac_hash: meta.mac_hash.clone(),
                        profile_id: meta.profile_id.clone(),
                        fingerprint_hash: meta.fingerprint_hash.clone(),
                        last_seen: Utc::now().to_rfc3339(),
                        blocked,
                        block_reason: block_reason.clone().unwrap_or_default(),
                    },
                    now,
                ),
            );
            list.truncate(50);
        }
    }

    match block_reason {
        Some(reason) => Err(reason),
        None => Ok(()),
    }
}

fn evaluate_policy(policy: &ServerAccessPolicy, meta: &IncomingClientMeta) -> Option<String> {
    // Explicit bans (fingerprint, profile ID, IP, computer name, MAC hash).
    for ban in &policy.bans {
        let hit = (!ban.fingerprint_hash.is_empty()
            && !meta.fingerprint_hash.is_empty()
            && ban.fingerprint_hash.eq_ignore_ascii_case(&meta.fingerprint_hash))
            || (!ban.profile_id.is_empty()
                && !meta.profile_id.is_empty()
                && ban.profile_id.eq_ignore_ascii_case(&meta.profile_id))
            || (!ban.ip.is_empty() && ip_matches(&meta.ip, &ban.ip))
            || (!ban.computer_name.is_empty()
                && !meta.computer_name.is_empty()
                && ban.computer_name.eq_ignore_ascii_case(&meta.computer_name))
            || (!ban.mac_hash.is_empty()
                && !meta.mac_hash.is_empty()
                && ban.mac_hash.eq_ignore_ascii_case(&meta.mac_hash));
        if hit {
            return Some(if ban.reason.is_empty() {
                "Banned by server fingerprint rule".into()
            } else {
                format!("Banned: {}", ban.reason)
            });
        }
    }

    // IP / Region Blacklist or Whitelist mode.
    match policy.broadcast_mode.as_str() {
        "blacklist" => {
            if policy.blocked_ips.iter().any(|r| ip_matches(&meta.ip, r)) {
                return Some(format!("IP {} is blacklisted", meta.ip));
            } else if region_matches(&meta.region, &policy.blocked_regions) {
                return Some(format!("Region {} is blacklisted", meta.region));
            }
        }
        "whitelist" => {
            let ip_ok = !policy.allowed_ips.is_empty()
                && policy.allowed_ips.iter().any(|r| ip_matches(&meta.ip, r));
            let reg_ok = !policy.allowed_regions.is_empty()
                && region_matches(&meta.region, &policy.allowed_regions);
            if !ip_ok && !reg_ok {
                return Some("Not on server IP/region whitelist".into());
            }
        }
        _ => {}
    }

    None
}

#[tauri::command]
pub async fn get_server_security(state: State<'_, AppState>) -> AppResult<ServerSecuritySnapshot> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let policy = load_policy(&db);
        let recent_clients = RECENT_CLIENTS
            .lock()
            .map(|v| v.iter().map(|(r, _)| r.clone()).collect())
            .unwrap_or_default();
        Ok(ServerSecuritySnapshot {
            policy,
            recent_clients,
        })
    })
    .await
    .map_err(|e| crate::AppError::Other(format!("Security lookup failed: {e}")))?
}

#[tauri::command]
pub async fn save_server_security_policy(
    state: State<'_, AppState>,
    policy: ServerAccessPolicy,
) -> AppResult<ServerSecuritySnapshot> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        save_policy(&db, &policy)?;
        let recent_clients = RECENT_CLIENTS
            .lock()
            .map(|v| v.iter().map(|(r, _)| r.clone()).collect())
            .unwrap_or_default();
        Ok(ServerSecuritySnapshot {
            policy,
            recent_clients,
        })
    })
    .await
    .map_err(|e| crate::AppError::Other(format!("Saving security policy failed: {e}")))?
}

#[tauri::command]
pub async fn ban_server_client(
    state: State<'_, AppState>,
    mut entry: ServerBanEntry,
) -> AppResult<ServerSecuritySnapshot> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let mut policy = load_policy(&db);
        if entry.id.trim().is_empty() {
            entry.id = uuid::Uuid::new_v4().to_string();
        }
        if entry.banned_at.trim().is_empty() {
            entry.banned_at = Utc::now().to_rfc3339();
        }
        policy.bans.insert(0, entry);
        save_policy(&db, &policy)?;
        let recent_clients = RECENT_CLIENTS
            .lock()
            .map(|v| v.iter().map(|(r, _)| r.clone()).collect())
            .unwrap_or_default();
        Ok(ServerSecuritySnapshot {
            policy,
            recent_clients,
        })
    })
    .await
    .map_err(|e| crate::AppError::Other(format!("Banning client failed: {e}")))?
}

#[tauri::command]
pub async fn unban_server_client(
    state: State<'_, AppState>,
    ban_id: String,
) -> AppResult<ServerSecuritySnapshot> {
    let db = Arc::clone(&state.db);
    tokio::task::spawn_blocking(move || {
        let mut policy = load_policy(&db);
        policy.bans.retain(|b| b.id != ban_id);
        save_policy(&db, &policy)?;
        let recent_clients = RECENT_CLIENTS
            .lock()
            .map(|v| v.iter().map(|(r, _)| r.clone()).collect())
            .unwrap_or_default();
        Ok(ServerSecuritySnapshot {
            policy,
            recent_clients,
        })
    })
    .await
    .map_err(|e| crate::AppError::Other(format!("Unbanning client failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_bans_blacklist_and_whitelist_rules() {
        let mut policy = ServerAccessPolicy::default();
        policy.bans.push(ServerBanEntry {
            id: "ban-1".into(),
            ip: "203.0.113.".into(),
            reason: "Griefing".into(),
            ..Default::default()
        });
        let banned = IncomingClientMeta {
            ip: "203.0.113.42".into(),
            region: "US".into(),
            ..Default::default()
        };
        assert!(evaluate_policy(&policy, &banned).unwrap().contains("Griefing"));

        policy.broadcast_mode = "whitelist".into();
        policy.allowed_regions = vec!["US".into()];
        let allowed = IncomingClientMeta {
            ip: "198.51.100.10".into(),
            region: "us".into(),
            ..Default::default()
        };
        assert_eq!(evaluate_policy(&policy, &allowed), None);
        let denied = IncomingClientMeta {
            ip: "198.51.100.11".into(),
            region: "FR".into(),
            ..Default::default()
        };
        assert!(evaluate_policy(&policy, &denied).is_some());
    }
}
