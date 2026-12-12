"""Generic ACPI platform_profile (any vendor), read-only.

/sys/firmware/acpi/platform_profile is the kernel's vendor-neutral interface: asus-wmi,
thinkpad_acpi, ideapad-laptop/lenovo-wmi, hp-wmi, acer-wmi, dell-pc, msi-ec and others
register with it. Kernels >= 6.14 also list each provider under /sys/class/platform-profile.

Writing the profile needs root and a privileged helper; that path does NOT exist here
(read-only by design until the single privileged helper covers it).
"""

from __future__ import annotations

import re
import time
from pathlib import Path

from .hwmon import read_str

_NAME = re.compile(r"[a-z0-9][a-z0-9_-]{0,31}\Z")


def _word_list(text: str | None) -> list[str]:
    return [w for w in (text or "").split() if _NAME.match(w)][:12]


def read(root: Path | str = "/") -> dict:
    root = Path(root)
    acpi = root / "sys/firmware/acpi"
    current = read_str(acpi / "platform_profile")
    current = current if current and _NAME.match(current) else None
    choices = _word_list(read_str(acpi / "platform_profile_choices"))
    providers = []
    try:
        entries = sorted((root / "sys/class/platform-profile").iterdir())
    except OSError:
        entries = []
    for entry in entries[:8]:
        name = read_str(entry / "name")
        if name and _NAME.match(name):
            providers.append(name)
    asus = (root / "sys/devices/platform/asus-nb-wmi").is_dir() or (root / "sys/module/asus_wmi").is_dir() \
        or "asus-wmi" in providers
    return {"available": current is not None, "current": current, "choices": choices,
            "providers": providers, "asus_wmi": asus,
            "source": "/sys/firmware/acpi/platform_profile" if current is not None else None,
            # Changing it needs root + the privileged helper: not implemented (read-only).
            "writable": False}


class PlatformProfileReader:
    """5 s cache: the profile changes rarely and the TUI must stay light."""

    def __init__(self, root: Path | str = "/", ttl: float = 5.0, clock=None):
        self.root = Path(root)
        self.ttl = ttl
        self._clock = clock or time.monotonic
        self._value = None
        self._at = 0.0

    def read(self) -> dict:
        now = self._clock()
        if self._value is None or not 0 <= now - self._at < self.ttl:
            self._value, self._at = read(self.root), now
        return dict(self._value, choices=list(self._value["choices"]),
                    providers=list(self._value["providers"]))
