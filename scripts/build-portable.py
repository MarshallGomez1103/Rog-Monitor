#!/usr/bin/env python3
"""Build the portable TUI: one file, ``dist/rog-monitor.pyz``, that runs anywhere Python 3.10+
is installed (Linux, Windows, macOS) with no install step and no root.

    python3 scripts/build-portable.py            # -> dist/rog-monitor.pyz
    python3 dist/rog-monitor.pyz                 # Linux / macOS (or ./rog-monitor.pyz)
    py dist\\rog-monitor.pyz                      # Windows

It is a standard zipapp: the ``rog_monitor`` package, the VERSION file and the exact
versions of Rich and its dependencies from ``requirements-lock.txt`` (with their licence
files, from pip's ``*.dist-info`` folders). Only pure-Python wheels are accepted, so the
same file works on every platform. The portable build is read-only like the TUI on
Windows and macOS: on Linux the system changes still need ``scripts/install-system.sh``
from a clone, and it never updates itself (download a newer file instead).

Options: ``--out PATH`` (default dist/rog-monitor.pyz), ``--wheels DIR`` (install from a
local folder of wheels instead of PyPI, for offline builds).
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import zipapp
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
MAIN = """import sys

from rog_monitor.cli import main

sys.exit(main())
"""


def _ignore(_dir, names):
    return [n for n in names if n == "__pycache__" or n.endswith((".pyc", ".pyo"))]


def build(out: Path, wheels: Path | None = None, python: str = sys.executable) -> Path:
    with tempfile.TemporaryDirectory(prefix="rog-portable-") as tmp:
        stage = Path(tmp) / "app"
        shutil.copytree(REPO / "src" / "rog_monitor", stage / "rog_monitor", ignore=_ignore)
        shutil.copy2(REPO / "VERSION", stage / "rog_monitor" / "VERSION")
        shutil.copy2(REPO / "LICENSE", stage / "LICENSE")
        cmd = [python, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--no-compile",
               "--only-binary=:all:", "--no-deps", "--target", str(stage),
               "-r", str(REPO / "requirements-lock.txt")]
        if wheels:
            cmd += ["--no-index", "--find-links", str(wheels)]
        subprocess.run(cmd, check=True)
        for extra in ("bin",):  # console scripts of the wheels (pygmentize…): not needed
            shutil.rmtree(stage / extra, ignore_errors=True)
        (stage / "__main__.py").write_text(MAIN, encoding="utf-8")
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp_out = out.with_suffix(out.suffix + ".tmp")
        zipapp.create_archive(stage, tmp_out, interpreter="/usr/bin/env python3", compressed=True)
        os.replace(tmp_out, out)
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Build the portable TUI (dist/rog-monitor.pyz).")
    parser.add_argument("--out", type=Path, default=REPO / "dist" / "rog-monitor.pyz")
    parser.add_argument("--wheels", type=Path, default=None)
    args = parser.parse_args(argv)
    path = build(args.out, args.wheels)
    print(f"{path} ({path.stat().st_size / 1_048_576:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
