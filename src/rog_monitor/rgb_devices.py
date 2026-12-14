"""External RGB peripherals: generic, read-only detection.

Nothing here is tied to one model. A device is recognised from what the
kernel already exposes in sysfs, without opening it:

* ``/sys/class/hidraw/hidrawN/device/uevent``: bus, vendor and product ids,
  the name the device reports and its physical path (to group interfaces);
* ``.../report_descriptor``: what each interface is (keyboard, mouse, a
  vendor-defined control interface, a standard HID LampArray).

The vendor id gives the chip family (Sonix, EVision, Holtek, Sinowealth...),
which tells whether OpenRGB usually drives it. When OpenRGB's SDK server is
running, its controller list says which devices it really controls (matched
by their ``/dev/hidrawN`` node). This module never writes to a device and never
sends a probe packet: some families (Sinowealth among them) can be damaged by
the wrong command.
"""

from __future__ import annotations

import re
import socket
import struct
from pathlib import Path

HIDRAW_ROOT = "/sys/class/hidraw"

# Chip / brand families by USB vendor id. "openrgb": OpenRGB supports many
# devices of this family; "careful": some models of this family can be damaged
# by third-party tools, so ROG Monitor only shows them.
FAMILIES = {
    "0c45": ("Sonix", "openrgb"),
    "320f": ("EVision", "openrgb"),
    "04d9": ("Holtek", "openrgb"),
    "258a": ("Sinowealth", "careful"),
    "1532": ("Razer", "openrgb"),
    "046d": ("Logitech", "openrgb"),
    "1038": ("SteelSeries", "openrgb"),
    "1b1c": ("Corsair", "openrgb"),
    "0951": ("HyperX", "openrgb"),
    "03f0": ("HyperX", "openrgb"),
    "1e7d": ("Roccat", "openrgb"),
    "3434": ("Keychron", "openrgb"),
    "2516": ("Cooler Master", "openrgb"),
    "0b05": ("ASUS", "openrgb"),
}

BUSES = {"0003": "usb", "0005": "bluetooth"}

# OpenRGB SDK (protocol 0: we never ask for a newer one, so the reply layout is fixed).
OPENRGB_PORT = 6742
_PKT_REQUEST_CONTROLLER_COUNT = 0
_PKT_REQUEST_CONTROLLER_DATA = 1
_PKT_SET_CLIENT_NAME = 50
_MAX_CONTROLLERS = 64
_MAX_PACKET = 4 * 1024 * 1024
OPENRGB_TYPES = {5: "keyboard", 6: "mouse", 7: "mousemat", 8: "headset", 18: "keypad"}


# --------------------------------------------------------------- HID descriptor

def descriptor_collections(data: bytes) -> list[tuple[int, int]]:
    """(usage page, usage) of every top-level application collection.

    A minimal walk over HID short items; long items are skipped. Malformed
    data just ends the walk.
    """
    out: list[tuple[int, int]] = []
    page = 0
    usage = None
    depth = 0
    i = 0
    n = len(data)
    while i < n:
        prefix = data[i]
        if prefix == 0xFE:  # long item: size, tag, data
            if i + 1 >= n:
                break
            i += 3 + data[i + 1]
            continue
        size = (0, 1, 2, 4)[prefix & 0x03]
        if i + 1 + size > n:
            break
        value = int.from_bytes(data[i + 1:i + 1 + size], "little")
        kind = (prefix >> 2) & 0x03
        tag = prefix >> 4
        i += 1 + size
        if kind == 1 and tag == 0:  # Global: Usage Page
            page = value
        elif kind == 2 and tag == 0 and usage is None:  # Local: Usage (first one)
            # A 4-byte Usage carries its own page in the high 16 bits.
            usage = (value >> 16, value & 0xFFFF) if size == 4 else (None, value)
        elif kind == 0:  # Main item
            if tag == 0x0A:  # Collection
                if depth == 0 and usage is not None:
                    out.append((page if usage[0] is None else usage[0], usage[1]))
                depth += 1
            elif tag == 0x0C:  # End Collection
                depth = max(0, depth - 1)
            usage = None
    return out


def interface_roles(collections: list[tuple[int, int]]) -> set[str]:
    roles = set()
    for page, usage in collections:
        if page == 0x01 and usage == 0x06:
            roles.add("keyboard")
        elif page == 0x01 and usage == 0x02:
            roles.add("mouse")
        elif page == 0x59 and usage == 0x01:
            roles.add("lamparray")
        elif page >= 0xFF00:
            roles.add("vendor")
    return roles


# --------------------------------------------------------------------- sysfs

def _uevent(text: str) -> dict:
    out = {}
    for line in text.splitlines():
        key, sep, value = line.partition("=")
        if sep:
            out[key.strip()] = value.strip()
    return out


def scan_hidraw(root: str | Path = HIDRAW_ROOT) -> list[dict]:
    """One entry per hidraw node: ids, name, physical path and roles."""
    nodes = []
    base = Path(root)
    try:
        entries = sorted(base.iterdir(), key=lambda p: p.name)
    except OSError:
        return []
    for node in entries:
        if not node.name.startswith("hidraw"):
            continue
        try:
            ev = _uevent((node / "device" / "uevent").read_text(errors="replace"))
        except OSError:
            continue
        m = re.fullmatch(r"([0-9A-Fa-f]{4}):0000([0-9A-Fa-f]{4}):0000([0-9A-Fa-f]{4})", ev.get("HID_ID", ""))
        if not m:
            continue
        try:
            desc = (node / "device" / "report_descriptor").read_bytes()
        except OSError:
            desc = b""
        nodes.append({
            "node": node.name,
            "bus": m.group(1).upper(),
            "vid": m.group(2).lower(),
            "pid": m.group(3).lower(),
            "name": ev.get("HID_NAME", "").strip(),
            "phys": ev.get("HID_PHYS", "").strip(),
            "roles": interface_roles(descriptor_collections(desc)),
        })
    return nodes


def _is_internal_asus(dev: dict) -> bool:
    # The laptop's own keyboard is driven by asusctl, not listed here.
    return dev["vid"] == "0b05" and ("n-key" in dev["name"].lower() or "i2c" in dev["phys"].lower())


def group_devices(nodes: list[dict]) -> list[dict]:
    """Interfaces of the same physical device grouped together."""
    groups: dict[tuple, dict] = {}
    for n in nodes:
        phys = n["phys"].split("/input")[0]
        key = (n["bus"], n["vid"], n["pid"], phys)
        g = groups.setdefault(key, {
            "bus": n["bus"], "vid": n["vid"], "pid": n["pid"], "phys": phys,
            "names": [], "nodes": [], "roles": set(),
        })
        if n["name"] and n["name"] not in g["names"]:
            g["names"].append(n["name"])
        g["nodes"].append(n["node"])
        g["roles"] |= n["roles"]
    return list(groups.values())


# ------------------------------------------------------------------- OpenRGB

def _recv_exact(sock, size: int) -> bytes:
    buf = b""
    while len(buf) < size:
        chunk = sock.recv(size - len(buf))
        if not chunk:
            raise OSError("connection closed")
        buf += chunk
    return buf


def _packet(dev: int, pkt: int, payload: bytes = b"") -> bytes:
    return b"ORGB" + struct.pack("<III", dev, pkt, len(payload)) + payload


def _read_reply(sock, want_pkt: int) -> bytes:
    head = _recv_exact(sock, 16)
    if head[:4] != b"ORGB":
        raise OSError("bad magic")
    _dev, pkt, size = struct.unpack("<III", head[4:])
    if size > _MAX_PACKET:
        raise OSError("packet too large")
    body = _recv_exact(sock, size)
    if pkt != want_pkt:
        raise OSError("unexpected packet")
    return body


def _read_string(data: bytes, pos: int) -> tuple[str, int]:
    (length,) = struct.unpack_from("<H", data, pos)
    pos += 2
    raw = data[pos:pos + length]
    if len(raw) < length:
        raise ValueError("short string")
    return raw.rstrip(b"\0").decode("utf-8", "replace"), pos + length


def parse_controller_header(data: bytes) -> dict:
    """Name, type and location of a protocol-0 controller data reply."""
    pos = 4  # data_size
    (ctype,) = struct.unpack_from("<i", data, pos)
    pos += 4
    name, pos = _read_string(data, pos)
    description, pos = _read_string(data, pos)
    _version, pos = _read_string(data, pos)
    _serial, pos = _read_string(data, pos)
    location, pos = _read_string(data, pos)
    return {"name": name, "description": description, "type": OPENRGB_TYPES.get(ctype, "other"), "location": location}


def openrgb_controllers(host: str = "127.0.0.1", port: int = OPENRGB_PORT, timeout: float = 0.5) -> list[dict] | None:
    """Controllers OpenRGB's SDK server lists, or None when it is not running.

    Read only: asks for the count and each controller's description, nothing else.
    """
    try:
        sock = socket.create_connection((host, port), timeout=timeout)
    except OSError:
        return None
    try:
        sock.settimeout(timeout)
        sock.sendall(_packet(0, _PKT_SET_CLIENT_NAME, b"ROG Monitor\0"))
        sock.sendall(_packet(0, _PKT_REQUEST_CONTROLLER_COUNT))
        (count,) = struct.unpack("<I", _read_reply(sock, _PKT_REQUEST_CONTROLLER_COUNT)[:4])
        out = []
        for idx in range(min(count, _MAX_CONTROLLERS)):
            sock.sendall(_packet(idx, _PKT_REQUEST_CONTROLLER_DATA))
            info = parse_controller_header(_read_reply(sock, _PKT_REQUEST_CONTROLLER_DATA))
            info["index"] = idx
            out.append(info)
        return out
    except (OSError, ValueError, struct.error):
        return None
    finally:
        sock.close()


# -------------------------------------------------------------------- result

def _status(dev: dict, family: tuple | None, controlled: dict | None) -> str:
    if controlled:
        return "openrgb_active"
    if family and family[1] == "careful":
        return "careful"
    if family and family[1] == "openrgb":
        return "openrgb_likely"
    if "lamparray" in dev["roles"]:
        return "lamparray"
    return "detected"


def detect(root: str | Path = HIDRAW_ROOT, controllers: list[dict] | None = None) -> list[dict]:
    """External RGB keyboards and mice, generic (no model list)."""
    out = []
    for dev in group_devices(scan_hidraw(root)):
        if dev["bus"] not in BUSES:
            continue
        name = dev["names"][0] if dev["names"] else ""
        if _is_internal_asus({"vid": dev["vid"], "name": name, "phys": dev["phys"]}):
            continue
        family = FAMILIES.get(dev["vid"])
        roles = dev["roles"]
        kind = "keyboard" if "keyboard" in roles else ("mouse" if "mouse" in roles else "other")
        rgb_hint = bool(roles & {"vendor", "lamparray"}) or family is not None
        if kind == "other" or not rgb_hint:
            continue
        nodes = sorted(dev["nodes"], key=lambda s: int(s[6:]) if s[6:].isdigit() else 0)
        controlled = None
        for c in controllers or []:
            loc = c.get("location", "")
            if any(re.search(rf"/dev/{re.escape(node)}\b", loc) for node in nodes):
                controlled = c
                break
        status = _status(dev, family, controlled)
        out.append({
            "name": name or (family[0] if family else f"{dev['vid']}:{dev['pid']}"),
            "vid_pid": f"{dev['vid']}:{dev['pid']}",
            "link": BUSES[dev["bus"]],
            "kind": kind,
            "family": family[0] if family else None,
            "status": status,
            "supported": status == "openrgb_active",
            "openrgb_name": controlled["name"] if controlled else None,
            "lamparray": "lamparray" in roles,
            "hidraw": nodes,
        })
    return sorted(out, key=lambda d: (d["kind"] != "keyboard", d["name"].lower(), d["vid_pid"]))
