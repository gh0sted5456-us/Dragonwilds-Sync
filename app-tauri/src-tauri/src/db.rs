use crate::error::{AppError, AppResult};
use crate::models::{
    EndorseStatus, GamePlatform, LaunchSessionRecord, ModLane, ModLogSourceRecord, ModRecord,
    ModSnapshotEntry, NexusDownloadRecord, ProfileModEntry, ProfileRecord, SaveBackupRecord,
    ServerWorldRecord, VanillaBackupRecord,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use std::sync::Mutex;
use uuid::Uuid;

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;")?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        db.seed_defaults()?;
        Ok(db)
    }

    pub fn open_in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        db.seed_defaults()?;
        Ok(db)
    }

    fn init_schema(&self) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mods (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                folder_name TEXT NOT NULL,
                version TEXT NOT NULL DEFAULT '1.0.0',
                author TEXT NOT NULL DEFAULT '',
                lane TEXT NOT NULL,
                is_master INTEGER NOT NULL DEFAULT 0,
                staging_path TEXT NOT NULL,
                archive_name TEXT,
                nexus_mod_id INTEGER,
                nexus_file_id INTEGER,
                nexus_url TEXT,
                endorse_status TEXT NOT NULL DEFAULT 'unknown',
                launched_with_mod INTEGER NOT NULL DEFAULT 0,
                fomod_choices_json TEXT,
                tags_json TEXT NOT NULL DEFAULT '[]',
                installed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mod_sources (
                mod_id TEXT PRIMARY KEY REFERENCES mods(id) ON DELETE CASCADE,
                project INTEGER NOT NULL,
                file INTEGER
            );
            CREATE TABLE IF NOT EXISTS mod_update_log (
                id INTEGER PRIMARY KEY,
                mod_id TEXT NOT NULL,
                name TEXT NOT NULL,
                project INTEGER NOT NULL,
                file INTEGER NOT NULL,
                old_version TEXT NOT NULL,
                new_version TEXT NOT NULL,
                installed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 0,
                exclude_masters INTEGER NOT NULL DEFAULT 0,
                offline_mode INTEGER NOT NULL DEFAULT 0,
                isolate_saves INTEGER NOT NULL DEFAULT 1,
                launch_args TEXT NOT NULL DEFAULT '',
                custom_engine_ini TEXT NOT NULL DEFAULT '',
                store_platform TEXT NOT NULL DEFAULT 'steam',
                target_stores_json TEXT NOT NULL DEFAULT '[\"steam\"]',
                is_server_profile INTEGER NOT NULL DEFAULT 0,
                server_world_id TEXT,
                sync_endpoint TEXT,
                sync_revision TEXT,
                last_synced_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS profile_loader_config (
                profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
                platform TEXT NOT NULL,
                settings TEXT NOT NULL,
                PRIMARY KEY (profile_id, platform)
            );

            CREATE TABLE IF NOT EXISTS profile_mods (
                profile_id TEXT NOT NULL,
                mod_id TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                sort_order INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (profile_id, mod_id),
                FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE,
                FOREIGN KEY (mod_id) REFERENCES mods(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS save_backups (
                id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL,
                platform TEXT NOT NULL,
                label TEXT NOT NULL,
                backup_kind TEXT NOT NULL DEFAULT 'both',
                world_count INTEGER NOT NULL DEFAULT 0,
                player_count INTEGER NOT NULL DEFAULT 0,
                archive_path TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            -- Older builds restore unknown kinds as entire folders. Keep individual
            -- files outside their snapshot list, even when sharing this database.
            CREATE TABLE IF NOT EXISTS single_save_backups (
                id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL,
                record TEXT NOT NULL,
                metadata TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS vanilla_backups (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL,
                label TEXT NOT NULL,
                build_id TEXT,
                include_paks INTEGER NOT NULL DEFAULT 0,
                backup_dir TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                file_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS launch_sessions (
                id TEXT PRIMARY KEY,
                profile_id TEXT NOT NULL,
                profile_name TEXT NOT NULL,
                platform TEXT NOT NULL,
                launched_at TEXT NOT NULL,
                modlist_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS nexus_downloads (
                nexus_mod_id INTEGER PRIMARY KEY,
                nexus_file_id INTEGER,
                last_downloaded_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS server_worlds (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                install_dir TEXT NOT NULL,
                profile_id TEXT NOT NULL,
                game_port INTEGER NOT NULL DEFAULT 7777,
                query_port INTEGER NOT NULL DEFAULT 27015,
                rest_api_port INTEGER NOT NULL DEFAULT 8212,
                rest_api_enabled INTEGER NOT NULL DEFAULT 1,
                max_players INTEGER NOT NULL DEFAULT 4,
                mods_enabled INTEGER NOT NULL DEFAULT 1,
                server_password TEXT NOT NULL DEFAULT '',
                sync_enabled INTEGER NOT NULL DEFAULT 1,
                sync_password TEXT NOT NULL DEFAULT '',
                extra_args TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE RESTRICT
            );

            CREATE TABLE IF NOT EXISTS mod_log_sources (
                id TEXT PRIMARY KEY,
                mod_id TEXT,
                mod_name TEXT NOT NULL DEFAULT '',
                label TEXT NOT NULL,
                path TEXT NOT NULL,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            ",
        )?;
        // Lightweight column migrations for existing databases
        for col_sql in [
            "ALTER TABLE mods ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE profiles ADD COLUMN store_platform TEXT NOT NULL DEFAULT 'steam'",
            "ALTER TABLE profiles ADD COLUMN target_stores_json TEXT NOT NULL DEFAULT '[\"steam\"]'",
            "ALTER TABLE profiles ADD COLUMN is_server_profile INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE server_worlds ADD COLUMN inherited INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE profiles ADD COLUMN server_world_id TEXT",
            "ALTER TABLE profiles ADD COLUMN sync_endpoint TEXT",
            "ALTER TABLE profiles ADD COLUMN sync_revision TEXT",
            "ALTER TABLE profiles ADD COLUMN last_synced_at TEXT",
            "ALTER TABLE save_backups ADD COLUMN backup_kind TEXT NOT NULL DEFAULT 'both'",
            "ALTER TABLE save_backups ADD COLUMN world_count INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE save_backups ADD COLUMN player_count INTEGER NOT NULL DEFAULT 0",
        ] {
            if let Err(err) = conn.execute(col_sql, []) {
                let msg = err.to_string().to_ascii_lowercase();
                if !msg.contains("duplicate column name") {
                    return Err(err.into());
                }
            }
        }
        Ok(())
    }

    fn seed_defaults(&self) -> AppResult<()> {
        let count: i64 = {
            let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            conn.query_row("SELECT COUNT(*) FROM profiles", [], |r| r.get(0))?
        };
        if count == 0 {
            let now = Utc::now().to_rfc3339();
            let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            let conn = guard.transaction()?;
            let starters = [Uuid::new_v4().to_string(), Uuid::new_v4().to_string()];
            conn.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 1, 0, 0, 1, '', '', ?4, ?4)",
                params![
                    starters[0],
                    "Default Modded",
                    "Primary modded profile with Master Files enabled.",
                    now
                ],
            )?;
            conn.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 0, 1, 0, 1, '', '', ?4, ?4)",
                params![
                    starters[1],
                    "Clean Vanilla",
                    "Pure unmodded profile (excludes Master Files).",
                    now
                ],
            )?;
            // Existing installations have profiles and never receive this first-run marker.
            conn.execute("INSERT OR IGNORE INTO settings(key,value) VALUES ('setup_starters',?1)",
                [serde_json::to_string(&starters)?])?;
            conn.commit()?;
        }
        Ok(())
    }

    // Save only the fields chosen in setup. Skipping leaves all existing settings intact.
    pub fn finish_setup(&self, store: Option<GamePlatform>, folder: Option<&str>, staging: Option<&str>) -> AppResult<()> {
        let mut conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = conn.transaction()?;
        if let Some(store) = store {
            if let Some(path) = staging {
                tx.execute("INSERT OR REPLACE INTO settings(key,value) VALUES ('staging_dir',?1)", [path])?;
            }
            let platform = store.as_str();
            tx.execute("INSERT OR REPLACE INTO settings(key,value) VALUES ('active_platform',?1)", [platform])?;
            if let Some(root) = folder {
                tx.execute("INSERT OR REPLACE INTO settings(key,value) VALUES (?1, ?2)",
                    params![format!("{platform}_root_override"), root])?;
            }
            // The starter profiles default to Steam. Align their loader targets once,
            // without retargeting imported, edited or existing profiles on later runs.
            let ids: Option<String> = tx.query_row(
                "SELECT value FROM settings WHERE key='setup_starters'", [], |row| row.get(0)
            ).optional()?;
            if let Some(ids) = ids {
                for id in serde_json::from_str::<Vec<String>>(&ids)? {
                    tx.execute(
                        "UPDATE profiles SET store_platform=?1, target_stores_json=?2
                         WHERE id=?3 AND is_server_profile=0 AND created_at=updated_at
                         AND NOT EXISTS(SELECT 1 FROM profile_mods WHERE profile_id=?3)",
                        params![platform, serde_json::to_string(&[platform])?, id])?;
                }
            }
        }
        tx.execute("DELETE FROM settings WHERE key='setup_starters'", [])?;
        tx.commit()?;
        Ok(())
    }

    // ---- Settings ----
    pub fn get_setting(&self, key: &str) -> AppResult<Option<String>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        Ok(conn
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn set_setting(&self, key: &str, value: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn loader_configs(&self, id: &str, platform: GamePlatform) -> AppResult<Option<String>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        Ok(conn.query_row("SELECT settings FROM profile_loader_config WHERE profile_id=?1 AND platform=?2",
            params![id, platform.as_str()], |r| r.get(0)).optional()?)
    }
    pub fn save_loader_configs(&self, id: &str, platform: GamePlatform, settings:&str) -> AppResult<()> {
        let conn=self.conn.lock().map_err(|e|AppError::Other(e.to_string()))?;
        conn.execute("INSERT INTO profile_loader_config(profile_id,platform,settings) VALUES(?1,?2,?3)
            ON CONFLICT(profile_id,platform) DO UPDATE SET settings=excluded.settings",
            params![id,platform.as_str(),settings])?;
        Ok(())
    }

    // ---- Profiles ----
    fn row_to_profile(r: &rusqlite::Row<'_>) -> rusqlite::Result<ProfileRecord> {
        let store_platform = GamePlatform::from_str_lossy(&r.get::<_, String>(9)?);
        let stores_json: String = r.get(10)?;
        let mut target_stores: Vec<GamePlatform> =
            serde_json::from_str(&stores_json).unwrap_or_default();
        if target_stores.is_empty() {
            target_stores.push(store_platform);
        }
        Ok(ProfileRecord {
            id: r.get(0)?,
            name: r.get(1)?,
            description: r.get(2)?,
            is_active: r.get::<_, i64>(3)? != 0,
            exclude_masters: r.get::<_, i64>(4)? != 0,
            offline_mode: r.get::<_, i64>(5)? != 0,
            isolate_saves: r.get::<_, i64>(6)? != 0,
            launch_args: r.get(7)?,
            custom_engine_ini: r.get(8)?,
            store_platform,
            target_stores,
            is_server_profile: r.get::<_, i64>(11)? != 0,
            server_world_id: r.get(12)?,
            sync_endpoint: r.get(13)?,
            sync_revision: r.get(14)?,
            last_synced_at: r.get(15)?,
            created_at: r.get(16)?,
            updated_at: r.get(17)?,
        })
    }

    pub fn list_profiles(&self) -> AppResult<Vec<ProfileRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, store_platform, target_stores_json, is_server_profile, server_world_id, sync_endpoint, sync_revision, last_synced_at, created_at, updated_at
             FROM profiles ORDER BY is_server_profile ASC, created_at ASC",
        )?;
        let rows = stmt.query_map([], Self::row_to_profile)?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row?);
        }
        Ok(result)
    }

    pub fn get_profile(&self, profile_id: &str) -> AppResult<ProfileRecord> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row(
            "SELECT id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, store_platform, target_stores_json, is_server_profile, server_world_id, sync_endpoint, sync_revision, last_synced_at, created_at, updated_at
             FROM profiles WHERE id = ?1",
            params![profile_id],
            Self::row_to_profile,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Profile {profile_id}")))
    }

    pub fn get_active_profile(&self) -> AppResult<ProfileRecord> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row(
            "SELECT id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, store_platform, target_stores_json, is_server_profile, server_world_id, sync_endpoint, sync_revision, last_synced_at, created_at, updated_at
             FROM profiles WHERE is_active = 1 LIMIT 1",
            [],
            Self::row_to_profile,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound("Active profile".into()))
    }

    pub fn find_server_profile(
        &self,
        sync_endpoint: &str,
        server_world_id: &str,
        platform: GamePlatform,
    ) -> AppResult<Option<ProfileRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        Ok(conn
            .query_row(
                "SELECT id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, store_platform, target_stores_json, is_server_profile, server_world_id, sync_endpoint, sync_revision, last_synced_at, created_at, updated_at
                 FROM profiles WHERE sync_endpoint = ?1 AND server_world_id = ?2 AND store_platform = ?3 LIMIT 1",
                params![sync_endpoint, server_world_id, platform.as_str()],
                Self::row_to_profile,
            )
            .optional()?)
    }

    pub fn clone_profile_to_store(
        &self,
        source_profile_id: &str,
        new_name: &str,
        target_store: GamePlatform,
    ) -> AppResult<ProfileRecord> {
        let src = self.get_profile(source_profile_id)?;
        let src_mods = self.list_profile_mods(source_profile_id)?;
        let cross_binary = src.store_platform.binary_subdir() != target_store.binary_subdir();
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        {
            let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            let conn = guard.transaction()?;
            conn.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, store_platform, is_server_profile, server_world_id, sync_endpoint, sync_revision, last_synced_at, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, 0, NULL, NULL, NULL, NULL, ?10, ?10)",
                params![
                    id,
                    new_name.trim(),
                    format!("Synced from {} ({:?} -> {:?})", src.name, src.store_platform, target_store),
                    src.exclude_masters as i64,
                    src.offline_mode as i64,
                    src.isolate_saves as i64,
                    src.launch_args,
                    src.custom_engine_ini,
                    target_store.as_str(),
                    now
                ],
            )?;
            for entry in src_mods {
                // Skip store-specific UE4SS binary (Win64 vs WinGDK) when syncing across Steam/Epic <-> Game Pass
                if cross_binary && entry.mod_record.lane == ModLane::Ue4ssCore {
                    continue;
                }
                conn.execute(
                    "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![id, entry.mod_id, entry.enabled as i64, entry.sort_order],
                )?;
            }
            // If cloning across binary boundaries (Win64 <-> WinGDK), attach any existing Master UE4SS Core compatible with target_store
            if cross_binary && !src.exclude_masters {
                let masters: Vec<(String, String, String)> = {
                    let mut stmt = conn.prepare(
                        "SELECT id, tags_json, name FROM mods WHERE is_master = 1 AND lane = 'ue4ss_core'",
                    )?;
                    let rows = stmt
                        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                        .collect::<Result<Vec<_>, _>>()?;
                    rows
                };
                for (mid, tags_json, name) in masters {
                    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                    if is_ue4ss_compatible_with_stores(&tags, &name, &[target_store]) {
                        conn.execute(
                            "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                             VALUES (?1, ?2, 1, -100)",
                            params![id, mid],
                        )?;
                    }
                }
            }
            conn.commit()?;
        }
        self.set_profile_store(&id, target_store)?;
        self.get_profile(&id)
    }

    pub fn upsert_earmarked_server_profile(
        &self,
        name: &str,
        sync_endpoint: &str,
        server_world_id: &str,
        platform: GamePlatform,
    ) -> AppResult<ProfileRecord> {
        let now = Utc::now().to_rfc3339();
        if let Some(existing) = self.find_server_profile(sync_endpoint, server_world_id, platform)? {
            return Ok(existing);
        }

        let id = Uuid::new_v4().to_string();
        let display_name = {
            let candidate = format!("Server: {} ({})", name.trim(), platform.as_str());
            let existing_names: Vec<String> = self
                .list_profiles()?
                .into_iter()
                .map(|p| p.name.to_lowercase())
                .collect();
            if existing_names.contains(&candidate.to_lowercase()) {
                format!("{candidate} ({})", &id[..4])
            } else {
                candidate
            }
        };
        {
            let masters = self.list_all_mods()?;
            let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            let conn = guard.transaction()?;
            conn.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, is_server_profile, server_world_id, sync_endpoint, store_platform, created_at, updated_at, target_stores_json)
                 VALUES (?1, ?2, ?3, 0, 0, 0, 1, '', '', 1, ?4, ?5, ?6, ?7, ?7, ?8)",
                params![
                    id,
                    display_name,
                    format!("Earmarked Server Sync profile for {sync_endpoint}"),
                    server_world_id,
                    sync_endpoint,
                    platform.as_str(),
                    now,
                    serde_json::to_string(&[platform])?
                ],
            )?;
            for m in masters.iter().filter(|m| m.is_master && crate::runtime::compatible(m, platform)) {
                conn.execute(
                    "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order) VALUES (?1,?2,1,-100)",
                    params![id, m.id],
                )?;
            }
            conn.commit()?;
        }
        self.get_profile(&id)
    }

    pub fn replace_profile_non_master_mods(
        &self,
        profile_id: &str,
        mod_ids: &[String],
        records: &[ModRecord],
        revision: &str,
        platform: GamePlatform,
    ) -> AppResult<()> {
        let mut conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = conn.transaction()?;
        let now = Utc::now().to_rfc3339();
        if tx.execute("UPDATE profiles SET sync_revision=?1, last_synced_at=?2, updated_at=?2, store_platform=?3 WHERE id=?4 AND sync_endpoint IS NOT NULL",
            params![revision, now, platform.as_str(), profile_id])? != 1 {
            return Err(AppError::Other("Synced profile was removed.".into()));
        }
        for m in records {
            tx.execute("INSERT INTO mods (id,name,folder_name,version,author,lane,staging_path,tags_json,installed_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                params![m.id,m.name,m.folder_name,m.version,m.author,m.lane.as_str(),m.staging_path,serde_json::to_string(&m.tags)?,now])?;
        }
        tx.execute(
            "DELETE FROM profile_mods WHERE profile_id = ?1 AND mod_id IN (SELECT id FROM mods WHERE is_master = 0)",
            params![profile_id],
        )?;
        for (idx, mid) in mod_ids.iter().enumerate() {
            tx.execute(
                "INSERT OR REPLACE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                 VALUES (?1, ?2, 1, ?3)",
                params![profile_id, mid, (idx as i64) * 10],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn create_profile(
        &self,
        name: &str,
        description: &str,
        exclude_masters: bool,
        clone_from_id: Option<&str>,
    ) -> AppResult<ProfileRecord> {
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        {
            let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            let conn = guard.transaction()?;
            conn.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 0, ?4, 0, 1, '', '', ?5, ?5)",
                params![id, name.trim(), description.trim(), exclude_masters as i64, now],
            )?;

            if let Some(src_id) = clone_from_id {
                conn.execute(
                    "INSERT INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                     SELECT ?1, mod_id, enabled, sort_order FROM profile_mods WHERE profile_id = ?2",
                    params![id, src_id],
                )?;
            } else if !exclude_masters {
                // Attach all master files automatically
                conn.execute(
                    "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                     SELECT ?1, id, 1, 0 FROM mods WHERE is_master = 1",
                    params![id],
                )?;
            }
            conn.commit()?;
        }
        self.get_profile(&id)
    }

    pub fn update_profile(&self, profile: &ProfileRecord) -> AppResult<ProfileRecord> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            conn.execute(
                "UPDATE profiles SET name = ?1, description = ?2, exclude_masters = ?3, offline_mode = ?4, isolate_saves = ?5, launch_args = ?6, custom_engine_ini = ?7, store_platform = ?8, updated_at = ?9
                 WHERE id = ?10",
                params![
                    profile.name.trim(),
                    profile.description.trim(),
                    profile.exclude_masters as i64,
                    profile.offline_mode as i64,
                    profile.isolate_saves as i64,
                    profile.launch_args,
                    profile.custom_engine_ini,
                    profile.store_platform.as_str(),
                    now,
                    profile.id
                ],
            )?;
        }
        self.get_profile(&profile.id)
    }

    pub fn set_profile_store(&self, profile_id: &str, store: GamePlatform) -> AppResult<()> {
        self.set_profile_stores(profile_id, &[store])
    }

    pub fn set_profile_stores(&self, profile_id: &str, stores: &[GamePlatform]) -> AppResult<()> {
        let effective: Vec<GamePlatform> = if stores.is_empty() {
            vec![GamePlatform::Steam]
        } else {
            stores.to_vec()
        };
        let primary = effective[0];
        let json = serde_json::to_string(&effective)?;
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE profiles SET store_platform = ?1, target_stores_json = ?2, updated_at = ?3 WHERE id = ?4",
            params![primary.as_str(), json, Utc::now().to_rfc3339(), profile_id],
        )?;
        Ok(())
    }

    pub fn set_active_profile(&self, profile_id: &str) -> AppResult<()> {
        let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = guard.transaction()?;
        let exists: i64 = tx.query_row(
            "SELECT COUNT(*) FROM profiles WHERE id = ?1",
            params![profile_id],
            |r| r.get(0),
        )?;
        if exists == 0 {
            return Err(AppError::NotFound(format!("Profile {profile_id}")));
        }
        tx.execute("UPDATE profiles SET is_active = 0", [])?;
        let changed = tx.execute(
            "UPDATE profiles SET is_active = 1, updated_at = ?1 WHERE id = ?2",
            params![Utc::now().to_rfc3339(), profile_id],
        )?;
        if changed == 0 {
            return Err(AppError::NotFound(format!("Profile {profile_id}")));
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_profile(&self, profile_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let is_active: i64 = conn
            .query_row(
                "SELECT is_active FROM profiles WHERE id = ?1",
                params![profile_id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound(format!("Profile {profile_id}")))?;
        if is_active != 0 {
            return Err(AppError::Config(
                "Cannot delete the active profile. Switch to another profile first.".into(),
            ));
        }
        conn.execute("DELETE FROM profiles WHERE id = ?1", params![profile_id])?;
        Ok(())
    }

    // ---- Mods ----
    pub fn insert_mod(&self, m: &ModRecord, add_to_profile_id: Option<&str>) -> AppResult<()> {
        self.insert_sourced_mod(m, add_to_profile_id, None)
    }

    pub(crate) fn insert_sourced_mod(&self, m: &ModRecord, add_to_profile_id: Option<&str>, source: Option<&crate::mod_updates::Source>) -> AppResult<()> {
        let tags_json = serde_json::to_string(&m.tags)?;
        let mut db = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let conn = db.transaction()?;
        conn.execute(
            "INSERT INTO mods (id, name, folder_name, version, author, lane, is_master, staging_path, archive_name, nexus_mod_id, nexus_file_id, nexus_url, endorse_status, launched_with_mod, fomod_choices_json, tags_json, installed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                m.id,
                m.name,
                m.folder_name,
                m.version,
                m.author,
                m.lane.as_str(),
                m.is_master as i64,
                m.staging_path,
                m.archive_name,
                m.nexus_mod_id,
                m.nexus_file_id,
                m.nexus_url,
                m.endorse_status.as_str(),
                m.launched_with_mod as i64,
                m.fomod_choices_json,
                tags_json,
                m.installed_at
            ],
        )?;

        if m.is_master {
            if m.lane == ModLane::Ue4ssCore {
                // Only auto-attach store-specific UE4SS Core / Sig packs to profiles targeting a compatible store!
                let mut stmt = conn.prepare(
                    "SELECT id, store_platform, target_stores_json FROM profiles WHERE exclude_masters = 0",
                )?;
                let profs: Vec<(String, String, String)> = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                    .filter_map(Result::ok)
                    .collect();
                for (pid, plat_s, stores_json) in profs {
                    let mut stores: Vec<GamePlatform> =
                        serde_json::from_str(&stores_json).unwrap_or_default();
                    if stores.is_empty() {
                        stores.push(GamePlatform::from_str_lossy(&plat_s));
                    }
                    if is_ue4ss_compatible_with_stores(&m.tags, &m.name, &stores) {
                        conn.execute(
                            "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                             VALUES (?1, ?2, 1, -100)",
                            params![pid, m.id],
                        )?;
                    }
                }
            } else {
                conn.execute(
                    "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                     SELECT id, ?1, 1, -100 FROM profiles WHERE exclude_masters = 0",
                    params![m.id],
                )?;
            }
        }

        if let Some(pid) = add_to_profile_id {
            let max_order: i64 = conn
                .query_row(
                    "SELECT COALESCE(MAX(sort_order), 0) FROM profile_mods WHERE profile_id = ?1",
                    params![pid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            conn.execute(
                "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                 VALUES (?1, ?2, 1, ?3)",
                params![pid, m.id, max_order + 10],
            )?;
        }
        if let Some(source) = source {
            conn.execute("INSERT INTO mod_sources(mod_id, project, file) VALUES (?1,?2,?3)",
                params![m.id, source.project, source.file])?;
        }
        conn.commit()?;
        Ok(())
    }

    pub(crate) fn mod_source(&self, m:&ModRecord) -> AppResult<Option<crate::mod_updates::Source>> {
        use crate::mod_updates::Source;
        let stored = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?.query_row(
            "SELECT project,file FROM mod_sources WHERE mod_id=?1", [&m.id],
            |r| Ok(Source{project:r.get(0)?,file:r.get(1)?})).optional()?;
        Ok(stored.or_else(||Source::from_record(m)))
    }

    // Updating and recording the installed file must succeed together. A download,
    // including one that is later cancelled, never enters this log.
    pub(crate) fn update_mod_matched_version(
        &self,
        mod_id: &str,
        version: &str,
        source: Option<&crate::mod_updates::Source>,
    ) -> AppResult<()> {
        let mut db = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = db.transaction()?;
        let nexus_file_id = source.filter(|s| s.project > 0).and_then(|s| s.file);
        if let Some(fid) = nexus_file_id {
            tx.execute(
                "UPDATE mods SET version = ?1, nexus_file_id = ?2 WHERE id = ?3",
                params![version, fid, mod_id],
            )?;
        } else {
            tx.execute(
                "UPDATE mods SET version = ?1 WHERE id = ?2",
                params![version, mod_id],
            )?;
        }
        if let Some(s) = source {
            tx.execute(
                "INSERT OR REPLACE INTO mod_sources(mod_id, project, file) VALUES (?1, ?2, ?3)",
                params![mod_id, s.project, s.file],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn record_mod_update(&self, old:&ModRecord, new:&ModRecord, profile:&str, source:Option<&crate::mod_updates::Source>, deployments:&[(String,String,String)], rename_official:bool) -> AppResult<()> {
        let mut db = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = db.transaction()?;
        let next_name = if rename_official { new.name.as_str() } else { "" };
        let next_folder = if rename_official { new.folder_name.as_str() } else { "" };
        let count = tx.execute(
            "UPDATE mods SET version=?1, archive_name=?2, nexus_file_id=?3, installed_at=?4, fomod_choices_json=?5,
                    author=COALESCE(NULLIF(?6,''),author),
                    name=COALESCE(NULLIF(?10,''),name),
                    folder_name=COALESCE(NULLIF(?11,''),folder_name)
             WHERE id=?7 AND installed_at=?8 AND EXISTS(SELECT 1 FROM profile_mods WHERE mod_id=?7 AND profile_id=?9)",
            params![new.version,new.archive_name,source.filter(|s|s.project>0).and_then(|s|s.file),new.installed_at,
                    new.fomod_choices_json,new.author,old.id,old.installed_at,profile,next_name,next_folder])?;
        if count != 1 {
            return Err(AppError::Config("The mod or profile changed. Check for updates again.".into()));
        }
        for (key, previous, updated) in deployments {
            if tx.execute("UPDATE settings SET value=?3 WHERE key=?1 AND value=?2", params![key, previous, updated])? != 1 {
                return Err(AppError::Config("The server deployment changed. Retry the update.".into()));
            }
        }
        if let Some(source) = source {
            tx.execute("INSERT OR REPLACE INTO mod_sources(mod_id,project,file) VALUES (?1,?2,?3)",
                params![old.id,source.project,source.file])?;
        }
        // Zero is reserved for untracked local archives in the non-null history fields.
        tx.execute("INSERT INTO mod_update_log(mod_id,name,project,file,old_version,new_version,installed_at)
                    VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![old.id,old.name,source.map_or(0,|s|s.project),source.and_then(|s|s.file).unwrap_or(0),old.version,new.version,new.installed_at])?;
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn update_history(&self, profile:&str) -> AppResult<Vec<serde_json::Value>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT u.name,u.project,u.file,u.old_version,u.new_version,u.installed_at
             FROM mod_update_log u JOIN profile_mods p ON u.mod_id=p.mod_id
             WHERE p.profile_id=?1 ORDER BY u.id DESC LIMIT 50")?;
        let entries = stmt.query_map([profile], |r| Ok(serde_json::json!({
            "name":r.get::<_,String>(0)?, "project":r.get::<_,i64>(1)?, "file":r.get::<_,i64>(2)?,
            "before":r.get::<_,String>(3)?, "after":r.get::<_,String>(4)?, "at":r.get::<_,String>(5)?
        })))?.collect::<Result<Vec<_>,_>>()?;
        Ok(entries)
    }

    pub fn list_all_mods(&self) -> AppResult<Vec<ModRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, folder_name, version, author, lane, is_master, staging_path, archive_name, nexus_mod_id, nexus_file_id, nexus_url, endorse_status, launched_with_mod, fomod_choices_json, tags_json, installed_at
             FROM mods ORDER BY is_master DESC, name ASC",
        )?;
        let rows = stmt.query_map([], Self::row_to_mod)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_mod(&self, mod_id: &str) -> AppResult<ModRecord> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row(
            "SELECT id, name, folder_name, version, author, lane, is_master, staging_path, archive_name, nexus_mod_id, nexus_file_id, nexus_url, endorse_status, launched_with_mod, fomod_choices_json, tags_json, installed_at
             FROM mods WHERE id = ?1",
            params![mod_id],
            Self::row_to_mod,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Mod {mod_id}")))
    }

    pub fn set_mod_tags(&self, mod_id: &str, tags: &[String]) -> AppResult<()> {
        let cleaned: Vec<String> = tags
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let json = serde_json::to_string(&cleaned)?;
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE mods SET tags_json = ?1 WHERE id = ?2",
            params![json, mod_id],
        )?;
        Ok(())
    }

    pub fn set_mod_master(&self, mod_id: &str, is_master: bool) -> AppResult<()> {
        let m = self.get_mod(mod_id)?;
        let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let conn = guard.transaction()?;
        conn.execute(
            "UPDATE mods SET is_master = ?1 WHERE id = ?2",
            params![is_master as i64, mod_id],
        )?;
        if is_master {
            if m.lane == ModLane::Ue4ssCore {
                let profs: Vec<(String, String, String)> = {
                    let mut stmt = conn.prepare(
                        "SELECT id, store_platform, target_stores_json FROM profiles WHERE exclude_masters = 0",
                    )?;
                    let rows = stmt
                        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                        .collect::<Result<Vec<_>, _>>()?;
                    rows
                };
                for (pid, plat_s, stores_json) in profs {
                    let mut stores: Vec<GamePlatform> =
                        serde_json::from_str(&stores_json).unwrap_or_default();
                    if stores.is_empty() {
                        stores.push(GamePlatform::from_str_lossy(&plat_s));
                    }
                    if is_ue4ss_compatible_with_stores(&m.tags, &m.name, &stores) {
                        conn.execute(
                            "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                             VALUES (?1, ?2, 1, -100)",
                            params![pid, mod_id],
                        )?;
                    }
                }
            } else {
                conn.execute(
                    "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                     SELECT id, ?1, 1, -100 FROM profiles WHERE exclude_masters = 0",
                    params![mod_id],
                )?;
            }
        }
        conn.commit()?;
        Ok(())
    }

    pub fn update_mod_endorse_status(&self, mod_id: &str, status: EndorseStatus) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE mods SET endorse_status = ?1 WHERE id = ?2",
            params![status.as_str(), mod_id],
        )?;
        Ok(())
    }

    pub fn mark_active_mods_launched(&self, profile_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "UPDATE mods SET launched_with_mod = 1
             WHERE id IN (SELECT mod_id FROM profile_mods WHERE profile_id = ?1 AND enabled = 1)",
            params![profile_id],
        )?;
        Ok(())
    }

    pub(crate) fn mod_owners(&self, id:&str)->AppResult<Vec<String>> {
        let db=self.conn.lock().map_err(|e|AppError::Other(e.to_string()))?;
        let mut stmt=db.prepare("SELECT profile_id FROM profile_mods WHERE mod_id=?1")?;
        let rows=stmt.query_map([id],|r|r.get(0))?.collect::<Result<Vec<_>,_>>()?;
        Ok(rows)
    }

    pub(crate) fn commit_mod_edit(&self, m:&ModRecord, profile:Option<&str>, enabled:Option<bool>, last_owner:Option<&str>,
        deployments:&[(String,String,String)]) -> AppResult<()> {
        let mut db=self.conn.lock().map_err(|e|AppError::Other(e.to_string()))?;
        let tx=db.transaction()?;
        let stale=|| AppError::Config("The profile or deployment changed. Refresh and try again.".into());
        let current:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM mods WHERE id=?1 AND staging_path=?2 AND installed_at=?3)",
            params![m.id,m.staging_path,m.installed_at],|r|r.get(0))?;
        if !current {return Err(stale())}
        if let Some(pid)=last_owner {
            let exclusive:bool=tx.query_row("SELECT COUNT(*)=1 AND MAX(profile_id)=?2
                AND (SELECT is_master FROM mods WHERE id=?1)=0 FROM profile_mods WHERE mod_id=?1",
                params![m.id,pid],|r|r.get(0))?;
            if !exclusive {return Err(stale())}
        }
        for (key,old,new) in deployments {
            if tx.execute("UPDATE settings SET value=?3 WHERE key=?1 AND value=?2",params![key,old,new])?!=1{return Err(stale())}
        }
        match (profile,enabled) {
            (Some(id),Some(on))=>{
                tx.execute("INSERT INTO profile_mods(profile_id,mod_id,enabled,sort_order)
                    VALUES(?1,?2,?3,(SELECT COALESCE(MAX(sort_order),0)+10 FROM profile_mods WHERE profile_id=?1))
                    ON CONFLICT(profile_id,mod_id) DO UPDATE SET enabled=excluded.enabled",params![id,m.id,on])?;
            }
            (Some(id),None)=>{
                if m.is_master || tx.execute("DELETE FROM profile_mods WHERE profile_id=?1 AND mod_id=?2",params![id,m.id])?!=1 {
                    return Err(stale())
                }
            }
            (None,None)=>{tx.execute("DELETE FROM mods WHERE id=?1",[&m.id])?;}
            _=>return Err(stale())
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_mod(&self, mod_id: &str) -> AppResult<ModRecord> {
        let m = self.get_mod(mod_id)?;
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute("DELETE FROM mods WHERE id = ?1", params![mod_id])?;
        Ok(m)
    }

    // ---- Profile Mods & Load Order ----
    pub(crate) fn network_transaction(&self, id:&str, expected:&[ProfileModEntry],
        write:impl FnOnce(&rusqlite::Transaction<'_>)->AppResult<()>) -> AppResult<()> {
        let mut db=self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx=db.transaction()?;
        let exclude:bool=tx.query_row("SELECT exclude_masters FROM profiles WHERE id=?1",[id],|r|r.get(0))?;
        let current=Self::profile_entries(&tx,id,exclude)?;
        if serde_json::to_vec(&current)? != serde_json::to_vec(expected)? {
            return Err(AppError::Config("Profile changed during sync. Retrying on the next check.".into()));
        }
        write(&tx)?;
        tx.commit()?;
        Ok(())
    }

    pub fn list_profile_mods(&self, profile_id: &str) -> AppResult<Vec<ProfileModEntry>> {
        let profile = self.get_profile(profile_id)?;
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        Self::profile_entries(&conn,profile_id,profile.exclude_masters)
    }

    fn profile_entries(conn:&Connection,profile_id:&str,exclude_masters:bool)->AppResult<Vec<ProfileModEntry>> {
        let mut stmt = conn.prepare(
            "SELECT pm.profile_id, pm.mod_id, pm.enabled, pm.sort_order,
                    m.id, m.name, m.folder_name, m.version, m.author, m.lane, m.is_master,
                    m.staging_path, m.archive_name, m.nexus_mod_id, m.nexus_file_id, m.nexus_url,
                    m.endorse_status, m.launched_with_mod, m.fomod_choices_json, m.tags_json, m.installed_at
             FROM profile_mods pm
             JOIN mods m ON m.id = pm.mod_id
             WHERE pm.profile_id = ?1
             ORDER BY m.is_master DESC, pm.sort_order ASC, m.name ASC",
        )?;
        let rows = stmt.query_map(params![profile_id], |r| {
            let tags_str: String = r.get(19)?;
            let mod_record = ModRecord {
                id: r.get(4)?,
                name: r.get(5)?,
                folder_name: r.get(6)?,
                version: r.get(7)?,
                author: r.get(8)?,
                lane: ModLane::from_str_lossy(&r.get::<_, String>(9)?),
                is_master: r.get::<_, i64>(10)? != 0,
                staging_path: r.get(11)?,
                archive_name: r.get(12)?,
                nexus_mod_id: r.get(13)?,
                nexus_file_id: r.get(14)?,
                nexus_url: r.get(15)?,
                endorse_status: EndorseStatus::from_str_lossy(&r.get::<_, String>(16)?),
                launched_with_mod: r.get::<_, i64>(17)? != 0,
                fomod_choices_json: r.get(18)?,
                tags: serde_json::from_str(&tags_str).unwrap_or_default(),
                installed_at: r.get(20)?,
            };
            Ok(ProfileModEntry {
                profile_id: r.get(0)?,
                mod_id: r.get(1)?,
                enabled: r.get::<_, i64>(2)? != 0,
                sort_order: r.get(3)?,
                mod_record,
            })
        })?;
        let mut entries = Vec::new();
        for row in rows {
            let entry = row?;
            if exclude_masters && entry.mod_record.is_master {
                continue;
            }
            entries.push(entry);
        }
        Ok(entries)
    }

    pub fn set_profile_mod_enabled(
        &self,
        profile_id: &str,
        mod_id: &str,
        enabled: bool,
    ) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let max_order: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) FROM profile_mods WHERE profile_id = ?1",
                params![profile_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        conn.execute(
            "INSERT INTO profile_mods (profile_id, mod_id, enabled, sort_order)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(profile_id, mod_id) DO UPDATE SET enabled = excluded.enabled",
            params![profile_id, mod_id, enabled as i64, max_order + 10],
        )?;
        Ok(())
    }

    pub fn reorder_profile_mods(&self, profile_id: &str, ordered_mod_ids: &[String]) -> AppResult<()> {
        let mut conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = conn.transaction()?;
        // Validate the complete movable lane inside the same transaction. A
        // stale drag must not re-enable or reinsert a deleted profile member.
        let Some(first)=ordered_mod_ids.first() else {return Ok(())};
        let available={
            let mut q=tx.prepare(
                "SELECT pm.mod_id FROM profile_mods pm JOIN mods m ON m.id=pm.mod_id
                 WHERE pm.profile_id=?1 AND m.is_master=0
                 AND m.lane=(SELECT lane FROM mods WHERE id=?2)
                 AND m.lane IN ('ue4ss_mod','runeschema_mod','vanilla_pak','loose_config')"
            )?;
            let ids=q.query_map(params![profile_id,first],|row|row.get::<_,String>(0))?;
            ids.collect::<Result<std::collections::HashSet<_>,_>>()?
        };
        let requested=ordered_mod_ids.iter().cloned().collect::<std::collections::HashSet<_>>();
        if requested.len()!=ordered_mod_ids.len() || requested!=available {
            return Err(AppError::Config("The mod list changed. Refresh and reorder one loader at a time.".into()));
        }
        for (idx, mod_id) in ordered_mod_ids.iter().enumerate() {
            tx.execute(
                "UPDATE profile_mods SET sort_order=?3 WHERE profile_id=?1 AND mod_id=?2",
                params![profile_id,mod_id,((idx as i64)+1)*10],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    // ---- Save & Vanilla Backups ----
    pub fn save_file_target(&self, id: &str) -> AppResult<String> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        Ok(conn.query_row("SELECT metadata FROM single_save_backups WHERE id = ?1",
            params![id], |r| r.get(0))?)
    }

    pub fn insert_single_save(&self, rec: &SaveBackupRecord, target: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO single_save_backups (id, profile_id, record, metadata) VALUES (?1, ?2, ?3, ?4)",
            params![rec.id, rec.profile_id, serde_json::to_string(rec)?, target],
        )?;
        Ok(())
    }

    pub fn insert_save_backup(&self, rec: &SaveBackupRecord) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO save_backups (id, profile_id, platform, label, backup_kind, world_count, player_count, archive_path, size_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                rec.id,
                rec.profile_id,
                rec.platform.as_str(),
                rec.label,
                rec.backup_kind,
                rec.world_count as i64,
                rec.player_count as i64,
                rec.archive_path,
                rec.size_bytes as i64,
                rec.created_at
            ],
        )?;
        Ok(())
    }

    pub fn list_save_backups(&self, profile_id: Option<&str>) -> AppResult<Vec<SaveBackupRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut out = Vec::new();
        if let Some(pid) = profile_id {
            let mut stmt = conn.prepare(
                "SELECT id, profile_id, platform, label, backup_kind, world_count, player_count, archive_path, size_bytes, created_at
                 FROM save_backups WHERE profile_id = ?1 ORDER BY created_at DESC",
            )?;
            let rows = stmt.query_map(params![pid], Self::row_to_save_backup)?;
            for r in rows {
                out.push(r?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT id, profile_id, platform, label, backup_kind, world_count, player_count, archive_path, size_bytes, created_at
                 FROM save_backups ORDER BY created_at DESC",
            )?;
            let rows = stmt.query_map([], Self::row_to_save_backup)?;
            for r in rows {
                out.push(r?);
            }
        }
        let mut files = conn.prepare(
            "SELECT record FROM single_save_backups WHERE ?1 IS NULL OR profile_id = ?1",
        )?;
        for record in files.query_map(params![profile_id], |r| r.get::<_, String>(0))? {
            out.push(serde_json::from_str(&record?)?);
        }
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(out)
    }

    pub fn delete_save_backup(&self, id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        if conn.execute("DELETE FROM single_save_backups WHERE id = ?1", params![id])? == 0 {
            conn.execute("DELETE FROM save_backups WHERE id = ?1", params![id])?;
        }
        Ok(())
    }

    pub fn insert_vanilla_backup(&self, rec: &VanillaBackupRecord) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO vanilla_backups (id, platform, label, build_id, include_paks, backup_dir, size_bytes, file_count, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                rec.id,
                rec.platform.as_str(),
                rec.label,
                rec.build_id,
                rec.include_paks as i64,
                rec.backup_dir,
                rec.size_bytes as i64,
                rec.file_count as i64,
                rec.created_at
            ],
        )?;
        Ok(())
    }

    pub fn list_vanilla_backups(&self) -> AppResult<Vec<VanillaBackupRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, platform, label, build_id, include_paks, backup_dir, size_bytes, file_count, created_at
             FROM vanilla_backups ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(VanillaBackupRecord {
                id: r.get(0)?,
                platform: GamePlatform::from_str_lossy(&r.get::<_, String>(1)?),
                label: r.get(2)?,
                build_id: r.get(3)?,
                include_paks: r.get::<_, i64>(4)? != 0,
                backup_dir: r.get(5)?,
                size_bytes: r.get::<_, i64>(6)? as u64,
                file_count: r.get::<_, i64>(7)? as usize,
                created_at: r.get(8)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn delete_vanilla_backup(&self, id: &str) -> AppResult<Option<VanillaBackupRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let rec = conn
            .query_row(
                "SELECT id, platform, label, build_id, include_paks, backup_dir, size_bytes, file_count, created_at
                 FROM vanilla_backups WHERE id = ?1",
                params![id],
                |r| {
                    Ok(VanillaBackupRecord {
                        id: r.get(0)?,
                        platform: GamePlatform::from_str_lossy(&r.get::<_, String>(1)?),
                        label: r.get(2)?,
                        build_id: r.get(3)?,
                        include_paks: r.get::<_, i64>(4)? != 0,
                        backup_dir: r.get(5)?,
                        size_bytes: r.get::<_, i64>(6)? as u64,
                        file_count: r.get::<_, i64>(7)? as usize,
                        created_at: r.get(8)?,
                    })
                },
            )
            .optional()?;
        conn.execute("DELETE FROM vanilla_backups WHERE id = ?1", params![id])?;
        Ok(rec)
    }

    // ---- Launch Sessions (Profile + Modlist Snapshots for Crash Attribution) ----
    pub fn profile_selection(&self, profile_id: &str) -> AppResult<Vec<ModSnapshotEntry>> {
        Ok(self.list_profile_mods(profile_id)?.into_iter()
            .filter(|e| e.enabled)
            .map(|e| ModSnapshotEntry {
                mod_id: e.mod_record.id,
                name: e.mod_record.name,
                folder_name: e.mod_record.folder_name,
                version: e.mod_record.version,
                lane: e.mod_record.lane,
                is_master: e.mod_record.is_master,
                sort_order: e.sort_order,
            }).collect())
    }

    pub fn record_launch_session(
        &self,
        profile_id: &str,
        profile_name: &str,
        platform: GamePlatform,
    ) -> AppResult<LaunchSessionRecord> {
        let modlist = self.profile_selection(profile_id)?;
        let rec = LaunchSessionRecord {
            id: Uuid::new_v4().to_string(),
            profile_id: profile_id.to_string(),
            profile_name: profile_name.to_string(),
            platform,
            launched_at: Utc::now().to_rfc3339(),
            modlist,
        };
        let modlist_json = serde_json::to_string(&rec.modlist)?;
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO launch_sessions (id, profile_id, profile_name, platform, launched_at, modlist_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                rec.id,
                rec.profile_id,
                rec.profile_name,
                rec.platform.as_str(),
                rec.launched_at,
                modlist_json
            ],
        )?;
        Ok(rec)
    }

    pub fn find_session_for_timestamp(&self, ts_rfc3339: &str) -> AppResult<Option<LaunchSessionRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let row = conn
            .query_row(
                "SELECT id, profile_id, profile_name, platform, launched_at, modlist_json
                 FROM launch_sessions
                 WHERE launched_at <= ?1
                 ORDER BY launched_at DESC
                 LIMIT 1",
                params![ts_rfc3339],
                Self::row_to_launch_session,
            )
            .optional()?;
        if row.is_some() {
            return Ok(row);
        }
        // Fallback to latest session if clock/file mtime precedes first recorded session
        Ok(conn
            .query_row(
                "SELECT id, profile_id, profile_name, platform, launched_at, modlist_json
                 FROM launch_sessions
                 ORDER BY launched_at DESC
                 LIMIT 1",
                [],
                Self::row_to_launch_session,
            )
            .optional()?)
    }

    // ---- Nexus Download History ("Last Downloaded") ----
    pub fn record_nexus_download(
        &self,
        nexus_mod_id: i64,
        nexus_file_id: Option<i64>,
    ) -> AppResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO nexus_downloads (nexus_mod_id, nexus_file_id, last_downloaded_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(nexus_mod_id) DO UPDATE SET
               nexus_file_id = COALESCE(excluded.nexus_file_id, nexus_downloads.nexus_file_id),
               last_downloaded_at = excluded.last_downloaded_at",
            params![nexus_mod_id, nexus_file_id, now],
        )?;
        Ok(())
    }

    pub fn list_nexus_downloads(&self) -> AppResult<Vec<NexusDownloadRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT nexus_mod_id, nexus_file_id, last_downloaded_at FROM nexus_downloads",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(NexusDownloadRecord {
                nexus_mod_id: r.get(0)?,
                nexus_file_id: r.get(1)?,
                last_downloaded_at: r.get(2)?,
            })
        })?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    // ---- Server Worlds (Hosted Dedicated Servers with Earmarked Profiles) ----
    fn row_to_server_world(r: &rusqlite::Row<'_>) -> rusqlite::Result<ServerWorldRecord> {
        Ok(ServerWorldRecord {
            inherited: r.get(16)?,
            id: r.get(0)?,
            name: r.get(1)?,
            install_dir: r.get(2)?,
            profile_id: r.get(3)?,
            game_port: r.get::<_, i64>(4)? as u16,
            query_port: r.get::<_, i64>(5)? as u16,
            rest_api_port: r.get::<_, i64>(6)? as u16,
            rest_api_enabled: r.get::<_, i64>(7)? != 0,
            max_players: r.get::<_, i64>(8)? as u16,
            mods_enabled: r.get::<_, i64>(9)? != 0,
            server_password: r.get(10)?,
            sync_enabled: r.get::<_, i64>(11)? != 0,
            sync_password: r.get(12)?,
            extra_args: r.get(13)?,
            created_at: r.get(14)?,
            updated_at: r.get(15)?,
        })
    }

    // Invalidate the crash watcher's directory list without reading passwords or scanning drives.
    pub(crate) fn crash_watch_config(&self) -> AppResult<Vec<(String, String)>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut query = conn.prepare(
            "SELECT key, value FROM settings
             WHERE key IN ('active_platform','steam_root_override','epic_root_override','gamepass_root_override')
             UNION ALL SELECT id, install_dir FROM server_worlds ORDER BY 1",
        )?;
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_server_worlds(&self) -> AppResult<Vec<ServerWorldRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, name, install_dir, profile_id, game_port, query_port, rest_api_port, rest_api_enabled, max_players, mods_enabled, server_password, sync_enabled, sync_password, extra_args, created_at, updated_at, inherited
             FROM server_worlds ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], Self::row_to_server_world)?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn get_server_world(&self, world_id: &str) -> AppResult<ServerWorldRecord> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.query_row(
            "SELECT id, name, install_dir, profile_id, game_port, query_port, rest_api_port, rest_api_enabled, max_players, mods_enabled, server_password, sync_enabled, sync_password, extra_args, created_at, updated_at, inherited
             FROM server_worlds WHERE id = ?1",
            params![world_id],
            Self::row_to_server_world,
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Server world {world_id}")))
    }

    pub fn link_legacy(&self,w:&ServerWorldRecord)->AppResult<bool>{
        self.insert_server_pair(w, true)
    }

    /// Register the server and its mod profile together, even if SteamCMD later needs a retry.
    pub(crate) fn insert_server_pair(&self, w: &ServerWorldRecord, inherited: bool) -> AppResult<bool> {
        let mut conn=self.conn.lock().map_err(|e|AppError::Other(e.to_string()))?;
        let tx=conn.transaction()?;
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM server_worlds WHERE id=?1 OR install_dir=?2 COLLATE NOCASE)",params![w.id,w.install_dir],|r|r.get::<_,bool>(0))?{return Ok(false)}
        let now=Utc::now().to_rfc3339();
        let profile=tx.query_row("SELECT id FROM profiles WHERE server_world_id=?1 AND is_server_profile=1 AND sync_endpoint IS NULL LIMIT 1",params![w.id],|r|r.get::<_,String>(0)).optional()?;
        let pid=if let Some(p)=profile{p}else{
            let pid=Uuid::new_v4().to_string();
            let mut name=format!("Host: {}",w.name);
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM profiles WHERE name=?1)",params![name],|r|r.get::<_,bool>(0))?{name=format!("{} · {}",name,&pid[..8])}
            tx.execute("INSERT INTO profiles (id,name,description,is_server_profile,server_world_id,exclude_masters,created_at,updated_at)
                VALUES (?1,?2,?5,1,?3,?6,?4,?4)",params![pid,name,w.id,now,
                    if inherited { "Linked from original Sync" } else { "Dedicated server" },inherited])?;
            pid
        };
        tx.execute("INSERT INTO server_worlds (id,name,install_dir,profile_id,game_port,query_port,rest_api_port,rest_api_enabled,max_players,mods_enabled,sync_enabled,extra_args,inherited,created_at,updated_at)
            VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,0,?11,?13,?12,?12)",
            params![w.id,w.name,w.install_dir,pid,w.game_port,w.query_port,w.rest_api_port,w.rest_api_enabled,w.max_players,w.mods_enabled,w.extra_args,now,inherited])?;
        tx.commit()?;Ok(true)
    }

    pub fn create_server_world(
        &self,
        name: &str,
        install_dir: &str,
        profile_id: Option<&str>,
        game_port: u16,
        max_players: u16,
        sync_password: &str,
    ) -> AppResult<ServerWorldRecord> {
        let world_id = Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();
        let mut guard = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let tx = guard.transaction()?;

        // Automatically create an earmarked Server Profile if none specified
        let resolved_profile_id = if let Some(pid) = profile_id.filter(|s| !s.trim().is_empty()) {
            pid.to_string()
        } else {
            let mut p_name = format!("Host: {}", name.trim());
            let name_taken: i64 = tx.query_row(
                "SELECT COUNT(*) FROM profiles WHERE name = ?1",
                params![p_name],
                |r| r.get(0),
            )?;
            if name_taken > 0 {
                p_name = format!("{} · {}", p_name, &world_id[..8]);
            }
            let pid = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO profiles (id, name, description, is_active, exclude_masters, offline_mode, isolate_saves, launch_args, custom_engine_ini, is_server_profile, server_world_id, created_at, updated_at)
                 VALUES (?1, ?2, 'Earmarked Dedicated Server Profile', 0, 0, 0, 1, '', '', 1, ?3, ?4, ?4)",
                params![pid, p_name, world_id, now],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO profile_mods (profile_id, mod_id, enabled, sort_order)
                 SELECT ?1, id, 1, 0 FROM mods WHERE is_master = 1",
                params![pid],
            )?;
            pid
        };

        tx.execute(
            "INSERT INTO server_worlds (id, name, install_dir, profile_id, game_port, query_port, rest_api_port, rest_api_enabled, max_players, mods_enabled, server_password, sync_enabled, sync_password, extra_args, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 27015, 8212, 1, ?6, 1, '', 1, ?7, '', ?8, ?8)",
            params![
                world_id,
                name.trim(),
                install_dir.trim(),
                resolved_profile_id,
                game_port as i64,
                max_players as i64,
                sync_password,
                now
            ],
        )?;
        tx.commit()?;
        drop(guard);
        self.get_server_world(&world_id)
    }

    pub fn update_server_world(&self, world: &ServerWorldRecord) -> AppResult<ServerWorldRecord> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
            conn.execute(
                "UPDATE server_worlds SET name = ?1, install_dir = ?2, profile_id = ?3, game_port = ?4, query_port = ?5, rest_api_port = ?6, rest_api_enabled = ?7, max_players = ?8, mods_enabled = ?9, server_password = ?10, sync_enabled = ?11, sync_password = ?12, extra_args = ?13, updated_at = ?14
                 WHERE id = ?15",
                params![
                    world.name.trim(),
                    world.install_dir.trim(),
                    world.profile_id,
                    world.game_port as i64,
                    world.query_port as i64,
                    world.rest_api_port as i64,
                    world.rest_api_enabled as i64,
                    world.max_players as i64,
                    world.mods_enabled as i64,
                    world.server_password,
                    world.sync_enabled as i64,
                    world.sync_password,
                    world.extra_args,
                    now,
                    world.id
                ],
            )?;
        }
        self.get_server_world(&world.id)
    }

    pub fn delete_server_world(&self, world_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute("DELETE FROM server_worlds WHERE id = ?1", params![world_id])?;
        Ok(())
    }

    // ---- Associated Mod Log Sources (Help Center) ----
    pub fn list_mod_log_sources(&self) -> AppResult<Vec<ModLogSourceRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT id, mod_id, mod_name, label, path, notes, created_at
             FROM mod_log_sources ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ModLogSourceRecord {
                id: r.get(0)?,
                mod_id: r.get(1)?,
                mod_name: r.get(2)?,
                label: r.get(3)?,
                path: r.get(4)?,
                notes: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn add_mod_log_source(
        &self,
        mod_id: Option<&str>,
        mod_name: &str,
        label: &str,
        path: &str,
        notes: &str,
    ) -> AppResult<ModLogSourceRecord> {
        let rec = ModLogSourceRecord {
            id: Uuid::new_v4().to_string(),
            mod_id: mod_id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
            mod_name: mod_name.trim().to_string(),
            label: label.trim().to_string(),
            path: path.trim().to_string(),
            notes: notes.trim().to_string(),
            created_at: Utc::now().to_rfc3339(),
        };
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute(
            "INSERT INTO mod_log_sources (id, mod_id, mod_name, label, path, notes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                rec.id,
                rec.mod_id,
                rec.mod_name,
                rec.label,
                rec.path,
                rec.notes,
                rec.created_at
            ],
        )?;
        Ok(rec)
    }

    pub fn delete_mod_log_source(&self, source_id: &str) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Other(e.to_string()))?;
        conn.execute("DELETE FROM mod_log_sources WHERE id = ?1", params![source_id])?;
        Ok(())
    }

    fn row_to_launch_session(r: &rusqlite::Row<'_>) -> rusqlite::Result<LaunchSessionRecord> {
        let json_str: String = r.get(5)?;
        let modlist: Vec<ModSnapshotEntry> = serde_json::from_str(&json_str).unwrap_or_default();
        Ok(LaunchSessionRecord {
            id: r.get(0)?,
            profile_id: r.get(1)?,
            profile_name: r.get(2)?,
            platform: GamePlatform::from_str_lossy(&r.get::<_, String>(3)?),
            launched_at: r.get(4)?,
            modlist,
        })
    }

    fn row_to_mod(r: &rusqlite::Row<'_>) -> rusqlite::Result<ModRecord> {
        let tags_str: String = r.get(15)?;
        Ok(ModRecord {
            id: r.get(0)?,
            name: r.get(1)?,
            folder_name: r.get(2)?,
            version: r.get(3)?,
            author: r.get(4)?,
            lane: ModLane::from_str_lossy(&r.get::<_, String>(5)?),
            is_master: r.get::<_, i64>(6)? != 0,
            staging_path: r.get(7)?,
            archive_name: r.get(8)?,
            nexus_mod_id: r.get(9)?,
            nexus_file_id: r.get(10)?,
            nexus_url: r.get(11)?,
            endorse_status: EndorseStatus::from_str_lossy(&r.get::<_, String>(12)?),
            launched_with_mod: r.get::<_, i64>(13)? != 0,
            fomod_choices_json: r.get(14)?,
            tags: serde_json::from_str(&tags_str).unwrap_or_default(),
            installed_at: r.get(16)?,
        })
    }

    fn row_to_save_backup(r: &rusqlite::Row<'_>) -> rusqlite::Result<SaveBackupRecord> {
        Ok(SaveBackupRecord {
            id: r.get(0)?,
            profile_id: r.get(1)?,
            platform: GamePlatform::from_str_lossy(&r.get::<_, String>(2)?),
            label: r.get(3)?,
            backup_kind: r.get(4)?,
            world_count: r.get::<_, i64>(5)?.max(0) as usize,
            player_count: r.get::<_, i64>(6)?.max(0) as usize,
            archive_path: r.get(7)?,
            size_bytes: r.get::<_, i64>(8)? as u64,
            created_at: r.get(9)?,
        })
    }
}

fn is_ue4ss_compatible_with_stores(
    tags: &[String],
    name: &str,
    target_stores: &[GamePlatform],
) -> bool {
    let tags_lower: Vec<String> = tags.iter().map(|t| t.to_lowercase()).collect();
    let name_lower = name.to_lowercase();
    let is_wingdk = tags_lower
        .iter()
        .any(|t| t == "wingdk" || t == "gamepass" || t == "xbox")
        || name_lower.contains("wingdk")
        || name_lower.contains("gamepass")
        || name_lower.contains("game pass");
    let is_win64 = tags_lower
        .iter()
        .any(|t| t == "win64" || t == "steam" || t == "epic")
        || name_lower.contains("win64")
        || name_lower.contains("steam");

    if is_wingdk && !is_win64 {
        return target_stores.contains(&GamePlatform::GamePass);
    }
    if is_win64 && !is_wingdk {
        return target_stores
            .iter()
            .any(|s| matches!(s, GamePlatform::Steam | GamePlatform::Epic));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_only_targets_new_profiles_once_and_survives_reopening() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("launcher.db");
        let db = Database::open(&path).unwrap();
        assert!(db.get_setting("setup_starters").unwrap().is_some());
        db.set_setting("steam_root_override", "keep").unwrap();
        db.finish_setup(Some(GamePlatform::GamePass), Some("XboxGames"), Some("mods")).unwrap();
        assert_eq!(db.get_setting("staging_dir").unwrap().as_deref(), Some("mods"));
        assert!(db.list_profiles().unwrap().iter().all(|p|
            p.store_platform == GamePlatform::GamePass && p.target_stores == [GamePlatform::GamePass]));
        drop(db);
        let db = Database::open(&path).unwrap();
        assert!(db.get_setting("setup_starters").unwrap().is_none());
        assert_eq!(db.get_setting("active_platform").unwrap().as_deref(), Some("gamepass"));
        assert_eq!(db.get_setting("gamepass_root_override").unwrap().as_deref(), Some("XboxGames"));
        db.finish_setup(Some(GamePlatform::Epic), None, None).unwrap();
        assert_eq!(db.get_setting("active_platform").unwrap().as_deref(), Some("epic"));
        assert_eq!(db.get_setting("steam_root_override").unwrap().as_deref(), Some("keep"));
        assert_eq!(db.get_active_profile().unwrap().target_stores, [GamePlatform::GamePass]);
    }

    #[test]
    fn setup_skip_preserves_defaults_and_dismisses_the_guide() {
        let db = Database::open_in_memory().unwrap();
        db.finish_setup(None, None, None).unwrap();
        db.seed_defaults().unwrap();
        assert!(db.get_setting("setup_starters").unwrap().is_none());
        assert!(db.get_setting("active_platform").unwrap().is_none());
        assert_eq!(db.get_active_profile().unwrap().target_stores, [GamePlatform::Steam]);
    }

    #[test]
    fn reordering_is_local_to_one_loader() {
        let db=Database::open_in_memory().unwrap();
        let profile=db.get_active_profile().unwrap().id;
        for (id,lane) in [("LuaA",ModLane::Ue4ssMod),("SchemaA",ModLane::RuneschemaMod),
                          ("LuaB",ModLane::Ue4ssMod),("SchemaB",ModLane::RuneschemaMod)] {
            let m=ModRecord{id:id.into(),name:id.into(),folder_name:id.into(),version:"1".into(),author:String::new(),lane,
                is_master:false,staging_path:id.into(),archive_name:None,nexus_mod_id:None,nexus_file_id:None,
                nexus_url:None,endorse_status:EndorseStatus::Unknown,launched_with_mod:false,fomod_choices_json:None,
                tags:vec![],installed_at:Utc::now().to_rfc3339()};
            db.insert_mod(&m,Some(&profile)).unwrap();
        }
        db.set_profile_mod_enabled(&profile,"LuaA",false).unwrap();
        let rs_order=||db.list_profile_mods(&profile).unwrap().into_iter()
            .filter(|e| e.mod_record.lane==ModLane::RuneschemaMod).map(|e|(e.mod_id,e.sort_order)).collect::<Vec<_>>();
        let old=rs_order();
        db.reorder_profile_mods(&profile,&["LuaB".into(),"LuaA".into()]).unwrap();
        assert_eq!(rs_order(),old);
        db.reorder_profile_mods(&profile,&["SchemaB".into(),"SchemaA".into()]).unwrap();
        assert!(db.reorder_profile_mods(&profile,&["SchemaA".into(),"LuaB".into()]).is_err());
        assert!(db.reorder_profile_mods(&profile,&["LuaB".into(),"LuaB".into()]).is_err());
        let rows=db.list_profile_mods(&profile).unwrap();
        let lane=|which|rows.iter().filter(|e|e.mod_record.lane==which).collect::<Vec<_>>();
        let lua=crate::deployer::generate_ue4ss_mods_txt(true,&lane(ModLane::Ue4ssMod));
        let schema=crate::deployer::generate_runeschema_txt(&lane(ModLane::RuneschemaMod));
        assert!(lua.contains("RuneSchema : 1\r\nLuaB : 1\r\nLuaA : 0"));
        assert!(schema.contains("SchemaB : 1\r\nSchemaA : 1")&&!schema.contains("Lua"));
    }

    #[test]
    fn seeds_default_profiles_and_attaches_masters() {
        let db = Database::open_in_memory().unwrap();
        let profiles = db.list_profiles().unwrap();
        assert_eq!(profiles.len(), 2);
        let active = db.get_active_profile().unwrap();
        assert_eq!(active.name, "Default Modded");

        let ue4ss = ModRecord {
            id: "mod-ue4ss".into(),
            name: "UE4SS".into(),
            folder_name: "ue4ss".into(),
            version: "3.0.1".into(),
            author: "RE-UE4SS".into(),
            lane: ModLane::Ue4ssCore,
            is_master: true,
            staging_path: "C:\\staging\\ue4ss".into(),
            archive_name: Some("ue4ss.zip".into()),
            nexus_mod_id: None,
            nexus_file_id: None,
            nexus_url: None,
            endorse_status: EndorseStatus::Unknown,
            launched_with_mod: false,
            fomod_choices_json: None,
            tags: Vec::new(),
            installed_at: Utc::now().to_rfc3339(),
        };
        db.insert_mod(&ue4ss, Some(&active.id)).unwrap();

        // New profile automatically gets Master Files
        let coop = db
            .create_profile("Co-op Run", "Friends server", false, None)
            .unwrap();
        let coop_mods = db.list_profile_mods(&coop.id).unwrap();
        assert_eq!(coop_mods.len(), 1);
        assert!(coop_mods[0].mod_record.is_master);

        // Clean Vanilla excludes Master Files
        let vanilla = profiles.iter().find(|p| p.exclude_masters).unwrap();
        let vanilla_mods = db.list_profile_mods(&vanilla.id).unwrap();
        assert!(vanilla_mods.is_empty());

        // set_active_profile rolls back cleanly if target profile does not exist
        let before = db.get_active_profile().unwrap();
        assert!(db.set_active_profile("non-existent-profile-id").is_err());
        let after = db.get_active_profile().unwrap();
        assert_eq!(before.id, after.id);
    }
}
