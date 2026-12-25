"""Processor and graphics names as a person reads them.

The system's own text is long ("13th Gen Intel(R) Core(TM) ..."); what is shown is short, while
everything that matches on a name (chip code, tables) keeps the system's text. The machine is the
fake hybrid laptop of test_v5_gpu_facts: no real card is read or woken.
"""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor import cpu, cpu_info, gpu, gpu_clocks, ui
from tests.test_v5_gpu_facts import DGPU, IGPU, Machine

CPU_RAW = "13th Gen Intel(R) Core(TM) i7-13650HX"

SHORT = {
    CPU_RAW: "Intel Core i7-13650HX",
    "NVIDIA GeForce RTX 4060 Laptop GPU": "RTX 4060 Laptop",
    "NVIDIA GeForce RTX 4060 Laptop GPU/PCIe/SSE2": "RTX 4060 Laptop",
    "Mesa Intel(R) UHD Graphics (RPL-S)": "Intel UHD Graphics",
    "Intel(R) UHD Graphics (RPL-S)": "Intel UHD Graphics",
    "Raptor Lake-S UHD Graphics": "Intel UHD Graphics",
    "AD107M [GeForce RTX 4060 Max-Q / Mobile]": "RTX 4060 Max-Q / Mobile",
    "Alder Lake-P GT2 [Iris Xe Graphics]": "Intel Iris Xe Graphics",
    "DG2 [Arc A770]": "Intel Arc A770",
    "Intel(R) Core(TM) i7-8750H CPU @ 2.20GHz": "Intel Core i7-8750H",
    "Intel(R) Xeon(R) CPU E5-2680 v4 @ 2.40GHz": "Intel Xeon E5-2680 v4",
}

OTHER_MAKERS = {
    "AMD Ryzen 7 5800X 8-Core Processor": "AMD Ryzen 7 5800X",
    "AMD Ryzen 9 7940HS w/ Radeon 780M Graphics": "AMD Ryzen 9 7940HS",
    "Navi 31 [Radeon RX 7900 XT/7900 XTX]": "Radeon RX 7900 XT/7900 XTX",
    "AMD Radeon Graphics": "AMD Radeon Graphics",
    "Phoenix1": "Phoenix1",
    "Apple M2 Pro": "Apple M2 Pro",
    "ARMv8 Processor rev 3 (v8l)": "ARMv8 Processor rev 3 (v8l)",
    "NVIDIA GeForce 210": "NVIDIA GeForce 210",
    "Some Vendor Chip 9000 (XY)": "Some Vendor Chip 9000 (XY)",
    "CPU": "CPU",
}


def clean(name):
    from rog_monitor import hw_names

    return hw_names.clean(name)


class Words(unittest.TestCase):
    def test_long_system_names_read_short(self):
        self.assertEqual({raw: clean(raw) for raw in SHORT}, SHORT)

    def test_other_makers_and_unknown_names_keep_their_model(self):
        self.assertEqual({raw: clean(raw) for raw in OTHER_MAKERS}, OTHER_MAKERS)

    def test_no_name_stays_no_name_and_cleaning_twice_changes_nothing(self):
        self.assertEqual((clean(""), clean(None)), ("", None))
        for raw in (*SHORT, *OTHER_MAKERS):
            self.assertEqual(clean(clean(raw)), clean(raw), raw)


class Readers(unittest.TestCase):
    def setUp(self):
        self.machine = Machine(self)

    def test_both_processor_readers_give_the_short_name(self):
        with mock.patch.object(cpu.CpuReader, "_model_name", staticmethod(lambda: CPU_RAW)):
            live = self.machine.cpu_block()
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "cpuinfo").write_text(f"processor : 0\nmodel name : {CPU_RAW}\n")
            facts = cpu_info.CpuInfoReader(proc_root=tmp, sys_root=tmp).read()
        self.assertEqual((live["model"], facts["model"]),
                         ("Intel Core i7-13650HX", "Intel Core i7-13650HX"))

    def test_the_app_and_the_terminal_get_the_short_card_names(self):
        state = {"gpu": gpu.GpuReader({}).read()}
        self.assertEqual((state["gpu"]["active"]["name"], state["gpu"]["igpu"]["name"]),
                         ("RTX 4060 Laptop", "Intel UHD Graphics"))
        self.assertEqual(ui.gpu_name(state), "RTX 4060 Laptop")

    def test_the_versions_text_names_each_awake_card_as_the_page_does(self):
        text = self.machine.reply()["apis"]["vulkan"]["value"]
        self.assertEqual(text, "Intel UHD Graphics · 1.4.318; RTX 4060 Laptop · 1.4.312")

    def test_a_sleeping_card_keeps_its_marketing_name_and_is_not_woken(self):
        self.machine.reply()  # the versions are kept from when it was awake
        self.machine.sleep_dgpu()
        self.machine.commands.clear()
        woke = mock.Mock(side_effect=AssertionError("NVML woke it"))
        with mock.patch.object(gpu_clocks, "read_telemetry", woke):
            text = self.machine.reply()["apis"]["vulkan"]["value"]
        self.assertEqual(text, "Intel UHD Graphics · 1.4.318; RTX 4060 Max-Q / Mobile · 1.4.312")
        woke.assert_not_called()
        self.assertEqual(self.machine.commands, [])

    def test_the_chip_code_is_still_taken_from_the_system_text(self):
        raw = {card["pci_slot"]: card["name"] for card in gpu.display_cards()}
        self.assertEqual(raw, {IGPU: "Raptor Lake-S UHD Graphics",
                               DGPU: "AD107M [GeForce RTX 4060 Max-Q / Mobile]"})
        cards = self.machine.reply()["cards"]
        self.assertEqual((cards[IGPU]["arch"], cards[DGPU]["arch"]), ("Raptor Lake-S", "AD107M"))


if __name__ == "__main__":
    unittest.main()
