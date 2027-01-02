//! RuneScape: Dragonwilds Game Settings & Multi-Source Keybind Manager.
//!
//! Reads and surgically updates:
//! - Unreal Engine `GameUserSettings.ini` & `Engine.ini` (`%LOCALAPPDATA%\RSDragonwilds\Saved\Config\{Windows|WinGDK}`)
//! - Unreal Engine `Input.ini` game keybinds (overlaid on Dragonwilds default KBM bindings)
//! - Settings Menu (`SettingsMenu/settings.ini` + every mod's `sm.json` / `sm.ini` / `sm.lua` / `settings.json`)
//! - Mod Menu (`ModMenu` config + every mod's `modmenu.json` + common UE4SS mod keybind configs)
//! - UE4SS Core (`ue4ss/UE4SS-settings.ini` console hotkeys)

use crate::{AppError, AppResult, AppState};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IniKeyValue {
    pub section: String,
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSettingsSnapshot {
    pub platform: String,
    pub config_dir: String,
    pub game_user_settings_path: String,
    pub engine_ini_path: String,
    pub exists: bool,
    pub entries: Vec<IniKeyValue>,
    pub engine_ini_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveGameSettingsRequest {
    pub platform: Option<String>,
    pub updates: Vec<IniKeyValue>,
    pub engine_ini_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindEntry {
    pub id: String,
    /// `"game"` | `"settingsmenu"` | `"modmenu"` | `"ue4ss"`
    pub source: String,
    pub source_name: String,
    pub mod_folder: Option<String>,
    pub action: String,
    pub label: String,
    pub category: String,
    /// Canonical key name used by the interactive keyboard (`W`, `F6`, `SpaceBar`, `LeftShift`, `MouseLeft`, etc.)
    pub key: String,
    pub default_key: String,
    pub modifiers: Vec<String>,
    pub file_path: String,
    pub section: Option<String>,
    pub config_key: String,
    /// `"input_ini"` | `"ini"` | `"json"` | `"lua"`
    pub format: String,
    pub editable: bool,
    pub is_custom: bool,
    pub conflicts_with: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeybindsSnapshot {
    pub platform: String,
    pub config_dir: String,
    pub ue4ss_mods_dir: Option<String>,
    pub keybinds: Vec<KeybindEntry>,
    pub conflict_count: usize,
    pub sources_found: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemapKeybindRequest {
    pub id: String,
    pub new_key: String,
    pub modifiers: Option<Vec<String>>,
    pub platform: Option<String>,
}

pub fn resolve_config_dir(platform: &str) -> PathBuf {
    let base = dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("RSDragonwilds")
        .join("Saved")
        .join("Config");
    let preferred = if platform.eq_ignore_ascii_case("gamepass") {
        base.join("WinGDK")
    } else {
        base.join("Windows")
    };
    if preferred.is_dir() {
        return preferred;
    }
    let fallback = if platform.eq_ignore_ascii_case("gamepass") {
        base.join("Windows")
    } else {
        base.join("WinGDK")
    };
    if fallback.is_dir() {
        return fallback;
    }
    preferred
}

fn ensure_backup_once(path: &Path) {
    if !path.is_file() {
        return;
    }
    let bak = path.with_extension(format!(
        "{}.sync-original.bak",
        path.extension().and_then(|e| e.to_str()).unwrap_or("ini")
    ));
    if !bak.exists() {
        let _ = fs::copy(path, bak);
    }
}

fn write_atomic_text(path: &Path, content: &str) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    ensure_backup_once(path);
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    fs::write(&tmp, content)?;
    crate::install_manifest::clear_readonly(path);
    if fs::rename(&tmp, path).is_err() {
        fs::copy(&tmp, path)?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Parses INI text preserving section order and every `Key=Value` entry.
pub fn parse_ini_entries(raw: &str) -> Vec<IniKeyValue> {
    let mut section = String::new();
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with(';') || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() >= 2 {
            section = trimmed[1..trimmed.len() - 1].trim().to_string();
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            if !key.is_empty() {
                out.push(IniKeyValue {
                    section: section.clone(),
                    key: key.to_string(),
                    value: v.trim().to_string(),
                });
            }
        }
    }
    out
}

/// Surgically updates or inserts `(section, key, value)` in an INI string while preserving
/// comments, `;METADATA=` headers, blank lines, and all unrelated sections/keys.
pub fn upsert_ini_keys(raw: &str, updates: &[IniKeyValue]) -> String {
    let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let mut lines: Vec<String> = if raw.is_empty() {
        Vec::new()
    } else {
        raw.lines().map(|l| l.trim_end_matches('\r').to_string()).collect()
    };

    for upd in updates {
        let target_sec = upd.section.trim();
        let target_key = upd.key.trim();
        if target_key.is_empty() {
            continue;
        }

        let mut found_idx: Option<usize> = None;
        let mut section_end_idx: Option<usize> = None;
        let mut in_target_sec = target_sec.is_empty();

        for (i, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() >= 2 {
                if in_target_sec && !target_sec.is_empty() {
                    section_end_idx = Some(i);
                    in_target_sec = false;
                }
                let sec_name = trimmed[1..trimmed.len() - 1].trim();
                if sec_name.eq_ignore_ascii_case(target_sec) {
                    in_target_sec = true;
                    section_end_idx = Some(i + 1);
                }
                continue;
            }
            if in_target_sec {
                if !trimmed.is_empty() {
                    section_end_idx = Some(i + 1);
                }
                if !trimmed.starts_with(';') && !trimmed.starts_with('#') {
                    if let Some((k, _)) = trimmed.split_once('=') {
                        if k.trim().eq_ignore_ascii_case(target_key) {
                            found_idx = Some(i);
                            break;
                        }
                    }
                }
            }
        }

        let rendered = format!("{target_key}={}", upd.value);
        if let Some(idx) = found_idx {
            lines[idx] = rendered;
        } else if let Some(insert_at) = section_end_idx {
            lines.insert(insert_at, rendered);
        } else {
            if !lines.is_empty() && !lines.last().map(|l| l.trim().is_empty()).unwrap_or(true) {
                lines.push(String::new());
            }
            if !target_sec.is_empty() {
                lines.push(format!("[{target_sec}]"));
            }
            lines.push(rendered);
        }
    }

    let mut result = lines.join(newline);
    if !result.is_empty() && !result.ends_with(newline) {
        result.push_str(newline);
    }
    result
}

pub fn read_game_settings_impl(platform: &str) -> AppResult<GameSettingsSnapshot> {
    let config_dir = resolve_config_dir(platform);
    let gus_path = config_dir.join("GameUserSettings.ini");
    let eng_path = config_dir.join("Engine.ini");
    let exists = gus_path.is_file();
    let raw = if exists {
        fs::read_to_string(&gus_path).unwrap_or_default()
    } else {
        String::new()
    };
    let engine_ini_text = if eng_path.is_file() {
        fs::read_to_string(&eng_path).unwrap_or_default()
    } else {
        String::new()
    };
    Ok(GameSettingsSnapshot {
        platform: platform.to_string(),
        config_dir: config_dir.to_string_lossy().to_string(),
        game_user_settings_path: gus_path.to_string_lossy().to_string(),
        engine_ini_path: eng_path.to_string_lossy().to_string(),
        exists,
        entries: parse_ini_entries(&raw),
        engine_ini_text,
    })
}

pub fn save_game_settings_impl(
    platform: &str,
    updates: &[IniKeyValue],
    engine_ini_text: Option<&str>,
) -> AppResult<GameSettingsSnapshot> {
    let config_dir = resolve_config_dir(platform);
    let gus_path = config_dir.join("GameUserSettings.ini");
    let eng_path = config_dir.join("Engine.ini");

    if !updates.is_empty() {
        let existing = if gus_path.is_file() {
            fs::read_to_string(&gus_path).unwrap_or_default()
        } else {
            String::new()
        };
        let mut expanded = updates.to_vec();
        // Keep Unreal's confirmed resolution & fullscreen keys in sync when the user changes resolution/window mode
        for u in updates {
            if u.section.eq_ignore_ascii_case("/Script/Dominion.DominionUserSettings") {
                match u.key.as_str() {
                    "ResolutionSizeX" => {
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "LastUserConfirmedResolutionSizeX".into(),
                            value: u.value.clone(),
                        });
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "DesiredScreenWidth".into(),
                            value: u.value.clone(),
                        });
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "LastUserConfirmedDesiredScreenWidth".into(),
                            value: u.value.clone(),
                        });
                    }
                    "ResolutionSizeY" => {
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "LastUserConfirmedResolutionSizeY".into(),
                            value: u.value.clone(),
                        });
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "DesiredScreenHeight".into(),
                            value: u.value.clone(),
                        });
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "LastUserConfirmedDesiredScreenHeight".into(),
                            value: u.value.clone(),
                        });
                    }
                    "FullscreenMode" => {
                        expanded.push(IniKeyValue {
                            section: u.section.clone(),
                            key: "LastConfirmedFullscreenMode".into(),
                            value: u.value.clone(),
                        });
                    }
                    _ => {}
                }
            }
        }
        let next = upsert_ini_keys(&existing, &expanded);
        write_atomic_text(&gus_path, &next)?;
    }

    if let Some(eng) = engine_ini_text {
        write_atomic_text(&eng_path, eng)?;
    }

    read_game_settings_impl(platform)
}

// ============================================================================
// Keybind normalization, Dragonwilds defaults, multi-source scanning & remapping
// ============================================================================

/// Normalizes key names across Unreal Engine (`SpaceBar`, `LeftShift`, `One`, `LeftMouseButton`),
/// SettingsMenu (`F6`, `SPACE`, `LSHIFT`), ModMenu (`INSERT`, `F4`, `OEM_3`), and browser codes
/// into one canonical token shared by our interactive keyboard.
pub fn normalize_key_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    if trimmed.is_empty() {
        return String::new();
    }
    let upper = trimmed.to_ascii_uppercase().replace([' ', '-'], "_");
    match upper.as_str() {
        "NONE" | "UNBOUND" | "OFF" | "" => String::new(),
        // Digits
        "0" | "ZERO" | "DIGIT0" => "0".into(),
        "1" | "ONE" | "DIGIT1" => "1".into(),
        "2" | "TWO" | "DIGIT2" => "2".into(),
        "3" | "THREE" | "DIGIT3" => "3".into(),
        "4" | "FOUR" | "DIGIT4" => "4".into(),
        "5" | "FIVE" | "DIGIT5" => "5".into(),
        "6" | "SIX" | "DIGIT6" => "6".into(),
        "7" | "SEVEN" | "DIGIT7" => "7".into(),
        "8" | "EIGHT" | "DIGIT8" => "8".into(),
        "9" | "NINE" | "DIGIT9" => "9".into(),
        // Modifiers & specials
        "SPACE" | "SPACEBAR" | "VK_SPACE" => "SpaceBar".into(),
        "ESC" | "ESCAPE" | "VK_ESCAPE" => "Escape".into(),
        "TAB" | "VK_TAB" => "Tab".into(),
        "CAPSLOCK" | "CAPS_LOCK" | "CAPS" | "VK_CAPITAL" => "CapsLock".into(),
        "LSHIFT" | "LEFT_SHIFT" | "LEFTSHIFT" | "SHIFTLEFT" | "SHIFT" | "VK_LSHIFT" => {
            "LeftShift".into()
        }
        "RSHIFT" | "RIGHT_SHIFT" | "RIGHTSHIFT" | "SHIFTRIGHT" | "VK_RSHIFT" => {
            "RightShift".into()
        }
        "LCTRL" | "LEFT_CONTROL" | "LEFTCONTROL" | "CONTROLLEFT" | "CTRL" | "CONTROL"
        | "VK_LCONTROL" => "LeftControl".into(),
        "RCTRL" | "RIGHT_CONTROL" | "RIGHTCONTROL" | "CONTROLRIGHT" | "VK_RCONTROL" => {
            "RightControl".into()
        }
        "LALT" | "LEFT_ALT" | "LEFTALT" | "ALTLEFT" | "ALT" | "VK_LMENU" => "LeftAlt".into(),
        "RALT" | "RIGHT_ALT" | "RIGHTALT" | "ALTRIGHT" | "VK_RMENU" => "RightAlt".into(),
        "ENTER" | "RETURN" | "VK_RETURN" => "Enter".into(),
        "BACKSPACE" | "BACK" | "BACKSPACEBAR" | "VK_BACK" => "BackSpace".into(),
        "INS" | "INSERT" | "VK_INSERT" => "Insert".into(),
        "DEL" | "DELETE" | "VK_DELETE" => "Delete".into(),
        "HOME" | "VK_HOME" => "Home".into(),
        "END" | "VK_END" => "End".into(),
        "PGUP" | "PAGEUP" | "PAGE_UP" | "PRIOR" | "VK_PRIOR" => "PageUp".into(),
        "PGDN" | "PAGEDOWN" | "PAGE_DOWN" | "NEXT" | "VK_NEXT" => "PageDown".into(),
        "UP" | "ARROWUP" | "ARROW_UP" | "VK_UP" => "Up".into(),
        "DOWN" | "ARROWDOWN" | "ARROW_DOWN" | "VK_DOWN" => "Down".into(),
        "LEFT" | "ARROWLEFT" | "ARROW_LEFT" | "VK_LEFT" => "Left".into(),
        "RIGHT" | "ARROWRIGHT" | "ARROW_RIGHT" | "VK_RIGHT" => "Right".into(),
        "PRTSC" | "PRINTSCREEN" | "PRINT_SCREEN" | "SNAPSHOT" => "PrintScreen".into(),
        "SCRLK" | "SCROLLLOCK" | "SCROLL_LOCK" => "ScrollLock".into(),
        "PAUSE" | "BREAK" => "Pause".into(),
        // Punctuation
        "TILDE" | "GRAVE" | "BACKQUOTE" | "OEM_3" | "`" | "~" => "Tilde".into(),
        "HYPHEN" | "MINUS" | "SUBTRACT_TOP" | "OEM_MINUS" | "-" => "Hyphen".into(),
        "EQUALS" | "EQUAL" | "PLUS" | "OEM_PLUS" | "=" => "Equals".into(),
        "LEFTBRACKET" | "LEFT_BRACKET" | "BRACKETLEFT" | "OEM_4" | "[" => "LeftBracket".into(),
        "RIGHTBRACKET" | "RIGHT_BRACKET" | "BRACKETRIGHT" | "OEM_6" | "]" => {
            "RightBracket".into()
        }
        "BACKSLASH" | "OEM_5" | "\\" => "Backslash".into(),
        "SEMICOLON" | "OEM_1" | ";" => "Semicolon".into(),
        "APOSTROPHE" | "QUOTE" | "OEM_7" | "'" => "Apostrophe".into(),
        "COMMA" | "OEM_COMMA" | "," => "Comma".into(),
        "PERIOD" | "DOT" | "OEM_PERIOD" | "." => "Period".into(),
        "SLASH" | "FORWARDSLASH" | "OEM_2" | "/" => "Slash".into(),
        // Mouse
        "LMB" | "LEFTMOUSEBUTTON" | "LEFT_MOUSE_BUTTON" | "MOUSE0" | "MOUSELEFT" => {
            "LeftMouseButton".into()
        }
        "RMB" | "RIGHTMOUSEBUTTON" | "RIGHT_MOUSE_BUTTON" | "MOUSE1" | "MOUSERIGHT" => {
            "RightMouseButton".into()
        }
        "MMB" | "MIDDLEMOUSEBUTTON" | "MIDDLE_MOUSE_BUTTON" | "MOUSE2" | "MOUSEMIDDLE" => {
            "MiddleMouseButton".into()
        }
        "MOUSE4" | "THUMBMOUSEBUTTON" | "XBUTTON1" | "MB4" => "ThumbMouseButton".into(),
        "MOUSE5" | "THUMBMOUSEBUTTON2" | "XBUTTON2" | "MB5" => "ThumbMouseButton2".into(),
        "MOUSEWHEELUP" | "MWHEELUP" | "WHEELUP" => "MouseScrollUp".into(),
        "MOUSEWHEELDOWN" | "MWHEELDOWN" | "WHEELDOWN" => "MouseScrollDown".into(),
        // Numpad
        "NUMPAD0" | "NUM_ZERO" | "NUMPADZERO" | "NUM0" => "NumPadZero".into(),
        "NUMPAD1" | "NUM_ONE" | "NUMPADONE" | "NUM1" => "NumPadOne".into(),
        "NUMPAD2" | "NUM_TWO" | "NUMPADTWO" | "NUM2" => "NumPadTwo".into(),
        "NUMPAD3" | "NUM_THREE" | "NUMPADTHREE" | "NUM3" => "NumPadThree".into(),
        "NUMPAD4" | "NUM_FOUR" | "NUMPADFOUR" | "NUM4" => "NumPadFour".into(),
        "NUMPAD5" | "NUM_FIVE" | "NUMPADFIVE" | "NUM5" => "NumPadFive".into(),
        "NUMPAD6" | "NUM_SIX" | "NUMPADSIX" | "NUM6" => "NumPadSix".into(),
        "NUMPAD7" | "NUM_SEVEN" | "NUMPADSEVEN" | "NUM7" => "NumPadSeven".into(),
        "NUMPAD8" | "NUM_EIGHT" | "NUMPADEIGHT" | "NUM8" => "NumPadEight".into(),
        "NUMPAD9" | "NUM_NINE" | "NUMPADNINE" | "NUM9" => "NumPadNine".into(),
        "MULTIPLY" | "NUMPADMULTIPLY" | "NUM*" => "Multiply".into(),
        "ADD" | "NUMPADADD" | "NUM+" => "Add".into(),
        "SUBTRACT" | "NUMPADSUBTRACT" | "NUM-" => "Subtract".into(),
        "DECIMAL" | "NUMPADDECIMAL" | "NUM." => "Decimal".into(),
        "DIVIDE" | "NUMPADDIVIDE" | "NUM/" => "Divide".into(),
        other => {
            if let Some(letter) = other.strip_prefix("KEY_") {
                if letter.len() == 1 && letter.chars().all(|c| c.is_ascii_alphabetic()) {
                    return letter.to_string();
                }
            }
            if let Some(letter) = other.strip_prefix("KEY") {
                if letter.len() == 1 && letter.chars().all(|c| c.is_ascii_alphabetic()) {
                    return letter.to_string();
                }
            }
            if other.len() == 1 && other.chars().all(|c| c.is_ascii_alphabetic()) {
                return other.to_string();
            }
            if let Some(fnum) = other.strip_prefix('F') {
                if let Ok(n) = fnum.parse::<u8>() {
                    if (1..=12).contains(&n) {
                        return format!("F{n}");
                    }
                }
            }
            trimmed.to_string()
        }
    }
}

fn looks_like_key_value(val: &str) -> bool {
    let norm = normalize_key_name(val);
    if norm.is_empty() || norm.len() > 24 {
        return false;
    }
    if norm.len() == 1 && norm.chars().all(|c| c.is_ascii_alphanumeric()) {
        return true;
    }
    if let Some(fnum) = norm.strip_prefix('F') {
        if let Ok(n) = fnum.parse::<u8>() {
            return (1..=12).contains(&n);
        }
    }
    matches!(
        norm.as_str(),
        "SpaceBar"
            | "Escape"
            | "Tab"
            | "CapsLock"
            | "LeftShift"
            | "RightShift"
            | "LeftControl"
            | "RightControl"
            | "LeftAlt"
            | "RightAlt"
            | "Enter"
            | "BackSpace"
            | "Insert"
            | "Delete"
            | "Home"
            | "End"
            | "PageUp"
            | "PageDown"
            | "Up"
            | "Down"
            | "Left"
            | "Right"
            | "PrintScreen"
            | "ScrollLock"
            | "Pause"
            | "Tilde"
            | "Hyphen"
            | "Equals"
            | "LeftBracket"
            | "RightBracket"
            | "Backslash"
            | "Semicolon"
            | "Apostrophe"
            | "Comma"
            | "Period"
            | "Slash"
            | "LeftMouseButton"
            | "RightMouseButton"
            | "MiddleMouseButton"
            | "ThumbMouseButton"
            | "ThumbMouseButton2"
            | "MouseScrollUp"
            | "MouseScrollDown"
            | "NumPadZero"
            | "NumPadOne"
            | "NumPadTwo"
            | "NumPadThree"
            | "NumPadFour"
            | "NumPadFive"
            | "NumPadSix"
            | "NumPadSeven"
            | "NumPadEight"
            | "NumPadNine"
            | "Multiply"
            | "Add"
            | "Subtract"
            | "Decimal"
            | "Divide"
    )
}

struct DefaultGameBind {
    action: &'static str,
    label: &'static str,
    category: &'static str,
    default_key: &'static str,
}

const DRAGONWILDS_DEFAULT_BINDS: &[DefaultGameBind] = &[
    // Movement
    DefaultGameBind { action: "MoveForward", label: "Move Forward", category: "Movement", default_key: "W" },
    DefaultGameBind { action: "MoveBackward", label: "Move Backward", category: "Movement", default_key: "S" },
    DefaultGameBind { action: "MoveLeft", label: "Move Left", category: "Movement", default_key: "A" },
    DefaultGameBind { action: "MoveRight", label: "Move Right", category: "Movement", default_key: "D" },
    DefaultGameBind { action: "Jump", label: "Jump", category: "Movement", default_key: "SpaceBar" },
    DefaultGameBind { action: "Sprint", label: "Sprint", category: "Movement", default_key: "LeftShift" },
    DefaultGameBind { action: "DodgeRoll", label: "Dodge / Roll", category: "Movement", default_key: "LeftAlt" },
    DefaultGameBind { action: "Crouch", label: "Crouch / Sneak", category: "Movement", default_key: "LeftControl" },
    DefaultGameBind { action: "ToggleWalk", label: "Toggle Walk", category: "Movement", default_key: "CapsLock" },
    // Combat & Magic
    DefaultGameBind { action: "PrimaryAttack", label: "Primary Attack / Tool", category: "Combat", default_key: "LeftMouseButton" },
    DefaultGameBind { action: "BlockParry", label: "Block / Parry / Aim", category: "Combat", default_key: "RightMouseButton" },
    DefaultGameBind { action: "SpecialAttack", label: "Special Attack", category: "Combat", default_key: "Q" },
    DefaultGameBind { action: "SpellWheel", label: "Spellbook / Utility Magic", category: "Combat", default_key: "R" },
    DefaultGameBind { action: "SheatheWeapon", label: "Sheathe / Holster", category: "Combat", default_key: "H" },
    DefaultGameBind { action: "TargetLock", label: "Lock Target", category: "Combat", default_key: "MiddleMouseButton" },
    // World & Building
    DefaultGameBind { action: "Interact", label: "Interact / Harvest / Loot", category: "World & Building", default_key: "E" },
    DefaultGameBind { action: "BuildMenu", label: "Build Menu", category: "World & Building", default_key: "B" },
    DefaultGameBind { action: "RepairMode", label: "Repair / Demolish", category: "World & Building", default_key: "X" },
    DefaultGameBind { action: "RotatePiece", label: "Rotate Build Piece", category: "World & Building", default_key: "MouseScrollUp" },
    DefaultGameBind { action: "SnapToggle", label: "Toggle Snapping", category: "World & Building", default_key: "V" },
    DefaultGameBind { action: "Ping", label: "Ping Location", category: "World & Building", default_key: "Z" },
    // Menus & UI
    DefaultGameBind { action: "Inventory", label: "Inventory", category: "Menus", default_key: "Tab" },
    DefaultGameBind { action: "CharacterBag", label: "Equipment / Bag", category: "Menus", default_key: "I" },
    DefaultGameBind { action: "WorldMap", label: "World Map", category: "Menus", default_key: "M" },
    DefaultGameBind { action: "Journal", label: "Journal & Quests", category: "Menus", default_key: "J" },
    DefaultGameBind { action: "Crafting", label: "Crafting Menu", category: "Menus", default_key: "K" },
    DefaultGameBind { action: "Skills", label: "Skills Overview", category: "Menus", default_key: "L" },
    DefaultGameBind { action: "Emotes", label: "Emote Wheel", category: "Menus", default_key: "T" },
    DefaultGameBind { action: "Chat", label: "Open Chat", category: "Menus", default_key: "Enter" },
    DefaultGameBind { action: "PauseMenu", label: "Pause / System Menu", category: "Menus", default_key: "Escape" },
    // Hotbar
    DefaultGameBind { action: "Hotbar1", label: "Hotbar Slot 1", category: "Hotbar", default_key: "1" },
    DefaultGameBind { action: "Hotbar2", label: "Hotbar Slot 2", category: "Hotbar", default_key: "2" },
    DefaultGameBind { action: "Hotbar3", label: "Hotbar Slot 3", category: "Hotbar", default_key: "3" },
    DefaultGameBind { action: "Hotbar4", label: "Hotbar Slot 4", category: "Hotbar", default_key: "4" },
    DefaultGameBind { action: "Hotbar5", label: "Hotbar Slot 5", category: "Hotbar", default_key: "5" },
    DefaultGameBind { action: "Hotbar6", label: "Hotbar Slot 6", category: "Hotbar", default_key: "6" },
    DefaultGameBind { action: "Hotbar7", label: "Hotbar Slot 7", category: "Hotbar", default_key: "7" },
    DefaultGameBind { action: "Hotbar8", label: "Hotbar Slot 8", category: "Hotbar", default_key: "8" },
];

fn strip_jsonc_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    let mut in_str = false;
    let mut escaped = false;
    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

fn parse_input_ini_overrides(raw: &str) -> HashMap<String, (String, Vec<String>)> {
    let mut map = HashMap::new();
    let mut section = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') && trimmed.len() >= 2 {
            section = trimmed[1..trimmed.len() - 1].trim().to_string();
            continue;
        }
        if section.eq_ignore_ascii_case("DragonwildsSync.Keybinds") {
            if let Some((k, v)) = trimmed.split_once('=') {
                let norm = normalize_key_name(v);
                if !k.trim().is_empty() && !norm.is_empty() {
                    map.insert(k.trim().to_string(), (norm, Vec::new()));
                }
            }
            continue;
        }
        if section.eq_ignore_ascii_case("/Script/Engine.InputSettings") {
            let body = trimmed
                .strip_prefix("+ActionMappings=")
                .or_else(|| trimmed.strip_prefix("ActionMappings="));
            if let Some(paren) = body {
                let inner = paren.trim().trim_start_matches('(').trim_end_matches(')');
                let mut action = String::new();
                let mut key = String::new();
                let mut mods = Vec::new();
                for part in inner.split(',') {
                    if let Some((pk, pv)) = part.split_once('=') {
                        let pk = pk.trim();
                        let pv = pv.trim().trim_matches('"');
                        match pk {
                            "ActionName" => action = pv.to_string(),
                            "Key" => key = normalize_key_name(pv),
                            "bShift" if pv.eq_ignore_ascii_case("True") => mods.push("Shift".into()),
                            "bCtrl" if pv.eq_ignore_ascii_case("True") => mods.push("Ctrl".into()),
                            "bAlt" if pv.eq_ignore_ascii_case("True") => mods.push("Alt".into()),
                            _ => {}
                        }
                    }
                }
                if !action.is_empty() && !key.is_empty() {
                    map.insert(action, (key, mods));
                }
            }
        }
    }
    map
}

fn read_value_from_mod_config(
    config_path: &Path,
    format: &str,
    section: Option<&str>,
    key: &str,
) -> Option<String> {
    let raw = fs::read_to_string(config_path).ok()?;
    match format {
        "json" => {
            let cleaned = strip_jsonc_comments(&raw);
            let val: serde_json::Value = serde_json::from_str(&cleaned).ok()?;
            let found = if let Some(sec) = section.filter(|s| !s.is_empty()) {
                val.get(sec).and_then(|s| s.get(key)).or_else(|| val.get(key))
            } else {
                val.get(key)
            };
            found.and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
        }
        "lua" => {
            for line in raw.lines() {
                let code = line.split("--").next().unwrap_or("").trim();
                if let Some((lhs, rhs)) = code.split_once('=') {
                    let lhs_clean = lhs
                        .trim()
                        .trim_start_matches("local ")
                        .trim()
                        .trim_matches(|c| matches!(c, '[' | ']' | '"' | '\''));
                    if lhs_clean.eq_ignore_ascii_case(key) {
                        let v = rhs.trim().trim_end_matches(',').trim().trim_matches('"').trim_matches('\'');
                        if !v.is_empty() {
                            return Some(v.to_string());
                        }
                    }
                }
            }
            None
        }
        _ => {
            let entries = parse_ini_entries(&raw);
            if let Some(sec) = section.filter(|s| !s.is_empty()) {
                if let Some(hit) = entries
                    .iter()
                    .find(|e| e.section.eq_ignore_ascii_case(sec) && e.key.eq_ignore_ascii_case(key))
                {
                    return Some(hit.value.clone());
                }
            }
            entries
                .iter()
                .find(|e| e.key.eq_ignore_ascii_case(key))
                .map(|e| e.value.clone())
        }
    }
}

fn write_value_to_mod_config(
    config_path: &Path,
    format: &str,
    section: Option<&str>,
    key: &str,
    new_val: &str,
) -> AppResult<()> {
    match format {
        "json" => {
            let mut root: serde_json::Value = if config_path.is_file() {
                let raw = fs::read_to_string(config_path)?;
                let cleaned = strip_jsonc_comments(&raw);
                serde_json::from_str(&cleaned).unwrap_or_else(|_| serde_json::json!({}))
            } else {
                serde_json::json!({})
            };
            if let Some(sec) = section.filter(|s| !s.is_empty()) {
                if root.get(sec).and_then(|v| v.as_object()).is_some() {
                    if let Some(obj) = root.get_mut(sec).and_then(|v| v.as_object_mut()) {
                        obj.insert(key.to_string(), serde_json::Value::String(new_val.to_string()));
                    }
                } else if let Some(obj) = root.as_object_mut() {
                    obj.insert(key.to_string(), serde_json::Value::String(new_val.to_string()));
                }
            } else if let Some(obj) = root.as_object_mut() {
                obj.insert(key.to_string(), serde_json::Value::String(new_val.to_string()));
            }
            let text = serde_json::to_string_pretty(&root)?;
            write_atomic_text(config_path, &text)
        }
        "lua" => {
            let existing = if config_path.is_file() {
                fs::read_to_string(config_path)?
            } else {
                "return {\n}\n".to_string()
            };
            let newline = if existing.contains("\r\n") { "\r\n" } else { "\n" };
            let mut replaced = false;
            let mut lines: Vec<String> = existing
                .lines()
                .map(|line| {
                    let line_clean = line.trim_end_matches('\r');
                    if replaced {
                        return line_clean.to_string();
                    }
                    let (code_part, comment_part) = match line_clean.find("--") {
                        Some(idx) => (&line_clean[..idx], Some(&line_clean[idx..])),
                        None => (line_clean, None),
                    };
                    if let Some((lhs, rhs)) = code_part.split_once('=') {
                        let lhs_clean = lhs
                            .trim()
                            .trim_start_matches("local ")
                            .trim()
                            .trim_matches(|c| matches!(c, '[' | ']' | '"' | '\''));
                        if lhs_clean.eq_ignore_ascii_case(key) {
                            replaced = true;
                            let had_comma = rhs.trim_end().ends_with(',');
                            let comma = if had_comma { "," } else { "" };
                            let tail = comment_part.map(|c| format!(" {c}")).unwrap_or_default();
                            return format!("{lhs}= \"{new_val}\"{comma}{tail}");
                        }
                    }
                    line_clean.to_string()
                })
                .collect();
            if !replaced {
                if let Some(pos) = lines.iter().rposition(|l| l.trim() == "}") {
                    lines.insert(pos, format!("    {key} = \"{new_val}\","));
                } else {
                    lines.push(format!("{key} = \"{new_val}\""));
                }
            }
            let mut out = lines.join(newline);
            if !out.ends_with(newline) {
                out.push_str(newline);
            }
            write_atomic_text(config_path, &out)
        }
        _ => {
            let existing = if config_path.is_file() {
                fs::read_to_string(config_path)?
            } else {
                String::new()
            };
            let upd = IniKeyValue {
                section: section.unwrap_or("").to_string(),
                key: key.to_string(),
                value: new_val.to_string(),
            };
            let next = upsert_ini_keys(&existing, &[upd]);
            write_atomic_text(config_path, &next)
        }
    }
}

fn detect_sm_config_file(mod_dir: &Path, sm_val: &serde_json::Value) -> (PathBuf, String) {
    if let Some(cfg) = sm_val.get("config") {
        if let Some(s) = cfg.as_str() {
            let p = mod_dir.join(s);
            let fmt = if s.to_ascii_lowercase().ends_with(".json") {
                "json"
            } else if s.to_ascii_lowercase().ends_with(".lua") {
                "lua"
            } else {
                "ini"
            };
            return (p, fmt.into());
        }
        if let Some(obj) = cfg.as_object() {
            if let Some(file) = obj.get("file").and_then(|v| v.as_str()) {
                let fmt = obj
                    .get("format")
                    .and_then(|v| v.as_str())
                    .map(|f| {
                        if f.contains("json") && !f.contains("ini") {
                            "json"
                        } else if f.contains("lua") {
                            "lua"
                        } else {
                            "ini"
                        }
                    })
                    .unwrap_or("ini");
                return (mod_dir.join(file), fmt.into());
            }
        }
    }
    for (name, fmt) in [
        ("sm.ini", "ini"),
        ("settingsmenu.ini", "ini"),
        ("sm.lua", "lua"),
        ("settingsmenu.lua", "lua"),
        ("settingsmenu.json", "json"),
    ] {
        let p = mod_dir.join(name);
        if p.is_file() {
            return (p, fmt.into());
        }
    }
    (mod_dir.join("sm.ini"), "ini".into())
}

fn is_key_field_name(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "hotkey"
            | "key"
            | "keybind"
            | "togglekey"
            | "openkey"
            | "menukey"
            | "bindkey"
            | "consolekey"
            | "guiconsolekey"
            | "triggerkey"
            | "activationkey"
    ) || lower.ends_with("hotkey")
        || lower.ends_with("keybind")
        || lower.ends_with("_key")
        || lower.ends_with("togglekey")
        || lower.ends_with("menukey")
}

fn scan_sm_json_dir(
    mod_dir: &Path,
    folder_label: &str,
    out: &mut Vec<KeybindEntry>,
    seen_files: &mut HashSet<PathBuf>,
) {
    let sm_path = ["sm.json", "sm.jsonc"]
        .iter()
        .map(|n| mod_dir.join(n))
        .find(|p| p.is_file());
    let Some(sm_file) = sm_path else { return };
    let Ok(raw) = fs::read_to_string(&sm_file) else { return };
    let Ok(doc) = serde_json::from_str::<serde_json::Value>(&strip_jsonc_comments(&raw)) else {
        return;
    };
    let mod_name = doc
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or(folder_label)
        .to_string();
    let root_section = doc
        .get("section")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let (cfg_path, cfg_fmt) = detect_sm_config_file(mod_dir, &doc);
    seen_files.insert(cfg_path.clone());

    let mut visit_settings = |tab_title: &str, tab_sec: Option<&str>, settings: &[serde_json::Value]| {
        for s in settings {
            let stype = s.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let Some(key) = s.get("key").and_then(|v| v.as_str()) else { continue };
            let is_key_type = matches!(
                stype.to_ascii_lowercase().as_str(),
                "key" | "keybind" | "hotkey"
            ) || (stype == "text" && is_key_field_name(key));
            if !is_key_type {
                continue;
            }
            let sec = s
                .get("section")
                .and_then(|v| v.as_str())
                .or(tab_sec)
                .or(root_section.as_deref())
                .map(str::to_string);
            let default_raw = s
                .get("default")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let live_raw = read_value_from_mod_config(&cfg_path, &cfg_fmt, sec.as_deref(), key)
                .unwrap_or_else(|| default_raw.to_string());
            let norm = normalize_key_name(&live_raw);
            let def_norm = normalize_key_name(default_raw);
            let label = s
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or(key)
                .to_string();
            out.push(KeybindEntry {
                id: format!("sm:{}:{}:{}", folder_label, sec.as_deref().unwrap_or(""), key),
                source: "settingsmenu".into(),
                source_name: format!("Settings Menu · {mod_name}"),
                mod_folder: Some(folder_label.to_string()),
                action: key.to_string(),
                label: format!("{mod_name}: {label}"),
                category: tab_title.to_string(),
                key: norm.clone(),
                default_key: def_norm.clone(),
                modifiers: Vec::new(),
                file_path: cfg_path.to_string_lossy().to_string(),
                section: sec,
                config_key: key.to_string(),
                format: cfg_fmt.clone(),
                editable: true,
                is_custom: !def_norm.is_empty() && norm != def_norm,
                conflicts_with: Vec::new(),
            });
        }
    };

    if let Some(tabs) = doc.get("tabs").and_then(|v| v.as_array()) {
        for tab in tabs {
            let title = tab.get("title").and_then(|v| v.as_str()).unwrap_or("Settings Menu");
            let tab_sec = tab.get("section").and_then(|v| v.as_str());
            if let Some(arr) = tab.get("settings").and_then(|v| v.as_array()) {
                visit_settings(title, tab_sec, arr);
            }
        }
    }
    if let Some(arr) = doc.get("settings").and_then(|v| v.as_array()) {
        visit_settings("Settings Menu", None, arr);
    }
}

fn scan_modmenu_json_dir(
    mod_dir: &Path,
    folder_label: &str,
    out: &mut Vec<KeybindEntry>,
    seen_files: &mut HashSet<PathBuf>,
) {
    let mm_file = mod_dir.join("modmenu.json");
    if !mm_file.is_file() {
        return;
    }
    let Ok(raw) = fs::read_to_string(&mm_file) else { return };
    let Ok(doc) = serde_json::from_str::<serde_json::Value>(&strip_jsonc_comments(&raw)) else {
        return;
    };
    let mod_name = doc
        .get("name")
        .or_else(|| doc.get("modName"))
        .and_then(|v| v.as_str())
        .unwrap_or(folder_label)
        .to_string();

    let cfg_name = doc
        .get("configFile")
        .or_else(|| doc.get("config"))
        .and_then(|v| v.as_str())
        .unwrap_or("config.json");
    let cfg_path = mod_dir.join(cfg_name);
    let cfg_fmt = if cfg_name.to_ascii_lowercase().ends_with(".ini") {
        "ini"
    } else if cfg_name.to_ascii_lowercase().ends_with(".lua") {
        "lua"
    } else {
        "json"
    };
    seen_files.insert(cfg_path.clone());

    let arrays = [
        doc.get("settings").and_then(|v| v.as_array()),
        doc.get("options").and_then(|v| v.as_array()),
        doc.get("keybinds").and_then(|v| v.as_array()),
    ];
    for arr_opt in arrays {
        let Some(arr) = arr_opt else { continue };
        for s in arr {
            let stype = s.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let Some(key) = s
                .get("key")
                .or_else(|| s.get("id"))
                .or_else(|| s.get("name"))
                .and_then(|v| v.as_str())
            else {
                continue;
            };
            let is_kb = matches!(
                stype.to_ascii_lowercase().as_str(),
                "key" | "keybind" | "hotkey" | "key_bind"
            ) || is_key_field_name(key);
            if !is_kb {
                continue;
            }
            let default_raw = s
                .get("default")
                .or_else(|| s.get("defaultValue"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let live_raw = read_value_from_mod_config(&cfg_path, cfg_fmt, None, key)
                .unwrap_or_else(|| default_raw.to_string());
            let norm = normalize_key_name(&live_raw);
            let def_norm = normalize_key_name(default_raw);
            let label = s
                .get("label")
                .or_else(|| s.get("displayName"))
                .and_then(|v| v.as_str())
                .unwrap_or(key)
                .to_string();
            out.push(KeybindEntry {
                id: format!("mm:{}:{}", folder_label, key),
                source: "modmenu".into(),
                source_name: format!("Mod Menu · {mod_name}"),
                mod_folder: Some(folder_label.to_string()),
                action: key.to_string(),
                label: format!("{mod_name}: {label}"),
                category: "Mod Menu".into(),
                key: norm.clone(),
                default_key: def_norm.clone(),
                modifiers: Vec::new(),
                file_path: cfg_path.to_string_lossy().to_string(),
                section: None,
                config_key: key.to_string(),
                format: cfg_fmt.into(),
                editable: true,
                is_custom: !def_norm.is_empty() && norm != def_norm,
                conflicts_with: Vec::new(),
            });
        }
    }
}

fn scan_generic_mod_keybinds(
    mod_dir: &Path,
    folder_label: &str,
    source_tag: &str,
    source_display: &str,
    out: &mut Vec<KeybindEntry>,
    seen_files: &mut HashSet<PathBuf>,
) {
    let candidates = [
        (mod_dir.join("config.json"), "json"),
        (mod_dir.join("settings.json"), "json"),
        (mod_dir.join("config.ini"), "ini"),
        (mod_dir.join("settings.ini"), "ini"),
        (mod_dir.join("Scripts").join("config.lua"), "lua"),
        (mod_dir.join("config.lua"), "lua"),
    ];
    for (path, fmt) in candidates {
        if !path.is_file() || seen_files.contains(&path) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else { continue };
        let mut found_any = false;
        match fmt {
            "ini" => {
                for entry in parse_ini_entries(&raw) {
                    if is_key_field_name(&entry.key) && looks_like_key_value(&entry.value) {
                        found_any = true;
                        let norm = normalize_key_name(&entry.value);
                        out.push(KeybindEntry {
                            id: format!("{source_tag}:{}:{}:{}", folder_label, entry.section, entry.key),
                            source: source_tag.into(),
                            source_name: source_display.into(),
                            mod_folder: Some(folder_label.to_string()),
                            action: entry.key.clone(),
                            label: format!("{folder_label}: {}", entry.key),
                            category: source_display.into(),
                            key: norm.clone(),
                            default_key: norm,
                            modifiers: Vec::new(),
                            file_path: path.to_string_lossy().to_string(),
                            section: if entry.section.is_empty() { None } else { Some(entry.section) },
                            config_key: entry.key,
                            format: "ini".into(),
                            editable: true,
                            is_custom: false,
                            conflicts_with: Vec::new(),
                        });
                    }
                }
            }
            "json" => {
                if let Ok(serde_json::Value::Object(map)) =
                    serde_json::from_str::<serde_json::Value>(&strip_jsonc_comments(&raw))
                {
                    for (k, v) in map {
                        if let Some(s) = v.as_str() {
                            if is_key_field_name(&k) && looks_like_key_value(s) {
                                found_any = true;
                                let norm = normalize_key_name(s);
                                out.push(KeybindEntry {
                                    id: format!("{source_tag}:{}:{}", folder_label, k),
                                    source: source_tag.into(),
                                    source_name: source_display.into(),
                                    mod_folder: Some(folder_label.to_string()),
                                    action: k.clone(),
                                    label: format!("{folder_label}: {k}"),
                                    category: source_display.into(),
                                    key: norm.clone(),
                                    default_key: norm,
                                    modifiers: Vec::new(),
                                    file_path: path.to_string_lossy().to_string(),
                                    section: None,
                                    config_key: k,
                                    format: "json".into(),
                                    editable: true,
                                    is_custom: false,
                                    conflicts_with: Vec::new(),
                                });
                            }
                        }
                    }
                }
            }
            "lua" => {
                for line in raw.lines() {
                    let code = line.split("--").next().unwrap_or("").trim();
                    if let Some((lhs, rhs)) = code.split_once('=') {
                        let k = lhs
                            .trim()
                            .trim_start_matches("local ")
                            .trim()
                            .trim_matches(|c| matches!(c, '[' | ']' | '"' | '\''));
                        let v = rhs.trim().trim_end_matches(',').trim().trim_matches('"').trim_matches('\'');
                        if is_key_field_name(k) && looks_like_key_value(v) {
                            found_any = true;
                            let norm = normalize_key_name(v);
                            out.push(KeybindEntry {
                                id: format!("{source_tag}:{}:{}", folder_label, k),
                                source: source_tag.into(),
                                source_name: source_display.into(),
                                mod_folder: Some(folder_label.to_string()),
                                action: k.to_string(),
                                label: format!("{folder_label}: {k}"),
                                category: source_display.into(),
                                key: norm.clone(),
                                default_key: norm,
                                modifiers: Vec::new(),
                                file_path: path.to_string_lossy().to_string(),
                                section: None,
                                config_key: k.to_string(),
                                format: "lua".into(),
                                editable: true,
                                is_custom: false,
                                conflicts_with: Vec::new(),
                            });
                        }
                    }
                }
            }
            _ => {}
        }
        if found_any {
            seen_files.insert(path);
        }
    }
}

pub fn scan_all_keybinds_impl(
    platform: &str,
    ue4ss_dir: Option<&Path>,
    ue4ss_mods_dir: Option<&Path>,
) -> AppResult<KeybindsSnapshot> {
    let config_dir = resolve_config_dir(platform);
    let input_ini_path = config_dir.join("Input.ini");
    let input_raw = if input_ini_path.is_file() {
        fs::read_to_string(&input_ini_path).unwrap_or_default()
    } else {
        String::new()
    };
    let overrides = parse_input_ini_overrides(&input_raw);

    let mut entries: Vec<KeybindEntry> = Vec::new();
    let mut sources_set: BTreeMap<&'static str, ()> = BTreeMap::new();
    sources_set.insert("game", ());

    // 1. Game keybinds (Dragonwilds defaults + Input.ini overrides)
    for def in DRAGONWILDS_DEFAULT_BINDS {
        let (key, modifiers, is_custom) = if let Some((ov_key, ov_mods)) = overrides.get(def.action) {
            (
                ov_key.clone(),
                ov_mods.clone(),
                !ov_key.eq_ignore_ascii_case(def.default_key) || !ov_mods.is_empty(),
            )
        } else {
            (def.default_key.to_string(), Vec::new(), false)
        };
        entries.push(KeybindEntry {
            id: format!("game:{}", def.action),
            source: "game".into(),
            source_name: "RuneScape: Dragonwilds".into(),
            mod_folder: None,
            action: def.action.into(),
            label: def.label.into(),
            category: def.category.into(),
            key,
            default_key: def.default_key.into(),
            modifiers,
            file_path: input_ini_path.to_string_lossy().to_string(),
            section: Some("/Script/Engine.InputSettings".into()),
            config_key: def.action.into(),
            format: "input_ini".into(),
            editable: true,
            is_custom,
            conflicts_with: Vec::new(),
        });
    }

    let mut seen_files: HashSet<PathBuf> = HashSet::new();

    // 2. UE4SS Core console hotkey (UE4SS-settings.ini)
    if let Some(ue_dir) = ue4ss_dir {
        let ue_ini = ue_dir.join("UE4SS-settings.ini");
        if ue_ini.is_file() {
            if let Ok(raw) = fs::read_to_string(&ue_ini) {
                let mut seen_ue_keys: HashSet<String> = HashSet::new();
                for kv in parse_ini_entries(&raw) {
                    let key_l = kv.key.to_ascii_lowercase();
                    let sec_l = kv.section.to_ascii_lowercase();
                    let is_ue_hotkey = matches!(key_l.as_str(), "consolekey" | "guiconsolekey")
                        || (key_l == "key" && (sec_l.contains("console") || sec_l.contains("keybind")));
                    if is_ue_hotkey && looks_like_key_value(&kv.value) {
                        if !seen_ue_keys.insert(format!("{sec_l}:{key_l}")) {
                            continue;
                        }
                        sources_set.insert("ue4ss", ());
                        let norm = normalize_key_name(&kv.value);
                        entries.push(KeybindEntry {
                            id: format!("ue4ss:{}:{}", kv.section, kv.key),
                            source: "ue4ss".into(),
                            source_name: "UE4SS Core".into(),
                            mod_folder: Some("UE4SS".into()),
                            action: kv.key.clone(),
                            label: format!("UE4SS: {}", kv.key),
                            category: "UE4SS".into(),
                            key: norm.clone(),
                            default_key: "F10".into(),
                            modifiers: Vec::new(),
                            file_path: ue_ini.to_string_lossy().to_string(),
                            section: Some(kv.section),
                            config_key: kv.key,
                            format: "ini".into(),
                            editable: true,
                            is_custom: !norm.eq_ignore_ascii_case("F10"),
                            conflicts_with: Vec::new(),
                        });
                    }
                }
            }
        }
    }

    // 3. SettingsMenu, ModMenu, and UE4SS/RuneSchema Mods
    if let Some(mods_dir) = ue4ss_mods_dir {
        if mods_dir.is_dir() {
            // SettingsMenu's own settings.ini ([Panel] Hotkey=F6)
            let sm_dir = mods_dir.join("SettingsMenu");
            if sm_dir.is_dir() {
                sources_set.insert("settingsmenu", ());
                let sm_ini = sm_dir.join("settings.ini");
                let cur_hotkey = if sm_ini.is_file() {
                    read_value_from_mod_config(&sm_ini, "ini", Some("Panel"), "Hotkey")
                        .unwrap_or_else(|| "F6".into())
                } else {
                    "F6".into()
                };
                let norm = normalize_key_name(&cur_hotkey);
                seen_files.insert(sm_ini.clone());
                entries.push(KeybindEntry {
                    id: "sm:SettingsMenu:Panel:Hotkey".into(),
                    source: "settingsmenu".into(),
                    source_name: "Settings Menu".into(),
                    mod_folder: Some("SettingsMenu".into()),
                    action: "Hotkey".into(),
                    label: "Settings Menu: Open / Close Panel".into(),
                    category: "Settings Menu".into(),
                    key: norm.clone(),
                    default_key: "F6".into(),
                    modifiers: Vec::new(),
                    file_path: sm_ini.to_string_lossy().to_string(),
                    section: Some("Panel".into()),
                    config_key: "Hotkey".into(),
                    format: "ini".into(),
                    editable: true,
                    is_custom: !norm.eq_ignore_ascii_case("F6"),
                    conflicts_with: Vec::new(),
                });
            }

            // ModMenu's own folder
            let mm_dir = mods_dir.join("ModMenu");
            if mm_dir.is_dir() {
                sources_set.insert("modmenu", ());
                let before = entries.len();
                scan_generic_mod_keybinds(
                    &mm_dir,
                    "ModMenu",
                    "modmenu",
                    "Mod Menu",
                    &mut entries,
                    &mut seen_files,
                );
                if entries.len() == before {
                    let mm_cfg = mm_dir.join("config.json");
                    entries.push(KeybindEntry {
                        id: "mm:ModMenu:Hotkey".into(),
                        source: "modmenu".into(),
                        source_name: "Mod Menu".into(),
                        mod_folder: Some("ModMenu".into()),
                        action: "Hotkey".into(),
                        label: "Mod Menu: Open / Toggle Menu".into(),
                        category: "Mod Menu".into(),
                        key: "Insert".into(),
                        default_key: "Insert".into(),
                        modifiers: Vec::new(),
                        file_path: mm_cfg.to_string_lossy().to_string(),
                        section: None,
                        config_key: "Hotkey".into(),
                        format: "json".into(),
                        editable: true,
                        is_custom: false,
                        conflicts_with: Vec::new(),
                    });
                }
            }

            // Scan every mod directory under ue4ss/Mods/*
            if let Ok(rd) = fs::read_dir(mods_dir) {
                for ent in rd.flatten() {
                    if !ent.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                        continue;
                    }
                    let folder = ent.file_name().to_string_lossy().to_string();
                    let lower = folder.to_ascii_lowercase();
                    if matches!(lower.as_str(), "shared" | "settingsmenu" | "modmenu" | "runeschema") {
                        continue;
                    }
                    let mod_path = ent.path();
                    let has_sm_manifest =
                        mod_path.join("sm.json").is_file() || mod_path.join("sm.jsonc").is_file();
                    let before_sm = entries.len();
                    if has_sm_manifest {
                        scan_sm_json_dir(&mod_path, &folder, &mut entries, &mut seen_files);
                        if entries.len() > before_sm {
                            sources_set.insert("settingsmenu", ());
                        }
                    } else {
                        // SettingsMenu rule: only fall back to modmenu.json when sm.json is absent
                        let before_mm = entries.len();
                        scan_modmenu_json_dir(&mod_path, &folder, &mut entries, &mut seen_files);
                        if entries.len() > before_mm {
                            sources_set.insert("modmenu", ());
                        }
                    }
                    // Only scan generic configs if neither sm.json nor modmenu.json already covered this mod
                    if entries.len() == before_sm {
                        let before_gen = entries.len();
                        scan_generic_mod_keybinds(
                            &mod_path,
                            &folder,
                            "modmenu",
                            &format!("Mod · {folder}"),
                            &mut entries,
                            &mut seen_files,
                        );
                        if entries.len() > before_gen {
                            sources_set.insert("modmenu", ());
                        }
                    }
                }
            }

            // Scan RuneSchema/mods/*/ue4ss/* for sm.json / modmenu.json
            let rs_mods = mods_dir.join("RuneSchema").join("mods");
            if rs_mods.is_dir() {
                if let Ok(rd) = fs::read_dir(&rs_mods) {
                    for mod_ent in rd.flatten() {
                        let ue_sub = mod_ent.path().join("ue4ss");
                        if !ue_sub.is_dir() {
                            continue;
                        }
                        if let Ok(sub_rd) = fs::read_dir(&ue_sub) {
                            for pkg_ent in sub_rd.flatten() {
                                if !pkg_ent.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                                    continue;
                                }
                                let label = format!(
                                    "{}/{}",
                                    mod_ent.file_name().to_string_lossy(),
                                    pkg_ent.file_name().to_string_lossy()
                                );
                                let pkg_path = pkg_ent.path();
                                let has_sm = pkg_path.join("sm.json").is_file()
                                    || pkg_path.join("sm.jsonc").is_file();
                                if has_sm {
                                    let b1 = entries.len();
                                    scan_sm_json_dir(&pkg_path, &label, &mut entries, &mut seen_files);
                                    if entries.len() > b1 {
                                        sources_set.insert("settingsmenu", ());
                                    }
                                } else {
                                    let b2 = entries.len();
                                    scan_modmenu_json_dir(&pkg_path, &label, &mut entries, &mut seen_files);
                                    if entries.len() > b2 {
                                        sources_set.insert("modmenu", ());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 3b. Deduplicate entries across canonical file/section/key and (mod_folder, action)
    //     so dual-compat mods or mirrored folders never duplicate or self-conflict.
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_file_keys: HashSet<String> = HashSet::new();
    let mut seen_mod_actions: HashSet<String> = HashSet::new();
    entries.retain(|item| {
        if !seen_ids.insert(item.id.to_ascii_lowercase()) {
            return false;
        }
        let fp = item.file_path.replace('\\', "/").to_ascii_lowercase();
        let sec = item.section.as_deref().unwrap_or("").to_ascii_lowercase();
        let ck = item.config_key.to_ascii_lowercase();
        if !seen_file_keys.insert(format!("{fp}|{sec}|{ck}")) {
            return false;
        }
        if let Some(ref folder) = item.mod_folder {
            let leaf_folder = folder
                .rsplit('/')
                .next()
                .unwrap_or(folder)
                .to_ascii_lowercase();
            let act = item.action.to_ascii_lowercase();
            if !seen_mod_actions.insert(format!("{leaf_folder}|{act}")) {
                return false;
            }
        }
        true
    });

    // 4. Conflict detection across distinct bindings sharing the same (key, modifiers) chord
    let mut chord_map: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, item) in entries.iter().enumerate() {
        if item.key.is_empty() {
            continue;
        }
        let mut mods = item.modifiers.clone();
        mods.sort();
        let chord = if mods.is_empty() {
            item.key.to_ascii_lowercase()
        } else {
            format!("{}+{}", mods.join("+").to_ascii_lowercase(), item.key.to_ascii_lowercase())
        };
        chord_map.entry(chord).or_default().push(idx);
    }

    let mut conflict_count = 0usize;
    for indices in chord_map.values() {
        if indices.len() > 1 {
            conflict_count += 1;
            for &i in indices {
                let mut seen_lbl: HashSet<String> = HashSet::new();
                let others: Vec<String> = indices
                    .iter()
                    .filter(|&&j| j != i)
                    .map(|&j| entries[j].label.clone())
                    .filter(|lbl| seen_lbl.insert(lbl.to_ascii_lowercase()))
                    .collect();
                entries[i].conflicts_with = others;
            }
        }
    }

    Ok(KeybindsSnapshot {
        platform: platform.to_string(),
        config_dir: config_dir.to_string_lossy().to_string(),
        ue4ss_mods_dir: ue4ss_mods_dir.map(|p| p.to_string_lossy().to_string()),
        keybinds: entries,
        conflict_count,
        sources_found: sources_set.into_keys().map(str::to_string).collect(),
    })
}

pub fn save_keybind_remap_impl(
    platform: &str,
    ue4ss_dir: Option<&Path>,
    ue4ss_mods_dir: Option<&Path>,
    id: &str,
    new_key_raw: &str,
    modifiers: &[String],
) -> AppResult<KeybindsSnapshot> {
    let snapshot = scan_all_keybinds_impl(platform, ue4ss_dir, ue4ss_mods_dir)?;
    let entry = snapshot
        .keybinds
        .iter()
        .find(|k| k.id == id)
        .ok_or_else(|| AppError::NotFound(format!("Keybind not found: {id}")))?;
    if !entry.editable {
        return Err(AppError::Config("This keybind is read-only.".into()));
    }
    let normalized = normalize_key_name(new_key_raw);
    if normalized.is_empty() {
        return Err(AppError::Config("Choose a valid key to bind.".into()));
    }

    let path = PathBuf::from(&entry.file_path);
    match entry.format.as_str() {
        "input_ini" => {
            let existing = if path.is_file() {
                fs::read_to_string(&path).unwrap_or_default()
            } else {
                String::new()
            };
            let shift = if modifiers.iter().any(|m| m.eq_ignore_ascii_case("Shift")) {
                "True"
            } else {
                "False"
            };
            let ctrl = if modifiers.iter().any(|m| m.eq_ignore_ascii_case("Ctrl")) {
                "True"
            } else {
                "False"
            };
            let alt = if modifiers.iter().any(|m| m.eq_ignore_ascii_case("Alt")) {
                "True"
            } else {
                "False"
            };
            let mapping_line = format!(
                "(ActionName=\"{}\",bShift={shift},bCtrl={ctrl},bAlt={alt},bCmd=False,Key={normalized})",
                entry.config_key
            );
            // Remove any prior +ActionMappings line for the same ActionName, then write cleanly
            let needle = format!("ActionName=\"{}\"", entry.config_key);
            let newline = if existing.contains("\r\n") { "\r\n" } else { "\n" };
            let filtered: Vec<&str> = existing
                .lines()
                .filter(|line| {
                    !(line.trim().starts_with("+ActionMappings=")
                        && line.contains(&needle))
                })
                .collect();
            let cleaned = filtered.join(newline);
            let updated = upsert_ini_keys(
                &cleaned,
                &[
                    IniKeyValue {
                        section: "DragonwildsSync.Keybinds".into(),
                        key: entry.config_key.clone(),
                        value: normalized.clone(),
                    },
                    IniKeyValue {
                        section: "/Script/Engine.InputSettings".into(),
                        key: "+ActionMappings".into(),
                        value: mapping_line,
                    },
                ],
            );
            write_atomic_text(&path, &updated)?;
        }
        other => {
            write_value_to_mod_config(
                &path,
                other,
                entry.section.as_deref(),
                &entry.config_key,
                &normalized,
            )?;
        }
    }

    scan_all_keybinds_impl(platform, ue4ss_dir, ue4ss_mods_dir)
}

// ============================================================================
// Tauri Commands
// ============================================================================

#[tauri::command]
pub fn read_game_settings(
    state: tauri::State<'_, AppState>,
    platform: Option<String>,
) -> AppResult<GameSettingsSnapshot> {
    let settings = state.get_settings()?;
    let plat = platform
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.active_platform.as_str().to_string());
    read_game_settings_impl(&plat)
}

#[tauri::command]
pub fn save_game_settings(
    state: tauri::State<'_, AppState>,
    request: SaveGameSettingsRequest,
) -> AppResult<GameSettingsSnapshot> {
    let settings = state.get_settings()?;
    let plat = request
        .platform
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.active_platform.as_str().to_string());
    save_game_settings_impl(&plat, &request.updates, request.engine_ini_text.as_deref())
}

#[tauri::command]
pub fn open_game_config_folder(
    state: tauri::State<'_, AppState>,
    platform: Option<String>,
) -> AppResult<String> {
    let settings = state.get_settings()?;
    let plat = platform
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.active_platform.as_str().to_string());
    let dir = resolve_config_dir(&plat);
    fs::create_dir_all(&dir)?;
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(&dir).spawn();
    }
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub fn scan_all_keybinds(
    state: tauri::State<'_, AppState>,
    platform: Option<String>,
) -> AppResult<KeybindsSnapshot> {
    let settings = state.get_settings()?;
    let plat = platform
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.active_platform.as_str().to_string());
    let mut s = settings;
    s.active_platform = crate::models::GamePlatform::from_str_lossy(&plat);
    let inst = crate::game_detect::active_installation(&s)
        .ok()
        .or_else(|| state.active_installation().ok());
    let ue4ss_dir = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_dir));
    let ue4ss_mods = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_mods_dir));
    scan_all_keybinds_impl(&plat, ue4ss_dir.as_deref(), ue4ss_mods.as_deref())
}

#[tauri::command]
pub fn save_keybind_remap(
    state: tauri::State<'_, AppState>,
    request: RemapKeybindRequest,
) -> AppResult<KeybindsSnapshot> {
    let settings = state.get_settings()?;
    let plat = request
        .platform
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| settings.active_platform.as_str().to_string());
    let mut s = settings;
    s.active_platform = crate::models::GamePlatform::from_str_lossy(&plat);
    let inst = crate::game_detect::active_installation(&s)
        .ok()
        .or_else(|| state.active_installation().ok());
    let ue4ss_dir = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_dir));
    let ue4ss_mods = inst.as_ref().map(|i| PathBuf::from(&i.ue4ss_mods_dir));
    save_keybind_remap_impl(
        &plat,
        ue4ss_dir.as_deref(),
        ue4ss_mods.as_deref(),
        &request.id,
        &request.new_key,
        request.modifiers.as_deref().unwrap_or(&[]),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn upsert_ini_preserves_metadata_and_unrelated_keys() {
        let orig = ";METADATA=(Diff=true)\n[/Script/Dominion.DominionUserSettings]\nFullscreenMode=2\nDisplayGamma=2.2\n\n[ScalabilityGroups]\nsg.ShadowQuality=3\n";
        let updated = upsert_ini_keys(
            orig,
            &[
                IniKeyValue {
                    section: "/Script/Dominion.DominionUserSettings".into(),
                    key: "FullscreenMode".into(),
                    value: "1".into(),
                },
                IniKeyValue {
                    section: "ScalabilityGroups".into(),
                    key: "sg.FoliageQuality".into(),
                    value: "2".into(),
                },
            ],
        );
        assert!(updated.contains(";METADATA=(Diff=true)"));
        assert!(updated.contains("FullscreenMode=1"));
        assert!(updated.contains("DisplayGamma=2.2"));
        assert!(updated.contains("sg.ShadowQuality=3"));
        assert!(updated.contains("sg.FoliageQuality=2"));
    }

    #[test]
    fn scans_settingsmenu_modmenu_and_detects_conflicts() {
        let tmp = tempdir().unwrap();
        let mods = tmp.path().join("ue4ss").join("Mods");
        let sm = mods.join("SettingsMenu");
        let mm = mods.join("ModMenu");
        let custom = mods.join("CoolMod");
        fs::create_dir_all(&sm).unwrap();
        fs::create_dir_all(&mm).unwrap();
        fs::create_dir_all(&custom).unwrap();

        fs::write(sm.join("settings.ini"), "[Panel]\nHotkey=F6\n").unwrap();
        fs::write(mm.join("config.json"), "{\"Hotkey\": \"F6\"}\n").unwrap();
        fs::write(
            custom.join("sm.json"),
            r#"{"name":"Cool Mod","config":"sm.ini","tabs":[{"title":"Keys","settings":[{"key":"ToggleKey","label":"Toggle Cool","type":"key","default":"F7"}]}]}"#,
        )
        .unwrap();
        // Dual-compat mod shipping BOTH sm.json and modmenu.json must NOT duplicate or self-conflict!
        fs::write(
            custom.join("modmenu.json"),
            r#"{"name":"Cool Mod","settings":[{"key":"ToggleKey","label":"Toggle Cool","type":"keybind","default":"F7"}]}"#,
        )
        .unwrap();

        let snap = scan_all_keybinds_impl("steam", Some(&tmp.path().join("ue4ss")), Some(&mods)).unwrap();
        let sm_bind = snap.keybinds.iter().find(|k| k.id == "sm:SettingsMenu:Panel:Hotkey").unwrap();
        let mm_bind = snap.keybinds.iter().find(|k| k.id == "modmenu:ModMenu:Hotkey").unwrap();
        let cool_binds: Vec<_> = snap.keybinds.iter().filter(|k| k.mod_folder.as_deref() == Some("CoolMod")).collect();
        assert_eq!(cool_binds.len(), 1);
        let cool_bind = cool_binds[0];

        assert_eq!(sm_bind.key, "F6");
        assert_eq!(mm_bind.key, "F6");
        assert_eq!(cool_bind.key, "F7");
        assert!(cool_bind.conflicts_with.is_empty());
        // Both SettingsMenu and ModMenu are bound to F6 -> conflict detected!
        assert!(!sm_bind.conflicts_with.is_empty());
        assert!(!mm_bind.conflicts_with.is_empty());

        // Remap ModMenu to F8 and confirm conflict clears & config.json updates!
        let snap2 = save_keybind_remap_impl(
            "steam",
            Some(&tmp.path().join("ue4ss")),
            Some(&mods),
            &mm_bind.id,
            "F8",
            &[],
        )
        .unwrap();
        let mm_after = snap2.keybinds.iter().find(|k| k.id == mm_bind.id).unwrap();
        assert_eq!(mm_after.key, "F8");
        assert!(mm_after.conflicts_with.is_empty());
        assert!(fs::read_to_string(mm.join("config.json")).unwrap().contains("\"F8\""));
    }
}
