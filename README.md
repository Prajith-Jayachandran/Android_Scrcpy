# Aether Mirror

High-performance, ultra-low-latency pure-web Android screen mirroring and multi-device workstation.

---

## 📋 System Requirements

* **Operating System**: Linux (x86_64), macOS (Intel / Apple Silicon), or Windows 10/11.
* **Browser**: Any modern browser supporting WebCodecs (Google Chrome, Microsoft Edge, Brave, Chromium).
* **Node.js**: Use Node 22 LTS with the same version for build and launch.
* **HTTPS**: A trusted certificate for 127.0.0.1. See setup below.
* **Android Device**: Android 5.0+ with USB Debugging enabled.

---

## 📱 Preparing Your Android Device

1. **Enable Developer Options**:
   - Go to **Settings** → **About Phone** → Tap **Build Number** 7 times until you see *"You are now a developer!"*.
2. **Enable USB Debugging**:
   - Go to **Settings** → **System** / **Developer Options** → Toggle **USB Debugging** ON.
3. **Connect & Authorize**:
   - Connect your phone to your computer via USB.
   - When prompted on your phone screen, check **"Always allow from this computer"** and tap **Allow**.

---

## ⚡ Installation & Setup

### 1. Clone the Repository
```bash
git clone https://github.com/Prajith-Jayachandran/Android_Scrcpy.git
cd Android_Scrcpy
```

### 2. Set up HTTPS once

Secure Mode is always on. If you have a certificate trusted by your browser with IP SAN `127.0.0.1`, set `AETHER_CERT` and `AETHER_KEY` to the PEM paths. Restrict the key file to its owner. Otherwise, on a personal development machine you can use [mkcert](https://github.com/FiloSottile/mkcert). Installing a local CA changes the machine's trust settings. Only do so if appropriate for your machine. Protect its root key.

```bash
mkcert -install
npm run setup:tls
```

If `mkcert` is unavailable, setup falls back to an OpenSSL loopback certificate. The channel remains encrypted, but the browser may require a one-time trust action for `~/.aether-mirror/localhost.pem`; using mkcert is preferred because it provides normal browser trust without bypassing certificate validation.

The helper issues a leaf certificate under `~/.aether-mirror`. It does not install a root. Do not bypass certificate warnings. The service fails closed without a certificate and key.

### 3. Run the Unified Installer
```bash
chmod +x install.sh
./install.sh --keep-source
```

The installer automatically verifies platform tools, installs dependencies, builds the production application, and creates native desktop shortcuts for your operating system.

### Integrity testing

Run `./test.sh` to show live progress while it executes `test_suite.py`, every test under `tests/`, and the TypeScript check. Use `./test.sh --live` for read-only checks against a running HTTPS server, or `./test.sh --build` to include the production build and signing step.

If the desktop app does not open, run `aether-mirror` from a terminal. The launcher creates missing Secure Mode certificates, starts the local HTTPS server, and opens the browser only after `/secure/status` is ready. On the first run, create the owner username and password; future launches use those credentials. With the OpenSSL fallback, trust `~/.aether-mirror/localhost.pem` once in the browser; installing mkcert avoids that browser warning.

---

## First login

For a source checkout use `npm ci`, `npm run build` and `npm start` after HTTPS setup. For a desktop installation use the launcher. Visit [Aether Mirror](https://127.0.0.1:3000). The first launch creates the owner username and a unique password of at least 12 characters. Password records include a salted SHA-512 digest and the stronger Argon2id verifier; plaintext credentials are never stored.

Start only the phones you want to share. PC audio starts off. Use **Lock for privacy** to close the entire session before a private call. You will need your password to reopen it. Automatic lock occurs after 15 minutes of inactivity and after eight hours regardless of activity.

The old HTTP browser storage is separate. Export old macros before switching if you need them. Review [security controls and migration limits](SECURITY.md) and the [ten-feature automation plan](AUTOMATION_PLAN.md).

## Touch controls and macros

Start the mirror, unlock the phone manually and use **Check app** to inspect the foreground window. **Wake** sends an Android wake key and reports any ADB error. On Xiaomi devices reporting an input permission denial, check **USB debugging (Security settings)** in Developer options and reboot. See the [scrcpy FAQ](https://github.com/Genymobile/scrcpy/blob/v3.1/FAQ.md).

For optional native live gestures, stop the mirror, select **Native live touch**, then start again. Native socket delivery does not verify that Android accepted an event. Keys, recording and replay still use ADB. Switching modes cannot grant missing Android permissions.

1. Use **My macros** to save named versions and load earlier recordings. Export creates a plaintext copy. Old coordinate-only recordings lack app identity and require re-recording.
2. Record on the selected device. When opening an app from Home, wait for the app to appear before stopping. Confirm the launch step in the timeline. Use **+ Launch** to specify a package explicitly or **+ Wait app** to wait for one.
3. Replay in the same orientation. For workflows recorded inside an app, open the same screen first. Package and activity checks cannot distinguish every page within one activity. Add a Vision or Diff step before important actions.
4. If paused, review the error and current screen before retrying. An input timeout may mean the command already ran. Keep the phone awake for long delays.
5. Macro Sync All targets streaming phones. Vision and Diff checks and conditional branches require single-device playback.

Run `python3 test_suite.py` after installing dependencies to include the TypeScript regression tests. The default suite does not operate connected phones.

## 🚀 Launching Aether Mirror

### 🐧 Linux
* **App Launcher**: Search for **"Aether Mirror"** in your application launcher or dock.
* **Terminal**: Run `aether-mirror` from any shell.
* **Direct**: Run `~/.local/share/aether-mirror/start.sh`.

### 🍎 macOS
* **Spotlight / Launchpad**: Press `Cmd + Space` and search for **"Aether Mirror"**, or open it from Launchpad.
* **Terminal**: Run `aether-mirror`.
* **Direct**: Open `~/Applications/Aether Mirror.app`.

### 🪟 Windows
* **Desktop Shortcut**: Double-click **`Aether Mirror.lnk`** on your Desktop.
* **Start Menu**: Search for **"Aether Mirror"** in the Windows Start Menu.
* **Batch Launcher**: Double-click `%LOCALAPPDATA%\AetherMirror\start.bat`.

---

## 🗑️ Uninstallation

* **Linux**:
  ```bash
  ~/.local/share/aether-mirror/uninstallation.sh
  ```
* **macOS**:
  ```bash
  ~/Applications/Aether\ Mirror.app/Contents/Resources/app/uninstallation.sh
  ```
* **Windows**:
  Run `%LOCALAPPDATA%\AetherMirror\uninstallation.bat` or run `uninstallation.sh` in Git Bash.

---

## 📄 License & Proprietary Notice

**Copyright © 2026 Prajith. All Rights Reserved.**

This software is **Proprietary and Confidential**. Unauthorized copying, distribution, modification, reverse engineering, decompilation, public recreation, or commercial exploitation of this codebase or its underlying concepts is strictly prohibited without explicit prior written permission from the author.
