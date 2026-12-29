# Aether Mirror security model

Secure Mode runs locally with one signed-in dashboard. The browser and local Node process are trusted endpoints. The protected network hop is the dashboard connection. The Android capture path uses an authorized USB transport and local ADB forwarding. TLS terminates at the local gateway. Aether Mirror cannot change how a carrier, calling app or remote participant protects a call.

## Controls

| # | Control | Implementation |
| --- | --- | --- |
| 1 | Local access | Bind only to 127.0.0.1, require a loopback peer. |
| 2 | Dashboard encryption | HTTPS only, require a current certificate with IP SAN 127.0.0.1 and a private key. |
| 3 | Encrypted streaming | WSS on the same port, with compression disabled. |
| 4 | Transport policy | TLS 1.3 only. No plaintext fallback. |
| 5 | Request trust | Exact Host and Origin on upgrades and writes. Block framing. Production bootstrap scripts use content hashes. |
| 6 | Owner authentication | One-time local username plus password setup; password is at least 12 characters and no shared default exists. |
| 7 | Password records | Both modes require owner login. The account stores a salted Argon2id-derived HMAC verifier bound to the username. Legacy records migrate after successful login, preserving the vault key. |
| 8 | Session isolation | A single active dashboard, random 256-bit upload bearer and independent WebSocket signing key. No credentials in URLs or browser storage. |
| 9 | Device authorization | Require USB transport metadata, ADB authorization and a signed stream start. Sync All and file transfers only target selected streams. |
| 10 | Stream isolation | Connection-local session map. Check the current stream object and device grant before sending frames. No client-wide broadcasts. |
| 11 | Authenticated encryption | TLS AEAD protects media and commands. AES-256-GCM protects stored browser records. There is no separate media encryption beyond the trusted gateway. |
| 12 | Ephemeral exchange | TLS negotiates X25519. |
| 13 | Key separation | HKDF-SHA-256 separates the password verifier, vault and command keys. Commands use fresh random session material. |
| 14 | Command integrity | HMAC-SHA-256 over the sequence number and exact JSON body. Compare tags in constant time. |
| 15 | Replay protection | Require the next counter for this session. Reject an invalid signed frame and terminate the session. |
| 16 | Storage protection | Non-exportable browser key, random 96-bit IV per write and authenticated record identifiers in IndexedDB. The password-derived key is never persisted. Local profile permissions protect setup, signing and TLS files. |
| 17 | Password protection | Argon2id, 64 MiB, three passes, one lane and a fresh 16-byte salt. Bounded login requests and increasing cooldown. |
| 18 | Expiry and revocation | 15 minutes idle, eight hours absolute. Background polling does not extend access. Lock or disconnect revokes authorization and stops streams. |
| 19 | Media privacy | Start scrcpy with audio off. Explicit sharing restarts capture. Tab changes disable the previous audio route. Manual clipboard paste only. Lock closes PiP, discards an active clip, stops automation and hides the dashboard. OCR resources are local. |
| 20 | Integrity and audit | SHA-256 inventory signed by Ed25519 and checked at production startup. Bounded local events.log records times and event types only. |

## Trust boundaries and operational limits

- The app uses a local username and password. It does not use OS biometrics or passkeys. The browser receives key material over authenticated TLS during login. Protect the machine, browser profile and private keys. An administrator, compromised endpoint, malicious extension or another process with ADB access is outside this model.
- The local signing key is created at build time in the user profile. This verifies selected build files against that key. It cannot protect a compromised builder, the verification loader itself, all dependencies or the OS. For independent release signing, point AETHER_SIGNING_KEY at a private Ed25519 PEM during builds and AETHER_VERIFY_KEY at the separately provisioned public PEM during builds and startup. Keep the private key off distributed systems.
- Use the production launcher. Development mode relaxes the script policy for development tooling. Keep the project dependencies and platform tools updated. On Windows restrict the profile directory ACL to the current account.
- The app records no call audio by default. Sharing audio can expose any playback the device permits. Use **Lock for privacy** before a confidential call. A lock cannot recall files already downloaded, completed actions, or input already submitted to Android. Microphone access is disabled in the dashboard.
- **Wireless Wi-Fi / Hotspot Ingest (`android-companion/`)**: While the dashboard and `/mcp` remain strictly bound to `127.0.0.1`, the optional phone-ingest WebSocket (`0.0.0.0:3443` `/wifi-ingest`) enforces TLS 1.3, single-use 2-minute QR pairing tokens, and SHA-256 certificate-fingerprint pinning. Wireless touch control uses `MirrorAccessibilityService` (`android:permission="android.permission.BIND_ACCESSIBILITY_SERVICE"`, `android:exported="true"`), which operates strictly over the local authenticated TLS session with your PC and never transmits data externally (sideloaded builds on Android 13+ require **App info → ⋮ → Allow restricted settings** before enabling Accessibility). Wireless sessions are audited (`wifi-paired` / `wifi-unpaired`), support graceful per-device disconnect (`disconnect-graceful`), and are immediately closed when the workspace locks. Companion release APKs can be signed with a local release keystore (`~/.aether-mirror/aether-companion-release.jks`).
- **MCP Server & Root Inspection**: `/mcp` accepts loopback `127.0.0.1` connections only and requires an unlocked per-device rotating 256-bit `Authorization: Bearer` token (10-minute TTL, separate from the upload bearer, stored in `0600` `~/.aether-mirror/mcp-<deviceId>.token` files that are deleted on lock/exit, and manually revocable via **Reset**). Each token is cryptographically bound to its target `deviceId` (`assertDeviceScope`). Dynamic `adb_run` commands are restricted to allowlisted namespaces executed via `execFile` without shell interpolation. Rooted `/data/data/<pkg>` inspection and deep app monitoring (`su -c`) require both a verified rooted device and explicit per-package allowlisting in the UI, and all MCP/root/reset events are recorded in `events.log`. AI-generated workflows enforce a 30-second pre-playback countdown and abort immediately on workspace lock or device disconnect.
- A local single-user profile is required. Keep it outside the source, installation and web directories. Default profile is .aether-mirror inside the OS home folder. AETHER_PROFILE overrides this path. AETHER_CERT and AETHER_KEY override the HTTPS PEM paths. Preserve the profile and browser data together. There is no password recovery for encrypted records.
- The former HTTP origin may still contain unencrypted drafts. The new origin cannot erase or read those. Export only necessary drafts from the previous installation and clear its site data separately. JSON exports and downloaded clips are outside the encrypted vault.
- Device support depends on ADB reporting a USB transport in its long device listing. Unidentified transports are excluded. Uploads are limited to 128 MiB including form framing, with simple alphanumeric, dot, dash or underscore filenames. Local temporary copies are removed after transfer. APK installation changes the phone. Only install trusted packages.

## Verification

Run `python3 test_suite.py` with the locked dependencies installed. Run `python3 test_suite.py --live` against an already running server for read-only TLS and ADB checks. Use `--ca-file` with a trusted CA PEM if necessary. The test runner never disables certificate validation. These tests do not certify devices, OS trust stores or the confidentiality of an external phone call.
