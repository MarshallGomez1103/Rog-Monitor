"""AMD GPU controls (CoreCtrl-style), read side.

Reads, for every card driven by amdgpu, what the kernel exposes without root:

* the power limit (hwmon ``power1_cap``, with ``power1_cap_min`` / ``_max`` / ``_default``,
  all in microwatts) and
* the performance level (``power_dpm_force_performance_level``: auto, low, high, manual...).

Changing them needs root and goes through ``pkexec rog-ctl.sh amdgpu ...``
(scripts/rog-amdgpu.sh), which checks the card and the card's own range again.
The kernel puts both back to their defaults on every boot.

``python -m rog_monitor.amdgpu_ctl --json`` prints the cards for the desktop app.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

DRM = Path("/sys/class/drm")
PERF_LEVELS = ("auto", "low", "high")  # the ones the app offers (rog-amdgpu.sh allowlist)
_CARD_RE = re.compile(r"^card\d{1,3}$")
_UW = 1_000_000


def _read(path: Path) -> str | None:
    try:
        return path.read_text().strip()
    except (OSError, UnicodeDecodeError):
        return None


def _watts(path: Path) -> int | None:
    raw = _read(path)
    if raw is None or not raw.isdigit():
        return None
    return int(raw) // _UW


def _driver(dev: Path) -> str | None:
    try:
        return (dev / "driver").resolve().name
    except OSError:
        return None


def _hwmon(dev: Path) -> Path | None:
    for h in sorted((dev / "hwmon").glob("hwmon*")):
        if (h / "power1_cap").is_file():
            return h
    return None


def read_cards(drm: Path | None = None) -> list[dict]:
    """Every amdgpu card with what can be controlled on it."""
    drm = DRM if drm is None else drm
    cards = []
    try:
        entries = sorted(p for p in drm.iterdir() if _CARD_RE.match(p.name))
    except OSError:
        return cards
    for card in entries:
        dev = card / "device"
        if _driver(dev) != "amdgpu":
            continue
        info = {"card": card.name, "pci": None, "name": None,
                "power_cap_w": None, "power_cap_min_w": None, "power_cap_max_w": None,
                "power_cap_default_w": None, "perf_level": None, "perf_levels": list(PERF_LEVELS),
                "vram_mb": None}
        try:
            info["pci"] = dev.resolve().name
        except OSError:
            pass
        info["name"] = _read(dev / "product_name") or None
        vram = _read(dev / "mem_info_vram_total")
        if vram and vram.isdigit():
            info["vram_mb"] = int(vram) // (1024 * 1024)
        h = _hwmon(dev)
        if h is not None:
            info["power_cap_w"] = _watts(h / "power1_cap")
            info["power_cap_min_w"] = _watts(h / "power1_cap_min") or 0
            info["power_cap_max_w"] = _watts(h / "power1_cap_max")
            info["power_cap_default_w"] = _watts(h / "power1_cap_default")
        info["perf_level"] = _read(dev / "power_dpm_force_performance_level")
        cards.append(info)
    return cards


def can_cap(card: dict) -> bool:
    return bool(card.get("power_cap_max_w")) and card.get("power_cap_w") is not None


def can_set_level(card: dict) -> bool:
    return card.get("perf_level") is not None


def cap_options(card: dict, step: int = 5) -> list[int]:
    """Watts the TUI offers: the card's min..max in `step` W, plus the default and the
    current value so neither disappears from the list."""
    lo = max(int(card.get("power_cap_min_w") or 0), 1)
    hi = int(card.get("power_cap_max_w") or 0)
    if hi < lo:
        return []
    opts = set(range(-(-lo // step) * step, hi + 1, step)) | {lo, hi}
    for extra in (card.get("power_cap_default_w"), card.get("power_cap_w")):
        if isinstance(extra, int) and lo <= extra <= hi:
            opts.add(extra)
    return sorted(opts)


def ctl_args(card: str, action: str, value=None) -> list[str]:
    """Arguments for rog-ctl.sh (after the helper path); ValueError on anything off."""
    if not _CARD_RE.match(str(card)):
        raise ValueError("card")
    if action == "power-cap":
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 9999:
            raise ValueError("watts")
        return ["amdgpu", "power-cap", card, str(value)]
    if action == "power-cap-reset":
        return ["amdgpu", "power-cap-reset", card]
    if action == "perf-level":
        if value not in PERF_LEVELS:
            raise ValueError("level")
        return ["amdgpu", "perf-level", card, value]
    raise ValueError("action")


def main(argv=None) -> int:
    import argparse
    p = argparse.ArgumentParser(description="AMD GPU controls (read only).")
    p.add_argument("--json", action="store_true")
    a = p.parse_args(argv)
    cards = read_cards()
    if a.json:
        print(json.dumps({"cards": cards}))
    else:
        for c in cards:
            print(f"{c['card']} {c['name'] or ''} cap={c['power_cap_w']} W "
                  f"({c['power_cap_min_w']}..{c['power_cap_max_w']}) level={c['perf_level']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
