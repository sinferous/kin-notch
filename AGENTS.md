# Install Kin Notch (start here)

Kin Notch is a small app for Windows and for Macs with Apple Silicon, part of Kin: a black pill at the top centre of the main screen with music controls, Kin alerts, Kin's agent status, the voice states and two animated eyes. It is a Tauri 2 app (Rust and TypeScript). See [`README.md`](README.md).

- On a **Mac**, one script installs or updates Kin and Kin Notch. Follow "Install or update on a Mac" in https://raw.githubusercontent.com/sinferous/kin/main/AGENTS.md. It builds nothing.
- On **Windows**, follow the steps below. Install Kin first (repo `sinferous/kin`, which has its own `AGENTS.md`). Without Kin running, the notch shows only music.

**Mac limits:** no previous or next in browser tabs, no cover art, no idle or lock detection for the eyes, and the notch does not hide for fullscreen apps.

**To make a new Mac release** (owner only): `gh workflow run kin-notch-mac-build.yml -R sinferous/kin-notch`. The run builds, installs and checks the notch on a GitHub Mac. Then publish the two files of the artifact `Kin-Notch-arm64-dmg` in a release that is not a pre-release: the script always takes the latest one.

# Install on Windows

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

## Dev run

`npx tauri dev`. A dev build never registers start at login.
