# Dragonwilds Sync save manifest v1

Place **dragonwilds-sync.json** next to your mod’s ID.txt or directly at the ZIP root. Give each separately installable mod its own manifest. The example uses fictional IDs. Replace them with the exact, case-sensitive values your mod actually writes to character saves. The schema file is for your editor and can stay out of the release archive.

## Fields

- Keep `schema` equal to `Dragonwilds.Sync.Save.v1`. The optional `$schema` helps editors validate your file. Sync never fetches it.
- Choose a stable `modId` that agrees with ID.txt. Keep it across updates. Set the display `name` and `version` for this release.
- Include only the relevant categories in `saveIds`. The whole file must be at most 1 MiB and 16,384 entries. Use unique strings within each category. The launcher rejects unknown categories. 
- Declare only identifiers owned by this mod. Leave out shared vanilla IDs, dependencies, display labels, source paths and configuration that never enters a character save. A declaration requests matching only. It cannot run commands or supply paths for editing.

| Category | What to supply |
| --- | --- |
| Item | ItemData in inventory or loadout and item pickup IDs |
| Recipe | Unlocked and new recipe IDs |
| Building | Building unlock, new piece and favorite IDs |
| Spell, Prayer | Unlocked, selected and equipped IDs |
| Skill | Skill Id stored with XP |
| Quest, Location | QuestId or QuestLocationId |
| Journal | Unlocked and unread entry IDs |
| Mount | Mount identifiers exactly as saved |
| Section | A mod’s own J4SSaves or RSSaves section key |
| Appearance | Customization field and row joined by a colon, such as `HairPreset:ExampleHair` |

## Check your ZIP

In World Manager → Clean Save, use **Import mod IDs** to read the JSON alone or a ZIP containing exactly one manifest. No runtime files are installed. Regular mod ZIPs also show their ID count and fingerprint during install review. Use a real package containing the runtime mod for normal installation.

Choose a character and **Selected mods**. Preview to see which IDs are actually present. A common ID is protected until all its known owners are selected. Native game IDs take priority over author claims. ID lists are kept locally after uninstall to identify leftovers. The fingerprint uses the stable mod ID and sorted category and ID lists. Reordering entries or changing a version label does not change it. It identifies a declaration and does not authenticate the author.

This example contains metadata only. It is not a runtime mod.
