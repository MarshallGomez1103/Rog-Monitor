"""Unit tests for pure per-interface network / Wi-Fi / VPN telemetry in sysinfo."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import sysinfo

NET_DEV_HEADER = (
    "Inter-|   Receive                                                |  Transmit\n"
    " face |bytes    packets errs drop fifo frame compressed multicast|"
    "bytes    packets errs drop fifo colls carrier compressed\n"
)

WIRELESS_HEADER = (
    "Inter-| sta-|   Quality        |   Discarded packets               | Missed | WE\n"
    " face | tus | link level noise |  nwid  crypt   frag  retry   misc | beacon | 22\n"
)


def _net_dev_line(iface: str, rx: int, tx: int) -> str:
    return f"{iface:>6}: {rx} 10 0 0 0 0 0 0 {tx} 10 0 0 0 0 0 0\n"


class NetIfacesTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.sys_net = self.root / "sys" / "class" / "net"
        self.proc_net = self.root / "proc" / "net"
        self.sys_net.mkdir(parents=True)
        self.proc_net.mkdir(parents=True)
        self.dev_path = self.proc_net / "dev"
        self.wireless_path = self.proc_net / "wireless"

    def _mk_iface(
        self,
        name: str,
        *,
        operstate: str | None = "up",
        carrier: str | None = "1",
        speed: str | None = None,
        mtu: str | None = "1500",
        mac: str | None = "aa:bb:cc:dd:ee:01",
        driver: str | None = None,
        wireless_dir: bool = False,
        phy80211_dir: bool = False,
        tun_flags: str | None = None,
        uevent: str | None = None,
        flags: str | None = None,
        has_device: bool = False,
    ) -> Path:
        d = self.sys_net / name
        d.mkdir(parents=True, exist_ok=True)
        if operstate is not None:
            (d / "operstate").write_text(operstate + "\n")
        if carrier is not None:
            (d / "carrier").write_text(carrier + "\n")
        if speed is not None:
            (d / "speed").write_text(speed + "\n")
        if mtu is not None:
            (d / "mtu").write_text(mtu + "\n")
        if mac is not None:
            (d / "address").write_text(mac + "\n")
        if flags is not None:
            (d / "flags").write_text(flags + "\n")
        if wireless_dir:
            (d / "wireless").mkdir()
        if phy80211_dir:
            (d / "phy80211").mkdir()
        if tun_flags is not None:
            (d / "tun_flags").write_text(tun_flags + "\n")
        if uevent is not None:
            (d / "uevent").write_text(uevent)
        if has_device or driver is not None:
            dev = d / "device"
            dev.mkdir(exist_ok=True)
            if driver is not None:
                drv_target = self.root / "drivers" / driver
                drv_target.mkdir(parents=True, exist_ok=True)
                (dev / "driver").symlink_to(drv_target)
        return d

    def test_classifies_wifi_ethernet_tailscale_wireguard_openvpn_and_skips_lo(self):
        self._mk_iface("lo", operstate="unknown", mac="00:00:00:00:00:00", mtu="65536")
        self._mk_iface(
            "wlan0",
            operstate="up",
            carrier="1",
            speed="1201",
            mtu="1500",
            mac="a4:11:22:33:44:55",
            driver="mt7921e",
            wireless_dir=True,
        )
        self._mk_iface(
            "enp4s0",
            operstate="down",
            carrier="0",
            speed="-1",
            mtu="1500",
            mac="9c:11:22:33:44:01",
            driver="r8169",
            has_device=True,
        )
        self._mk_iface(
            "tailscale0",
            operstate="unknown",
            carrier="1",
            mtu="1280",
            mac="00:00:00:00:00:00",
            tun_flags="0x5101",
            flags="0x1091",
        )
        self._mk_iface(
            "wg0",
            operstate="unknown",
            carrier="1",
            mtu="1420",
            mac="",
            uevent="DEVTYPE=wireguard\nINTERFACE=wg0\n",
            flags="0x91",
        )
        self._mk_iface(
            "vpn0",
            operstate="unknown",
            carrier="1",
            mtu="1420",
            mac="",
            uevent="DEVTYPE=wireguard\n",
            flags="0x91",
        )
        self._mk_iface(
            "tun0",
            operstate="unknown",
            carrier="1",
            mtu="1500",
            mac="",
            tun_flags="0x1001",
            flags="0x1091",
        )

        self.dev_path.write_text(
            NET_DEV_HEADER
            + _net_dev_line("lo", 99999, 99999)
            + _net_dev_line("wlan0", 1_000_000, 200_000)
            + _net_dev_line("enp4s0", 0, 0)
            + _net_dev_line("tailscale0", 50_000, 10_000)
            + _net_dev_line("wg0", 4_000, 2_000)
            + _net_dev_line("vpn0", 1_000, 500)
            + _net_dev_line("tun0", 8_000, 4_000)
        )
        self.wireless_path.write_text(
            WIRELESS_HEADER + " wlan0: 0000   58.  -52.  -256        0      0      0      0      0        0\n"
        )

        now = [100.0]
        with mock.patch.object(subprocess, "run", side_effect=AssertionError("no subprocess")):
            rd = sysinfo.NetIfacesReader(
                str(self.sys_net),
                str(self.dev_path),
                str(self.wireless_path),
                clock=lambda: now[0],
            )
            first = rd.read()

        by = {item["iface"]: item for item in first}
        self.assertNotIn("lo", by)
        self.assertEqual(set(by), {"wlan0", "enp4s0", "tailscale0", "wg0", "vpn0", "tun0"})

        w = by["wlan0"]
        self.assertEqual(w["kind"], "wifi")
        self.assertIsNone(w["vpn_kind"])
        self.assertEqual(w["operstate"], "up")
        self.assertIs(w["link_up"], True)
        self.assertIsNone(w["rx_kbs"])
        self.assertIsNone(w["tx_kbs"])
        self.assertEqual(w["rx_bytes"], 1_000_000)
        self.assertEqual(w["tx_bytes"], 200_000)
        self.assertEqual(w["speed_mbps"], 1201)
        self.assertEqual(w["mtu"], 1500)
        self.assertEqual(w["mac"], "a4:11:22:33:44:55")
        self.assertEqual(w["driver"], "mt7921e")
        self.assertEqual(w["signal_dbm"], -52)

        e = by["enp4s0"]
        self.assertEqual(e["kind"], "ethernet")
        self.assertIsNone(e["vpn_kind"])
        self.assertEqual(e["operstate"], "down")
        self.assertIs(e["link_up"], False)
        self.assertIsNone(e["speed_mbps"])
        self.assertIsNone(e["signal_dbm"])
        self.assertEqual(e["driver"], "r8169")

        ts = by["tailscale0"]
        self.assertEqual(ts["kind"], "vpn")
        self.assertEqual(ts["vpn_kind"], "tailscale")
        self.assertIs(ts["link_up"], True)
        self.assertIsNone(ts["mac"])

        wg = by["wg0"]
        self.assertEqual(wg["kind"], "vpn")
        self.assertEqual(wg["vpn_kind"], "wireguard")

        vpn0 = by["vpn0"]
        self.assertEqual(vpn0["kind"], "vpn")
        self.assertEqual(vpn0["vpn_kind"], "wireguard")

        tun0 = by["tun0"]
        self.assertEqual(tun0["kind"], "vpn")
        self.assertEqual(tun0["vpn_kind"], "openvpn")

    def test_delta_rates_and_counter_reset_and_min_dt_guard(self):
        self._mk_iface("wlan0", operstate="up", phy80211_dir=True)
        self.dev_path.write_text(NET_DEV_HEADER + _net_dev_line("wlan0", 1_000_000, 500_000))

        now = [10.0]
        rd = sysinfo.NetIfacesReader(
            str(self.sys_net), str(self.dev_path), str(self.wireless_path), clock=lambda: now[0]
        )
        # First sample -> None rates
        s1 = rd.read()[0]
        self.assertIsNone(s1["rx_kbs"])
        self.assertIsNone(s1["tx_kbs"])

        # Too close (< 50 ms) -> None rates, baseline does not advance
        now[0] = 10.01
        self.dev_path.write_text(NET_DEV_HEADER + _net_dev_line("wlan0", 2_000_000, 750_000))
        s2 = rd.read()[0]
        self.assertIsNone(s2["rx_kbs"])
        self.assertIsNone(s2["tx_kbs"])

        # 2.0 s after baseline (10.0 -> 12.0): +1_000_000 rx, +250_000 tx => 500.0 KB/s, 125.0 KB/s
        now[0] = 12.0
        s3 = rd.read()[0]
        self.assertAlmostEqual(s3["rx_kbs"], 500.0)
        self.assertAlmostEqual(s3["tx_kbs"], 125.0)

        # Counter reset -> 0.0, never negative
        now[0] = 14.0
        self.dev_path.write_text(NET_DEV_HEADER + _net_dev_line("wlan0", 100, 50))
        s4 = rd.read()[0]
        self.assertEqual(s4["rx_kbs"], 0.0)
        self.assertEqual(s4["tx_kbs"], 0.0)

    def test_unreadable_sysfs_and_missing_proc_graceful_none_fallbacks(self):
        # Empty/missing paths -> []
        missing_rd = sysinfo.NetIfacesReader(
            str(self.root / "no-sys"),
            str(self.root / "no-dev"),
            str(self.root / "no-wireless"),
            clock=lambda: 1.0,
        )
        self.assertEqual(missing_rd.read(), [])

        # Interface directory with unreadable/corrupt optional files
        d = self._mk_iface(
            "enp2s0",
            operstate=None,
            carrier=None,
            speed="notanint",
            mtu="bad",
            mac=None,
            has_device=True,
        )
        # Non-directory entry in /sys/class/net (e.g., bonding_masters) must be skipped
        (self.sys_net / "bonding_masters").write_text("\n")
        rd = sysinfo.NetIfacesReader(
            str(self.sys_net),
            str(self.root / "no-dev"),
            str(self.root / "no-wireless"),
            clock=lambda: 1.0,
        )
        items = rd.read()
        self.assertEqual(len(items), 1)
        item = items[0]
        expected_keys = {
            "iface", "kind", "vpn_kind", "operstate", "link_up",
            "rx_kbs", "tx_kbs", "rx_bytes", "tx_bytes",
            "speed_mbps", "mtu", "mac", "driver", "signal_dbm",
        }
        self.assertEqual(set(item), expected_keys)
        self.assertEqual(item["iface"], "enp2s0")
        self.assertEqual(item["kind"], "ethernet")
        self.assertIsNone(item["vpn_kind"])
        self.assertIsNone(item["operstate"])
        self.assertIsNone(item["link_up"])
        self.assertIsNone(item["rx_kbs"])
        self.assertIsNone(item["tx_kbs"])
        self.assertIsNone(item["rx_bytes"])
        self.assertIsNone(item["tx_bytes"])
        self.assertIsNone(item["speed_mbps"])
        self.assertIsNone(item["mtu"])
        self.assertIsNone(item["mac"])
        self.assertIsNone(item["driver"])
        self.assertIsNone(item["signal_dbm"])
        self.assertTrue(d.is_dir())

    def test_sysreader_exposes_net_ifaces_alongside_rx_tx_mbps(self):
        self._mk_iface("wlan0", operstate="up", carrier="1", wireless_dir=True, speed="866")
        self.dev_path.write_text(NET_DEV_HEADER + _net_dev_line("wlan0", 1_000_000, 500_000))
        self.wireless_path.write_text(
            WIRELESS_HEADER + " wlan0: 0000 50. -61. -256 0 0 0 0 0 0\n"
        )
        (self.root / "proc" / "meminfo").write_text("MemTotal: 8000000 kB\nMemAvailable: 4000000 kB\n")
        (self.root / "proc" / "uptime").write_text("120.0 10.0\n")
        (self.root / "sys" / "block").mkdir(parents=True, exist_ok=True)

        clock = mock.Mock(side_effect=[100.0, 100.0, 102.0, 102.0])
        with mock.patch.object(sysinfo.time, "monotonic", clock), \
                mock.patch.object(sysinfo, "get_dmi", return_value={}), \
                mock.patch.object(sysinfo, "_read_smart_file", return_value={}), \
                mock.patch.object(sysinfo.os, "getloadavg", return_value=(0.1, 0.1, 0.1)):
            rd = sysinfo.SysReader({}, proc_root=str(self.root / "proc"), sys_root=str(self.root / "sys"))
            self.dev_path.write_text(NET_DEV_HEADER + _net_dev_line("wlan0", 3_000_000, 1_000_000))
            snap = rd.read()

        self.assertAlmostEqual(snap["rx_mbps"], 8.0)
        self.assertAlmostEqual(snap["tx_mbps"], 2.0)
        self.assertEqual(len(snap["net_ifaces"]), 1)
        iface = snap["net_ifaces"][0]
        self.assertEqual(iface["iface"], "wlan0")
        self.assertEqual(iface["kind"], "wifi")
        self.assertAlmostEqual(iface["rx_kbs"], 1000.0)
        self.assertAlmostEqual(iface["tx_kbs"], 250.0)
        self.assertEqual(iface["signal_dbm"], -61)


if __name__ == "__main__":
    unittest.main()
