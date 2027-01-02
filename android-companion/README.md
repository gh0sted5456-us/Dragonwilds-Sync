# Dragonwilds: Sync — Android Companion App

Native Android companion APK for **Dragonwilds: Sync** (paired over Wi-Fi LAN or Tailscale).

## Capabilities
- **QR Code + 6-Digit PIN Pairing** with optional opt-in copy of Nexus Mods, CurseForge, and GitHub API keys into Android's hardware-backed Keystore (`EncryptedSharedPreferences`).
- **Native Android Share Sheet (`ACTION_SEND`)**: Download a `.zip`, `.7z`, or `.rar` mod on your phone (or open a Nexus/CurseForge/GitHub link) and tap **Share → Dragonwilds: Sync** to push it straight into your PC's Sync installer.
- **Live PC Load Order & Framework Status**: View your active storefront, profile, enabled mods, Core Frameworks (`UE4SS`, `RuneSchema`, `Settings Menu`), and `RSSaves`.
- **Direct Discussion & Bug Replies**: Read and reply to Nexus Mods Bug Reports (plus status updates) and GitHub Issues straight from your phone.

## Building & Downloading
- **Prebuilt APK**: Automatically built by `.github/workflows/build-android-apk.yml` and attached to GitHub Releases (`Dragonwilds-Sync-Android-Companion.apk`).
- **Local Build**: Open `android-companion/` in Android Studio (JDK 17, Android SDK 35) or run `gradle assembleRelease`.
