use super::*;
use std::io::Write;

#[test]
fn reads_loader_file_version_without_a_recent_game_log() {
    let tmp = tempfile::tempdir().unwrap();
    let p = tmp.path().join("example.dll");
    let mut data = b"MZ".to_vec();
    data.extend(
        "VS_VERSION_INFO\0"
            .encode_utf16()
            .flat_map(u16::to_le_bytes),
    );
    data.extend([
        0, 0, 0xbd, 0x04, 0xef, 0xfe, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 7, 0,
    ]);
    fs::write(&p, &data).unwrap();
    assert_eq!(file_version(&p).as_deref(), Some("1.0.7.2"));
    assert!(older(Loader::RuneSchema, "1.0.6", "1.0.7.2"));
    assert!(older(Loader::RuneSchema, "1.0.7.1", "1.0.7.2"));
    assert!(!older(Loader::RuneSchema, "1.0.7.3", "1.0.7.2"));
}

fn put(root: &Path, name: &str, body: &str) {
    let p = root.join(name);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, body).unwrap()
}
fn client(root: &Path, store: GamePlatform) -> GameInstallation {
    let path = match store {
        GamePlatform::Steam => "steamapps/common/Dragonwilds",
        GamePlatform::GamePass => "XboxGames/Dragonwilds",
        GamePlatform::Epic => "Epic Games/Dragonwilds",
    };
    let folder = root.join(path);
    let bin = store.binary_subdir();
    put(
        &folder,
        &format!("RSDragonwilds/Binaries/{bin}/RSDragonwilds-{bin}-Shipping.exe"),
        "client",
    );
    game_detect::check_game_folder(store, &folder).unwrap()
}
fn ue(dir: &Path, body: &str) {
    put(dir, "ue4ss/UE4SS.dll", body);
    put(dir, "dwmapi.dll", "proxy");
    put(dir, "ue4ss/UE4SS-settings.ini", "default");
    put(dir, "ue4ss/Mods/mods.txt", "default order");
}
#[test]
fn included_loader_zips_match_each_client_and_the_dedicated_server() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    for store in [
        GamePlatform::Steam,
        GamePlatform::Epic,
        GamePlatform::GamePass,
    ] {
        let work = tempfile::tempdir_in(data).unwrap();
        let g = client(data, store);
        let archive = dedicated::bundled(store, work.path()).unwrap();
        let dest = work.path().join("source");
        extract(&archive, &dest).unwrap();
        let source = package(
            &dest,
            archive.file_name().unwrap().to_str().unwrap(),
            Loader::Ue4ss,
            store,
            true,
        )
        .unwrap();
        let order = fs::read_to_string(source.join("ue4ss/Mods/mods.txt")).unwrap();
        let names = order
            .lines()
            .filter_map(|l| l.split_once(':').map(|(k, _)| k.trim()))
            .collect::<Vec<_>>();
        let expected: Vec<&str> =
            serde_json::from_str(include_str!("../../loaders/ue4ss-mods.json")).unwrap();
        assert_eq!(names, expected);
        for name in names {
            assert!(bundled_mod(&name.to_uppercase()));
            assert!(source.join("ue4ss/Mods").join(name).is_dir());
        }
        assert!(!bundled_mod("shared") && !bundled_mod("KeybindsExtra"));
        let installed = apply(&g, Loader::Ue4ss, &source, "4.0.0", &db, data).unwrap();
        assert!(installed.ready());
        let bin = Path::new(&g.binaries_dir);
        assert!(bin.join("dwmapi.dll").is_file());
        assert!(!bin.join("version.dll").exists());
        assert_eq!(
            signature(Path::new(&g.ue4ss_dir)),
            store == GamePlatform::GamePass
        );
    }
    let root = data.join("server");
    put(&root, "RSDragonwildsServer.exe", "server");
    let bin = root.join("RSDragonwilds/Binaries/Win64");
    put(&bin, "ue4ss/UE4SS-settings.ini", "custom");
    put(&bin, "ue4ss/Mods/mods.txt", "OldMod : 1");
    let world = crate::profile_scan::profile(&root);
    let g = dedicated::installation(&world).unwrap();
    let source = dedicated::server_package(data).unwrap();
    let install = || apply_target(&g, Loader::Ue4ss, &source, "4.0.0", &db, data, true);
    put(&bin, "dwmapi.dll", "foreign");
    assert!(install().is_err());
    assert_eq!(fs::read(bin.join("dwmapi.dll")).unwrap(), b"foreign");
    fs::copy(source.join("dwmapi.dll"), bin.join("dwmapi.dll")).unwrap();
    assert!(install().unwrap().ready());
    assert!(install().unwrap().ready());
    assert_eq!(
        hash(&bin.join("version.dll")).unwrap(),
        hash(&source.join("version.dll")).unwrap()
    );
    assert!(!bin.join("dwmapi.dll").exists());
    assert!(!signature(Path::new(&g.ue4ss_dir)));
    assert_eq!(
        fs::read(bin.join("ue4ss/UE4SS-settings.ini")).unwrap(),
        b"custom"
    );
    assert_eq!(
        fs::read(bin.join("ue4ss/Mods/mods.txt")).unwrap(),
        b"OldMod : 1"
    );
    put(&bin, "version.dll", "other server loader");
    assert!(install().is_err());
    assert_eq!(
        fs::read(bin.join("version.dll")).unwrap(),
        b"other server loader"
    );
    put(&bin, "RSDragonwilds-Win64-Shipping.exe", "client");
    assert!(dedicated::installation(&world).is_err());
}

#[test]
fn official_server_schema_preserves_settings_and_addons() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    let root = data.join("server");
    put(&root, "RSDragonwildsServer.exe", "server");
    let bin = root.join("RSDragonwilds/Binaries/Win64");
    put(&bin, "version.dll", "server proxy");
    put(&bin, "ue4ss/UE4SS.dll", "UE");
    let g = dedicated::installation(&crate::profile_scan::profile(&root)).unwrap();
    let dest = Path::new(&g.runeschema_dir);
    put(dest, "settings/settings.ini", "private");
    put(dest, "mods/Other/data.json", "custom");
    let dir = data.join("schema");
    if let Some(path) = std::env::var_os("SYNC_QA_RUNESCHEMA_ZIP") {
        extract(Path::new(&path), &dir).unwrap();
    } else {
        put(&dir, "RuneSchema/dlls/main.dll", "schema");
        put(&dir, "RuneSchema/settings/settings.ini", "default");
    }
    let source = package(
        &dir,
        "RuneSchema-Steam.zip",
        Loader::RuneSchema,
        GamePlatform::Steam,
        true,
    )
    .unwrap();
    let installed =
        apply_target(&g, Loader::RuneSchema, &source, "1.0.6", &db, data, true).unwrap();
    assert!(installed.ready());
    assert!(dest.join("enabled.txt").is_file());
    assert_eq!(
        fs::read(dest.join("settings/settings.ini")).unwrap(),
        b"private"
    );
    assert_eq!(
        fs::read(dest.join("mods/Other/data.json")).unwrap(),
        b"custom"
    );
    assert_eq!(
        hash(&dest.join("dlls/main.dll")).unwrap(),
        hash(&source.join("dlls/main.dll")).unwrap()
    );
}

#[test]
fn isolates_stores_and_preserves_mods_during_updates() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    let gp = client(data, GamePlatform::GamePass);
    let pc = client(data, GamePlatform::Steam);
    let other = client(data, GamePlatform::Epic);
    let src = data.join("archive");
    let rs = src.join("RuneSchema");
    put(&rs, "dlls/main.dll", "schema");
    put(&rs, "settings/settings.ini", "default");
    put(&rs, "mods/my-mod/file.json", "must not replace");
    assert!(apply(&gp, Loader::RuneSchema, &rs, "1.0.6", &db, data).is_err());
    let wingdk = src.join("GamePass");
    let win64 = src.join("Steam");
    ue(&wingdk, "gp");
    ue(&win64, "pc");
    assert!(package(&src, "UE4SS.zip", Loader::Ue4ss, gp.platform, false).is_err());
    put(
        &wingdk,
        "ue4ss/UE4SS_Signatures/StaticConstructObject.lua",
        "gp signature",
    );
    for (game, expected) in [(&gp, &wingdk), (&pc, &win64), (&other, &win64)] {
        assert_eq!(
            &package(&src, "UE4SS.zip", Loader::Ue4ss, game.platform, false).unwrap(),
            expected
        );
    }
    assert!(!inspect(&gp, Loader::Ue4ss, &db, data).unwrap().installed);
    assert!(apply(&gp, Loader::Ue4ss, &wingdk, "4.0.0", &db, data)
        .unwrap()
        .ready());
    assert!(!Loader::Ue4ss.dll(&pc).exists() && !Loader::Ue4ss.dll(&other).exists());
    let user = Path::new(&gp.ue4ss_dir);
    put(user, "UE4SS-settings.ini", "keep");
    put(user, "Mods/mods.txt", "mine : 1");
    put(user, "Mods/RuneSchema/settings/settings.ini", "keep");
    put(user, "Mods/RuneSchema/mods/my-mod/file.json", "keep");
    ue(&wingdk, "new");
    assert!(apply(&gp, Loader::Ue4ss, &wingdk, "4.1.0", &db, data)
        .unwrap()
        .ready());
    assert!(apply(&gp, Loader::Ue4ss, &wingdk, "4.0.0", &db, data).is_err());
    assert!(apply(&gp, Loader::RuneSchema, &rs, "1.0.7", &db, data)
        .unwrap()
        .ready());
    put(&rs, "dlls/main.dll", "updated");
    let updated = apply(&gp, Loader::RuneSchema, &rs, "1.0.7.1", &db, data).unwrap();
    assert_eq!(updated.version.as_deref(), Some("1.0.7.1"));
    assert_eq!(
        fs::read_to_string(Loader::RuneSchema.dll(&gp)).unwrap(),
        "updated"
    );
    assert_eq!(fs::read_to_string(Loader::Ue4ss.dll(&gp)).unwrap(), "new");
    assert!(user.join("Mods/RuneSchema/enabled.txt").is_file());
    assert_eq!(
        fs::read_to_string(user.join("Mods/mods.txt")).unwrap(),
        "mine : 1"
    );
    for path in [
        "UE4SS-settings.ini",
        "Mods/RuneSchema/settings/settings.ini",
        "Mods/RuneSchema/mods/my-mod/file.json",
    ] {
        assert_eq!(fs::read_to_string(user.join(path)).unwrap(), "keep");
    }
}
#[test]
fn failed_install_restores_previous_loader() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    let pc = client(data, GamePlatform::Steam);
    let src = data.join("source");
    ue(&src, "original");
    apply(&pc, Loader::Ue4ss, &src, "4.0.0", &db, data).unwrap();
    put(&src, "ue4ss/UE4SS.dll", "");
    put(&src, "dwmapi.dll", "different");
    assert!(apply(&pc, Loader::Ue4ss, &src, "4.1.0", &db, data).is_err());
    assert_eq!(
        fs::read_to_string(Loader::Ue4ss.dll(&pc)).unwrap(),
        "original"
    );
    assert_eq!(
        fs::read_to_string(Path::new(&pc.binaries_dir).join("dwmapi.dll")).unwrap(),
        "proxy"
    );
}
#[test]
fn rejects_unsafe_ambiguous_and_server_packages() {
    let temp = tempfile::tempdir().unwrap();
    let d = temp.path();
    let p = d.join("bad.zip");
    let mut z = zip::ZipWriter::new(fs::File::create(&p).unwrap());
    z.start_file("../escape.dll", zip::write::SimpleFileOptions::default())
        .unwrap();
    z.write_all(b"bad").unwrap();
    z.finish().unwrap();
    assert!(extract(&p, &d.join("out")).is_err());
    assert!(!d.join("escape.dll").exists());
    ue(d, "dll");
    for name in [
        "UE4SS.zip",
        "server-steam.zip",
        "Steam-GamePass.zip",
        "WinGDK.zip",
    ] {
        assert!(package(d, name, Loader::Ue4ss, GamePlatform::Steam, false).is_err());
    }
    assert!(package(d, "Win64.zip", Loader::Ue4ss, GamePlatform::Steam, false).is_ok());
    put(d, "version.dll", "server");
    assert!(package(d, "Win64.zip", Loader::Ue4ss, GamePlatform::Steam, false).is_err());
}

#[test]
fn parses_runeschema_universal_and_legacy_github_releases() {
    // Current unified release format (v1.0.7.4+) with universal ZIP + Vortex + Helpy assets
    let v1074 = serde_json::json!({
        "tag_name": "v1.0.7.4",
        "draft": false,
        "prerelease": false,
        "assets": [
            {
                "id": 987229728,
                "name": "RuneSchema-Helpy-1.0.7.4-Vortex.zip",
                "digest": "sha256:2a098eed1f940ad911c24ba13800287b96648a1104efc7ffcf1603608319e93c"
            },
            {
                "id": 987229754,
                "name": "RuneSchema.Helpy-Standalone-1.0.7.4.zip",
                "digest": "sha256:95dba8108183de5e85e85f012ec76e45b4b48a2d779d0115a989f9ccc2f00000"
            },
            {
                "id": 987229720,
                "name": "RuneSchema-1.0.7.4-Vortex.zip",
                "digest": "sha256:ce651b85707189a93d916973775ffee7f6e8d2a5218c9845f29f6d8a3682e166"
            },
            {
                "id": 987229797,
                "name": "RuneSchema-1.0.7.4.zip",
                "digest": "sha256:181eeb29aa587169bf18218a00557ced2f0e67365aa18745456f8199ff9fb0f1"
            },
            {
                "id": 987232123,
                "name": "SHA256SUMS.txt",
                "digest": "sha256:ed4c44e1d5ec237022b60d95a8f3125505d7efaa66435a82eac30cd4a7350000"
            }
        ]
    });
    let gp = parse_runeschema_release(&v1074, GamePlatform::GamePass).unwrap();
    assert_eq!(gp.version, "1.0.7.4");
    assert!(gp.url.ends_with("/RuneSchema-1.0.7.4.zip"));
    assert_eq!(
        gp.digest,
        "181eeb29aa587169bf18218a00557ced2f0e67365aa18745456f8199ff9fb0f1"
    );

    let steam = parse_runeschema_release(&v1074, GamePlatform::Steam).unwrap();
    assert_eq!(steam.version, "1.0.7.4");
    assert!(steam.url.ends_with("/RuneSchema-1.0.7.4.zip"));

    // Legacy storefront-specific Manual release still preferred when present
    let legacy = serde_json::json!({
        "tag_name": "v1.0.6",
        "draft": false,
        "prerelease": false,
        "assets": [
            {
                "id": 1,
                "name": "RuneSchema-1.0.6-Manual-GamePass.zip",
                "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            },
            {
                "id": 2,
                "name": "RuneSchema-1.0.6-Manual-Steam.zip",
                "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
            }
        ]
    });
    let legacy_gp = parse_runeschema_release(&legacy, GamePlatform::GamePass).unwrap();
    assert!(legacy_gp.url.ends_with("/RuneSchema-1.0.6-Manual-GamePass.zip"));
    let legacy_steam = parse_runeschema_release(&legacy, GamePlatform::Steam).unwrap();
    assert!(legacy_steam.url.ends_with("/RuneSchema-1.0.6-Manual-Steam.zip"));
}

#[test]
fn parses_settings_menu_github_release_and_skips_addon_zips() {
    let multi = serde_json::json!({
        "tag_name": "v1.2.3",
        "draft": false,
        "prerelease": false,
        "assets": [
            {
                "name": "StacksWeights-6.0.0.zip",
                "browser_download_url": "https://github.com/gh0sted5456-us/RSDW-SettingsMenu/releases/download/v1.2.3/StacksWeights-6.0.0.zip",
                "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
            },
            {
                "name": "FarmersQoL-2.0.0.zip",
                "browser_download_url": "https://github.com/gh0sted5456-us/RSDW-SettingsMenu/releases/download/v1.2.3/FarmersQoL-2.0.0.zip"
            },
            {
                "name": "SettingsMenu-1.2.3.zip",
                "browser_download_url": "https://github.com/gh0sted5456-us/RSDW-SettingsMenu/releases/download/v1.2.3/SettingsMenu-1.2.3.zip",
                "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
            }
        ]
    });
    let rel = parse_settings_menu_release(&multi).unwrap();
    assert_eq!(rel.version, "1.2.3");
    assert!(rel.url.ends_with("/SettingsMenu-1.2.3.zip"));
    assert_eq!(
        rel.digest,
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    );

    let prerelease = serde_json::json!({
        "tag_name": "v1.3.0-rc1",
        "draft": false,
        "prerelease": true,
        "assets": [
            {
                "name": "SettingsMenu-1.3.0-rc1.zip",
                "browser_download_url": "https://github.com/gh0sted5456-us/RSDW-SettingsMenu/releases/download/v1.3.0-rc1/SettingsMenu-1.3.0-rc1.zip"
            }
        ]
    });
    assert!(parse_settings_menu_release(&prerelease).is_err());

    let single = serde_json::json!({
        "tag_name": "1.0.0",
        "draft": false,
        "prerelease": false,
        "assets": [
            {
                "name": "release-v1.0.0.7z",
                "browser_download_url": "https://github.com/gh0sted5456-us/RSDW-SettingsMenu/releases/download/1.0.0/release-v1.0.0.7z"
            }
        ]
    });
    let rel_single = parse_settings_menu_release(&single).unwrap();
    assert_eq!(rel_single.version, "1.0.0");
    assert!(rel_single.url.ends_with("/release-v1.0.0.7z"));
    assert!(rel_single.digest.is_empty());
}

#[test]
fn installs_and_updates_settings_menu_preserving_user_config() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    let pc = client(data, GamePlatform::Steam);
    let src = data.join("sm_src");
    put(&src, "SettingsMenu/dlls/main.dll", "sm-v1");
    put(&src, "SettingsMenu/settings.ini", "default-ini");
    put(&src, "SettingsMenu/ID.txt", "ModId: SettingsMenu\nVersion: 1.0.0\n");

    // Requires UE4SS first
    let pkg = package(
        &src,
        "SettingsMenu-1.0.0.zip",
        Loader::SettingsMenu,
        GamePlatform::Steam,
        false,
    )
    .unwrap();
    assert!(apply(&pc, Loader::SettingsMenu, &pkg, "1.0.0", &db, data).is_err());

    // Install UE4SS then SettingsMenu
    let ue_src = data.join("ue_src");
    ue(&ue_src, "ue4ss-bin");
    apply(&pc, Loader::Ue4ss, &ue_src, "4.0.0", &db, data).unwrap();

    let installed = apply(&pc, Loader::SettingsMenu, &pkg, "1.0.0", &db, data).unwrap();
    assert!(installed.ready());
    assert_eq!(installed.version.as_deref(), Some("1.0.0"));
    let sm_dir = Path::new(&pc.ue4ss_mods_dir).join("SettingsMenu");
    assert!(sm_dir.join("enabled.txt").is_file());
    assert_eq!(
        fs::read_to_string(sm_dir.join("settings.ini")).unwrap(),
        "default-ini"
    );

    // Customize settings.ini and verify update preserves it
    fs::write(sm_dir.join("settings.ini"), "user-custom-ini").unwrap();
    let src2 = data.join("sm_src2");
    put(&src2, "dlls/main.dll", "sm-v2");
    put(&src2, "settings.ini", "new-default-ini");
    put(&src2, "ID.txt", "ModId: SettingsMenu\nVersion: 1.1.0\n");
    let pkg2 = package(
        &src2,
        "SettingsMenu-1.1.0.zip",
        Loader::SettingsMenu,
        GamePlatform::Steam,
        false,
    )
    .unwrap();
    let updated = apply(&pc, Loader::SettingsMenu, &pkg2, "1.1.0", &db, data).unwrap();
    assert!(updated.ready());
    assert_eq!(updated.version.as_deref(), Some("1.1.0"));
    assert_eq!(
        fs::read_to_string(sm_dir.join("dlls/main.dll")).unwrap(),
        "sm-v2"
    );
    assert_eq!(
        fs::read_to_string(sm_dir.join("settings.ini")).unwrap(),
        "user-custom-ini"
    );

    // Identity should resolve GitHub repo even without github url in ID.txt
    let id = crate::mod_identity::read(&sm_dir).unwrap();
    assert_eq!(id.github_repo.as_deref(), Some(SETTINGS_MENU_REPO));
    assert_eq!(id.version.as_deref(), Some("1.1.0"));

    // And even without ID.txt, SettingsMenu/dlls/main.dll synthesizes GitHub repo
    fs::remove_file(sm_dir.join("ID.txt")).unwrap();
    let synthesized = crate::mod_identity::read(&sm_dir).unwrap();
    assert_eq!(synthesized.mod_id, "SettingsMenu");
    assert_eq!(synthesized.github_repo.as_deref(), Some(SETTINGS_MENU_REPO));
    assert_eq!(synthesized.project_id, Some(939));
}

#[test]
fn installs_and_updates_mod_menu_ignoring_example_dir() {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path();
    let db = Database::open_in_memory().unwrap();
    let pc = client(data, GamePlatform::Steam);
    let src = data.join("mm_src");
    put(&src, "ModMenu/Scripts/main.lua", "-- modmenu v1");
    put(&src, "ModMenu/example/Scripts/main.lua", "-- example only");
    put(&src, "ModMenu/config.json", "{\"hotkey\":\"F4\"}");

    // Requires UE4SS first
    let pkg = package(
        &src,
        "ModMenu-1.0.0.zip",
        Loader::ModMenu,
        GamePlatform::Steam,
        false,
    )
    .unwrap();
    assert!(apply(&pc, Loader::ModMenu, &pkg, "1.0.0", &db, data).is_err());

    // Install UE4SS then ModMenu
    let ue_src = data.join("ue_src");
    ue(&ue_src, "ue4ss-bin");
    apply(&pc, Loader::Ue4ss, &ue_src, "4.0.0", &db, data).unwrap();

    let installed = apply(&pc, Loader::ModMenu, &pkg, "1.0.0", &db, data).unwrap();
    assert!(installed.ready());
    let mm_dir = Path::new(&pc.ue4ss_mods_dir).join("ModMenu");
    assert!(mm_dir.join("enabled.txt").is_file());
    assert_eq!(
        fs::read_to_string(mm_dir.join("Scripts/main.lua")).unwrap(),
        "-- modmenu v1"
    );

    // Customize config.json and verify update preserves it
    fs::write(mm_dir.join("config.json"), "{\"hotkey\":\"F8\"}").unwrap();
    let src2 = data.join("mm_src2");
    put(&src2, "Scripts/main.lua", "-- modmenu v2");
    put(&src2, "config.json", "{\"hotkey\":\"F4\"}");
    let pkg2 = package(
        &src2,
        "ModMenu-1.2.0.zip",
        Loader::ModMenu,
        GamePlatform::Steam,
        false,
    )
    .unwrap();
    let updated = apply(&pc, Loader::ModMenu, &pkg2, "1.2.0", &db, data).unwrap();
    assert!(updated.ready());
    assert_eq!(
        fs::read_to_string(mm_dir.join("Scripts/main.lua")).unwrap(),
        "-- modmenu v2"
    );
    assert_eq!(
        fs::read_to_string(mm_dir.join("config.json")).unwrap(),
        "{\"hotkey\":\"F8\"}"
    );
}

#[test]
fn parses_sync_github_ue4ss_manifest_for_steam_gamepass_and_server() {
    let raw = include_str!("../../loaders/ue4ss-manifest.json");
    let doc: serde_json::Value = serde_json::from_str(raw).unwrap();

    assert_eq!(
        doc["annotations"]["nexusGamePassModId"].as_i64(),
        Some(UE4SS_NEXUS_GAMEPASS_MOD_ID)
    );
    assert_eq!(
        doc["annotations"]["nexusSteamModId"].as_i64(),
        Some(UE4SS_NEXUS_STEAM_MOD_ID)
    );

    let steam = parse_sync_ue4ss_manifest(&doc, GamePlatform::Steam, false).unwrap();
    assert_eq!(steam.version, "4.0.0");
    assert!(steam.id.starts_with("github-ue4ss-steam-4.0.0-"));
    assert!(steam.proxy_url.is_empty());

    let gp = parse_sync_ue4ss_manifest(&doc, GamePlatform::GamePass, false).unwrap();
    assert_eq!(gp.version, "4.0.0");
    assert!(gp.id.starts_with("github-ue4ss-gamepass-4.0.0-"));
    assert_ne!(steam.digest, gp.digest);

    let srv = parse_sync_ue4ss_manifest(&doc, GamePlatform::Steam, true).unwrap();
    assert_eq!(srv.version, "4.0.0");
    assert!(srv.id.starts_with("github-ue4ss-server-4.0.0-"));
    assert!(!srv.proxy_url.is_empty());
    assert_eq!(srv.proxy_digest.len(), 64);

    // Bundled fast-path SHA matching succeeds for all three targets
    let tmp = tempfile::tempdir().unwrap();
    assert!(dedicated::bundled_if_matching_sha(GamePlatform::Steam, &steam.digest, tmp.path()).is_ok());
    assert!(dedicated::bundled_if_matching_sha(GamePlatform::GamePass, &gp.digest, tmp.path()).is_ok());
    assert!(dedicated::bundled_server_proxy_if_matching_sha(&srv.proxy_digest, tmp.path()).is_ok());

    // Untrusted download hosts are strictly rejected
    let mut bad_doc = doc.clone();
    bad_doc["packages"]["steam"]["url"] =
        serde_json::json!("https://evil.example.com/UE4SS-4.0.0-Steam.zip");
    assert!(parse_sync_ue4ss_manifest(&bad_doc, GamePlatform::Steam, false).is_err());
}
