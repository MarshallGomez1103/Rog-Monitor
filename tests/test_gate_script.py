"""Contract and syntax checks for scripts/gate.sh."""

import os
import pathlib
import subprocess
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
GATE_SCRIPT = REPO_ROOT / "scripts" / "gate.sh"


class GateScriptTests(unittest.TestCase):
    def test_gate_script_exists_and_is_executable(self):
        self.assertTrue(GATE_SCRIPT.is_file(), f"missing {GATE_SCRIPT}")
        self.assertTrue(os.access(GATE_SCRIPT, os.X_OK), "scripts/gate.sh must be executable")

    def test_gate_script_bash_syntax_ok(self):
        proc = subprocess.run(
            ["bash", "-n", str(GATE_SCRIPT)],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)

    def test_gate_script_help_and_unknown_flag(self):
        help_proc = subprocess.run(
            ["bash", str(GATE_SCRIPT), "--help"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertEqual(help_proc.returncode, 0, help_proc.stderr)
        self.assertIn("--fast", help_proc.stdout)

        bad_proc = subprocess.run(
            ["bash", str(GATE_SCRIPT), "--not-a-real-flag"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=10,
        )
        self.assertNotEqual(bad_proc.returncode, 0)

    def test_gate_script_ci_parity_settings(self):
        text = GATE_SCRIPT.read_text(encoding="utf-8")
        self.assertIn("set -euo pipefail", text)
        self.assertIn(".venv/bin/python", text)
        self.assertIn("ulimit -n 4096", text)
        self.assertIn("VK_ICD_FILENAMES", text)
        self.assertIn("/usr/share/vulkan/icd.d/lvp_icd.x86_64.json", text)
        self.assertIn("check-node-coverage.mjs", text)
        self.assertNotIn("/home/", text)
