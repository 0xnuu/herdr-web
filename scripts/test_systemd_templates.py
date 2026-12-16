#!/usr/bin/env python3
"""Linux systemd templates render to usable user units (issue #2)."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
UNITS = ("herdr-server.service", "herdr-web-api.service")


class SystemdTemplateTests(unittest.TestCase):
    def render(self, unit_dir: Path) -> dict[str, str]:
        env = {
            **os.environ,
            "HERDR_WEB_SYSTEMD_USER_DIR": str(unit_dir),
            "HERDR_WEB_SKIP_SYSTEMCTL": "1",
            "HERDR_BINARY_PATH": "~/.local/bin/herdr",
        }
        subprocess.run(
            ["bash", str(ROOT / "scripts" / "install-systemd-services.sh")],
            check=True, env=env, capture_output=True, text=True,
        )
        return {unit: (unit_dir / unit).read_text() for unit in UNITS}

    def test_templates_render_without_placeholders_or_personal_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            rendered = self.render(Path(tmp))
        for unit, text in rendered.items():
            with self.subTest(unit=unit):
                self.assertNotRegex(text, r"@[A-Z_]+@")
                self.assertIn(f"WorkingDirectory={ROOT}", text)
                self.assertIn("WantedBy=default.target", text)
                self.assertIn("Restart=on-failure", text)

    def test_herdr_unit_runs_named_session_with_absolute_binary(self):
        with tempfile.TemporaryDirectory() as tmp:
            rendered = self.render(Path(tmp))
        expected = f"ExecStart={Path.home()}/.local/bin/herdr --session remote-code server"
        self.assertIn(expected, rendered["herdr-server.service"])

    def test_api_unit_depends_on_herdr_and_reuses_start_dev(self):
        with tempfile.TemporaryDirectory() as tmp:
            rendered = self.render(Path(tmp))
        api = rendered["herdr-web-api.service"]
        self.assertIn("Wants=herdr-server.service", api)
        self.assertIn(f"{ROOT}/scripts/start-dev.sh", api)

    def test_setup_prints_platform_specific_service_instructions(self):
        setup = (ROOT / "scripts" / "setup.sh").read_text()
        self.assertIn("install-systemd-services.sh", setup)
        self.assertIn("install-herdr-service.sh", setup)
        self.assertIn("uname -s", setup)


if __name__ == "__main__":
    unittest.main()
