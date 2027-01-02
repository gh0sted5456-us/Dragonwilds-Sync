//! Encrypted Sync Profile vault, LAN profile sharing, key-protected export/import,
//! removable USB Profile Key reader/writer/formatter, and machine fingerprinting.
use crate::{AppError, AppResult, AppState};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305, XNonce,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tauri::State;
use uuid::Uuid;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static CACHED_REGION: OnceLock<String> = OnceLock::new();
static CACHED_MAC_HASH: OnceLock<String> = OnceLock::new();
static CACHED_VAULT_KEY: Mutex<Option<(PathBuf, [u8; 32])>> = Mutex::new(None);

const VAULT_FILE: &str = "sync-profile.enc";
const VAULT_MAGIC: &[u8; 8] = b"RSDWPR01";
const KEY_MAGIC: &[u8; 8] = b"RSDWKY01";
const USB_KEY_DIR: &str = "RSDW-KEY";
const USB_KEY_FILE: &str = "profile.rsdwkey";
const USB_BACKUP_DIR: &str = "backup";
const USB_BACKUP_MANIFEST: &str = "backup-manifest.json";
const BACKUP_FREE_HEADROOM_BYTES: u64 = 50 * 1024 * 1024;
const KDF_ROUNDS: u32 = 80_000;

fn bad(msg: impl Into<String>) -> AppError {
    AppError::Other(msg.into())
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct LinkedAccount {
    pub provider: String, // "nexus" | "curseforge" | "discord" | "github" | custom
    pub label: String,
    pub username: String,
    pub api_key_or_token: String,
    pub website_url: String,
    pub notes: String,
    pub linked_at: String,
}

const CROSS_STORE_LINKS_FILE: &str = "cross_store_links.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CrossStoreLinkRecord {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub nexus_mod_id: Option<i64>,
    #[serde(default)]
    pub nexus_url: Option<String>,
    #[serde(default)]
    pub curseforge_mod_id: Option<i64>,
    #[serde(default)]
    pub curseforge_url: Option<String>,
    #[serde(default)]
    pub github_repo: Option<String>,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncProfileData {
    pub profile_id: String,
    pub display_name: String,
    pub created_at: String,
    pub updated_at: String,
    pub accounts: Vec<LinkedAccount>,
    pub lan_share_enabled: bool,
    pub lan_share_path: String,
    pub last_synced_at: Option<String>,
    pub backup_locations: Vec<String>,
    #[serde(default)]
    pub cross_store_links: Vec<CrossStoreLinkRecord>,
}

impl Default for SyncProfileData {
    fn default() -> Self {
        let now = Utc::now().to_rfc3339();
        Self {
            profile_id: Uuid::new_v4().to_string(),
            display_name: default_computer_name(),
            created_at: now.clone(),
            updated_at: now,
            accounts: Vec::new(),
            lan_share_enabled: false,
            lan_share_path: String::new(),
            last_synced_at: None,
            backup_locations: Vec::new(),
            cross_store_links: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineFingerprint {
    pub profile_id: String,
    pub computer_name: String,
    pub region: String,
    pub local_ip: String,
    pub mac_hash: String,
    pub fingerprint_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AiChatPreferences {
    pub active_provider: String,
    pub models: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PortableAppSettings {
    pub active_platform: Option<String>,
    pub sync_port: Option<u16>,
    pub lan_discovery_enabled: Option<bool>,
    pub auto_backup_saves_on_switch: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProfileSummary {
    pub profile_id: String,
    pub display_name: String,
    pub created_at: String,
    pub updated_at: String,
    pub accounts: Vec<LinkedAccountView>,
    pub lan_share_enabled: bool,
    pub lan_share_path: String,
    pub last_synced_at: Option<String>,
    pub encrypted_on_disk: bool,
    pub fingerprint: MachineFingerprint,
    pub configured_ai_providers: Vec<String>,
    pub ai_chat_count: usize,
    pub ai_shared_file_count: usize,
    #[serde(default)]
    pub cross_store_link_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported_ai_preferences: Option<AiChatPreferences>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedAccountView {
    pub provider: String,
    pub label: String,
    pub username: String,
    pub has_secret: bool,
    pub secret_preview: String,
    pub website_url: String,
    pub notes: String,
    pub linked_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct UsbBackupSummary {
    pub version: u32,
    pub created_at: String,
    pub source_pc: String,
    pub platform: String,
    pub has_mods: bool,
    pub has_game_settings: bool,
    pub has_saves: bool,
    pub mod_count: usize,
    pub mod_file_count: usize,
    pub settings_file_count: usize,
    pub save_file_count: usize,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct UsbBackupOptions {
    pub include_mods: bool,
    pub include_game_settings: bool,
    pub include_saves: bool,
}

impl UsbBackupOptions {
    fn any_enabled(&self) -> bool {
        self.include_mods || self.include_game_settings || self.include_saves
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbWriteResult {
    pub key_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_summary: Option<UsbBackupSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsbRestoreResult {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<SyncProfileSummary>,
    pub restored_mods: usize,
    pub restored_mod_files: usize,
    pub restored_settings_files: usize,
    pub restored_save_files: usize,
    pub total_bytes: u64,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbDriveInfo {
    pub root_path: String,
    pub label: String,
    pub file_system: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub has_profile_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_summary: Option<UsbBackupSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupLocationInfo {
    pub path: String,
    pub label: String,
    pub exists: bool,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub has_profile_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_summary: Option<UsbBackupSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportPayload {
    version: u32,
    exported_at: String,
    profile_id: String,
    display_name: String,
    include_credentials: bool,
    accounts: Vec<LinkedAccount>,
    nexus_api_key: Option<String>,
    curseforge_api_key: Option<String>,
    #[serde(default)]
    ai_provider_keys: HashMap<String, String>,
    #[serde(default)]
    ai_preferences: Option<AiChatPreferences>,
    #[serde(default)]
    ai_sessions: Vec<crate::crash_assistant::chat::SavedChatSession>,
    #[serde(default)]
    ai_shared_notes: Vec<crate::crash_assistant::chat::SharedNoteBackup>,
    #[serde(default)]
    portable_settings: Option<PortableAppSettings>,
    #[serde(default)]
    cross_store_links: Vec<CrossStoreLinkRecord>,
    manifests: Vec<serde_json::Value>,
}

fn default_computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Sync-PC".into())
}

pub fn detect_os_region() -> String {
    CACHED_REGION
        .get_or_init(detect_os_region_uncached)
        .clone()
}

fn detect_os_region_uncached() -> String {
    for var in ["LC_ALL", "LANG", "LC_MESSAGES"] {
        if let Ok(val) = std::env::var(var) {
            if let Some(code) = extract_region_code(&val) {
                return code;
            }
        }
    }
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok(geo) = hkcu.open_subkey("Control Panel\\International\\Geo") {
            if let Ok(name) = geo.get_value::<String, _>("Name") {
                let t = name.trim();
                if t.len() == 2 && t.chars().all(|c| c.is_ascii_alphabetic()) {
                    return t.to_ascii_uppercase();
                }
            }
        }
        if let Ok(intl) = hkcu.open_subkey("Control Panel\\International") {
            if let Ok(locale) = intl.get_value::<String, _>("LocaleName") {
                if let Some(code) = extract_region_code(&locale) {
                    return code;
                }
            }
        }
    }
    "UNKNOWN".into()
}

fn extract_region_code(locale: &str) -> Option<String> {
    let clean = locale.split('.').next().unwrap_or(locale);
    let (_, region) = clean.split_once('_').or_else(|| clean.split_once('-'))?;
    let r = region.trim();
    if r.len() == 2 && r.chars().all(|c| c.is_ascii_alphabetic()) {
        Some(r.to_ascii_uppercase())
    } else {
        None
    }
}

fn detect_local_ip() -> String {
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if !iface.is_loopback() {
                if let std::net::IpAddr::V4(v4) = iface.ip() {
                    if !v4.is_link_local() {
                        return v4.to_string();
                    }
                }
            }
        }
    }
    "127.0.0.1".into()
}

fn detect_primary_mac_hash() -> String {
    CACHED_MAC_HASH
        .get_or_init(detect_primary_mac_hash_uncached)
        .clone()
}

fn detect_primary_mac_hash_uncached() -> String {
    let mut raw_mac = String::new();
    #[cfg(windows)]
    {
        if let Ok(out) = std::process::Command::new("getmac")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines() {
                    let first = line.split(',').next().unwrap_or("").trim().trim_matches('"');
                    if first.len() == 17 && first.contains('-') && first != "00-00-00-00-00-00" {
                        raw_mac = first.to_ascii_uppercase();
                        break;
                    }
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(entries) = fs::read_dir("/sys/class/net") {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name == "lo" {
                    continue;
                }
                if let Ok(addr) = fs::read_to_string(entry.path().join("address")) {
                    let t = addr.trim().to_ascii_uppercase();
                    if t.len() == 17 && t != "00:00:00:00:00:00" {
                        raw_mac = t;
                        break;
                    }
                }
            }
        }
    }
    let mut hasher = Sha256::new();
    hasher.update(b"rsdw-mac-v1:");
    hasher.update(raw_mac.as_bytes());
    hex::encode(hasher.finalize())[..24].to_string()
}

pub fn compute_machine_fingerprint(data_dir: &Path) -> MachineFingerprint {
    let profile_id = load_profile_internal(data_dir)
        .map(|p| p.profile_id)
        .unwrap_or_else(|_| "uninitialized".into());
    let computer_name = default_computer_name();
    let region = detect_os_region();
    let local_ip = detect_local_ip();
    let mac_hash = detect_primary_mac_hash();
    let mut h = Sha256::new();
    h.update(b"rsdw-fp-v1:");
    h.update(computer_name.to_ascii_lowercase().as_bytes());
    h.update(b"|");
    h.update(mac_hash.as_bytes());
    h.update(b"|");
    h.update(region.as_bytes());
    let fingerprint_hash = hex::encode(h.finalize())[..32].to_string();
    MachineFingerprint {
        profile_id,
        computer_name,
        region,
        local_ip,
        mac_hash,
        fingerprint_hash,
    }
}

fn rand_bytes<const N: usize>() -> AppResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|_| bad("System CSPRNG unavailable."))?;
    Ok(buf)
}

fn derive_passphrase_key(passphrase: &str, salt: &[u8; 16]) -> [u8; 32] {
    let mut acc = [0u8; 32];
    let mut h = Sha256::new();
    h.update(b"rsdw-profile-kdf-v1:");
    h.update(salt);
    h.update(passphrase.as_bytes());
    acc.copy_from_slice(&h.finalize());
    for i in 0..KDF_ROUNDS {
        let mut r = Sha256::new();
        r.update(acc);
        r.update(salt);
        r.update(i.to_le_bytes());
        acc.copy_from_slice(&r.finalize());
    }
    acc
}

fn vault_keyring_entry(data_dir: &Path) -> AppResult<keyring::Entry> {
    let mut h = Sha256::new();
    h.update(data_dir.to_string_lossy().as_bytes());
    let id = hex::encode(h.finalize());
    keyring::Entry::new("dragonwilds-sync-profile-vault", &id[..24])
        .map_err(|_| bad("OS credential store unavailable for Sync Profile vault."))
}

fn get_or_create_vault_key(data_dir: &Path) -> AppResult<[u8; 32]> {
    if let Ok(guard) = CACHED_VAULT_KEY.lock() {
        if let Some((ref dir, key)) = *guard {
            if dir == data_dir {
                return Ok(key);
            }
        }
    }
    let entry = vault_keyring_entry(data_dir)?;
    let key = if let Ok(existing) = entry.get_password() {
        if let Ok(bytes) = B64.decode(existing.trim()) {
            if let Ok(arr) = <[u8; 32]>::try_from(bytes) {
                arr
            } else {
                let fresh = rand_bytes::<32>()?;
                entry
                    .set_password(&B64.encode(fresh))
                    .map_err(|_| bad("Could not save Sync Profile master key in OS credential store."))?;
                fresh
            }
        } else {
            let fresh = rand_bytes::<32>()?;
            entry
                .set_password(&B64.encode(fresh))
                .map_err(|_| bad("Could not save Sync Profile master key in OS credential store."))?;
            fresh
        }
    } else {
        let fresh = rand_bytes::<32>()?;
        entry
            .set_password(&B64.encode(fresh))
            .map_err(|_| bad("Could not save Sync Profile master key in OS credential store."))?;
        fresh
    };
    if let Ok(mut guard) = CACHED_VAULT_KEY.lock() {
        *guard = Some((data_dir.to_path_buf(), key));
    }
    Ok(key)
}

fn seal_with_key(magic: &[u8; 8], key: &[u8; 32], aad: &[u8], plaintext: &[u8]) -> AppResult<Vec<u8>> {
    let nonce = rand_bytes::<24>()?;
    let cipher = XChaCha20Poly1305::new(key.into());
    let ct = cipher
        .encrypt(
            &XNonce::from(nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| bad("Encryption failed."))?;
    let mut out = Vec::with_capacity(8 + 24 + ct.len());
    out.extend_from_slice(magic);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

fn unseal_with_key(expected_magic: &[u8; 8], key: &[u8; 32], aad: &[u8], blob: &[u8]) -> AppResult<Vec<u8>> {
    if blob.len() < 8 + 24 + 16 || &blob[..8] != expected_magic {
        return Err(bad("Invalid or corrupted encrypted profile file."));
    }
    let nonce: [u8; 24] = blob[8..32].try_into().unwrap();
    let cipher = XChaCha20Poly1305::new(key.into());
    cipher
        .decrypt(
            &XNonce::from(nonce),
            Payload {
                msg: &blob[32..],
                aad,
            },
        )
        .map_err(|_| bad("Wrong key or damaged encrypted profile."))
}

fn seal_with_passphrase(passphrase: &str, plaintext: &[u8]) -> AppResult<Vec<u8>> {
    if passphrase.trim().len() < 4 {
        return Err(bad("Choose a profile key / passphrase of at least 4 characters."));
    }
    let salt = rand_bytes::<16>()?;
    let key = derive_passphrase_key(passphrase.trim(), &salt);
    let inner = seal_with_key(KEY_MAGIC, &key, &salt, plaintext)?;
    let mut out = Vec::with_capacity(16 + inner.len());
    out.extend_from_slice(&salt);
    out.extend_from_slice(&inner);
    Ok(out)
}

fn unseal_with_passphrase(passphrase: &str, blob: &[u8]) -> AppResult<Vec<u8>> {
    if blob.len() < 16 + 8 + 24 + 16 {
        return Err(bad("Not a valid encrypted RSDW profile or USB key file."));
    }
    let salt: [u8; 16] = blob[..16].try_into().unwrap();
    let key = derive_passphrase_key(passphrase.trim(), &salt);
    unseal_with_key(KEY_MAGIC, &key, &salt, &blob[16..])
}

fn load_profile_internal(data_dir: &Path) -> AppResult<SyncProfileData> {
    let path = data_dir.join(VAULT_FILE);
    if !path.is_file() {
        return Ok(SyncProfileData::default());
    }
    let key = get_or_create_vault_key(data_dir)?;
    let raw = fs::read(&path)?;
    let plain = unseal_with_key(VAULT_MAGIC, &key, b"rsdw-sync-profile-vault", &raw)?;
    serde_json::from_slice(&plain).map_err(|e| bad(format!("Profile JSON invalid: {e}")))
}

fn save_profile_internal(data_dir: &Path, mut profile: SyncProfileData) -> AppResult<SyncProfileData> {
    profile.updated_at = Utc::now().to_rfc3339();
    let key = get_or_create_vault_key(data_dir)?;
    let plain = serde_json::to_vec(&profile)?;
    let sealed = seal_with_key(VAULT_MAGIC, &key, b"rsdw-sync-profile-vault", &plain)?;
    let path = data_dir.join(VAULT_FILE);
    let tmp = data_dir.join(format!("{VAULT_FILE}.tmp"));
    fs::write(&tmp, sealed)?;
    fs::rename(&tmp, &path)?;
    Ok(profile)
}

fn mask_secret(s: &str) -> String {
    let t = s.trim();
    if t.is_empty() {
        return String::new();
    }
    if t.len() <= 6 {
        return "••••••".into();
    }
    format!("{}••••{}", &t[..3], &t[t.len() - 3..])
}

fn to_summary(
    data_dir: &Path,
    p: &SyncProfileData,
    imported_ai_preferences: Option<AiChatPreferences>,
) -> SyncProfileSummary {
    let (ai_chat_count, ai_shared_file_count) =
        crate::crash_assistant::chat::ai_migration_counts(data_dir);
    SyncProfileSummary {
        profile_id: p.profile_id.clone(),
        display_name: p.display_name.clone(),
        created_at: p.created_at.clone(),
        updated_at: p.updated_at.clone(),
        accounts: p
            .accounts
            .iter()
            .map(|a| LinkedAccountView {
                provider: a.provider.clone(),
                label: a.label.clone(),
                username: a.username.clone(),
                has_secret: !a.api_key_or_token.trim().is_empty(),
                secret_preview: mask_secret(&a.api_key_or_token),
                website_url: a.website_url.clone(),
                notes: a.notes.clone(),
                linked_at: a.linked_at.clone(),
            })
            .collect(),
        lan_share_enabled: p.lan_share_enabled,
        lan_share_path: p.lan_share_path.clone(),
        last_synced_at: p.last_synced_at.clone(),
        encrypted_on_disk: data_dir.join(VAULT_FILE).is_file(),
        fingerprint: compute_machine_fingerprint(data_dir),
        configured_ai_providers: crate::crash_assistant::configured_ai_providers(),
        ai_chat_count,
        ai_shared_file_count,
        cross_store_link_count: load_cross_store_links_from_disk(data_dir).len(),
        imported_ai_preferences,
    }
}

fn normalize_cf_url_key(url: Option<&str>) -> Option<String> {
    let s = url?.trim().to_ascii_lowercase();
    if s.is_empty() {
        return None;
    }
    let stripped = s
        .strip_prefix("https://")
        .or_else(|| s.strip_prefix("http://"))
        .unwrap_or(&s);
    let stripped = stripped.strip_prefix("www.").unwrap_or(stripped);
    let base = stripped.split(['?', '#']).next().unwrap_or(stripped).trim_end_matches('/');
    (!base.is_empty()).then(|| base.to_string())
}

fn sanitize_cross_store_links(raw: Vec<CrossStoreLinkRecord>) -> Vec<CrossStoreLinkRecord> {
    let mut out: Vec<CrossStoreLinkRecord> = Vec::new();
    for mut item in raw {
        item.id = item.id.trim().to_string();
        item.label = item.label.trim().to_string();
        if item.label.is_empty() {
            item.label = "Linked Mod".into();
        }
        item.nexus_mod_id = item.nexus_mod_id.filter(|&id| id > 0);
        item.nexus_url = item
            .nexus_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                item.nexus_mod_id
                    .map(|id| format!("https://www.nexusmods.com/runescapedragonwilds/mods/{id}"))
            });
        item.curseforge_mod_id = item.curseforge_mod_id.filter(|&id| id != 0).map(i64::abs);
        item.curseforge_url = item
            .curseforge_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        item.github_repo = item
            .github_repo
            .map(|s| s.trim().trim_end_matches(".git").to_string())
            .filter(|s| !s.is_empty());

        let count = [
            item.nexus_mod_id.is_some() || item.nexus_url.is_some(),
            item.curseforge_mod_id.is_some() || item.curseforge_url.is_some(),
            item.github_repo.is_some(),
        ]
        .into_iter()
        .filter(|&v| v)
        .count();
        if count < 2 {
            continue;
        }
        if item.id.is_empty() {
            item.id = format!(
                "link-{}",
                item.nexus_mod_id
                    .or(item.curseforge_mod_id)
                    .unwrap_or_else(|| Utc::now().timestamp_millis())
            );
        }
        let item_cf_key = normalize_cf_url_key(item.curseforge_url.as_deref());
        if let Some(existing) = out.iter_mut().find(|e| {
            (e.nexus_mod_id.is_some() && e.nexus_mod_id == item.nexus_mod_id)
                || (e.curseforge_mod_id.is_some() && e.curseforge_mod_id == item.curseforge_mod_id)
                || (item_cf_key.is_some()
                    && normalize_cf_url_key(e.curseforge_url.as_deref()) == item_cf_key)
                || (e.github_repo.is_some()
                    && item
                        .github_repo
                        .as_deref()
                        .zip(e.github_repo.as_deref())
                        .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b)))
        }) {
            if item.updated_at >= existing.updated_at {
                existing.label = item.label;
                existing.updated_at = item.updated_at;
            }
            existing.nexus_mod_id = existing.nexus_mod_id.or(item.nexus_mod_id);
            existing.nexus_url = existing.nexus_url.take().or(item.nexus_url);
            existing.curseforge_mod_id = existing.curseforge_mod_id.or(item.curseforge_mod_id);
            existing.curseforge_url = existing.curseforge_url.take().or(item.curseforge_url);
            existing.github_repo = existing.github_repo.take().or(item.github_repo);
        } else {
            out.push(item);
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

/// Loads durable user-saved cross-store mod links from `%APPDATA%/.../cross_store_links.json`
/// merged with any links recorded inside the encrypted Sync Profile vault.
pub fn load_cross_store_links_from_disk(data_dir: &Path) -> Vec<CrossStoreLinkRecord> {
    let mut combined = Vec::new();
    let path = data_dir.join(CROSS_STORE_LINKS_FILE);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<Vec<CrossStoreLinkRecord>>(&raw) {
            combined.extend(parsed);
        }
    }
    if let Ok(profile) = load_profile_internal(data_dir) {
        combined.extend(profile.cross_store_links);
    }
    sanitize_cross_store_links(combined)
}

/// Atomically persists cross-store mod links into AppData (`cross_store_links.json`)
/// AND mirrors them into the encrypted Sync Profile vault so Profile Settings & Sync Key
/// backups always remember every user-created Nexus <-> CurseForge <-> GitHub link.
pub fn save_cross_store_links_to_disk(
    data_dir: &Path,
    links: Vec<CrossStoreLinkRecord>,
) -> AppResult<Vec<CrossStoreLinkRecord>> {
    let cleaned = sanitize_cross_store_links(links);
    fs::create_dir_all(data_dir)?;
    let path = data_dir.join(CROSS_STORE_LINKS_FILE);
    let tmp = data_dir.join(format!("{CROSS_STORE_LINKS_FILE}.tmp"));
    let json = serde_json::to_string_pretty(&cleaned)?;
    fs::write(&tmp, json)?;
    let _ = fs::remove_file(&path);
    fs::rename(&tmp, &path)?;

    if let Ok(mut profile) = load_profile_internal(data_dir) {
        profile.cross_store_links = cleaned.clone();
        let _ = save_profile_internal(data_dir, profile);
    }
    Ok(cleaned)
}

#[tauri::command]
pub fn get_cross_store_links(state: State<'_, AppState>) -> AppResult<Vec<CrossStoreLinkRecord>> {
    Ok(load_cross_store_links_from_disk(&state.data_dir))
}

#[tauri::command]
pub fn save_cross_store_links(
    state: State<'_, AppState>,
    links: Vec<CrossStoreLinkRecord>,
) -> AppResult<Vec<CrossStoreLinkRecord>> {
    save_cross_store_links_to_disk(&state.data_dir, links)
}

fn read_portable_settings(db: &crate::db::Database) -> PortableAppSettings {
    PortableAppSettings {
        active_platform: db.get_setting("active_platform").ok().flatten(),
        sync_port: db
            .get_setting("sync_port")
            .ok()
            .flatten()
            .and_then(|v| v.parse::<u16>().ok()),
        lan_discovery_enabled: db
            .get_setting("lan_discovery_enabled")
            .ok()
            .flatten()
            .map(|v| v == "true" || v == "1"),
        auto_backup_saves_on_switch: db
            .get_setting("auto_backup_saves_on_switch")
            .ok()
            .flatten()
            .map(|v| v == "true" || v == "1"),
    }
}

fn apply_portable_settings(db: &crate::db::Database, s: &PortableAppSettings) {
    if let Some(ref platform) = s.active_platform {
        if matches!(platform.as_str(), "steam" | "epic" | "gamepass") {
            let _ = db.set_setting("active_platform", platform);
        }
    }
    if let Some(port) = s.sync_port {
        if port >= 1024 {
            let _ = db.set_setting("sync_port", &port.to_string());
        }
    }
    if let Some(lan) = s.lan_discovery_enabled {
        let _ = db.set_setting("lan_discovery_enabled", if lan { "true" } else { "false" });
    }
    if let Some(backup) = s.auto_backup_saves_on_switch {
        let _ = db.set_setting(
            "auto_backup_saves_on_switch",
            if backup { "true" } else { "false" },
        );
    }
}

fn build_export_payload(
    data_dir: &Path,
    db: &crate::db::Database,
    profile: &SyncProfileData,
    include_credentials: bool,
    include_manifests: bool,
    ai_preferences: Option<AiChatPreferences>,
) -> AppResult<ExportPayload> {
    let nexus_key = if include_credentials {
        crate::nexus::get_api_key().filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    let cf_key = if include_credentials {
        crate::curseforge::get_curseforge_api_key().filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    let mut ai_provider_keys = HashMap::new();
    if include_credentials {
        for provider in crate::crash_assistant::CLOUD_AI_PROVIDERS {
            if let Some(key) = crate::crash_assistant::get_ai_provider_key(provider) {
                ai_provider_keys.insert(provider.to_string(), key);
            }
        }
    }
    let accounts = if include_credentials {
        profile.accounts.clone()
    } else {
        profile
            .accounts
            .iter()
            .map(|a| LinkedAccount {
                api_key_or_token: String::new(),
                ..a.clone()
            })
            .collect()
    };
    let (ai_sessions, ai_shared_notes) = if include_manifests {
        crate::crash_assistant::chat::export_ai_chats_and_shared(data_dir)
    } else {
        (Vec::new(), Vec::new())
    };
    let portable_settings = if include_manifests {
        Some(read_portable_settings(db))
    } else {
        None
    };
    let manifests = if include_manifests {
        db.list_profiles()
            .unwrap_or_default()
            .into_iter()
            .map(|prof| {
                let mods = db
                    .list_profile_mods(&prof.id)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|e| {
                        serde_json::json!({
                            "name": e.mod_record.name,
                            "version": e.mod_record.version,
                            "enabled": e.enabled,
                            "sortOrder": e.sort_order,
                            "lane": e.mod_record.lane,
                            "nexusModId": e.mod_record.nexus_mod_id,
                        })
                    })
                    .collect::<Vec<_>>();
                serde_json::json!({
                    "id": prof.id,
                    "name": prof.name,
                    "mods": mods,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let cross_store_links = load_cross_store_links_from_disk(data_dir);
    Ok(ExportPayload {
        version: 2,
        exported_at: Utc::now().to_rfc3339(),
        profile_id: profile.profile_id.clone(),
        display_name: profile.display_name.clone(),
        include_credentials,
        accounts,
        nexus_api_key: nexus_key,
        curseforge_api_key: cf_key,
        ai_provider_keys,
        ai_preferences,
        ai_sessions,
        ai_shared_notes,
        portable_settings,
        cross_store_links,
        manifests,
    })
}

fn apply_imported_payload(
    data_dir: &Path,
    db: &crate::db::Database,
    payload: ExportPayload,
) -> AppResult<SyncProfileSummary> {
    let mut merged_links = load_cross_store_links_from_disk(data_dir);
    merged_links.extend(payload.cross_store_links);
    let cleaned_links = save_cross_store_links_to_disk(data_dir, merged_links)?;

    let mut profile = load_profile_internal(data_dir)?;
    profile.profile_id = payload.profile_id;
    profile.display_name = payload.display_name;
    profile.accounts = payload.accounts;
    profile.cross_store_links = cleaned_links;
    profile.last_synced_at = Some(Utc::now().to_rfc3339());
    let saved = save_profile_internal(data_dir, profile)?;

    if payload.include_credentials {
        if let Some(nk) = payload.nexus_api_key.filter(|s| !s.trim().is_empty()) {
            let _ = crate::nexus::save_api_key(&nk);
        }
        if let Some(ck) = payload.curseforge_api_key.filter(|s| !s.trim().is_empty()) {
            let _ = crate::curseforge::save_curseforge_api_key(&ck);
        }
        for (provider, key) in payload.ai_provider_keys {
            if !key.trim().is_empty() {
                let _ = crate::crash_assistant::save_ai_provider_key(&provider, &key);
            }
        }
    }

    if let Some(ref settings) = payload.portable_settings {
        apply_portable_settings(db, settings);
    }
    crate::crash_assistant::chat::restore_ai_chats_and_shared(
        data_dir,
        payload.ai_sessions,
        payload.ai_shared_notes,
    );

    Ok(to_summary(data_dir, &saved, payload.ai_preferences))
}

#[cfg(windows)]
const WIN_DRIVE_REMOVABLE: u32 = 2;

#[cfg(windows)]
fn is_removable_drive(drive_root: &str) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let upper = drive_root.trim().to_ascii_uppercase();
    if upper.starts_with("C:") || upper.len() < 2 {
        return false;
    }
    let normalized = if upper.ends_with('\\') {
        upper
    } else {
        format!("{upper}\\")
    };
    let wide: Vec<u16> = std::ffi::OsStr::new(&normalized)
        .encode_wide()
        .chain(Some(0))
        .collect();
    unsafe { GetDriveTypeW(wide.as_ptr()) == WIN_DRIVE_REMOVABLE }
}

#[cfg(not(windows))]
fn is_removable_drive(_drive_root: &str) -> bool {
    false
}

async fn run_blocking<T, F>(f: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| bad(format!("Background task failed: {e}")))?
}

#[tauri::command]
pub async fn get_sync_profile(state: State<'_, AppState>) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let p = load_profile_internal(&data_dir)?;
        Ok(to_summary(&data_dir, &p, None))
    })
    .await
}

#[tauri::command]
pub async fn save_sync_profile_meta(
    state: State<'_, AppState>,
    display_name: String,
    lan_share_enabled: bool,
    lan_share_path: String,
) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let mut p = load_profile_internal(&data_dir)?;
        let trimmed = display_name.trim();
        if !trimmed.is_empty() {
            p.display_name = trimmed.chars().take(64).collect();
        }
        p.lan_share_enabled = lan_share_enabled;
        p.lan_share_path = lan_share_path.trim().to_string();
        let saved = save_profile_internal(&data_dir, p)?;
        Ok(to_summary(&data_dir, &saved, None))
    })
    .await
}

#[tauri::command]
pub async fn upsert_sync_profile_account(
    state: State<'_, AppState>,
    provider: String,
    label: String,
    username: String,
    api_key_or_token: String,
    website_url: String,
    notes: String,
) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let prov = provider.trim().to_ascii_lowercase();
        if prov.is_empty() {
            return Err(bad("Provider name is required."));
        }
        let mut p = load_profile_internal(&data_dir)?;
        let now = Utc::now().to_rfc3339();
        if let Some(existing) = p.accounts.iter_mut().find(|a| a.provider == prov) {
            existing.label = label.trim().to_string();
            existing.username = username.trim().to_string();
            if !api_key_or_token.trim().is_empty() {
                existing.api_key_or_token = api_key_or_token.trim().to_string();
            }
            existing.website_url = website_url.trim().to_string();
            existing.notes = notes.trim().to_string();
            existing.linked_at = now;
        } else {
            p.accounts.push(LinkedAccount {
                provider: prov.clone(),
                label: if label.trim().is_empty() {
                    prov.clone()
                } else {
                    label.trim().to_string()
                },
                username: username.trim().to_string(),
                api_key_or_token: api_key_or_token.trim().to_string(),
                website_url: website_url.trim().to_string(),
                notes: notes.trim().to_string(),
                linked_at: now,
            });
        }
        let saved = save_profile_internal(&data_dir, p)?;
        Ok(to_summary(&data_dir, &saved, None))
    })
    .await
}

#[tauri::command]
pub async fn remove_sync_profile_account(
    state: State<'_, AppState>,
    provider: String,
) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let prov = provider.trim().to_ascii_lowercase();
        let mut p = load_profile_internal(&data_dir)?;
        p.accounts.retain(|a| a.provider != prov);
        let saved = save_profile_internal(&data_dir, p)?;
        Ok(to_summary(&data_dir, &saved, None))
    })
    .await
}

#[tauri::command]
pub async fn export_sync_profile(
    state: State<'_, AppState>,
    destination_path: String,
    passphrase: String,
    include_credentials: bool,
    include_manifests: bool,
    ai_preferences: Option<AiChatPreferences>,
) -> AppResult<String> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let profile = load_profile_internal(&data_dir)?;
        let payload = build_export_payload(
            &data_dir,
            &db,
            &profile,
            include_credentials,
            include_manifests,
            ai_preferences,
        )?;
        let json = serde_json::to_vec(&payload)?;
        let sealed = seal_with_passphrase(&passphrase, &json)?;
        let dst = PathBuf::from(destination_path.trim());
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dst, sealed)?;
        Ok(dst.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn import_sync_profile(
    state: State<'_, AppState>,
    source_path: String,
    passphrase: String,
) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let raw = fs::read(source_path.trim())?;
        let plain = unseal_with_passphrase(&passphrase, &raw)?;
        let payload: ExportPayload =
            serde_json::from_slice(&plain).map_err(|e| bad(format!("Invalid profile bundle: {e}")))?;
        apply_imported_payload(&data_dir, &db, payload)
    })
    .await
}

#[tauri::command]
pub async fn list_removable_usb_drives() -> AppResult<Vec<UsbDriveInfo>> {
    run_blocking(|| {
        let mut out = Vec::new();
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::{
                GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
            };
            let mask = unsafe { GetLogicalDrives() };
            for i in 0..26u32 {
                if (mask & (1 << i)) == 0 {
                    continue;
                }
                let letter = (b'A' + i as u8) as char;
                if letter == 'C' {
                    continue; // Never list system drive
                }
                let root = format!("{letter}:\\");
                let wide: Vec<u16> = std::ffi::OsStr::new(&root)
                    .encode_wide()
                    .chain(Some(0))
                    .collect();
                let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
                if dtype != WIN_DRIVE_REMOVABLE {
                    continue;
                }
                let mut vol_name = [0u16; 261];
                let mut fs_name = [0u16; 261];
                let ok = unsafe {
                    GetVolumeInformationW(
                        wide.as_ptr(),
                        vol_name.as_mut_ptr(),
                        vol_name.len() as u32,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                        fs_name.as_mut_ptr(),
                        fs_name.len() as u32,
                    )
                };
                let label = if ok != 0 {
                    let end = vol_name.iter().position(|&c| c == 0).unwrap_or(0);
                    String::from_utf16_lossy(&vol_name[..end])
                } else {
                    String::new()
                };
                let file_system = if ok != 0 {
                    let end = fs_name.iter().position(|&c| c == 0).unwrap_or(0);
                    String::from_utf16_lossy(&fs_name[..end])
                } else {
                    String::new()
                };
                let mut free_avail = 0u64;
                let mut total_bytes = 0u64;
                let mut total_free = 0u64;
                unsafe {
                    let _ = GetDiskFreeSpaceExW(
                        wide.as_ptr(),
                        &mut free_avail,
                        &mut total_bytes,
                        &mut total_free,
                    );
                }
                let key_dir = Path::new(&root).join(USB_KEY_DIR);
                let has_profile_key = key_dir.join(USB_KEY_FILE).is_file();
                let backup_summary = read_backup_summary(&key_dir);
                out.push(UsbDriveInfo {
                    root_path: root,
                    label: if label.is_empty() {
                        format!("USB Drive ({letter}:)")
                    } else {
                        label
                    },
                    file_system,
                    free_bytes: free_avail,
                    total_bytes,
                    has_profile_key,
                    backup_summary,
                });
            }
        }
        Ok(out)
    })
    .await
}

fn read_backup_summary(key_dir: &Path) -> Option<UsbBackupSummary> {
    let manifest_path = key_dir.join(USB_BACKUP_DIR).join(USB_BACKUP_MANIFEST);
    let raw = fs::read_to_string(manifest_path).ok()?;
    serde_json::from_str::<UsbBackupSummary>(&raw).ok()
}

fn disk_space_for_path(path: &Path) -> (u64, u64) {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
        let mut probe = path.to_path_buf();
        while !probe.exists() {
            let Some(parent) = probe.parent() else {
                break;
            };
            if parent == probe {
                break;
            }
            probe = parent.to_path_buf();
        }
        let wide: Vec<u16> = probe
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        let mut free_avail = 0u64;
        let mut total_bytes = 0u64;
        let mut total_free = 0u64;
        let ok = unsafe {
            GetDiskFreeSpaceExW(
                wide.as_ptr(),
                &mut free_avail,
                &mut total_bytes,
                &mut total_free,
            )
        };
        if ok != 0 {
            return (free_avail, total_bytes);
        }
    }
    let _ = path;
    (0, 0)
}

fn is_symlink_or_reparse(path: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

fn should_skip_backup_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".log")
        || lower.ends_with(".dmp")
        || lower.ends_with(".tmp")
        || lower.starts_with(".sync-overwrite-")
}

fn is_bundled_ue4ss_skip_folder(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "runeschema" | "shared" | "logs" | "cache"
    )
}

fn measure_tree_bytes(root: &Path, skip_clutter: bool) -> u64 {
    if !root.exists() || is_symlink_or_reparse(root) {
        return 0;
    }
    if root.is_file() {
        if skip_clutter && should_skip_backup_file(root) {
            return 0;
        }
        return fs::metadata(root).map(|m| m.len()).unwrap_or(0);
    }
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if is_symlink_or_reparse(&p) {
            continue;
        }
        if p.is_dir() {
            total = total.saturating_add(measure_tree_bytes(&p, skip_clutter));
        } else if p.is_file() && (!skip_clutter || !should_skip_backup_file(&p)) {
            total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
        }
    }
    total
}

fn copy_file_clean(src: &Path, dst: &Path) -> AppResult<u64> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    if dst.exists() {
        crate::install_manifest::clear_readonly(dst);
    }
    let bytes = fs::copy(src, dst)?;
    Ok(bytes)
}

fn copy_tree_clean(src: &Path, dst: &Path, skip_clutter: bool) -> AppResult<(usize, u64)> {
    if !src.exists() || is_symlink_or_reparse(src) {
        return Ok((0, 0));
    }
    if src.is_file() {
        if skip_clutter && should_skip_backup_file(src) {
            return Ok((0, 0));
        }
        let bytes = copy_file_clean(src, dst)?;
        return Ok((1, bytes));
    }
    fs::create_dir_all(dst)?;
    let mut files = 0usize;
    let mut bytes = 0u64;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == "." || name_str == ".." {
            continue;
        }
        let from = entry.path();
        if is_symlink_or_reparse(&from) {
            continue;
        }
        let to = dst.join(&name);
        if from.is_dir() {
            let (f, b) = copy_tree_clean(&from, &to, skip_clutter)?;
            files += f;
            bytes = bytes.saturating_add(b);
        } else if from.is_file() && (!skip_clutter || !should_skip_backup_file(&from)) {
            let b = copy_file_clean(&from, &to)?;
            files += 1;
            bytes = bytes.saturating_add(b);
        }
    }
    Ok((files, bytes))
}

fn format_size_human(bytes: u64) -> String {
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    } else if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.0} KB", (bytes as f64 / 1024.0).max(1.0))
    }
}

fn estimate_backup_bytes(
    data_dir: &Path,
    inst: Option<&crate::models::GameInstallation>,
    opts: &UsbBackupOptions,
) -> u64 {
    let mut total = 0u64;
    let Some(inst) = inst else {
        return total;
    };
    if opts.include_mods {
        let ue4ss_mods = Path::new(&inst.ue4ss_mods_dir);
        if ue4ss_mods.is_dir() {
            if let Ok(entries) = fs::read_dir(ue4ss_mods) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let p = entry.path();
                    if p.is_dir() && is_bundled_ue4ss_skip_folder(&name) {
                        continue;
                    }
                    total = total.saturating_add(measure_tree_bytes(&p, true));
                }
            }
        }
        let rs_txt = Path::new(&inst.runeschema_dir).join("runeschema.txt");
        total = total.saturating_add(measure_tree_bytes(&rs_txt, false));
        total = total.saturating_add(measure_tree_bytes(Path::new(&inst.runeschema_mods_dir), true));
        total = total.saturating_add(measure_tree_bytes(Path::new(&inst.mods_pak_dir), true));
        total = total.saturating_add(measure_tree_bytes(&Path::new(&inst.paks_dir).join("LogicMods"), true));
        total = total.saturating_add(measure_tree_bytes(
            &data_dir.join(crate::install_manifest::MANIFESTS_DIR_NAME),
            false,
        ));
        total = total.saturating_add(measure_tree_bytes(
            &data_dir.join(crate::install_manifest::BUNDLES_FILENAME),
            false,
        ));
    }
    if opts.include_game_settings {
        total = total.saturating_add(measure_tree_bytes(Path::new(&inst.config_dir), true));
        total = total.saturating_add(measure_tree_bytes(
            &Path::new(&inst.ue4ss_dir).join("UE4SS-settings.ini"),
            false,
        ));
        for cfg_dir in ["SettingsMenu", "ModMenu"] {
            let p = Path::new(&inst.ue4ss_mods_dir).join(cfg_dir);
            if p.is_dir() {
                total = total.saturating_add(measure_tree_bytes(&p, true));
            }
        }
    }
    if opts.include_saves {
        total = total.saturating_add(measure_tree_bytes(Path::new(&inst.saves_dir), true));
        if let Some(ref chars) = inst.character_saves_dir {
            total = total.saturating_add(measure_tree_bytes(Path::new(chars), true));
        }
    }
    total
}

pub(crate) fn write_backup_to_key_dir(
    key_dir: &Path,
    data_dir: &Path,
    inst: Option<&crate::models::GameInstallation>,
    opts: &UsbBackupOptions,
    free_bytes_hint: Option<u64>,
) -> AppResult<UsbBackupSummary> {
    if !opts.any_enabled() {
        return Err(bad("Select at least one backup category (mods, game settings, or saves)."));
    }
    let inst = inst.ok_or_else(|| {
        bad("No active RuneScape: Dragonwilds installation is configured. Detect or pick your game folder in Settings first.")
    })?;

    let estimated = estimate_backup_bytes(data_dir, Some(inst), opts);
    if let Some(free) = free_bytes_hint {
        if free > 0 && estimated.saturating_add(BACKUP_FREE_HEADROOM_BYTES) > free {
            return Err(bad(format!(
                "Not enough free space on the backup destination: need ~{} (plus 50 MB headroom), only {} available.",
                format_size_human(estimated),
                format_size_human(free)
            )));
        }
    }

    let backup_dir = key_dir.join(USB_BACKUP_DIR);
    let staging_dir = key_dir.join(format!("{USB_BACKUP_DIR}.staging"));
    if staging_dir.exists() {
        let _ = fs::remove_dir_all(&staging_dir);
    }
    fs::create_dir_all(&staging_dir)?;

    let mut summary = UsbBackupSummary {
        version: 1,
        created_at: Utc::now().to_rfc3339(),
        source_pc: default_computer_name(),
        platform: inst.platform.as_str().to_string(),
        has_mods: opts.include_mods,
        has_game_settings: opts.include_game_settings,
        has_saves: opts.include_saves,
        ..Default::default()
    };

    let build_res = (|| -> AppResult<()> {
        if opts.include_mods {
            let mods_out = staging_dir.join("mods");
            fs::create_dir_all(&mods_out)?;

            // 1. UE4SS mods + mods.txt (skip RuneSchema/shared/logs)
            let ue4ss_src = Path::new(&inst.ue4ss_mods_dir);
            if ue4ss_src.is_dir() {
                let ue4ss_out = mods_out.join("ue4ss");
                fs::create_dir_all(&ue4ss_out)?;
                for entry in fs::read_dir(ue4ss_src)? {
                    let entry = entry?;
                    let name = entry.file_name().to_string_lossy().to_string();
                    let p = entry.path();
                    if is_symlink_or_reparse(&p) {
                        continue;
                    }
                    if p.is_dir() {
                        if is_bundled_ue4ss_skip_folder(&name) {
                            continue;
                        }
                        let (f, b) = copy_tree_clean(&p, &ue4ss_out.join(&name), true)?;
                        if f > 0 {
                            summary.mod_count += 1;
                            summary.mod_file_count += f;
                            summary.total_bytes = summary.total_bytes.saturating_add(b);
                        }
                    } else if p.is_file() && name.eq_ignore_ascii_case("mods.txt") {
                        let b = copy_file_clean(&p, &ue4ss_out.join(&name))?;
                        summary.mod_file_count += 1;
                        summary.total_bytes = summary.total_bytes.saturating_add(b);
                    }
                }
            }

            // 2. RuneSchema mods + runeschema.txt
            let rs_out = mods_out.join("runeschema");
            let rs_txt = Path::new(&inst.runeschema_dir).join("runeschema.txt");
            if rs_txt.is_file() {
                let b = copy_file_clean(&rs_txt, &rs_out.join("runeschema.txt"))?;
                summary.mod_file_count += 1;
                summary.total_bytes = summary.total_bytes.saturating_add(b);
            }
            let rs_mods_src = Path::new(&inst.runeschema_mods_dir);
            if rs_mods_src.is_dir() {
                let rs_mods_out = rs_out.join("mods");
                fs::create_dir_all(&rs_mods_out)?;
                for entry in fs::read_dir(rs_mods_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    if is_symlink_or_reparse(&p) {
                        continue;
                    }
                    let (f, b) = copy_tree_clean(&p, &rs_mods_out.join(&name), true)?;
                    if f > 0 {
                        summary.mod_count += 1;
                        summary.mod_file_count += f;
                        summary.total_bytes = summary.total_bytes.saturating_add(b);
                    }
                }
            }

            // 3. ~mods and LogicMods PAKs
            let tilde_src = Path::new(&inst.mods_pak_dir);
            if tilde_src.is_dir() {
                let tilde_out = mods_out.join("paks-tilde");
                for entry in fs::read_dir(tilde_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    if is_symlink_or_reparse(&p) {
                        continue;
                    }
                    let (f, b) = copy_tree_clean(&p, &tilde_out.join(&name), true)?;
                    if f > 0 {
                        summary.mod_count += 1;
                        summary.mod_file_count += f;
                        summary.total_bytes = summary.total_bytes.saturating_add(b);
                    }
                }
            }
            let logic_src = Path::new(&inst.paks_dir).join("LogicMods");
            if logic_src.is_dir() {
                let logic_out = mods_out.join("paks-logic");
                for entry in fs::read_dir(&logic_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    if is_symlink_or_reparse(&p) {
                        continue;
                    }
                    let (f, b) = copy_tree_clean(&p, &logic_out.join(&name), true)?;
                    if f > 0 {
                        summary.mod_count += 1;
                        summary.mod_file_count += f;
                        summary.total_bytes = summary.total_bytes.saturating_add(b);
                    }
                }
            }

            // 4. Sync install manifests + bundle map
            let manifests_src = data_dir.join(crate::install_manifest::MANIFESTS_DIR_NAME);
            if manifests_src.is_dir() {
                let (f, b) = copy_tree_clean(&manifests_src, &mods_out.join("manifests"), false)?;
                summary.mod_file_count += f;
                summary.total_bytes = summary.total_bytes.saturating_add(b);
            }
            let bundles_src = data_dir.join(crate::install_manifest::BUNDLES_FILENAME);
            if bundles_src.is_file() {
                let b = copy_file_clean(&bundles_src, &mods_out.join(crate::install_manifest::BUNDLES_FILENAME))?;
                summary.mod_file_count += 1;
                summary.total_bytes = summary.total_bytes.saturating_add(b);
            }
        }

        if opts.include_game_settings {
            let cfg_out = staging_dir.join("game-settings");
            let ini_src = Path::new(&inst.config_dir);
            if ini_src.is_dir() {
                let ini_out = cfg_out.join("config");
                fs::create_dir_all(&ini_out)?;
                for entry in fs::read_dir(ini_src)? {
                    let entry = entry?;
                    let p = entry.path();
                    let name = entry.file_name().to_string_lossy().to_string();
                    let lower = name.to_ascii_lowercase();
                    if p.is_file() && lower.ends_with(".ini") {
                        let b = copy_file_clean(&p, &ini_out.join(&name))?;
                        summary.settings_file_count += 1;
                        summary.total_bytes = summary.total_bytes.saturating_add(b);
                    }
                }
            }
            let ue4ss_ini = Path::new(&inst.ue4ss_dir).join("UE4SS-settings.ini");
            if ue4ss_ini.is_file() {
                let b = copy_file_clean(&ue4ss_ini, &cfg_out.join("ue4ss").join("UE4SS-settings.ini"))?;
                summary.settings_file_count += 1;
                summary.total_bytes = summary.total_bytes.saturating_add(b);
            }
            // Also preserve SettingsMenu & ModMenu config/keybind files independently
            for mod_cfg in ["SettingsMenu", "ModMenu"] {
                let dir = Path::new(&inst.ue4ss_mods_dir).join(mod_cfg);
                if dir.is_dir() {
                    if let Ok(entries) = fs::read_dir(&dir) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            let name = entry.file_name().to_string_lossy().to_string();
                            let lower = name.to_ascii_lowercase();
                            if p.is_file() && (lower.ends_with(".ini") || lower.ends_with(".json")) {
                                let b = copy_file_clean(
                                    &p,
                                    &cfg_out.join("mod-configs").join(mod_cfg).join(&name),
                                )?;
                                summary.settings_file_count += 1;
                                summary.total_bytes = summary.total_bytes.saturating_add(b);
                            }
                        }
                    }
                }
            }
        }

        if opts.include_saves {
            let saves_out = staging_dir.join("saves");
            let saves_src = Path::new(&inst.saves_dir);
            if saves_src.is_dir() {
                let (f, b) = copy_tree_clean(saves_src, &saves_out.join("SaveGames"), true)?;
                summary.save_file_count += f;
                summary.total_bytes = summary.total_bytes.saturating_add(b);
            }
            if let Some(ref chars_str) = inst.character_saves_dir {
                let chars_src = Path::new(chars_str);
                if chars_src.is_dir() {
                    let (f, b) = copy_tree_clean(chars_src, &saves_out.join("SaveCharacters"), true)?;
                    summary.save_file_count += f;
                    summary.total_bytes = summary.total_bytes.saturating_add(b);
                }
            }
        }

        let manifest_json = serde_json::to_vec_pretty(&summary)?;
        fs::write(staging_dir.join(USB_BACKUP_MANIFEST), manifest_json)?;
        Ok(())
    })();

    if let Err(e) = build_res {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(e);
    }

    // Swap staging directory into place cleanly
    let old_dir = key_dir.join(format!("{USB_BACKUP_DIR}.old"));
    if old_dir.exists() {
        let _ = fs::remove_dir_all(&old_dir);
    }
    if backup_dir.exists() {
        fs::rename(&backup_dir, &old_dir)?;
    }
    if let Err(e) = fs::rename(&staging_dir, &backup_dir) {
        if old_dir.exists() {
            let _ = fs::rename(&old_dir, &backup_dir);
        }
        return Err(e.into());
    }
    if old_dir.exists() {
        let _ = fs::remove_dir_all(&old_dir);
    }

    Ok(summary)
}

pub(crate) fn restore_backup_from_key_dir(
    key_dir: &Path,
    data_dir: &Path,
    inst: Option<&crate::models::GameInstallation>,
    restore_mods: bool,
    restore_game_settings: bool,
    restore_saves: bool,
) -> AppResult<UsbRestoreResult> {
    let mut res = UsbRestoreResult::default();
    if !restore_mods && !restore_game_settings && !restore_saves {
        return Ok(res);
    }
    let backup_dir = key_dir.join(USB_BACKUP_DIR);
    if !backup_dir.is_dir() {
        return Err(bad("No backup folder found at this Sync Key location."));
    }
    let inst = inst.ok_or_else(|| {
        bad("No active RuneScape: Dragonwilds installation is configured to restore into. Detect or pick your game folder in Settings first.")
    })?;

    if restore_mods {
        let mods_src = backup_dir.join("mods");
        if !mods_src.is_dir() {
            res.warnings.push("This Sync Key backup does not contain installed mods.".into());
        } else {
            let ue4ss_src = mods_src.join("ue4ss");
            if ue4ss_src.is_dir() {
                let dst_root = Path::new(&inst.ue4ss_mods_dir);
                fs::create_dir_all(dst_root)?;
                for entry in fs::read_dir(&ue4ss_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    let (f, b) = copy_tree_clean(&p, &dst_root.join(&name), false)?;
                    if p.is_dir() && f > 0 {
                        res.restored_mods += 1;
                    }
                    res.restored_mod_files += f;
                    res.total_bytes = res.total_bytes.saturating_add(b);
                }
            }
            let rs_src = mods_src.join("runeschema");
            if rs_src.is_dir() {
                let rs_txt = rs_src.join("runeschema.txt");
                if rs_txt.is_file() {
                    let b = copy_file_clean(&rs_txt, &Path::new(&inst.runeschema_dir).join("runeschema.txt"))?;
                    res.restored_mod_files += 1;
                    res.total_bytes = res.total_bytes.saturating_add(b);
                }
                let rs_mods_src = rs_src.join("mods");
                if rs_mods_src.is_dir() {
                    let dst_root = Path::new(&inst.runeschema_mods_dir);
                    fs::create_dir_all(dst_root)?;
                    for entry in fs::read_dir(&rs_mods_src)? {
                        let entry = entry?;
                        let name = entry.file_name();
                        let p = entry.path();
                        let (f, b) = copy_tree_clean(&p, &dst_root.join(&name), false)?;
                        if f > 0 {
                            res.restored_mods += 1;
                            res.restored_mod_files += f;
                            res.total_bytes = res.total_bytes.saturating_add(b);
                        }
                    }
                }
            }
            let tilde_src = mods_src.join("paks-tilde");
            if tilde_src.is_dir() {
                let dst_root = Path::new(&inst.mods_pak_dir);
                fs::create_dir_all(dst_root)?;
                for entry in fs::read_dir(&tilde_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    let (f, b) = copy_tree_clean(&p, &dst_root.join(&name), false)?;
                    if f > 0 {
                        res.restored_mods += 1;
                        res.restored_mod_files += f;
                        res.total_bytes = res.total_bytes.saturating_add(b);
                    }
                }
            }
            let logic_src = mods_src.join("paks-logic");
            if logic_src.is_dir() {
                let dst_root = Path::new(&inst.paks_dir).join("LogicMods");
                fs::create_dir_all(&dst_root)?;
                for entry in fs::read_dir(&logic_src)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let p = entry.path();
                    let (f, b) = copy_tree_clean(&p, &dst_root.join(&name), false)?;
                    if f > 0 {
                        res.restored_mods += 1;
                        res.restored_mod_files += f;
                        res.total_bytes = res.total_bytes.saturating_add(b);
                    }
                }
            }
            let manifests_src = mods_src.join("manifests");
            if manifests_src.is_dir() {
                let (f, b) = copy_tree_clean(
                    &manifests_src,
                    &data_dir.join(crate::install_manifest::MANIFESTS_DIR_NAME),
                    false,
                )?;
                res.restored_mod_files += f;
                res.total_bytes = res.total_bytes.saturating_add(b);
            }
            let bundles_src = mods_src.join(crate::install_manifest::BUNDLES_FILENAME);
            if bundles_src.is_file() {
                let b = copy_file_clean(
                    &bundles_src,
                    &data_dir.join(crate::install_manifest::BUNDLES_FILENAME),
                )?;
                res.restored_mod_files += 1;
                res.total_bytes = res.total_bytes.saturating_add(b);
            }
        }
    }

    if restore_game_settings {
        let cfg_src = backup_dir.join("game-settings");
        if !cfg_src.is_dir() {
            res.warnings.push("This Sync Key backup does not contain game settings.".into());
        } else {
            let stamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
            let ini_src = cfg_src.join("config");
            if ini_src.is_dir() {
                let dst_cfg = Path::new(&inst.config_dir);
                fs::create_dir_all(dst_cfg)?;
                for entry in fs::read_dir(&ini_src)? {
                    let entry = entry?;
                    let p = entry.path();
                    if !p.is_file() {
                        continue;
                    }
                    let name = entry.file_name();
                    let dst = dst_cfg.join(&name);
                    if dst.is_file() {
                        let bak = dst_cfg.join(format!("{}.{stamp}.pre-usb.bak", name.to_string_lossy()));
                        let _ = fs::copy(&dst, &bak);
                    }
                    let b = copy_file_clean(&p, &dst)?;
                    res.restored_settings_files += 1;
                    res.total_bytes = res.total_bytes.saturating_add(b);
                }
            }
            let ue4ss_ini = cfg_src.join("ue4ss").join("UE4SS-settings.ini");
            if ue4ss_ini.is_file() {
                let dst = Path::new(&inst.ue4ss_dir).join("UE4SS-settings.ini");
                let b = copy_file_clean(&ue4ss_ini, &dst)?;
                res.restored_settings_files += 1;
                res.total_bytes = res.total_bytes.saturating_add(b);
            }
            let mod_cfgs = cfg_src.join("mod-configs");
            if mod_cfgs.is_dir() {
                let (f, b) = copy_tree_clean(&mod_cfgs, Path::new(&inst.ue4ss_mods_dir), false)?;
                res.restored_settings_files += f;
                res.total_bytes = res.total_bytes.saturating_add(b);
            }
        }
    }

    if restore_saves {
        let saves_src = backup_dir.join("saves");
        if !saves_src.is_dir() {
            res.warnings.push("This Sync Key backup does not contain world/character saves.".into());
        } else {
            let stamp = Utc::now().format("%Y%m%d-%H%M%S").to_string();
            let safety_root = data_dir.join("backups").join(format!("pre-sync-key-restore-{stamp}"));
            let sg_src = saves_src.join("SaveGames");
            if sg_src.is_dir() {
                let dst = Path::new(&inst.saves_dir);
                if dst.is_dir() {
                    let _ = copy_tree_clean(dst, &safety_root.join("SaveGames"), true);
                }
                let (f, b) = copy_tree_clean(&sg_src, dst, false)?;
                res.restored_save_files += f;
                res.total_bytes = res.total_bytes.saturating_add(b);
            }
            let ch_src = saves_src.join("SaveCharacters");
            if ch_src.is_dir() {
                if let Some(ref chars_str) = inst.character_saves_dir {
                    let dst = Path::new(chars_str);
                    if dst.is_dir() {
                        let _ = copy_tree_clean(dst, &safety_root.join("SaveCharacters"), true);
                    }
                    let (f, b) = copy_tree_clean(&ch_src, dst, false)?;
                    res.restored_save_files += f;
                    res.total_bytes = res.total_bytes.saturating_add(b);
                }
            }
        }
    }

    Ok(res)
}

fn inspect_backup_location(path_str: &str) -> BackupLocationInfo {
    let p = PathBuf::from(path_str);
    let exists = p.is_dir();
    let key_dir = p.join(USB_KEY_DIR);
    let has_profile_key = key_dir.join(USB_KEY_FILE).is_file();
    let backup_summary = read_backup_summary(&key_dir);
    let (free_bytes, total_bytes) = disk_space_for_path(&p);
    let label = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| path_str.to_string());
    BackupLocationInfo {
        path: path_str.to_string(),
        label,
        exists,
        free_bytes,
        total_bytes,
        has_profile_key,
        backup_summary,
    }
}

fn normalize_backup_folder(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(bad("Choose a backup folder path first."));
    }
    let p = PathBuf::from(trimmed);
    if !p.is_absolute() {
        return Err(bad("Backup location must be an absolute folder path."));
    }
    let upper = trimmed.to_ascii_uppercase();
    if upper == "C:" || upper == "C:\\" || upper == "C:/" {
        return Err(bad("Pick a subfolder (not the C:\\ root) for Sync backups."));
    }
    Ok(p)
}

#[tauri::command]
pub async fn list_backup_locations(state: State<'_, AppState>) -> AppResult<Vec<BackupLocationInfo>> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let profile = load_profile_internal(&data_dir)?;
        Ok(profile
            .backup_locations
            .iter()
            .map(|p| inspect_backup_location(p))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn add_backup_location(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<Vec<BackupLocationInfo>> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let normalized = normalize_backup_folder(&path)?;
        let norm_str = normalized.to_string_lossy().into_owned();
        let mut profile = load_profile_internal(&data_dir)?;
        if !profile
            .backup_locations
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&norm_str))
        {
            profile.backup_locations.push(norm_str);
            save_profile_internal(&data_dir, profile.clone())?;
        }
        Ok(profile
            .backup_locations
            .iter()
            .map(|p| inspect_backup_location(p))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn remove_backup_location(
    state: State<'_, AppState>,
    path: String,
) -> AppResult<Vec<BackupLocationInfo>> {
    let data_dir = state.data_dir.clone();
    run_blocking(move || {
        let mut profile = load_profile_internal(&data_dir)?;
        let trimmed = path.trim();
        profile
            .backup_locations
            .retain(|p| !p.eq_ignore_ascii_case(trimmed));
        save_profile_internal(&data_dir, profile.clone())?;
        Ok(profile
            .backup_locations
            .iter()
            .map(|p| inspect_backup_location(p))
            .collect())
    })
    .await
}

fn write_sync_key_bundle(
    target_root: &Path,
    data_dir: &Path,
    db: &crate::db::Database,
    inst: Option<&crate::models::GameInstallation>,
    passphrase: &str,
    include_credentials: bool,
    include_manifests: bool,
    ai_preferences: Option<AiChatPreferences>,
    backup_options: Option<UsbBackupOptions>,
) -> AppResult<UsbWriteResult> {
    let profile = load_profile_internal(data_dir)?;
    let payload = build_export_payload(
        data_dir,
        db,
        &profile,
        include_credentials,
        include_manifests,
        ai_preferences,
    )?;
    let json = serde_json::to_vec(&payload)?;
    let sealed = seal_with_passphrase(passphrase, &json)?;

    let key_dir = target_root.join(USB_KEY_DIR);
    fs::create_dir_all(&key_dir)?;
    let key_file = key_dir.join(USB_KEY_FILE);
    fs::write(&key_file, sealed)?;

    let backup_summary = if let Some(opts) = backup_options.filter(|o| o.any_enabled()) {
        let (free_bytes, _) = disk_space_for_path(target_root);
        let hint = if free_bytes > 0 { Some(free_bytes) } else { None };
        Some(write_backup_to_key_dir(&key_dir, data_dir, inst, &opts, hint)?)
    } else {
        read_backup_summary(&key_dir)
    };

    let mut readme = String::from(
        "Dragonwilds: Sync Key & Portable Backup\r\n\r\n\
         This folder stores your encrypted Sync profile (profile.rsdwkey) and optional\r\n\
         portable backup of installed mods, load orders, game settings, keybinds, and saves.\r\n\
         Open Dragonwilds: Sync -> Profile -> Sync Key & Backup to restore on any PC.\r\n",
    );
    if let Some(ref b) = backup_summary {
        readme.push_str(&format!(
            "\r\nLatest Backup: {} from {} ({})\r\nMods: {} ({} files) | Settings files: {} | Save files: {} | Total: {}\r\n",
            b.created_at,
            b.source_pc,
            b.platform,
            b.mod_count,
            b.mod_file_count,
            b.settings_file_count,
            b.save_file_count,
            format_size_human(b.total_bytes),
        ));
    }
    let _ = fs::write(key_dir.join("README.txt"), readme);

    Ok(UsbWriteResult {
        key_path: key_file.to_string_lossy().into_owned(),
        backup_summary,
    })
}

#[tauri::command]
pub async fn write_usb_profile_key(
    state: State<'_, AppState>,
    drive_root: String,
    passphrase: String,
    include_credentials: bool,
    include_manifests: bool,
    format_drive: bool,
    ai_preferences: Option<AiChatPreferences>,
    backup_options: Option<UsbBackupOptions>,
) -> AppResult<UsbWriteResult> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    let inst = state.active_installation().ok();
    run_blocking(move || {
        let root = drive_root.trim().to_ascii_uppercase();
        if !is_removable_drive(&root) {
            return Err(bad(
                "Only removable USB drives can be formatted or used here. Add a custom backup folder path to back up to a local/network drive.",
            ));
        }
        let drive_letter = root.trim_end_matches('\\');
        if format_drive {
            #[cfg(windows)]
            {
                let status = std::process::Command::new("format.com")
                    .args([drive_letter, "/FS:exFAT", "/Q", "/Y", "/V:RSDW_KEY"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
                    .map_err(|e| bad(format!("Could not invoke format.com: {e}")))?;
                if !status.success() {
                    return Err(bad(
                        "Formatting the USB drive failed. Make sure no files on the USB stick are open and try again.",
                    ));
                }
            }
        }
        write_sync_key_bundle(
            Path::new(&root),
            &data_dir,
            &db,
            inst.as_ref(),
            &passphrase,
            include_credentials,
            include_manifests,
            ai_preferences,
            backup_options,
        )
    })
    .await
}

#[tauri::command]
pub async fn write_backup_to_path(
    state: State<'_, AppState>,
    target_path: String,
    passphrase: String,
    include_credentials: bool,
    include_manifests: bool,
    ai_preferences: Option<AiChatPreferences>,
    backup_options: Option<UsbBackupOptions>,
) -> AppResult<UsbWriteResult> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    let inst = state.active_installation().ok();
    run_blocking(move || {
        let target = normalize_backup_folder(&target_path)?;
        fs::create_dir_all(&target)?;
        write_sync_key_bundle(
            &target,
            &data_dir,
            &db,
            inst.as_ref(),
            &passphrase,
            include_credentials,
            include_manifests,
            ai_preferences,
            backup_options,
        )
    })
    .await
}

#[tauri::command]
pub async fn read_usb_profile_key(
    state: State<'_, AppState>,
    drive_root: String,
    passphrase: String,
) -> AppResult<SyncProfileSummary> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        let root = drive_root.trim();
        let key_file = PathBuf::from(root).join(USB_KEY_DIR).join(USB_KEY_FILE);
        if !key_file.is_file() {
            return Err(bad("No RSDW-KEY\\profile.rsdwkey found at this location."));
        }
        let raw = fs::read(&key_file)?;
        let plain = unseal_with_passphrase(&passphrase, &raw)?;
        let payload: ExportPayload =
            serde_json::from_slice(&plain).map_err(|e| bad(format!("Invalid Sync Key payload: {e}")))?;
        apply_imported_payload(&data_dir, &db, payload)
    })
    .await
}

#[tauri::command]
pub async fn restore_sync_key_backup(
    state: State<'_, AppState>,
    target_path: String,
    passphrase: String,
    restore_profile: bool,
    restore_mods: bool,
    restore_game_settings: bool,
    restore_saves: bool,
) -> AppResult<UsbRestoreResult> {
    let data_dir = state.data_dir.clone();
    let db = Arc::clone(&state.db);
    let inst = state.active_installation().ok();
    run_blocking(move || {
        if (restore_mods || restore_game_settings || restore_saves)
            && crate::game_detect::is_game_running()
        {
            return Err(bad(
                "Close RuneScape: Dragonwilds before restoring mods, game settings, or saves from a Sync Key.",
            ));
        }
        let root = PathBuf::from(target_path.trim());
        let key_dir = root.join(USB_KEY_DIR);
        if !key_dir.is_dir() {
            return Err(bad("No RSDW-KEY folder found at this location."));
        }

        let imported_profile = if restore_profile {
            let key_file = key_dir.join(USB_KEY_FILE);
            if !key_file.is_file() {
                return Err(bad("No RSDW-KEY\\profile.rsdwkey found at this location."));
            }
            let raw = fs::read(&key_file)?;
            let plain = unseal_with_passphrase(&passphrase, &raw)?;
            let payload: ExportPayload = serde_json::from_slice(&plain)
                .map_err(|e| bad(format!("Invalid Sync Key payload: {e}")))?;
            Some(apply_imported_payload(&data_dir, &db, payload)?)
        } else {
            None
        };

        let mut res = restore_backup_from_key_dir(
            &key_dir,
            &data_dir,
            inst.as_ref(),
            restore_mods,
            restore_game_settings,
            restore_saves,
        )?;
        res.profile = imported_profile;
        Ok(res)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passphrase_seal_and_unseal_roundtrip_and_rejects_wrong_key() {
        let secret = b"dragonwilds-sync-profile-payload";
        let sealed = seal_with_passphrase("hunter2", secret).unwrap();
        let opened = unseal_with_passphrase("hunter2", &sealed).unwrap();
        assert_eq!(opened, secret);
        assert!(unseal_with_passphrase("wrong-key", &sealed).is_err());
        assert!(seal_with_passphrase("abc", secret).is_err());
    }

    #[test]
    fn extract_region_code_handles_common_locales() {
        assert_eq!(extract_region_code("en-US").as_deref(), Some("US"));
        assert_eq!(extract_region_code("en_GB.UTF-8").as_deref(), Some("GB"));
        assert_eq!(extract_region_code("C"), None);
    }

    #[test]
    fn export_payload_deserializes_legacy_v1_and_v2_ai_rollup() {
        let v1_json = serde_json::json!({
            "version": 1,
            "exportedAt": "2026-01-01T00:00:00Z",
            "profileId": "p1",
            "displayName": "Legacy",
            "includeCredentials": false,
            "accounts": [],
            "nexusApiKey": null,
            "curseforgeApiKey": null,
            "manifests": []
        });
        let legacy: ExportPayload = serde_json::from_value(v1_json).unwrap();
        assert!(legacy.ai_provider_keys.is_empty());
        assert!(legacy.ai_sessions.is_empty());
        assert!(legacy.ai_shared_notes.is_empty());
        assert!(legacy.portable_settings.is_none());
    }

    #[test]
    fn sync_key_backup_writes_reads_and_restores_mods_settings_and_saves() {
        let tmp = tempfile::tempdir().unwrap();
        let src_game = tmp.path().join("src_game");
        let dst_game = tmp.path().join("dst_game");
        let src_data = tmp.path().join("src_data");
        let dst_data = tmp.path().join("dst_data");
        let key_dir = tmp.path().join("backup_target").join(USB_KEY_DIR);

        let make_inst = |root: &Path| crate::models::GameInstallation {
            platform: crate::models::GamePlatform::Steam,
            root_path: root.to_string_lossy().into_owned(),
            binaries_dir: root.join("Binaries/Win64").to_string_lossy().into_owned(),
            exe_path: root.join("Binaries/Win64/RSDragonwilds-Win64-Shipping.exe").to_string_lossy().into_owned(),
            has_game_executable: true,
            ue4ss_dir: root.join("Binaries/Win64/ue4ss").to_string_lossy().into_owned(),
            ue4ss_mods_dir: root.join("Binaries/Win64/ue4ss/Mods").to_string_lossy().into_owned(),
            runeschema_dir: root.join("Binaries/Win64/ue4ss/Mods/RuneSchema").to_string_lossy().into_owned(),
            runeschema_mods_dir: root.join("Binaries/Win64/ue4ss/Mods/RuneSchema/mods").to_string_lossy().into_owned(),
            paks_dir: root.join("Content/Paks").to_string_lossy().into_owned(),
            mods_pak_dir: root.join("Content/Paks/~mods").to_string_lossy().into_owned(),
            saves_dir: root.join("Saved/SaveGames").to_string_lossy().into_owned(),
            character_saves_dir: Some(root.join("Saved/SaveCharacters").to_string_lossy().into_owned()),
            config_dir: root.join("Saved/Config/Windows").to_string_lossy().into_owned(),
            crashes_dir: root.join("Saved/Crashes").to_string_lossy().into_owned(),
            logs_dir: root.join("Saved/Logs").to_string_lossy().into_owned(),
            build_id: None,
            is_valid: true,
        };

        let src_inst = make_inst(&src_game);
        let dst_inst = make_inst(&dst_game);

        // Seed source mods, manifests, settings, and saves
        fs::create_dir_all(Path::new(&src_inst.ue4ss_mods_dir).join("SettingsMenu")).unwrap();
        fs::write(Path::new(&src_inst.ue4ss_mods_dir).join("mods.txt"), "SettingsMenu : 1\n").unwrap();
        fs::write(Path::new(&src_inst.ue4ss_mods_dir).join("SettingsMenu/settings.ini"), "[Menu]\nKey=F6\n").unwrap();
        fs::create_dir_all(Path::new(&src_inst.runeschema_mods_dir).join("DyeCore")).unwrap();
        fs::write(Path::new(&src_inst.runeschema_dir).join("runeschema.txt"), "DyeCore : 1\n").unwrap();
        fs::write(Path::new(&src_inst.runeschema_mods_dir).join("DyeCore/mod.json"), "{}").unwrap();
        fs::create_dir_all(&src_inst.mods_pak_dir).unwrap();
        fs::write(Path::new(&src_inst.mods_pak_dir).join("CoolPak_P.pak"), b"pakdata").unwrap();
        fs::create_dir_all(src_data.join("manifests")).unwrap();
        fs::write(src_data.join("manifests/dyecore.json"), "{\"id\":\"dyecore\"}").unwrap();
        fs::create_dir_all(&src_inst.config_dir).unwrap();
        fs::write(Path::new(&src_inst.config_dir).join("GameUserSettings.ini"), "FrameRateLimit=120\n").unwrap();
        fs::create_dir_all(&src_inst.saves_dir).unwrap();
        fs::write(Path::new(&src_inst.saves_dir).join("World1.sav"), b"worldbytes").unwrap();

        let opts = UsbBackupOptions {
            include_mods: true,
            include_game_settings: true,
            include_saves: true,
        };

        // Low-space preflight must fail cleanly
        assert!(write_backup_to_key_dir(&key_dir, &src_data, Some(&src_inst), &opts, Some(1024)).is_err());

        // Real backup succeeds
        let summary = write_backup_to_key_dir(&key_dir, &src_data, Some(&src_inst), &opts, Some(1024 * 1024 * 1024)).unwrap();
        assert_eq!(summary.mod_count, 3);
        assert!(summary.settings_file_count >= 2);
        assert_eq!(summary.save_file_count, 1);

        let loaded = read_backup_summary(&key_dir).unwrap();
        assert_eq!(loaded.mod_count, 3);
        assert!(loaded.has_mods && loaded.has_game_settings && loaded.has_saves);

        // Pre-seed destination GameUserSettings.ini to verify pre-restore backup is created
        fs::create_dir_all(&dst_inst.config_dir).unwrap();
        fs::write(Path::new(&dst_inst.config_dir).join("GameUserSettings.ini"), "FrameRateLimit=60\n").unwrap();

        let restored = restore_backup_from_key_dir(&key_dir, &dst_data, Some(&dst_inst), true, true, true).unwrap();
        assert_eq!(restored.restored_mods, 3);
        assert!(restored.restored_settings_files >= 2);
        assert_eq!(restored.restored_save_files, 1);
        assert_eq!(
            fs::read_to_string(Path::new(&dst_inst.config_dir).join("GameUserSettings.ini")).unwrap(),
            "FrameRateLimit=120\n"
        );
        assert!(Path::new(&dst_inst.runeschema_mods_dir).join("DyeCore/mod.json").is_file());
        assert!(Path::new(&dst_inst.mods_pak_dir).join("CoolPak_P.pak").is_file());
        assert!(dst_data.join("manifests/dyecore.json").is_file());
        assert!(Path::new(&dst_inst.saves_dir).join("World1.sav").is_file());
    }

    #[test]
    fn cross_store_links_persist_in_appdata_and_deduplicate_cleanly() {
        let tmp = tempfile::tempdir().unwrap();
        let data_dir = tmp.path();
        let initial = vec![
            CrossStoreLinkRecord {
                id: "link-712".into(),
                label: "Dragon Mounts".into(),
                nexus_mod_id: Some(712),
                nexus_url: None,
                curseforge_mod_id: Some(1520100),
                curseforge_url: Some("https://www.curseforge.com/runescape-dragonwilds/mods/dragon-mounts".into()),
                github_repo: None,
                updated_at: 100,
            },
            // Overlapping newer record adds GitHub repo — should merge into 1 link
            CrossStoreLinkRecord {
                id: "link-712-b".into(),
                label: "Dragon Mounts".into(),
                nexus_mod_id: Some(712),
                nexus_url: None,
                curseforge_mod_id: None,
                curseforge_url: None,
                github_repo: Some("Author/DragonMounts".into()),
                updated_at: 200,
            },
        ];
        let saved = save_cross_store_links_to_disk(data_dir, initial).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].nexus_mod_id, Some(712));
        assert_eq!(saved[0].curseforge_mod_id, Some(1520100));
        assert_eq!(saved[0].github_repo.as_deref(), Some("Author/DragonMounts"));
        assert!(data_dir.join(CROSS_STORE_LINKS_FILE).is_file());

        let reloaded = load_cross_store_links_from_disk(data_dir);
        assert_eq!(reloaded.len(), 1);
        assert_eq!(reloaded[0].curseforge_mod_id, Some(1520100));
        assert_eq!(reloaded[0].github_repo.as_deref(), Some("Author/DragonMounts"));
    }
}
