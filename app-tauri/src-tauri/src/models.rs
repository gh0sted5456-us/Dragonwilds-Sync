use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GamePlatform {
    Steam,
    Epic,
    #[serde(rename = "gamepass", alias = "game_pass")]
    GamePass,
}

impl GamePlatform {
    pub fn as_str(&self) -> &'static str {
        match self {
            GamePlatform::Steam => "steam",
            GamePlatform::Epic => "epic",
            GamePlatform::GamePass => "gamepass",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s.to_lowercase().as_str() {
            "gamepass" | "xbox" | "wingdk" => GamePlatform::GamePass,
            "epic" | "egs" => GamePlatform::Epic,
            _ => GamePlatform::Steam,
        }
    }

    pub fn binary_subdir(&self) -> &'static str {
        match self {
            GamePlatform::Steam | GamePlatform::Epic => "Win64",
            GamePlatform::GamePass => "WinGDK",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInstallation {
    pub platform: GamePlatform,
    pub root_path: String,
    pub binaries_dir: String,
    pub exe_path: String,
    #[serde(default)]
    pub has_game_executable: bool,
    pub ue4ss_dir: String,
    pub ue4ss_mods_dir: String,
    pub runeschema_dir: String,
    pub runeschema_mods_dir: String,
    pub paks_dir: String,
    pub mods_pak_dir: String,
    pub saves_dir: String,
    pub character_saves_dir: Option<String>,
    pub config_dir: String,
    pub crashes_dir: String,
    pub logs_dir: String,
    pub build_id: Option<String>,
    pub is_valid: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModLane {
    Ue4ssCore,
    Ue4ssMod,
    RuneschemaCore,
    RuneschemaMod,
    VanillaPak,
    LooseConfig,
}

impl ModLane {
    pub fn as_str(&self) -> &'static str {
        match self {
            ModLane::Ue4ssCore => "ue4ss_core",
            ModLane::Ue4ssMod => "ue4ss_mod",
            ModLane::RuneschemaCore => "runeschema_core",
            ModLane::RuneschemaMod => "runeschema_mod",
            ModLane::VanillaPak => "vanilla_pak",
            ModLane::LooseConfig => "loose_config",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "ue4ss_core" => ModLane::Ue4ssCore,
            "ue4ss_mod" => ModLane::Ue4ssMod,
            "runeschema_core" => ModLane::RuneschemaCore,
            "runeschema_mod" => ModLane::RuneschemaMod,
            "vanilla_pak" => ModLane::VanillaPak,
            _ => ModLane::LooseConfig,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndorseStatus {
    Unknown,
    Unendorsed,
    Endorsed,
    Dismissed,
}

impl EndorseStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            EndorseStatus::Unknown => "unknown",
            EndorseStatus::Unendorsed => "unendorsed",
            EndorseStatus::Endorsed => "endorsed",
            EndorseStatus::Dismissed => "dismissed",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "unendorsed" => EndorseStatus::Unendorsed,
            "endorsed" => EndorseStatus::Endorsed,
            "dismissed" => EndorseStatus::Dismissed,
            _ => EndorseStatus::Unknown,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModRecord {
    pub id: String,
    pub name: String,
    pub folder_name: String,
    pub version: String,
    pub author: String,
    pub lane: ModLane,
    pub is_master: bool,
    pub staging_path: String,
    pub archive_name: Option<String>,
    pub nexus_mod_id: Option<i64>,
    pub nexus_file_id: Option<i64>,
    pub nexus_url: Option<String>,
    pub endorse_status: EndorseStatus,
    pub launched_with_mod: bool,
    pub fomod_choices_json: Option<String>,
    pub tags: Vec<String>,
    pub installed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub is_active: bool,
    pub exclude_masters: bool,
    pub offline_mode: bool,
    pub isolate_saves: bool,
    pub launch_args: String,
    pub custom_engine_ini: String,
    pub store_platform: GamePlatform,
    pub target_stores: Vec<GamePlatform>,
    pub is_server_profile: bool,
    pub server_world_id: Option<String>,
    pub sync_endpoint: Option<String>,
    pub sync_revision: Option<String>,
    pub last_synced_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileModEntry {
    pub profile_id: String,
    pub mod_id: String,
    pub enabled: bool,
    pub sort_order: i64,
    pub mod_record: ModRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default)]
    pub setup_pending: bool,
    pub active_platform: GamePlatform,
    pub steam_root_override: Option<String>,
    pub epic_root_override: Option<String>,
    pub gamepass_root_override: Option<String>,
    pub staging_dir: String,
    pub backups_dir: String,
    pub auto_backup_saves_on_switch: bool,
    pub nexus_api_key_configured: bool,
    pub curseforge_api_key_configured: bool,
    pub nxm_registered: bool,
    #[serde(default)]
    pub curseforge_handler_registered: bool,
    pub sync_port: u16,
    pub lan_discovery_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderState {
    pub original: Option<String>,
    pub rendered: String,
    pub rows: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader: Option<LoaderState>,
    pub source_path: String,
    pub target_path: String,
    pub link_type: String, // "junction" | "hardlink" | "copy" | "generated"
    pub mod_id: Option<String>,
    pub mod_name: Option<String>,
    pub lane: Option<ModLane>,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentManifest {
    pub profile_id: String,
    pub profile_name: String,
    pub platform: GamePlatform,
    pub deployed_at: String,
    pub entries: Vec<DeploymentRecord>,
    pub backed_up_vanilla_files: Vec<String>,
    // Older manifests do not contain a reliable profile selection.
    #[serde(default)]
    pub selection: Option<Vec<ModSnapshotEntry>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBackupRecord {
    pub id: String,
    pub profile_id: String,
    pub platform: GamePlatform,
    pub label: String,
    pub backup_kind: String, // "world" | "player" | "both"
    pub world_count: usize,
    pub player_count: usize,
    pub archive_path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VanillaBackupRecord {
    pub id: String,
    pub platform: GamePlatform,
    pub label: String,
    pub build_id: Option<String>,
    pub include_paks: bool,
    pub backup_dir: String,
    pub size_bytes: u64,
    pub file_count: usize,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModSnapshotEntry {
    pub mod_id: String,
    pub name: String,
    pub folder_name: String,
    pub version: String,
    pub lane: ModLane,
    pub is_master: bool,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSessionRecord {
    pub id: String,
    pub profile_id: String,
    pub profile_name: String,
    pub platform: GamePlatform,
    pub launched_at: String,
    pub modlist: Vec<ModSnapshotEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusDownloadRecord {
    pub nexus_mod_id: i64,
    pub nexus_file_id: Option<i64>,
    pub last_downloaded_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerWorldRecord {
    #[serde(default)]
    pub inherited: bool,
    pub id: String,
    pub name: String,
    pub install_dir: String,
    pub profile_id: String,
    pub game_port: u16,
    pub query_port: u16,
    pub rest_api_port: u16,
    pub rest_api_enabled: bool,
    pub max_players: u16,
    pub mods_enabled: bool,
    pub server_password: String,
    pub sync_enabled: bool,
    pub sync_password: String,
    pub extra_args: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModLogSourceRecord {
    pub id: String,
    pub mod_id: Option<String>,
    pub mod_name: String,
    pub label: String,
    pub path: String,
    pub notes: String,
    pub created_at: String,
}
