"""Dashboard rendering with Rich: panels, bars, graphs, themes."""

import io
import time

from rich.align import Align
from rich.cells import cell_len
from rich.console import Console, Group
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from .drivers_view import profile_label as profile_label_of

THEMES = {
    "rog": {
        "accent": "bold red",
        "key": "bold red",
        "border": "grey35",
        "title": "bold white",
        "dim": "grey58",
        "bar": "red",
        "graph_cpu": "cyan",
        "graph_gpu": "green",
        "graph_power": "magenta",
    },
    "ice": {
        "accent": "bold cyan",
        "key": "bold cyan",
        "border": "blue",
        "title": "bold white",
        "dim": "grey58",
        "bar": "cyan",
        "graph_cpu": "bright_blue",
        "graph_gpu": "bright_cyan",
        "graph_power": "white",
    },
    "matrix": {
        "accent": "bold green",
        "key": "bold bright_green",
        "border": "dark_green",
        "title": "bold bright_green",
        "dim": "green",
        "bar": "green",
        "graph_cpu": "bright_green",
        "graph_gpu": "green",
        "graph_power": "yellow",
    },
}

DEFAULT_LIMITS = [70, 85, 92]


def temp_style(temp: float | None, limits: list | None = None) -> str:
    if temp is None:
        return "grey58"
    # frío=azul, normal=verde, cerca del límite=naranja, crítico=rojo
    lo, mid, hi = (limits or DEFAULT_LIMITS)[:3]
    if temp < lo:
        return "bright_blue"
    if temp < mid:
        return "green"
    if temp < hi:
        return "dark_orange"
    return "bold red"


def bar(percent: float | None, width: int = 18, style: str = "red") -> Text:
    pct = max(0.0, min(100.0, percent or 0))
    filled = int(width * pct / 100)
    text = Text()
    text.append("█" * filled, style=style)
    text.append("░" * (width - filled), style="grey30")
    return text


def _fmt(value, suffix="", nd=1, na=""):
    if value is None:
        # "N/A" + motivo corto (na) para no dejar un hueco mudo
        return Text(f"N/A ({na})" if na else "N/A", style="grey58")
    if isinstance(value, float):
        value = round(value, nd)
    return Text(f"{value}{suffix}")


def _num(value, spec: str, suffix: str = "") -> str:
    """`value` formateado, o "N/A" si falta (lector caído): nunca un 0 inventado."""
    return "N/A" if value is None else f"{value:{spec}}{suffix}"


def _temp_text(temp, limits, na="") -> Text:
    if temp is None:
        return _fmt(None, na=na)
    return Text(f"{temp:.0f}°C", style=temp_style(temp, limits))


def _kv(table: Table, key: str, value) -> None:
    table.add_row(Text(key, style="grey74"), value if isinstance(value, Text) else Text(str(value)))


def _grid() -> Table:
    table = Table.grid(padding=(0, 1))
    table.add_column(min_width=11)
    table.add_column()
    return table


# Labels are dropped in this order (key letter kept) when the bar is wider than the terminal.
KEYS_DROP_ORDER = ("w", "d", "s", "l", "u", "i", "f", "e", "t", "g", "p", "v", "q", "o", "c")  # h keeps its label


# Clickable places of the last frame build() drew: (x0, y0, x1, y1, action), ends excluded.
# action is "key:<k>" (does what the key does), "sort:<cpu|mem>" or "row:<index>" (process
# view). app.py reads it when a click arrives; it is rebuilt on every frame.
HITS: list[tuple[int, int, int, int, str]] = []
KEY_SPANS: list[tuple[int, int, str]] = []  # (start, end) cells of each key in the keys bar


def keys_bar(t, th, message: str = "", width: int | None = None) -> Text:
    pairs = t("keys_pairs")
    unlabelled: set[str] = set()

    def make(sep: str) -> Text:
        text = Text(justify="center")
        KEY_SPANS.clear()
        if message:
            text.append(message + "   ", style="bold yellow")
        for i, (key, label) in enumerate(pairs):
            if i:
                text.append(sep, style="grey30")
            start = cell_len(text.plain)
            text.append(key, style=th["key"])
            if key not in unlabelled:
                text.append(f" {label}", style="grey58")
            KEY_SPANS.append((start, cell_len(text.plain), key))
        return text

    text = make("  ·  ")
    if width is None or cell_len(text.plain) <= width:
        return text
    for key in (None, *KEYS_DROP_ORDER):
        if key:
            unlabelled.add(key)
        text = make(" · ")
        if cell_len(text.plain) <= width:
            break
    return text  # shortcut: still wraps below ~40 columns, under the 60-column gate anyway


def _gpu_off_reason(info, t) -> str:
    return t("gpu_off") if info.get("mode") == "Integrated" else t("gpu_suspended")


def _clip(text: str, width: int) -> str:
    """`text` cut to `width` cells with an ellipsis (cell-width aware)."""
    if cell_len(text) <= width:
        return text
    clipped = Text(text)
    clipped.truncate(width, overflow="ellipsis")
    return clipped.plain


def _power_controls(state) -> dict:
    pc = state.get("power_control")
    if not pc:
        return {}
    raw = pc.get("controls", {})
    return raw if isinstance(raw, dict) else {c["key"]: c for c in raw}


def _control_value(controls: dict, key: str, t) -> str | None:
    """"140 W", t("power_na") when the control has no value, None when it is absent."""
    ctrl = controls.get(key)
    if ctrl is None:
        return None
    if ctrl.get("value") is None:
        return t("power_na")
    return f"{ctrl['value']} {ctrl.get('unit', '')}".strip()


def _na_os(state, t) -> str:
    """Reason for a missing sensor, by OS: on Windows LibreHardwareMonitor can be
    opened; on macOS there is no way without root."""
    os_name = state.get("os")
    if os_name == "windows":
        return t("na_sensor_win")
    if os_name == "macos":
        return t("na_sensor_mac")
    return t("na_sensor")


def cpu_panel(state, t, th, width: int | None = None) -> Panel:
    """CPU details. Temperature and usage headline values live in hero_strip()."""
    cpu = state["cpu"]
    limits = state["limits"]["cpu"]
    table = _grid()
    na = _na_os(state, t)
    temps = Text()
    stats = [(t("graph_avg"), cpu["avg"]), (t("graph_max"), cpu["max"]),
             (t("graph_min"), cpu["min"])]
    narrow = width is not None and width < 60  # package gets its own row instead of wrapping
    if not narrow:
        stats.append(("pkg", cpu["package"]))
    for i, (label, val) in enumerate(stats):
        if i:
            temps.append(" · ", style="grey30")
        temps.append(f"{label} ", style="grey58")
        temps.append("N/A" if val is None else f"{val:.0f}",
                     style="grey58" if val is None else (temp_style(val, limits) if i == 0 else ""))
    temps.append(" °C", style="grey58")
    _kv(table, t("temp"), temps)
    if narrow:
        _kv(table, t("package"), _temp_text(cpu["package"], limits, na))
    hot = cpu["hot90"]
    _kv(table, t("hot_cores"), _fmt(None, na=na) if hot is None else f"{hot} {t('cores_suffix')}")
    _kv(table, t("freq"), _fmt(cpu["freq_ghz"], " GHz", 2, na))

    watts = state["cpu_watts"]
    if not state["rapl_available"]:
        hint = t("power_na_hint") if state.get("os") in (None, "linux") else na
        _kv(table, t("power"), Text(f"N/A ({hint})", style="grey58"))
    else:
        _kv(table, t("power"), _fmt(watts, " W", na=na))
    thr = cpu["throttle_count"]
    _kv(table, t("throttle"), _fmt(None, na=na) if thr is None else f"{thr} {t('events_suffix')}")
    # Power limits (formerly the standalone POWER line): read-only, only when the backend has them
    controls = _power_controls(state)
    pl1, pl2 = _control_value(controls, "pl1", t), _control_value(controls, "pl2", t)
    if pl1 is not None or pl2 is not None:
        _kv(table, "PL1 / PL2", Text(" / ".join(v or t("power_na") for v in (pl1, pl2)),
                                     style=th["dim"]))
    for key, label_key in (("dynamic_boost", "power_dboost"), ("thermal_target", "power_thermal")):
        value = _control_value(controls, key, t)
        if value is not None:
            _kv(table, t(label_key), Text(value, style=th["dim"]))

    title = Text(f" {t('cpu')} ", style=th["title"])
    return Panel(table, title=title, subtitle=_border_name(cpu["model"], th, width),
                 border_style=th["border"])


def _border_name(name, th, width: int | None) -> Text:
    """Device name for a panel's bottom border (CPU and GPU share the rule), in the theme's
    accent colour; "N/A" (dim) when unknown, cut with an ellipsis to the panel width minus
    the border corners."""
    return Text(_clip(name or "N/A", 40 if width is None else max(8, width - 8)),
                style=th["accent"] if name else th["dim"])


def gpu_name(state) -> str | None:
    """Name of the active GPU; the reader's last known name while the dGPU sleeps."""
    gpu = state["gpu"]
    return (gpu.get("active") or {}).get("name") or gpu.get("name")


def gpu_panel(state, t, th, width: int | None = None) -> Panel:
    """GPU details. Temperature, usage and VRAM headline values live in hero_strip()."""
    info = state["gpu"]
    active = info.get("active")
    table = _grid()

    na = t("na_sensor_mac") if state.get("os") == "macos" else t("na_sensor")
    # supergfxctl (hybrid/integrated mode) only exists on Linux: no row on Windows or macOS
    if state.get("os") not in ("windows", "macos"):
        mode = Text(info.get("mode") or f"N/A ({t('gpu_mode_na')})", style=th["accent"])
        if info.get("pending"):
            mode.append(f" → {info['pending']}", style="bold yellow")
            mode.append(f" ({t('gpu_pending')})", style="grey58")
        _kv(table, t("gpu_mode"), mode)
    if info.get("supported"):
        _kv(table, t("gpu_modes_avail"), Text(" · ".join(info["supported"]), style="grey58"))

    if active:
        _kv(table, t("power"), _fmt(active.get("power"), " W", na=na))
        clock, vclock = active.get("clock_mhz"), active.get("vram_clock_mhz")
        if clock is not None:
            freq = Text(f"{clock:.0f} MHz")
            if vclock is not None:
                freq.append(f"  (VRAM {vclock:.0f} MHz)", style="grey58")
            _kv(table, t("freq"), freq)
        used, total = active.get("vram_used"), active.get("vram_total")
        if used is not None and total:
            _kv(table, t("vram"), f"{used:.0f} / {total:.0f} MiB")
    else:
        # dGPU sin lectura: apagada (Integrated) o suspendida (Hybrid, ahorro de energía)
        _kv(table, t("state"), Text(_gpu_off_reason(info, t), style="grey58"))
    name = gpu_name(state)
    subtitle = _border_name(name, th, width) if active or name else None
    return Panel(table, title=Text(f" {t('gpu')} ", style=th["title"]), subtitle=subtitle,
                 border_style=th["border"])


def fans_panel(state, t, th, width: int | None = None) -> Panel:
    table = Table.grid(padding=(0, 1))
    table.add_column(min_width=9)
    table.add_column()
    table.add_column(justify="right")
    if not state["fans"]:
        # macOS: the RPM are in the SMC (no public API); it is not that there are no fans
        why = t("na_sensor_mac") if state.get("os") == "macos" else t("fans_none")
        body = Text(f"N/A · {why}", style="grey58")
        return Panel(body, title=Text(f" {t('fans')} ", style=th["title"]), border_style=th["border"])
    rows = []
    for fan in state["fans"]:
        label = (fan.get("label") or "?").replace("_fan", "").upper()
        rpm_text = Text(f"{fan['rpm']} RPM")
        if fan["rpm"] is None:
            rpm_text = _fmt(None, na=t("na_sensor"))
        elif fan["rpm"] == 0:
            rpm_text = Text(f"0 RPM ({t('fan_stopped')})", style="grey58")
        rows.append((label, fan["percent"], rpm_text))
    # Bar shrinks so label + bar + RPM always fit the panel (60-column RPM clipping).
    bar_w = 18
    if width is not None:
        label_w = max(9, *(cell_len(r[0]) for r in rows))
        rpm_w = max(cell_len(r[2].plain) for r in rows)
        bar_w = max(4, min(18, width - 4 - label_w - rpm_w - 2))
    for label, percent, rpm_text in rows:
        table.add_row(Text(label, style="grey74"), bar(percent, bar_w, th["bar"]), rpm_text)
    return Panel(table, title=Text(f" {t('fans')} ", style=th["title"]), border_style=th["border"])


def profile_panel(state, t, th) -> Panel:
    cpu = state["cpu"]
    table = _grid()
    na = f"N/A ({t('na_unavail')})"
    profile_label, profile_value = profile_label_of(state, t)
    vendor = ((state.get("sys") or {}).get("dmi") or {}).get("board_vendor") or ""
    # platform_profile is generic ACPI: "Perfil ASUS" only on ASUS machines
    if profile_label == t("asus_profile") and vendor and "asus" not in vendor.lower():
        profile_label = t("platform_profile")
    _kv(table, profile_label, Text(profile_value or na, style=th["accent"]))
    _kv(table, t("ppd_profile"), Text(state["ppd_profile"] or na, style=th["accent"]))
    _kv(table, t("epp"), cpu["epp"] or na)
    gov = Text(cpu["governor"] or na)
    if cpu["governor"] == "powersave" and (cpu["driver"] or "").endswith("pstate"):
        gov.append(f" {t('governor_note', driver=cpu['driver'])}", style="grey58")
    _kv(table, t("governor"), gov)

    battery = state["battery"]
    if battery and battery.get("capacity") is not None:
        text = Text()
        on_ac = battery.get("on_ac")
        if on_ac:
            text.append(f"⚡ {t('on_ac')}  ", style="bold green")
        elif on_ac is False:
            text.append(f"🔋 {t('on_battery')}  ", style="bold yellow")
        # on_ac None (sin adaptador legible, N-DEF-02): no se afirma la fuente
        text.append(f"{battery['capacity']}% ", style="bold")
        status = battery.get("status")
        key = BATTERY_STATUS.get(status or "")
        text.append(f"({t(key) if key else status or '?'}", style="grey58")
        if battery.get("charge_limit"):
            text.append(f", {t('charge_limit')} {battery['charge_limit']}%", style="grey58")
        text.append(")", style="grey58")
        if battery.get("watts") and not battery.get("on_ac"):
            text.append(f" {battery['watts']} W", style="yellow")
        # Health % and cycle count (v18 — appended inline, no redesign)
        if battery.get("health_percent") is not None:
            health = battery["health_percent"]
            style = "green" if health >= 80 else ("yellow" if health >= 60 else "bold red")
            text.append(f"  {t('battery_health')} {health}%", style=style)
        if battery.get("cycle_count") is not None:
            text.append(f"  {battery['cycle_count']} {t('battery_cycles')}", style="grey58")
        _kv(table, t("battery"), text)
    else:
        _kv(table, t("battery"), Text(f"N/A ({t('battery_none')})", style="grey58"))
    return Panel(table, title=Text(f" {t('profile')} ", style=th["title"]), border_style=th["border"])


# (i18n title key, series key, theme style, scale lo, scale hi)
# hi None = watts: scale 0..max(window max, WATTS_FLOOR) (kept for _graph_block callers)
# The History panel draws exactly these four: CPU and GPU temperature and usage.
GRAPHS = (
    ("cpu_temp_graph", "cpu_temp", "graph_cpu", 30, 100),
    ("cpu_usage_graph", "cpu_usage", "graph_cpu", 0, 100),
    ("gpu_temp_graph", "gpu_temp", "graph_gpu", 30, 100),
    ("gpu_util_graph", "gpu_util", "graph_gpu", 0, 100),
)
WATTS_FLOOR = 60
Y_LABEL = 5  # width of the y-axis label column ("100 ")


def _graph_block(t, spec, serie, width: int, th, now: float) -> Group:
    """One graph of exactly `width` cells: one-line title, 4 chart rows, time axis."""
    from . import graph

    label, _, style, lo, hi = spec
    samples = [(ts, v) for ts, v in serie.samples if ts >= now - serie.max_seconds]
    nums = [v for _, v in samples if v is not None]
    digits = 1 if hi is None else 0  # watts show a decimal
    if hi is None:
        hi = max(max(nums, default=0), WATTS_FLOOR)
    chart_w = width - Y_LABEL
    values = graph.resample(samples, now, chart_w)
    rows = graph.render(values, chart_w, 4, lo, hi)

    # Title parts, dropped from the right until the line fits; never wraps.
    last = samples[-1][1] if samples else None
    parts = [(t(label), th["dim"])]
    if last is not None:
        parts.append((f"{last:.{digits}f}", "bold"))
    elif not nums:  # empty slot (dGPU asleep, reader down): the frame stays, no fake line
        parts.append(("N/A", "grey58"))
    if len(nums) >= 2:
        for key, v in (("graph_min", min(nums)), ("graph_avg", sum(nums) / len(nums)),
                       ("graph_max", max(nums))):
            parts.append((f"{t(key)} {v:.{digits}f}", "grey58"))
    while True:
        title = Text()
        for i, (txt, st) in enumerate(parts):
            title.append(("  " if i else "") + txt, style=st)
        if cell_len(title.plain) <= width or len(parts) == 1:
            break
        parts.pop()
    title.truncate(width, overflow="ellipsis")

    left = graph.span_text(now - samples[0][0]) if len(samples) > 1 else ""
    now_txt = t("graph_now")
    fill = chart_w - cell_len(left) - cell_len(now_txt) - 2
    if not left or fill < 1:
        axis = " " * max(chart_w - cell_len(now_txt), 0) + now_txt
    else:
        axis = f"{left} {'─' * fill} {now_txt}"
    lines = [title]
    for i, row in enumerate(rows):
        text = f"{hi:.0f}" if i == 0 else (f"{lo:.0f}" if i == len(rows) - 1 else "")
        line = Text(f"{text:>{Y_LABEL - 1}} ", style="grey58")
        line.append(row, style=th[style])
        lines.append(line)
    lines.append(Text(" " * Y_LABEL + axis, style="grey58"))
    return Group(*lines)


def _history_layout(state, console_width: int, max_rows: int | None = None):
    """Graphs drawn and columns used. `max_rows` = rows of graphs allowed (None: default cap)."""
    # The four slots are always drawn, in a fixed place: a series without data (dGPU
    # asleep, reader down) shows an empty frame titled N/A instead of moving the others.
    specs = list(GRAPHS)
    # Four graphs: one row of four from 100 columns, a 2x2 grid (CPU row, GPU row) below.
    cols = next((n for n, w in ((4, 100), (2, 60)) if console_width >= w), 1)
    # Height budget: below 100 columns only the CPU row by default, otherwise SYSTEM
    # falls off a 40-row terminal. build() passes max_rows from the rows it really has.
    limit = cols * (max_rows or (1 if console_width < 100 else 2))
    specs = specs[:limit]
    return specs, min(cols, len(specs))


def history_height(state, console_width: int, max_rows: int | None = None) -> int:
    """Rows history_panel() takes: border + 6 per row of graphs (title, 4 chart rows, axis)."""
    specs, cols = _history_layout(state, console_width, max_rows)
    return 2 + 6 * -(-len(specs) // cols)


def history_panel(state, t, th, console_width: int, max_rows: int | None = None) -> Panel:
    series = state["series"]
    specs, cols = _history_layout(state, console_width, max_rows)
    gap = 2
    # shortcut: up to cols-1 spare cells at the right edge, spread them if it ever shows.
    width = (console_width - 4 - gap * (cols - 1)) // cols
    now = time.monotonic()
    table = Table.grid(padding=(0, gap))
    for _ in range(cols):
        table.add_column()
    from .history import Series

    blocks = [_graph_block(t, g, series.get(g[1]) or Series(900), width, th, now) for g in specs]
    for i in range(0, len(blocks), cols):
        row = blocks[i:i + cols]
        table.add_row(*row, *[""] * (cols - len(row)))
    return Panel(table, title=Text(f" {t('history')} ", style=th["title"]), border_style=th["border"])


def long_history_panel(state, t, th, console_width: int, height: int | None = None) -> Panel:
    """Key l (or a click on a graph): last 24 h of the SQLite history over the whole screen,
    one chart per metric (min/avg/max in its title). Too little room: the compact table."""
    from .history_view import charts, rows

    data = state.get("long_history") or {}
    entries = rows(data, t, 8)
    subtitle = t("lh.rows", n=data.get("rows", 0)) + " · " + t("back_hint")
    panel_kw = dict(title=Text(f" {t('lh.title')} ", style=th["title"]), subtitle=subtitle,
                    border_style=th["border"])
    if data.get("enabled") is False and not entries:
        return Panel(Text(t("lh.disabled"), style="grey58"), **panel_kw)
    if not entries:
        return Panel(Text(t("lh.empty"), style="grey58"), **panel_kw)
    inner_h = (height if height is not None else 40) - 2
    n = len(entries)
    cols = 2 if console_width >= 120 and n > 2 else 1
    per_col = -(-n // cols)
    each = inner_h // per_col  # title + chart rows for one metric
    gap = 3
    width = (console_width - 4 - gap * (cols - 1)) // cols
    if each >= 3 and width - Y_LABEL >= 20:
        blocks = []
        for (label, lo_t, avg_t, hi_t, unit), hi, lo, lines in charts(data, t, width - Y_LABEL, each - 1):
            title = Text(no_wrap=True, overflow="ellipsis")
            title.append(label, style=th["dim"])
            title.append(f"  {t('graph_min')} {lo_t}  ", style="grey62")
            title.append(f"{t('graph_avg')} {avg_t}", style="bold")
            title.append(f"  {t('graph_max')} {hi_t} {unit}", style="grey62")
            title.truncate(width, overflow="ellipsis")
            out = [title]
            for i, row in enumerate(lines):
                y = f"{hi:.0f}" if i == 0 else (f"{lo:.0f}" if i == len(lines) - 1 else "")
                line = Text(f"{y:>{Y_LABEL - 1}} ", style="grey58")
                line.append(row, style=th["graph_cpu"])
                out.append(line)
            blocks.append(Group(*out))
        grid = Table.grid(padding=(0, gap))
        for _ in range(cols):
            grid.add_column(width=width)
        for i in range(0, len(blocks), cols):
            part = blocks[i:i + cols]
            grid.add_row(*part, *[""] * (cols - len(part)))
        return Panel(grid, height=height, **panel_kw)
    spark_w = max(8, min(96, console_width - 52))
    body = Table.grid(padding=(0, 1))
    body.add_column(min_width=16, no_wrap=True, overflow="ellipsis")
    for _ in range(3):
        body.add_column(justify="right", min_width=7, no_wrap=True)
    body.add_column(no_wrap=True)
    body.add_column(no_wrap=True, overflow="crop")
    body.add_row(Text(""), *[Text(t(k), style="grey58") for k in ("graph_min", "graph_avg",
                                                                    "graph_max")],
                 Text(""), Text(""))
    for label, lo, avg, hi, unit, spark in rows(data, t, spark_w):
        body.add_row(Text(label, style=th["dim"]), Text(lo), Text(avg, style="bold"),
                     Text(hi), Text(unit, style="grey58"), Text(spark, style=th["graph_cpu"]))
    return Panel(body, height=height, **panel_kw)


def _ago(age_s: float, t) -> str:
    """Edad legible y localizada: minutos, horas o días."""
    if age_s < 3600:
        return t("smart_ago_min", n=max(1, int(age_s // 60)))
    if age_s < 86400:
        return t("smart_ago_h", n=int(age_s // 3600))
    return t("smart_ago_d", n=int(age_s // 86400))


def smart_line(disk: dict, t) -> Text | None:
    """Una línea SMART por disco, sin root: lee la caché que deja la app de escritorio.
    None si el backend no trae la clave `smart` (snapshot viejo)."""
    smart, cached = disk.get("smart"), disk.get("smart_cached")
    if not isinstance(smart, dict):
        return None
    line = Text(no_wrap=True, overflow="ellipsis")
    if isinstance(cached, dict) and cached.get("ok"):
        passed = cached.get("health_passed")
        mark, style = ("✓", "green") if passed is True else (("✗", "bold red") if passed is False else ("?", "grey58"))
        parts = []
        if cached.get("percentage_used") is not None:
            parts.append(t("smart_used", p=f"{cached['percentage_used']:.0f}"))
        if cached.get("temp_c") is not None:
            parts.append(f"{cached['temp_c']:.0f}°C")
        parts.append(_ago(cached.get("age_s") or 0, t))
        line.append("SMART ", style="grey74")
        line.append(mark, style=style)
        line.append(" " + " · ".join(parts), style="grey58")
        if cached.get("stale"):
            line.append(f" · {t('smart_stale')}", style="yellow")
        if isinstance(cached.get("self_test"), dict):  # old caches do not have it: skipped
            from .provenance_view import self_test_text
            last = cached["self_test"].get("last") or {}
            line.append(f" · {t('disk.selftest')}: ", style="grey58")
            line.append(self_test_text(cached["self_test"], t),
                        style="bold red" if last.get("passed") is False else "grey58")
    elif isinstance(cached, dict):  # el último intento guardado falló
        line.append(f"SMART: {t('smart_readfail')} · {_ago(cached.get('age_s') or 0, t)}", style="yellow")
    elif not smart.get("smartctl"):
        line.append(f"SMART: {t('smart_no_tool')}", style="grey58")
    else:
        line.append(f"SMART: {t('smart_none')}", style="grey58")
    return line


SYS_BAR_W = 18  # RAM and disk bars share this width (one bar column)


def _pad(text: Text, width: int, right: bool = False) -> Text:
    """`text` padded with spaces to `width` cells (right-aligned when `right`)."""
    gap = max(0, width - cell_len(text.plain))
    if not gap:
        return text
    out = Text(" " * gap) + text if right else text + Text(" " * gap)
    return out


def _disk_temp(disk: dict) -> Text:
    temp = disk.get("temp")
    if temp is None:
        return Text("—", style="grey42")
    return Text(f"{temp:.0f}°C", style="grey58")


def _disk_io(disk: dict, widths: tuple[int, int] = (0, 0)) -> Text:
    """Read/write rate of EVERY disk, idle ones included ("↓0.0 ↑0.0 MB/s"): the column
    never disappears. `widths` right-aligns the two numbers so every row's arrows and
    unit line up."""
    r, w = disk.get("read_mbps"), disk.get("write_mbps")
    busy = (r or 0) > 0.05 or (w or 0) > 0.05
    rw, ww = widths
    return Text(f"↓{_num(r, '.1f'):>{rw}} ↑{_num(w, '.1f'):>{ww}} MB/s",
                style="grey74" if busy else "grey42")


def top_procs_line(state, t, th, n: int = 4) -> Text:
    """One line with the processes using the most CPU, for when the processes panel has no
    room: `o` opens the full view."""
    line = Text(no_wrap=True, overflow="ellipsis")
    line.append(f"{t('pv.top')}  ", style="grey74")
    procs = [p for p in state.get("procs") or () if p.get("name")][:n]
    if not procs:
        line.append("—", style="grey58")
    for i, proc in enumerate(procs):
        if i:
            line.append("  ·  ", style="grey30")
        line.append(proc["name"])
        line.append(" " + _num(proc.get("cpu"), ".1f", "%"), style=th["accent"])
    line.append("   o ", style=th["key"])
    line.append(t("pv.key"), style="grey58")
    return line


def system_panel(state, t, th, smart: bool = True, top_procs: bool = False) -> Panel:
    """One grid for the whole panel: label | bar | used/total | % | I/O | temp | SMART.
    RAM uses the same label, bar and number columns as the disks; every disk gets one row
    with the same fields. Network, load and uptime close the panel on their own row.
    `smart` adds the per-disk temperature and TRIM depth lines (only with room)."""
    info = state["sys"]
    disks = info["disks"]
    labels = [t("ram"), t("net")] + [d.get("label") or "?" for d in disks]
    label_w = min(12, max(6, *(cell_len(x) for x in labels)))

    def label(text: str) -> Text:
        return _pad(Text(_clip(text, label_w), style="grey74"), label_w)

    rows = []  # (label, bar, size, pct, io, temp, smart)
    if info["ram_total_gb"] is None or info["ram_used_gb"] is None:
        rows.append((t("ram"), bar(None, SYS_BAR_W, "grey30"), Text("N/A", style="grey58"),
                     Text(""), None, None, None))
    else:
        rows.append((t("ram"), bar(info["ram_percent"], SYS_BAR_W, th["bar"]),
                     Text(f"{info['ram_used_gb']:.1f}/{info['ram_total_gb']:.0f}G"),
                     Text(_num(info["ram_percent"], "", "%")), None, None, None))
    io_cols = (max([0] + [len(_num(d.get("read_mbps"), ".1f")) for d in disks]),
               max([0] + [len(_num(d.get("write_mbps"), ".1f")) for d in disks]))
    for disk in disks:
        if disk.get("used_gb") is None or disk.get("total_gb") is None:
            size = Text("N/A", style="grey58")
        else:
            size = Text(f"{disk['used_gb']:.0f}/{disk['total_gb']:.0f}G")
        rows.append((disk.get("label") or "?", bar(disk.get("percent"), SYS_BAR_W, th["bar"]),
                     size, Text(_num(disk.get("percent"), "", "%")), _disk_io(disk, io_cols),
                     _disk_temp(disk), smart_line(disk, t)))

    size_w = max(cell_len(r[2].plain) for r in rows)
    pct_w = max(4, *(cell_len(r[3].plain) for r in rows))
    io_w = max([15] + [cell_len(r[4].plain) for r in rows if r[4] is not None])
    temp_w = max([4] + [cell_len(r[5].plain) for r in rows if r[5] is not None])
    lines = []
    for name, bar_text, size, pct, io, temp, smart_text in rows:
        line = Text(no_wrap=True, overflow="ellipsis")
        line.append_text(label(name))
        line.append(" ")
        line.append_text(bar_text)
        line.append("  ")
        line.append_text(_pad(size, size_w, right=True))
        line.append(" ")
        line.append_text(_pad(pct, pct_w, right=True))
        if io is not None:
            line.append("   ")
            line.append_text(_pad(io, io_w))
            line.append("  ")
            line.append_text(_pad(temp, temp_w, right=True))
            if smart_text is not None:
                line.append("   ")
                line.append_text(smart_text)
        lines.append(line)

    if info["rx_mbps"] is None or info["tx_mbps"] is None:
        net = Text("N/A", style="grey58")
    else:
        net = Text(f"↓{info['rx_mbps']:.1f} ↑{info['tx_mbps']:.1f} Mb/s")
    avg = info["load"]
    misc = Text(no_wrap=True, overflow="ellipsis")
    misc.append_text(label(t("net")))
    misc.append(" ")
    misc.append_text(net)
    misc.append(f"  ·  {t('load')} ", style="grey74")
    if avg and len(avg) >= 3:
        misc.append(f"{avg[0]:.2f} {avg[1]:.2f} {avg[2]:.2f}")
    else:
        misc.append("N/A", style="grey58")
    misc.append(f"  ·  {t('uptime')} ", style="grey58")
    misc.append(_num(info["uptime_h"], ".1f", "h"), style="grey58")
    lines.append(misc)
    if top_procs:
        lines.append(top_procs_line(state, t, th))

    if smart:  # temperature of ALL disks and TRIM: only when there is room
        from .provenance_view import temps_line, trim_line
        for text in (temps_line(info, t), trim_line(info, t)):
            if text:
                lines.append(Text(text, style="grey58", no_wrap=True, overflow="ellipsis"))

    return Panel(Group(*lines), title=Text(f" {t('system')} ", style=th["title"]),
                 border_style=th["border"])


def processes_panel(state, t, th, limit: int = 5) -> Panel:
    table = Table.grid(padding=(0, 2))
    table.add_column(min_width=7, justify="right")
    table.add_column(min_width=26, no_wrap=True, overflow="ellipsis")
    table.add_column(min_width=9, justify="right")
    table.add_column(justify="right")
    table.add_row(
        Text("PID", style="grey42"), Text(t("proc_name"), style="grey42"),
        Text(t("proc_cpu"), style="grey42"), Text(t("proc_ram"), style="grey42"),
    )
    for proc in state["procs"][:limit]:
        table.add_row(
            Text(str(proc["pid"]), style="grey58"),
            Text(proc.get("name") or "?"),
            Text(_num(proc.get("cpu"), ".1f", "%"), style=th["accent"]),
            Text(_num(proc.get("mem_mb"), "", " MB"), style="grey74"),
        )
    return Panel(table, title=Text(f" {t('processes')} ", style=th["title"]),
                 border_style=th["border"])


def events_panel(state, t, th, full: bool = False) -> Panel:
    events = list(state["events"])
    # filtro de severidad (tecla f): all -> warn+ (warn y crit) -> crit
    flt = state.get("events_filter", "all")
    if flt != "all":
        keep = ("crit",) if flt == "crit" else ("warn", "crit")
        events = [e for e in events if e[1] in keep]
    if not full:
        events = events[-4:]
    if events:
        lines = []
        for stamp, level, message, *_ in events:  # eventos: (hora, nivel, msg, categoría, ctx)
            style = {"crit": "bold red", "warn": "yellow"}.get(level, "grey74")
            line = Text(f"{stamp}  ", style="grey58")
            line.append(message, style=style)
            lines.append(line)
        body = Group(*lines)
    else:
        body = Text(t("no_events"), style="grey58")
    title = t("events_all_title") if full else t("events")
    if flt != "all":
        title = f"{title} · {t('events_filter_' + flt)}"
    subtitle = None if full else Text(t("events_hint"), style=th["dim"])
    return Panel(body, title=Text(f" {title} ", style=th["title"]),
                 subtitle=subtitle, border_style=th["border"])


BADGE_WINDOW_S = 600  # a warn/crit event older than 10 minutes no longer raises the badge


def _event_age(event, now: float) -> float | None:
    """Seconds since `event` (hora, nivel, msg, cat, ctx); None when it cannot be dated."""
    ctx = event[4] if len(event) > 4 and isinstance(event[4], dict) else {}
    if isinstance(ctx.get("ts_epoch"), (int, float)):
        return now - ctx["ts_epoch"]
    # shortcut: only the "HH:MM:SS" stamp exists (older producers); it is compared with the
    # local clock modulo 24 h, so an event of exactly 24 h ago looks new. Drop when every
    # producer sends ts_epoch.
    try:
        h, m, sec = (int(x) for x in str(event[0]).split(":"))
    except ValueError:
        return None
    local = time.localtime(now)
    now_s = local.tm_hour * 3600 + local.tm_min * 60 + local.tm_sec
    return (now_s - (h * 3600 + m * 60 + sec)) % 86400


def alert_badge(state, t, th, width: int | None = None, now: float | None = None) -> Text | None:
    """One line for the main screen: warn/crit events of the last 10 minutes; None if none.
    The full list (key v) is events_panel(full=True)."""
    now = time.time() if now is None else now
    recent = []
    for event in state["events"]:
        if event[1] not in ("warn", "crit"):
            continue
        age = _event_age(event, now)
        if age is not None and 0 <= age <= BADGE_WINDOW_S:
            recent.append(event)
    if not recent:
        return None
    style = "bold red" if any(e[1] == "crit" for e in recent) else "yellow"
    count = t("alert_badge_one" if len(recent) == 1 else "alert_badge_many", n=len(recent))
    head = Text(f"⚠ {count} · ", style=style)
    stamp = recent[-1][0]
    tail = Text(f" {stamp} · ", style="grey58")
    tail.append("v", style=th["key"])
    message = recent[-1][2]
    if width is not None:
        message = _clip(message, max(1, width - cell_len(head.plain) - cell_len(tail.plain)))
    line = Text(no_wrap=True, overflow="ellipsis")
    line.append_text(head)
    line.append(message, style=style)
    line.append_text(tail)
    return line


PCT_LIMITS = [50, 75, 90]  # colour breakpoints for usage percentages (temp_style scale)
# sysfs power_supply/status (Windows reports the same words) -> i18n key
BATTERY_STATUS = {"Charging": "bat.charging", "Discharging": "bat.discharging",
                  "Full": "bat.full", "Not charging": "bat.not_charging"}


def battery_status(state, t, width: int | None = None) -> str:
    """Battery for the top strip: "⚡ 80% · not charging". The longest form that fits
    `width` cells: with icon and separator, then without them, then cut. "N/A" without a
    battery; an unknown status shows only the percentage."""
    battery = state.get("battery") or {}
    cap = battery.get("capacity")
    if cap is None:
        return f"N/A · {t('battery_none')}" if width is None or width >= 16 else "N/A"
    icon = {True: "⚡ ", False: "🔋 "}.get(battery.get("on_ac"), "")
    key = BATTERY_STATUS.get(battery.get("status") or "")
    word = t(key) if key else ""
    forms = [f"{icon}{cap}% · {word}", f"{icon}{cap}% {word}", f"{cap}% {word}"] if word \
        else [f"{icon}{cap}%", f"{cap}%"]
    if width is None:
        return forms[0]
    for form in forms:
        if cell_len(form) <= width:
            return form
    return _clip(forms[-1], width)
PROFILE_ABBR = {"performance": "perf", "balanced": "bal", "power-saver": "saver"}


def _hero_readings(state, t, th) -> list[tuple]:
    """Six headline readings: (label, text|None, bar percent|None, style, extra, gpu-off reason).
    text None = N/A (never a made-up 0)."""
    cpu, gpu = state["cpu"], state["gpu"]
    active = gpu.get("active")
    reason = None if active else _gpu_off_reason(gpu, t)
    active = active or {}
    crit_cpu = (state["limits"]["cpu"] or DEFAULT_LIMITS)[2]

    def pct(value):
        return None if value is None else (f"{value:.0f}%", value, temp_style(value, PCT_LIMITS))

    def reading(label, shown, off=None, extra=None):
        text, percent, style = shown or (None, None, "grey58")
        return (label, text, percent, style, extra, off)

    avg = cpu["avg"]
    cpu_temp = None if avg is None else (
        f"{avg:.0f}°C", avg / crit_cpu * 100, temp_style(avg, state["limits"]["cpu"]))
    pkg = cpu["package"]
    gtemp = active.get("temp")
    gpu_temp = None if gtemp is None else (
        f"{gtemp:.0f}°C", gtemp / (state["limits"]["gpu"] or DEFAULT_LIMITS)[2] * 100,
        temp_style(gtemp, state["limits"]["gpu"]))
    used, total = active.get("vram_used"), active.get("vram_total")
    vram = None
    if used is not None and total:
        vram = (f"{used / 1024:.1f}/{total / 1024:.0f} GB", used / total * 100,
                temp_style(used / total * 100, PCT_LIMITS))

    extra = battery_status(state, t)
    profile = state["asus_profile"]
    return [
        reading(t("cpu_temp_graph"), cpu_temp, extra=None if pkg is None else f"pkg {pkg:.0f}°C"),
        reading(t("cpu_usage_graph"), pct(cpu["usage"])),
        reading(t("gpu_temp_graph"), gpu_temp, reason),
        reading(t("gpu_util_graph"), pct(active.get("util")), reason),
        reading(t("vram"), vram, reason),
        (t("profile"), profile, None, th["accent"], extra, None),
    ]


def hero_strip(state, t, th, console_width: int):
    """Headline readings under the keys bar: six tiles from 100 columns, a 3x2 grid of
    one-line cells below. CPU temperature is cpu["avg"], the value the header state and the
    History CPU graph use."""
    readings = _hero_readings(state, t, th)
    if console_width < 100:
        grid = Table.grid(expand=True)
        for _ in range(3):
            grid.add_column(ratio=1)
        cells = []
        for label, text, _, style, extra, off in readings:
            if label == t("profile"):
                short = PROFILE_ABBR.get(text, (text or "")[:6]) if text else "N/A"
                cell = Text(f"{short} {battery_status(state, t, console_width // 3 - 6)}",
                            style=style if text else "grey58")
            elif off:
                cell = Text(f"{label.split()[0]} {off if label == t('gpu_temp_graph') else '—'}",
                            style="grey58")
            else:
                cell = Text(f"{label.split()[0]} ", style="grey74")
                cell.append("N/A" if text is None else text, style="grey58" if text is None
                            else f"bold {style}")
            cell.no_wrap, cell.overflow = True, "ellipsis"
            cells.append(cell)
        grid.add_row(*cells[:3])
        grid.add_row(*cells[3:])
        return grid

    inner = console_width // 6 - 4  # tile width minus border and padding
    grid = Table.grid(expand=True)
    tiles = []
    for label, text, percent, style, extra, off in readings:
        grid.add_column(ratio=1)
        if off:
            body = Text(off, style="grey58")  # wraps; the tile height crops it to 2 lines
            border = th["border"]
        else:
            big = Text("N/A" if text is None else text, style="grey58" if text is None
                       else f"bold {style}", no_wrap=True, overflow="ellipsis")
            second = Text("")
            if label == t("profile"):  # battery state under the profile, with or without it
                second = Text(battery_status(state, t, inner), style="grey74",
                              no_wrap=True, overflow="ellipsis")
            if text is None:
                border = th["border"]
            else:
                border = style
                if percent is not None:
                    if extra and cell_len(big.plain) + 1 + cell_len(extra) <= inner:
                        big.append(f" {extra}", style="grey58")
                    second = bar(percent, max(4, inner), style)
            body = Group(big, second)
        tiles.append(Panel(body, title=Text(f" {label} ", style="grey74"), title_align="left",
                           border_style=border, height=4))
    grid.add_row(*tiles)
    return grid


def thermal_state(avg: float | None, t, limits) -> Text:
    if avg is None:
        return Text("N/A", style="grey58")
    lo, mid, hi = (limits or DEFAULT_LIMITS)[:3]
    if avg < lo:
        return Text(t("state_cold"), style="bold green")
    if avg < mid:
        return Text(t("state_normal"), style="bold yellow")
    if avg < hi:
        return Text(t("state_hot"), style="bold dark_orange")
    return Text(t("state_critical"), style="bold red")


_MEASURE = Console(file=io.StringIO(), force_terminal=False, color_system=None)


def _height(renderable, width: int) -> int:
    """Rows `renderable` takes at `width` cells."""
    return len(_MEASURE.render_lines(renderable, _MEASURE.options.update_width(width), pad=False))


def _columns(groups, col_w: int) -> Table:
    """Side-by-side columns of stacked panels; the last panel of each column is stretched so
    the bottoms line up."""
    heights = [[_height(p, col_w) for p in g] for g in groups]
    target = max(sum(h) for h in heights)
    grid = Table.grid(expand=True)
    for _ in groups:
        grid.add_column(ratio=1)
    for g, h in zip(groups, heights):
        g[-1].height = h[-1] + target - sum(h)
    grid.add_row(*(Group(*g) for g in groups))
    return grid


def _budget(rem: int, sys_full: int, sys_lean: int, hist: dict) -> tuple[int, bool, int]:
    """Split the `rem` rows left under the panels: (history rows of graphs, SMART lines,
    process rows). History keeps one row of graphs before anything else is cut; extras are
    added SMART first, then Processes (>= 4 rows with the border), then more graph rows.
    Cut order when short is the reverse. History 0 = dropped (SYSTEM lean still shown).
    shortcut: if even SYSTEM does not fit, Rich crops the tail; one-column terminals under
    ~50 rows lose SYSTEM. Upgrade by paging the panels."""
    if rem >= sys_full + hist[1]:
        smart, left = True, rem - sys_full - hist[1]
    elif rem >= sys_lean + hist[1]:
        smart, left = False, rem - sys_lean - hist[1]
    else:
        return 0, False, 0
    procs = min(5, left - 3) if left >= 4 else 0
    left -= procs + 3 if procs else 0
    k = 1
    for n in (2, 3):
        if hist[n] > hist[k] and left >= hist[n] - hist[k]:
            left -= hist[n] - hist[k]
            k = n
    return k, smart, procs


MIN_COLS, MIN_ROWS = 60, 20  # por debajo, el layout se rompe: mostrar un aviso


def build(state, t, console_width: int, console_height: int | None = None):
    from . import __version__

    if console_height is not None and (console_width < MIN_COLS or console_height < MIN_ROWS):
        msg = Text(t("term_small", w=MIN_COLS, h=MIN_ROWS), style="bold yellow", justify="center")
        return Align.center(msg, vertical="middle", height=console_height)

    th = THEMES.get(state["theme"], THEMES["rog"])
    HITS.clear()

    header = Text(justify="center")
    header.append(f"ROG MONITOR v{__version__}", style=th["accent"])
    header.append("   ")
    header.append_text(thermal_state(state["cpu"]["avg"], t, state["limits"]["cpu"]))

    bar_line = keys_bar(t, th, state.get("message", ""), console_width)
    bar_h = _height(bar_line, console_width)
    if bar_h == 1:  # a click on a key in the bar does what the key does
        left = max(0, (console_width - cell_len(bar_line.plain)) // 2)
        for start, end, key in KEY_SPANS:
            HITS.append((left + start, 1, left + end, 2, "key:" + key))

    if state.get("update_view"):
        view = state["update_view"]
        body = Text("\n".join(view["lines"]))
        body.append("\n\n")
        if view.get("busy"):
            body.append(t("upd.running"), style="bold yellow")
        else:
            body.append(t("upd.keys"), style=th["key"])
        return Group(header, bar_line, Panel(body, title=Text(f" {t('upd.title')} ", style=th["title"]),
                                             border_style=th["border"]))

    if state.get("help_visible"):
        return Group(
            header,
            bar_line,
            Panel(Text(t("help_body")), title=Text(f" {t('help_title')} ", style=th["title"]),
                  border_style=th["border"]),
        )

    if state.get("disk_view"):
        from .tui_disk import disk_panel
        used = 1 + _height(bar_line, console_width)
        return Group(header, bar_line, disk_panel(
            state["disk_view"], t, th, console_width,
            None if console_height is None else console_height - used))

    if state.get("settings_view"):
        from .tui_settings import settings_panel
        used = 1 + _height(bar_line, console_width)
        return Group(header, bar_line, settings_panel(
            state, state["settings_view"], t, th, console_width,
            None if console_height is None else console_height - used))

    if state.get("procs_view"):
        from .tui_procs import SORTS, layout, procs_panel
        used = 1 + bar_h
        height = None if console_height is None else console_height - used
        panel, page = procs_panel(state["procs_view"], t, th, console_width, height)
        state["procs_view"]["page"] = page
        cols = layout(console_width)
        for key in SORTS:
            x0, x1 = cols[key]
            HITS.append((x0, used + 1, x1, used + 2, "sort:" + key))
        top = state["procs_view"]["top"]
        n = len(state["procs_view"]["rows"])
        for i in range(min(page, max(0, n - top))):
            HITS.append((1, used + 2 + i, console_width - 1, used + 3 + i, f"row:{top + i}"))
        return Group(header, bar_line, panel)

    if state.get("detail_view") in ("cpu", "gpu", "provenance", "drivers"):
        if state["detail_view"] == "cpu":
            from .cpu_info_view import rows
        elif state["detail_view"] == "gpu":
            from .gpu_info_view import rows
        elif state["detail_view"] == "provenance":
            from .provenance_view import rows
        else:
            from .drivers_view import rows
        table = Table.grid(expand=True)
        table.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        table.add_column(ratio=2, no_wrap=True, overflow="ellipsis")
        entries = rows(state, t)
        size = max(1, (console_height or 40) - 7)
        pages = max(1, (len(entries) + size - 1) // size)
        page = state.get("detail_page", 0) % pages
        for _, label, value, source in entries[page * size:(page + 1) * size]:
            table.add_row(Text(label), Text(str(value) + (" · " + source if source else "")))
        title = t("prov.title").upper() if state["detail_view"] == "provenance" else state["detail_view"].upper()
        return Group(header, bar_line, Panel(table, title=title, subtitle=f"[ / ] · {page + 1}/{pages} · {t('back_hint')}",
                                             border_style=th["border"]))

    if state.get("detail_view") == "history":
        used = 1 + bar_h
        return Group(header, bar_line, long_history_panel(
            state, t, th, console_width, None if console_height is None else console_height - used))

    if state.get("events_visible"):
        return Group(header, bar_line, events_panel(state, t, th, full=True))

    n_cols = 3 if console_width >= 140 else (2 if console_width >= 100 else 1)
    col_w = console_width // n_cols  # floor: the narrowest a column can be
    cpu = cpu_panel(state, t, th, col_w)
    gpu = gpu_panel(state, t, th, col_w)
    fans = fans_panel(state, t, th, col_w)
    profile = profile_panel(state, t, th)
    group_keys = {3: [["i"], ["u"], ["c", "c"]], 2: [["i", "c"], ["u", "c"]],
                  1: [["i", "u", "c", "c"]]}[n_cols]
    groups = {3: [[cpu], [gpu], [fans, profile]], 2: [[cpu, fans], [gpu, profile]],
              1: [[cpu, gpu, fans, profile]]}[n_cols]
    top = _columns(groups, col_w)
    hero = hero_strip(state, t, th, console_width)
    badge = alert_badge(state, t, th, console_width)

    hidden = set(state.get("panels_hidden") or ())  # turned off in settings (c)
    show_hist, show_sys = "history" not in hidden, "system" not in hidden
    show_procs = "procs" not in hidden
    k, with_smart, procs = None, True, 5  # one-shot print (no height): default caps, no budget
    if console_height is not None:
        fixed = (1 + sum(_height(r, console_width) for r in (bar_line, hero, top))
                 + (badge is not None))
        # The SYSTEM heights count the top-processes line: it stands in for the processes
        # panel when that panel has no room, so "Processes: shown" always shows something.
        line = show_procs and show_sys
        k, with_smart, procs = _budget(
            console_height - fixed,
            _height(system_panel(state, t, th, top_procs=line), console_width) if show_sys else 0,
            _height(system_panel(state, t, th, smart=False, top_procs=line), console_width)
            if show_sys else 0,
            {n: history_height(state, console_width, n) if show_hist else 0 for n in (1, 2, 3)})
    if not show_procs:
        procs = 0

    rows = [header, bar_line, hero] + ([badge] if badge is not None else []) + [top]
    actions: list[str | None] = [None, None, None] + ([None] if badge is not None else []) + [None]
    if k != 0 and show_hist:
        rows.append(history_panel(state, t, th, console_width, k))
        actions.append("key:l")
    if show_sys:
        rows.append(system_panel(state, t, th, with_smart, top_procs=show_procs and not procs))
        actions.append("key:w")
    if procs:
        rows.append(processes_panel(state, t, th, procs))
        actions.append("key:o")

    # Clickable panels: the top grid opens CPU (i), GPU (u) or settings (c); the rows below
    # open the 24 h history (l), the disk space view (w) and the processes (o).
    y = 0
    for row, action in zip(rows, actions):
        h = _height(row, console_width)
        if row is top:
            heights = [[_height(p, col_w) for p in g] for g in groups]
            target = max(sum(hs) for hs in heights)
            for ci, (hs, keys) in enumerate(zip(heights, group_keys)):
                x0 = ci * console_width // n_cols
                x1 = (ci + 1) * console_width // n_cols
                py = y
                for pi, (ph, key) in enumerate(zip(hs, keys)):
                    if pi == len(hs) - 1:
                        ph += target - sum(hs)
                    HITS.append((x0, py, x1, py + ph, "key:" + key))
                    py += ph
        elif action:
            HITS.append((0, y, console_width, y + h, action))
        y += h
    return Group(*rows)
