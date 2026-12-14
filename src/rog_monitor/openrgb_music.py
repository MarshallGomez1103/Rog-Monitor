"""Music mode on external keyboards and mice, through OpenRGB's SDK server.

The desktop app's music engine already turns the audio into a frame
(``{"colours": ["rrggbb", ...], "brightness": "low"|"med"|"high"}``). This
helper takes those frames, one JSON line each on stdin, and paints them on the
external devices that OpenRGB already controls (the ones ``rgb_devices.detect``
marks ``openrgb_active``: USB or Bluetooth keyboards and mice, never the
laptop's own keyboard, which the music engine drives itself).

Nothing is tied to a model: whatever OpenRGB drives, this drives, and only
through OpenRGB (``127.0.0.1:6742``); no HID packet is ever sent from here.
On start it saves each device's mode and colours and switches it to OpenRGB's
custom (direct) mode; when stdin closes, or on SIGTERM, it puts the saved
colours and mode back.

stdout: one JSON line at start, ``{"ok": true, "devices": [...]}`` or
``{"ok": false, "reason": "..."}``, then nothing more.
"""

from __future__ import annotations

import json
import signal
import socket
import struct
import sys
import time

from . import rgb_devices as rd

PKT_UPDATELEDS = 1050
PKT_UPDATEMODE = 1101
PKT_SETCUSTOMMODE = 1100
MIN_GAP_S = 0.03            # at most ~33 writes per second per device
BRIGHTNESS = {"low": 0.3, "med": 0.65, "high": 1.0}
_HEX = set("0123456789abcdefABCDEF")


# ---------------------------------------------------------------- protocol 0

def _skip_string(data: bytes, pos: int) -> int:
    (length,) = struct.unpack_from("<H", data, pos)
    if pos + 2 + length > len(data):
        raise ValueError("short string")
    return pos + 2 + length


def parse_controller(data: bytes) -> dict:
    """Protocol-0 controller data: header, active mode (with its raw bytes),
    LED count and current colours."""
    info = rd.parse_controller_header(data)
    pos = 8
    for _ in range(5):  # name, description, version, serial, location
        pos = _skip_string(data, pos)
    (num_modes,) = struct.unpack_from("<H", data, pos)
    (active_mode,) = struct.unpack_from("<i", data, pos + 2)
    pos += 6
    modes = []
    for _ in range(num_modes):
        start = pos
        pos = _skip_string(data, pos)
        pos += 4 * 9                                   # value .. color_mode
        (num_colors,) = struct.unpack_from("<H", data, pos)
        pos += 2 + 4 * num_colors
        if pos > len(data):
            raise ValueError("short mode")
        modes.append(data[start:pos])
    (num_zones,) = struct.unpack_from("<H", data, pos)
    pos += 2
    for _ in range(num_zones):
        pos = _skip_string(data, pos)
        pos += 4 * 4                                   # type, leds min, max, count
        (matrix_len,) = struct.unpack_from("<H", data, pos)
        pos += 2 + matrix_len
    (num_leds,) = struct.unpack_from("<H", data, pos)
    pos += 2
    for _ in range(num_leds):
        pos = _skip_string(data, pos) + 4
    (num_colors,) = struct.unpack_from("<H", data, pos)
    pos += 2
    raw = data[pos:pos + 4 * num_colors]
    if len(raw) < 4 * num_colors:
        raise ValueError("short colours")
    colours = [raw[i:i + 3] for i in range(0, len(raw), 4)]
    info.update(active_mode=active_mode,
                mode_bytes=modes[active_mode] if 0 <= active_mode < len(modes) else None,
                leds=num_colors, colours=colours)
    return info


def leds_payload(colours: list[bytes]) -> bytes:
    body = struct.pack("<H", len(colours)) + b"".join(c[:3].ljust(3, b"\0") + b"\0" for c in colours)
    return struct.pack("<I", 4 + len(body)) + body


def mode_payload(index: int, mode_bytes: bytes) -> bytes:
    return struct.pack("<Ii", 8 + len(mode_bytes), index) + mode_bytes


# ------------------------------------------------------------------- colours

def _hex_rgb(value) -> tuple[int, int, int] | None:
    text = str(value or "").lstrip("#")
    if len(text) != 6 or not set(text) <= _HEX:
        return None
    return int(text[0:2], 16), int(text[2:4], 16), int(text[4:6], 16)


def frame_leds(frame: dict, leds: int) -> list[bytes] | None:
    """The frame's zone colours spread over `leds` LEDs (left zone on the first
    LEDs), scaled by the frame's brightness. None for a malformed frame."""
    if leds <= 0 or not isinstance(frame, dict):
        return None
    colours = [c for c in (_hex_rgb(v) for v in (frame.get("colours") or [])[:16]) if c]
    if not colours:
        return None
    scale = BRIGHTNESS.get(frame.get("brightness"), 1.0)
    scaled = [bytes(min(255, round(x * scale)) for x in rgb) for rgb in colours]
    n = len(scaled)
    return [scaled[min(n - 1, i * n // leds)] for i in range(leds)]


# -------------------------------------------------------------------- client

class Painter:
    """One connection to OpenRGB, the external devices it drives, and how to put
    them back."""

    def __init__(self, host: str = "127.0.0.1", port: int = rd.OPENRGB_PORT,
                 timeout: float = 1.0, connect=socket.create_connection,
                 detect=rd.detect):
        self.host, self.port, self.timeout = host, port, timeout
        self._connect = connect
        self._detect = detect
        self.sock = None
        self.devices: list[dict] = []
        self._last: dict[int, list[bytes]] = {}
        self._last_at: dict[int, float] = {}

    def _send(self, dev: int, pkt: int, payload: bytes = b"") -> None:
        self.sock.sendall(rd._packet(dev, pkt, payload))

    def open(self) -> dict:
        try:
            self.sock = self._connect((self.host, self.port), timeout=self.timeout)
        except OSError:
            return {"ok": False, "reason": "openrgb_not_running"}
        try:
            self.sock.settimeout(self.timeout)
            self._send(0, rd._PKT_SET_CLIENT_NAME, b"ROG Monitor music\0")
            self._send(0, rd._PKT_REQUEST_CONTROLLER_COUNT)
            (count,) = struct.unpack("<I", rd._read_reply(self.sock, rd._PKT_REQUEST_CONTROLLER_COUNT)[:4])
            controllers = []
            for idx in range(min(count, rd._MAX_CONTROLLERS)):
                self._send(idx, rd._PKT_REQUEST_CONTROLLER_DATA)
                data = rd._read_reply(self.sock, rd._PKT_REQUEST_CONTROLLER_DATA)
                try:
                    info = parse_controller(data)
                except (ValueError, struct.error):
                    continue
                info["index"] = idx
                controllers.append(info)
            externals = {d["openrgb_name"] for d in self._detect(controllers=controllers)
                         if d.get("status") == "openrgb_active" and d.get("openrgb_name")}
            self.devices = [c for c in controllers if c["name"] in externals and c["leds"] > 0]
            if not self.devices:
                self.close()
                return {"ok": False, "reason": "no_devices"}
            for dev in self.devices:
                self._send(dev["index"], PKT_SETCUSTOMMODE)
            return {"ok": True, "devices": [d["name"] for d in self.devices]}
        except (OSError, ValueError, struct.error):
            self.close()
            return {"ok": False, "reason": "openrgb_error"}

    def paint(self, frame: dict, now: float | None = None) -> int:
        """Writes the frame to every device that needs it; returns how many were written."""
        if self.sock is None:
            return 0
        now = time.monotonic() if now is None else now
        written = 0
        for dev in self.devices:
            idx = dev["index"]
            leds = frame_leds(frame, dev["leds"])
            if leds is None or leds == self._last.get(idx):
                continue
            if now - self._last_at.get(idx, -1.0) < MIN_GAP_S:
                continue
            try:
                self._send(idx, PKT_UPDATELEDS, leds_payload(leds))
            except OSError:
                self.close()
                return written
            self._last[idx] = leds
            self._last_at[idx] = now
            written += 1
        return written

    def restore(self) -> None:
        """Saved colours, then the saved mode, on every device (best effort)."""
        if self.sock is None:
            return
        for dev in self.devices:
            try:
                if dev["colours"]:
                    self._send(dev["index"], PKT_UPDATELEDS, leds_payload(dev["colours"]))
                if dev["mode_bytes"] is not None:
                    self._send(dev["index"], PKT_UPDATEMODE,
                               mode_payload(dev["active_mode"], dev["mode_bytes"]))
            except OSError:
                break
        self.close()

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.close()
            except OSError:
                pass
        self.sock = None


def run(stdin=None, stdout=None, painter: Painter | None = None) -> int:
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    painter = painter or Painter()
    status = painter.open()
    stdout.write(json.dumps(status) + "\n")
    stdout.flush()
    if not status["ok"]:
        return 0

    def _term(signum, frame):
        raise KeyboardInterrupt

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _term)
    try:
        for line in stdin:
            if len(line) > 4096:
                continue
            try:
                frame = json.loads(line)
            except ValueError:
                continue
            painter.paint(frame)
            if painter.sock is None:
                break
    except KeyboardInterrupt:
        pass
    finally:
        painter.restore()
    return 0


if __name__ == "__main__":
    sys.exit(run())
