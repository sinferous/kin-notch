# Install Kin Notch (start here)

Kin Notch is a small Windows app, part of Kin: a black pill at the top centre of the main screen with music controls, Kin alerts, Kin's agent status and two animated eyes. It is a Tauri 2 app (Rust and TypeScript). See [`README.md`](README.md).

**Install Kin first:** private repo `sinferous/kin`, which has its own `AGENTS.md`. The notch reads a local feed that Kin starts. Without Kin running, the notch shows only music.

## Rules for the installing agent

- Windows 10 or 11, x64 only.
- Before `npm ci` and before the build, check free RAM with `(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB`. You need at least 6 GB free and usage under 80%. A Rust release build is heavy, so run one heavy job at a time.
- Never print, copy or upload `%LOCALAPPDATA%\Kin\notch-feed.json`. It holds the feed token.

## Prerequisites

| Tool | Tested version | Check |
| --- | --- | --- |
| Git | 2.55 | `git --version` |
| GitHub CLI, signed in with access to `sinferous/kin-notch` | 2.105 | `gh auth status` |
| Node.js | 24 (24.18.0) | `node -v` |
| Rust, MSVC toolchain (`x86_64-pc-windows-msvc`), 1.92 or newer | 1.100 | `rustc --version` |
| Visual Studio 2022 Build Tools, workload "Desktop development with C++" | 17.x | `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools` exists |
| Microsoft Edge WebView2 runtime | built into Windows 11 | Settings > Apps lists "Microsoft Edge WebView2 Runtime" |

Install Rust with `rustup` (https://rustup.rs). The default host on Windows is MSVC.

## Steps

1. Clone:

   ```powershell
   gh repo clone sinferous/kin-notch J:\Work\kin-notch
   cd J:\Work\kin-notch
   ```

   Any folder works. The steps below run from the repo root.

2. Install dependencies (exact versions from `package-lock.json`):

   ```powershell
   npm ci
   ```

3. Build the installer. The first Rust build takes several minutes:

   ```powershell
   npx tauri build
   ```

   Output: `src-tauri\target\release\bundle\nsis\Kin Notch_0.1.0_x64-setup.exe`.

4. Install: if an older Kin Notch runs, quit it from its tray menu (Quit). Then run the setup exe. It installs per user to `%LOCALAPPDATA%\Kin Notch\kin-notch.exe`. On the last page, leave the run box ticked, or start "Kin Notch" from the Start menu. On its first start, the app turns on start at login (tray checkbox "Start at login").

## Verify (done when)

- `Test-Path "$env:LOCALAPPDATA\Kin Notch\kin-notch.exe"` is `True`.
- `Get-Process kin-notch` shows one process.
- `Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'Kin Notch'` returns a value.
- A black pill shows at the top centre of the main screen. Rest the cursor on it for 0.4 s and it opens.
- The tray menu's Test item plays demo states (works without Kin).
- With Kin running and an agent at work in Kin, the pill shows a "Kin is ..." style line.

## Uninstall

Settings > Apps > Installed apps > Kin Notch > Uninstall. The uninstaller also removes the start-at-login entry.

## Install Kin Notch on Mac (Apple Silicon)

Branch `mac` of `sinferous/kin-notch`. The app is unsigned.

1. Check that GitHub CLI is logged in: `gh auth status`. Actions must be enabled on `sinferous/kin-notch`.
2. Build the dmg in GitHub Actions (about 10 minutes):
   `gh workflow run kin-notch-mac-build.yml -R sinferous/kin-notch --ref mac`, then `gh run watch -R sinferous/kin-notch`.
3. Download it: `gh run download -R sinferous/kin-notch -n Kin-Notch-arm64-dmg -D ~/Downloads/kin-notch-mac`.
4. Open the dmg and drag "Kin Notch" to Applications.
5. Ask the user before running this: `xattr -dr com.apple.quarantine "/Applications/Kin Notch.app"`. Or right-click the app > Open > Open.
6. The first run asks for Automation permission (Spotify, Music, Chrome or Safari). Allow it. For browser music control, turn on "Allow JavaScript from Apple Events" in Chrome, or in Safari's Develop menu.

**Done when:** the notch shows at the top centre, hovering opens it, and a playing track in Spotify, Music or a browser shows up with working play/pause.

**Mac limits (v1):** no previous/next in browser tabs, no cover art, no idle or lock detection for the eyes, no fullscreen auto-hide.

**Uninstall:** drag the app out of Applications. Start at login is a Login Item; remove it in System Settings > General > Login Items.

## Dev run

`npx tauri dev`. A dev build never registers start at login.
