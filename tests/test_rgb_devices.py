"""External RGB detection: fake sysfs and a fake OpenRGB SDK server.

Nothing touches a real device: the detector only reads sysfs files and the
OpenRGB client only asks for the controller list.
"""

import socket
import struct
import tempfile
import threading
import unittest
from pathlib import Path

from rog_monitor import rgb_devices as rd

# Report descriptors (trimmed to their top-level collections).
KEYBOARD = bytes([0x05, 0x01, 0x09, 0x06, 0xA1, 0x01, 0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x81, 0x02, 0xC0])
MOUSE = bytes([0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00, 0x81, 0x02, 0xC0, 0xC0])
VENDOR = bytes([0x06, 0x00, 0xFF, 0x09, 0x01, 0xA1, 0x01, 0x15, 0x00, 0x81, 0x02, 0xC0])
CONSUMER = bytes([0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01, 0x81, 0x02, 0xC0])
LAMPARRAY = bytes([0x05, 0x59, 0x09, 0x01, 0xA1, 0x01, 0xC0])
# A 4-byte Usage carries its own page (vendor page FF31, usage 0074).
VENDOR_EXT = bytes([0x0B, 0x74, 0x00, 0x31, 0xFF, 0xA1, 0x01, 0xC0])


def hid(root, node, bus, vid, pid, name, phys, desc):
    d = Path(root) / node / "device"
    d.mkdir(parents=True)
    (d / "uevent").write_text(
        f"DRIVER=hid-generic\nHID_ID={bus}:0000{vid}:0000{pid}\nHID_NAME={name}\nHID_PHYS={phys}\n")
    if desc is not None:
        (d / "report_descriptor").write_bytes(desc)


class Descriptor(unittest.TestCase):
    def test_collections_and_roles(self):
        self.assertEqual(rd.descriptor_collections(KEYBOARD), [(1, 6)])
        self.assertEqual(rd.descriptor_collections(MOUSE), [(1, 2)])  # the nested physical one is not top level
        self.assertEqual(rd.descriptor_collections(VENDOR), [(0xFF00, 1)])
        self.assertEqual(rd.descriptor_collections(VENDOR_EXT), [(0xFF31, 0x74)])
        self.assertEqual(rd.interface_roles(rd.descriptor_collections(KEYBOARD + VENDOR + LAMPARRAY + CONSUMER)),
                         {"keyboard", "vendor", "lamparray"})

    def test_malformed_descriptors_do_not_raise(self):
        for data in (b"", b"\x05", b"\xfe", b"\xfe\x10\x00", bytes(range(256)), b"\xa1" * 50 + b"\xc0" * 80):
            rd.descriptor_collections(data)


class Detect(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_generic_detection_groups_interfaces_and_uses_families(self):
        # A Sonix keyboard: keyboard + vendor interface on the same USB port.
        hid(self.root, "hidraw3", "0003", "0C45", "1234", "Some Brand Keyboard", "usb-0000:00:14.0-2/input0", KEYBOARD)
        hid(self.root, "hidraw4", "0003", "0C45", "1234", "Some Brand Keyboard", "usb-0000:00:14.0-2/input1", VENDOR + CONSUMER)
        # A Sinowealth keyboard (family to be careful with).
        hid(self.root, "hidraw5", "0003", "258A", "00AB", "Gaming KB", "usb-0000:00:14.0-3/input0", KEYBOARD + VENDOR)
        # An unknown vendor mouse with a vendor interface.
        hid(self.root, "hidraw6", "0003", "1A2B", "3C4D", "RGB Mouse", "usb-0000:00:14.0-4/input0", MOUSE + VENDOR_EXT)
        # A plain office keyboard (no vendor interface, unknown vendor): not listed.
        hid(self.root, "hidraw7", "0003", "4E5F", "0001", "Office KB", "usb-0000:00:14.0-5/input0", KEYBOARD)
        # The laptop's own ASUS keyboard: asusctl's job, not listed.
        hid(self.root, "hidraw0", "0003", "0B05", "19B6", "ASUSTeK Computer Inc. N-KEY Device", "usb-0000:00:14.0-6/input0", KEYBOARD + VENDOR)
        # A standard LampArray keyboard over Bluetooth.
        hid(self.root, "hidraw8", "0005", "AAAA", "BBBB", "BT Lamp KB", "aa:bb:cc:dd:ee:ff", KEYBOARD + LAMPARRAY)
        # Broken entries are skipped.
        (self.root / "hidraw9" / "device").mkdir(parents=True)
        hid(self.root, "hidraw10", "0018", "1111", "2222", "I2C touchpad", "i2c-ELAN", MOUSE + VENDOR)

        found = rd.detect(self.root, controllers=None)
        self.assertEqual([(d["vid_pid"], d["kind"], d["status"], d["link"]) for d in found], [
            ("aaaa:bbbb", "keyboard", "lamparray", "bluetooth"),
            ("258a:00ab", "keyboard", "careful", "usb"),
            ("0c45:1234", "keyboard", "openrgb_likely", "usb"),
            ("1a2b:3c4d", "mouse", "detected", "usb"),
        ])
        sonix = found[2]
        self.assertEqual(sonix["hidraw"], ["hidraw3", "hidraw4"])
        self.assertEqual(sonix["family"], "Sonix")
        self.assertEqual(sonix["name"], "Some Brand Keyboard")
        self.assertFalse(any(d["supported"] for d in found))

    def test_openrgb_controllers_mark_what_they_control(self):
        hid(self.root, "hidraw4", "0003", "320F", "5000", "KB", "usb-1/input0", KEYBOARD)
        hid(self.root, "hidraw5", "0003", "320F", "5000", "KB", "usb-1/input1", VENDOR)
        controllers = [{"name": "Other", "location": "HID: /dev/hidraw45"},
                       {"name": "EVision Keyboard", "location": "HID: /dev/hidraw5"}]
        (dev,) = rd.detect(self.root, controllers=controllers)
        self.assertEqual(dev["status"], "openrgb_active")
        self.assertTrue(dev["supported"])
        self.assertEqual(dev["openrgb_name"], "EVision Keyboard")
        # hidraw45 must not match hidraw4.
        (dev,) = rd.detect(self.root, controllers=controllers[:1])
        self.assertEqual(dev["status"], "openrgb_likely")

    def test_missing_root(self):
        self.assertEqual(rd.detect(self.root / "nope"), [])


def controller_blob(ctype, name, location):
    def s(text):
        raw = text.encode() + b"\0"
        return struct.pack("<H", len(raw)) + raw
    body = struct.pack("<i", ctype) + s(name) + s("desc") + s("1.0") + s("SN") + s(location) + b"\x00" * 10
    return struct.pack("<I", len(body) + 4) + body


class FakeOpenRgb:
    def __init__(self, controllers):
        self.controllers = controllers
        self.requests = []
        self.srv = socket.socket()
        self.srv.bind(("127.0.0.1", 0))
        self.srv.listen(1)
        self.port = self.srv.getsockname()[1]
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        conn, _ = self.srv.accept()
        with conn:
            while True:
                head = b""
                while len(head) < 16:
                    chunk = conn.recv(16 - len(head))
                    if not chunk:
                        return
                    head += chunk
                dev, pkt, size = struct.unpack("<III", head[4:])
                payload = conn.recv(size) if size else b""
                self.requests.append((dev, pkt, payload))
                if pkt == 0:
                    body = struct.pack("<I", len(self.controllers))
                elif pkt == 1:
                    body = controller_blob(*self.controllers[dev])
                else:
                    continue
                conn.sendall(b"ORGB" + struct.pack("<III", dev, pkt, len(body)) + body)


class OpenRgbClient(unittest.TestCase):
    def test_lists_controllers_read_only(self):
        fake = FakeOpenRgb([(5, "Redragon Keyboard", "HID: /dev/hidraw3"), (6, "Mouse", "HID: /dev/hidraw7")])
        out = rd.openrgb_controllers(port=fake.port)
        self.assertEqual([(c["index"], c["name"], c["type"], c["location"]) for c in out], [
            (0, "Redragon Keyboard", "keyboard", "HID: /dev/hidraw3"),
            (1, "Mouse", "mouse", "HID: /dev/hidraw7"),
        ])
        # Only the client name, the count and each controller's data were asked for.
        self.assertEqual([p for _, p, _ in fake.requests], [50, 0, 1, 1])

    def test_not_running_or_garbage(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        s.close()
        self.assertIsNone(rd.openrgb_controllers(port=port))
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)

        def garbage():
            conn, _ = srv.accept()
            conn.recv(64)
            conn.sendall(b"HTTP/1.1 400 Bad\r\n\r\n")
            conn.close()
        threading.Thread(target=garbage, daemon=True).start()
        self.assertIsNone(rd.openrgb_controllers(port=srv.getsockname()[1]))
        srv.close()


if __name__ == "__main__":
    unittest.main()
