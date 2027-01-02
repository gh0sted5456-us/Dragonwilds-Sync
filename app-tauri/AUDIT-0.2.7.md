# Windows audit · Dragonwilds: Sync 0.2.7

## Measured on this PC

| Check | 0.2.6 | 0.2.7 |
| --- | ---: | ---: |
| Initial JS, minified bytes | 900,859 | 578,724 |
| Launcher shell, median | 27 ms | 25 ms |
| Profile name visible, median | 90 ms | 74 ms |

Each timing uses five warm WebView2 reloads in the packaged app with disposable launcher data and the intro skipped. The five profile times for 0.2.7 were 81, 70, 74, 67 and 81 ms. Eight switches between test profiles took 5–8 ms. These short samples do not establish cold startup time, game launch time, deployment performance or behavior with a large personal library. The initial JS still exceeds Vite's 500 kB warning threshold.

## What changed

- The launcher loads secondary panels on demand and keeps the FOMOD editor available after its first use. The staged load order can appear while the startup scan checks for unmanaged files.
- Profile edits refresh the profile and conflicts without repeating server discovery or the full game directory scan. Profile selection waits for the corresponding load order.
- Settings open categories on demand, retain drafts across categories and use the same save action for typed and browsed game paths. Saves reports scan progress and errors.
- Setup uses the splash artwork, Segoe UI, native Windows caption controls, a dark wizard and gold primary buttons. The theme requests a dark system title bar on supported Windows versions. High contrast bypasses the native theme plug-in. System dialogs and window controls remain Windows-managed.
- Setup suggests regional guidance from the local Windows region. No location service is needed. The seven notices are informational. Regulator links were not independently verified during this run.

## Verification

- The Windows x64 release and NSIS package built successfully. TypeScript passed. Nine JavaScript and 162 Rust tests passed. Four Rust tests were ignored and the private capture test was excluded.
- The minimum 860 × 540 viewport had no horizontal overflow in Profiles, Settings, Saves, Captures, Join, Help or About, or in the ten Settings categories. Draft retention, the Home drawer, and the region selector passed.
- FOMOD Builder opened with a local browser tab attached. Open, save, navigation, export and installer recognition passed.
- The real wizard was checked through welcome, region changes, optional integration, upgrade and Back. The remaining pages were previewed with a dummy install section, with the updater and WebView2 install steps omitted.
- Checked the embedded UE4SS archive hashes and the companion ownership notice against their project copies.
- Out of scope for these checks were a real install or uninstall, live provider credentials, game and server launches, recording, LAN transfers and high-contrast or multi-DPI hardware testing.

## Repeating the checks

Use the project's Windows x64 build environment with Visual Studio C++ x86 and x64 tools, the Windows SDK and WebView2. This run used Node 24.19.0, Rust 1.98.1 and NSIS 3.13. Set TEMP, TMP, CARGO_TARGET_DIR and package caches to the project build area before building. Run `npm run tauri build -- --bundles nsis -- --locked`. The pre-bundle script compiles the theme for the x86 wizard. To refresh the checked-in bitmaps from the launcher assets, run `node scripts/installer-art.cjs` with Playwright and Edge available.

Close Sync and set PLAYWRIGHT_MODULE to the Playwright module path if it is outside the project. Run `node scripts/test-docked-builder.cjs --launcher` and then `node scripts/test-docked-builder.cjs` from app-tauri. The test process uses its own temporary profile.
