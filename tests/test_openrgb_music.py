"""Music mode on external devices through OpenRGB: parsing, colours, writes, restore."""

import io
import json
import socket
import struct
import threading
import time
import unittest

from rog_monitor import openrgb_music as om


def s(text):
    raw = text.encode() + b"\0"
    return struct.pack("<H", len(raw)) + raw


def mode(name, value, colours=()):
    return (s(name) + struct.pack("<iIIIIIIII", value, 0, 0, 0, 0, 0, 0, 0, 1)
            + struct.pack("<H", len(colours)) + b"".join(struct.pack("<I", c) for c in colours))


def blob(ctype, name, location, leds, active=1, matrix=True):
    modes = [mode("Direct", 0), mode("Breathing", 3, [0x0000ff])]
    body = struct.pack("<i", ctype) + s(name) + s("desc") + s("1.0") + s("SN") + s(location)
    body += struct.pack("<Hi", len(modes), active) + b"".join(modes)
    zone = s("Keys") + struct.pack("<iIII", 2, leds, leds, leds)
    if matrix:
        h, w = 1, leds
        zone += struct.pack("<HII", 8 + 4 * h * w, h, w) + b"".join(struct.pack("<I", i) for i in range(h * w))
    else:
        zone += struct.pack("<H", 0)
    body += struct.pack("<H", 1) + zone
    body += struct.pack("<H", leds) + b"".join(s(f"Key {i}") + struct.pack("<I", i) for i in range(leds))
    body += struct.pack("<H", leds) + b"".join(bytes([i, 2 * i, 3 * i, 0]) for i in range(leds))
    return struct.pack("<I", len(body) + 4) + body


class Fake:
    """In-process OpenRGB SDK server that records every request."""

    def __init__(self, controllers):
        self.controllers = controllers
        self.requests = []
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        threading.Thread(target=self.run, daemon=True).start()

    def close(self):
        self.srv.close()

    def _recv(self, conn, n):
        buf = b""
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                return None
            buf += chunk
        return buf

    def run(self):
        conn, _ = self.srv.accept()
        with conn:
            while True:
                head = self._recv(conn, 16)
                if head is None:
                    return
                dev, pkt, size = struct.unpack("<III", head[4:])
                payload = self._recv(conn, size) if size else b""
                self.requests.append((dev, pkt, payload))
                if pkt == 0:
                    body = struct.pack("<I", len(self.controllers))
                elif pkt == 1:
                    body = self.controllers[dev]
                else:
                    continue
                conn.sendall(b"ORGB" + struct.pack("<III", dev, pkt, len(body)) + body)

    def wait(self, count, timeout=2.0):
        end = time.monotonic() + timeout
        while len(self.requests) < count and time.monotonic() < end:
            time.sleep(0.01)
        return [(d, p) for d, p, _ in self.requests]


def detect_externals(names):
    def detect(controllers=None):
        return [{"status": "openrgb_active", "openrgb_name": c["name"]} for c in controllers or []
                if c["name"] in names]
    return detect


class Parse(unittest.TestCase):
    def test_full_controller_with_matrix(self):
        info = om.parse_controller(blob(5, "Keyboard", "HID: /dev/hidraw3", 4))
        self.assertEqual((info["name"], info["type"], info["leds"], info["active_mode"]),
                         ("Keyboard", "keyboard", 4, 1))
        self.assertEqual(info["colours"][2], bytes([2, 4, 6]))
        self.assertEqual(info["mode_bytes"], mode("Breathing", 3, [0x0000ff]))

    def test_no_matrix_and_truncated(self):
        self.assertEqual(om.parse_controller(blob(6, "Mouse", "x", 2, matrix=False))["leds"], 2)
        data = blob(5, "K", "x", 4)
        with self.assertRaises((ValueError, struct.error)):
            om.parse_controller(data[:-5])

    def test_payloads(self):
        p = om.leds_payload([b"\x01\x02\x03", b"\xff\x00\x10"])
        self.assertEqual(p, struct.pack("<IH", 14, 2) + b"\x01\x02\x03\x00\xff\x00\x10\x00")
        m = mode("Breathing", 3)
        self.assertEqual(om.mode_payload(1, m), struct.pack("<Ii", 8 + len(m), 1) + m)


class Colours(unittest.TestCase):
    def test_zones_are_spread_left_to_right_and_scaled(self):
        leds = om.frame_leds({"colours": ["ff0000", "#00ff00"], "brightness": "high"}, 4)
        self.assertEqual(leds, [b"\xff\x00\x00"] * 2 + [b"\x00\xff\x00"] * 2)
        low = om.frame_leds({"colours": ["ff8000"], "brightness": "low"}, 3)
        self.assertEqual(low, [bytes([76, 38, 0])] * 3)

    def test_bad_frames_paint_nothing(self):
        for frame in (None, {}, {"colours": []}, {"colours": ["zzzzzz", "12"]}, "x"):
            self.assertIsNone(om.frame_leds(frame, 4))
        self.assertIsNone(om.frame_leds({"colours": ["ffffff"]}, 0))


class Painting(unittest.TestCase):
    def setUp(self):
        self.fake = Fake([blob(5, "Laptop keyboard", "HID: /dev/hidraw1", 3),
                          blob(5, "USB keyboard", "HID: /dev/hidraw3", 4)])
        self.addCleanup(self.fake.close)
        self.painter = om.Painter(port=self.fake.port, detect=detect_externals({"USB keyboard"}))
        self.addCleanup(self.painter.close)

    def test_only_external_devices_are_driven_and_restored(self):
        self.assertEqual(self.painter.open(), {"ok": True, "devices": ["USB keyboard"]})
        frame = {"colours": ["ff0000"], "brightness": "high"}
        self.assertEqual(self.painter.paint(frame, now=1.0), 1)
        self.assertEqual(self.painter.paint({"colours": ["00ff00"]}, now=1.01), 0)  # too soon
        self.assertEqual(self.painter.paint({"colours": ["00ff00"]}, now=1.1), 1)
        self.assertEqual(self.painter.paint({"colours": ["00ff00"]}, now=2.0), 0)  # unchanged
        self.painter.restore()
        reqs = self.fake.wait(10)
        self.assertEqual(reqs[:4], [(0, 50), (0, 0), (0, 1), (1, 1)])
        # Custom mode, two frames, saved colours, saved mode: all on device 1 only.
        self.assertEqual(reqs[4:], [(1, 1100), (1, 1050), (1, 1050), (1, 1050), (1, 1101)])
        restore_leds = self.fake.requests[-2][2]
        self.assertEqual(restore_leds, om.leds_payload([bytes([i, 2 * i, 3 * i]) for i in range(4)]))
        self.assertEqual(self.fake.requests[-1][2], om.mode_payload(1, mode("Breathing", 3, [0x0000ff])))
        self.assertIsNone(self.painter.sock)

    def test_nothing_external_means_no_writes(self):
        painter = om.Painter(port=self.fake.port, detect=detect_externals(set()))
        self.assertEqual(painter.open(), {"ok": False, "reason": "no_devices"})
        self.assertEqual([p for _, p in self.fake.wait(4)], [50, 0, 1, 1])
        self.assertEqual(painter.paint({"colours": ["ffffff"]}), 0)

    def test_server_not_running(self):
        s_ = socket.socket()
        s_.bind(("127.0.0.1", 0))
        port = s_.getsockname()[1]
        s_.close()
        self.assertEqual(om.Painter(port=port).open(), {"ok": False, "reason": "openrgb_not_running"})


class Run(unittest.TestCase):
    def test_reads_frames_until_eof_then_restores(self):
        fake = Fake([blob(6, "Mouse", "HID: /dev/hidraw5", 2)])
        self.addCleanup(fake.close)
        painter = om.Painter(port=fake.port, detect=detect_externals({"Mouse"}))
        out = io.StringIO()
        lines = [json.dumps({"colours": ["ff0000"], "brightness": "med"}) + "\n", "not json\n",
                 "x" * 5000 + "\n"]
        self.assertEqual(om.run(stdin=iter(lines), stdout=out, painter=painter), 0)
        self.assertEqual(json.loads(out.getvalue()), {"ok": True, "devices": ["Mouse"]})
        self.assertEqual([p for _, p in fake.wait(7)], [50, 0, 1, 1100, 1050, 1050, 1101])

    def test_reports_why_it_did_nothing(self):
        out = io.StringIO()
        painter = om.Painter(port=1, connect=lambda *a, **k: (_ for _ in ()).throw(OSError()))
        om.run(stdin=iter([]), stdout=out, painter=painter)
        self.assertEqual(json.loads(out.getvalue()), {"ok": False, "reason": "openrgb_not_running"})


if __name__ == "__main__":
    unittest.main()
