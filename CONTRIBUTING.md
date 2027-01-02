# Contributing to Dragonwilds: Sync

The current launcher is in `app-tauri` on `main`. Use Node.js 24, npm, stable Rust, and the [Windows build prerequisites](README.md#build-from-source).

Run the following commands from `app-tauri` before submitting changes.

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

Use disposable profiles and synthetic saves for UI tests. Check both desktop and handheld layouts. Confirm that recovery operations affect only the intended files and preserve the user’s data. Do not publish API keys, credentials, player data, local databases, installers, or cache directories in the source tree.

## Releases

Keep the package and lockfile versions in sync across npm, Cargo, and Tauri. The Tauri build workflow tests and packages Windows and Linux artifacts. Publish the verified Windows x64 portable executable and installer together with SHA-256 checksums under a new version tag.

Preserve loader checksums, project licenses, third-party notices, and the exact copy of the project-owned notice at the companion mod root.
