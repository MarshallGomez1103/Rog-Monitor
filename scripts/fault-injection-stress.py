#!/usr/bin/env python3
"""Fault-injection stress test for the real backend (--json-stream) and thermal guardian.

Runs both processes against an isolated fake sysfs/hwmon tree that continuously
injects:
  1. 105 °C+ sustained thermal spikes (verifies alert firing + guardian reaction)
  2. Rapid temperature jumps (42 °C <-> 108 °C)
  3. Unreadable / NaN / inf / corrupt sensor strings (must emit null, never NaN/crash)
  4. Negative / absurd integers (-50000, -999999000, 999999000 -> null, no false cut)
  5. Vanishing and returning sensor files / hwmon directories
  6. Renumbered hwmon directories (hwmon0 -> hwmon4 -> hwmon9 -> hwmon0)

Never touches real /sys or user configuration files.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
GUARDIAN_SCRIPT = REPO_ROOT / "scripts" / "rog-thermal-guardian.sh"

_FAKE_LAUNCHER = """#!/usr/bin/env bash
[[ "$2" == profile-limits ]] || exit 2
case "$3" in
    performance) echo "pl2=100 dynamic_boost=25" ;;
    balanced)    echo "pl2=58 dynamic_boost=20" ;;
    quiet)       echo "pl2=45 dynamic_boost=5" ;;
    *)           exit 1 ;;
esac
"""


def _reject_nonfinite(token: str) -> None:
    raise ValueError(f"Non-finite JSON constant emitted: {token}")


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _read_int(path: Path) -> int | None:
    try:
        return int(path.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def _read_str(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


class FakeSysfsRig:
    """Isolated fake sysfs + XDG workspace for backend + guardian stress testing."""

    def __init__(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="rog-fault-stress-")
        self.root = Path(self._tmp.name)
        self.sysfs = self.root / "sysfs"
        self.hwmon_root = self.sysfs / "sys" / "class" / "hwmon"
        self.home = self.root / "home"
        self.cfg_dir = self.home / ".config" / "rog-monitor"
        self.data_dir = self.home / ".local" / "share" / "rog-monitor"
        self.cpu_hwmon = self.hwmon_root / "hwmon0"
        self.fan_hwmon = self.hwmon_root / "hwmon1"
        self.gpu_hwmon = self.hwmon_root / "hwmon2"
        self.profile_path = self.sysfs / "sys" / "firmware" / "acpi" / "platform_profile"
        self.attrs_base = self.sysfs / "sys" / "class" / "firmware-attributes" / "asus-armoury" / "attributes"
        self.guardian_log = self.root / "guardian.log"
        self.launcher = self.root / "rog-py.sh"
        self._setup_tree()

    def _setup_tree(self) -> None:
        self.cfg_dir.mkdir(parents=True, exist_ok=True)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        cfg = {
            "notifications": False,
            "alerts": {
                "cpu_temp_warn": 90,
                "gpu_temp_warn": 80,
                "cpu_power_warn": 140,
                "fan_stopped_cpu_temp": 60,
                "cooldown_seconds": 1,
                "hysteresis_temp": 3,
                "hysteresis_pct": 5,
            },
        }
        (self.cfg_dir / "config.json").write_text(json.dumps(cfg), encoding="utf-8")

        self._write_cpu_chip(self.cpu_hwmon, 55000)
        self._write_fan_chip(self.fan_hwmon, 2400)
        self._write_gpu_chip(self.gpu_hwmon, 50000)

        _atomic_write(self.profile_path, "balanced\n")
        for attr, lo, hi, cur in (("nv_dynamic_boost", 5, 25, 25), ("ppt_pl2_sppt", 28, 175, 60)):
            d = self.attrs_base / attr
            d.mkdir(parents=True, exist_ok=True)
            for name, val in (("min_value", lo), ("max_value", hi), ("current_value", cur), ("default_value", hi)):
                _atomic_write(d / name, f"{val}\n")

        proc_stat = self.sysfs / "proc" / "stat"
        _atomic_write(proc_stat, "cpu  1000 0 200 10000 100 0 0 0 0 0\n")

        self.launcher.write_text(_FAKE_LAUNCHER, encoding="utf-8")
        self.launcher.chmod(0o755)
        self.guardian_log.touch()

    @staticmethod
    def _write_cpu_chip(chip: Path, millic: int | str) -> None:
        chip.mkdir(parents=True, exist_ok=True)
        _atomic_write(chip / "name", "coretemp\n")
        _atomic_write(chip / "temp1_label", "Package id 0\n")
        _atomic_write(chip / "temp1_input", f"{millic}\n" if isinstance(millic, int) else str(millic))
        _atomic_write(chip / "temp2_label", "Core 0\n")
        _atomic_write(chip / "temp2_input", f"{millic}\n" if isinstance(millic, int) else str(millic))
        _atomic_write(chip / "temp3_label", "Core 1\n")
        _atomic_write(chip / "temp3_input", f"{millic}\n" if isinstance(millic, int) else str(millic))

    @staticmethod
    def _write_fan_chip(chip: Path, rpm: int | str) -> None:
        chip.mkdir(parents=True, exist_ok=True)
        _atomic_write(chip / "name", "asus\n")
        _atomic_write(chip / "fan1_label", "cpu_fan\n")
        _atomic_write(chip / "fan1_input", f"{rpm}\n" if isinstance(rpm, int) else str(rpm))
        _atomic_write(chip / "fan2_label", "gpu_fan\n")
        _atomic_write(chip / "fan2_input", f"{rpm}\n" if isinstance(rpm, int) else str(rpm))

    @staticmethod
    def _write_gpu_chip(chip: Path, millic: int | str) -> None:
        chip.mkdir(parents=True, exist_ok=True)
        _atomic_write(chip / "name", "nvidia\n")
        _atomic_write(chip / "temp1_input", f"{millic}\n" if isinstance(millic, int) else str(millic))

    def set_cpu_raw(self, raw_value: int | str) -> None:
        if not self.cpu_hwmon.exists():
            self._write_cpu_chip(self.cpu_hwmon, raw_value)
            return
        text = f"{raw_value}\n" if isinstance(raw_value, int) and not str(raw_value).endswith("\n") else str(raw_value)
        if isinstance(raw_value, int):
            text = f"{raw_value}\n"
        for name in ("temp1_input", "temp2_input", "temp3_input"):
            _atomic_write(self.cpu_hwmon / name, text)

    def remove_cpu_sensors(self) -> None:
        for name in ("temp1_input", "temp2_input", "temp3_input"):
            p = self.cpu_hwmon / name
            if p.exists():
                p.unlink()

    def remove_gpu_sensors(self) -> None:
        p = self.gpu_hwmon / "temp1_input"
        if p.exists():
            p.unlink()

    def restore_gpu_temp(self, millic: int = 50000) -> None:
        self._write_gpu_chip(self.gpu_hwmon, millic)

    def renumber_cpu_hwmon(self, new_dir_name: str, millic: int) -> None:
        target = self.hwmon_root / new_dir_name
        if target == self.cpu_hwmon:
            self.set_cpu_raw(millic)
            return
        if target.exists():
            shutil.rmtree(target)
        self._write_cpu_chip(target, millic)
        if self.cpu_hwmon.exists():
            shutil.rmtree(self.cpu_hwmon)
        self.cpu_hwmon = target

    def backend_env(self) -> dict[str, str]:
        env = dict(os.environ)
        src_dir = str(REPO_ROOT / "src")
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{src_dir}{os.pathsep}{existing}" if existing else src_dir
        env.update(
            {
                "HOME": str(self.home),
                "XDG_CONFIG_HOME": str(self.home / ".config"),
                "XDG_DATA_HOME": str(self.data_dir.parent),
                "XDG_CACHE_HOME": str(self.home / ".cache"),
                "ROG_SYSFS_ROOT": str(self.sysfs),
                "ROG_MONITOR_NO_UPDATE_CHECK": "1",
                "PYTHONUNBUFFERED": "1",
            }
        )
        return env

    def guardian_env(self, fast: bool) -> dict[str, str]:
        env = dict(os.environ)
        env.update(
            {
                "ROG_SYSFS_ROOT": str(self.sysfs),
                "ROG_THERMAL_STATE_DIR": str(self.data_dir),
                "ROG_PY_LAUNCHER": str(self.launcher),
                "ROG_THERMAL_DRY": "0",
                "ROG_THERMAL_INTERVAL": "0.2" if fast else "0.5",
                "ROG_THERMAL_OVER_GRACE": "1",
                "ROG_THERMAL_CUT_INTERVAL": "1",
                "ROG_THERMAL_RESTORE_HOLD": "1",
                "ROG_THERMAL_RESTORE_MARGIN": "4",
                "ROG_THERMAL_DB_STEP": "5",
                "ROG_THERMAL_PL2_STEP": "4",
                "ROG_THERMAL_CPU_CEILING": "92",
                "ROG_THERMAL_GPU_CEILING": "83",
                "ROG_THERMAL_MODE": "protection",
            }
        )
        return env

    def cleanup(self) -> None:
        self._tmp.cleanup()


def _wait_for(
    cond,
    timeout_s: float,
    poll_s: float = 0.05,
) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if cond():
            return True
        time.sleep(poll_s)
    return bool(cond())


def run_stress(duration_s: float, interval_s: float, out_path: Path | None = None) -> dict:
    rig = FakeSysfsRig()
    fast_mode = duration_s < 60.0
    guardian_fh = open(rig.guardian_log, "a", encoding="utf-8")
    backend_proc: subprocess.Popen | None = None
    guardian_proc: subprocess.Popen | None = None

    lock = threading.Lock()
    stats = {
        "duration_requested_s": duration_s,
        "interval_s": interval_s,
        "total_frames": 0,
        "invalid_json_lines": 0,
        "nonfinite_json_lines": 0,
        "cpu_overheat_frames": 0,
        "cpu_null_frames": 0,
        "cpu_alert_events": 0,
        "guardian_running_frames": 0,
        "guardian_boost_seen": False,
        "guardian_cut_seen": False,
        "guardian_failsafe_seen": False,
        "recovered_after_vanish": False,
        "recovered_after_renumber": False,
        "cycles_completed": 0,
        "last_frame": None,
        "backend_stderr": [],
        "failures": [],
    }
    latest_frame: dict = {}

    def _read_backend_stdout(proc: subprocess.Popen) -> None:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.strip()
            if not line:
                continue
            try:
                frame = json.loads(line, parse_constant=_reject_nonfinite)
            except ValueError:
                with lock:
                    stats["invalid_json_lines"] += 1
                    if "NaN" in line or "Infinity" in line:
                        stats["nonfinite_json_lines"] += 1
                continue
            if not isinstance(frame, dict):
                with lock:
                    stats["invalid_json_lines"] += 1
                continue

            cpu = frame.get("cpu") or {}
            pkg = cpu.get("package")
            avg = cpu.get("avg")
            events = frame.get("events") or []
            g_meta = (frame.get("fan_meta") or {}).get("guardian") or {}

            with lock:
                latest_frame.clear()
                latest_frame.update(frame)
                stats["last_frame"] = copy.deepcopy(frame)
                stats["total_frames"] += 1
                if isinstance(pkg, (int, float)) and pkg >= 105.0:
                    stats["cpu_overheat_frames"] += 1
                if pkg is None and avg is None:
                    stats["cpu_null_frames"] += 1
                if any(
                    isinstance(ev, list)
                    and len(ev) >= 5
                    and isinstance(ev[4], dict)
                    and ev[4].get("key") == "cpu_temp"
                    for ev in events
                ):
                    stats["cpu_alert_events"] += 1
                if g_meta.get("running"):
                    stats["guardian_running_frames"] += 1

    def _read_backend_stderr(proc: subprocess.Popen) -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            with lock:
                if len(stats["backend_stderr"]) < 50:
                    stats["backend_stderr"].append(line.rstrip())

    def _stat(key: str):
        with lock:
            return stats[key]

    def _latest_cpu_pkg():
        with lock:
            return (latest_frame.get("cpu") or {}).get("package")

    try:
        backend_proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "rog_monitor",
                "--json-stream",
                "--interval",
                f"{interval_s:g}",
                "--no-gpu",
            ],
            cwd=str(REPO_ROOT),
            env=rig.backend_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        guardian_proc = subprocess.Popen(
            ["bash", str(GUARDIAN_SCRIPT)],
            cwd=str(REPO_ROOT),
            env=rig.guardian_env(fast=fast_mode),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=guardian_fh,
        )

        t_out = threading.Thread(target=_read_backend_stdout, args=(backend_proc,), daemon=True)
        t_err = threading.Thread(target=_read_backend_stderr, args=(backend_proc,), daemon=True)
        t_out.start()
        t_err.start()

        if not _wait_for(lambda: _stat("total_frames") >= 1, timeout_s=15.0):
            stats["failures"].append("backend emitted zero frames during startup")

        deadline = time.monotonic() + duration_s
        step_wait = max(interval_s * 2.2, 0.7 if fast_mode else 1.5)
        cycle_idx = 0
        renumber_seq = ("hwmon4", "hwmon9", "hwmon0")

        while time.monotonic() < deadline and not stats["failures"]:
            if backend_proc.poll() is not None:
                stats["failures"].append(f"backend exited early rc={backend_proc.returncode}")
                break
            if guardian_proc.poll() is not None:
                stats["failures"].append(f"guardian exited early rc={guardian_proc.returncode}")
                break

            # Phase 1: 105 C+ overheat -> alert + guardian boost & cut
            rig.set_cpu_raw(107000)
            rig.restore_gpu_temp(50000)
            overheat_wait = max(2.8 if fast_mode else 4.0, interval_s * 4.0)
            ok_over = _wait_for(
                lambda: (
                    _stat("cpu_overheat_frames") > 0
                    and _stat("cpu_alert_events") > 0
                    and _read_str(rig.profile_path) == "performance"
                    and (_read_int(rig.attrs_base / "nv_dynamic_boost" / "current_value") or 25) < 25
                ),
                timeout_s=min(overheat_wait + 3.0, max(2.0, deadline - time.monotonic() + 1.0)),
            )
            if _read_str(rig.profile_path) == "performance":
                stats["guardian_boost_seen"] = True
            if (_read_int(rig.attrs_base / "nv_dynamic_boost" / "current_value") or 25) < 25:
                stats["guardian_cut_seen"] = True
            if not ok_over and cycle_idx == 0:
                stats["failures"].append("overheat phase did not fire cpu_temp alert + guardian boost/cut")

            if time.monotonic() >= deadline:
                break

            # Phase 2: Sudden rapid jumps
            for jump_mc in (42000, 108000, 38000, 106000):
                rig.set_cpu_raw(jump_mc)
                time.sleep(min(0.2, max(0.05, interval_s * 0.4)))

            # Phase 3: NaN / inf / corrupt strings -> null, valid JSON
            for bad in ("NaN\n", "inf\n", "corrupt\n", ""):
                rig.set_cpu_raw(bad)
                time.sleep(min(0.15, interval_s * 0.3))
            before_nulls = _stat("cpu_null_frames")
            if not _wait_for(lambda: _stat("cpu_null_frames") > before_nulls, timeout_s=step_wait + 2.0):
                if cycle_idx == 0:
                    stats["failures"].append("unreadable/NaN sensors did not transition cpu temps to null")

            if time.monotonic() >= deadline:
                break

            # Phase 4: Negative / absurd integer values -> rejected to null, no false guardian cut
            for absurd in (-50000, -999999000, 999999000):
                before_absurd = _stat("cpu_null_frames")
                rig.set_cpu_raw(absurd)
                if not _wait_for(lambda b=before_absurd: _stat("cpu_null_frames") > b, timeout_s=step_wait + 2.0):
                    if cycle_idx == 0:
                        stats["failures"].append(f"absurd temp {absurd} did not transition cpu temps to null")
                    break

            if time.monotonic() >= deadline:
                break

            # Phase 5: Vanish & return -> failsafe then recover
            rig.remove_cpu_sensors()
            rig.remove_gpu_sensors()
            _wait_for(
                lambda: "sensor-ausente" in rig.guardian_log.read_text(encoding="utf-8", errors="ignore"),
                timeout_s=step_wait + 2.0,
            )
            if "sensor-ausente" in rig.guardian_log.read_text(encoding="utf-8", errors="ignore"):
                stats["guardian_failsafe_seen"] = True

            rig.set_cpu_raw(62000)
            rig.restore_gpu_temp(50000)
            ok_rec = _wait_for(
                lambda: _latest_cpu_pkg() == 62.0,
                timeout_s=step_wait + 2.5,
            )
            if ok_rec:
                stats["recovered_after_vanish"] = True
            elif cycle_idx == 0:
                stats["failures"].append("backend did not recover 62.0 C after sensors vanished and returned")

            if time.monotonic() >= deadline:
                break

            # Phase 6: Renumbered hwmon directories -> recover live readings
            next_hw = renumber_seq[cycle_idx % len(renumber_seq)]
            rig.renumber_cpu_hwmon(next_hw, 68000)
            ok_ren = _wait_for(
                lambda: _latest_cpu_pkg() == 68.0,
                timeout_s=step_wait + 2.5,
            )
            if ok_ren:
                stats["recovered_after_renumber"] = True
            elif cycle_idx == 0:
                stats["failures"].append(f"backend did not recover after hwmon renumber to {next_hw}")

            # Phase 7: Cool down for guardian restore & clean next cycle
            rig.set_cpu_raw(55000)
            time.sleep(min(1.5 if fast_mode else 3.0, max(0.2, deadline - time.monotonic())))
            cycle_idx += 1
            stats["cycles_completed"] = cycle_idx

        if backend_proc.poll() is not None:
            stats["failures"].append(f"backend exited before completion rc={backend_proc.returncode}")
        if guardian_proc.poll() is not None:
            stats["failures"].append(f"guardian exited before completion rc={guardian_proc.returncode}")

    finally:
        for proc in (backend_proc, guardian_proc):
            if proc is not None and proc.poll() is None:
                proc.send_signal(signal.SIGTERM)
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3)
        guardian_fh.close()
        rig.cleanup()

    if stats["invalid_json_lines"] > 0:
        stats["failures"].append(f"emitted {stats['invalid_json_lines']} invalid JSON lines")
    if stats["nonfinite_json_lines"] > 0:
        stats["failures"].append(f"emitted {stats['nonfinite_json_lines']} non-finite JSON constants")
    if stats["cpu_overheat_frames"] == 0:
        stats["failures"].append("never observed 105 C+ CPU overheat frame")
    if stats["cpu_alert_events"] == 0:
        stats["failures"].append("cpu_temp alert never fired")
    if stats["guardian_running_frames"] == 0:
        stats["failures"].append("backend never observed guardian running=True")
    if not (stats["guardian_boost_seen"] and stats["guardian_cut_seen"]):
        stats["failures"].append("thermal guardian did not boost fans and cut power limits")
    if not stats["guardian_failsafe_seen"]:
        stats["failures"].append("thermal guardian failsafe on vanished sensors not observed")
    if not stats["recovered_after_vanish"]:
        stats["failures"].append("sensor recovery after vanish not observed")
    if not stats["recovered_after_renumber"]:
        stats["failures"].append("sensor recovery after hwmon renumber not observed")

    summary = {k: v for k, v in stats.items() if k != "last_frame"}
    if out_path is not None:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Fault-injection stress test for Rog-Monitor.")
    ap.add_argument("--duration", type=float, default=600.0, help="Stress test duration in seconds")
    ap.add_argument("--interval", type=float, default=1.0, help="Backend --json-stream interval in seconds")
    ap.add_argument("--out", type=Path, default=None, help="Optional JSON summary report path")
    args = ap.parse_args(argv)

    summary = run_stress(duration_s=args.duration, interval_s=args.interval, out_path=args.out)
    print(json.dumps(summary, indent=2))
    return 0 if not summary["failures"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
