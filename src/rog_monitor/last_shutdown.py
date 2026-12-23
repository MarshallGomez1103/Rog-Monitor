"""Why the computer had to be turned off by force.

While the app runs, a small "black box" keeps the last minutes on disk. At the next start the
journal of the previous boot says whether it ended in order; if it did not, the black box and the
last kernel lines suggest why. Linux only, no root, stdlib only.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time

from . import flatpak_host
from .config import DATA_DIR

BOX_NAME = "blackbox.jsonl"
REPORT_NAME = "last-shutdown.json"
EVERY_S = 5
KEEP_S = 600          # minutes of each boot that stay on disk
SHOWN_S = 300         # minutes that travel with the report
COMPACT_LINES = 200   # lines of this boot before the file is rewritten
RISE_S = 270          # how far back a filling memory is looked for
END_S = 120           # an orderly end is logged this close to the last entry
JOURNAL_LINES = 4000
TIMEOUT_S = 30

# Only systemd itself (PID 1, root) proves an orderly end. Where /var is its own mount, the journal
# stops being saved before "Reached target shutdown", and the flush service stopping is the last proof.
_ORDERLY = re.compile(
    r"(?:Stopping systemd-journal-flush\.service\b"
    r"|Reached target (?:(?:shutdown|poweroff|reboot|halt|kexec|soft-reboot|final)\.target"
    r"|(?:System )?(?:Shutdown|Power[- ]Off|Reboot|Final Step))\b"
    r"|Shutting down\.)")

# Kernel lines that name a cause: (cause, probably, pattern). An ordinary throttle line is not one.
_KERNEL = (
    ("memory", True, re.compile(r"Out of memory: Killed process \d+ \((?P<program>[^)]*)\)")),
    ("graphics", True, re.compile(r"NVRM: Xid|GPU has fallen off the bus|amdgpu.*(?:GPU reset|ring \S+ timeout)"
                                  r"|i915.*GPU HANG")),
    ("kernel", False, re.compile(r"Kernel panic - not syncing")),
    ("kernel", True, re.compile(r"^(?:BUG: (?:unable to handle|kernel NULL pointer)|Oops: |general protection fault"
                                r"|watchdog: BUG: soft lockup|.*Watchdog detected hard LOCKUP)")),
    ("heat", True, re.compile(r"critical temperature reached|thermal shutdown", re.IGNORECASE)),
)

TEXT = {
    "en": {
        "title": "The computer was turned off by force", "cause": "Cause: {what}.",
        "probably": "Probable cause: {what}.", "memory": "the memory was filling up", "heat": "it got too hot",
        "battery": "the battery ran out", "graphics": "the graphics driver failed",
        "kernel": "the system kernel crashed", "unrecorded": "The cause was not recorded.",
        "figures": " (from {a} % to {b} %)", "program": ", program: {name}",
    },
    "es": {
        "title": "El equipo se apagó a la fuerza", "cause": "Causa: {what}.",
        "probably": "Causa probable: {what}.", "memory": "la memoria se estaba llenando", "heat": "se calentó demasiado",
        "battery": "se agotó la batería", "graphics": "falló el controlador de gráficos",
        "kernel": "falló el núcleo del sistema", "unrecorded": "No quedó registrada la causa.",
        "figures": " (de {a} % a {b} %)", "program": ", programa: {name}",
    },
    "fr": {
        "title": "L’ordinateur a été éteint de force", "cause": "Cause : {what}.",
        "probably": "Cause probable : {what}.", "memory": "la mémoire se remplissait", "heat": "il a trop chauffé",
        "battery": "la batterie s’est vidée", "graphics": "le pilote graphique a échoué",
        "kernel": "le noyau du système a planté", "unrecorded": "La cause n’a pas été enregistrée.",
        "figures": " (de {a} % à {b} %)", "program": ", programme : {name}",
    },
    "it": {
        "title": "Il computer è stato spento forzatamente", "cause": "Causa: {what}.",
        "probably": "Causa probabile: {what}.", "memory": "la memoria si stava riempiendo", "heat": "si è surriscaldato",
        "battery": "la batteria si è scaricata", "graphics": "il driver grafico ha avuto un errore",
        "kernel": "il kernel di sistema si è bloccato", "unrecorded": "La causa non è stata registrata.",
        "figures": " (dal {a} % al {b} %)", "program": ", programma: {name}",
    },
    "pt": {
        "title": "O computador foi desligado à força", "cause": "Causa: {what}.",
        "probably": "Causa provável: {what}.", "memory": "a memória estava a encher", "heat": "aqueceu demasiado",
        "battery": "a bateria esgotou-se", "graphics": "o controlador gráfico falhou",
        "kernel": "o núcleo do sistema falhou", "unrecorded": "A causa não ficou registada.",
        "figures": " (de {a} % para {b} %)", "program": ", programa: {name}",
    },
    "zh": {
        "title": "电脑曾被强制关机", "cause": "原因：{what}。", "probably": "可能原因：{what}。", "memory": "内存正在被占满",
        "heat": "温度过高", "battery": "电池电量耗尽", "graphics": "显卡驱动故障", "kernel": "系统内核崩溃",
        "unrecorded": "未记录到原因。", "figures": "（从 {a} % 到 {b} %）", "program": "，程序：{name}",
    },
    "ja": {
        "title": "パソコンが強制的に電源を切られました", "cause": "原因：{what}。", "probably": "考えられる原因：{what}。",
        "memory": "メモリがいっぱいになりつつあった", "heat": "温度が上がりすぎた", "battery": "バッテリーが切れた",
        "graphics": "グラフィックドライバーの障害", "kernel": "システムカーネルのクラッシュ",
        "unrecorded": "原因は記録されていません。", "figures": "（{a} % から {b} %）", "program": "、プログラム：{name}",
    },
    "ko": {
        "title": "컴퓨터가 강제로 꺼졌습니다", "cause": "원인: {what}.", "probably": "추정 원인: {what}.",
        "memory": "메모리가 차오르고 있었음", "heat": "과열", "battery": "배터리 방전", "graphics": "그래픽 드라이버 오류",
        "kernel": "시스템 커널 충돌", "unrecorded": "원인이 기록되지 않았습니다.", "figures": " ({a} %에서 {b} %)",
        "program": ", 프로그램: {name}",
    },
}


def boot_id() -> str:
    try:
        with open("/proc/sys/kernel/random/boot_id", encoding="ascii") as fh:
            return fh.read().strip()
    except (OSError, ValueError):
        return ""


def run_journal(argv, timeout):
    """stdout of a journalctl call, or None when it failed."""
    try:
        r = subprocess.run(flatpak_host.host_argv(argv), capture_output=True, encoding="utf-8",
                           errors="replace", timeout=timeout, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    return r.stdout if r.returncode == 0 else None


def _dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _num(value):
    return value if type(value) in (int, float) and -1e12 < value < 1e12 else None


def _names(rows) -> list:
    """Up to 3 program names, biggest first: no paths, no arguments, no user."""
    names = []
    for row in rows if isinstance(rows, list) else ():
        name = _dict(row).get("name")
        if isinstance(name, str):
            name = name.rsplit("/", 1)[-1][:24]
            if name and name not in names:
                names.append(name)
    return names[:3]


def _private_write(path, text: str) -> None:
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
        fh.flush()
        getattr(os, "fdatasync", os.fsync)(fh.fileno())
    os.replace(tmp, path)


def _read_box(path) -> list:
    """The readable lines; a line cut by a power loss is skipped."""
    rows = []
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict) and _num(row.get("ts")) is not None and isinstance(row.get("boot"), str):
                    rows.append(row)
    except OSError:
        return []
    return rows


def _dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _entries(text, current: str) -> list:
    """Journal entries of a boot that is not the current one, oldest first."""
    entries = []
    for line in (text or "").splitlines():
        try:
            raw = json.loads(line)
            ts = int(raw["__REALTIME_TIMESTAMP"]) / 1e6
            boot = str(raw["_BOOT_ID"]).replace("-", "")
        except (ValueError, TypeError, KeyError):
            continue
        if boot != current:
            message = raw.get("MESSAGE")  # null or a list of bytes when it is not text
            entries.append((ts, boot, raw, message if isinstance(message, str) else ""))
    return entries


def _memory_signal(samples, at):
    """(time, ram_from, ram_to, program) when memory was filling up at the end, else None."""
    ram = [(s["ts"], s["ram"], s.get("top") or []) for s in samples
           if _num(s.get("ram")) is not None and s["ts"] >= at - RISE_S]
    if not ram:
        return None
    peak = max(v for _t, v, _top in ram)
    end = next(i for i, (_t, v, _top) in enumerate(ram) if v == peak)  # when it got there
    low = min(ram[:end + 1], key=lambda row: row[1])
    rose = peak >= 70 and peak - low[1] >= 20 and at - ram[end][0] <= 90
    full = ram[-1][1] >= 95 and at - ram[-1][0] <= 60
    if not (full or (rose and ram[-1][1] >= peak - 5)):
        return None
    # the program that grew is the one that climbed to the first place during the rise
    first, last = low[2][:1], ram[end][2][:1]
    program = last[0] if last and first and last != first else None
    if not rose:
        return ram[-1][0], None, None, None
    return ram[end][0], round(low[1]), round(peak), program


def _cause(samples, entries, at) -> dict:
    """The signal nearest to the cut wins; without one, the cause was not recorded."""
    found = []  # (time, cause, probably, program, ram_from, ram_to)
    for ts, _boot, raw, message in entries:
        if raw.get("_TRANSPORT") != "kernel" or ts < at - 300:
            continue
        for cause, probably, pattern in _KERNEL:
            match = pattern.search(message)
            if match:
                found.append((ts, cause, probably, match.groupdict().get("program"), None, None))
                break
    memory = _memory_signal(samples, at)
    if memory:
        found.append((memory[0], "memory", True, memory[3], memory[1], memory[2]))
    last = samples[-2:]
    if last and at - last[-1]["ts"] <= 60:
        ts = last[-1]["ts"]
        if len(last) == 2 and any(all((_num(s.get(key)) or 0) >= limit for s in last)
                                  for key, limit in (("cpu_temp", 98), ("gpu_temp", 95))):
            found.append((ts, "heat", True, None, None, None))
        level = _num(last[-1].get("battery"))
        if level is not None and level <= 5 and last[-1].get("on_ac") is False:
            found.append((ts, "battery", True, None, None, None))
    _ts, cause, probably, program, ram_from, ram_to = max(
        found, key=lambda f: f[0], default=(at, "unrecorded", False, None, None, None))
    return {"cause": cause, "probably": probably, "program": program, "ram_from": ram_from, "ram_to": ram_to}


class LastShutdown:
    def __init__(self, config, log=None, os_name="linux", clock=time.time):
        history = config.get("history")
        self._on = os_name == "linux" and isinstance(history, dict)
        self._record = self._on and bool(history.get("enabled", True))
        self._lang = config.get("lang")
        self._log, self._clock = log, clock
        self._report = {"state": "checking" if self._on else "none"}
        self._told = False
        self._boot = boot_id() if self._on else ""
        self._lock = threading.Lock()
        self._pending: list = []
        self._writer = None
        self._last = None
        self._own = None  # lines of this boot in the file; None until it was tidied once

    # ----------------------------------------------------------------- black box

    def add(self, state) -> None:
        try:
            now = self._clock()
            if not self._record or (self._last is not None and 0 <= now - self._last < EVERY_S):
                return
            state = _dict(state)
            sysd, battery = _dict(state.get("sys")), _dict(state.get("battery"))
            on_ac = battery.get("on_ac")
            gpu = _dict(_dict(state.get("gpu")).get("active"))  # empty while the card sleeps: never woken
            ram_gib, vram = _num(sysd.get("ram_used_gb")), _num(gpu.get("vram_used"))
            line = {
                "ts": round(now, 3), "boot": self._boot,
                "ram": _num(sysd.get("ram_percent")), "swap": _num(sysd.get("swap_percent")),
                "cpu_temp": _num(_dict(state.get("cpu")).get("package")),
                "gpu_temp": _num(gpu.get("temp")), "gpu_power": _num(gpu.get("power")),
                "ram_gib": None if ram_gib is None else round(ram_gib, 2),
                "vram_gib": None if vram is None else round(vram / 1024, 2),
                "battery": _num(battery.get("capacity")),
                "on_ac": on_ac if isinstance(on_ac, bool) else None,
                "top": _names(state.get("procs_mem")),
            }
            self._last = now
            with self._lock:
                self._pending = self._pending[-COMPACT_LINES:] + [_dumps(line) + "\n"]
                if self._writer is None:  # the disk can stall: never on the reading thread
                    writer = threading.Thread(target=self._drain, daemon=True)
                    writer.start()
                    self._writer = writer
        except Exception:
            pass

    def _drain(self) -> None:
        while True:
            with self._lock:
                batch, self._pending = self._pending, []
                if not batch:
                    self._writer = None
                    return
            try:
                self._write(batch)
            except Exception:
                pass

    def _write(self, batch) -> None:
        DATA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        path = DATA_DIR / BOX_NAME
        if self._own is None:
            self._own = self._tidy(path)  # also drops a half line left by a power cut
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            os.write(fd, "".join(batch).encode("utf-8", "replace"))
            getattr(os, "fdatasync", os.fsync)(fd)
        finally:
            os.close(fd)
        self._own += len(batch)
        if self._own > COMPACT_LINES:
            self._own = self._tidy(path)

    def _tidy(self, path) -> int:
        """Keep the last minutes of this boot and of the one before it; returns this boot's lines."""
        rows = _read_box(path)
        if not path.exists():
            return 0
        newest = {}
        for row in rows:
            newest[row["boot"]] = max(row["ts"], newest.get(row["boot"], row["ts"]))
        others = sorted((b for b in newest if b != self._boot), key=newest.get)
        keep = {self._boot, *others[-1:]}
        rows = [r for r in rows if r["boot"] in keep and r["ts"] >= newest[r["boot"]] - KEEP_S]
        _private_write(path, "".join(_dumps(r) + "\n" for r in rows))
        return sum(r["boot"] == self._boot for r in rows)

    def close(self) -> None:
        writer = self._writer
        if writer is not None:
            writer.join(5)  # a stalled disk does not hold the app open

    # ----------------------------------------------------------------- next start

    def report(self) -> dict:
        return self._report

    def check(self) -> None:
        if not self._on:
            return
        try:
            report = self._cached() or self._diagnose()
            message = self._message(report) if report["state"] == "forced" else None
        except Exception:
            report, message = {"state": "unknown"}, None
        if message and self._log and not self._told:
            self._told = True
            try:
                self._log(message, "warn", "info", source="system", etype="alert", alert_key="forced_shutdown")
            except Exception:
                pass
        self._report = report

    def _cached(self):
        try:
            saved = json.loads((DATA_DIR / REPORT_NAME).read_text(encoding="utf-8"))
            return saved["report"] if self._boot and saved["boot"] == self._boot else None
        except (OSError, ValueError, TypeError, KeyError):
            return None

    def _diagnose(self) -> dict:
        text = run_journal(["journalctl", "-b", "-1", "-n", str(JOURNAL_LINES), "-o", "json", "-q", "--no-pager",
                            "--output-fields=MESSAGE,_PID,_UID,_TRANSPORT"], TIMEOUT_S)
        entries = _entries(text, self._boot.replace("-", ""))
        # without rights to the system journal only the user's own lines come back: that proves nothing
        if not any(raw.get("_TRANSPORT") == "kernel" or raw.get("_UID") == "0" for _ts, _b, raw, _m in entries):
            return {"state": "unknown"}
        end, boot = entries[-1][0], entries[-1][1]
        orderly = any(raw.get("_PID") == "1" and raw.get("_UID") == "0" and ts >= end - END_S
                      and _ORDERLY.match(message) for ts, _b, raw, message in entries)
        report = {"state": "none"} if orderly else self._forced(entries, boot, end)
        try:  # the journal is read once per boot
            DATA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
            if self._boot:
                _private_write(DATA_DIR / REPORT_NAME, _dumps({"boot": self._boot, "report": report}))
        except OSError:
            pass
        return report

    def _forced(self, entries, boot: str, end: float) -> dict:
        samples = sorted((r for r in _read_box(DATA_DIR / BOX_NAME) if r["boot"].replace("-", "") == boot),
                         key=lambda r: r["ts"])
        at = max([end] + [r["ts"] for r in samples])  # the box reaches the disk sooner than the journal
        return {"state": "forced", "id": boot, "at": at, **_cause(samples, entries, at),
                "samples": [{k: v for k, v in r.items() if k != "boot"} for r in samples if r["ts"] >= at - SHOWN_S]}

    def _message(self, report: dict) -> str:
        text = TEXT.get(self._lang, TEXT["en"])
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(report["at"]))
        cause = report["cause"]
        if cause == "unrecorded":
            why = text["unrecorded"]
        else:
            what = text[cause]
            if cause == "memory" and report["ram_from"] is not None:
                what += text["figures"].format(a=report["ram_from"], b=report["ram_to"])
            if report["program"]:
                what += text["program"].format(name=report["program"])
            why = text["probably" if report["probably"] else "cause"].format(what=what)
        return f"{text['title']} ({when}). {why}"
