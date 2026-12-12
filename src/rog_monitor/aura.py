"""Aura / RGB helpers: tool detection, saved profiles, and ASUS commands."""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import shutil
import socket
import subprocess
from pathlib import Path

from .cached import Cached
from .config import CONFIG_DIR, backup_corrupt, write_atomic

AURA_FILE = CONFIG_DIR / "aura.json"
HEX_RE = re.compile(r"^[0-9a-fA-F]{6}$")
# Zona de asusctl (--zone): alfanumérica, sin espacios ni «-» inicial para que
# nunca se interprete como otra opción del CLI.
ZONE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
BRIGHTNESS_LEVELS = ["off", "low", "med", "high"]
SPEED_LEVELS = ["low", "med", "high"]
DIRECTIONS = ["up", "down", "left", "right"]
PRIMARY_EFFECTS = ["static", "breathe", "rainbow-cycle", "rainbow-wave", "stars"]

# Nine-tile Armoury Crate-style mode grid.
# 'hw_id': effect id in asusd/asusctl (None = no direct mapping).
# 'kind': "hardware" (needs hw_id in SupportedBasicModes), "software" (app logic), "future".
# Tiles with kind=="future" are shown disabled with a reason.
MODE_GRID_DEFINITION = [
    {
        "id": "static",
        "label": "Static",
        "icon": "■",
        "hw_id": "static",
        "kind": "hardware",
        "reason": None,
    },
    {
        "id": "breathe",
        "label": "Breathing",
        "icon": "◎",
        "hw_id": "breathe",
        "kind": "hardware",
        "reason": None,
    },
    {
        "id": "pulse",
        "label": "Strobing",
        "icon": "⚡",
        "hw_id": "pulse",
        "kind": "hardware",
        "reason": None,
    },
    {
        "id": "rainbow-cycle",
        "label": "Color Cycle",
        "icon": "◑",
        "hw_id": "rainbow-cycle",
        "kind": "hardware",
        "reason": None,
    },
    {
        "id": "rainbow-wave",
        "label": "Rainbow",
        "icon": "≋",
        "hw_id": "rainbow-wave",
        "kind": "hardware",
        "reason": None,
    },
    {
        "id": "music",
        "label": "Music",
        "icon": "♪",
        "hw_id": None,
        "kind": "software",
        "reason": None,
    },
    {
        "id": "stars",
        "label": "Starry Night",
        "icon": "★",
        "hw_id": "stars",
        "kind": "hardware",
        "reason": "not supported by the internal keyboard; an external zoned keyboard via OpenRGB can support it",
    },
    {
        "id": "smart",
        "label": "Smart",
        "icon": "⊛",
        "hw_id": None,
        "kind": "future",
        "reason": "coming later; requires an external keyboard via OpenRGB",
    },
    {
        "id": "adaptive",
        "label": "Adaptive",
        "icon": "◈",
        "hw_id": None,
        "kind": "future",
        "reason": "coming later; requires an external keyboard via OpenRGB",
    },
]
ASUSCTL_CANDIDATES = [
    "asusctl",
    "/home/linuxbrew/.linuxbrew/bin/asusctl",
    "/usr/local/bin/asusctl",
    "/usr/bin/asusctl",
]
OPENRGB_CANDIDATES = [
    "openrgb",
    "/var/lib/flatpak/exports/bin/org.openrgb.OpenRGB",
    str(Path.home() / ".local/share/flatpak/exports/bin/org.openrgb.OpenRGB"),
    "/usr/bin/openrgb",
]

# Known RGB peripherals that OpenRGB does NOT support (VID:PID detection in
# /sys/class/hidraw; read-only sysfs, never writes to the device).
KNOWN_PERIPHERALS = {
    ("258A", "010C"): ("Unsupported Sinowealth RGB keyboard", "cable"),
    ("3554", "FA09"): ("Unsupported Sinowealth RGB keyboard", "dongle 2.4G"),
}

DEFAULTS = {
    "apply_on_startup": False,
    "startup_profile": None,
    "last_applied": {},
    "profiles": [],
    # effects asusctl accepted in its CLI but the keyboard rejected at runtime
    # (e.g. per-key effects on a 4-zone board). Learned on first failure so we
    # stop offering them. Reset by deleting aura.json.
    "unsupported_effects": [],
}

# asusctl exits 0 even when the firmware rejects an effect; the real outcome is
# only visible in its text output. These markers mean "it did not apply".
FAILURE_MARKERS = ("not supported", "error:", "failed", "no such")

# Zonas básicas del teclado según asusd (AuraZone, propiedad D-Bus
# SupportedBasicZones): 0=None (todo el teclado), 1..4=Key1..Key4 (izquierda a
# derecha), 5=Logo, 6/7=barra de luz. El modo música por zonas SOLO usa Key1..Key4
# y solo si asusctl además acepta `--zone` en `aura effect static`. El token que
# se pasa a `--zone` es el número de la zona ("1".."4"), la forma que documenta
# la ayuda de asusctl ("e.g, 0, 1, one, logo"). Cualquier otro valor se ignora:
# nunca se manda una zona que asusd no haya anunciado.
KEY_ZONE_NUMS = (1, 2, 3, 4)


def _parse_dbus_uint_array(out: str) -> list[int] | None:
    """Parse `busctl get-property` output of type `au` ("au 3 1 2 3").

    Devuelve la lista de números o None si la salida no tiene esa forma (tipo
    distinto, cuenta que no cuadra): ante la duda, nada.
    """
    toks = (out or "").split()
    if len(toks) < 2 or toks[0] != "au" or not all(t.isdigit() for t in toks[1:]):
        return None
    nums = [int(t) for t in toks[1:]]
    if nums[0] != len(nums) - 1:
        return None
    return nums[1:]


def zone_support(zone_nums: list[int] | None, static_help: str | None) -> dict:
    """Decide si el modo música puede direccionar zonas (función pura).

    - zone_nums: números de SupportedBasicZones (None = asusd no respondió).
    - static_help: salida de `asusctl aura effect static --help` (None = no hay).
    Requiere >= 2 zonas Key1..Key4 Y `--zone` en la ayuda; si no, una sola zona
    (comportamiento de siempre) con un reason_code para la UI.
    """
    keys = sorted({n for n in (zone_nums or []) if n in KEY_ZONE_NUMS})
    if zone_nums is None:
        reason = "zones_unknown"
    elif static_help is None or "--zone" not in static_help.lower():
        reason = "zone_flag_missing"
    elif len(keys) < 2:
        reason = "single_zone"
    else:
        reason = None
    if reason:
        return {"supported": False, "count": 1, "ids": [], "reason_code": reason}
    return {"supported": True, "count": len(keys), "ids": [str(n) for n in keys],
            "reason_code": None}


# asusctl `aura effect` subcommands listed in AuraModeNum order (9 is unused).
MODE_NUM_TO_ID = {
    0: "static", 1: "breathe", 2: "rainbow-cycle", 3: "rainbow-wave",
    4: "stars", 5: "rain", 6: "highlight", 7: "laser", 8: "ripple",
    10: "pulse", 11: "comet", 12: "flash",
}

# Static capability table (labels + conservative fallback args).
# Used when `asusctl aura effect <id> --help` cannot be parsed.
# CONSERVATIVE RULE: if we can't discover, omit args rather than send invalid ones.
# The real discovered capabilities live in AuraManager._effect_caps (per instance).
EFFECT_META = {
    "static":        {"label": "Static",       "colours": 1},
    "breathe":       {"label": "Respiracion",  "colours": 2, "speed": True},
    "rainbow-cycle": {"label": "Color Cycle",  "speed": True},
    "rainbow-wave":  {"label": "Rainbow",      "speed": True, "direction": True},
    "stars":         {"label": "Starry Night", "colours": 2, "speed": True},
    "rain":          {"label": "Lluvia",        "speed": True},
    "highlight":     {"label": "Highlight",    "colours": 1, "speed": True},
    "laser":         {"label": "Laser",         "colours": 1, "speed": True},
    "ripple":        {"label": "Ripple",        "colours": 1, "speed": True},
    # pulse (Strobing): asusctl ONLY accepts --colour (no --speed, no --colour2)
    "pulse":         {"label": "Pulse",         "colours": 1},
    # comet/flash: asusctl ONLY accepts --colour (no --speed)
    "comet":         {"label": "Comet",         "colours": 1},
    "flash":         {"label": "Flash",         "colours": 1},
}


# Hardware reality overrides for internal ASUS 4-zone keyboards.
# `asusctl aura effect breathe --help` anuncia
# --colour2, pero el firmware IGNORA el segundo color (respira un solo color).
# This keyboard firmware ignores the second color, so the UI hides it. Forcing
# colours=1 here removes color2 in the UI and --colour2 in apply_state for
# breathe. Do not raise this to 2 without retesting real hardware.
HARDWARE_CAP_OVERRIDE = {
    "breathe": {"colours": 1},
}


def _parse_effect_caps(help_text: str) -> dict:
    """Parse `asusctl aura effect <id> --help` output into capability flags.

    Returns a dict with keys: colours (int), speed (bool), direction (bool).
    Conservative: only sets a flag when the flag name is explicitly found.
    """
    caps: dict = {"colours": 0, "speed": False, "direction": False}
    lower = help_text.lower()
    if "--colour2" in lower:
        caps["colours"] = 2
    elif "--colour" in lower or "-c," in lower:
        caps["colours"] = 1
    if "--speed" in lower:
        caps["speed"] = True
    if "--direction" in lower:
        caps["direction"] = True
    return caps


# Module-level cache: effect_id -> caps dict, populated by the first
# AuraManager instance and reused by module-level apply_state().
_CAPS_CACHE: dict[str, dict] = {}


def _merge(base: dict, extra: dict) -> dict:
    out = dict(base)
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def _run(cmd: list[str], timeout: float = 5.0) -> tuple[bool, str]:
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return False, str(exc)
    output = "\n".join(part.strip() for part in (proc.stdout, proc.stderr) if part.strip()).strip()
    return proc.returncode == 0, output


def _find_binary(candidates: list[str]) -> str | None:
    for candidate in candidates:
        if "/" in candidate and os.path.exists(candidate):
            return candidate
        found = shutil.which(candidate)
        if found:
            return found
    return None


def _load_store() -> dict:
    try:
        with open(AURA_FILE) as fh:
            loaded = json.load(fh)
    except OSError:
        return copy.deepcopy(DEFAULTS)
    except ValueError:
        # JSON ilegible: respaldar antes de que un guardado lo pise con defaults
        backup_corrupt(AURA_FILE)
        return copy.deepcopy(DEFAULTS)
    if not isinstance(loaded, dict):
        # JSON válido pero de otra forma ([], null, 3...): igual que ilegible
        backup_corrupt(AURA_FILE)
        return copy.deepcopy(DEFAULTS)
    store = _merge(DEFAULTS, loaded)
    # aura.json se edita a mano: lo que no tenga la forma esperada se descarta
    # para que perfiles/arranque no revienten iterando basura.
    profiles = store.get("profiles")
    store["profiles"] = [
        p for p in profiles if isinstance(p, dict) and isinstance(p.get("name"), str)
    ] if isinstance(profiles, list) else []
    unsupported = store.get("unsupported_effects")
    store["unsupported_effects"] = (
        [e for e in unsupported if isinstance(e, str)] if isinstance(unsupported, list) else []
    )
    if not isinstance(store.get("startup_profile"), str):
        store["startup_profile"] = None
    if not isinstance(store.get("last_applied"), dict):
        store["last_applied"] = {}
    return store


def _save_store(data: dict) -> bool:
    """Guardado atómico; False si falló (los perfiles lo reportan al usuario)."""
    try:
        write_atomic(AURA_FILE, json.dumps(data, indent=2, sort_keys=True) + "\n")
        return True
    except OSError:
        return False


def _text_field(raw: dict, key: str, default: str, label: str) -> str:
    """Campo de texto del payload; un valor que no sea str es un ValueError, no un AttributeError."""
    value = raw.get(key) or default
    if not isinstance(value, str):
        raise ValueError(f"{label}: {value!r}")
    return value.strip()


def _normalize_colour(value: str | None, fallback: str = "ff5500") -> str:
    value = value or fallback
    if not isinstance(value, str):
        raise ValueError(f"invalid color: {value!r}")
    text = value.strip().lstrip("#").lower()
    if not HEX_RE.fullmatch(text):
        raise ValueError(f"invalid color: {value!r}")
    return text


def _normalize_state(raw: dict) -> dict:
    if not isinstance(raw, dict):
        raise ValueError(f"state must be an object, got {type(raw).__name__}")
    effect = _text_field(raw, "effect", "static", "unsupported effect")
    if effect not in EFFECT_META:
        raise ValueError(f"unsupported effect: {effect}")

    meta = EFFECT_META[effect]
    brightness = _text_field(raw, "brightness", "high", "invalid brightness").lower()
    if brightness not in BRIGHTNESS_LEVELS:
        raise ValueError(f"invalid brightness: {brightness}")

    state = {
        "driver": _text_field(raw, "driver", "asus", "unsupported driver").lower(),
        "effect": effect,
        "brightness": brightness,
        "colour": _normalize_colour(raw.get("colour")),
        "colour2": _normalize_colour(raw.get("colour2"), "000000"),
        "speed": _text_field(raw, "speed", "med", "invalid speed").lower(),
        "direction": _text_field(raw, "direction", "right", "invalid direction").lower(),
        "zone": _text_field(raw, "zone", "", "invalid zone") or None,
    }
    if state["zone"] is not None and not ZONE_RE.fullmatch(state["zone"]):
        raise ValueError(f"invalid zone: {state['zone']!r}")

    if state["driver"] not in ("asus", "openrgb"):
        raise ValueError(f"unsupported driver: {state['driver']}")
    if state["speed"] not in SPEED_LEVELS:
        raise ValueError(f"invalid speed: {state['speed']}")
    if state["direction"] not in DIRECTIONS:
        raise ValueError(f"invalid direction: {state['direction']}")

    # Use discovered runtime caps if available; fall back to static EFFECT_META.
    # This ensures colour2/speed/direction are stripped before they reach apply_state.
    caps = _CAPS_CACHE.get(effect) or meta
    if caps.get("colours", meta.get("colours", 1)) < 2:
        state["colour2"] = None
    if not caps.get("speed", meta.get("speed", False)):
        state["speed"] = None
    if not caps.get("direction", meta.get("direction", False)):
        state["direction"] = None
    return state


class AuraManager:
    def __init__(self):
        self.asusctl = _find_binary(ASUSCTL_CANDIDATES)
        self.openrgb = _find_binary(OPENRGB_CANDIDATES)
        # pw-record / pw-cat (PipeWire nativo) capturan bien del monitor;
        # parec a menudo devuelve 0 bytes, así que va de último.
        self.music_source = (
            shutil.which("pw-record")
            or shutil.which("pw-cat")
            or shutil.which("parec")
        )
        self._effects = self._discover_effects()
        # Construir el snapshot lanza busctl/asusctl (hasta ~5 s): se refresca
        # cada 15 s en un hilo de fondo y el tick lee siempre la copia anterior.
        self._snap = Cached(self._build_snapshot, ttl=15.0)

    def _discover_effects(self) -> list[dict]:
        """Enumerate asusctl effects AND discover real per-effect arg capabilities.

        For each effect the CLI lists, we run `asusctl aura effect <id> --help`
        once and parse which args it actually accepts (--colour, --colour2,
        --speed, --direction).  The results are cached in _CAPS_CACHE (module
        level) so subsequent apply_state() calls don't re-parse.

        Fall-back hierarchy (most to least trusted):
          1. Parsed --help output  →  exact capabilities
          2. EFFECT_META conservative table  →  safe subset (no args that
             historically produced "unrecognised argument" errors)
        """
        global _CAPS_CACHE
        if not self.asusctl:
            return []

        # Step 1: enumerate effect sub-commands from `asusctl aura effect --help`
        ok, out = _run([self.asusctl, "aura", "effect", "--help"], timeout=2.0)
        if not ok:
            # Can't even list effects; return EFFECT_META conservative set
            effect_ids = list(EFFECT_META)
        else:
            effect_ids = []
            in_commands = False
            for raw in out.splitlines():
                line = raw.strip()
                if not line:
                    continue
                if line.startswith("Commands:"):
                    in_commands = True
                    continue
                if not in_commands:
                    continue
                effect = line.split()[0]
                if effect in EFFECT_META:
                    effect_ids.append(effect)
            if not effect_ids:
                effect_ids = list(EFFECT_META)

        # Step 2: for each effect, discover real capabilities via --help
        result = []
        for eid in effect_ids:
            if eid not in _CAPS_CACHE:
                caps = self._probe_effect_caps(eid)
                _CAPS_CACHE[eid] = caps
            caps = _CAPS_CACHE[eid]
            # Build the full entry: start with EFFECT_META label, override caps
            meta = dict(EFFECT_META.get(eid, {"label": eid, "colours": 1}))
            meta["id"] = eid
            meta["colours"] = caps.get("colours", meta.get("colours", 0))
            meta["speed"] = caps.get("speed", meta.get("speed", False))
            meta["direction"] = caps.get("direction", meta.get("direction", False))
            result.append(meta)
        return result

    def _probe_effect_caps(self, effect_id: str) -> dict:
        """Run `asusctl aura effect <id> --help` and parse actual arg support.

        Returns capability dict: {colours, speed, direction}.
        On parse failure, falls back to the conservative EFFECT_META entry.
        """
        if not self.asusctl:
            caps = _parse_effect_caps("")
        else:
            ok, out = _run([self.asusctl, "aura", "effect", effect_id, "--help"], timeout=3.0)
            if not ok or not out.strip():
                # Fall back to the conservative static table
                m = EFFECT_META.get(effect_id, {})
                caps = {
                    "colours": m.get("colours", 0),
                    "speed": bool(m.get("speed")),
                    "direction": bool(m.get("direction")),
                }
            else:
                caps = _parse_effect_caps(out)
        # Apply hardware-reality overrides (e.g. breathe ignores colour2 here).
        override = HARDWARE_CAP_OVERRIDE.get(effect_id)
        if override:
            caps = dict(caps, **override)
        return caps

    @staticmethod
    def _aura_dbus_path() -> str | None:
        """Ruta D-Bus del teclado Aura en asusd (lectura, sin root)."""
        ok, out = _run(
            ["busctl", "--system", "tree", "xyz.ljones.Asusd"], timeout=2.0)
        if not ok:
            return None
        for line in out.splitlines():
            match = re.search(r"/xyz/ljones/aura/[A-Za-z0-9_]+", line)
            if match:
                return match.group(0)
        return None

    def _zone_support(self) -> dict:
        """Zonas que el modo música puede direccionar (solo lecturas).

        busctl get-property SupportedBasicZones + `asusctl aura effect static
        --help`; no escribe nada al teclado.
        """
        if not self.asusctl:
            return zone_support(None, None)
        path = self._aura_dbus_path()
        nums = None
        if path:
            ok, out = _run([
                "busctl", "--system", "get-property", "xyz.ljones.Asusd", path,
                "xyz.ljones.Aura", "SupportedBasicZones",
            ], timeout=2.0)
            nums = _parse_dbus_uint_array(out) if ok else None
        if nums is None:
            return zone_support(None, None)
        # La ayuda de asusctl no cambia mientras corre la app: se lee una vez.
        if getattr(self, "_static_help", False) is False:
            ok, help_text = _run([self.asusctl, "aura", "effect", "static", "--help"], timeout=3.0)
            self._static_help = help_text if ok else None
        return zone_support(nums, self._static_help)

    def _supported_effect_ids(self) -> set[str] | None:
        """Effect ids the keyboard firmware actually accepts, via asusd D-Bus.

        Returns None when asusd can't be queried, so callers keep the full
        list and fall back to learn-on-failure.
        """
        path = self._aura_dbus_path()
        if not path:
            return None
        ok, out = _run([
            "busctl", "--system", "get-property", "xyz.ljones.Asusd", path,
            "xyz.ljones.Aura", "SupportedBasicModes",
        ], timeout=2.0)
        if not ok:
            return None
        # Output looks like: "au 5 0 1 2 3 10" (type, count, then mode numbers).
        nums = [int(tok) for tok in out.split() if tok.isdigit()]
        if len(nums) < 2:
            return None
        ids = {MODE_NUM_TO_ID[n] for n in nums[1:] if n in MODE_NUM_TO_ID}
        return ids or None

    def _brightness(self) -> str | None:
        if not self.asusctl:
            return None
        ok, out = _run([self.asusctl, "leds", "get"], timeout=1.5)
        if not ok:
            return None
        for level in BRIGHTNESS_LEVELS:
            if level in out.lower():
                return level
        return None

    @staticmethod
    def _detect_peripherals() -> list[dict]:
        """Connected RGB peripherals (read-only sysfs, opens nothing)."""
        found: dict[str, dict] = {}
        for uevent in Path("/sys/class/hidraw").glob("hidraw*/device/uevent"):
            try:
                text = uevent.read_text()
            except OSError:
                continue
            match = re.search(r"HID_ID=\w+:0000(\w{4}):0000(\w{4})", text)
            if not match:
                continue
            key = (match.group(1).upper(), match.group(2).upper())
            info = KNOWN_PERIPHERALS.get(key)
            if not info:
                continue
            name, link = info
            found[f"{name}|{link}"] = {
                "name": name,
                "link": link,
                "vid_pid": f"{key[0].lower()}:{key[1].lower()}",
                "hidraw": uevent.parent.parent.name,
                "supported": False,
                "note": "detected — custom protocol under analysis (no control yet)",
            }
        return sorted(found.values(), key=lambda d: d["name"])

    @staticmethod
    def _openrgb_sdk_available() -> bool:
        sock = None
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.settimeout(0.2)
            return sock.connect_ex(("127.0.0.1", 6742)) == 0
        except OSError:
            return False
        finally:
            if sock is not None:
                sock.close()

    def snapshot(self, force: bool = False) -> dict:
        return copy.deepcopy(self._snap.refresh_now() if force else self._snap.get())

    def _build_snapshot(self) -> dict:
        store = _load_store()
        current = None
        last_applied = store.get("last_applied") or None
        if last_applied:
            try:
                current = _normalize_state(last_applied)
            except ValueError:
                current = None

        unsupported = set(store.get("unsupported_effects") or [])
        supported = self._supported_effect_ids()  # None if asusd unqueryable
        effects = [
            fx for fx in self._effects
            if fx["id"] not in unsupported
            and (supported is None or fx["id"] in supported)
        ]
        basic_effects = [fx for fx in effects if fx["id"] in PRIMARY_EFFECTS]
        extra_effects = [fx for fx in effects if fx["id"] not in PRIMARY_EFFECTS]

        # Armoury Crate-style 9-tile grid, honest about hardware support.
        # A tile is "supported=True" when:
        #   - kind=="hardware": hw_id is in SupportedBasicModes and not in
        #     unsupported_effects (learned after runtime failure).
        #   - kind=="software": Music is available when an audio source exists.
        #   - kind=="future": always False.
        hw_ids_available = (
            {fx["id"] for fx in effects}  # ya filtramos por supported + unsupported
        )
        mode_grid = []
        for tile in MODE_GRID_DEFINITION:
            tile_id = tile["id"]
            reason_code = None
            if tile["kind"] == "hardware":
                hw = tile["hw_id"]
                # supported when hw_id appears in the hardware's available effects
                tile_supported = hw is not None and hw in hw_ids_available
                reason = tile["reason"] if not tile_supported else None
                if not tile_supported:
                    reason_code = ("asusctl_unavailable" if supported is None and reason is None
                                   else "internal_keyboard_unsupported")
                # If hw_id is not in SupportedBasicModes, refine the message.
                if not tile_supported and reason is None:
                    if supported is not None:
                        reason = "not supported by the internal keyboard; an external zoned keyboard via OpenRGB can support it"
                    else:
                        reason = "unknown state — asusctl is not responding"
            elif tile["kind"] == "software":
                tile_supported = bool(self.music_source)
                reason = None if tile_supported else "PipeWire / pw-record unavailable"
                reason_code = None if tile_supported else "pipewire_unavailable"
            else:  # future
                tile_supported = False
                reason = tile["reason"]
                reason_code = "external_keyboard_required"

            mode_grid.append({
                "id": tile_id,
                "label": tile["label"],
                "icon": tile["icon"],
                "kind": tile["kind"],
                "supported": tile_supported,
                "reason": reason,
                "reason_code": reason_code,
            })

        result = {
            "available": bool(self.asusctl or self.openrgb),
            "asus": {
                "available": bool(self.asusctl),
                "binary": self.asusctl,
                "effects": effects,
                "basic_effects": basic_effects,
                "extra_effects": extra_effects,
                "unsupported_effects": sorted(unsupported),
                "brightness_levels": BRIGHTNESS_LEVELS,
                "current_brightness": self._brightness(),
                "hint": None if self.asusctl else "Instala asusctl/asusd para controlar Aura.",
            },
            "openrgb": {
                "available": bool(self.openrgb),
                "binary": self.openrgb,
                "sdk_port": 6742,
                "sdk_reachable": self._openrgb_sdk_available() if self.openrgb else False,
                "hint": (
                    None
                    if self.openrgb
                    else "OpenRGB no está instalado. En Bazzite/Flatpak: flatpak install flathub org.openrgb.OpenRGB"
                ),
            },
            "music": {
                "available": bool(self.music_source),
                "source": os.path.basename(self.music_source) if self.music_source else None,
                # Zonas para el modo música por bandas (1 = comportamiento de siempre).
                "zones": self._zone_support(),
            },
            "peripherals": self._detect_peripherals(),
            "profiles": store.get("profiles", []),
            "apply_on_startup": bool(store.get("apply_on_startup")),
            "startup_profile": store.get("startup_profile"),
            "current": current,
            "config_path": str(AURA_FILE),
            "mode_grid": mode_grid,
        }
        return result


def apply_state(raw: dict) -> dict:
    try:
        state = _normalize_state(raw)
    except ValueError as exc:
        return {"ok": False, "err": str(exc)}
    mgr = AuraManager()
    if state["driver"] != "asus":
        return {
            "ok": False,
            "err": "OpenRGB is not active on this machine yet. Install it and start its local SDK for the external keyboard.",
        }
    if not mgr.asusctl:
        return {"ok": False, "err": "asusctl was not found on this system."}

    # Use DISCOVERED capabilities (from --help parsing) instead of the static
    # EFFECT_META table.  This prevents sending --speed to pulse (Strobing),
    # --colour2 to effects that don't support it, etc.
    # _CAPS_CACHE is populated by AuraManager._discover_effects() which runs
    # at __init__ time (snapshot is called first in normal flow).  If for some
    # reason _discover_effects hasn't run yet, probe on demand.
    eid = state["effect"]
    if eid not in _CAPS_CACHE:
        _CAPS_CACHE[eid] = mgr._probe_effect_caps(eid)
    caps = _CAPS_CACHE[eid]

    commands = [[mgr.asusctl, "leds", "set", state["brightness"]]]
    cmd = [mgr.asusctl, "aura", "effect", eid]
    if caps.get("colours", 0) >= 1 and state["colour"]:
        cmd.extend(["--colour", state["colour"]])
    if caps.get("colours", 0) >= 2 and state["colour2"]:
        cmd.extend(["--colour2", state["colour2"]])
    if caps.get("speed") and state["speed"]:
        cmd.extend(["--speed", state["speed"]])
    if caps.get("direction") and state["direction"]:
        cmd.extend(["--direction", state["direction"]])
    if state["zone"]:
        cmd.extend(["--zone", state["zone"]])
    commands.append(cmd)

    outputs = []
    for command in commands:
        ok, out = _run(command, timeout=6.0)
        low = out.lower()
        failed = (not ok) or any(marker in low for marker in FAILURE_MARKERS)
        if failed:
            if state["zone"]:
                # Un fallo con --zone habla de la ZONA, no del efecto: no se marca
                # «static» como no soportado (dejaría el teclado sin modo básico).
                # El modo música vuelve a una sola zona al recibir zone_failed.
                return {"ok": False, "err": _clean_error(out) or "Falló el comando Aura.",
                        "command": command, "raw": out, "zone_failed": True}
            # asusctl may accept the syntax but the keyboard rejects the mode;
            # remember it so we stop offering it, and report a clear message.
            if "not supported" in low or "not support" in low:
                _remember_unsupported(state["effect"])
                friendly = (
                    f'Tu teclado no soporta el efecto «{EFFECT_META.get(state["effect"], {}).get("label", state["effect"])}». '
                    "Lo quité de la lista; prueba con uno de los modos básicos."
                )
            else:
                friendly = _clean_error(out) or "Falló el comando Aura."
            return {"ok": False, "err": friendly, "command": command, "raw": out}
        if out:
            outputs.append(out)

    # persist=False: fotogramas del modo música (transitorios). No pisan
    # last_applied, así el arranque restaura lo que eligió el usuario.
    if raw.get("persist", True) is not False:
        store = _load_store()
        store["last_applied"] = state
        _save_store(store)
    return {"ok": True, "state": state, "out": "\n".join(outputs).strip()}


def _clean_error(out: str) -> str:
    """First meaningful line of an asusctl error, without the dump."""
    for line in (out or "").splitlines():
        line = line.strip()
        if line and not line.startswith(("[", "Software version", "Product family",
                                         "Board name", "Supported")):
            return line
    return (out or "").strip().split("\n", 1)[0]


def _remember_unsupported(effect: str) -> None:
    store = _load_store()
    unsupported = set(store.get("unsupported_effects") or [])
    if effect not in unsupported:
        unsupported.add(effect)
        store["unsupported_effects"] = sorted(unsupported)
        _save_store(store)


def save_profile(name: str, raw_state: dict, apply_on_startup: bool | None = None,
                 startup_profile: str | None = None) -> dict:
    title = (name or "").strip()
    if not title:
        return {"ok": False, "err": "El perfil necesita un nombre."}
    try:
        state = _normalize_state(raw_state)
    except ValueError as exc:
        return {"ok": False, "err": str(exc)}
    store = _load_store()
    profiles = [p for p in store.get("profiles", []) if p.get("name", "").lower() != title.lower()]
    profiles.append({"name": title, "state": state})
    store["profiles"] = profiles
    if apply_on_startup is not None:
        store["apply_on_startup"] = bool(apply_on_startup)
    if startup_profile is not None:
        store["startup_profile"] = startup_profile or None
    if not _save_store(store):
        return {"ok": False, "err": f"No se pudo guardar el perfil en {AURA_FILE}."}
    return {"ok": True, "profiles": profiles}


def delete_profile(name: str) -> dict:
    title = (name or "").strip().lower()
    if not title:
        return {"ok": False, "err": "Profile name is empty."}
    store = _load_store()
    profiles = [p for p in store.get("profiles", []) if p.get("name", "").lower() != title]
    removed = len(profiles) != len(store.get("profiles", []))
    store["profiles"] = profiles
    startup_name = (store.get("startup_profile") or "").lower()
    if startup_name == title:
        store["startup_profile"] = None
        store["apply_on_startup"] = False
    if not _save_store(store):
        return {"ok": False, "err": f"No se pudo escribir {AURA_FILE}."}
    return {"ok": removed, "profiles": profiles, "err": None if removed else "Profile not found."}


def set_startup_profile(name: str | None, enabled: bool) -> dict:
    store = _load_store()
    selected = (name or "").strip() or None
    if enabled and selected:
        names = {p.get("name") for p in store.get("profiles", [])}
        if selected not in names:
            return {"ok": False, "err": f'Profile "{selected}" does not exist.'}
    store["apply_on_startup"] = bool(enabled and selected)
    store["startup_profile"] = selected if enabled else None
    if not _save_store(store):
        return {"ok": False, "err": f"No se pudo escribir {AURA_FILE}."}
    return {"ok": True, "apply_on_startup": store["apply_on_startup"], "startup_profile": store["startup_profile"]}


def apply_startup_profile() -> dict:
    store = _load_store()
    if store.get("apply_on_startup") and store.get("startup_profile"):
        for profile in store.get("profiles", []):
            if profile.get("name") == store["startup_profile"]:
                res = apply_state(profile.get("state") or {})
                if isinstance(res, dict):
                    res["source"] = "startup_profile"
                return res
        return {"ok": False, "err": f'Startup profile "{store["startup_profile"]}" was not found.'}

    # If the user simply pressed APPLY (for example Rainbow) without saving a
    # named startup profile, keep that exact keyboard state across app/PC starts.
    last = store.get("last_applied") or {}
    if last:
        res = apply_state(last)
        if isinstance(res, dict):
            res["source"] = "last_applied"
        return res
    return {"ok": True, "skipped": True}


def zone_info() -> dict:
    """Zonas para el modo música, leídas en el momento (CLI `zones`)."""
    mgr = AuraManager.__new__(AuraManager)
    # Sin _discover_effects: solo hace falta asusctl y las dos lecturas de zonas.
    mgr.asusctl = _find_binary(ASUSCTL_CANDIDATES)
    return mgr._zone_support()


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rog_monitor.aura")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("state")

    apply_p = sub.add_parser("apply")
    apply_p.add_argument("--json", required=True)

    save_p = sub.add_parser("save-profile")
    save_p.add_argument("--name", required=True)
    save_p.add_argument("--json", required=True)

    del_p = sub.add_parser("delete-profile")
    del_p.add_argument("--name", required=True)

    start_p = sub.add_parser("set-startup")
    start_p.add_argument("--name", default="")
    start_p.add_argument("--enabled", action="store_true")

    sub.add_parser("apply-startup")
    sub.add_parser("zones")

    args = parser.parse_args(argv)
    payload = None
    if args.cmd in ("apply", "save-profile"):
        try:
            payload = json.loads(args.json)
        except ValueError as exc:
            # el renderer espera siempre JSON en stdout, nunca un traceback
            print(json.dumps({"ok": False, "err": f"invalid JSON: {exc}"}))
            return 0
    if args.cmd == "state":
        print(json.dumps(AuraManager().snapshot(force=True)))
        return 0
    if args.cmd == "apply":
        print(json.dumps(apply_state(payload)))
        return 0
    if args.cmd == "save-profile":
        print(json.dumps(save_profile(args.name, payload)))
        return 0
    if args.cmd == "delete-profile":
        print(json.dumps(delete_profile(args.name)))
        return 0
    if args.cmd == "set-startup":
        print(json.dumps(set_startup_profile(args.name, args.enabled)))
        return 0
    if args.cmd == "apply-startup":
        print(json.dumps(apply_startup_profile()))
        return 0
    if args.cmd == "zones":
        print(json.dumps(zone_info()))
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
