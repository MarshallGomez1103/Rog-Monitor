"""Architecture fitness tests enforcing ports-and-adapters layer boundaries."""

import ast
import pathlib
import unittest

SRC_DIR = pathlib.Path(__file__).resolve().parent.parent / "src" / "rog_monitor"

# Every module in src/rog_monitor/*.py must belong to exactly one layer.
MODULE_LAYERS: dict[str, str] = {
    # Composition roots and CLI entry points
    "__main__": "composition",
    "app": "composition",
    "cli": "composition",
    "fleet_cli": "composition",
    # Pure stdlib serialization / summary contracts (zero internal imports)
    "telemetry_protocol": "protocol_pure",
    "widget_summary": "protocol_pure",
    # Shared leaf utilities and platform/config primitives
    "__init__": "shared",
    "alerts": "shared",
    "cached": "shared",
    "config": "shared",
    "flatpak_host": "shared",
    "graph": "shared",
    "history": "shared",
    "hw_names": "shared",
    "keys": "shared",
    "osinfo": "shared",
    # Translation catalog aggregating view/TUI label tables
    "i18n": "i18n_catalog",
    # Driven adapters / OS & hardware readers and collectors
    "amdgpu_ctl": "readers_collectors",
    "cpu": "readers_collectors",
    "cpu_info": "readers_collectors",
    "disk_depth": "readers_collectors",
    "disk_reveal": "readers_collectors",
    "disk_trash": "readers_collectors",
    "disk_usage": "readers_collectors",
    "drivers": "readers_collectors",
    "fps": "readers_collectors",
    "gpu": "readers_collectors",
    "gpu_apis": "readers_collectors",
    "gpu_clocks": "readers_collectors",
    "gpu_info": "readers_collectors",
    "gpu_pathtrace": "readers_collectors",
    "hwmon": "readers_collectors",
    "macsys": "readers_collectors",
    "memory_users": "readers_collectors",
    "memory_info": "readers_collectors",
    "native_bench": "readers_collectors",
    "openrgb_music": "readers_collectors",
    "platform_profile": "readers_collectors",
    "power": "readers_collectors",
    "procs": "readers_collectors",
    "provenance": "readers_collectors",
    "rgb_devices": "readers_collectors",
    "services": "readers_collectors",
    "sysinfo": "readers_collectors",
    "winsys": "readers_collectors",
    # Domain workflows and hardware/system controllers (includes frozen fans co-location)
    "actions": "domain_control",
    "aura": "domain_control",
    "benchmarks": "domain_control",
    "fans": "domain_control",
    "fleet": "domain_control",
    "fleet_alarms": "domain_control",
    "fleet_basic": "domain_control",
    "fleet_collector": "domain_control",
    "fleet_runner": "domain_control",
    "game_session": "domain_control",
    "power_control": "domain_control",
    "settings": "domain_control",
    # Isolated persistence and root-helper socket/pkexec boundary
    "helper_client": "storage_helper",
    "history_store": "storage_helper",
    "incidents": "storage_helper",
    "last_shutdown": "storage_helper",
    # Pure view/presenter renderers
    "bench_view": "ui_views",
    "cpu_info_view": "ui_views",
    "drivers_view": "ui_views",
    "gpu_info_view": "ui_views",
    "history_view": "ui_views",
    "provenance_view": "ui_views",
    # Interactive TUI screens and fleet output renderers
    "fleet_json": "ui_tui",
    "fleet_tui": "ui_tui",
    "tui_disk": "ui_tui",
    "tui_fanstore": "ui_tui",
    "tui_i18n": "ui_tui",
    "tui_procs": "ui_tui",
    "tui_settings": "ui_tui",
    "tui_update": "ui_tui",
    "ui": "ui_tui",
}

ALL_LAYERS = frozenset(MODULE_LAYERS.values())

# Allowed directed dependencies between layers.
LAYER_ALLOWED: dict[str, frozenset[str]] = {
    "composition": ALL_LAYERS,
    "protocol_pure": frozenset(),
    "shared": frozenset({"shared"}),
    "i18n_catalog": frozenset({"i18n_catalog", "ui_views", "ui_tui"}),
    "readers_collectors": frozenset({"readers_collectors", "shared"}),
    "storage_helper": frozenset({"storage_helper", "shared"}),
    "domain_control": frozenset(
        {"domain_control", "readers_collectors", "storage_helper", "shared"}
    ),
    "ui_views": frozenset({"ui_views", "shared"}),
    "ui_tui": frozenset({"ui_tui", "ui_views", "shared", "i18n_catalog"}),
}

# Explicitly documented AS-IS legacy cross-layer edges.
# Removing an edge from the codebase should also remove it from this set.
ALLOWED_LEGACY_EDGES: frozenset[tuple[str, str]] = frozenset(
    {
        ("benchmarks", "bench_view"),
        ("benchmarks", "i18n"),
        ("history_view", "history_store"),
        ("tui_disk", "disk_usage"),
        ("tui_settings", "amdgpu_ctl"),
        ("tui_settings", "helper_client"),
        ("tui_settings", "power_control"),
        ("fleet_tui", "fleet"),
        ("fleet_tui", "fleet_collector"),
        ("fleet_tui", "fleet_runner"),
        ("fleet_tui", "fleet_alarms"),
        ("fleet_json", "fleet"),
        ("fleet_json", "fleet_collector"),
        ("fleet_json", "fleet_runner"),
        ("fleet_json", "fleet_alarms"),
    }
)


def _extract_internal_imports(
    source_name: str, source_code: str, known_modules: set[str]
) -> list[tuple[str, int]]:
    """Return (target_module, lineno) for every internal rog_monitor import in source_code."""
    tree = ast.parse(source_code, filename=f"{source_name}.py")
    found: list[tuple[str, int]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                name = alias.name
                if name == "rog_monitor":
                    found.append(("__init__", node.lineno))
                elif name.startswith("rog_monitor."):
                    target = name.split(".")[1]
                    found.append((target, node.lineno))
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level > 0:
                if mod:
                    target = mod.split(".")[0]
                    found.append((target, node.lineno))
                else:
                    for alias in node.names:
                        candidate = alias.name.split(".")[0]
                        target = candidate if candidate in known_modules else "__init__"
                        found.append((target, node.lineno))
            elif mod == "rog_monitor":
                for alias in node.names:
                    candidate = alias.name.split(".")[0]
                    target = candidate if candidate in known_modules else "__init__"
                    found.append((target, node.lineno))
            elif mod.startswith("rog_monitor."):
                target = mod.split(".")[1]
                found.append((target, node.lineno))
    return found


def find_forbidden_imports(sources: dict[str, str]) -> list[tuple[str, str, int]]:
    """Return (source_module, target_module, lineno) for disallowed internal imports."""
    known_modules = set(MODULE_LAYERS) | set(sources)
    violations: list[tuple[str, str, int]] = []
    for src in sorted(sources):
        src_layer = MODULE_LAYERS.get(src)
        for target, lineno in _extract_internal_imports(src, sources[src], known_modules):
            if target == src:
                continue
            if (src, target) in ALLOWED_LEGACY_EDGES:
                continue
            tgt_layer = MODULE_LAYERS.get(target)
            if src_layer is None or tgt_layer is None:
                violations.append((src, target, lineno))
                continue
            if tgt_layer not in LAYER_ALLOWED[src_layer]:
                violations.append((src, target, lineno))
    return violations


def find_unclassified_modules(sources: dict[str, str]) -> list[str]:
    """Return sorted module names absent from MODULE_LAYERS."""
    return sorted(name for name in sources if name not in MODULE_LAYERS)


def _load_live_sources() -> dict[str, str]:
    return {
        path.stem: path.read_text(encoding="utf-8")
        for path in sorted(SRC_DIR.glob("*.py"))
    }


class ArchitectureFitnessSyntheticTests(unittest.TestCase):
    def test_rejects_reader_importing_ui(self):
        sources = {
            "cpu": "from . import ui\n",
            "ui": "def build(): pass\n",
        }
        violations = find_forbidden_imports(sources)
        self.assertEqual(violations, [("cpu", "ui", 1)])

    def test_rejects_deferred_function_local_ui_importing_hwmon(self):
        sources = {
            "ui": (
                "def render():\n"
                "    from rog_monitor.hwmon import read_int\n"
                "    return read_int\n"
            ),
            "hwmon": "def read_int(p): return 0\n",
        }
        violations = find_forbidden_imports(sources)
        self.assertEqual(violations, [("ui", "hwmon", 2)])

    def test_rejects_protocol_pure_importing_config(self):
        sources = {
            "telemetry_protocol": "import rog_monitor.config\n",
            "config": "DATA_DIR = '/tmp'\n",
        }
        violations = find_forbidden_imports(sources)
        self.assertEqual(violations, [("telemetry_protocol", "config", 1)])

    def test_rejects_storage_helper_importing_app(self):
        sources = {
            "helper_client": "from rog_monitor import app\n",
            "app": "class App: pass\n",
        }
        violations = find_forbidden_imports(sources)
        self.assertEqual(violations, [("helper_client", "app", 1)])

    def test_detects_unclassified_module(self):
        sources = {
            "cpu": "from . import hwmon\n",
            "hwmon": "",
            "brand_new_module": "",
        }
        self.assertEqual(find_unclassified_modules(sources), ["brand_new_module"])

    def test_accepts_clean_ports_and_adapters_fixture(self):
        sources = {
            "osinfo": "IS_WINDOWS = False\n",
            "config": "from .osinfo import IS_WINDOWS\n",
            "hwmon": "def scan(): return []\n",
            "cpu": "from . import hwmon\n",
            "helper_client": "import json\n",
            "telemetry_protocol": "import json\n",
            "ui": "from .drivers_view import profile_label\n",
            "drivers_view": "def profile_label(): return ''\n",
            "app": (
                "from .cpu import CpuReader\n"
                "from . import ui\n"
                "from .telemetry_protocol import TelemetryEncoder\n"
            ),
        }
        self.assertEqual(find_forbidden_imports(sources), [])
        self.assertEqual(find_unclassified_modules(sources), [])


class LiveArchitectureFitnessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources = _load_live_sources()
        cls.known = set(MODULE_LAYERS) | set(cls.sources)

    def test_all_live_modules_are_classified(self):
        self.assertEqual(find_unclassified_modules(self.sources), [])

    def test_live_tree_has_no_forbidden_imports(self):
        self.assertEqual(find_forbidden_imports(self.sources), [])

    def test_protocol_pure_has_zero_internal_imports(self):
        for name, layer in MODULE_LAYERS.items():
            if layer == "protocol_pure":
                imports = _extract_internal_imports(name, self.sources[name], self.known)
                self.assertEqual(imports, [], f"{name} must have zero internal imports")

    def test_readers_have_no_storage_ui_protocol_or_composition_imports(self):
        forbidden = {
            "storage_helper",
            "ui_views",
            "ui_tui",
            "protocol_pure",
            "composition",
            "domain_control",
            "i18n_catalog",
        }
        for name, layer in MODULE_LAYERS.items():
            if layer != "readers_collectors":
                continue
            for target, lineno in _extract_internal_imports(name, self.sources[name], self.known):
                if target == name:
                    continue
                self.assertNotIn(
                    MODULE_LAYERS.get(target),
                    forbidden,
                    f"forbidden collector import {name} -> {target} at line {lineno}",
                )

    def test_allowed_legacy_edges_are_still_present(self):
        live_edges: set[tuple[str, str]] = set()
        for src, code in self.sources.items():
            for target, _ in _extract_internal_imports(src, code, self.known):
                live_edges.add((src, target))
        stale = sorted(ALLOWED_LEGACY_EDGES - live_edges)
        self.assertEqual(stale, [], f"remove resolved legacy edges: {stale}")


if __name__ == "__main__":
    unittest.main()
