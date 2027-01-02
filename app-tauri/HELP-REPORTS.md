# Reading a Sync report

Drop a `.syncreport` anywhere in Dragonwilds: Sync or use **Help Center → Inspect file**. For an older Sync crash ZIP, use Inspect file or drop it inside Help Center. A game installation and API keys are optional for viewing a report.

## Review a problem

1. Read the headline and the first failure in the crash context. A mod being loaded near a crash is not proof it caused the crash.
2. In **Log evidence**, choose a source or keep all sources visible. Search for a mod name, package path or error code. Select a highlight category and turn on **Show surrounding lines** for the two lines before and after each match in that source.
3. Check the timestamps and match them to the affected session. Line numbers start at the beginning of the displayed excerpt. In a large log, use the original archive for earlier lines. An entry can match more than one category.
4. **High ping** flags explicit ping, RTT or latency measurements above 150 ms. A timeout or authentication failure can occur at normal latency. Check **Network errors** as well.

## Check the session

Open **Help Center → Game log** to follow the player's RSDragonwilds log in local AppData or the server's log in its installation under `RSDragonwilds/Saved/Logs`. Choose the correct installation before checking timestamps.

For Game Pass, **Settings → Launch & HUD → Request Game Pass logs on launch** is on by default. Sync passes `-log` and `-abslog` through the Xbox launch helper. **Save Game Pass logging shortcut** creates a Windows shortcut for the installed files and skips profile deployment. Windows app activation without the helper cannot pass these flags. A game build may ignore them. Check for new lines after launch.

- **Runtime mod evidence** summarizes UE4SS and RuneSchema activity. Expand a mod to inspect the log line. **Active** means the loader recorded a successful load or mount. **Unconfirmed** includes startup attempts and diagnostic events. **Inactive** includes failures, stops and disabled mods. A configured profile alone cannot establish which mods ran.
- **Incident analysis** shows the faulting thread, instruction, module and offset when the dump contains them. For a stall, check for a timeout or hang marker and compare thread samples across dumps. A single sample cannot prove a deadlock.
- Compare the named mod, package or file with the source lines. Similar names can refer to different mods. Similar incidents use local report history and stay on this computer.

## Choose how much to share

- **Export lines** on a live tab saves the displayed text after filters. Pause first to keep it steady. The live monitor reads the latest 128 KiB. Export lines on the evidence viewer saves the displayed page, including the context you chose to show.
- **Save snapshot** makes a local copy of the entire source. Select that entry in **Crashes & Dumps** and choose **Export report** to send the saved log, up to 64 MiB. On the EOS tab, the selected source can be the full game log. Use Export lines to send only the filtered EOS entries.
- **Export report** on a crash can include raw logs, the Unreal crash context, a memory dump and a mod list. Keep Sync open while playing or hosting to capture matching runtime logs. Missing or out-of-session files may be unavailable. Sync does not substitute the current live logs when exporting an old crash.

Review the contents before sharing. Reports are ordinary ZIP archives. Anyone with a copy can read them. Paths, identifiers, network addresses, tokens, private messages or memory contents may be present. A redacted summary does not redact the original evidence. Exporting saves a local file. Sending a report or requesting an online AI review is a separate action.

## Inside the file

A ZIP reader can inspect a copy with the extension changed to `.zip`. Sync writes `Analysis.json` for structured context and `Analysis.txt` for a human-readable summary. New captures include a `syncReport` object in the JSON with version 1 and a kind of `crash` or `log`. Older captures can lack this object.

- Crash reports contain an Unreal context or minidump under `Crash/` and may contain game logs. Matching runtime snapshots have the incident name followed by `-UE4SS.log`, `-RuneSchema.log`, `-RuneSchemaEvents.log`, `-RSDragonwilds.log` or `-EOS.log`. EOS uses the selected installation's Eos.log when available. Otherwise Sync extracts EOS lines from the end of the same installation's game log.
- Standalone log reports contain `Runtime.log`. The label in the JSON identifies the source. The file may be just an excerpt.
- Sync reanalyzes shared evidence locally. Sender-provided paths and actions are not used to modify the recipient's installation. Do not run files from an unfamiliar archive.
