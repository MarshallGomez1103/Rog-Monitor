"""The collector a server runs: Rog-Monitor itself in one file (docs/fleet/spec.md).

Built locally from the package this app runs plus the pure-Python libraries it
already has (Rich and its three dependencies, with their licence folders), so
building needs no network. The same sources give the same bytes, so the
SHA-256 only changes when Rog-Monitor or a library changes, and the server
copy is only replaced then.
"""

import hashlib
import importlib
import os
import shutil
import tempfile
import zipapp
from pathlib import Path

from .config import DATA_DIR

PACKAGE = Path(__file__).resolve().parent
LIBS = ("rich", "markdown_it", "mdurl", "pygments")
MAIN = "import sys\n\nfrom rog_monitor.cli import main\n\nsys.exit(main())\n"
CACHE = DATA_DIR / "fleet" / "collector.pyz"
_EPOCH = 315532800  # 1980-01-01, the first time a zip can hold: same bytes on every build


def _ignore(_dir, names):
    return [n for n in names if n == "__pycache__" or n.endswith((".pyc", ".pyo"))]


def _dist_infos(lib_dir):
    """The *.dist-info folders next to a library (licence files), if any."""
    parent = lib_dir.parent
    stem = lib_dir.name.replace("_", "-").lower()
    alias = {"pygments": "pygments", "markdown-it": "markdown_it_py"}
    names = {stem, alias.get(stem, stem), lib_dir.name.lower()}
    for info in parent.glob("*.dist-info"):
        base = info.name.split("-")[0].replace("_", "-").lower()
        if base in names or base.replace("-", "_") in names:
            yield info


def _stage(stage):
    shutil.copytree(PACKAGE, stage / "rog_monitor", ignore=_ignore)
    version = PACKAGE.parents[1] / "VERSION"
    if version.is_file() and not (stage / "rog_monitor" / "VERSION").exists():
        shutil.copy2(version, stage / "rog_monitor" / "VERSION")
    for name in LIBS:
        mod = importlib.import_module(name)
        lib = Path(mod.__file__).resolve().parent
        shutil.copytree(lib, stage / name, ignore=_ignore)
        for info in _dist_infos(lib):
            shutil.copytree(info, stage / info.name, ignore=_ignore)
    (stage / "__main__.py").write_text(MAIN, encoding="utf-8")
    for root, dirs, files in os.walk(stage):
        for n in dirs + files:
            os.utime(Path(root) / n, (_EPOCH, _EPOCH))


def build(out=CACHE):
    """Build the collector at `out`; returns (path, sha256 hex)."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rog-collector-") as tmp:
        stage = Path(tmp) / "app"
        _stage(stage)
        staged = Path(tmp) / "collector.pyz"
        zipapp.create_archive(stage, staged, interpreter="/usr/bin/env python3")
        shutil.move(str(staged), str(out))
    return out, sha256(out)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()
