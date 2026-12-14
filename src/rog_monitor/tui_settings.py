"""Settings mode of the TUI (key c): CPU, GPU, fans, battery, theme, language, refresh.

Only what the desktop app already does, through the same commands and helpers:

- power profile: ``busctl --system set-property ... ActiveProfile s <p>`` (main.js set-profile)
- GPU mode: ``supergfxctl --mode <m>`` (main.js set-gpu-mode, same allowed modes)
- per-fan cap and Gaming cap: fan-curves.json written like main.js (tui_fanstore), then one
  ``pkexec /usr/local/libexec/rog-monitor/rog-ctl.sh fans-restart``
- charge limit: ``pkexec .../rog-ctl.sh battery-limit <20..100>`` (main.js set-battery-limit)
- theme, language and refresh interval: config.json (no privileges)

Every system change is confirmed first and shows the exact command (or file) it touches.
What a platform cannot do is listed disabled with the reason: Windows and macOS are
read-only, and Linux without the ASUS interfaces disables what needs them.
"""

from __future__ import annotations

import os
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

from rich.console import Group
from rich.panel import Panel
from rich.table import Table
from rich.text import Text
from rich.cells import cell_len

from . import amdgpu_ctl, flatpak_host, helper_client, osinfo, tui_fanstore as fanstore

PPD_BUS = ("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles",
           "org.freedesktop.UPower.PowerProfiles")
PPD_PROFILES = ("power-saver", "balanced", "performance")
GPU_MODES = ("Integrated", "Hybrid", "AsusMuxDgpu")  # main.js GPU_MODES
INTERVALS = (0.5, 1.0, 2.0, 3.0, 5.0)
LANG_NAMES = {"es": "Español", "en": "English", "fr": "Français", "it": "Italiano",
              "pt": "Português", "zh": "中文", "ja": "日本語", "ko": "한국어"}
BATTERY_MIN, BATTERY_MAX, BATTERY_STEP = 20, 100, 5  # desktop/priv.js validateBatteryLimit
LIBEXEC = Path("/usr/local/libexec/rog-monitor")
PKEXEC = "/usr/bin/pkexec"
SYSTEM_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"  # priv.js SYSTEM_PATH
# Same timeouts as the app: battery 30 s, fan service 60 s, supergfxctl 90 s, busctl 10 s
TIMEOUTS = {"battery": 30, "fans": 60, "gpu": 90, "profile": 10}

_FAN_ALIASES = {"quiet": "quiet", "power-saver": "quiet", "low-power": "quiet",
                "powersave": "quiet", "balanced": "balanced", "performance": "performance"}


# ---------------------------------------------------------------------------
# Environment (what this machine can do); read on open and after each change
# ---------------------------------------------------------------------------
def platform_name() -> str:
    if osinfo.IS_WINDOWS:
        return "windows"
    if getattr(osinfo, "IS_MAC", sys.platform == "darwin"):
        return "mac"
    return "linux" if getattr(osinfo, "IS_LINUX", sys.platform.startswith("linux")) else "other"


def helper_problem(name: str, libexec: Path = LIBEXEC) -> str | None:
    """None when the root-owned helper can be run through pkexec (same rule as
    desktop/priv.js resolveHelper: present, VERSION equal to the app's, root-owned and not
    writable by others), else the reason key."""
    from .power_control import _helper_problem
    try:
        problem = _helper_problem(Path(libexec) / name, Path(libexec))
    except OSError:
        return "set.r_no_helper"
    return None if problem is None else "set.r_no_helper"


def read_env(hwmon_root: Path | None = None, store_path: Path | None = None,
             libexec: Path = LIBEXEC, which=shutil.which) -> dict:
    """Snapshot of the tools, chips and files the settings depend on."""
    plat = platform_name()
    env = {"platform": plat, "busctl": False, "supergfxctl": False, "fan_chip": False,
           "fan_keys": list(fanstore.DEFAULT_FAN_KEYS), "store": None, "store_err": None,
           "helper": "set.r_readonly", "amdgpu": []}
    if plat != "linux":
        return env
    if which is shutil.which and flatpak_host.enabled():
        which = flatpak_host.host_which  # the tools run on the host through the bridge
    env["busctl"] = bool(which("busctl"))
    env["supergfxctl"] = bool(which("supergfxctl"))
    env["amdgpu"] = amdgpu_ctl.read_cards()
    env["fan_chip"] = fanstore.curve_chip(hwmon_root) is not None
    env["fan_keys"] = fanstore.fan_keys(hwmon_root)
    try:
        env["store"] = fanstore.load_store(store_path, missing_ok=True)
    except fanstore.StoreError as exc:
        env["store_err"] = exc.code
    env["helper"] = helper_problem("rog-ctl.sh", libexec)
    return env


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------
@dataclass
class Item:
    key: str
    section: str              # i18n key of the section title
    label: str                # i18n key
    current: object = None    # value now (None = unknown)
    options: list = field(default_factory=list)
    reason: str | None = None  # i18n key: why it is disabled (None = can change)
    label_args: dict = field(default_factory=dict)
    kind: str = "system"      # system (confirmed) | config (instant) | select | info

    @property
    def enabled(self) -> bool:
        return self.reason is None and bool(self.options)

    @property
    def cyclic(self) -> bool:
        """Named choices wrap around; numeric ranges (with "no cap" = None) clamp."""
        return all(isinstance(o, str) for o in self.options)


def fan_profile_of(state) -> str:
    """Fan profile matching the active platform profile (quiet/balanced/performance)."""
    return _FAN_ALIASES.get((state.get("asus_profile") or "").lower(), "balanced")


def _cap_options(top: int) -> list:
    return [None] + list(range(fanstore.CAP_MIN, top + 1, fanstore.CAP_STEP))


HIDEABLE_PANELS = ("history", "system", "procs")  # main-screen panels the user can turn off


def build_items(state: dict, view: dict) -> list[Item]:
    """The settings list for the current snapshot. `view` is SettingsMode.view()."""
    env = view["env"]
    linux = env["platform"] == "linux"
    ro = None if linux else "set.r_readonly"
    items = []

    # --- CPU
    ppd = state.get("ppd_profile")
    reason = ro or (None if env["busctl"] else "set.r_no_busctl") or \
        (None if ppd else "set.r_no_ppd")
    items.append(Item("cpu.profile", "cpu", "set.cpu_profile", ppd, list(PPD_PROFILES), reason))
    cpu = state.get("cpu") or {}
    for key, label in (("cpu.epp", "epp"), ("cpu.governor", "governor")):
        items.append(Item(key, "cpu", label, cpu.get(key.split(".")[1]), [],
                          ro or "set.r_follows", kind="info"))

    # --- GPU
    gpu = state.get("gpu") or {}
    mode = gpu.get("mode")
    supported = [m for m in (gpu.get("supported") or []) if m in GPU_MODES]
    options = supported or [m for m in GPU_MODES if m != "AsusMuxDgpu"]
    if mode and mode not in options and mode in GPU_MODES:
        options.append(mode)
    reason = ro or (None if env["supergfxctl"] and mode else "set.r_no_gfx")
    items.append(Item("gpu.mode", "gpu", "set.gpu_mode", mode, options, reason))
    # AMD GPU (amdgpu sysfs, CoreCtrl-style): only rows for cards that have the control
    for card in env.get("amdgpu") or []:
        name = card.get("name") or card["card"]
        if amdgpu_ctl.can_cap(card):
            items.append(Item(f"amdgpu.cap.{card['card']}", "gpu", "set.amd_cap", card["power_cap_w"],
                              amdgpu_ctl.cap_options(card), ro or env["helper"], label_args={"card": name}))
        if amdgpu_ctl.can_set_level(card):
            level = card["perf_level"]
            options = list(amdgpu_ctl.PERF_LEVELS)
            if level not in options:
                options.append(level)  # "manual" etc. shows, but only the three can be picked
            items.append(Item(f"amdgpu.level.{card['card']}", "gpu", "set.amd_level", level,
                              options, ro or env["helper"], label_args={"card": name}))

    # --- Fans
    profile = view.get("fan_profile") or fan_profile_of(state)
    fan_reason = ro or (None if env["fan_chip"] else "set.r_no_fan_chip") or \
        (None if env["store_err"] is None else "set.r_store")
    items.append(Item("fans.profile", "fans", "set.fan_profile", profile,
                      list(fanstore.FAN_PROFILES), fan_reason, kind="select"))
    view_p, curves_reason = None, None
    if fan_reason is None:
        try:
            view_p = fanstore.profile_view(env["store"] or {}, profile, env["fan_keys"])
            if view_p["missing"]:
                curves_reason = "set.r_no_curves"
        except fanstore.StoreError:
            curves_reason = "set.r_store"
    for fan in env["fan_keys"]:
        cap = (view_p or {}).get("caps", {}).get(fan)
        top = ((view_p or {}).get("max_rpm") or {}).get(fan)
        top = max(fanstore.CAP_MAX_DEFAULT, int(top)) if top else fanstore.CAP_MAX_DEFAULT
        reason = fan_reason or curves_reason or env["helper"]
        items.append(Item(f"fans.cap.{fan}", "fans", "set.fan_cap", cap, _cap_options(top),
                          reason, label_args={"fan": fan.upper()}))
    store = env["store"] or {}
    gaming = store.get("gaming_cap_rpm")
    gaming = gaming if isinstance(gaming, int) and not isinstance(gaming, bool) else None
    maxes = [v for v in (store.get("max_rpm") or {}).values()
             if isinstance(v, int) and not isinstance(v, bool)] if isinstance(store.get("max_rpm"), dict) else []
    top = max(maxes) if maxes else fanstore.GAMING_MAX_DEFAULT
    items.append(Item("fans.gaming", "fans", "set.gaming_cap", gaming,
                      _cap_options(max(top, fanstore.CAP_MIN)), fan_reason or env["helper"]))

    # --- Battery
    battery = state.get("battery") or {}
    limit = battery.get("charge_limit")
    options = list(range(BATTERY_MIN, BATTERY_MAX + 1, BATTERY_STEP))
    if isinstance(limit, int) and BATTERY_MIN <= limit <= BATTERY_MAX and limit not in options:
        options = sorted(options + [limit])
    reason = ro or (None if limit is not None else "set.r_no_limit") or env["helper"]
    items.append(Item("battery.limit", "battery", "set.charge_limit", limit, options, reason))

    # --- Interface (config.json, every platform)
    from .i18n import STRINGS
    from .ui import THEMES
    items.append(Item("ui.theme", "ui", "set.theme", state.get("theme"), list(THEMES),
                      kind="config"))
    items.append(Item("ui.lang", "ui", "set.lang", view.get("lang"), list(STRINGS),
                      kind="config"))
    items.append(Item("ui.interval", "ui", "set.interval", view.get("interval"),
                      list(INTERVALS), kind="config"))
    hidden = set(state.get("panels_hidden") or ())
    for name in HIDEABLE_PANELS:
        items.append(Item(f"ui.panel.{name}", "ui", f"set.panel_{name}",
                          "off" if name in hidden else "on", ["on", "off"], kind="config"))
    return items


def show_value(item: Item, value, t) -> str:
    """How a value of `item` is written on screen."""
    if value is None:
        if item.key.startswith("fans.cap.") or item.key == "fans.gaming":
            return t("set.no_cap")
        return "N/A"
    if item.key.startswith("fans.cap.") or item.key == "fans.gaming":
        return f"{value} RPM"
    if item.key == "battery.limit":
        return f"{value}%"
    if item.key.startswith("amdgpu.cap."):
        return f"{value} W"
    if item.key == "ui.interval":
        return f"{value:g} s"
    if item.key == "ui.lang":
        return f"{value} · {LANG_NAMES.get(value, value)}"
    if item.key.startswith("ui.panel."):
        return t("set.shown") if value == "on" else t("set.hidden")
    return str(value)


# ---------------------------------------------------------------------------
# Plans: what a confirmed change runs
# ---------------------------------------------------------------------------
def pkexec_argv(*args: str, libexec: Path = LIBEXEC) -> list[str]:
    # Inside a Flatpak with the opt-in host bridge: flatpak-spawn --host pkexec ...
    return flatpak_host.host_argv([PKEXEC, str(Path(libexec) / "rog-ctl.sh"), *map(str, args)])


def tilde(path: str) -> str:
    """`path` with the home folder written as ~ (shorter, and no account name on screen)."""
    home = os.path.expanduser("~")
    if home not in ("", "~", "/") and (path == home or path.startswith(home.rstrip(os.sep) + os.sep)):
        return "~" + path[len(home.rstrip(os.sep)):]
    return path


def command_text(argv: list[str]) -> str:
    return " ".join(shlex.quote(a) for a in argv)


def make_plan(item: Item, value, view: dict, state: dict, libexec: Path = LIBEXEC,
              store_path: Path | None = None) -> dict:
    """Steps for setting `item` to `value`. Raises fanstore.StoreError (fans) or
    ValueError (out of range) when the app would refuse the change."""
    env = view["env"]
    plan = {"key": item.key, "label": item.label, "label_args": item.label_args,
            "value": value, "steps": [], "warn": [], "notes": []}
    if item.key == "cpu.profile":
        if value not in PPD_PROFILES:
            raise ValueError(value)
        plan["steps"].append({"run": flatpak_host.host_argv(["busctl", "--system", "set-property", *PPD_BUS,
                                                            "ActiveProfile", "s", value]),
                              "timeout": TIMEOUTS["profile"], "privileged": False})
    elif item.key == "gpu.mode":
        if value not in GPU_MODES:
            raise ValueError(value)
        plan["steps"].append({"run": flatpak_host.host_argv(["supergfxctl", "--mode", value]),
                              "timeout": TIMEOUTS["gpu"], "privileged": False})
        plan["notes"].append("set.gpu_logout")
    elif item.key.startswith("amdgpu."):
        _, what, card = item.key.split(".", 2)
        action = "power-cap" if what == "cap" else "perf-level"
        plan["steps"].append({"run": pkexec_argv(*amdgpu_ctl.ctl_args(card, action, value), libexec=libexec),
                              "timeout": TIMEOUTS["battery"], "privileged": True})
        plan["notes"].append("set.amd_reboot")
    elif item.key == "battery.limit":
        if not isinstance(value, int) or isinstance(value, bool) \
                or not BATTERY_MIN <= value <= BATTERY_MAX:
            raise ValueError("set.r_low_limit")
        plan["steps"].append({"run": pkexec_argv("battery-limit", value, libexec=libexec),
                              "timeout": TIMEOUTS["battery"], "privileged": True})
    elif item.key.startswith("fans.cap.") or item.key == "fans.gaming":
        if value is not None and (not isinstance(value, int) or value < fanstore.CAP_MIN):
            raise ValueError("set.r_cap_low")
        store = env["store"] or {}
        profile = view.get("fan_profile") or fan_profile_of(state)
        if item.key == "fans.gaming":
            new = fanstore.with_gaming_cap(store, value)
            what = "gaming_cap_rpm"
        else:
            fan = item.key.rsplit(".", 1)[1]
            new = fanstore.with_profile_cap(store, profile, env["fan_keys"], fan, value)
            what = f"profiles.{profile}.cap_rpm"
            pview = fanstore.profile_view(store, profile, env["fan_keys"])
            if fanstore.cap_is_risky(pview, fan, value):
                plan["warn"].append(("set.risk", {"fan": fan.upper()}))
        path = Path(store_path or fanstore.FAN_CURVES_FILE)
        plan["steps"].append({"write": str(path), "store": new, "what": what})
        plan["steps"].append({"run": pkexec_argv("fans-restart", libexec=libexec),
                              "timeout": TIMEOUTS["fans"], "privileged": True})
    else:
        raise ValueError(item.key)
    return plan


def default_runner(argv: list[str], timeout: float) -> tuple[bool, str]:
    """Runs a command with no terminal: pkexec cannot open a text prompt over the TUI
    (own session, stdin closed), it uses the desktop's polkit agent or fails cleanly."""
    env = dict(os.environ)
    if argv and argv[0] == PKEXEC:
        env["PATH"] = SYSTEM_PATH
        # Resident helper first (one polkit-checked root process); None = use pkexec.
        target = helper_client.split_pkexec(argv, PKEXEC, str(LIBEXEC))
        if target and helper_client.available(*target):
            res = helper_client.request(*target, timeout)
            if res is not None:
                return res
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout,
                              stdin=subprocess.DEVNULL, start_new_session=True, env=env)
    except (OSError, subprocess.SubprocessError) as exc:
        return False, str(exc)
    return proc.returncode == 0, (proc.stderr or proc.stdout or "").strip()


def run_plan(plan: dict, runner=default_runner) -> dict:
    """Executes the steps in order and stops at the first failure.
    Returns {"ok", "written", "err"}; `written` = the file step went through."""
    written = False
    for step in plan["steps"]:
        if "write" in step:
            try:
                fanstore.write_store(step["store"], Path(step["write"]))
            except OSError as exc:
                return {"ok": False, "written": False, "err": str(exc)}
            written = True
            continue
        ok, out = runner(step["run"], step["timeout"])
        if not ok:
            return {"ok": False, "written": written, "err": out or "?"}
    return {"ok": True, "written": written, "err": ""}


# ---------------------------------------------------------------------------
# Controller
# ---------------------------------------------------------------------------
UP, DOWN, LEFT, RIGHT, ENTER = "UP", "DOWN", "LEFT", "RIGHT", "ENTER"
ESC = "\x1b"


class SettingsMode:
    """State of the settings screen. handle() turns a key into an effect for the App:
    None, ("close",), ("config", key, value), ("plan", plan) or ("error", i18n key)."""

    def __init__(self, env_reader=read_env):
        self.env_reader = env_reader
        self.is_open = False
        self.cursor = 0
        self.pending: dict[str, object] = {}
        self.confirm: dict | None = None
        self.busy = False
        self.fan_profile: str | None = None
        self.env: dict | None = None
        self.lang = None
        self.interval = None
        self.error: tuple | None = None  # (i18n key, args) shown under the list

    def open(self, state: dict, lang=None, interval=None) -> None:
        self.is_open, self.cursor, self.pending, self.confirm = True, 0, {}, None
        self.fan_profile, self.error = None, None
        self.lang, self.interval = lang, interval
        self.refresh()

    def refresh(self) -> None:
        try:
            self.env = self.env_reader()
        except Exception:  # noqa: BLE001 - a broken probe disables, it never crashes the TUI
            self.env = {"platform": platform_name(), "busctl": False, "supergfxctl": False,
                        "fan_chip": False, "fan_keys": list(fanstore.DEFAULT_FAN_KEYS),
                        "store": None, "store_err": "unreadable", "helper": "set.r_no_helper"}

    def close(self) -> None:
        self.is_open, self.confirm, self.pending = False, None, {}

    def view(self) -> dict:
        return {"env": self.env or {"platform": platform_name(), "busctl": False,
                                    "supergfxctl": False, "fan_chip": False,
                                    "fan_keys": list(fanstore.DEFAULT_FAN_KEYS), "store": None,
                                    "store_err": None, "helper": "set.r_readonly"},
                "cursor": self.cursor, "pending": dict(self.pending), "confirm": self.confirm,
                "busy": self.busy, "fan_profile": self.fan_profile, "lang": self.lang,
                "interval": self.interval, "error": self.error}

    def _shown(self, item: Item):
        return self.pending.get(item.key, item.current)

    def handle(self, key: str, state: dict):
        items = build_items(state, self.view())
        self.cursor = max(0, min(self.cursor, len(items) - 1))
        item = items[self.cursor]
        if self.confirm is not None:
            if key in ("y", "Y"):
                plan, self.confirm = self.confirm, None
                self.pending.pop(plan["key"], None)
                self.busy = True
                return ("plan", plan)
            if key in ("n", "N", ESC):
                self.confirm = None
            return None
        self.error = None
        if key in (ESC, "c"):
            self.close()
            return ("close",)
        if key in (UP, "k"):
            self.cursor = (self.cursor - 1) % len(items)
        elif key in (DOWN, "j"):
            self.cursor = (self.cursor + 1) % len(items)
        elif key in (LEFT, RIGHT, "-", "+", "="):
            if not item.enabled:
                self.error = (item.reason or "set.r_readonly", {})
                return None
            options = item.options
            shown = self._shown(item)
            step = 1 if key in (RIGHT, "+", "=") else -1
            idx = options.index(shown) if shown in options else (-1 if step > 0 else len(options))
            if item.cyclic:  # names (profiles, modes, themes, languages) go round
                value = options[(idx + step) % len(options)]
            else:  # numbers (caps, limit, interval) stop at the ends, never past the minimum
                value = options[max(0, min(len(options) - 1, idx + step))]
            if item.kind == "select":  # which fan profile the caps below edit
                self.fan_profile = value
                self.pending = {k: v for k, v in self.pending.items() if not k.startswith("fans.")}
            elif value == item.current:
                self.pending.pop(item.key, None)
            else:
                self.pending[item.key] = value
        elif key == ENTER:
            if not item.enabled:
                self.error = (item.reason or "set.r_readonly", {})
                return None
            if item.key not in self.pending:
                self.error = ("set.unchanged", {})
                return None
            value = self.pending[item.key]
            if item.kind == "config":
                self.pending.pop(item.key)
                if item.key == "ui.lang":
                    self.lang = value
                elif item.key == "ui.interval":
                    self.interval = value
                return ("config", item.key, value)
            if self.busy:
                self.error = ("set.busy", {})
                return None
            try:
                self.confirm = make_plan(item, value, self.view(), state)
            except fanstore.StoreError as exc:
                self.error = ("set.r_no_curves" if exc.code == "no_curves" else "set.r_store", {})
            except ValueError as exc:
                code = str(exc)
                self.error = (code if code.startswith("set.") else "set.r_readonly", {})
        return None

    def finished(self) -> None:
        """A plan ended (ok or not): fresh probes and store."""
        self.busy = False
        self.refresh()


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------
def settings_panel(state: dict, view: dict, t, th, width: int, height: int | None) -> Panel:
    items = build_items(state, view)
    cursor = max(0, min(view["cursor"], len(items) - 1))
    pending = view["pending"]
    label_w = max(cell_len(_label(i, t)) for i in items) + 3  # "▸ " cursor mark
    sec_w = max(cell_len(t("set.sec_" + i.section)) for i in items) + 1

    table = Table.grid(padding=(0, 1), expand=True)
    table.add_column(min_width=sec_w, no_wrap=True)
    table.add_column(min_width=label_w, no_wrap=True)
    table.add_column(no_wrap=True, overflow="ellipsis", max_width=max(14, width // 3))
    table.add_column(no_wrap=True, overflow="ellipsis", ratio=1)
    detail = _detail(items[cursor], view, state, t, th)
    hint = Text(t("set.confirm_hint" if view["confirm"] else "set.hint"), style=th["dim"])
    rows = [_row(i, items, idx == cursor, pending, t, th) for idx, i in enumerate(items)]

    from .ui import _height
    below = sum(_height(line, max(10, width - 4)) for line in [*detail, hint]) + 1
    budget = len(rows) if height is None else max(3, height - 2 - below)
    start = 0
    if len(rows) > budget:  # scroll window that keeps the cursor visible
        start = max(0, min(cursor - budget // 2, len(rows) - budget))
    for row in rows[start:start + budget]:
        table.add_row(*row)
    body = Group(table, Text(""), *detail, hint)
    title = Text(f" {t('set.title')} ", style=th["title"])
    subtitle = f"{start + 1}-{min(len(rows), start + budget)}/{len(rows)}" if len(rows) > budget else None
    return Panel(body, title=title, subtitle=subtitle, border_style=th["border"])


def _label(item: Item, t) -> str:
    return t(item.label, **item.label_args) if item.label_args else t(item.label)


def _row(item: Item, items: list, selected: bool, pending: dict, t, th) -> tuple:
    first = next(i for i in items if i.section == item.section) is item
    section = Text(t("set.sec_" + item.section) if first else "", style=th["title"])
    label = Text("▸ " if selected else "  ", style=th["key"])
    label.append(_label(item, t), style=("reverse " + th["accent"]) if selected else "grey74")
    current = show_value(item, item.current, t)
    value = Text()
    if item.key in pending:
        value.append(current, style="grey58")
        value.append(" → ", style="grey58")
        value.append(show_value(item, pending[item.key], t), style="bold yellow")
    else:
        if selected and item.enabled:
            value.append("‹ ", style=th["key"])
        value.append(current, style=th["accent"] if item.enabled else "grey58")
        if selected and item.enabled:
            value.append(" ›", style=th["key"])
    note = Text(t(item.reason) if item.reason else "", style="grey42")
    return section, label, value, note


def _detail(item: Item, view: dict, state: dict, t, th) -> list:
    """Lines under the list: the confirmation (exact command), the last error, or what
    Enter would run for the selected item."""
    lines = []
    plan = view["confirm"]
    if plan is not None:
        lines.append(Text(t("set.confirm_title", what=t(plan["label"], **plan["label_args"])
                            if plan["label_args"] else t(plan["label"])), style="bold"))
        for step in plan["steps"]:
            if "write" in step:
                lines.append(Text(f"  {t('set.will_write', path=tilde(step['write']), what=step['what'])}",
                                  style="grey74", no_wrap=True, overflow="fold"))
            else:
                lines.append(Text(f"  {t('set.will_run')} {command_text(step['run'])}",
                                  style="bold yellow" if step["privileged"] else "grey74",
                                  overflow="fold"))
        for key, args in plan["warn"]:
            lines.append(Text(t(key, **args), style="bold red", overflow="fold"))
        for key in plan["notes"]:
            lines.append(Text(t(key), style="grey58", overflow="fold"))
        return lines
    if view.get("error"):
        key, args = view["error"]
        lines.append(Text(t(key, **args), style="yellow", overflow="fold"))
    elif view.get("busy"):
        lines.append(Text(t("set.busy"), style="yellow"))
    elif not item.enabled:
        lines.append(Text(t(item.reason or "set.r_readonly"), style="grey58", overflow="fold"))
    elif item.kind == "config":
        lines.append(Text(t("set.config_note"), style="grey58", overflow="fold"))
    elif item.kind == "select":
        lines.append(Text(t("set.fan_profile_note"), style="grey58", overflow="fold"))
    else:
        value = view["pending"].get(item.key, item.current)
        try:
            plan = make_plan(item, value, view, state)
            for step in plan["steps"]:
                if "run" in step:
                    lines.append(Text(f"{t('set.will_run')} {command_text(step['run'])}",
                                      style="grey58", overflow="fold"))
        except (ValueError, fanstore.StoreError):
            pass
    return lines or [Text("")]
