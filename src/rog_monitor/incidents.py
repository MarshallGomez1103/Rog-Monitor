"""Closes worth looking at: forced power-offs, programs that crashed and minutes kept on demand.

Crashes come from the user's core dump list (coredumpctl, read only), the minutes before each one from
the black box of :mod:`rog_monitor.last_shutdown`. Every kept incident is one private file in the app's
data folder. Linux only, no root, stdlib only. CLI for the desktop app::

    python -m rog_monitor.incidents list | collect
    python -m rog_monitor.incidents log --id ID | preview --id ID | export --id ID --out PATH
"""

from __future__ import annotations

import argparse
import getpass
import io
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from pathlib import Path

from . import flatpak_host
from . import last_shutdown as ls
from .config import DATA_DIR, Config

FOLDER = "incidents"
WATCH_S = 60        # must stay well under the minutes the black box holds beyond BEFORE_S
BEFORE_S = 300
AFTER_S = 10        # log lines written just after a crash
LIMIT = 50
KEPT = {"app_crash": LIMIT, "shutdown": 20, "manual": 20}  # files that stay on disk, per kind
TIMEOUT_S = 10
LOG_READ = 4000
LOG_LINES = 400
MESSAGE_LINES = 40  # of a long message; in a stack trace the thread that crashed comes first
SAMPLE_KEYS = ("cpu_temp", "gpu_temp", "gpu_power", "ram_gib", "vram_gib")

# From the first path, option, command line or secret on, the rest of a log line is dropped:
# that also covers arguments without dashes and paths with spaces.
_CUT = re.compile(
    r"(?:(?<![\w.])~?/(?=[\w.~])"
    r"|[A-Za-z]:\\"
    r"|(?<![\w.-])(?:(?:var-)?(?:home|mnt)|(?:run-)?media)-(?=\S*\.(?:auto)?mount\b)"  # a folder as a mount unit
    r"|(?<![\w./-])(?:\.{1,2}/|[\w.-]+/(?!\S*\.[chS]:)(?=[\w.-]+(?:/|\.[A-Za-z])))"  # not kernel/x.c:
    r"|(?<![^\s\"'=\[(])--?[A-Za-z]"
    r"|(?i:\b(?:command(?: ?line)?|cmdline|proctitle|args|argv(?:\[\d+\])?)\s*[=:]"
    r"|(?:token|secret|passw|api[_-]?key)[\w-]*\s*[=:])"
    r").*")
_MAC = re.compile(r"\b(?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b")
_IP = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b"
                 r"|(?<![\w:])(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|[0-9A-Fa-f:]*::[0-9A-Fa-f:]+)(?![\w:])")
# the names of the person's networks and the serial numbers of their devices
_NETWORK = re.compile(r"""\b((?:e?ssid|network|connection)[=: ]+)(?:'.*'|".*"|“.*”)""", re.IGNORECASE)
_SERIAL = re.compile(r"\b(e?ssid[=:]|serial ?(?:number)?[=:])\s*[^\s'\"“]\S*", re.IGNORECASE)

# What each file of the export holds.
TEXT = {
    "en": {"summary": "What happened, when and why",
           "readings": "Temperatures, graphics power and memory in the minutes before",
           "log": "System log lines, without names, folders or arguments"},
    "es": {"summary": "Qué pasó, cuándo y por qué",
           "readings": "Temperaturas, consumo gráfico y memoria en los minutos anteriores",
           "log": "Líneas del registro del sistema, sin nombres, carpetas ni argumentos"},
    "fr": {"summary": "Ce qui s’est passé, quand et pourquoi",
           "readings": "Températures, consommation graphique et mémoire des minutes précédentes",
           "log": "Lignes du journal système, sans noms, dossiers ni arguments"},
    "it": {"summary": "Cosa è successo, quando e perché",
           "readings": "Temperature, consumo grafico e memoria nei minuti precedenti",
           "log": "Righe del registro di sistema, senza nomi, cartelle né argomenti"},
    "pt": {"summary": "O que aconteceu, quando e porquê",
           "readings": "Temperaturas, consumo gráfico e memória nos minutos anteriores",
           "log": "Linhas do registo do sistema, sem nomes, pastas nem argumentos"},
    "zh": {"summary": "发生了什么、何时以及原因", "readings": "此前几分钟的温度、显卡功耗和内存",
           "log": "系统日志行，不含名称、文件夹和参数"},
    "ja": {"summary": "何が、いつ、なぜ起きたか", "readings": "直前の数分間の温度、グラフィックの消費電力、メモリ",
           "log": "システムログの行（名前、フォルダー、引数は含みません）"},
    "ko": {"summary": "무슨 일이 언제 왜 일어났는지", "readings": "직전 몇 분간의 온도, 그래픽 전력, 메모리",
           "log": "시스템 로그 줄(이름, 폴더, 인수 제외)"},
}


# ----------------------------------------------------------------- private text

def _scrub(text: str) -> str:
    """Without the user's name and the computer's name."""
    try:
        user = getpass.getuser()
    except (OSError, KeyError):
        user = ""
    host = socket.gethostname()
    names = [(user, "user"), (os.path.basename(os.environ.get("HOME", "").rstrip("/")), "user"),
             (host, "host"), (host.split(".")[0], "host")]
    for name, word in sorted(names, key=lambda pair: -len(pair[0])):
        if name:
            pattern = re.escape(name)
            if len(name) < 5:  # a short name is also a piece of ordinary words
                pattern = rf"(?<![A-Za-z0-9]){pattern}(?![A-Za-z0-9])"
            text = re.sub(pattern, word, text, flags=re.IGNORECASE)
    return text


def _clean(line: str) -> str:
    line = _SERIAL.sub(r"\1 …", _NETWORK.sub(r"\1…", line))
    return _scrub(_IP.sub("…", _MAC.sub("…", _CUT.sub("…", line))))[:300]


def _program(value):
    """A program's name: no folder, no user."""
    name = re.split(r"[/\\]", value)[-1][:64] if isinstance(value, str) else ""
    return _scrub(name) or None


# ----------------------------------------------------------------- sources

def _samples(rows, at: float) -> list:
    """The last minutes before `at`, oldest first; t is in seconds and never positive."""
    return [{"t": round(row["ts"] - at, 1), **{key: ls._num(row.get(key)) for key in SAMPLE_KEYS}}
            for row in sorted(rows, key=lambda r: r["ts"]) if at - BEFORE_S <= row["ts"] <= at]


def _core_dumps():
    """The user's core dump list, or None when it cannot be read."""
    argv = ["coredumpctl", "list", "--json=short", "--reverse", "-n", "200", f"COREDUMP_UID={os.getuid()}"]
    try:
        r = subprocess.run(flatpak_host.host_argv(argv), capture_output=True, encoding="utf-8",
                           errors="replace", timeout=TIMEOUT_S, stdin=subprocess.DEVNULL)
        if r.returncode:  # "nothing matched" is also an error code
            return [] if "No coredumps found" in r.stderr else None
        rows = json.loads(r.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None
    return rows if isinstance(rows, list) else None


def _crashes(rows) -> list:
    crashes = []
    for row in rows:
        # someone allowed to read the system journal also sees other users' dumps
        if not isinstance(row, dict) or row.get("uid") != os.getuid():
            continue
        us, pid, number = row.get("time"), row.get("pid"), row.get("sig")
        if type(us) is not int or type(pid) is not int:
            continue
        try:
            text = signal.Signals(number).name
        except ValueError:
            text = str(number)
        crashes.append({"id": f"crash-{us}-{pid}", "kind": "app_crash", "ts": us / 1e6,
                        "program": _program(row.get("exe")), "reason": "signal", "reason_text": text,
                        "confidence": "certain"})
    return crashes


def _shutdown(folder: Path):
    """The forced power-off found by the last check of the previous boot, or None."""
    try:
        report = json.loads((folder / ls.REPORT_NAME).read_text(encoding="utf-8"))["report"]
        if report["state"] != "forced":
            return None
        at, cause = float(report["at"]), str(report["cause"])
        low, high = report.get("ram_from"), report.get("ram_to")
        return {"id": "shutdown-" + re.sub(r"[^A-Za-z0-9]", "", str(report["id"])), "kind": "shutdown",
                "ts": at, "program": _program(report.get("program")), "reason": cause,
                "reason_text": "" if low is None else f"RAM {low} % → {high} %",
                "confidence": "unknown" if cause == "unrecorded" else
                              "probable" if report["probably"] else "certain",
                "samples": _samples(report.get("samples") or [], at)}
    except (OSError, ValueError, TypeError, KeyError):
        return None


# ----------------------------------------------------------------- the store

def _kept(folder: Path) -> dict:
    items = {}
    for path in (folder / FOLDER).glob("*.json"):
        try:
            item = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if (isinstance(item, dict) and isinstance(item.get("id"), str) and item.get("kind") in tuple(KEPT)
                and ls._num(item.get("ts")) is not None):
            items[item["id"]] = item
    return items


def _keep(folder: Path, item: dict) -> bool:
    """One file per incident: the running app and a command never overwrite each other's."""
    try:
        folder.mkdir(mode=0o700, parents=True, exist_ok=True)
        (folder / FOLDER).mkdir(mode=0o700, exist_ok=True)
        ls._private_write(folder / FOLDER / f"{item['id']}.json", ls._dumps(item))
    except OSError:
        return False
    return True


def _prune(folder: Path) -> None:
    newest = sorted(_kept(folder).values(), key=lambda i: i["ts"], reverse=True)
    for kind, limit in KEPT.items():
        for item in [i for i in newest if i.get("kind") == kind][limit:]:
            try:
                (folder / FOLDER / f"{item['id']}.json").unlink()
            except OSError:
                pass


def _gather(folder, keep: bool = True):
    """(every incident, newest first; what could not be read). With `keep`, new ones go to disk."""
    if not sys.platform.startswith("linux"):
        return [], []
    folder = Path(folder)
    found = _kept(folder)
    rows = _core_dumps()
    shutdown = _shutdown(folder)
    new = [shutdown] if shutdown and shutdown["id"] not in found else []
    box = ls._read_box(folder / ls.BOX_NAME)
    for crash in _crashes(rows or []):
        if crash["id"] not in found:
            new.append({**crash, "samples": _samples(box, crash["ts"])})
    wrote = False
    for item in new:
        # a crash whose minutes are gone can be listed again from the dumps: nothing to keep
        wanted = keep and (item["kind"] != "app_crash" or bool(item["samples"]))
        item["saved"] = wanted
        if wanted:
            item["saved"] = _keep(folder, item)
            wrote = True
        found[item["id"]] = item
    if wrote:
        _prune(folder)
    ordered = sorted(found.values(), key=lambda i: i["ts"], reverse=True)
    return ordered, [] if rows is not None else ["crashes"]


def _newest(items: list) -> list:
    """At most LIMIT: a long list of crashes never pushes out a power-off or minutes kept on demand."""
    others = [i for i in items if i["kind"] != "app_crash"][:LIMIT]
    crashes = [i for i in items if i["kind"] == "app_crash"][:LIMIT - len(others)]
    return sorted(others + crashes, key=lambda i: i["ts"], reverse=True)


# ----------------------------------------------------------------- one incident

def _log_lines(item: dict):
    """The cleaned journal around the incident, or None when the journal cannot be read."""
    start = item["ts"] - BEFORE_S
    end = item["ts"] + (0 if item["kind"] == "manual" else AFTER_S)
    text = ls.run_journal(["journalctl", f"--since=@{int(start)}", f"--until=@{int(end) + 1}",
                           "-n", str(LOG_READ), "-o", "json", "--all", "-q", "--no-pager",
                           "--output-fields=MESSAGE,_PID,_TRANSPORT,PRIORITY,SYSLOG_IDENTIFIER,_COMM"],
                          TIMEOUT_S)
    if text is None:
        return None
    program = (item.get("program") or "")[:15]  # the kernel cuts names there
    own = f"Process {item['id'].rsplit('-', 1)[-1]} (" if item["kind"] == "app_crash" else None
    lines = []
    for ts, _boot, raw, message in ls._entries(text, ""):
        source = str(raw.get("SYSLOG_IDENTIFIER") or raw.get("_COMM") or raw.get("_TRANSPORT") or "")
        # the system, its warnings and the program itself: other programs' chatter stays out
        about = (raw.get("_TRANSPORT") == "kernel" or raw.get("_PID") == "1" or source.startswith("systemd")
                 or raw.get("PRIORITY") in ("0", "1", "2", "3", "4") or (program and source[:15] == program))
        if not about or raw.get("_TRANSPORT") == "audit" or not start <= ts <= end + 1:
            continue
        head = f"{time.strftime('%H:%M:%S', time.localtime(ts))} {_scrub(source)}: "
        # systemd lists every library of the program before the trace: alone they can fill the bound
        parts = [p for p in message.splitlines()
                 if p.strip() and not (source == "systemd-coredump" and p.lstrip().startswith("Module "))]
        # the trace of this crash only: a program that dies again and again would fill the whole log
        other = source == "systemd-coredump" and not (own and message.startswith(own))
        lines += [head + _clean(part) for part in parts[:1 if other else MESSAGE_LINES]]
    return lines[-LOG_LINES:]


def _lang() -> str:
    lang = Config().get("lang")
    if lang == "auto":
        lang = (os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or "")[:2]
    return lang if lang in TEXT else "en"


def _files(item: dict) -> list:
    """(name, bytes, what it holds) of the export; the preview shows exactly these."""
    text = TEXT[_lang()]
    facts = (("kind", item["kind"]), ("time", time.strftime("%Y-%m-%d %H:%M:%S %z", time.localtime(item["ts"]))),
             ("program", item.get("program") or "-"), ("reason", item["reason"]),
             ("detail", item.get("reason_text") or "-"), ("confidence", item["confidence"]))
    files = [("summary.txt", "".join(f"{key}: {value}\n" for key, value in facts), text["summary"])]
    if item["samples"]:
        keys = ("t", *SAMPLE_KEYS)
        rows = [",".join("" if s.get(k) is None else str(s[k]) for k in keys) for s in item["samples"]]
        head = "t_s,cpu_temp_c,gpu_temp_c,gpu_power_w,ram_gib,vram_gib"
        files.append(("readings.csv", "\n".join([head, *rows]) + "\n", text["readings"]))
    lines = _log_lines(item)
    if lines:
        files.append(("log.txt", "\n".join(lines) + "\n", text["log"]))
    return [(name, body.encode("utf-8", "replace"), what) for name, body, what in files]


def _export(item: dict, out: str) -> dict:
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as bundle:
        for name, body, _what in _files(item):
            bundle.writestr(name, body)
    target, part = Path(out), None
    try:  # a full disk leaves no half file and keeps the one being replaced
        fd, part = tempfile.mkstemp(dir=target.parent, suffix=".part")
        with os.fdopen(fd, "wb") as fh:
            fh.write(data.getvalue())
        os.replace(part, target)
    except OSError:
        if part:
            Path(part).unlink(missing_ok=True)
        return {"ok": False, "code": "write_failed"}
    return {"ok": True, "path_name": target.name}


def _collect(folder: Path) -> dict:
    now = time.time()
    samples = _samples(ls._read_box(folder / ls.BOX_NAME), now)
    if not samples:
        return {"ok": False, "code": "empty"}
    item = {"id": f"manual-{int(now * 1000)}", "kind": "manual", "ts": now, "program": None,
            "reason": "manual", "reason_text": "", "confidence": "certain", "samples": samples, "saved": True}
    if not _keep(folder, item):
        return {"ok": False, "code": "write_failed"}
    _prune(folder)
    return {"ok": True, "id": item["id"]}


# ----------------------------------------------------------------- while the app runs

def _watch(box, folder, stop) -> None:
    def look():
        try:
            _gather(folder)
        except Exception:
            pass  # the next look tries again

    if not box._on:  # not Linux, or no history settings
        return
    if box._record:
        look()  # the first look does not wait for the journal of the previous boot
    box.check()
    while True:
        look()  # also keeps what the check just found
        if not box._record or stop.wait(WATCH_S):
            return


def start(box) -> threading.Event:
    """In the background: check the previous boot, then look for new crashes until the event is set."""
    stop = threading.Event()
    # the folder is taken now, next to the black box, and stays for the life of the thread
    threading.Thread(target=_watch, args=(box, ls.DATA_DIR, stop), daemon=True).start()
    return stop


# ----------------------------------------------------------------- commands

def _reply(args, folder) -> dict:
    if args.cmd == "list":
        items, partial = _gather(folder)
        return {"ok": True, "incidents": _newest(items), "partial": partial}
    if args.cmd == "collect":
        return _collect(Path(folder))
    # the id is only ever compared with the listed ones: it is never part of a path or a command
    item = next((i for i in _gather(folder, keep=False)[0] if i["id"] == args.id), None)
    if item is None:
        return {"ok": False, "code": "not_found"}
    if args.cmd == "log":
        lines = _log_lines(item)
        return {"ok": False, "code": "unreadable"} if lines is None else {"ok": True, "lines": lines}
    if args.cmd == "preview":
        return {"ok": True, "files": [{"name": n, "bytes": len(b), "what": w} for n, b, w in _files(item)]}
    return _export(item, args.out)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="python -m rog_monitor.incidents")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    sub.add_parser("collect")
    for name in ("log", "preview", "export"):
        command = sub.add_parser(name)
        command.add_argument("--id", required=True)
        if name == "export":
            command.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    try:
        reply = _reply(args, DATA_DIR)
    except Exception:  # the page gets a code, never a traceback
        reply = {"ok": False, "code": "failed"}
    print(json.dumps(reply, separators=(",", ":"), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
