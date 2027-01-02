# Dragonwilds: Sync

The all-in-one mod manager, core framework installer, dedicated server host, backup vault, and mod author studio for **RuneScape: Dragonwilds** across **Steam**, **Epic Games**, and **PC Game Pass (WinGDK)**.

**[Download Latest Release (Windows x64 & Android Companion)](https://github.com/gh0sted5456-us/Dragonwilds-Sync/releases/latest)** · **[Nexus Mods (#1092)](https://www.nexusmods.com/runescapedragonwilds/mods/1092)** · **[Discussion Forums](https://www.nexusmods.com/runescapedragonwilds/mods/1092?tab=forum)** · **[Bug Reports](https://www.nexusmods.com/runescapedragonwilds/mods/1092?tab=bugs)** · **[Support J4S on Ko-fi](https://ko-fi.com/jonesing4space)**

> Donations are always optional — every Dragonwilds: Sync feature is **100% free** and never locked behind a paywall.

---

## Quick Start

1. Download **`Dragonwilds-Sync-1.0.0-Windows-x64-Setup.exe`** to install Sync (with automatic in-app updates), or run **`Dragonwilds-Sync-1.0.0-Windows-x64-Portable.exe`** directly.
2. Select your storefront (**Steam**, **Epic**, or **Game Pass**) in the bottom-left corner and confirm your game folder.
3. Optionally install **UE4SS**, **RuneSchema**, **Settings Menu**, or **Mod Menu** in one click from **Settings → Core Frameworks** (or the Guided Setup). Sync never forces loaders onto your game.
4. Drag-and-drop mod archives (`.zip`, `.7z`, `.rar`), browse **Nexus Mods** and **CurseForge** in-app, or launch straight into **Play** or **Server**.

---

## What's Included in v1.0.0

### Profiles, Smart Load Order & Core Frameworks
- **Per-Storefront Profiles & As-Installed Mode:** Maintain separate mod lists per playthrough or manage your live game folder directly.
- **Built-In Optional Core Frameworks:** One-click install, update, and SHA-256 verification for **UE4SS** (curated clean Steam, Game Pass & Server builds), **RuneSchema** (with RSSaves detection), **Settings Menu**, and **Mod Menu**.
- **Manifest-Tracked Installs & Safe Updates:** Every installed mod records an ownership manifest so updates cleanly replace obsolete files without touching user configs or sibling add-ons, and uninstalls leave zero stranded files.
- **Smart Load Order & Dependency Graph:** Consolidates hybrid UE4SS + RuneSchema mods and mod families, visualizes bidirectional dependencies, and sorts primary/master files ahead of dependents.
- **Batch Download Queue, Channels & Archiving:** Queue multiple mods at once, prefer CurseForge for large downloads (or change channels anytime), optionally archive prior versions for 1-click rollback, and opt into Always Keep Updated.

### Unified Mod Browser (Nexus Mods + CurseForge)
- **Dual-Store Discovery:** Search, filter, and download from Nexus Mods and CurseForge in one interface with server-time vs local-time badges, changelog previews, and 1-click share links.
- **Smart Content Filters & Author Consolidation:** Group multi-mod author updates under clickable profile cards (even across alias display names), hide authors, link cross-store or GitHub sources manually, and filter by Donations/Ko-fi, Dragonwilds: Sync support, RSDW Modding Community, and framework requirements.
- **Endorsement Tracker:** Gentle 15-minute post-download reminders with playtime tracking, 1-click Nexus endorsements, GitHub starring, and automatic self-exemption for your own mods.

### Game Settings & Interactive Keybinds
- **Native Game Settings:** Edit game configuration cleanly without hunting for `.ini` files.
- **Interactive Visual Keyboard:** Inspect and remap game, Settings Menu, and Mod Menu keybinds directly from a visual keyboard with click-to-inspect key popovers and conflict highlights.

### Dedicated Servers, Co-op & Local Sync
- **Dedicated Server Manager:** Install and update servers with live **SteamCMD** progress logs, manage server profiles and load order with the exact same tools as client profiles, and take pre-update snapshots.
- **Hash-Verified Join & Sync / LAN Share:** Sync mod lists cleanly between hosts and friends over encrypted local pairing or verified manifests without overwriting private configs or platform loaders.

### Worlds, Saves, RSSaves & Sync Key Backups
- **Per-World & Per-Character Backups:** Back up, restore, clean, and convert worlds, characters, and **RSSaves** sidecars across Steam/Epic and Xbox Game Pass (`.sav` ↔ WGS).
- **USB Sync Key & Multi-Location Backups:** Carry encrypted profiles, mod backups, and game settings on a portable Sync Key or mirror backups across multiple custom folders.

### Mod Author Studio (Advanced Mode)
- **Two-Way Visual Editor:** Edit Nexus BBCode and CurseForge HTML visually with live YouTube/image alignment, Smart Image Finder, parity checks, and AI-assisted editing.
- **Atomic Release Queues & Batch Publishing:** Smart parallel uploads, atomic private staging on Nexus, auto-cleanup on completion, cross-mod background staging, **Series** & **Collections** batch updates, GitHub release automation, and consolidated bug triage.

### Help Center & Crash Diagnostics
- **Crash Attribution & `.syncreport` Export:** Analyze crash dumps, Unreal asset traces, EOS logs, and live UE4SS/RuneSchema logs locally with optional AI diagnosis.

---

## Build from Source

The desktop launcher lives in [`app-tauri`](app-tauri) (Tauri v2, React 19, TypeScript, Rust). Windows builds require Node.js 24, stable Rust (MSVC), Visual Studio C++ Build Tools, WebView2, and .NET Framework 4.8 (for the FOMOD editor).

```powershell
Set-Location app-tauri
npm.cmd ci
npm.cmd run tauri build -- --bundles nsis -- --locked
```

- Portable executable: `src-tauri/target/release/Dragonwilds Sync.exe`
- Windows installer: `src-tauri/target/release/bundle/nsis/`
- See [CONTRIBUTING.md](CONTRIBUTING.md) and [`app-tauri/README.md`](app-tauri/README.md) for testing and architecture details.

---

## Documentation & Licenses

- [Launcher Guide](app-tauri/README.md) · [Profiles, Servers & Saves](app-tauri/PROFILE-AND-SAVE-TOOLS.md) · [Help Reports](app-tauri/HELP-REPORTS.md) · [Bundled UE4SS Checksums](app-tauri/loaders)
- [Dragonwilds Sync Community License 1.0](LICENSE) · [Companion Notice](app-tauri/companion/RSDWSync/license-jonesing4space.txt) · [Third-Party Notices](app-tauri/public/licenses) · [Legacy Electron License](licenses/legacy-electron-GPL-3.0.txt)
