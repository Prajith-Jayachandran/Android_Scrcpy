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

For a source checkout use `npm ci`, `npm run build` and `npm start` after HTTPS setup. For a desktop installation use the launcher. Visit [Aether Mirror](https://127.0.0.1:3000). The first launch creates the owner username and a unique password of at least 12 characters. Both modes require owner login. The account stores a salted Argon2id-derived HMAC verifier bound to the username. Legacy records migrate after successful login, preserving the vault key.

Start only the phones you want to share. PC audio starts off. Use **Lock for privacy** to close the entire session before a private call. You will need your password to reopen it. Automatic lock occurs after 15 minutes of inactivity and after eight hours regardless of activity.

The old HTTP browser storage is separate. Export old macros before switching if you need them. Review [security controls and migration limits](SECURITY.md) and the [ten-feature automation plan](AUTOMATION_PLAN.md).

## Touch controls and macros

Start the mirror, unlock the phone manually and use **Check app** to inspect the foreground window. **Wake** sends an Android wake key and reports any ADB error. On Xiaomi devices reporting an input permission denial, check **USB debugging (Security settings)** in Developer options and reboot. See the [scrcpy FAQ](https://github.com/Genymobile/scrcpy/blob/v3.1/FAQ.md).

For native live gestures, **Native live touch** is enabled by default in both Wired (USB `scrcpy` control socket) and Wireless (Aether Companion Accessibility) modes. You can toggle it before starting a stream if needed. Native socket delivery does not verify that Android accepted an event; keys, recording and replay still use ADB in Wired mode. Switching modes cannot grant missing Android permissions.

1. Use **My macros** to save named AI-generated workflows and load earlier versions. Export creates a plaintext copy.
2. Manual recording has been replaced by **AI / MCP Dynamic Workflows**: connect an AI client via MCP to inspect the live screen, run dynamic ADB/UI commands (`ai_goal`, `adb_action`), or push validated workflows (`create_macro_workflow`) with a **30-second pre-playback countdown** (with **Run Now** / **Cancel** controls).
3. Replay in the same orientation. Add a Vision or Diff step before important actions.
4. If paused, review the error and current screen before retrying. An input timeout may mean the command already ran. Keep the phone awake for long delays.
5. Macro Sync All targets streaming phones. Vision and Diff checks and conditional branches require single-device playback.

### 📶 Dual-Transport Mirroring (Wired USB + Wireless Wi-Fi / Hotspot)

Aether Mirror supports **both** transports side-by-side. Immediately after signing in, a **Choose Connection Mode** popup lets you select your preferred mode, and you can switch anytime using the **Connection Mode** dropdown in the sidebar:
- **Wired (USB):** Full ADB + `scrcpy-server.jar` pipeline with **Start Mirror / Stop Stream**, **Native live touch**, `adb_run`, root inspection, and APK/media sideloading.
- **Wireless (Wi-Fi / Mobile Hotspot — No Developer Options Needed):** Uses the **Aether Companion** Android app (`android-companion/`) over TLS 1.3 (`port 3443`) with `MediaProjection` (full physical screen dimensions via `WindowMetrics`/`getRealMetrics`), low-latency zero-B-frame `MediaCodec` H.264 with automatic encoder profile fallbacks, `AudioPlaybackCapture`, and `AccessibilityService`—no USB cable or Wireless Debugging toggle required. Click **Pair QR**, scan the QR code, and grant screen capture; streaming starts automatically, and **Disconnect Phone** cleanly removes that device from the active list.

#### Building & Installing the Android Companion APK
> **Note:** The `android-companion/` Kotlin project is included as source (with the Aether Mirror launcher icon and dark glass UI) and can be compiled into an APK on your own machine with **Android Studio** or **Android SDK 34 + Gradle**:
1. Open `/path/to/Android_Scrcpy/android-companion` in **Android Studio** (or run `gradle assembleRelease` / `assembleDebug` with `ANDROID_HOME` configured; release builds sign with `~/.aether-mirror/aether-companion-release.jks` when present).
2. Install `app-release.apk` (or `app-debug.apk`) on your phone.
3. Open **Aether Companion** and enable **Touch Control (Accessibility)** (steps below), then choose **Wireless (Wi-Fi)** in Aether Mirror, click **Pair QR**, and scan the QR code.

#### Enabling Touch Control (Accessibility) Safely on Android 13 / 14 / 15
> **Don't worry about Android's "Restricted setting" warning:** Android 13+ automatically blocks Accessibility toggles for *all* sideloaded APKs (apps not installed from Google Play) as a generic OS precaution—it does **not** mean Aether Companion is malicious. In Aether Companion, `MirrorAccessibilityService` is bound only by Android's `BIND_ACCESSIBILITY_SERVICE`, stays **100% local** between your phone and your own PC over a certificate-pinned TLS 1.3 LAN/Hotspot connection, and only injects taps, swipes, or navigation keys when you click/type in the mirror or trigger a local MCP action.

1. In **Aether Companion**, tap **Enable Touch Control (Accessibility)** (or open **Settings → Accessibility → Downloaded apps**).
2. Tap **Aether Companion** and try turning the toggle **ON**.
   - If Android shows **"Restricted setting — For your security, this setting is currently unavailable"**, tap **OK**.
   - Open **Settings → Apps → App management → Aether Companion** (the **App info** page).
   - Tap the **⋮ (three dots)** in the top-right corner *(note: the three dots appear only after you attempt step 2 first)* and select **Allow restricted settings**, then confirm with your fingerprint or PIN.
3. Return to **Settings → Accessibility → Downloaded apps → Aether Companion**, turn the toggle **ON**, and tap **Allow**.
4. *(Recommended on ColorOS / OPPO / Realme / OnePlus / Xiaomi)* In **App info → Battery usage**, enable **Allow background activity** and allow **Notifications** so the OS does not throttle the wireless stream when you switch apps.

### 🛡️ Root Detection & App Data Allowlist

- **Root Detection**: Connected USB devices automatically display a **Rooted** (`magisk` / `kernelsu` / `su`) or **Non-Rooted** badge.
- **Root App Data Allowlist**: When rooted, you can add specific package names to the **Root App Data Allowlist** in the device panel to permit `/data/data/<pkg>` inspection and deep process/network monitoring.

---

## 🤖 MCP Server & Connecting AI Agents

Aether Mirror includes a built-in **Model Context Protocol (MCP)** server with both **Streamable HTTP** (`https://127.0.0.1:3000/mcp`) and a cross-platform **`stdio` bridge** ([`dist/mcp-bridge.js`](file:///home/prajithj/Android_Scrcpy/server/mcp-bridge.ts)), allowing AI agents to dynamically inspect UI trees, capture screenshots, run capability-aware ADB commands, monitor `logcat`/device health, and inspect allowlisted rooted app data.

### Initial MCP Server Setup (One-Time)
1. Install dependencies, set up local TLS, and build the server + `stdio` bridge:
   ```bash
   npm ci
   npm run setup:tls
   npm run build
   ```
   This generates `dist/mcp-bridge.js` and your local TLS certificate at `~/.aether-mirror/localhost.pem`.
2. Start Aether Mirror (`npm start` or `aether-mirror`), open `https://127.0.0.1:3000`, and sign in to unlock the dashboard.
3. For **every connected USB device**, Aether Mirror issues a unique, randomly generated 256-bit MCP token (10-minute TTL) bound to that `deviceId` and writes it to a private `0600` file (`~/.aether-mirror/mcp-<deviceId>.token`, deleted automatically on lock/exit).
4. [`dist/mcp-bridge.js`](file:///home/prajithj/Android_Scrcpy/server/mcp-bridge.ts) works across **Linux, macOS, Windows**, and **multiple connected devices** with zero config edits:
   - On each tool/resource call, it inspects `deviceId` (or `android://<deviceId>/...`) and automatically selects that device’s rotating token file.
   - To pin an AI client to a single phone, set `"AETHER_MCP_DEVICE": "<deviceId>"` in `env`.
   - You can also use **MCP Token** (copy) and **Reset** (`RotateCcw`) in the dashboard header to immediately invalidate and rotate a device’s token.

### Step 2: Connect Your AI Client

#### 1. OpenAI Codex CLI (`~/.codex/config.toml`)
Use the `stdio` bridge (recommended for CLI agents—no token editing needed on restarts):
```toml
[mcp_servers.aether_mirror]
command = "node"
args = ["/path/to/Android_Scrcpy/dist/mcp-bridge.js"]

[mcp_servers.aether_mirror.env]
AETHER_URL = "https://127.0.0.1:3000"
```
Or connect directly over Streamable HTTP (requires `mkcert -install` so the local cert is trusted):
```toml
[mcp_servers.aether_mirror]
url = "https://127.0.0.1:3000/mcp"
bearer_token_env_var = "AETHER_MCP_TOKEN"
```

#### 2. Google Antigravity (AGY)
Add Aether Mirror to your global Antigravity MCP configuration (`~/.gemini/config/mcp_config.json`):
```json
{
  "mcpServers": {
    "aether-mirror": {
      "command": "node",
      "args": ["/path/to/Android_Scrcpy/dist/mcp-bridge.js"],
      "env": {
        "AETHER_URL": "https://127.0.0.1:3000"
      }
    }
  }
}
```
*(In development mode without `npm run build`, replace `"args"` with `["--import", "tsx", "/path/to/Android_Scrcpy/server/mcp-bridge.ts"]`.)*

#### 3. Claude Desktop & Claude Code
- **Claude Desktop** (`claude_desktop_config.json`) or **Claude Code** (`.mcp.json`):
```json
{
  "mcpServers": {
    "aether-mirror": {
      "command": "node",
      "args": ["/path/to/Android_Scrcpy/dist/mcp-bridge.js"],
      "env": {
        "AETHER_URL": "https://127.0.0.1:3000"
      }
    }
  }
}
```

#### 4. Cursor, Windsurf & Other MCP Clients
- **`stdio` clients**: Configure `command: "node"`, `args: ["/path/to/Android_Scrcpy/dist/mcp-bridge.js"]`, with `AETHER_URL=https://127.0.0.1:3000` (tokens are resolved automatically from `~/.aether-mirror/mcp-<deviceId>.token`).
- **Streamable HTTP clients**: Point to `https://127.0.0.1:3000/mcp` with header `Authorization: Bearer <copied-device-token>`. If the client does not use the OS trust store, point `NODE_EXTRA_CA_CERTS` (or `AETHER_CERT`) to `~/.aether-mirror/localhost.pem`.

### Step 3: Verify & Reload Your AI Client
1. Ensure your JSON config (`~/.gemini/config/mcp_config.json`, `claude_desktop_config.json`, etc.) has **valid JSON syntax with no trailing commas**.
2. Reload or restart your AI client so it spawns `dist/mcp-bridge.js`.
3. Optional quick CLI health check (with Aether Mirror running and unlocked):
   ```bash
   printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"check","version":"1.0"}}}\n{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_devices","arguments":{}}}\n' | node /path/to/Android_Scrcpy/dist/mcp-bridge.js
   ```

### Available MCP Tools & Resources
- **Dynamic Automation**: `list_devices`, `get_capabilities`, `get_context`, `dump_ui_tree`, `screenshot`, `adb_run`, `tap`, `swipe`, `press_key`, `input_text`, `launch_app`, `tap_element`, `wait_for_element`, `create_macro_workflow`, `start_dynamic_session`.
- **Rooted Inspection (Allowlist Required)**: `list_packages`, `inspect_app_data`, `get_app_monitor`.
- **Monitoring Resources**: `android://devices`, `android://{deviceId}/health`, `android://{deviceId}/logcat`, `android://{deviceId}/app/{pkg}/monitor`.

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
