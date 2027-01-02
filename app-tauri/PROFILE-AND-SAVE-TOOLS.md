# Dragonwilds: Sync · Profile and save tools

The dragon in the upper left returns to Home, including in compact navigation.

## Save fingerprints

Choose **Fingerprint save references** during an install or update, or enable it by default in **Settings → Mod sources**. It starts off. Larger mods can take longer. The progress window lists files and sample findings as Sync scans them locally. A scan failure leaves the installed mod in place.

In **Help Center → Save fingerprints**, search by mod or ID and review the scan history. Updates add new findings and retain older ones. Turning scanning off keeps those reports. An old match can explain a reference in an older save even if the latest version no longer includes it.

The scanner checks author declarations, definitions, and readable strings in mod files and PAKs. A reference may indicate a read, an unused asset, or a possible write. Compressed or encrypted data may hide identifiers. Use the results for investigation only. The scan never edits a save.

## Notifications

Open the bell beside **Home** to review the last 100 notices from this session. Open a mod alert to investigate, dismiss individual notices, mark all read, or clear the list. The gear and **Settings → Notifications** control which alerts appear. Pop-ups have a separate switch.

Nexus Mods and CurseForge news are off by default. Enable either to check recently updated Dragonwilds mods about every 30 minutes while Sync is visible. CurseForge needs a personal key. Preferences and recent news identifiers stay local. The inbox clears when you exit.

## Navigation and activity

Right-click a sidebar destination to pin it, change the order of pinned items, or hide it. Right-click **Find in Sync** to restore hidden items or reset the sidebar. **Ctrl+K** searches menus and opens update choices for a managed profile's mods. **Alt+Left**, **Alt+Right** and mouse back and forward navigate pages. Sync leaves text fields, dialogs and embedded browser navigation alone.

The checklist in the title bar opens **Downloads & activity**. It shows running tasks and up to 80 completed or failed tasks from this session. Clearing history leaves running tasks alone. The **Saved** button in Mod Browser shows local bookmarks. Search again for current results. **Skip this file** hides an update notice for that file in the selected profile. **Show skipped** restores those notices.

## Reviewing changes

Select a mod or save name for **Details**. Favorites and personal notes stay on this computer and follow the file path. Moving a folder can separate it from its notes.

Choose **Select mods**, then tick eligible rows. Use Shift to select a range. **Select visible** uses the current filters. Enable or disable the selection after checking the confirmation. Sync applies changes one at a time. If a change fails, review the count and refresh before retrying. Use the individual controls for linked or protected items.

**Review deployment** compares the profile selection, versions and order with the last full deployment on the current storefront. An older installation needs one deployment to record this information. **Restore enabled states** applies to eligible existing mods in that same profile. It cannot recover deleted files, earlier versions or load order. In Help Center, **Changes since the recorded session** compares a local crash's saved mod list with the same active profile. Check the evidence before blaming a mod.

## Builder recovery

Use **Project → Undo edit** or **Redo edit** for up to 40 edits. Ctrl+Z and Ctrl+Y operate on the project outside text fields. Sync caches an unsaved draft locally after a short pause. If Sync closes unexpectedly, open Builder and choose **Recover draft**. Save the recovered project under a new name. The draft references original source files. Keep those files in place.

## Saving changes

Look for the gold **Save** button in the current editor. In settings, check for **Unsaved changes** before switching away. Select **Save** or press **Ctrl+S** to save the visible section. A failed save keeps your edits available for retry. Controls marked as automatic apply immediately. When converting a character, choose **Save** for a separate copy. Replacing a Game Pass slot requires a separate action.

## First launch

Press Enter or click to enter. **Settings → Appearance → Skip splash screen** takes effect on the next launch. Profile shortcuts bypass this screen.

The first time you open a new Sync library, the setup guide follows the splash screen.

1. Select **Steam**, **Epic Games** or **Game Pass**. Sync checks for a game executable before it labels a store as detected.
2. Select a game folder and choose **Use this folder**. Use **Browse** to locate a different copy or **Scan again** after installing the game. **Choose later** lets you continue with only a storefront.
3. Select **Set up key** for either mod provider or continue without keys. Keys are saved when you verify them.
4. If you selected a game folder, **Mod loaders** checks that copy of UE4SS and RuneSchema. You can finish without installing anything. To add loaders, start with UE4SS and then install RuneSchema. **Check updates** shows available packages and their versions. Use the Win64 build for Steam or Epic and WinGDK with the matching signatures for Game Pass.

Close the game before installing. Direct Nexus downloads need a personal key and an eligible account. You can also finish setup and open the Nexus files page in Sync. RuneSchema has a separate GitHub option that checks the published SHA-256. **Choose archive** accepts a standalone ZIP or 7z. Local UE4SS packages need an explicit store or platform label in the filename or package folder. Setup skips known older releases. If Sync cannot read a version, compare it manually before replacing the loader.

Applying a package updates the selected game folder immediately. Sync preserves the mod lists, user settings and RuneSchema mods. Linked and profile-managed loader files must be updated at their source. Finish setup to save the storefront and folder.

**Skip setup** leaves the game settings unchanged and stops the guide from opening on future launches. Set up an existing library with **Settings → Game setup → Run setup**. Reopening the guide does not change your profiles. For just the provider keys, go to **Settings → Mod sources**.

## Game Pass save names

**Saves & Worlds** reads the character name or world name from the save. Game Pass copies show a local timestamp. **Current** and **Backup** identify slots in the Xbox index. **Unlisted** means the file is present outside the slots in that index. Discovery leaves the save and index untouched. Close Dragonwilds before removing a local Xbox copy. **Delete local copy** verifies a ZIP, then removes just the selected file. Xbox may restore it during sync. The launcher leaves container descriptors, the index and cloud storage alone. **Backups & Rollback** can restore the removed file while the original slot exists and is empty.

## Convert a save

Select **Convert** beside a character or world. The first panel shows its current type, store and save time.

- **Character type** or **World type** changes Standard, Hard, Creative or Custom on supported saves. Match the character and world types separately. A new character copy receives its own ID. Type changes keep the existing world binding.
- **Store format** exports a separate Game Pass character to a Steam / Epic `SaveCharacters` folder as JSON, or a world to `SaveGames` as a SAV. For the reverse direction, create a temporary matching save in Game Pass, close the game and rescan. Select that current slot and review the replacement. Sync verifies a backup first and keeps the destination character ID. Use **Show backup** to find the original in `converter_backups`.
- **Server** copies a PC world to a stopped server and sets it as the default. Use a new filename. For Game Pass, export first.

## Choose how to launch

**Profiles & Mods → Launch as installed** uses the selected store's current game folder. Sync remembers this choice. Enable or disable local mods here. Linked folders belong to their source profiles. Direct installs add files to the game directory and stop at conflicts. Switching this mode off returns to profile management. Deploying a profile later may change the loader order again.

In profile mode, use **Stage only** to queue a mod or **Stage & deploy** to apply the current profile immediately. **Launch** verifies the same installation and applies staged changes before starting the game. Desktop profile shortcuts explicitly select profile mode.

**Mod Browser → WWW → Downloads** keeps completed downloads from both providers, including archives whose installation you canceled. Review the detected loader and folder. For a package containing independent components, choose one component per review and reopen the archive for the others. A FOMOD resolves your choices before Sync detects the final files. Use **Edit details and installation type** if the publisher used an unusual layout.

## Configure loaders

Open **Profiles & Mods → Profile settings**, or **Host → server profile → Loader settings**. Select UE4SS or RuneSchema. Search the fields or choose **Edit INI** for the full text. **Save settings** saves both tabs for that profile and store. The next deployment or server start applies the changes. **Use default** removes that tab’s override after saving and deploying. If a loader rewrites a deployed INI, review **Use local file** in the deployed profile, save and deploy to adopt the edit before switching. A linked server keeps its installed mod list.

## Connect Nexus Mods and CurseForge

**Mod Browser** starts with Nexus. Select **CurseForge** to open the Dragonwilds site in a Sync tab. Download an archive to send it to install review. No API key is required for the website.

Choose **Mod Browser → Accounts** or **Settings → Mod sources → Manage account**. Choose the provider, then choose how you want to connect.

- **Website sign-in (experimental)** opens Nexus sign-in or the CurseForge Dragonwilds page. On CurseForge select **Log in**. Use the provider's controls to follow projects, endorse eligible mods or download manually. Some identity providers may decline embedded browsers. **Saved** bookmarks in Sync stay local.
- **Remember this website session** keeps that provider's browsing data on this Windows account. Leave it unchecked for private browsing. Close the site's tabs before changing modes. Use **Settings → Browser privacy** to clear saved data. Changing modes alone leaves previously saved sessions intact.
- **Launcher API** uses a separate key. **Check API access** tests the saved key with the provider. Website sign-in alone does not grant API permissions. Nexus download limits and CurseForge author restrictions still apply. For file-specific alternatives use **File page**.

For API access, choose **Set up API key**. Key management pages open in your default browser.

1. For **Nexus Mods**, open [API settings](https://www.nexusmods.com/users/myaccount?tab=api) and copy your personal key. For **CurseForge**, use [API Keys](https://console.curseforge.com/#/api-keys). If you need access, use the application link in the guide.
2. Return to Sync, choose **I have my key**, paste your own key, then choose **Verify and save**. Sync checks access with that provider before replacing a credential in Windows Credential Manager.
3. If a Nexus download opened the guide, choose **Continue download**. For native CurseForge search, choose **CurseForge** or **All** in Mod Browser. Use **Manage API key → Remove saved key** to disconnect a provider on this device.

Open **Files** and choose **Download in launcher** to review a direct download. **Download page** takes you to the selected file when the author requires a website download.

## Build a character copy

In **Saves & Worlds → Save Builder**, choose a healthy local character of the same game version. Enter a new name, choose a body type, and optionally drop a second character file onto the page. Recovery reads intact sections of damaged JSON when possible. Check the final counts for each category. Unrecognized IDs may include newer game content.

Choose **Browse records** or click a category. Search by name or persistence ID, filter journal pages by **Lore**, and check individual records. **Select matches** includes every filtered page. **Selected** shows your pending choices. **Apply to preview** updates the counts. **Unlock catalog** skips inventory and quests. Adding a recipe page to the journal leaves the crafting recipe unchanged. Discoveries do not give inventory items. Each stack under **Inventory** needs an empty slot.

Quest completion is opt-in per record. Sync follows the [RSDWTools quest editor](https://github.com/RSDWArchive/RSDWTools/blob/4169adce3d344f66c9c9c56692f20c31f00d9431/website/tools/quest-editor/quest-editor.js) for the completion state and preserves existing objective data. Quest rewards, prerequisites and world events are separate. Check the game before relying on the new character. Export creates a separate file and leaves the source in place.

**RSDW Archive icons → Download pack** downloads the icons referenced by the picker from the pinned RSDWTools revision. You can pause and resume. Sync verifies every file against the Archive manifest and uses the local copies. Records without a matched image remain searchable by name.

## Manage a server’s installed mods

Choose **Host → server profile → Installed mods**. Stop the server before making changes. **Rescan** reads the folder again, including mods installed outside Sync. The controls manage individual UE4SS and RuneSchema mods, loose RuneSchema JSON and paired PAK files. The RuneSchema framework can be toggled. Its nested library is protected from replacement and removal.

- **Update** takes a matching local archive. For downloads, choose the server in the installation review and pick the existing mod under **Server action**. Updates keep the current enabled state. Use a complete package for the same mod and review custom settings afterward. Existing unmatched files remain in place.
- **Uninstall** permanently removes this server’s copy, including its local settings. When a server shares a staged mod, a Host change takes precedence on this server. It leaves the original staged copy available to other profiles.
- **New category** adds a local group. Assign it from each mod’s dropdown. Select a category to rename or delete it. Deleting a group keeps the mods. Sorting and filtering change only the view. Clear filters and select **Load order** to reorder staged mods.

## Import from another manager

Choose **Profiles & Mods → Import mods**. Review the checked entries. The import copies them into a new, inactive profile. Keep the source folders in place while copying. Before deploying with Sync, release the previous manager’s deployment and check loader versions. The separate **Take Over Folder** action can change the original deployment.

- **Relic** reads the saved installation location and available categories.json. The inventory can include manually installed mods. Choose a different category file if needed.
- **Vortex staging** copies recognized folders disabled. **Vortex in game** reads installed mod lists. Supply a local Vortex state JSON or a Dragonwilds collection.json for category matching. The live Vortex database stays closed.
- **Mod Organizer 2** reads a profile’s modlist.txt. Choose the custom mods directory first for nonstandard layouts. The first recognized category becomes the group, while additional categories and separator names are kept as tags. Unmanaged, missing and unsupported entries are excluded.
- **Collections** opens a Dragonwilds collection.json or a ZIP or 7z containing one. You can also drop collection.json onto Sync.

## Follow a collection

The numbered checklist puts prerequisites before dependent mods, then uses the author's phase and original sequence to break ties. Check warnings for conflicts, circular rules and missing or ambiguous references. Review installer choices, optional components and patches manually. Sync never runs collection tools.

Choose **File page** to open the specified Nexus file inside Sync. With a configured Nexus key, **Download** requests that file and opens the installer for review if Nexus grants access. Use the file page if access is declined. An entry with only a Nexus mod ID opens its Files tab. Manual entries display instructions and any available HTTPS link. The plan uses the listed file ID, even when the author allows a newer version.

Exact files already in the library are marked. Check off manual downloads, then use **Resume plan** to return after browsing. After restarting Sync, reopen the same collection to recover checkmarks stored on this device. The plan never changes load order.

## Order and fingerprint mods

Use **List** or **Split** to view the loaders together or side by side. Select a category pill to assign a mod. **New category** creates a label you can use to filter and sort. In **Launch as installed**, reordering updates the chosen loader file directly. Linked and unlisted entries stay in place.

In **Profiles & Mods**, clear filters and select **Load order**. Drag a row or focus its grip and press Space, arrow keys and Space again. Core and master files are pinned. **Deploy** writes UE4SS order to `ue4ss/Mods/mods.txt` and RuneSchema order to `ue4ss/Mods/RuneSchema/mods/runeschema.txt`. Order changes in one list leave the other list alone.

Right-click a row or open its three-dot menu. **Disable** affects this profile. **Delete** asks before removing the staged mod from all profiles. **Fingerprint** hashes staged files locally and indexes asset paths, mod identities, container and module names and declared IDs. Refresh after changing files. No mod code runs during the scan.

## Build a FOMOD

Open **Mod Author → FOMOD Builder** or press **Ctrl+K** and find **FOMOD Builder**. You can keep browser tabs open. Switch launcher sections at any time to return to the same draft.

1. In **Setup**, drop a mod folder or archive. A single mod goes into **Always installed**. Dropping several mods together creates choices. Check the install target, runtime folder, author and version. Open the sections below to add artwork, requirements and platform instructions.
2. Choose **Always installed** to edit shared files. Use **Add page** to create option groups and choose how many items players can select. A choice can depend on an earlier page or plugin state. Open its source settings to edit the destination, exclusions and priority. Use **+** beside the active download for separately distributed components.
3. **Save** or **Ctrl+S** writes a `.fomodproj` file referencing your sources. Keep those files in place. **Ctrl+Shift+S** saves a new copy. If a project changed in another editor, reopen it or save under a new name.
4. **Validate** checks the current download. Under **Review & export**, choose a platform to see install paths. **Try installer** simulates player selections and plugin states locally. It leaves the game alone.
5. Choose ZIP, 7z or RAR. **Export** creates a new archive ending in `_FOMOD`. **Export all** creates a new folder of installers. **Review installer in Sync** opens the installation wizard for a final check.

Drop a saved project to resume editing. To import an existing installer, use **Project → Import installer** or drop its archive. Use **Cancel** to stop a slow scan or preview. Saving and exporting finish separately from those read operations.

**Quick Build** offers a shorter workflow. Save there and choose **Edit in FOMOD Builder** to continue. The same workspace keeps your draft open while you search for project details or check for updates.

### Metadata and requirements

In **Setup**, select **Pull info**, or choose **Metadata** in the outline. Paste a public mod or repository link. Nexus Mods and GitHub also support name searches. For CurseForge, enter the public mod URL or its numeric project ID. Sync uses CFWidget for this public catalogue lookup. Personal API keys are not required. Use **Use link offline** to keep a canonical URL when a listing is unavailable.

Review the individual fields and select **Apply selected fields**. Existing descriptions and author names are preserved unless selected. The project website identifies the provider for Dragonwilds `ID.txt` generation. Use **Add requirement** instead to attach a dependency. Updating a requirement preserves its plugin checks and notes. Only **Include thumbnail** fetches an image. Save the project to keep your changes.

### Updates

**Updates** shows the Sync version and bundled Builder engine version. **Check for updates** reads the selected public GitHub release history, including critical notices and package sizes. Automatic checks are off by default and can run once when the editor first opens in a session. Choose **Dragonwilds: Sync** for the integrated editor. The standalone Builder ZIP is an optional download for a separate installation.

Sync checks the published size and SHA-256 digest before saving to `downloads/builder-updates` under the configured staging folder. **Show in folder** locates the verified package. Downloads are never executed automatically. An existing file with a different checksum is preserved.

**Project** also includes the example workspace, recent files, and a shortcut for the saved project. With **Game root** selected, expand **Installation paths & platforms** to import or export launcher profiles or use the bundled store preset.

The Windows build compiles the project-owned sources in `src-tauri/tools/editor` with .NET Framework 4.8 and embeds the editor in the launcher. Recent paths and update preferences stay local to the launcher. The embedded editor updates with Sync. Every Jonesing4Space runtime mod root must include the approved notice. Keep third-party notices with their original content.

## Read serialization failures

**Help Center** opens on **Crashes & Dumps**. Active logs have separate tabs. Open **UE4SS** or **RuneSchema** for the selected game or server, or choose **Link mod log** to add a named tab for a file or folder. A folder follows its newest text log. Unlinking leaves the files in place.

Sync detects the primary log for each deployed UE4SS or RuneSchema mod when Help Center opens, on **Rescan** and every 15 seconds while visible. It checks the mod folder and common log subfolders. A managed junction must match the current deployment record. Previous logs and backups are skipped. Each tab uses the name from ID.txt when available. Use **Hide tab** to remove a suggestion or **Link mod log** to restore hidden tabs, disable automatic detection or link another file yourself.

The visible log checks for changes every second and displays the latest 128 KB. Pause, filter or scroll up to inspect lines. **Save snapshot** copies the current file, including lines outside the displayed tail or filter, into **Crashes & Dumps** and **Saved**. Later changes to the live log leave the snapshot intact.

**UE4SS → Live console** follows UE4SS.log without a companion. **Native console** brings forward an existing UE4SS window for the selected Windows client. If the GUI isn't open, check GuiConsoleEnabled and ToggleGuiKey under UE4SS settings.

To send commands from Sync, close the game, enable or update the companion under **Settings → Game Integration**, then launch and enter a world. Enter a single local Unreal console command such as `stat fps` and press Enter. Up and Down recall recent commands until you leave the console. The companion reports dispatch to Unreal. Game builds and mods decide which commands have an effect and where output appears. Sync does not run shell commands or provide a remote console.

Open the settings subtab for either loader. Managed profile edits apply on the next deployment. **As installed** edits the installed configuration directly. Close the game or server before saving installed files. **Helpy settings** appears under **RuneSchema** when Helpy is installed and edits Helpy's own INI or JSONC settings. Save your changes before leaving Help Center.

Leave Sync open to capture new client or server crashes. Under **Help Center → Saved**, choose the matching ZIP and select **Export ZIP**. The analysis lists which loader logs were captured. Review the raw files for private information before sharing. Deleting a ZIP does not delete the original crash folder.

Mod authors can drop an exported ZIP anywhere in **Help Center** or open it with **Inspect File**. Sync reruns the analysis using the enclosed crash files. Review the sender's mod list and supporting evidence. The original ZIP and local game remain unchanged.

Use **Help Center → Paste error** to analyze a copied Unreal crash message locally, or choose **Inspect File** to open a log or crash report. Pasted messages are held in memory. Check the details before sharing a copied report.

Help Center extracts the package, object, class, engine file and line, package ID and byte counts when Unreal reports them in an ObjectSerializationError with a serial size mismatch. Expand **Package details and original error** for the full message. Help Center compares saved reports against their available profile snapshot and pasted reports against the selected profile. It lists all equally strong matches and explains the evidence for each. The engine source path shows where Unreal detected the mismatch. A fingerprint match alone cannot establish what caused the failure.

## Build a save manifest

1. Open **Mod Author → Save Manifest** and drop one mod folder or ZIP. When dropping a ZIP elsewhere, choose **Generate save manifest**. Sync reads metadata in place. It does not run any of the mod’s code.
2. Check the mod ID, name and version. A supplied ID.txt or existing manifest locks the ID. Select one installable module if an archive contains multiple IDs.
3. Sync checks up to 128 recent local files, including linked servers. It compares supported save fields against typed definitions, existing manifests and recorded owners. Vanilla IDs are excluded. Unused definitions do not qualify. World evidence covers indexed building pieces.
4. For a script-generated ID, save a test character or world before using the feature. Test just that mod, save again, then use **Choose a test save** to select the after file. Select **Compare with before** and pick the earlier copy of the same save. Differences can also come from normal gameplay or other mods. Review all new and shared IDs manually.
5. Select the IDs your mod owns. **Export JSON** writes a new `dragonwilds-sync.json` in the folder you choose. Add it beside ID.txt or at the root of the distribution ZIP. If a manifest already exists, use a new output folder and compare the lists. A scan only covers features exercised in the supplied saves.
6. Test the package with **Saves & Worlds → Clean Save → Import mod IDs**. See the [author guide](mod-author/README.md) for supported fields and the [v1 schema](mod-author/dragonwilds-sync.schema.json).

## Host

Sync opens the original Windows registry.sqlite read-only and links local installations by folder. It checks the configured profiles location, RSDW/Profiles and RSDW-Server-Profiles, including the Dragonwilds Server/steamcmd/steamapps/common layout on fixed drives. Use **Link folder** to find a custom server, profiles root or original Sync data folder. **Find profiles** checks again. Missing binaries and ambiguous shared installations are skipped. If multiple legacy entries share one install, only the active one can be linked from that registry.

Choose a profile to inspect installed UE4SS, RuneSchema and PAK entries. A launch uses that server’s executable and working directory. Linked installs keep their own mods and configuration. Existing game or admin passwords are not imported. File sharing starts disabled for inherited profiles. **Unlink** removes the association and leaves files in place.

For a new server, choose **Install server**. Sync creates a four-player profile with separate ports and storage, then runs SteamCMD. Keep the launcher open. Follow the console and retry from the same profile after an interruption. The server stays stopped with remote administration and file sharing off. Choose **Start** when ready. For a custom folder, player limit or profile, use **Custom setup**.

Stop the server before editing **Host → Settings**. The limit goes into Game.ini. The game name, owner, access policy, and world selection go into DedicatedServer.ini. Extra gameplay controls depend on the keys present in that server's configuration. To change world type, choose a recognized save or import a world. The launcher selects a separate copy and leaves the original intact. Custom retains the world's stored rules.

## Install a download on a server

In the install review for a Nexus, CurseForge or local download, select **Install destination** and choose a stopped server. Enable **Launch with mods** in that profile's Host settings if necessary. Optionally choose **Also stage for** to add a separate copy to the selected client profile. Deploy the client copy as usual. The server receives its own files immediately. This does not publish them to other players.

Client-only and WinGDK downloads are blocked on servers. Use separate UE4SS builds for server and client. The server installer adds new files and retains unrelated loader entries. It refuses to replace an existing folder or conflicted file. Install required frameworks first and confirm server compatibility with the author.

## Clean World

Choose **Saves & Worlds → Clean World**. Preview before exporting a separate .sav outside your live saves. Keep the original. Use a disposable copy to test gameplay and dependent mods.

- **Repair world** removes dangling building links and corrects supported building manager record lengths.
- **Remove pieces** filters by number, persistence ID, coordinates or a locally registered building owner. Select individual rows or select all filtered matches. Update the preview to see affected links and matching objects.
- **Clear buildings** removes the indexed building pieces and their matched placed objects. Independent mod state can remain. A removed container may lose its contents.
- **Reset world** takes the original header and replaces game state and levels with those of a separate, newly created empty world. Use the same map, difficulty and game build. Create the template in game before using reset.

World editing supports recognized SAVE building layouts, including supported Game Pass zlib wrappers. It exports a standalone file and never writes a cloud container. GVAS and unsupported structures are skipped. Structural verification cannot establish that every mod reference will load in game.
