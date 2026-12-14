"""ROG Monitor - real-time hardware monitor for ASUS ROG laptops on Linux."""

from __future__ import annotations

from pathlib import Path

# True when running from the portable build (scripts/build-portable.py): the package
# then lives inside a .pyz zip file, not in a folder of a git clone.
PORTABLE = not Path(__file__).parent.is_dir()


def _read_version() -> str:
    version_file = Path(__file__).resolve().parents[2] / "VERSION"
    try:
        version = version_file.read_text(encoding="utf-8").strip()
        if version:
            return version
    except OSError:
        pass
    if PORTABLE:  # the build copies VERSION into the package
        try:
            from importlib.resources import files
            version = files(__name__).joinpath("VERSION").read_text(encoding="utf-8").strip()
            if version:
                return version
        except (OSError, ValueError):
            pass
    return "0.0.0-dev"


__version__ = _read_version()
