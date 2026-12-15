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
import zipfile
from pathlib import Path

from .config import DATA_DIR

PACKAGE = Path(__file__).resolve().parent
LIBS = ("rich", "markdown_it", "mdurl", "pygments")
MAIN = "import sys\n\nfrom rog_monitor.cli import main\n\nsys.exit(main())\n"
CACHE = DATA_DIR / "fleet" / "collector.pyz"
# Every entry gets this fixed date, whatever the files' own times or the local
# time zone: zip cannot hold a date before 1980, and 1980-01-01 00:00 UTC is
# still 1979 west of Greenwich, so file times are never used.
_ZIP_DATE = (1980, 1, 1, 0, 0, 0)
_SHEBANG = b"#!/usr/bin/env python3\n"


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


def _archive(stage, target):
    """Write `stage` as a runnable .pyz: same bytes for the same sources.

    Names are sorted and every entry has the same date and mode, so neither the
    files' times (ostree and some packages give 1970) nor the time zone change
    the result.
    """
    with open(target, "wb") as fh:
        fh.write(_SHEBANG)
        with zipfile.ZipFile(fh, "w", compression=zipfile.ZIP_STORED) as z:
            for path in sorted(stage.rglob("*"), key=lambda p: p.relative_to(stage).as_posix()):
                if not path.is_file():
                    continue
                info = zipfile.ZipInfo(path.relative_to(stage).as_posix(), date_time=_ZIP_DATE)
                info.external_attr = 0o644 << 16
                z.writestr(info, path.read_bytes())
    os.chmod(target, 0o755)


def build(out=CACHE):
    """Build the collector at `out`; returns (path, sha256 hex)."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rog-collector-") as tmp:
        stage = Path(tmp) / "app"
        _stage(stage)
        staged = Path(tmp) / "collector.pyz"
        _archive(stage, staged)
        shutil.move(str(staged), str(out))
    return out, sha256(out)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()
