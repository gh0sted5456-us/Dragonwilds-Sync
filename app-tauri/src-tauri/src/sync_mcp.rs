//! Built-in local Model Context Protocol (MCP) server & internal AI context bridge.
//!
//! Binds strictly to `127.0.0.1:<port>` (never exposed on LAN), authenticates
//! requests with a per-install Bearer token using constant-time comparison, and
//! exposes full Dragonwilds: Sync capabilities over standard MCP JSON-RPC 2.0
//! (`POST /mcp`, `GET /health`) for Antigravity, Claude Desktop, Cursor, and
//! Sync's own built-in AI assistant:
//! - Profiles, Mods & Dedicated Servers
//! - Game Settings (`GameUserSettings.ini`) & Multi-Source Keybinds
//! - Full Mod Author Suite: Nexus/CurseForge page inspection & editing, BBCode/HTML
//!   updates, changelogs, bug triage, page templates, workspace links, mod packaging,
//!   Nexus v3 atomic S3 upload staging, publishing (Nexus / CurseForge / GitHub),
//!   and Nexus Collection export/push.

use crate::{author_publish, db::Database, game_config, mod_packager, AppError, AppResult, AppState};
use axum::{
    extract::State as AxumState,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    net::SocketAddr,
    path::{Component, Path, PathBuf},
    sync::Arc,
};
use subtle::ConstantTimeEq;
use tokio::{net::TcpListener, sync::Mutex, task::JoinHandle};

const DEFAULT_MCP_PORT: u16 = 47831;
const MCP_TOKEN_SETTING: &str = "sync_mcp_bearer_token";
const MCP_PORT_SETTING: &str = "sync_mcp_port";
const MCP_WRITES_SETTING: &str = "sync_mcp_allow_writes";
const MCP_ACCESS_LEVEL_SETTING: &str = "sync_mcp_access_level";
const MCP_AUTO_START_SETTING: &str = "sync_mcp_auto_start";
const MCP_DISABLED_TOOLS_SETTING: &str = "sync_mcp_disabled_tools";
const PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum McpAccessLevel {
    Read,
    Write,
    Full,
}

impl McpAccessLevel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Full => "full",
        }
    }

    fn from_str_opt(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "read" | "readonly" | "read-only" => Some(Self::Read),
            "write" | "local" | "draft" => Some(Self::Write),
            "full" | "full_control" | "full-control" | "admin" => Some(Self::Full),
            _ => None,
        }
    }

    fn permits(self, required: McpAccessLevel) -> bool {
        match (self, required) {
            (Self::Full, _) => true,
            (Self::Write, Self::Read | Self::Write) => true,
            (Self::Read, Self::Read) => true,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolSummary {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub mutates: bool,
    /// Minimum access level required: "read" | "write" | "full"
    #[serde(default)]
    pub tier: String,
    /// Whether this tool's individual rule toggle is ON
    #[serde(default)]
    pub rule_enabled: bool,
    /// Whether this tool is currently callable (rule_enabled && access_level permits tier)
    #[serde(default)]
    pub active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub port: u16,
    pub endpoint: String,
    pub token: String,
    pub allow_writes: bool,
    pub access_level: String,
    pub auto_start: bool,
    pub disabled_tools: Vec<String>,
    pub tools: Vec<McpToolSummary>,
    pub client_config_json: String,
}

struct RunningMcp {
    port: u16,
    handle: JoinHandle<()>,
}

pub struct McpServerManager {
    inner: Mutex<Option<RunningMcp>>,
}

impl McpServerManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub async fn stop(&self) {
        let mut guard = self.inner.lock().await;
        if let Some(running) = guard.take() {
            running.handle.abort();
        }
    }
}

#[derive(Clone)]
struct HttpMcpState {
    db: Arc<Database>,
    data_dir: PathBuf,
    app: Option<tauri::AppHandle>,
    token: String,
}

fn generate_bearer_token() -> String {
    let mut bytes = [0u8; 24];
    let _ = getrandom::fill(&mut bytes);
    format!("dwsync_{}", hex::encode(bytes))
}

fn get_or_create_token(db: &Database) -> AppResult<String> {
    if let Ok(Some(existing)) = db.get_setting(MCP_TOKEN_SETTING) {
        let trimmed = existing.trim();
        if trimmed.len() >= 24 {
            return Ok(trimmed.to_string());
        }
    }
    let token = generate_bearer_token();
    let _ = db.set_setting(MCP_TOKEN_SETTING, &token);
    Ok(token)
}

fn get_saved_port(db: &Database) -> u16 {
    db.get_setting(MCP_PORT_SETTING)
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|p| *p >= 1024)
        .unwrap_or(DEFAULT_MCP_PORT)
}

fn get_access_level(db: &Database) -> McpAccessLevel {
    if let Ok(Some(raw)) = db.get_setting(MCP_ACCESS_LEVEL_SETTING) {
        if let Some(level) = McpAccessLevel::from_str_opt(&raw) {
            return level;
        }
    }
    // Migrate legacy allow_writes boolean cleanly
    match db.get_setting(MCP_WRITES_SETTING).ok().flatten() {
        Some(s) if s.trim() == "false" => McpAccessLevel::Read,
        _ => McpAccessLevel::Full,
    }
}

fn get_allow_writes(db: &Database) -> bool {
    get_access_level(db) != McpAccessLevel::Read
}

fn get_auto_start(db: &Database) -> bool {
    db.get_setting(MCP_AUTO_START_SETTING)
        .ok()
        .flatten()
        .map(|s| s.trim() == "true" || s.trim() == "1")
        .unwrap_or(false)
}

fn get_disabled_tools(db: &Database) -> std::collections::BTreeSet<String> {
    db.get_setting(MCP_DISABLED_TOOLS_SETTING)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .map(|list| list.into_iter().collect())
        .unwrap_or_default()
}

fn save_disabled_tools(db: &Database, disabled: &std::collections::BTreeSet<String>) {
    let vec: Vec<&String> = disabled.iter().collect();
    if let Ok(json) = serde_json::to_string(&vec) {
        let _ = db.set_setting(MCP_DISABLED_TOOLS_SETTING, &json);
    }
}

fn tool_definitions() -> Vec<Value> {
    vec![
        // ---- Core, Profiles & Servers ----
        json!({
            "name": "sync_get_status",
            "description": "Returns Dragonwilds: Sync version, active storefront, active profile, configured dedicated servers, MCP write-mode status, and connected account status (never exposes secrets).",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sync_list_profiles",
            "description": "Lists all configured Dragonwilds: Sync mod profiles and server profiles.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sync_list_mods",
            "description": "Lists all installed mods in the active profile (or a specified profile_id) with version, author, lane, enabled state, and Nexus ID.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "profile_id": { "type": "string", "description": "Optional profile ID; defaults to the currently active profile." }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_toggle_mod",
            "description": "[Write] Enables or disables a mod inside a profile.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "profile_id": { "type": "string", "description": "Profile ID (defaults to active profile if omitted)." },
                    "mod_id": { "type": "string", "description": "Mod record ID." },
                    "enabled": { "type": "boolean", "description": "Whether the mod should be enabled." }
                },
                "required": ["mod_id", "enabled"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_list_servers",
            "description": "Lists all configured dedicated server worlds with install paths, ports, bound profiles, and max players.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),

        // ---- Game Settings & Keybinds ----
        json!({
            "name": "sync_get_game_settings",
            "description": "Reads RuneScape: Dragonwilds GameUserSettings.ini and Engine.ini for the active (or specified) storefront.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "platform": { "type": "string", "description": "Optional storefront: steam, epic, or gamepass." }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_update_game_settings",
            "description": "[Write] Surgically updates one or more keys in Dragonwilds GameUserSettings.ini (and/or Engine.ini) with automatic backup.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "platform": { "type": "string", "description": "Optional storefront: steam, epic, or gamepass." },
                    "updates": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "section": { "type": "string" },
                                "key": { "type": "string" },
                                "value": { "type": "string" }
                            },
                            "required": ["section", "key", "value"]
                        }
                    },
                    "engine_ini_text": { "type": "string", "description": "Optional full Engine.ini replacement." }
                },
                "required": ["updates"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_list_keybinds",
            "description": "Scans all Dragonwilds game keybinds, Settings Menu keybinds (settings.ini & sm.json), Mod Menu keybinds (modmenu.json & configs), and UE4SS hotkeys, including conflict detection.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "platform": { "type": "string", "description": "Optional storefront: steam, epic, or gamepass." }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_remap_keybind",
            "description": "[Write] Dynamically remaps a Game, Settings Menu, Mod Menu, or UE4SS keybind by ID to a new key and writes it to the backing INI/JSON/Lua file.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Keybind ID returned by sync_list_keybinds." },
                    "new_key": { "type": "string", "description": "New key name (e.g. F6, F8, SpaceBar, LeftShift, K, MouseLeft)." },
                    "modifiers": { "type": "array", "items": { "type": "string" }, "description": "Optional modifiers like Shift, Ctrl, Alt." },
                    "platform": { "type": "string" }
                },
                "required": ["id", "new_key"],
                "additionalProperties": false
            }
        }),

        // ---- Mod Author: Discovery, Pages, Changelogs, Bugs, Workspace, Templates ----
        json!({
            "name": "sync_list_workspace_mods",
            "description": "Lists saved Mod Author workspace links (Nexus <-> CurseForge <-> GitHub <-> Local load-order bindings) and porting parity.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sync_save_workspace_link",
            "description": "[Write] Creates or updates a Mod Author workspace link connecting a Nexus mod, CurseForge project, GitHub repo, and local folder.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "link": { "type": "object", "description": "AuthorWorkspaceLink object (displayName, nexusModId, nexusV3Id, curseforgeProjectId, githubRepo, localFolder, etc.)." }
                },
                "required": ["link"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_list_nexus_mods",
            "description": "Lists all Nexus Mods authored or team-owned by the connected account (including unpublished drafts).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "only_dragonwilds": { "type": "boolean", "description": "Defaults to true." },
                    "force_refresh": { "type": "boolean", "description": "Bypass 3-minute cache if true." }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_get_nexus_mod",
            "description": "Fetches full live Nexus mod page details: name, summary, BBCode description, version, category, gallery images, and metadata.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "v3_mod_id": { "type": "string" },
                    "game_scoped_mod_id": { "type": "integer" },
                    "game_domain": { "type": "string", "description": "Defaults to runescapedragonwilds." },
                    "force_refresh": { "type": "boolean" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_list_nexus_files",
            "description": "Lists all live, old, and archived Nexus v3 file slots for an authored mod.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "v3_mod_id": { "type": "string" },
                    "game_scoped_mod_id": { "type": "integer" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_get_curseforge_mod",
            "description": "Fetches live CurseForge project details, HTML description, summary, and screenshots by Project ID or URL.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project_id_or_url": { "type": "string" }
                },
                "required": ["project_id_or_url"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_update_nexus_page",
            "description": "[Write] Updates a live or draft Nexus Mods page directly (name, summary, BBCode description, version, category, AI disclosure, permissions, etc.).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": {
                        "type": "object",
                        "description": "NexusPageUpdateRequest object (modId, gameDomain, name, summary, description, version, categoryId, adult, etc.)."
                    }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_add_nexus_changelog",
            "description": "[Write] Appends a version changelog to a Nexus mod via Nexus v3 API.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "v3_mod_id": { "type": "string" },
                    "game_scoped_mod_id": { "type": "integer" },
                    "version": { "type": "string" },
                    "changelog": { "type": "string" }
                },
                "required": ["version", "changelog"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_list_nexus_bugs",
            "description": "Lists bug reports on an authored Nexus mod (optionally filtered by status).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "v3_mod_id": { "type": "string" },
                    "game_scoped_mod_id": { "type": "integer" },
                    "state_filter": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_reply_nexus_bug",
            "description": "[Write] Posts an author reply to a Nexus mod bug report.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bug_id": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["bug_id", "content"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_list_page_templates",
            "description": "Lists custom Mod Author page templates saved locally in Sync.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sync_save_page_template",
            "description": "[Write] Creates or updates a reusable Mod Author page template (BBCode, HTML, or Markdown).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "template": { "type": "object", "description": "AuthorPageTemplate object (id, name, format, summary, body)." }
                },
                "required": ["template"],
                "additionalProperties": false
            }
        }),

        // ---- Mod Author: Packaging, Staging, Publishing & Collections ----
        json!({
            "name": "sync_author_package_mod",
            "description": "[Write] Packages a local mod folder into a clean distributable ZIP with dragonwilds-sync.json, ID.txt, mod.json requires sync, and license check.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "PackageModRequest object (sourcePath, outputZipPath, lane, modName, version, author, manifest, etc.)." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_stage_nexus_upload",
            "description": "[Write] Uploads a mod archive to Nexus v3 S3 staging without publishing yet, returning stagedUploadId for atomic multi-file or multi-mod releases.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "archive_path": { "type": "string", "description": "Absolute local path to the .zip/.7z/.rar archive." }
                },
                "required": ["archive_path"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_publish_nexus",
            "description": "[Write] Publishes a file update or new file slot to Nexus Mods v3 (supports pre-staged stagedUploadId, changelog, archivePrevious, updateModVersion).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "NexusPublishRequest object." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_publish_curseforge",
            "description": "[Write] Uploads and publishes a mod archive to CurseForge Author API.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "CurseForgePublishRequest object." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_publish_github",
            "description": "[Write] Creates/updates a GitHub release and uploads the mod archive + SHA-256 checksum.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "GitHubPublishRequest object." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_export_collection",
            "description": "[Write] Builds a Nexus Mod Collection bundle ZIP from a list of mods, phases, and metadata.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "NexusCollectionExportRequest object." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_author_push_collection",
            "description": "[Write] Pushes a Nexus Mod Collection revision live to Nexus.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "request": { "type": "object", "description": "NexusCollectionPushRequest object." }
                },
                "required": ["request"],
                "additionalProperties": false
            }
        }),

        // ---- Shared AI Docs ----
        json!({
            "name": "sync_list_shared_docs",
            "description": "Lists text and Markdown files stored in Dragonwilds: Sync's shared AI context folder (ai-shared).",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sync_read_shared_doc",
            "description": "Reads a single text/Markdown file from Sync's ai-shared context folder (secrets and local usernames are automatically redacted).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Relative filename inside ai-shared." }
                },
                "required": ["filename"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sync_write_shared_doc",
            "description": "[Write] Saves a text/Markdown/BBCode draft or spec inside Sync's ai-shared folder so the user or Sync AI can review it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filename": { "type": "string", "description": "Relative filename (e.g. my-mod-description.md)." },
                    "content": { "type": "string", "description": "File text content." }
                },
                "required": ["filename", "content"],
                "additionalProperties": false
            }
        }),
    ]
}

fn tool_category(name: &str) -> (&'static str, McpAccessLevel) {
    let tier = match name {
        // Live remote / public publishing & moderation actions require Full Control
        "sync_author_update_nexus_page"
        | "sync_author_add_nexus_changelog"
        | "sync_author_reply_nexus_bug"
        | "sync_author_publish_nexus"
        | "sync_author_publish_curseforge"
        | "sync_author_publish_github"
        | "sync_author_push_collection" => McpAccessLevel::Full,
        // Local config, profile, packaging, template & private staging writes require Write
        "sync_toggle_mod"
        | "sync_update_game_settings"
        | "sync_remap_keybind"
        | "sync_save_workspace_link"
        | "sync_save_page_template"
        | "sync_author_package_mod"
        | "sync_author_stage_nexus_upload"
        | "sync_author_export_collection"
        | "sync_write_shared_doc" => McpAccessLevel::Write,
        _ => McpAccessLevel::Read,
    };
    let cat = if name.starts_with("sync_author_") || name.contains("workspace") || name.contains("template") {
        "Mod Author"
    } else if name.contains("game_settings") || name.contains("keybind") {
        "Game & Keybinds"
    } else if name.contains("shared_doc") {
        "AI Context"
    } else {
        "Launcher"
    };
    (cat, tier)
}

fn tool_summaries(db: &Database) -> Vec<McpToolSummary> {
    let level = get_access_level(db);
    let disabled = get_disabled_tools(db);
    tool_definitions()
        .into_iter()
        .filter_map(|v| {
            let name = v.get("name")?.as_str()?.to_string();
            let description = v.get("description")?.as_str()?.to_string();
            let (cat, tier) = tool_category(&name);
            let rule_enabled = !disabled.contains(&name);
            let active = rule_enabled && level.permits(tier);
            Some(McpToolSummary {
                name,
                description,
                category: cat.to_string(),
                mutates: tier != McpAccessLevel::Read,
                tier: tier.as_str().to_string(),
                rule_enabled,
                active,
            })
        })
        .collect()
}

fn build_client_config_json(port: u16, token: &str) -> String {
    serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "dragonwilds-sync": {
                "url": format!("http://127.0.0.1:{port}/mcp"),
                "headers": {
                    "Authorization": format!("Bearer {token}")
                }
            }
        }
    }))
    .unwrap_or_default()
}

fn safe_shared_doc_path(data_dir: &Path, filename: &str) -> Result<PathBuf, String> {
    let trimmed = filename.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.len() > 240 {
        return Err("Invalid filename.".into());
    }
    let rel = Path::new(&trimmed);
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return Err("Filename must stay inside ai-shared.".into());
    }
    Ok(data_dir.join("ai-shared").join(rel))
}

fn read_shared_doc_safe(data_dir: &Path, filename: &str) -> Result<String, String> {
    let root = data_dir.join("ai-shared");
    let canonical_root =
        fs::canonicalize(&root).map_err(|_| "Shared AI folder not initialized.".to_string())?;
    let candidate = safe_shared_doc_path(data_dir, filename)?;
    let meta =
        fs::symlink_metadata(&candidate).map_err(|_| format!("File not found: {filename}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err("Symlinks and directories cannot be read.".into());
    }
    let canonical = fs::canonicalize(&candidate).map_err(|_| "Unreadable file.".to_string())?;
    if !canonical.starts_with(&canonical_root) {
        return Err("Path escapes ai-shared folder.".into());
    }
    let raw = fs::read(&canonical).map_err(|e| format!("Failed reading file: {e}"))?;
    let text = String::from_utf8_lossy(&raw);
    let mut cleaned = crate::crash_assistant::scrub(&text);
    if cleaned.len() > 24 * 1024 {
        let mut cut = 24 * 1024;
        while !cleaned.is_char_boundary(cut) {
            cut -= 1;
        }
        cleaned.truncate(cut);
        cleaned.push_str("\n[truncated]");
    }
    Ok(cleaned)
}

fn write_shared_doc_safe(data_dir: &Path, filename: &str, content: &str) -> Result<PathBuf, String> {
    if content.len() > 512 * 1024 {
        return Err("Content exceeds 512 KiB limit for ai-shared documents.".into());
    }
    let root = data_dir.join("ai-shared");
    fs::create_dir_all(&root).map_err(|e| format!("Failed creating ai-shared: {e}"))?;
    let candidate = safe_shared_doc_path(data_dir, filename)?;
    if let Some(parent) = candidate.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating subfolder: {e}"))?;
    }
    fs::write(&candidate, content).map_err(|e| format!("Failed writing file: {e}"))?;
    Ok(candidate)
}

fn resolve_game_paths_for_mcp(
    db: &Database,
    platform_override: Option<&str>,
) -> (String, Option<PathBuf>, Option<PathBuf>) {
    let plat = platform_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase)
        .or_else(|| db.get_setting("active_platform").ok().flatten())
        .unwrap_or_else(|| "steam".into());
    let steam_ovr = db.get_setting("steam_root_override").ok().flatten().filter(|s| !s.trim().is_empty());
    let epic_ovr = db.get_setting("epic_root_override").ok().flatten().filter(|s| !s.trim().is_empty());
    let gp_ovr = db.get_setting("gamepass_root_override").ok().flatten().filter(|s| !s.trim().is_empty());
    let dummy_settings = crate::models::AppSettings {
        setup_pending: false,
        active_platform: crate::models::GamePlatform::from_str_lossy(&plat),
        steam_root_override: steam_ovr,
        epic_root_override: epic_ovr,
        gamepass_root_override: gp_ovr,
        staging_dir: String::new(),
        backups_dir: String::new(),
        auto_backup_saves_on_switch: false,
        nexus_api_key_configured: false,
        curseforge_api_key_configured: false,
        nxm_registered: false,
        curseforge_handler_registered: false,
        sync_port: 4318,
        lan_discovery_enabled: false,
    };
    let inst = crate::game_detect::active_installation(&dummy_settings)
        .ok()
        .filter(|i| i.is_valid);
    let ue4ss = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_dir));
    let ue4ss_mods = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_mods_dir));
    (plat, ue4ss, ue4ss_mods)
}

async fn execute_mcp_tool(
    db: &Database,
    data_dir: &Path,
    app: Option<&tauri::AppHandle>,
    tool_name: &str,
    args: &Value,
) -> Result<Value, String> {
    let (_, required_tier) = tool_category(tool_name);
    let current_level = get_access_level(db);
    if !current_level.permits(required_tier) {
        let needed_label = match required_tier {
            McpAccessLevel::Read => "Read",
            McpAccessLevel::Write => "Write",
            McpAccessLevel::Full => "Full Control",
        };
        return Err(format!(
            "MCP tool '{tool_name}' requires '{needed_label}' permission (current MCP mode: '{}'). Update MCP access in Settings → Integrations → MCP Server.",
            current_level.as_str()
        ));
    }
    if get_disabled_tools(db).contains(tool_name) {
        return Err(format!(
            "MCP tool '{tool_name}' is individually disabled in Settings → Integrations → MCP Server."
        ));
    }

    match tool_name {
        "sync_get_status" => {
            let active_platform = db
                .get_setting("active_platform")
                .ok()
                .flatten()
                .unwrap_or_else(|| "steam".into());
            let profiles = db.list_profiles().unwrap_or_default();
            let servers = db.list_server_worlds().unwrap_or_default();
            let active = profiles
                .iter()
                .find(|p| p.is_active && p.store_platform.as_str().eq_ignore_ascii_case(&active_platform))
                .or_else(|| {
                    profiles
                        .iter()
                        .find(|p| p.store_platform.as_str().eq_ignore_ascii_case(&active_platform))
                })
                .or_else(|| profiles.iter().find(|p| p.is_active));
            let nexus_user = db
                .get_setting("verified_nexus_username")
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty());
            Ok(json!({
                "app": "Dragonwilds: Sync",
                "version": env!("CARGO_PKG_VERSION"),
                "activeStorefront": active_platform,
                "activeProfile": active.map(|p| json!({ "id": p.id, "name": p.name, "storePlatform": p.store_platform })),
                "profileCount": profiles.len(),
                "serverWorldCount": servers.len(),
                "mcpAllowWrites": get_allow_writes(db),
                "mcpAccessLevel": get_access_level(db).as_str(),
                "mcpAutoStart": get_auto_start(db),
                "nexusConnected": crate::nexus::get_api_key().is_some(),
                "nexusUsername": nexus_user,
                "curseforgeCatalogConnected": crate::curseforge::get_curseforge_api_key().is_some(),
            }))
        }
        "sync_list_profiles" => {
            let profiles = db.list_profiles().map_err(|e| e.to_string())?;
            let list: Vec<Value> = profiles
                .into_iter()
                .map(|p| {
                    json!({
                        "id": p.id,
                        "name": p.name,
                        "description": p.description,
                        "isActive": p.is_active,
                        "storePlatform": p.store_platform,
                        "isServerProfile": p.is_server_profile,
                        "serverWorldId": p.server_world_id,
                    })
                })
                .collect();
            Ok(json!({ "profiles": list }))
        }
        "sync_list_mods" => {
            let profiles = db.list_profiles().map_err(|e| e.to_string())?;
            let target_id = args
                .get("profile_id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| profiles.iter().find(|p| p.is_active).map(|p| p.id.clone()));
            let Some(pid) = target_id else {
                return Ok(json!({ "mods": [], "note": "No active profile selected." }));
            };
            let entries = db.list_profile_mods(&pid).map_err(|e| e.to_string())?;
            let mods: Vec<Value> = entries
                .into_iter()
                .map(|e| {
                    json!({
                        "id": e.mod_record.id,
                        "name": e.mod_record.name,
                        "folderName": e.mod_record.folder_name,
                        "version": e.mod_record.version,
                        "author": e.mod_record.author,
                        "lane": e.mod_record.lane,
                        "enabled": e.enabled,
                        "loadOrder": e.sort_order,
                        "nexusModId": e.mod_record.nexus_mod_id,
                    })
                })
                .collect();
            Ok(json!({ "profileId": pid, "count": mods.len(), "mods": mods }))
        }
        "sync_toggle_mod" => {
            let profiles = db.list_profiles().map_err(|e| e.to_string())?;
            let pid = args
                .get("profile_id")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| profiles.iter().find(|p| p.is_active).map(|p| p.id.clone()))
                .ok_or_else(|| "No active profile found.".to_string())?;
            let mod_id = args
                .get("mod_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: mod_id".to_string())?;
            let enabled = args
                .get("enabled")
                .and_then(|v| v.as_bool())
                .ok_or_else(|| "Missing required argument: enabled".to_string())?;
            db.set_profile_mod_enabled(&pid, mod_id, enabled)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "profileId": pid, "modId": mod_id, "enabled": enabled }))
        }
        "sync_list_servers" => {
            let worlds = db.list_server_worlds().map_err(|e| e.to_string())?;
            serde_json::to_value(json!({ "count": worlds.len(), "servers": worlds }))
                .map_err(|e| e.to_string())
        }
        "sync_get_game_settings" => {
            let (plat, _, _) =
                resolve_game_paths_for_mcp(db, args.get("platform").and_then(|v| v.as_str()));
            let snap = game_config::read_game_settings_impl(&plat).map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        "sync_update_game_settings" => {
            let (plat, _, _) =
                resolve_game_paths_for_mcp(db, args.get("platform").and_then(|v| v.as_str()));
            let updates: Vec<game_config::IniKeyValue> = serde_json::from_value(
                args.get("updates").cloned().unwrap_or_else(|| json!([])),
            )
            .map_err(|e| format!("Invalid updates array: {e}"))?;
            let eng = args.get("engine_ini_text").and_then(|v| v.as_str());
            let snap = game_config::save_game_settings_impl(&plat, &updates, eng)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        "sync_list_keybinds" => {
            let (plat, ue4ss, ue4ss_mods) =
                resolve_game_paths_for_mcp(db, args.get("platform").and_then(|v| v.as_str()));
            let snap = game_config::scan_all_keybinds_impl(
                &plat,
                ue4ss.as_deref(),
                ue4ss_mods.as_deref(),
            )
            .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        "sync_remap_keybind" => {
            let (plat, ue4ss, ue4ss_mods) =
                resolve_game_paths_for_mcp(db, args.get("platform").and_then(|v| v.as_str()));
            let id = args
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: id".to_string())?;
            let new_key = args
                .get("new_key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: new_key".to_string())?;
            let modifiers: Vec<String> = args
                .get("modifiers")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let snap = game_config::save_keybind_remap_impl(
                &plat,
                ue4ss.as_deref(),
                ue4ss_mods.as_deref(),
                id,
                new_key,
                &modifiers,
            )
            .map_err(|e| e.to_string())?;
            serde_json::to_value(snap).map_err(|e| e.to_string())
        }
        "sync_list_workspace_mods" => {
            let links = author_publish::load_workspace_links_for_mcp(data_dir).unwrap_or_default();
            Ok(json!({ "count": links.len(), "links": links }))
        }
        "sync_save_workspace_link" => {
            let raw = args
                .get("link")
                .cloned()
                .ok_or_else(|| "Missing required argument: link".to_string())?;
            let link: author_publish::AuthorWorkspaceLink =
                serde_json::from_value(raw).map_err(|e| format!("Invalid workspace link: {e}"))?;
            let list = author_publish::save_workspace_link_for_mcp(data_dir, link)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "count": list.len(), "links": list }))
        }
        "sync_author_list_nexus_mods" => {
            let only_dw = args.get("only_dragonwilds").and_then(|v| v.as_bool());
            let force = args.get("force_refresh").and_then(|v| v.as_bool());
            let mods = author_publish::author_list_nexus_mods(only_dw, force)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "count": mods.len(), "mods": mods }))
        }
        "sync_author_get_nexus_mod" => {
            let v3_id = args.get("v3_mod_id").and_then(|v| v.as_str()).map(str::to_string);
            let scoped = args.get("game_scoped_mod_id").and_then(|v| v.as_i64());
            let domain = args.get("game_domain").and_then(|v| v.as_str()).map(str::to_string);
            let force = args.get("force_refresh").and_then(|v| v.as_bool());
            let details =
                author_publish::author_get_nexus_mod_details(v3_id, scoped, domain, force)
                    .await
                    .map_err(|e| e.to_string())?;
            serde_json::to_value(details).map_err(|e| e.to_string())
        }
        "sync_author_list_nexus_files" => {
            let v3_id = args.get("v3_mod_id").and_then(|v| v.as_str()).map(str::to_string);
            let scoped = args.get("game_scoped_mod_id").and_then(|v| v.as_i64());
            let (resolved_id, slots) =
                author_publish::author_list_nexus_mod_files(v3_id, scoped)
                    .await
                    .map_err(|e| e.to_string())?;
            Ok(json!({ "v3ModId": resolved_id, "count": slots.len(), "files": slots }))
        }
        "sync_author_get_curseforge_mod" => {
            let input = args
                .get("project_id_or_url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: project_id_or_url".to_string())?
                .to_string();
            let details = author_publish::author_get_curseforge_mod_details(input)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(details).map_err(|e| e.to_string())
        }
        "sync_author_update_nexus_page" => {
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::NexusPageUpdateRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid NexusPageUpdateRequest: {e}"))?;
            let res = author_publish::author_update_nexus_mod_page(req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_add_nexus_changelog" => {
            let v3_id = args.get("v3_mod_id").and_then(|v| v.as_str()).map(str::to_string);
            let scoped = args.get("game_scoped_mod_id").and_then(|v| v.as_i64());
            let version = args
                .get("version")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: version".to_string())?
                .to_string();
            let changelog = args
                .get("changelog")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: changelog".to_string())?
                .to_string();
            let res =
                author_publish::author_add_nexus_changelog(v3_id, scoped, version, changelog)
                    .await
                    .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_list_nexus_bugs" => {
            let v3_id = args
                .get("v3_mod_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let scoped = args.get("game_scoped_mod_id").and_then(|v| v.as_i64());
            let filter = args.get("state_filter").and_then(|v| v.as_str()).map(str::to_string);
            let bugs = author_publish::author_list_nexus_mod_bugs(v3_id, filter, scoped)
                .await
                .map_err(|e| e.to_string())?;
            Ok(json!({ "count": bugs.len(), "bugs": bugs }))
        }
        "sync_author_reply_nexus_bug" => {
            let bug_id = args
                .get("bug_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: bug_id".to_string())?
                .to_string();
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: content".to_string())?
                .to_string();
            let res = author_publish::author_reply_nexus_mod_bug(bug_id, content)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_list_page_templates" => {
            let templates = author_publish::load_page_templates_for_mcp(data_dir).unwrap_or_default();
            Ok(json!({ "count": templates.len(), "templates": templates }))
        }
        "sync_save_page_template" => {
            let raw = args
                .get("template")
                .cloned()
                .ok_or_else(|| "Missing required argument: template".to_string())?;
            let tpl: author_publish::AuthorPageTemplate =
                serde_json::from_value(raw).map_err(|e| format!("Invalid template: {e}"))?;
            let list = author_publish::save_page_template_for_mcp(data_dir, tpl)
                .map_err(|e| e.to_string())?;
            Ok(json!({ "ok": true, "count": list.len(), "templates": list }))
        }
        "sync_author_package_mod" => {
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: mod_packager::PackageModRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid PackageModRequest: {e}"))?;
            let res = tokio::task::spawn_blocking(move || mod_packager::build_package(&req))
                .await
                .map_err(|e| format!("Packaging task failed: {e}"))?
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_stage_nexus_upload" => {
            let app_handle = app
                .cloned()
                .ok_or_else(|| "App handle unavailable for Nexus upload staging.".to_string())?;
            let archive_path = args
                .get("archive_path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: archive_path".to_string())?
                .to_string();
            let staged = author_publish::author_stage_nexus_upload(app_handle, archive_path)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(staged).map_err(|e| e.to_string())
        }
        "sync_author_publish_nexus" => {
            let app_handle = app
                .cloned()
                .ok_or_else(|| "App handle unavailable for Nexus publishing.".to_string())?;
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::NexusPublishRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid NexusPublishRequest: {e}"))?;
            let res = author_publish::author_publish_nexus(app_handle, req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_publish_curseforge" => {
            let app_handle = app
                .cloned()
                .ok_or_else(|| "App handle unavailable for CurseForge publishing.".to_string())?;
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::CurseForgePublishRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid CurseForgePublishRequest: {e}"))?;
            let res = author_publish::author_publish_curseforge(app_handle, req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_publish_github" => {
            let app_handle = app
                .cloned()
                .ok_or_else(|| "App handle unavailable for GitHub publishing.".to_string())?;
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::GitHubPublishRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid GitHubPublishRequest: {e}"))?;
            let res = author_publish::author_publish_github(app_handle, req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_export_collection" => {
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::NexusCollectionExportRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid NexusCollectionExportRequest: {e}"))?;
            let res = author_publish::author_export_nexus_collection(req)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_author_push_collection" => {
            let app_handle = app
                .cloned()
                .ok_or_else(|| "App handle unavailable for Collection push.".to_string())?;
            let raw = args
                .get("request")
                .cloned()
                .ok_or_else(|| "Missing required argument: request".to_string())?;
            let req: author_publish::NexusCollectionPushRequest = serde_json::from_value(raw)
                .map_err(|e| format!("Invalid NexusCollectionPushRequest: {e}"))?;
            let res = author_publish::author_push_nexus_collection(app_handle, req)
                .await
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "sync_list_shared_docs" => {
            let root = data_dir.join("ai-shared");
            let mut files = Vec::new();
            if let Ok(rd) = fs::read_dir(&root) {
                for entry in rd.flatten() {
                    if let Ok(md) = entry.metadata() {
                        if md.is_file() {
                            files.push(json!({
                                "name": entry.file_name().to_string_lossy(),
                                "sizeBytes": md.len(),
                            }));
                        }
                    }
                }
            }
            Ok(json!({ "files": files }))
        }
        "sync_read_shared_doc" => {
            let fname = args
                .get("filename")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: filename".to_string())?;
            let content = read_shared_doc_safe(data_dir, fname)?;
            Ok(json!({ "filename": fname, "content": content }))
        }
        "sync_write_shared_doc" => {
            let fname = args
                .get("filename")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: filename".to_string())?;
            let content = args
                .get("content")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required argument: content".to_string())?;
            let written = write_shared_doc_safe(data_dir, fname, content)?;
            Ok(json!({ "ok": true, "filename": fname, "path": written.to_string_lossy() }))
        }
        other => Err(format!("Unknown MCP tool: {other}")),
    }
}

async fn handle_jsonrpc(
    db: &Database,
    data_dir: &Path,
    app: Option<&tauri::AppHandle>,
    req: &Value,
) -> Value {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": {
                    "name": "dragonwilds-sync",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        }),
        "notifications/initialized" | "ping" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {}
        }),
        "tools/list" => {
            let level = get_access_level(db);
            let disabled = get_disabled_tools(db);
            let visible: Vec<Value> = tool_definitions()
                .into_iter()
                .filter(|t| {
                    let Some(name) = t.get("name").and_then(|v| v.as_str()) else {
                        return false;
                    };
                    let (_, tier) = tool_category(name);
                    !disabled.contains(name) && level.permits(tier)
                })
                .collect();
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": visible }
            })
        }
        "tools/call" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match execute_mcp_tool(db, data_dir, app, name, &args).await {
                Ok(payload) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
                        }],
                        "isError": false
                    }
                }),
                Err(msg) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": msg }],
                        "isError": true
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {method}") }
        }),
    }
}

async fn mcp_health() -> Json<Value> {
    Json(json!({
        "ok": true,
        "server": "dragonwilds-sync-mcp",
        "version": env!("CARGO_PKG_VERSION"),
        "toolCount": tool_definitions().len()
    }))
}

async fn mcp_rpc_handler(
    AxumState(state): AxumState<HttpMcpState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    let ok = auth.as_bytes().len() == state.token.as_bytes().len()
        && bool::from(auth.as_bytes().ct_eq(state.token.as_bytes()));
    if !ok {
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(Json(
        handle_jsonrpc(&state.db, &state.data_dir, state.app.as_ref(), &body).await,
    ))
}

async fn start_mcp_internal(
    app: tauri::AppHandle,
    db: Arc<Database>,
    data_dir: PathBuf,
    mcp: Arc<McpServerManager>,
    port: Option<u16>,
) -> AppResult<u16> {
    let bind_port = port
        .filter(|p| *p >= 1024)
        .unwrap_or_else(|| get_saved_port(&db));
    let token = get_or_create_token(&db)?;
    let _ = db.set_setting(MCP_PORT_SETTING, &bind_port.to_string());

    let mut guard = mcp.inner.lock().await;
    if let Some(prev) = guard.take() {
        prev.handle.abort();
    }
    let addr = SocketAddr::from(([127, 0, 0, 1], bind_port));
    let listener = TcpListener::bind(addr).await.map_err(|e| {
        AppError::Config(format!(
            "Could not start Sync MCP server on 127.0.0.1:{bind_port}: {e}"
        ))
    })?;
    let http_state = HttpMcpState {
        db,
        data_dir,
        app: Some(app),
        token,
    };
    let router = Router::new()
        .route("/health", get(mcp_health))
        .route("/mcp", post(mcp_rpc_handler))
        .with_state(http_state);
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    *guard = Some(RunningMcp {
        port: bind_port,
        handle,
    });
    Ok(bind_port)
}

/// Automatically boots the local MCP server on app startup when the user opted in.
pub fn auto_start_if_enabled(app: tauri::AppHandle) {
    use tauri::Manager;
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if !get_auto_start(&state.db) {
        return;
    }
    let db = Arc::clone(&state.db);
    let data_dir = state.data_dir.clone();
    let mcp = Arc::clone(&state.mcp);
    tauri::async_runtime::spawn(async move {
        let _ = start_mcp_internal(app, db, data_dir, mcp, None).await;
    });
}

#[tauri::command]
pub async fn mcp_server_status(state: tauri::State<'_, AppState>) -> AppResult<McpServerStatus> {
    let token = get_or_create_token(&state.db)?;
    let guard = state.mcp.inner.lock().await;
    let (running, port) = match guard.as_ref() {
        Some(r) => (true, r.port),
        None => (false, get_saved_port(&state.db)),
    };
    let level = get_access_level(&state.db);
    let disabled_tools: Vec<String> = get_disabled_tools(&state.db).into_iter().collect();
    Ok(McpServerStatus {
        running,
        port,
        endpoint: format!("http://127.0.0.1:{port}/mcp"),
        client_config_json: build_client_config_json(port, &token),
        token,
        allow_writes: level != McpAccessLevel::Read,
        access_level: level.as_str().to_string(),
        auto_start: get_auto_start(&state.db),
        disabled_tools,
        tools: tool_summaries(&state.db),
    })
}

#[tauri::command]
pub async fn mcp_server_set_write_mode(
    state: tauri::State<'_, AppState>,
    allow_writes: bool,
) -> AppResult<McpServerStatus> {
    let next = if allow_writes {
        McpAccessLevel::Full
    } else {
        McpAccessLevel::Read
    };
    let _ = state.db.set_setting(MCP_ACCESS_LEVEL_SETTING, next.as_str());
    let _ = state
        .db
        .set_setting(MCP_WRITES_SETTING, if allow_writes { "true" } else { "false" });
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_set_access_level(
    state: tauri::State<'_, AppState>,
    access_level: String,
) -> AppResult<McpServerStatus> {
    let level = McpAccessLevel::from_str_opt(&access_level).ok_or_else(|| {
        AppError::Config("Choose a valid MCP access level: read, write, or full.".into())
    })?;
    let _ = state.db.set_setting(MCP_ACCESS_LEVEL_SETTING, level.as_str());
    let _ = state.db.set_setting(
        MCP_WRITES_SETTING,
        if level == McpAccessLevel::Read {
            "false"
        } else {
            "true"
        },
    );
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_set_auto_start(
    state: tauri::State<'_, AppState>,
    auto_start: bool,
) -> AppResult<McpServerStatus> {
    let _ = state.db.set_setting(
        MCP_AUTO_START_SETTING,
        if auto_start { "true" } else { "false" },
    );
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_set_tool_enabled(
    state: tauri::State<'_, AppState>,
    tool_name: String,
    enabled: bool,
) -> AppResult<McpServerStatus> {
    let exists = tool_definitions()
        .iter()
        .any(|t| t.get("name").and_then(|v| v.as_str()) == Some(tool_name.as_str()));
    if !exists {
        return Err(AppError::Config(format!("Unknown MCP tool: {tool_name}")));
    }
    let mut disabled = get_disabled_tools(&state.db);
    if enabled {
        disabled.remove(&tool_name);
    } else {
        disabled.insert(tool_name);
    }
    save_disabled_tools(&state.db, &disabled);
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_reset_tool_rules(
    state: tauri::State<'_, AppState>,
) -> AppResult<McpServerStatus> {
    save_disabled_tools(&state.db, &std::collections::BTreeSet::new());
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    port: Option<u16>,
) -> AppResult<McpServerStatus> {
    let _ = start_mcp_internal(
        app,
        Arc::clone(&state.db),
        state.data_dir.clone(),
        Arc::clone(&state.mcp),
        port,
    )
    .await?;
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_stop(state: tauri::State<'_, AppState>) -> AppResult<McpServerStatus> {
    state.mcp.stop().await;
    mcp_server_status(state).await
}

#[tauri::command]
pub async fn mcp_server_rotate_token(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> AppResult<McpServerStatus> {
    let new_token = generate_bearer_token();
    let _ = state.db.set_setting(MCP_TOKEN_SETTING, &new_token);
    let was_running_port = {
        let guard = state.mcp.inner.lock().await;
        guard.as_ref().map(|r| r.port)
    };
    if let Some(port) = was_running_port {
        return mcp_server_start(app, state, Some(port)).await;
    }
    mcp_server_status(state).await
}

/// Gathers a compact, secret-redacted live internal context snapshot from Sync
/// (active profile, live game-folder mods, author workspace links, latest crash summary)
/// for Sync's built-in AI chat.
#[tauri::command]
pub async fn sync_ai_gather_context(
    state: tauri::State<'_, AppState>,
    include_load_order: bool,
    include_author_links: bool,
    include_latest_crash: Option<bool>,
    active_storefront: Option<String>,
    direct_mode: Option<bool>,
    active_profile_id: Option<String>,
) -> AppResult<String> {
    let mut sections = Vec::new();
    let mut settings = state.get_settings().ok();
    if let (Some(ref mut s), Some(ref override_store)) = (&mut settings, &active_storefront) {
        if !override_store.trim().is_empty() {
            s.active_platform = crate::models::GamePlatform::from_str_lossy(override_store);
        }
    }

    let platform_key = settings
        .as_ref()
        .map(|s| s.active_platform.as_str().to_string())
        .or_else(|| {
            active_storefront
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_lowercase)
        })
        .unwrap_or_else(|| "steam".into());

    let storefront_label = match platform_key.as_str() {
        "gamepass" => "Xbox Game Pass (WinGDK)",
        "epic" => "Epic Games",
        "steam" => "Steam",
        other => other,
    };

    let is_direct = direct_mode.unwrap_or(false);
    let profiles = state.db.list_profiles().unwrap_or_default();
    let resolved_profile = if is_direct {
        None
    } else if let Some(ref pid) = active_profile_id {
        profiles.iter().find(|p| &p.id == pid)
    } else {
        profiles
            .iter()
            .find(|p| p.is_active && p.store_platform.as_str().eq_ignore_ascii_case(&platform_key))
            .or_else(|| {
                profiles
                    .iter()
                    .find(|p| p.store_platform.as_str().eq_ignore_ascii_case(&platform_key))
            })
    };

    let nexus_user = state
        .db
        .get_setting("verified_nexus_username")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty());

    let mut summary_lines = vec![
        "=== LAUNCHER ENVIRONMENT ===".to_string(),
        format!("App: Dragonwilds: Sync v{}", env!("CARGO_PKG_VERSION")),
        format!("Active Storefront: {storefront_label}"),
    ];
    if is_direct {
        summary_lines.push(format!(
            "Launch Mode: As installed (launching directly from the {storefront_label} game folder)"
        ));
    } else if let Some(p) = resolved_profile {
        summary_lines.push(format!("Active Profile: {} ({storefront_label})", p.name));
    } else {
        summary_lines.push(format!(
            "Launch Mode: No managed profile selected for {storefront_label}"
        ));
    }
    if let Some(u) = nexus_user {
        summary_lines.push(format!("Connected Nexus Account: {u}"));
    }
    sections.push(summary_lines.join("\n"));

    if include_load_order {
        if is_direct {
            let inst_opt = settings
                .as_ref()
                .and_then(|s| crate::game_detect::active_installation(s).ok())
                .or_else(|| state.active_installation().ok());
            if let Some(inst) = inst_opt {
                if let Ok(rows) = crate::profile_scan::inventory_paths(
                    std::path::Path::new(&inst.ue4ss_mods_dir),
                    std::path::Path::new(&inst.paks_dir),
                ) {
                    let enabled_count = rows
                        .iter()
                        .filter(|r| r["enabled"].as_bool().unwrap_or(true))
                        .count();
                    let mut lines = vec![format!(
                        "=== ACTIVE LOAD ORDER (As installed · {storefront_label} · {enabled_count}/{} enabled) ===",
                        rows.len()
                    )];
                    for row in rows.iter().take(150) {
                        let enabled = match row["enabled"].as_bool() {
                            Some(true) => "ON",
                            Some(false) => "OFF",
                            None => "?",
                        };
                        let name = row["name"].as_str().unwrap_or("Mod");
                        let lane = row["lane"].as_str().unwrap_or("");
                        let ver = row["version"].as_str().unwrap_or("");
                        let author = row["author"].as_str().unwrap_or("");
                        let by = if author.is_empty() {
                            String::new()
                        } else {
                            format!(", by {author}")
                        };
                        lines.push(format!("- [{enabled}] {name} {ver} ({lane}{by})"));
                    }
                    sections.push(lines.join("\n"));
                }
            }
        } else if let Some(prof) = resolved_profile {
            if let Ok(mods) = execute_mcp_tool(
                &state.db,
                &state.data_dir,
                None,
                "sync_list_mods",
                &json!({ "profile_id": prof.id }),
            )
            .await
            {
                let count = mods.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
                let mut lines = vec![format!(
                    "=== ACTIVE PROFILE LOAD ORDER ({} · {storefront_label} · {count} mods) ===",
                    prof.name
                )];
                if let Some(arr) = mods.get("mods").and_then(|v| v.as_array()) {
                    for m in arr.iter().take(150) {
                        let enabled = if m["enabled"].as_bool().unwrap_or(true) {
                            "ON"
                        } else {
                            "OFF"
                        };
                        let name = m["name"].as_str().unwrap_or("Mod");
                        let ver = m["version"].as_str().unwrap_or("");
                        let author = m["author"].as_str().unwrap_or("");
                        let lane = m["lane"].as_str().unwrap_or("");
                        let nx = m["nexusModId"]
                            .as_i64()
                            .map(|id| format!(" [Nexus #{id}]"))
                            .unwrap_or_default();
                        lines.push(format!("- [{enabled}] {name} {ver} ({lane}, by {author}){nx}"));
                    }
                }
                sections.push(lines.join("\n"));
            }
        }
    }

    if include_author_links {
        if let Ok(links) = execute_mcp_tool(
            &state.db,
            &state.data_dir,
            None,
            "sync_list_workspace_mods",
            &json!({}),
        )
        .await
        {
            let count = links.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
            if count > 0 {
                sections.push(format!(
                    "=== AUTHOR WORKSPACE LINKS ({count}) ===\n{}",
                    serde_json::to_string_pretty(&links).unwrap_or_default()
                ));
            }
        }
    }

    if include_latest_crash.unwrap_or(false) {
        if let Some(ref s) = settings {
            let inst = crate::game_detect::active_installation(s).ok();
            let mut items = crate::crash_parser::discover_crashes(
                inst.as_ref(),
                Some(&state.db),
                Some(std::path::Path::new(&s.backups_dir)),
            );
            crate::crash_bundle::list(&state.data_dir, &mut items);
            if let Some(latest) = items.first() {
                sections.push(format!(
                    "=== LATEST CRASH ITEM ===\nTitle: {}\nSource: {}\nModified: {}\nPath: {}",
                    latest.title, latest.source_kind, latest.modified_at, latest.path
                ));
            }
        }
    }

    Ok(crate::crash_assistant::scrub(&sections.join("\n\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn mcp_jsonrpc_initializes_and_lists_author_and_game_tools() {
        let dir = std::env::temp_dir().join(format!("dw-sync-mcp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let db = Database::open(&dir.join("test.db")).unwrap();

        let init = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" }),
        )
        .await;
        assert_eq!(init["result"]["serverInfo"]["name"], "dragonwilds-sync");

        let list = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
        )
        .await;
        let tools = list["result"]["tools"].as_array().unwrap();
        assert!(tools.len() >= 25);
        assert!(tools.iter().any(|t| t["name"] == "sync_author_update_nexus_page"));
        assert!(tools.iter().any(|t| t["name"] == "sync_author_stage_nexus_upload"));
        assert!(tools.iter().any(|t| t["name"] == "sync_author_publish_nexus"));
        assert!(tools.iter().any(|t| t["name"] == "sync_remap_keybind"));

        let call = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": { "name": "sync_get_status", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(call["result"]["isError"], false);
        assert!(call["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Dragonwilds: Sync"));

        // Enforce 3-tier access rules (Read -> Write -> Full Control) + per-tool toggle
        db.set_setting(MCP_ACCESS_LEVEL_SETTING, "read").unwrap();
        let read_list = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/list" }),
        )
        .await;
        let read_tools = read_list["result"]["tools"].as_array().unwrap();
        assert!(!read_tools.iter().any(|t| t["name"] == "sync_toggle_mod"));
        assert!(!read_tools.iter().any(|t| t["name"] == "sync_author_publish_nexus"));

        let blocked_write = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": { "name": "sync_toggle_mod", "arguments": { "mod_id": "x", "enabled": true } }
            }),
        )
        .await;
        assert_eq!(blocked_write["result"]["isError"], true);

        // Write mode permits local writes, still blocks live Full Control publishing
        db.set_setting(MCP_ACCESS_LEVEL_SETTING, "write").unwrap();
        let write_list = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({ "jsonrpc": "2.0", "id": 6, "method": "tools/list" }),
        )
        .await;
        let write_tools = write_list["result"]["tools"].as_array().unwrap();
        assert!(write_tools.iter().any(|t| t["name"] == "sync_toggle_mod"));
        assert!(!write_tools.iter().any(|t| t["name"] == "sync_author_publish_nexus"));

        // Individual tool toggle blocks even a Read tool when turned off
        let mut disabled = std::collections::BTreeSet::new();
        disabled.insert("sync_list_profiles".to_string());
        save_disabled_tools(&db, &disabled);
        let blocked_single = handle_jsonrpc(
            &db,
            &dir,
            None,
            &json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": { "name": "sync_list_profiles", "arguments": {} }
            }),
        )
        .await;
        assert_eq!(blocked_single["result"]["isError"], true);

        let _ = fs::remove_dir_all(&dir);
    }
}
