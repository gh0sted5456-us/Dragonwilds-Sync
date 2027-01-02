//! Only category labels and IDs are bundled. Project data comes from the personal API connection.
const CATEGORIES: &[(&str, i64)] = &[
    ("Adventure", 11552),
    ("Audio", 11562),
    ("Buildables", 11532),
    ("Crafting", 11531),
    ("Environment", 11537),
    ("Gameplay", 11530),
    ("Items", 11533),
    ("Libraries", 11565),
    ("Miscellaneous", 11536),
    ("User Interface", 11558),
    ("Utilities", 11559),
    ("Vehicles and Upgrades", 11563),
];

#[tauri::command]
pub fn curseforge_categories() -> Vec<&'static str> {
    CATEGORIES.iter().map(|&(name, _)| name).collect()
}

pub fn category_id(name: &str) -> Option<i64> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("all") {
        return None;
    }
    if let Some(&(_, id)) = CATEGORIES
        .iter()
        .find(|&&(label, _)| label.eq_ignore_ascii_case(trimmed))
    {
        return Some(id);
    }
    // Map common Nexus Mods category labels to their closest CurseForge category ID
    let lower = trimmed.to_ascii_lowercase();
    let alias = match lower.as_str() {
        "ui" | "hud" | "interface" | "user interface" => Some("User Interface"),
        "building" | "buildings" | "buildables" | "housing" | "decorations" | "furniture" => {
            Some("Buildables")
        }
        "qol" | "quality of life" | "tweaks" | "cheats" | "combat" | "skills" | "balance" => {
            Some("Gameplay")
        }
        "misc" | "miscellaneous" | "other" => Some("Miscellaneous"),
        "sound" | "sounds" | "music" | "audio" => Some("Audio"),
        "visuals" | "visuals and graphics" | "graphics" | "lighting" | "world" | "environment" => {
            Some("Environment")
        }
        "weapons" | "armour" | "armor" | "equipment" | "gear" | "items" | "clothing" => {
            Some("Items")
        }
        "modders resources" | "frameworks" | "libraries" | "modding tools" => Some("Libraries"),
        "utilities" | "tools" | "patches" | "bug fixes" => Some("Utilities"),
        "crafting" | "recipes" => Some("Crafting"),
        _ => None,
    };
    alias.and_then(|target| {
        CATEGORIES
            .iter()
            .find(|&&(label, _)| label == target)
            .map(|&(_, id)| id)
    })
}
