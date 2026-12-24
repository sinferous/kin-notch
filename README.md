# Kin Notch

> **To install:** follow [`AGENTS.md`](AGENTS.md). On a Mac, one script installs Kin and Kin Notch. On Windows, install Kin first (repo `sinferous/kin`).

A small app for Windows and Apple Silicon Macs, part of Kin: a black pill at the top centre of the main screen. It morphs with spring motion and shows:

- **Music:** title, artist, cover, previous / play-pause / next (Windows media sessions).
- **Kin alerts:** reminders and meetings from Kin, a click opens them in Kin.
- **Kin agent status:** "Kin is brewing…" style line while Kin works, "Kin is waiting for you", "Kin finished".
- **Eyes:** follow the cursor, blink, sleep when idle or locked, look around when bored, and do small random moves while Kin works.

## Behaviour

- Clicks pass through to the window behind it. Rest the cursor on the pill for 0.4 s to open it.
- Hides while a fullscreen app runs on the main screen (video, game, presentation), and comes back after.
- Tray menu: Hide / Show notch, Start at login, Test (demo triggers), Test eyes, Quit.

## Build and install

Needs Node, Rust and the Tauri 2 prerequisites for Windows.

```
npm install
npx tauri build
```

The installer is `src-tauri\target\release\bundle\nsis\Kin Notch_0.1.0_x64-setup.exe`. It installs per user to `%LOCALAPPDATA%\Kin Notch`. Start at login is on by default; uninstall removes the login entry.

Dev run: `npx tauri dev`. A dev build never registers start at login.

## Kin link

Kin runs a local feed (`127.0.0.1`, new token each start, file `%LOCALAPPDATA%\Kin\notch-feed.json`). The notch reads it and does nothing when Kin is not running. Never copy that file or its token anywhere.

## Layout

- `src/` page: `main.ts` (states, Kin lines), `eyes.ts`, `music.ts`, `geometry.ts`, `spring.ts`, `style.css`
- `src-tauri/src/`: `hit.rs` (click-through, cursor, idle and lock), `media.rs`, `feed.rs`, `fullscreen.rs`, `login.rs`, `main.rs` (window, tray)
- `src-tauri/nsis/hooks.nsh`: uninstall hook

## Testing

Test runs use a debug port only through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (`--remote-debugging-port=9229`); the tray Test menu drives the states without Kin.
