#!/usr/bin/env python3
"""Aether Mirror smoke and regression test suite.

The Python runner uses the standard library. Node tests use the locked project dependencies.  It validates the repository's
static architecture and, when requested, performs safe read-only checks against
ADB and a running HTTP server.  Device-mutating tests are deliberately not
included; those require an explicit, device-specific integration test.

Examples:
    python3 test_suite.py
    python3 test_suite.py --live --url https://127.0.0.1:3000
    python3 test_suite.py --live --adb adb
"""

from __future__ import annotations

import argparse
import json
import shutil
import ssl
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parent


def read_text(relative: str) -> str:
    return (ROOT / relative).read_text(encoding="utf-8")


def load_package() -> dict:
    return json.loads(read_text("package.json"))


class RepositorySmokeTests(unittest.TestCase):
    """Fast tests that can run without Node, ADB, or an Android device."""

    def test_input_regressions(self) -> None:
        if not shutil.which("node") or not (ROOT / "node_modules/tsx").exists():
            self.skipTest("Install project dependencies to run TypeScript regressions")
        result = subprocess.run(
            ["node", "--import", "tsx", "tests/input.test.cjs"],
            cwd=ROOT, capture_output=True, text=True, timeout=30, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_security_regressions(self) -> None:
        if not shutil.which("node") or not (ROOT / "node_modules/tsx").exists():
            self.skipTest("Install project dependencies to run security regressions")
        result = subprocess.run(
            ["node", "--import", "tsx", "tests/security.test.cjs"],
            cwd=ROOT, capture_output=True, text=True, timeout=45, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_secure_defaults(self) -> None:
        server = read_text("server/index.ts")
        page = read_text("src/app/page.tsx")
        security = read_text("server/security.ts")
        self.assertIn("server.listen(PORT,'127.0.0.1'", server)
        self.assertIn("minVersion: 'TLSv1.3'", security)
        self.assertIn("<SecureGate mode={chosenMode}", page)
        self.assertNotIn("MirrorGate", page)
        self.assertNotIn("/secure/mirror-session", read_text("server/gateway.ts"))
        self.assertIn("Lock for privacy", page)
        self.assertNotIn("wss.clients", server)
        self.assertNotIn("clipboard-fetch", page)
        self.assertNotIn("localStorage", read_text("src/hooks/useMacroRecorder.ts"))
        self.assertNotIn("localStorage", read_text("src/components/GamepadOverlay.tsx"))
        self.assertIn("verifyBuild", read_text("scripts/build-server.js"))
        for launcher in ("start.sh", "start.bat", "install.sh"):
            self.assertNotIn("http://localhost", read_text(launcher))

    def test_required_entrypoints_exist(self) -> None:
        required = [
            "package.json",
            "src/app/page.tsx",
            "src/app/layout.tsx",
            "server/index.ts",
            "server/adb.ts",
            "bin/scrcpy-server.jar",
        ]
        for relative in required:
            with self.subTest(path=relative):
                self.assertTrue((ROOT / relative).is_file(), relative)

    def test_project_scripts_are_present(self) -> None:
        scripts = load_package().get("scripts", {})
        for name in ("dev", "build", "start"):
            with self.subTest(script=name):
                self.assertIn(name, scripts)
        self.assertTrue((ROOT / "scripts/setup-tls.cjs").is_file())

    def test_secure_startup_is_certificate_and_readiness_gated(self) -> None:
        start = read_text("start.sh")
        launcher = read_text("install.sh")
        self.assertIn("npm run setup:tls", start)
        self.assertIn("curl -kfsS", launcher)
        self.assertIn("did not become ready", launcher)

    def test_runtime_dependencies_are_declared(self) -> None:
        package = load_package()
        dependencies = package.get("dependencies", {})
        for name in ("next", "react", "react-dom", "ws", "tesseract.js"):
            with self.subTest(dependency=name):
                self.assertIn(name, dependencies)

    def test_websocket_protocol_has_core_commands(self) -> None:
        source = read_text("server/index.ts")
        for command in (
            "get-devices",
            "start-stream",
            "stop-stream",
            "tap",
            "swipe",
            "key",
            "text",
            "ping",
        ):
            with self.subTest(command=command):
                self.assertIn(f"case '{command}'", source)

    def test_advanced_protocol_commands_remain_wired(self) -> None:
        source = read_text("server/index.ts")
        for command in (
            "cancel-input",
            "set-audio-stream",
            "set-battery-mock",
            "reset-battery-mock",
            "set-airplane-mode",
            "auto-wake-device",
            "set-keep-awake",
        ):
            with self.subTest(command=command):
                self.assertIn(f"case '{command}'", source)

    def test_frontend_feature_modules_exist(self) -> None:
        required = [
            "src/hooks/useMultiWebCodecs.ts",
            "src/hooks/useCanvasOcr.ts",
            "src/hooks/useMacroRecorder.ts",
            "src/hooks/usePictureInPicture.ts",
            "src/hooks/useDeviceAudio.ts",
            "src/hooks/useAdaptiveBitrate.ts",
            "src/components/ScreenViewer.tsx",
            "src/components/MacroEditor.tsx",
            "src/components/GamepadOverlay.tsx",
        ]
        for relative in required:
            with self.subTest(path=relative):
                self.assertTrue((ROOT / relative).is_file(), relative)

    def test_macro_contract_contains_supported_actions(self) -> None:
        source = read_text("src/lib/types.ts")
        for action in (
            "'tap'",
            "'swipe'",
            "'key'",
            "'text'",
            "'delay'",
            "'wait_for_text'",
            "'condition'",
            "'visual_diff'",
        ):
            with self.subTest(action=action):
                self.assertIn(action, source)

    def test_upload_route_supports_device_targeting(self) -> None:
        source = read_text("server/gateway.ts")
        self.assertIn("formData.get('file')", source)
        self.assertIn("formData.get('deviceId')", source)
        self.assertIn("session?.authorized(req.headers.authorization)", source)
        self.assertIn("uploadTargets(deviceId, session)", source)
        self.assertIn("installApk", source)
        self.assertIn("pushMedia", source)

    def test_security_and_decoder_paths_are_present(self) -> None:
        page = read_text("src/app/page.tsx")
        shield = read_text("src/hooks/useSecurityShield.ts")
        decoder = read_text("src/hooks/useMultiWebCodecs.ts")
        self.assertIn("useSecurityShield", page)
        self.assertIn("contextmenu", shield)
        self.assertIn("VideoDecoder", decoder)


class LiveEnvironmentTests(unittest.TestCase):
    """Optional, read-only checks enabled with --live."""

    @classmethod
    def setUpClass(cls) -> None:
        if not getattr(cls, "enabled", False):
            raise unittest.SkipTest("live checks disabled; rerun with --live")

    def test_http_server_responds(self) -> None:
        url = getattr(self, "base_url", "https://127.0.0.1:3000").rstrip("/")
        try:
            if not url.startswith("https://127.0.0.1:"):
                self.fail("Live checks require a loopback HTTPS URL")
            context = ssl.create_default_context(cafile=self.ca_file)
            context.minimum_version = ssl.TLSVersion.TLSv1_3
            with urllib.request.urlopen(url + "/secure/status", context=context, timeout=5) as response:
                self.assertEqual(response.status, 200)
                self.assertIsInstance(json.load(response)["setup"], bool)
        except urllib.error.URLError as exc:
            self.fail(f"Aether Mirror server is not reachable at {url}: {exc}")

    def test_adb_devices_command_is_read_only(self) -> None:
        adb = getattr(self, "adb_path", None)
        if not adb:
            self.skipTest("ADB executable not found")
        result = subprocess.run(
            [adb, "devices"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr.strip())
        self.assertIn("List of devices attached", result.stdout)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="run read-only HTTP and ADB checks")
    parser.add_argument("--url", default="https://127.0.0.1:3000", help="running Aether Mirror URL")
    parser.add_argument("--ca-file", help="Trusted CA PEM for the local server")
    parser.add_argument("--adb", default=None, help="ADB executable or path")
    return parser


def main() -> int:
    args = build_parser().parse_args()
    LiveEnvironmentTests.enabled = args.live
    LiveEnvironmentTests.base_url = args.url
    LiveEnvironmentTests.ca_file = args.ca_file
    LiveEnvironmentTests.adb_path = args.adb or shutil.which("adb")

    suite = unittest.TestSuite()
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(RepositorySmokeTests))
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(LiveEnvironmentTests))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
