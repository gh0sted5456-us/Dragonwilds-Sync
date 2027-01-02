use crate::error::{AppError, AppResult};
use crate::models::{GamePlatform, ProfileRecord};
use std::path::{Path, PathBuf};
use std::process::Command;

// Unlike a profile shortcut this launches the current Game Pass files directly.
// Only the launcher chooses the executable and log destination.
#[tauri::command]
pub async fn create_logging_shortcut(state:tauri::State<'_,crate::AppState>,destination:String)->AppResult<()>{
    let mut settings=state.get_settings()?;
    settings.active_platform=GamePlatform::GamePass;
    tauri::async_runtime::spawn_blocking(move||{
        let inst=crate::game_detect::active_installation(&settings)?;
        let exe=crate::game_detect::find_gamepass_launch_helper(Path::new(&inst.root_path))
            .ok_or_else(||AppError::Config("Choose the Xbox game folder containing gamelaunchhelper.exe in Game setup.".into()))?;
        save_log_link(&exe,Path::new(&inst.logs_dir),Path::new(&destination))
    }).await.map_err(|e|AppError::Other(e.to_string()))?
}
#[cfg(not(windows))]
fn save_log_link(_: &Path,_:&Path,_:&Path)->AppResult<()>{
    Err(AppError::Config("Game Pass logging shortcuts require Windows.".into()))
}
#[cfg(windows)]
fn save_log_link(exe:&Path,logs:&Path,dest:&Path)->AppResult<()>{
    use std::os::windows::process::CommandExt;
    if !dest.is_absolute()||dest.try_exists()?||!dest.extension().is_some_and(|v|v.eq_ignore_ascii_case("lnk")){
        return Err(AppError::Config("Choose a new Windows shortcut filename.".into()))
    }
    let tmp=tempfile::tempdir_in(dest.parent().unwrap())?;
    let link=tmp.path().join("Logging.lnk");
    let status=Command::new("powershell.exe").creation_flags(0x08000000)
        .env("DW_LINK",&link).env("DW_TARGET",exe).env("DW_LOG",logs.join("RSDragonwilds.log"))
        .args(["-NoProfile","-NonInteractive","-Command",r#"
            $ErrorActionPreference='Stop'
            $shell=New-Object -ComObject WScript.Shell
            $s=$shell.CreateShortcut($env:DW_LINK)
            $s.TargetPath=$env:DW_TARGET
            $s.WorkingDirectory=[IO.Path]::GetDirectoryName($env:DW_TARGET)
            $s.Arguments='-log -abslog="'+$env:DW_LOG+'"'
            $s.Description='Dragonwilds Game Pass with logging'
            $s.Save()
            $read=$shell.CreateShortcut($env:DW_LINK)
            $expectedTarget=(Get-Item -LiteralPath $env:DW_TARGET).FullName
            $actualTarget=(Get-Item -LiteralPath $read.TargetPath).FullName
            if($actualTarget -ne $expectedTarget -or $read.Arguments -ne $s.Arguments){throw "Unexpected shortcut: actual=$actualTarget expected=$expectedTarget"}
        "#]).status()?;
    if !status.success(){return Err(AppError::Config("Windows could not verify the logging shortcut.".into()))}
    let mut target=std::fs::File::create_new(dest)?;
    std::io::copy(&mut std::fs::File::open(link)?,&mut target)?;
    Ok(())
}

#[cfg(all(test,windows))]
#[test]
fn logging_shortcut_points_to_helper_and_preserves_existing_files(){
    let d=tempfile::tempdir().unwrap();
    let root=d.path().join("Xbox Test");
    std::fs::create_dir(&root).unwrap();
    let exe=root.join("gamelaunchhelper.exe");
    std::fs::write(&exe,"inert").unwrap();
    let dest=root.join("Test.lnk");
    save_log_link(&exe,&root,&dest).unwrap();
    assert!(save_log_link(&exe,&root,&dest).is_err());
    assert_eq!(std::fs::read_to_string(&exe).unwrap(),"inert");
}

/// Creates a Windows Desktop `.lnk` shortcut named after the profile, with a custom
/// Dragonwilds emblem + store/profile badge `.ico`, launching `--launch-profile <id>`.
pub fn create_profile_desktop_shortcut(
    profile: &ProfileRecord,
    data_dir: &Path,
) -> AppResult<PathBuf> {
    let desktop = dirs::desktop_dir()
        .ok_or_else(|| AppError::Config("Could not locate your Windows Desktop folder.".into()))?;
    std::fs::create_dir_all(&desktop)?;

    let icons_dir = data_dir.join("shortcut_icons");
    std::fs::create_dir_all(&icons_dir)?;
    let ico_path = icons_dir.join(format!("{}.ico", profile.id));
    generate_badged_profile_ico(profile, &ico_path)?;

    let safe_title: String = profile
        .name
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\r' | '\n' | '\0' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = safe_title.trim().trim_matches(|c| c == '.' || c == ' ');
    let reserved = matches!(
        trimmed.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    let lnk_name = if trimmed.is_empty() || trimmed.contains("..") || reserved {
        "Dragonwilds Profile".to_string()
    } else {
        trimmed.to_string()
    };
    let lnk_path = desktop.join(format!("{lnk_name}.lnk"));

    let exe_path = std::env::current_exe()?;
    let exe_dir = exe_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));

    #[cfg(windows)]
    {
        // Pass all dynamic values via environment variables so quotes (including Unicode
        // smart quotes) or PowerShell syntax in profile names can never inject code.
        const PS_SCRIPT: &str = "$ws = New-Object -ComObject WScript.Shell; \
             $sc = $ws.CreateShortcut($env:DW_LNK); \
             $sc.TargetPath = $env:DW_EXE; \
             $sc.Arguments = '--launch-profile ' + $env:DW_PROFILE_ID; \
             $sc.WorkingDirectory = $env:DW_CWD; \
             $sc.IconLocation = $env:DW_ICON + ',0'; \
             $sc.Description = 'Launch RuneScape: Dragonwilds — ' + $env:DW_DESC; \
             $sc.Save()";

        let clean_desc: String = profile
            .name
            .chars()
            .filter(|c| !c.is_control())
            .collect();
        let mut cmd = Command::new("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", PS_SCRIPT])
            .env("DW_LNK", &lnk_path)
            .env("DW_EXE", &exe_path)
            .env("DW_PROFILE_ID", &profile.id)
            .env("DW_CWD", &exe_dir)
            .env("DW_ICON", &ico_path)
            .env("DW_DESC", &clean_desc);
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let out = cmd.output()?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(AppError::Other(format!(
                "Failed to create Windows desktop shortcut: {err}"
            )));
        }
    }

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        // Prefer $APPIMAGE path when running inside a Linux / Steam Deck AppImage
        let target_exec = std::env::var("APPIMAGE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| exe_path.to_string_lossy().to_string());
        let png_path = icons_dir.join(format!("{}.png", profile.id));
        // Extract embedded PNG payload (starts after the 22-byte ICO header)
        if let Ok(ico_bytes) = std::fs::read(&ico_path) {
            if ico_bytes.len() > 22 {
                let _ = std::fs::write(&png_path, &ico_bytes[22..]);
            }
        }
        let clean_desktop_val = |s: &str| -> String {
            s.chars()
                .filter(|c| !c.is_control())
                .collect::<String>()
                .replace('%', "%%")
        };
        let clean_exec_arg = |s: &str| -> String {
            s.chars()
                .filter(|c| !c.is_control())
                .collect::<String>()
                .replace('\\', "\\\\")
                .replace('"', "\\\"")
                .replace('$', "\\$")
                .replace('`', "\\`")
                .replace('%', "%%")
        };
        let clean_name = clean_desktop_val(&profile.name);
        let clean_id: String = profile
            .id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
            .collect();
        let desktop_path = desktop.join(format!("{lnk_name}.desktop"));
        let entry = format!(
            "[Desktop Entry]\nType=Application\nName={}\nComment=Launch RuneScape: Dragonwilds — {}\nExec=\"{}\" --launch-profile {}\nIcon={}\nTerminal=false\nCategories=Game;\n",
            clean_name,
            clean_name,
            clean_exec_arg(&target_exec),
            clean_id,
            clean_desktop_val(&png_path.to_string_lossy())
        );
        std::fs::write(&desktop_path, entry)?;
        let _ = std::fs::set_permissions(&desktop_path, std::fs::Permissions::from_mode(0o755));
        return Ok(desktop_path);
    }

    #[cfg(not(any(windows, target_os = "linux")))]
    {
        return Err(AppError::Config(
            "Desktop shortcuts are supported on Windows (.lnk) and Linux / Steam Deck (.desktop)."
                .into(),
        ));
    }

    #[cfg(windows)]
    Ok(lnk_path)
}

/// Reuse the supplied app icon and mark the profile's platform in its lower corner.
pub fn generate_badged_profile_ico(profile: &ProfileRecord, out_path: &Path) -> AppResult<()> {
    let source = ico::IconDir::read(std::io::Cursor::new(include_bytes!("../icons/icon.ico")))?;
    let mut image = source.entries().iter().max_by_key(|entry| entry.width())
        .ok_or_else(|| AppError::Config("The launcher icon contains no images.".into()))?
        .decode()?;
    let width = image.width() as usize;
    let height = image.height() as usize;
    let badge = if profile.is_server_profile {
        [253, 197, 88, 255]
    } else {
        match profile.store_platform {
            GamePlatform::Steam => [56, 189, 248, 255],
            GamePlatform::Epic => [228, 228, 231, 255],
            GamePlatform::GamePass => [34, 197, 94, 255],
        }
    };
    for (i, pixel) in image.rgba_data_mut().chunks_exact_mut(4).enumerate() {
        let x = (i % width) as f32 / width as f32 - 0.82;
        let y = (i / width) as f32 / height as f32 - 0.82;
        let radius = x.hypot(y);
        if radius <= 0.165 {
            pixel.copy_from_slice(if radius <= 0.13 { &badge } else { &[12, 12, 15, 255] });
        }
    }
    // The Linux shortcut also reads this single PNG entry.
    let mut icon = ico::IconDir::new(ico::ResourceType::Icon);
    icon.add_entry(ico::IconDirEntry::encode_as_png(&image)?);
    icon.write(std::fs::File::create(out_path)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn generates_valid_badged_profile_ico() {
        let tmp = tempdir().unwrap();
        let ico = tmp.path().join("profile.ico");
        let prof = ProfileRecord {
            id: "p-test".into(),
            name: "Co-op Modded".into(),
            description: String::new(),
            is_active: true,
            exclude_masters: false,
            offline_mode: false,
            isolate_saves: true,
            launch_args: String::new(),
            custom_engine_ini: String::new(),
            store_platform: GamePlatform::Steam,
            target_stores: vec![GamePlatform::Steam],
            is_server_profile: false,
            server_world_id: None,
            sync_endpoint: None,
            sync_revision: None,
            last_synced_at: None,
            created_at: String::new(),
            updated_at: String::new(),
        };
        generate_badged_profile_ico(&prof, &ico).unwrap();
        let bytes = std::fs::read(&ico).unwrap();
        assert!(bytes.len() > 100);
        // ICO header + PNG magic at offset 22
        assert_eq!(&bytes[0..4], &[0, 0, 1, 0]);
        assert_eq!(&bytes[22..30], &[137, 80, 78, 71, 13, 10, 26, 10]);
    }
}
