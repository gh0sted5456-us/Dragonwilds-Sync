# Dragonwilds: Sync

In **Settings → Mod sources**, add your personal Nexus Mods or CurseForge key. In **Mod Browser**, choose **Download** for a single main archive or **Files** to review versions. When there are variants or extras, select a main file and any optional files. Sync shows the source and asks you to review each archive before installation. Cancelling stops the queue. Use **File page** when the provider requires a browser download.

A lightweight Windows desktop mod manager and launcher for **RuneScape: Dragonwilds** built with **Tauri v2** (Rust + React/TypeScript), supporting **Steam**, **Epic Games** (Win64) and **Xbox App / PC Game Pass** (WinGDK).

## Windows setup

The welcome page uses the launcher artwork and reads the Windows region locally to suggest privacy guidance. The region selector only changes the notice. Revisit it in **About → Privacy & data sharing**. **Game Integration** is optional and starts unchecked. Choosing it requests the UE4SS companion after game setup. You can turn it off later under **Settings → Game Integration**. Setup does not start a recording.

## First launch

On Windows x64, Sync checks GitHub for a newer stable release shortly after startup and every six hours while open. **Update** appears beside the bell only for a compatible release. Save changes, stop recordings and hosted servers, then choose **Update & restart Sync**. Starting with 0.2.22 the game can stay open during a launcher update. Earlier launchers still enforce their own update checks. Sync checks the download size and GitHub SHA-256 digest before starting the in-place installer or replacing the portable EXE. A portable update keeps the existing filename.

For each version, publish a stable GitHub Release in `gh0sted5456-us/Dragonwilds-Sync` tagged `vX.Y.Z` with assets `Dragonwilds-Sync-X.Y.Z-x64-setup.exe` and `Dragonwilds-Sync-X.Y.Z-x64-portable.exe`. The embedded version must match the tag. Drafts, prereleases, raw commits and assets without a matching name and SHA-256 digest do not trigger the notch.

Choose a storefront, confirm a detected game folder or browse for it, then optionally connect Nexus Mods and CurseForge. The **Mod loaders** step checks UE4SS and RuneSchema in the confirmed game folder. Review a matching release or select a local ZIP or 7z to install or update either loader. **Choose later** keeps the storefront without requiring an installed game. **Skip setup** dismisses the guide. Return to **Settings → Game setup → Run setup** at any time. Individual keys can also be added under **Settings → Mod sources**.

## Sharing worlds and characters

Open **Saves & Worlds → All saves**. Select across both columns, then choose **Export ZIP**. Search keeps previous selections and the toolbar shows how many are hidden. The ZIP contains standalone save files in `SaveGames` and `SaveCharacters`, including names and progress. Review what you share. Mod dependencies are separate.

Drop files or archives onto **All saves** or choose **Import**. Sync also checks downloads from Nexus Mods and CurseForge for supported saves before opening the mod installer. Review the recognized saves and choose a destination. Each batch supports up to 256 saves and 1 GB of unpacked save data.

- **Steam / Epic** creates copies with new character IDs and keeps existing worlds.
- **Game Pass** requires a matching current slot. Create one in game if needed, then close the game. Confirm the backup and replacement of one local slot at a time. Xbox cloud sync can affect local changes.
- **Server** accepts worlds on a stopped server. Change the active world separately in Host.

Open **Home → Community** for RSDW Base Builder, Settings Menu and Mod Menu. Help Center follows `SettingsMenu.log` for automatic Settings Menu log detection.

## Updating a mod

Drop a ZIP, 7z or RAR on **Profiles & Mods**, or use **Update** in the mod’s right-click or three-dot menu. **Choose local archive** works without an API key. For a recognized provider, check its online files or open its mod page. **Search Mod Browser** is available for unlinked mods. Online downloads may require a personal key or a browser download.

Review the loader, version and matching copy before confirming. A matching folder, PAK family or ID.txt can identify an existing copy. A similar name or shared project alone requires a choice. Pick the correct component for multi-mod archives. FOMOD choices are resolved before matching. Files stay untouched until you confirm the review.

- **Launch as installed** updates the game folder directly. Close Dragonwilds first. Matching files are replaced while known settings, activation and load order are retained. Extra local files remain. Use **Uninstall** to remove the runtime mod and its settings, including its loader entry. Rows marked **Profile** belong to the deployed profile. Disable removes their live files and keeps a **Staged only** row for re-enabling. Uninstall removes the profile entry and its staging folder when no other profile uses it. Unrelated local copies and external links stay separate. Manage bundled components through Game setup.
- **Profiles & Mods** applies toggles to the matching deployments, including stopped servers. A profile that isn't deployed changes on its next deployment. **Delete** here removes the library package from all profiles, deployed copies and staging. Close the game and affected servers first. If a deployed file has been replaced externally, review the copy before retrying. A subscribed network profile can receive files again from its source.
- **Profiles** update the shared staged copy. All profiles using it retain their own order and enabled state. Deploy to refresh the game files. The update history distinguishes local archives from provider releases.
- **Dedicated servers** must be stopped. In **Host → Installed mods**, select your server. Right-click a mod and choose **Update**, or drop an archive onto the list. Sync scans the actual server folder, including mods installed before the server was linked. Check the server name in the review before confirming. Updates keep recognized settings, enabled state and load order. For a mod without a known source, choose a local archive or search Mod Browser. Downloads opened from that search show the server target until you clear it or leave the browser. You can also choose a server from the regular client installation review.

An empty folder left after manual removal can be reused. If only settings remain, review the remaining files and restore the mod. A disabled loader row stays disabled when you reinstall. Conflicting IDs, unexpected links and incomplete PAK sets require review.

## Features

- **Drag & Drop Mod Installer (`.zip`, `.7z`, `.rar` + FOMOD):** Auto-detects UE4SS Core, UE4SS Mods, RuneSchema Core, RuneSchema Sub-Mods, Vanilla Paks (`~mods`), and full `ModuleConfig.xml` FOMOD installers (including UTF-16LE XML, preview images, condition flags, and conditional installs).
- **Master Files Across Profiles:** Pin shared frameworks like **UE4SS** and **RuneSchema** as Master Files so they stay active at the top of every modded profile (while allowing Pure Vanilla profiles to exclude them).
- **Clean NTFS Junction & Hardlink Deployment:** Keeps all mods isolated in a Staging Vault and tracks every link in `deployment_manifest.json` so switching profiles or clicking **Purge to Vanilla** leaves the game folder spotless (no Admin rights required).
- **3-Lane Drag-and-Drop Load Order:** Separate ordered queues for **UE4SS (`mods.txt`)**, **RuneSchema (`runeschema.txt`)**, and **Vanilla Paks (`~mods` with synchronized `.pak`/`.utoc`/`.ucas` `_P` prefixes & conflict warnings)**.
- **Nexus Mods Browser, `nxm://` Handler & Endorse Reminders:** Search/browse `runescapedragonwilds` locally, open mod pages, catch `nxm://` "Mod Manager Download" links, and get subtle endorsement reminders for active mods.
- **Saves, Vanilla Snapshots & Offline `.ini` Configs:** Per-profile isolated Steam saves + rolling zip snapshots, cloud-safe Game Pass `wgs` snapshots, vanilla `.exe`/`.pak` version backups, Steam `appmanifest_1374490.acf` update lock, and per-profile `Engine.ini` offline/local presets.
- **UE4SS & UE5 Crash Analyzer:** Parses `CrashContext.runtime-xml`, Windows `.dmp` minidumps, `UE4SS.log`, and `RSDragonwilds.log` into plain-English diagnostics, cross-references suspect mods in your active profile, and copies username-redacted reports.

## Browser privacy on Windows

Use the **Ad blocker on/off** shield next to the address in WWW. The change applies to the selected site’s tabs and reloads only the current page. The other site and the LAN panel stay unchanged. Sign-in and autofill preferences are preserved. If Nexus blocks embedded login, use **Open in browser** to sign in separately. Browser cookies stay in that browser. A personal API key can still be used for supported launcher downloads.

**Settings → Browser privacy** starts Nexus Mods and CurseForge in separate private WebView2 profiles. Remembering sign-in is optional for each site. It allows that provider to retain a session in its own local profile until the site expires it or you clear the profile. Anyone using the same Windows account can potentially access a remembered session. Turn on **Remember sign-in** to make **Save passwords** and **Autofill forms** available for that provider. These are optional WebView2 settings. Turning off password saving stops new prompts, but saved entries can still be suggested. **Clear saved data** removes the closed browser’s local site data, including saved passwords and form entries. API keys and Discord webhooks are separate credentials.

A local blocklist filters known ad and tracker hosts before requests leave each Windows mod browser. Turn off **Block ads and trackers** for both browsers or select **Allow ads on this site** for one provider. The list cannot catch every ad. Sync sends no usage analytics. Crash analysis runs locally unless you explicitly submit a reviewed ZIP to OpenAI. Live features contact their providers, and provider pages and the WebView2 Runtime have separate data practices. See [Microsoft's WebView2 privacy guidance](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy).

## Linux and Steam Deck browser support

The experimental x86-64 AppImage uses the system WebKitGTK 4.1 browser engine. The Linux build job and prerequisites are in `.github/workflows/build-tauri-release.yml`. Select **Remember sign-in** for the provider before logging in to reuse its website session in Sync. WebKitGTK stores each provider’s persistent data in its own browser profile. Private tabs can have separate sessions. **Clear saved data** requests deletion through WebKitGTK after closing that provider's tabs.

The Linux shield hides known ad spaces. Network-level filtering, password saving controls and form autofill controls are currently Windows features. The .NET Framework FOMOD authoring host is Windows-only. The website and Sync’s API access are separate on both platforms. Only the website can determine whether a visit counts as a view.

## Launch and HUD

In **Settings → Launch & HUD**, choose **Keep Sync open** or **Minimize Sync**. You can also restore the launcher when the game closes. Sync waits for an active Dragonwilds client window, including games started from a store. It leaves dedicated servers alone. Restore only applies when Sync minimized itself and is still minimized.

**Show in-game HUD** adds a click-through session timer and keyboard hints in windowed or borderless play. Keep Sync running. The HUD, recording shortcuts and automatic collection are independent. The HUD and recording shortcuts start off. Exclusive fullscreen can hide desktop overlays.

| Shortcut | Action |
| --- | --- |
| Ctrl+Shift+F2 | Open the launcher menu |
| Ctrl+Shift+F3 | Show or hide the enabled HUD for the current session |
| Ctrl+Shift+F10 | Save a PNG when capture shortcuts are enabled |
| Ctrl+Shift+F11 | Start or stop an MP4 recording when capture shortcuts are enabled |

## Captures and Game Integration

- Turn on **Enable Dragonwilds capture shortcuts** under **Settings → Captures & sharing** and select **Save capture settings**. Sync uses Windows Graphics Capture for the foreground Dragonwilds window only. The recording timer appears during video capture. Switching away stops the recording. Native recordings are silent. For clips with sound, import an existing recording with audio.

- In **Settings → Captures & sharing**, choose the screenshots and video folders. Automatic collection copies new captures while Sync runs and leaves the originals in place. For sharing, choose a synced folder or connect a Discord channel webhook. Each transfer asks for confirmation.
- Choose **Rename** beside a capture to change its name while keeping the original format. When exporting, enter a new name or leave it blank for a timestamp. The file type appears next to the name.
- In **Captures**, scrub to the start and end of a clip. Choose **Keep selection** to trim the edges or **Cut selection** to remove the middle. Save a WebM copy with optional audio removal, or export a looping GIF of up to two minutes. GIF export adjusts the resolution and frame rate to stay under the selected size. GIFs go to the screenshots folder.
- **Settings → Game Integration** installs the optional UE4SS companion for the selected store. Close the game before installing or removing it. Use **Update companion** to refresh an existing bridge during play. Reload UE4SS or restart Dragonwilds to activate the new bridge. Sync keeps the existing session files in place and waits for a new bridge session before sending console commands. In the updated Windows Settings Menu, select **Dragonwilds: Sync → Open Sync** to start the default installed launcher or focus a running copy. This is a local client action. Start portable builds first. The default F8 shortcut, older Settings Menu versions and Mod Menu require Sync to be running. The HUD button toggles an already enabled HUD. Capture notifications have a separate checkbox under **Captures & sharing**.

## Launcher controls and downloads

- Press **F2** in the launcher or **Ctrl+Shift+F2** on the desktop to open the quick menu. Pin the launcher above other desktop windows from the same menu.
- Select a profile in the toolbar to inspect it. Use **Deploy** to apply the selected profile, or **Launch** to deploy and start it. For a game folder you already manage, choose **As installed** to bypass deployment, isolated saves and launcher INI overrides. See the [profile and save guide](PROFILE-AND-SAVE-TOOLS.md) for server setup, installation choices and experimental character exports.
- Open a file in **Mod Browser** to download it into the installer. Direct Nexus downloads require an eligible API account. Other Nexus downloads can return through the provider’s **Mod Manager Download** link. **Mod Browser → WWW** opens Nexus Mods and CurseForge in tabs inside Sync. Use **+** to add a tab or **Catalog** to return to search. Up to eight tabs stay open while you use other views. Downloads go to install review. Use **About → Sync on Nexus** to open the public [Dragonwilds: Sync page](https://www.nexusmods.com/runescapedragonwilds/mods/1092). **CurseForge** opens the site in Sync by default. For guided setup, open **Settings → Mod sources → Set up key** or **Mod Browser → API keys**. Select Nexus Mods or CurseForge, follow the provider link, then return to Sync and choose **I have my key → Verify and save**. The integrated CurseForge browser handles provider downloads and returns archives to the same install review. **Install archive** opens a local ZIP, 7z, or RAR.
- Set **Discord Rich Presence** in Settings with a Discord Application ID and the Discord desktop client. A blank ID disables presence. The activity shows your launcher section, provider, session time and optional storefront. Enable public mod titles or the enabled mod count separately in Settings → Discord. Browser titles, URLs, search terms, save names, profiles and server addresses stay private.
- Choose a **Mod staging folder** during setup or under **Settings → Storage & backups**. Select **Browse**, then **Save storage settings**. New downloads, extracted files and new mods use this folder. Keep previous folders available. Sync preserves their files and updates existing mods in their original locations so deployed junctions keep working. **Use default** switches new installs back to Sync’s data folder.
- For an isolated portable test, point the process environment variable `RSDW_SYNC_DATA_DIR` at an absolute test folder before launching.

### Item actions and recovery

Right-click an item or focus one of its controls and press **Shift+F10**. On a save, you can also tap **…**. Use the arrow keys to choose an action and Escape to close the menu. Actions vary by item, including the selected profile, installed mods, server profiles, downloads, reports and captures.

- **Saves & Worlds** → **Back up** creates one verified ZIP in the selected profile’s **Backups & Rollback** list. Close the game or stop the relevant server before deleting or restoring.
- **Delete world** shows the save name and path. Choose **Back up and delete** to verify a recovery ZIP before deletion. **Just delete** permanently removes that world without creating a ZIP. If the backup fails, Sync keeps the original. Character deletion always requires a verified backup.
- **Restore save** returns one file to its original location. Sync backs up any existing file first. A folder snapshot replaces the matching folders. Permanently deleting a backup removes that recovery copy.
- **Local Xbox saves** include current, backup and unlisted files. **Delete local copy** verifies a backup, then removes only the selected local file. Xbox may download a copy again. Restore while the original slot is empty.
- **Convert** separates character and world type changes from store transfers. Pick a save, then choose the type or **Store format**. Export creates a separate file. Import needs a matching current Game Pass slot and confirmation before replacement.
- **Captures** → **Move to Recently Deleted** keeps the file in a subfolder of its capture folder. Use **Show in folder** to find it and move it back in File Explorer.

### Handheld and controller controls

Under **Settings → Appearance**, choose **Auto**, **Handheld** or **Desktop**. Auto switches to the compact layout on smaller windows, including 1280×720 and 1280×800. You can turn off controller navigation independently.

| Action | Xbox | PlayStation |
| --- | --- | --- |
| Move focus | D-pad or left stick | D-pad or left stick |
| Select or open the on-screen keyboard in a text field | A | Cross |
| Go back or dismiss a dialog | B | Circle |
| Jump to the toolbar | X | Square |
| Open actions for the focused item | Y | Triangle |
| Switch sections | LB / RB | L1 / R1 |
| Scroll | Right stick | Right stick |
| Open quick menu | Menu | Options |

Keep Sync in focus and use a standard-mapped controller. Use touch, the system keyboard or a mouse for Windows file dialogs, password fields and embedded websites.

### Local network share

Local share starts off. It works independently of the server browser and does not require a running game or server.

1. On the first PC, turn on **Settings → Multiplayer → Local network share**. Open **Set up network profile**. Choose an existing local profile or create a separate one. Review who you trust and choose **Create pairing code**.
2. Share the code privately. On each other PC, turn on the same setting, choose **Local share → Join with code** and select its local profile. For a dedicated server, use the receive-only steps below.
3. Select the profile marked **LAN** in the toolbar before installing or updating mods. Each open copy of Sync periodically compares manifests with its peers. **Sync now** starts a fresh check. Any two-way member holding the updated files can relay them while the original downloader is offline.
4. **Deploy** or **Launch** to use the staged changes. Managed servers deploy on their next start. Sync never restarts a game or server for a network update.

**Trust and scope.** Everyone with the code on your private subnet can send executable mods, including Lua and DLL files. Only pair with people you trust and share mods you have permission to distribute. Sync shares one profile per computer, including disabled mods. It sends eligible UE4SS, RuneSchema and pak files, their enabled states and load order. It keeps loader cores, masters, loose configs, saves, game installs and other profiles local. Check mods for private data before sharing. Mod scripts and data files can contain personal information even after filename filtering.

**What wins.** Sync matches mods by loader and folder, compares file IDs from the same provider and project, then uses comparable version numbers when file IDs are unavailable. Conflicting copies with no clear winner stay separate. Install the same release on each PC to resolve a conflict. Only missing file content is transferred. Sync verifies SHA-256 hashes before committing changes to the profile. Removing a shared mod removes its membership on peers. Existing files used by other profiles stay in place.

**Connectivity.** Each paired computer needs a private IPv4 address on the same subnet. Discovery uses UDP 27052. Transfers use TCP 4319 with a Noise handshake using the pairing key. Try the other PC’s private IPv4 address under **Can’t find a computer?** if broadcasts are blocked. Allow Sync on trusted private networks only. There is no need for public port forwarding. Switch off Local network share to pause and hide it. **Leave and forget** removes pairing on this PC. To replace a disclosed code, create a new group and rejoin on each trusted PC.

### Send a gaming profile to a dedicated server

1. On the gaming PC, create a share from the profile that already holds your mods. For an unmanaged installation, review **Profiles & Mods → Import game folder** first. Preview the eligible mods in **Local share**. Compatibility uses the mod's declared role and platform. An unmarked mod can still require a client, so check its documentation.
2. On the server PC, use **Host → Find profiles**, **Link folder** or **Install server**. Enable **Launch with mods**. Stop the server before changing loaders. Under **Installed mods**, install the included UE4SS server package. For RuneSchema, choose **Check RuneSchema on GitHub**, then install or update. The launcher verifies the selected release and preserves existing settings.
3. Enable Local network share on the server PC. Open **Join with code**, choose **Use a dedicated server profile on this computer**, confirm the server folder and paste the private gaming PC code. Joining this way makes the server receive only. A server linked from original Sync keeps its installation in place. Existing two-way server shares retain their mode until re-paired.
4. Choose **Push to server** on the gaming PC to request an immediate check from all paired receivers. Each server fetches compatible content into its own staging folder. An acknowledgement means the server received the request. Check the staged manifest and any conflicts on the server before deploying.
5. Use **Deploy now** on the stopped server, or start it from Host. Review matching local mod folders in Host first. Sync leaves unrelated files alone and does not wipe the server. A push never restarts the server or sends its private mods back to the gaming PC.

The portable EXE embeds the three [UE4SS runtime ZIPs](loaders/) from `loaders/` and verifies them against `SHA256SUMS.txt`. Steam and Epic use Win64, Game Pass uses WinGDK with signatures, and dedicated servers use Win64 with the separate `version.dll` proxy. Only the matching bundled client proxy can be replaced automatically. RuneSchema uses the [official stable GitHub release](https://github.com/gh0sted5456-us/RuneSchema/releases/latest) and its published SHA-256 digest. Check again to see a newer release. No Nexus API key is needed for these sources.

### Mod list symbols

A small shield beside the mod name identifies a UE4SS folder from the eight entries in the bundled packages’ `Mods/mods.txt`. This is a folder label, independent of the pin that marks a master file. Servers install their own bundled copies. The RuneSchema load order lists only add-ons in `RuneSchema/mods` and writes `RuneSchema/mods/runeschema.txt`. The framework, plugins and settings stay outside the order.

### Load order updates

**Profiles & Mods** checks the selected profile when you open it and every 30 minutes while it stays open. **Check updates** refreshes the provider lists immediately. Sync requests file metadata by project ID from Nexus Mods or, with your own key, CurseForge. It skips unlinked mods. Multiple copies of the same project share one lookup.

Select the update badge beside a version to see the new file. Use **Download update** when your account and the provider allow it, or open the exact file page in Sync. Review the suggested replacement before confirming. A shared staged mod changes in every profile that uses it. Uncheck the update option to install separately. Close the game and affected servers before updating.

Only a successful staged replacement clears the badge. **Update history** shows the previous version, new version, provider file ID and time for mods in this profile. Deploy or launch to apply staged changes. Canceling, downloading or opening a page leaves the installed version untouched.

### Linked sources and GitHub releases

Right-click a mod and choose **Details** or click its name. The source card keeps the archive name and available provider file information. Sync caches a local copy of the project summary when possible. **Refresh metadata** requests a new copy. For a manual installation, choose **Link source**, paste the Dragonwilds Nexus Mods or CurseForge page or a public GitHub repository URL, then choose **Save source**. A link to a specific provider file can identify that download. A project page alone does not prove which file was installed. CurseForge metadata requires a personal key. Linking never edits the mod’s files.

For mod authors, include an ID.txt at the root of each runtime component.

```text
ModId: ExampleTower
Name: Example Tower
Version: 1.2.3
GitHub: https://github.com/owner/repository
GitHubAsset: ExampleTower-{tag}.zip
```

**GitHubAsset** is optional. Use an exact release filename or include `{tag}` for the full release tag, including any leading v. Leave it out to offer all supported archives. GitHub links can coexist with a Nexus or CurseForge project. A repository or releases URL on its own line also works. Keep the same ModId and include the new Version in each release.

Sync checks the latest public stable GitHub release for the open mod list and tracked tools. Checks share a one-hour cache. A newer comparable numeric tag such as v1.3.0 adds an update badge and notification. An unknown version leaves manual review available. **Update** lets you choose a ZIP, 7z or RAR up to 1 GiB and review the installation. Sync checks the byte count and any SHA-256 digest published by GitHub. Review the source and edition before installing. The release page remains available for unsupported files. Close the game before applying changes to loaded mods.

Choose **Settings → Mod sources → Track tool ID.txt** for standalone tools. Tool updates open their release page. Sync never runs downloaded tools automatically. Under **Settings → Notifications**, disable GitHub checks or installed mod alerts independently. Checks send the linked repository name to GitHub without an account. Private repositories and prereleases are excluded.

The install review reads plain or structured `ID.txt` files. Structured files can supply the mod display name, author, version, and provider project information. Open Unreal `CrashContext.runtime-xml` files, minidumps, logs, or RuneSchema bridge diagnostic JSON in **Help Center**. Unreal crash evidence takes precedence over loader log entries.

### Export or review a crash

Open **Help Center → Crashes & Dumps**. Use the ZIP icon beside a crash or open the report and choose **Export ZIP**. To export several, check the crashes, choose **Export ZIP** and pick a destination folder. Sync creates one ZIP per crash. You can also open a standalone minidump with **Inspect File** and export it.

While Sync is open, it watches the selected game and registered local servers for new Unreal crash folders and UE4SS dumps. Find completed captures under **Help Center → Saved**. Choose a new filename when exporting. Sync keeps a local copy under its app data folder in `CrashReports` until you delete it. Deleting the ZIP leaves the game's original files in place.

The ZIP includes the Unreal context, game log and dump when available, plus **Analysis.txt**, **Analysis.json** and copies named **<crash>-UE4SS.log** and **<crash>-RuneSchema.log**. Each loader copy keeps up to the last 64 MiB. The analysis flags missing or out-of-session logs. Reports from before Sync started stay available for manual inspection without adding today's loader logs.

To review a player's ZIP, drop it into **Help Center** or choose **Inspect File**. Sync analyzes the original files in an isolated temporary folder. The sender's profile, mod list and matching fingerprints appear as read-only context. The archive does not enter the mod installer or the recipient's crash library.

Raw logs, dumps and analysis can contain private data. Inspect an export before sharing it. Nothing is uploaded automatically.

### Find a menu

Use **Ctrl+K** or **Find in Sync** for launcher pages, settings and save tools. In **Saves & Worlds → Clean Save**, choose a character or drop its save. Start with **Known mods** to keep unknown IDs. **Choose mods** lets you select specific mods after preview. **Revert to Vanilla** can remove newer game records. Review the changes and export a separate copy.

### Optional AI chat and ZIP review

In **Settings → AI chat**, choose an installed Ollama model or enter your personal OpenAI or Gemini key and a supported chat model ID. Cloud services may charge for requests. Keys are stored separately in the OS credential store. The OpenAI key is also used for the optional ZIP review.

In **Help Center → AI chat**, choose player, mod author or server admin and the level of detail. Chat starts without attachments. Optionally attach the local findings or include log excerpts, inspect the text and confirm. Each send includes the conversation and approved text. After six questions, start a new chat. Closing chat clears the conversation from Sync. Providers can have their own retention policies.

Ollama requires a running service and a downloaded model on this PC. Sync queries the local model list on request and uses the loopback address on port 11434. To disable cloud features in Ollama, see its [local-only instructions](https://docs.ollama.com/faq). For other chat tools that accept ZIPs, use **Save ZIP** and **Copy prompt**. No AI account is required for local crash analysis.

Open **Help Center**, analyze a report, then choose **Review ZIP**. Add context, choose whether to include log excerpts, and inspect every file in **Review files**.

* **Save ZIP** builds a text-only ZIP for manual sharing with your preferred assistant. Copy the supplied prompt and attach the ZIP yourself.
* **OpenAI ZIP review** uses your own [OpenAI API key](https://platform.openai.com/api-keys) and API billing. Save or remove the key here using the operating system credential store. Saving does not test it. Confirm each upload separately. The direct request uses GPT-4.1 mini and Code Interpreter. It disables Responses storage and requests deletion of the temporary container after processing. Provider retention rules and charges may apply. Closing Sync during the request may interrupt cleanup.
* Neither mode includes the original ZIP, binaries or memory dumps. The preview shows the actual text of the files, including filtered notes, analysis and optional excerpts. Local bundles can contribute up to 32 KiB from the end of each frozen loader log. Imported ZIPs use the local report. Filtering cannot guarantee anonymity. Remove private content or keep the report local if in doubt.

## Running in Development (Windows PowerShell)

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
npm.cmd run tauri dev
```

## Updating the Windows launcher

Close Sync and run the new Windows installer. **Update** uses the current installation folder and keeps your profiles, mods, saves, settings and Game Integration preference. Running the same version offers **Repair**. Use Windows **Settings → Apps → Installed apps** to uninstall Sync.

Fresh installations still include the regional privacy guidance and optional Game Integration. Portable users can close Sync and replace their launcher executable directly.

## Building the Windows Installer (`.exe` / NSIS)

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
npm.cmd run tauri build
# Test the generated setup using isolated files and registry entries on Windows.
# Set CARGO_TARGET_DIR and TEMP to the project build and temp paths first.
& .\scripts\test-setup-upgrade.ps1
```

## Running Tests

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
npm.cmd run build
# Node 22.6 or newer
node --experimental-strip-types --test scripts/mod-updates.test.mjs scripts/store-profiles.test.mjs
cd src-tauri
cargo test
```

### Launch and add mods

Sync opens on **Profiles & Mods**. Select **Home** to pull down the game banner over the current page. Select Home again, press Escape or use the bottom handle to return without losing your place. Switch between Steam, Epic and Game Pass from the arrow beside Home or the storefront icon at the bottom left. Each storefront remembers the last profile selected in the top bar, including **As installed**. Switching stores leaves deployed files alone. **Play** applies the selected profile and starts the game. **Deploy** applies it without launching. Choose **As installed** to launch with the existing game folder.

Open **Manage mods** and drop a ZIP, 7z or RAR above the load order. Regular archives go to a preview with the detected UE4SS, RuneSchema or Pak target. For FOMOD, choose the options and select **Review install** to check the resulting files and destination. Installation requires confirmation. Use **Mod Author** for building a package or creating a save manifest.

### Follow a server

1. On the host, enable **Launch with mods** and **Publish with file sync** in the server profile and save. Start File Sync in **Host**. Enable LAN discovery for nearby players or give them the server address. File Sync works while the dedicated game is stopped.
2. On the gaming PC, open **Join & Sync**. Scan the LAN or enter the direct address. Select **Sync & follow** on a trusted world. Sync remembers one world, its address and storefront, stores a required password in the system credential store, and reconnects when the launcher opens. Picking another world changes the subscription. **Disconnect** stops polling and keeps the verified profile.
3. Sync checks every 30 seconds, including after connection failures. **Check now** requests an immediate check. The server controls the published load order and mod versions. Sync verifies the files in staging before switching the profile. Failed transfers keep the previous revision. Use **Switch & Deploy** or launch the profile to apply the changes.

Only trust servers and administrators you would allow to supply executable mods. LAN HTTP is unencrypted. Use a private network you trust. For internet connections provide an HTTPS address, including any reverse proxy base path. Terminate TLS at the proxy, forward the Sync API and allow sufficient upload size and time for mods. Keep the raw HTTP listener off the public internet.

**Local contributors.** Pair the gaming PC's own mod profile with a receiving server in **Local share**. The receiver checks for new compatible mods automatically. **Push local share** requests an immediate pull from the exact paired world on the selected LAN IP. A matching pairing code is required. Only managed profile files are exchanged. Update conflicts require review. Deploy while stopped or start the game server through Host.

**Internet contributors.** In **Host → server profile → Settings → Profile admin token**, create a token for a trusted administrator. Copy it before closing the section. To invalidate it, revoke or replace it. The server saves a digest only. The administrator follows the HTTPS address, expands **Publish a mod as profile admin**, selects a local profile and an enabled server-compatible mod, enters the token and chooses **Send to server**. The token permits additions and verifiably newer releases for that managed profile only. It grants no restart, delete or general file access. Other players follow the server's version.

**Windows sleep.** In **Host**, turn on **Keep PC awake while hosting** for game servers started by Sync. You can include File Sync to keep serving files between game sessions. Both options default to off. The display can sleep. The power request ends when hosting stops, the option is disabled or Sync exits. Manual sleep is still available.

### Settings Menu over LAN

In **Host → Server panel**, Sync looks inside the installed Settings Menu mod for **Open Server Settings.html** and **panel-url.txt**. A waiting page means the dashboard has not started yet. When the local site is ready, choose **Open Settings Menu**. Use **Presentation** to change the advertised server name, message, detail sharing and panel options. Restart the server if Settings Menu needs to reload changes.

To make the dashboard discoverable, enable the mod's LAN site and select **Advertise this panel on the LAN**. This works independently of File Sync. Only the LAN route is broadcast. The local admin URL, token and PIN stay on the host. Other PCs can open the advertised site in Sync and pair through Settings Menu. Manual LAN addresses remain available. Bookmark only paths that contain no private information.

### Clean Save

World Manager → Clean Save previews copies of supported character JSON, including UTF-8, UTF-16LE with BOM, and supported zlib-wrapped JSON. WGS data is exported to plain character JSON. Binary GVAS worlds, world structures, cloud containers and live saves are never rewritten by this tool.

- **Selected mods** matches the character against local ownership records and the [mod save manifest](mod-author/README.md). Select one or more owners and update the preview.
- **Known mods** clears matched entries, mod extension records and unsupported cosmetic rows. Review unverified IDs individually before removing any.
- **Revert to Vanilla** additionally removes unknown IDs from supported lists. Review the IDs before export. A release newer than the index can contain valid IDs missing from this build. Unknown named quest locations without ownership evidence are retained. This is a conservative exception for non-GUID objective names.
- **Add vanilla reference** protects additional IDs from a known-good character of the same save version. Only use a trusted unmodded source. This stores IDs and a source digest, without a copy of the character file. References, declarations and versioned manifests live under the launcher's local CleanSave folder. Export always creates a separate JSON and checks the preview and file contents.

### Character records and icons

The offline picker uses [RSDWTools](https://github.com/RSDWArchive/RSDWTools/tree/4169adce3d344f66c9c9c56692f20c31f00d9431) and [RSDW Archive 1.1.0.1](https://github.com/RSDWArchive/RSDWArchive/tree/2338e1ec217855153b44f83a34262bece46ebc03/1.1.0.1). The launcher ships labels, IDs and a Git blob manifest. Images are optional and download only on request. The builder reads templates locally. See [Profile and save tools](PROFILE-AND-SAVE-TOOLS.md) for selection and recovery details.

To refresh, generate the native index with the prerequisites below. Run the same indexer with a separate output JSON path and a fourth argument of `prayers` to match prayer asset names to native IDs. Run `node scripts/build-records.mjs <prayer-output.json>` with a project-specific temporary folder for the resumable metadata cache. This refreshes `character-records.json` and `record-icons.json`. Verify the pinned revisions, tests and expected counts together.

### Native save index

The bundled allowlist combines the [game-data catalog](https://github.com/RSDWArchive/RSDWTools/tree/4169adce3d344f66c9c9c56692f20c31f00d9431) with a local WinGDK game-file index and local J4SSaves attribution when present. The index is a snapshot. The launcher does not upload saves or query a hosted cleanup service. The build-only scripts require Node, .NET SDK 10, a project-local CUE4Parse reader directory with Oodle and matching GamePass.usmap, and official unmodified top-level game PAKs. Run scripts/build-vanilla-ids.mjs for catalog metadata. Build scripts/VanillaIndex with ReaderDir set to the reader directory. Pass the reader directory, official Paks directory and output JSON to the indexer. Check the container digest, verify zero read errors and confirm native ID coverage before replacing src-tauri/native-file-ids.json. No reader binaries are shipped.
