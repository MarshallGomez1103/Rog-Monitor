"""Ventiladores pegados arriba con la CPU fría (bug 2026-10-12): rog-profile-sync.sh
re-aplica la curva si dura ≥60 s. Árbol sysfs falso; el script se importa con `source`."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "rog-profile-sync.sh"
PERF = ([30, 50, 60, 70, 80, 85, 90, 95], [31, 46, 69, 115, 166, 207, 234, 234])
PERF_GPU = ([30, 50, 60, 65, 72, 76, 80, 83], [26, 38, 71, 107, 158, 204, 234, 234])
# calibración real del G614JV (fan-curves.json del propietario)
CALIB = {"cpu": [[90, 3600], [120, 4300], [150, 4800], [180, 5400], [210, 6000], [235, 6600], [255, 7000]],
         "gpu": [[90, 3700], [120, 4300], [150, 4900], [180, 5400], [210, 6100], [235, 6600], [255, 6800]],
         "mid": [[90, 3900], [120, 4600], [150, 5100], [180, 5900], [210, 6600], [235, 7200], [255, 7500]]}


def tree(root: Path, rpm, pkg_c: int, gpu: str = "suspended"):
    """rpm: int (los 3) o tupla (cpu, gpu, mid). gpu: 'suspended' o una temperatura."""
    rpms = rpm if isinstance(rpm, tuple) else (rpm, rpm, rpm)
    hw = root / "sys/class/hwmon"
    curve, asus, core = hw / "hwmon7", hw / "hwmon6", hw / "hwmon10"
    for d, name in ((curve, "asus_custom_fan_curve"), (asus, "asus"), (core, "coretemp")):
        d.mkdir(parents=True)
        (d / "name").write_text(name + "\n")
    for fan in (1, 2, 3):
        (asus / f"fan{fan}_input").write_text(f"{rpms[fan - 1]}\n")
        (curve / f"pwm{fan}_enable").write_text("1\n")
        temps, pwms = PERF_GPU if fan == 2 else PERF
        for i, (t, p) in enumerate(zip(temps, pwms), 1):
            (curve / f"pwm{fan}_auto_point{i}_temp").write_text(f"{t}\n")
            (curve / f"pwm{fan}_auto_point{i}_pwm").write_text(f"{p}\n")
    (core / "temp1_input").write_text(f"{pkg_c * 1000}\n")
    dev = root / "sys/bus/pci/devices/0000:01:00.0"
    (dev / "power").mkdir(parents=True)
    (dev / "vendor").write_text("0x10de\n")
    (dev / "class").write_text("0x030000\n")
    (dev / "power/runtime_status").write_text(("suspended" if gpu == "suspended" else "active") + "\n")
    (root / "fan-curves.json").write_text(json.dumps({"calibration": CALIB}))
    return curve


def run(root: Path, curve: Path, steps, gpu_c=None):
    """steps: instantes (s) en los que corre check_stuck_fans. Devuelve (salida, nº re-aplicaciones)."""
    calls = " ".join(f"STUCK_NOW={t} check_stuck_fans performance;" for t in steps)
    gpu_stub = f'gpu_smi_temp() {{ echo {gpu_c}; }}' if gpu_c is not None else ''
    script = f'''
source "{SCRIPT}"
CURVE_HWMON="{curve}"
STUCK_TOGGLE_S=0
STUCK_LAST_FIX=-100000
find_curves_json() {{ echo "{root}/fan-curves.json"; }}
{gpu_stub}
apply_curves() {{ echo APPLIED "$1" "$(cat "$CURVE_HWMON/pwm1_enable")"; }}
{calls}
'''
    r = subprocess.run(["bash", "-c", script], capture_output=True, text=True,
                       env={**os.environ, "ROG_SYSFS_ROOT": str(root)}, stdin=subprocess.DEVNULL)
    return r.stdout + r.stderr, r.stdout.count("APPLIED")


class FanStuck(unittest.TestCase):
    def test_curve_interpolation(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3000, 60)
            for temp, want in ((20, 31), (60, 69), (65, 92), (95, 234), (120, 234)):
                r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; curve_pwm_at "{curve}" 1 {temp}'],
                                   capture_output=True, text=True, stdin=subprocess.DEVNULL)
                self.assertEqual(r.stdout.strip(), str(want), temp)

    def test_expected_rpm_uses_calibration(self):
        with tempfile.TemporaryDirectory() as d:
            tree(Path(d), 3000, 60)
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; expected_rpm cpu 135 "{d}/fan-curves.json"'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            self.assertEqual(r.stdout.strip(), "4550")      # entre (120,4300) y (150,4800)

    def test_cold_cpu_and_fans_at_6000_reapplies_after_60s(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 6000, 60)
            self.assertEqual(run(Path(d), curve, [1000, 1030])[1], 0)       # 30 s: todavía no
            out, n = run(Path(d), curve, [1000, 1030, 1061])               # ≥60 s: re-aplica
            self.assertEqual(n, 1, out)
            self.assertIn("APPLIED performance 2", out)                     # pasó por enable=2
            self.assertIn("re-applying performance fan curves", out)

    def test_screenshot_case_74c_cpu_and_mid_6000_gpu_low(self):
        # captura del propietario: CPU 6100 / GPU 2700 / MID 6000 con la CPU ~74 °C
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (6100, 2700, 6000), 74)
            out, n = run(Path(d), curve, [0, 30, 61])
            self.assertEqual(n, 1, out)

    def test_hot_machine_is_left_alone(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (6600, 6000, 7000), 92, gpu="active")
            self.assertEqual(run(Path(d), curve, [0, 100, 200], gpu_c=80)[1], 0)

    def test_gpu_fan_high_with_hot_gpu_is_left_alone(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (3200, 6500, 3500), 60, gpu="active")   # juego que carga la GPU
            self.assertEqual(run(Path(d), curve, [0, 30, 90], gpu_c=82)[1], 0)

    def test_gpu_fan_stuck_with_gpu_asleep_is_fixed(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (3200, 6000, 3500), 55)                  # dGPU suspendida = fría
            self.assertEqual(run(Path(d), curve, [0, 30, 90])[1], 1)

    def test_normal_rpm_for_the_curve_is_left_alone(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (4600, 3800, 4900), 74)                  # lo que pide la curva a 74 °C
            self.assertEqual(run(Path(d), curve, [0, 100, 200])[1], 0)

    def test_episode_resets_when_fans_drop(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 60)
            run(root, curve, [0])
            for f in (1, 2, 3):
                (root / f"sys/class/hwmon/hwmon6/fan{f}_input").write_text("3000\n")
            self.assertEqual(run(root, curve, [0, 30, 90])[1], 0)

    def test_cooldown_after_a_fix(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 6000, 60)
            out, n = run(Path(d), curve, [0, 61, 91, 122, 152])            # sigue pegado: no re-aplica cada minuto
            self.assertEqual(n, 1, out)

    def test_stuck_below_4500_is_caught(self):
        # quiet/balanced (cap 4500/5500): antes solo se miraba ≥4500 rpm y nunca saltaba
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4300, 55)
            out, n = run(Path(d), curve, [0, 30, 61])
            self.assertEqual(n, 1, out)

    def test_reports_whether_the_fix_worked(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 60)
            out, _ = run(root, curve, [0, 30, 61, 91])
            self.assertIn("still high right after re-apply", out)
            drop = " ".join(f'echo 2500 > "{root}/sys/class/hwmon/hwmon6/fan{f}_input";' for f in (1, 2, 3))
            r = subprocess.run(["bash", "-c", f'''
source "{SCRIPT}"; CURVE_HWMON="{curve}"; STUCK_TOGGLE_S=0; STUCK_LAST_FIX=-100000
find_curves_json() {{ echo "{root}/fan-curves.json"; }}
apply_curves() {{ :; }}
for t in 0 30 61; do STUCK_NOW=$t check_stuck_fans performance; done
{drop}
STUCK_NOW=91 check_stuck_fans performance'''], capture_output=True, text=True,
                               env={**os.environ, "ROG_SYSFS_ROOT": str(root)}, stdin=subprocess.DEVNULL)
            self.assertIn("Fans back on their curve", r.stderr)

    def test_decimal_gpu_temp_from_new_driver_is_parsed(self):
        # bug 2026-12-01: driver 620 prints "48.82"; it was rejected and read as 100 °C,
        # so no fan could ever look stuck
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 6000, 73, gpu="active")
            out, n = run(Path(d), curve, [0, 30, 61], gpu_c="48.82")
            self.assertEqual(n, 1, out)

    def test_unreadable_gpu_temp_is_logged_once(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (4600, 3800, 4900), 74, gpu="active")
            out, n = run(Path(d), curve, [0, 30, 60], gpu_c="ERR")
            self.assertEqual((out.count("GPU temperature unreadable"), n), (1, 0), out)


def fan_tick(root: Path, curve: Path, steps, gpu_c=None, extra=""):
    """steps: (instant s, package °C) pairs; runs fan_tick at each. Returns (stdout+stderr, WRITE lines)."""
    core = root / "sys/class/hwmon/hwmon10/temp1_input"
    p1 = curve / "pwm1_auto_point1_pwm"
    calls = "".join(step + "\n" if isinstance(step, str) else
                    f'echo {step[1] * 1000} > "{core}"; FAN_NOW={step[0]} fan_tick performance; echo "AT {step[0]} $(cat "{p1}")"\n'
                    for step in steps)
    gpu_stub = f'gpu_smi_temp() {{ echo {gpu_c}; }}' if gpu_c is not None else ''
    script = f"""
source "{SCRIPT}"
CURVE_HWMON="{curve}"
curve_for() {{ echo "50 60 70 80 85 90 95 100|50 70 100 130 160 190 220 240"; }}
find_curves_json() {{ echo "{root}/fan-curves.json"; }}   # never the real user file (it holds an rpm cap)
apply_curves() {{ echo "APPLIED $1"; }}
{gpu_stub}
{extra}
{calls}"""
    r = subprocess.run(["bash", "-c", script], capture_output=True, text=True,
                       env={**os.environ, "ROG_SYSFS_ROOT": str(root)}, stdin=subprocess.DEVNULL)
    out = r.stdout + r.stderr
    return out, [l for l in out.splitlines() if l.startswith("WRITE")]


def at(out: str) -> list:
    """fan1's flat value after each tick, from the AT lines."""
    return [l.split()[2] for l in out.splitlines() if l.startswith("AT ")]


SPY = 'write_flat() { echo "WRITE $1 $2"; builtin_write_flat "$@"; }'


class SoftwareFanControl(unittest.TestCase):
    """bug 2026-12-01: the EC runs the shaped curve against a hotter internal temperature
    (6,000 rpm at 75 °C package) but obeys flat curves within ~4 s. The service writes each
    fan's user curve value at its own sensor as a flat curve."""

    def spy(self):
        # keep the real writer reachable under another name, then wrap it
        return 'eval "$(declare -f write_flat | sed 1s/write_flat/builtin_write_flat/)"\n' + SPY

    def test_each_fan_follows_its_own_sensor(self):
        # design: cpu fan <- CPU, gpu fan <- GPU, mid <- the hotter one
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)                               # dGPU suspended
            out, _ = fan_tick(Path(d), curve, [(0, 75)])
            for fan, want in ((1, "115"), (2, "50"), (3, "115")):        # 70:100 .. 80:130; GPU off
                pts = {(curve / f"pwm{fan}_auto_point{i}_pwm").read_text() for i in range(1, 9)}
                self.assertEqual(pts, {want + "\n"}, out)
                self.assertEqual((curve / f"pwm{fan}_enable").read_text(), "1\n")
            curve = tree(Path(d) / "g", 4000, 77, gpu="active")           # after a game, 22:14 live
            out, _ = fan_tick(Path(d) / "g", curve, [(0, 77)], gpu_c="53.10")
            self.assertEqual([(curve / f"pwm{f}_auto_point5_pwm").read_text() for f in (1, 2, 3)],
                             ["121\n", "56\n", "121\n"], out)          # 53 °C: 50 + 3*2
            curve = tree(Path(d) / "h", 4000, 75, gpu="active")
            fan_tick(Path(d) / "h", curve, [(0, 75)], gpu_c="85.40")
            self.assertEqual([(curve / f"pwm{f}_auto_point5_pwm").read_text() for f in (1, 2, 3)],
                             ["115\n", "160\n", "160\n"])

    def test_no_write_while_nothing_changes(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            out, writes = fan_tick(Path(d), curve, [(0, 75), (2, 75), (4, 75)], extra=self.spy())
            self.assertEqual(len(writes), 3, out)                         # once per fan

    def test_up_at_once_down_only_after_the_hold(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            # one-reading window: this test is about the hold, the smoothing has its own tests
            out, writes = fan_tick(Path(d), curve,
                                   [(0, 75), (2, 90), (4, 90), (6, 75), (8, 75), (12, 75), (21, 75)],
                                   extra=self.spy() + "\nFAN_SMOOTH_SAMPLES=1")
            fan1 = [w.split()[2] for w in writes if w.split()[1] == "1"]
            self.assertEqual(fan1, ["115", "190", "115"], out)            # hot reading: up at once; back 12 s after
            self.assertEqual(at(out), ["115", "190", "190", "190", "190", "190", "115"], out)

    def test_a_single_spike_is_damped(self):
        # idle in PERFORMANCE the package jumps to 87-98 °C for an instant (seen 21:43 live):
        # with a full window the 95 °C reading moves the mean to 77 °C (121), not to 220
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            out, _ = fan_tick(Path(d), curve, [(n * 2, 75) for n in range(8)] + [(16, 95), (18, 75), (20, 75)])
            self.assertEqual(at(out), ["115"] * 8 + ["121"] * 3, out)

    def test_a_spike_postpones_the_drop(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            out, _ = fan_tick(Path(d), curve, [(0, 75), (2, 90), (4, 90), (6, 75), (8, 75),
                                               (10, 90), (12, 90), (14, 75), (16, 75), (22, 75), (30, 75)],
                              extra="FAN_SMOOTH_SAMPLES=1")           # the hold is under test, not the smoothing
            # the hot burst at 10-12 s restarts the 12 s hold: down only at 30 s, not 20 s
            self.assertEqual(at(out), ["115", "190", "190", "190", "190", "190", "190", "190", "190", "190", "115"], out)

    def test_curve_edits_and_gaming_cap_are_picked_up_within_30_s(self):
        # the app and the guardian's gaming cap only edit fan-curves.json; HEAD re-read it every <=30 s
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            cf = Path(d) / "cf"
            cf.write_text("50 60 70 80 85 90 95 100|50 70 100 130 160 190 220 240\n")
            out, _ = fan_tick(Path(d), curve, [
                f'curve_for() {{ cat "{cf}"; }}', (0, 75),
                f'echo "50 60 70 80 85 90 95 100|90 110 140 170 200 230 250 255" > "{cf}"', (20, 75), (30, 75)])
            self.assertEqual(at(out), ["115", "115", "155"], out)

    def test_rewrites_when_asusd_overwrites_the_curve(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            extra = self.spy() + f'\nFAN_NOW=0 fan_tick performance; echo 46 > "{curve}/pwm1_auto_point1_pwm"; echo 2 > "{curve}/pwm1_enable"'
            out, writes = fan_tick(Path(d), curve, [(2, 75)], extra=extra)
            self.assertEqual([w for w in writes if w.split()[1] == "1"], ["WRITE 1 115", "WRITE 1 115"], out)
            self.assertEqual((curve / "pwm1_enable").read_text(), "1\n")

    def test_hot_cpu_with_slow_fans_goes_full_speed(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3500, 95)                               # fans stuck low, CPU 95 °C
            out, _ = fan_tick(Path(d), curve, [(0, 95), (8, 95), (16, 95), (20, 95)])
            self.assertIn("interlock: each fan raised", out)
            self.assertEqual((curve / "pwm1_auto_point1_pwm").read_text(), "255\n")

    def test_unreadable_gpu_means_the_top_of_the_curve(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 60, gpu="active")
            fan_tick(Path(d), curve, [(0, 60)], gpu_c="ERR")
            self.assertEqual([(curve / f"pwm{f}_auto_point1_pwm").read_text() for f in (1, 2, 3)],
                             ["70\n", "240\n", "240\n"])                 # cpu fan keeps the CPU

    def test_unreadable_cpu_hands_fans_back_to_firmware_once(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 60)
            core = Path(d) / "sys/class/hwmon/hwmon10/temp1_input"
            extra = f'rm_core() {{ : > "{core}"; }}'
            out, _ = fan_tick(Path(d), curve, [], extra=extra + "\nrm_core; FAN_NOW=0 fan_tick performance; FAN_NOW=2 fan_tick performance")
            self.assertEqual(out.count("APPLIED performance"), 1, out)
            self.assertIn("back to firmware control", out)

    def test_failed_hand_back_goes_full_speed_and_is_retried(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 60)
            core = Path(d) / "sys/class/hwmon/hwmon10/temp1_input"
            out, _ = fan_tick(Path(d), curve, [
                (0, 60), 'apply_curves() { echo "APPLY FAILED"; return 1; }', f': > "{core}"',
                "FAN_NOW=2 fan_tick performance; FAN_NOW=4 fan_tick performance"])
            self.assertEqual(out.count("APPLY FAILED"), 2, out)
            self.assertEqual((curve / "pwm1_auto_point1_pwm").read_text(), "255\n")

    def test_implausible_cpu_reading_counts_as_unreadable(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 60)
            out, _ = fan_tick(Path(d), curve, [(0, 0)])
            self.assertIn("APPLIED performance", out)

    def test_empty_profile_falls_back_to_the_platform_profile(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            prof = Path(d) / "platform_profile"
            prof.write_text("performance\n")
            out, _ = fan_tick(Path(d), curve, [f'PROFILE_FILE="{prof}"; FAN_NOW=0 fan_tick ""'])
            self.assertEqual((curve / "pwm1_auto_point1_pwm").read_text(), "115\n", out)

    def test_interlock_latches_until_5_below_and_unreadable_rpm_counts_as_slow(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3500, 95)
            (Path(d) / "sys/class/hwmon/hwmon6/fan1_input").unlink()
            out, _ = fan_tick(Path(d), curve, [(0, 95), (10, 95), (20, 95), (24, 90), (26, 87), (40, 87)])
            # 255 until the 12 s hold ends; then the curve at the 91 C mean of the window (196), not at 87 C
            self.assertEqual(at(out), ["220", "220", "255", "255", "255", "196"], out)
            self.assertEqual(out.count("interlock: each fan raised"), 1, out)

    def test_latch_holds_full_speed_until_5_below(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3500, 95)
            out, _ = fan_tick(Path(d), curve, [(0, 95), (10, 95), (20, 95), (24, 90), (40, 90), (42, 87), (60, 87)])
            self.assertEqual(at(out)[4:], ["255", "255", "196"], out)    # 90 °C after the hold: still 255; then the 91 C mean

    def test_slowest_fan_counts_for_the_interlock(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (6000, 3000, 6000), 60, gpu="active")   # gpu fan stuck slow
            out, _ = fan_tick(Path(d), curve, [(0, 60), (20, 60)], gpu_c="94")
            self.assertEqual(at(out)[-1], "255", out)

    def test_gpu_fan_stuck_slow_on_a_hot_cpu_trips_the_interlock(self):
        # dGPU asleep, CPU at 95 °C: the gpu fan must help the CPU; at 2,700 rpm it is stuck
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (6000, 2700, 6000), 95)
            out, _ = fan_tick(Path(d), curve, [(0, 95), (10, 95), (20, 95), (24, 95)])
            self.assertIn("gpu fan at 2700 rpm", out)
            self.assertEqual(at(out)[-1], "255", out)

    def test_quiet_gpu_fan_below_88_is_not_an_interlock(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), (6000, 2700, 6000), 87)
            out, _ = fan_tick(Path(d), curve, [(0, 87), (10, 87), (14, 87)])
            self.assertNotIn("interlock: each fan raised", out)

    def test_gpu_fan_helps_a_cpu_near_its_limit(self):
        # dGPU asleep: below 88 °C the gpu fan follows the GPU (quiet); from 88 °C it also follows the CPU
        with tempfile.TemporaryDirectory() as d:
            p2 = lambda c: (c / "pwm2_auto_point1_pwm").read_text()
            curve = tree(Path(d), 6000, 85)
            fan_tick(Path(d), curve, [(0, 85)])
            self.assertEqual(p2(curve), "50\n")
            curve = tree(Path(d) / "h", 6000, 90)
            fan_tick(Path(d) / "h", curve, [(0, 90)])
            self.assertEqual(p2(curve), "190\n")

    def test_gpu_fan_assist_boundary_and_hotter_gpu(self):
        with tempfile.TemporaryDirectory() as d:
            p2 = lambda c: (c / "pwm2_auto_point1_pwm").read_text()
            for sub, cpu, gpu, want in (("a", 87, 0, "50\n"),      # 87 °C: no assist
                                        ("b", 88, 0, "178\n"),     # 88 °C: follows the CPU (85:160, 90:190)
                                        ("c", 89, 92, "202\n")):   # GPU hotter: follows the GPU (90:190, 95:220)
                curve = tree(Path(d) / sub, 6000, cpu, gpu="active" if gpu else "suspended")
                out, _ = fan_tick(Path(d) / sub, curve, [(0, cpu)], gpu_c=gpu if gpu else None)
                self.assertEqual(p2(curve), want, f"{sub}: {out}")

    def test_one_gpu_spike_is_damped_not_ignored(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 6000, 60, gpu="active")
            stub = lambda g: f"gpu_smi_temp() {{ echo {g}; }}"
            steps = [(n * 2, 60) for n in range(8)] + [stub(90), (16, 60)]
            out, _ = fan_tick(Path(d), curve, steps, gpu_c=53)
            # mean of 7 x 53 and one 90 is 57 C (64), not 90 C (130)
            self.assertEqual((curve / "pwm2_auto_point1_pwm").read_text(), "64\n", out)

    def test_unreadable_gpu_is_logged_once(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 6000, 60, gpu="active")
            out, _ = fan_tick(Path(d), curve, [(0, 60), (2, 60), (4, 60)], gpu_c="ERR")
            self.assertEqual(out.count("GPU temperature unreadable"), 1, out)

    def test_apply_curves_fails_if_any_fan_fails(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 60)
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; find_curves_json() {{ return 1; }}; '
                                f'curve_for() {{ echo "50 60 70 80 85 90 95 100|50 70 100 130 160 190 220 240"; }}; '
                                f'set_curve() {{ [[ "$2" != 2 ]]; }}; apply_curves performance "{curve}"; echo "rc=$?"'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            self.assertIn("rc=1", r.stdout, r.stderr)

    def test_loop_order_and_bounded_calls_are_wired(self):
        src = SCRIPT.read_text()
        main = src.split('[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0')[1]
        self.assertLess(main.index('fan_tick "$LAST_PROFILE"'), main.index("sync_once || true"))
        self.assertIn("busctl --system --timeout=2s get-property", src)
        self.assertIn("timeout -k 1 3 nvidia-smi", src)
        unit = (SCRIPT.parents[1] / "systemd" / "rog-profile-sync.service").read_text()
        self.assertIn("SuccessExitStatus=143 130", unit)

    def test_hot_gpu_with_slow_fans_also_trips_the_interlock(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3500, 60, gpu="active")
            out, _ = fan_tick(Path(d), curve, [(0, 60), (20, 60)], gpu_c="94")
            self.assertEqual(at(out)[-1], "255", out)

    def test_exit_trap_and_stop_post_restore_are_wired(self):
        unit = (SCRIPT.parents[1] / "systemd" / "rog-profile-sync.service").read_text()
        self.assertIn("ExecStopPost=-/usr/local/libexec/rog-monitor/rog-profile-sync.sh --restore", unit)
        main = SCRIPT.read_text().split('[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0')[1]
        self.assertIn("trap exit_to_firmware EXIT", main)
        self.assertIn('"--restore"', main)

    def test_calibration_running_leaves_the_fans_alone(self):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 4000, 75)
            out, writes = fan_tick(Path(d), curve, [(0, 75)],
                                   extra=self.spy() + "\ncalibration_running() { return 0; }")
            self.assertEqual(writes, [], out)

    def test_exit_restores_the_shaped_curve_of_the_active_profile(self):
        with tempfile.TemporaryDirectory() as d:
            prof = Path(d) / "platform_profile"
            prof.write_text("balanced\n")
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; PROFILE_FILE="{prof}"; CURVE_HWMON="{d}"; '
                                f'apply_curves() {{ echo "APPLIED $1"; }}; exit_to_firmware'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            self.assertIn("APPLIED balanced", r.stdout, r.stderr)


IDLE_EXTRA = ('mkdir -p "{root}/proc"; U=0; I=0\n'
              'use() {{ U=$((U+$1)); I=$((I+100-$1)); echo "cpu  $U 0 0 $I 0 0 0 0 0 0" > "{root}/proc/stat"; }}\n')
# fan 1 curve of the harness (50 °C -> 50 ... 95 °C -> 220); this one tops out below the 6100 rpm cap
LOW_TOP = "50 70 100 130 160 190 200 200"


class IdleFanCap(unittest.TestCase):
    """Design: full cooling under real work, softer fans when the machine is idle (CPU and
    dGPU usage low), the curve follows a 16 s mean temperature, the 93 C interlock respects
    the rpm cap, a 97 C boost step raises every fan to 6500 rpm and a 99 C emergency step ignores the cap."""

    def idle_run(self, root: Path, series, pkg=85, gpu="40, 5", rpm=6000, extra="", hold=False,
                 caps=None, pwms=None):
        """series: CPU busy % per tick (one tick every 2 s) or (busy %, package C) pairs.
        Busy % may be "lost" (/proc/stat unreadable), "cal" (calibration running) or "nocpu"
        (package sensor unreadable)."""
        curve = tree(root, rpm, pkg, gpu="active")
        if caps is not None:
            (root / "fan-curves.json").write_text(json.dumps({"calibration": CALIB, **caps}))
        steps = []
        for n, item in enumerate(series):
            use, c = item if isinstance(item, tuple) else (item, pkg)
            core = f'"{root}/sys/class/hwmon/hwmon10/temp1_input"'
            usage = f': > "{root}/proc/stat"' if use == "lost" else f"use {10 if use in ('cal', 'nocpu') else use}"
            temp = f": > {core}" if use == "nocpu" else f"echo {c * 1000} > {core}"
            tick = f"FAN_NOW={n * 2} fan_tick performance"
            if use == "cal":
                tick = f"CALIB_ON=1; {tick}; CALIB_ON=0"
            steps.append(f'{usage}; {temp}; {tick}; echo "AT {n * 2} $(cat "{curve}/pwm1_auto_point1_pwm")"')
        head = IDLE_EXTRA.format(root=root) + ("" if hold else "FAN_DOWN_HOLD_S=0\n")
        head += "CALIB_ON=0; calibration_running() { (( CALIB_ON )); }\n"
        head += f'curve_for() {{ echo "50 60 70 80 85 90 95 100|{pwms}"; }}\n' if pwms else ""
        stub = f'gpu_smi_temp() {{ echo "{gpu}"; }}' if gpu is not None else ""
        out, _ = fan_tick(root, curve, steps, extra=head + stub + "\n" + extra)
        return out, curve

    def fans(self, curve: Path):
        return [int((curve / f"pwm{f}_auto_point1_pwm").read_text()) for f in (1, 2, 3)]

    def test_idle_machine_gets_the_capped_value(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 9)
            # 6 ticks give the 5 usage samples: the cap starts at the 6th tick, not before
            self.assertEqual(at(out), ["160"] * 5 + ["110"] * 4, out)
            self.assertEqual(out.count("Idle fan cap on"), 1, out)

    def test_busy_cpu_keeps_the_full_curve(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [60] * 9)
            self.assertEqual(at(out), ["160"] * 9, out)
            self.assertNotIn("Idle fan cap on", out)

    def test_busy_gpu_keeps_the_full_curve(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [5] * 9, gpu="40, 70")
            self.assertEqual(at(out), ["160"] * 9, out)

    def test_unreadable_gpu_utilization_is_not_idle(self):
        for sub, gpu in (("a", "40"), ("b", "40, [N/A]"), ("c", "ERR")):   # no util, N/A, no output
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.idle_run(Path(d), [5] * 9, gpu=gpu)
                self.assertEqual(at(out), ["160"] * 9, f"{sub}: {out}")
                self.assertNotIn("Idle fan cap on", out, sub)

    def test_short_usage_history_is_not_idle(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 5)                    # 4 samples only
            self.assertEqual(at(out), ["160"] * 5, out)

    def test_unreadable_proc_stat_is_not_idle(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 9, extra="use() { :; }")   # /proc/stat never appears
            self.assertEqual(at(out), ["160"] * 9, out)

    def test_losing_proc_stat_ends_idle_and_needs_a_fresh_history(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 7 + ["lost"] + [10] * 6)
            # idle from tick 5; tick 7 cannot read usage; then 5 new samples are needed (tick 13)
            self.assertEqual(at(out), ["160"] * 5 + ["110"] * 2 + ["160"] * 6 + ["110"], out)

    def test_calibration_and_sensor_loss_restart_the_usage_history(self):
        for gap in ("cal", "nocpu"):
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.idle_run(Path(d), [10] * 7 + [gap] + [10] * 7)
                # idle from tick 5; the gap tick leaves the value; 5 fresh samples are needed (tick 13)
                self.assertEqual(at(out), ["160"] * 5 + ["110"] * 3 + ["160"] * 5 + ["110"] * 2, f"{gap}: {out}")
                if gap == "nocpu":
                    self.assertIn("back to firmware control", out)

    def test_suspended_dgpu_counts_as_idle(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 85)                                  # dGPU suspended
            steps = [f'use 10; FAN_NOW={n * 2} fan_tick performance; echo "AT {n * 2} $(cat "{curve}/pwm1_auto_point1_pwm")"'
                     for n in range(8)]
            out, _ = fan_tick(root, curve, steps, extra=IDLE_EXTRA.format(root=root) + "FAN_DOWN_HOLD_S=0\n")
            self.assertEqual(at(out), ["160"] * 5 + ["110"] * 3, out)

    def test_hot_sensor_bypasses_the_cap(self):
        with tempfile.TemporaryDirectory() as d:
            series = [10] * 5 + [(10, 94), (10, 85), (10, 85)]
            out, _ = self.idle_run(Path(d), series)
            # tick 5 is idle and the package reads 94 C: the cap is lifted, the curve is read at
            # the 16 s mean (5 x 85 + 94 -> 86 C -> 166); the next tick is capped again
            self.assertEqual(at(out), ["160"] * 5 + ["166", "110", "110"], out)

    def test_usage_thresholds_are_strict(self):
        # idle needs usage strictly under FAN_IDLE_USAGE_PCT (20): 4 busy threads of 20 are NOT idle
        for sub, use, gpu, want in (("cpu18", 18, "40, 5", "110"),
                                    ("cpu19", 19, "40, 5", "110"),
                                    ("cpu20", 20, "40, 5", "160"),
                                    ("gpu19", 5, "40, 19", "110"),
                                    ("gpu20", 5, "40, 20", "160")):
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.idle_run(Path(d), [use] * 7, gpu=gpu)
                self.assertEqual(at(out)[-1], want, f"{sub}: {out}")

    def test_heat_thresholds_are_strict(self):
        # the cap is released by a mean temperature >= FAN_IDLE_RELEASE_C (90) or one reading >= FAN_HOT_C (93)
        calm = [(5, 85)] * 8
        for sub, series, want in (("mean89", [(5, 89)] * 8, "110"),
                                  ("mean90", [(5, 90)] * 8, "190"),
                                  ("spike92", calm + [(5, 92)], "110"),         # mean 85, one reading 92
                                  ("spike93", calm + [(5, 93)], "166")):        # mean 86, one reading 93
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.idle_run(Path(d), series)
                self.assertEqual(at(out)[-1], want, f"{sub}: {out}")

    def test_one_busy_tick_does_not_flip_the_average(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [5] * 6 + [60, 60])
            # window 5,5,5,5,60 = 16 % stays idle; 5,5,5,60,60 = 27 % is busy
            self.assertEqual(at(out), ["160"] * 5 + ["110", "110", "160"], out)

    def test_cap_log_lines_once_per_transition(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 9 + [100] * 5 + [10] * 7)
            self.assertEqual((out.count("Idle fan cap on"), out.count("Idle fan cap off")), (2, 1), out)

    def test_cap_never_raises_a_lower_curve_value(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 9, pkg=60)             # curve 70 at 60 C
            self.assertEqual(at(out), ["70"] * 9, out)

    def test_down_hold_still_applies_to_the_cap(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [10] * 15, hold=True)
            # idle from tick 5 (10 s); the drop waits FAN_DOWN_HOLD_S: 22 s is tick 11
            self.assertEqual(at(out), ["160"] * 11 + ["110"] * 4, out)

    def test_sustained_heat_while_idle_lifts_the_fans_before_the_interlock(self):
        with tempfile.TemporaryDirectory() as d:
            # idle at 85 C, then 94 C with the fan stuck at 4100 rpm: the cap lifts on the first
            # reading (166 = mean 86 C), the 10 s interlock has not fired yet
            out, _ = self.idle_run(Path(d), [10] * 6 + [(10, 94)] * 3, rpm=4100)
            self.assertEqual(at(out)[5], "110", out)
            self.assertNotIn("110", at(out)[6:], out)
            self.assertEqual(at(out)[6], "166", out)
            self.assertNotIn("interlock: each fan raised", out)

    def test_latch_wins_over_the_idle_cap(self):
        series = [(10, 95)] * 11 + [(10, 89)] * 8         # latched at 20 s; held until 88 C; idle all along
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), series, rpm=3500)
            self.assertIn("interlock: each fan raised", out)
            self.assertIn("Idle fan cap on", out)
            self.assertEqual(at(out)[-1], "255", out)     # the interlock value, not the 110 cap
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), series, rpm=6000)     # same heat, healthy fan: the cap does apply
            self.assertNotIn("interlock: each fan raised", out)
            self.assertEqual(at(out)[-1], "110", out)

    def test_one_nvidia_smi_query_carries_temperature_and_utilization(self):
        with tempfile.TemporaryDirectory() as d:
            tree(Path(d), 4000, 60, gpu="active")
            # the script pins PATH: stand in for `timeout ... nvidia-smi` with a function
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; timeout() {{ echo "48.82, 7"; }}; gpu_temp_util; gpu_temp'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL,
                               env={**os.environ, "ROG_SYSFS_ROOT": d})
            self.assertEqual(r.stdout.split("\n")[:2], ["48 7", "48"], r.stderr)

    def usage_samples(self, lines):
        """Feeds raw /proc/stat first lines to fan_usage_sample; returns (FC_USAGE, rc of every call)."""
        with tempfile.TemporaryDirectory() as d:
            calls = "".join(f'echo "{ln}" > "{d}/proc/stat"; fan_usage_sample; echo "rc=$?"\n' for ln in lines)
            (Path(d) / "proc").mkdir()
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"\n{calls}echo "USAGE=${{FC_USAGE[*]}}"'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL,
                               env={**os.environ, "ROG_SYSFS_ROOT": d})
            self.assertEqual(r.returncode, 0, r.stderr)
            rcs = [l for l in r.stdout.splitlines() if l.startswith("rc=")]
            return r.stdout.splitlines()[-1].removeprefix("USAGE="), rcs

    def test_proc_stat_fields_are_classified(self):
        base = "cpu 100 0 0 400 0 0 0 0 0 0"
        for sub, line, want in (("iowait is idle", "cpu 100 0 0 400 500 0 0 0 0 0", "0"),
                                ("steal is busy", "cpu 100 0 0 400 0 0 0 500 0 0", "100"),
                                ("irq is busy", "cpu 100 0 0 400 0 500 0 0 0 0", "100"),
                                ("softirq is busy", "cpu 100 0 0 400 0 0 500 0 0 0", "100"),
                                ("system is busy", "cpu 100 0 500 400 0 0 0 0 0 0", "100"),
                                ("guest is not added", "cpu 100 0 0 900 0 0 0 0 9999 9999", "0")):
            usage, _ = self.usage_samples([base, line])
            self.assertEqual(usage, want, sub)

    def test_a_decreasing_counter_gives_no_sample_and_no_crash(self):
        usage, rcs = self.usage_samples(["cpu 1000 0 0 1000 0 0 0 0 0 0", "cpu 10 0 0 10 0 0 0 0 0 0",
                                         "cpu 60 0 0 60 0 0 0 0 0 0"])
        # the backwards line yields nothing; the next one is measured against it (50 busy of 100)
        self.assertEqual(usage, "50")
        self.assertEqual(rcs, ["rc=0"] * 3)
        self.assertEqual(self.usage_samples(["cpu 1000 0 0 1000 0 0 0 0 0 0", "cpu 10 0 0 10 0 0 0 0 0 0"])[0], "")

    def interlock(self, root: Path, caps, curve_pwms="50 70 100 130 160 190 200 200"):
        curve = tree(root, 3500, 95)                                      # fans stuck low, CPU 95 C
        (root / "fan-curves.json").write_text(json.dumps({"calibration": CALIB, **caps}))
        extra = (f'find_curves_json() {{ echo "{root}/fan-curves.json"; }}\n'
                 f'curve_for() {{ echo "50 60 70 80 85 90 95 100|{curve_pwms}"; }}\nFAN_DOWN_HOLD_S=0')
        out, _ = fan_tick(root, curve, [(0, 95), (10, 95), (20, 95), (22, 95)], extra=extra)
        return out, [int((curve / f"pwm{f}_auto_point1_pwm").read_text()) for f in (1, 2, 3)]

    def test_interlock_writes_the_capped_maximum_not_255(self):
        with tempfile.TemporaryDirectory() as d:
            out, pwms = self.interlock(Path(d), {"cap_rpm": {"cpu": 6100, "gpu": 6100, "mid": 6100}})
            self.assertIn("interlock: each fan raised", out)              # the latch was reached
            self.assertEqual(pwms[:2], [210, 206], out)                   # cap_to_pwm(6100) per fan
            self.assertRegex(out, r"this fan: pwm (210|206|184)")         # the log names the pwm it writes

    def test_interlock_never_writes_below_the_curve_value(self):
        with tempfile.TemporaryDirectory() as d:
            out, pwms = self.interlock(Path(d), {"cap_rpm": {"cpu": 6100, "gpu": 6100, "mid": 6100}})
            self.assertEqual(pwms[2], 200, out)                           # mid cap is 184, curve asks 200

    def test_interlock_without_a_cap_writes_255(self):
        with tempfile.TemporaryDirectory() as d:
            out, pwms = self.interlock(Path(d), {})
            self.assertIn("interlock: each fan raised", out)
            self.assertEqual(pwms, [255, 255, 255], out)

    def test_interlock_floor_and_unusable_caps(self):
        low = "50 70 100 110 120 130 140 140"                             # the curve itself stays under 150
        # (a cap below the old 150 floor is now honoured: test_quiet_cap_below_5000_rpm... and latch_pwm below)
        for sub, cap, want, logged in (("cap 6100 rpm", 6100, 210, r"this fan: pwm (210|206|184)"),
                                       ("cap 0", 0, 255, r"this fan: pwm 255"),
                                       ("cap garbage", "fast", 255, r"this fan: pwm 255")):
            with tempfile.TemporaryDirectory() as d:
                out, pwms = self.interlock(Path(d), {"cap_rpm": {"cpu": cap, "gpu": cap, "mid": cap}}, curve_pwms=low)
                self.assertIn("interlock: each fan raised", out, sub)
                self.assertEqual(pwms[0], want, f"{sub}: {out}")
                self.assertRegex(out, logged, sub)

    def test_latch_pwm_never_trusts_a_cap_value(self):
        # json_curve only prints numbers, but this script runs as root: a non-numeric value must not reach (( ))
        for cap, want in (("", "255"), ("abc", "255"), ("a[$(touch x)]", "255"), ("0", "150"), ("49", "49"),
                          ("150", "150"), ("210", "210"), ("255", "255"), ("1234", "255"), ("0210", "255"), ("007", "7"), ("99999999999999999999", "255")):
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; FC_CAP[1]=\'{cap}\'; latch_pwm 1; latch_pwm 2'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL, cwd=tempfile.gettempdir())
            self.assertEqual(r.stdout.split(), [want, "255"], f"{cap!r}: {r.stderr}")

    def test_slow_rpm_limit_never_trusts_a_cap_value(self):
        for cap, want in (("", "5000"), ("abc", "5000"), ("a[$(touch x)]", "5000"), ("0", "5000"), ("4500", "4050"),
                          ("4999", "4499"), ("5000", "4500"), ("5100", "4590"), ("5555", "4999"), ("5556", "5000"),
                          ("7000", "5000"), ("12345", "5000"), ("123456", "5000"), ("99999999999999999999", "5000")):
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; FC_CAP_RPM[1]=\'{cap}\'; slow_rpm_limit 1; slow_rpm_limit 2'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL, cwd=tempfile.gettempdir())
            self.assertEqual(r.stdout.split(), [want, "5000"], f"{cap!r}: {r.stderr}")

    def test_interlock_latch_still_releases_5_below(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 3500, 95)
            (root / "fan-curves.json").write_text(json.dumps({"calibration": CALIB, "cap_rpm": {"cpu": 6100}}))
            extra = (f'find_curves_json() {{ echo "{root}/fan-curves.json"; }}\n'
                     'curve_for() { echo "50 60 70 80 85 90 95 100|50 70 100 130 160 190 200 200"; }\n'
                     'FAN_DOWN_HOLD_S=0')
            out, _ = fan_tick(root, curve, [(0, 95), (10, 95), (20, 95), (24, 87), (26, 87)], extra=extra)
            # latched at 20 s (capped, not 255); released at 87 C; the curve is read at the mean of
            # the window (93 C, then 91 C), so the value falls gradually: 196, 192
            self.assertEqual(at(out), ["200", "200", "210", "196", "192"], out)

    # --- interlock: release, hold and quiet caps ----------------------------------

    LOW_CURVE = "50 60 70 80 90 100 110 110"                              # always under any cap here

    def latch_run(self, root: Path, ticks, rpm=3500, caps=None, curve_pwms=None, gpu="suspended", extra=""):
        """ticks: (instant s, package C[, rpm of all three fans from this tick on]) or raw shell steps."""
        curve = tree(root, rpm, 95, gpu=gpu)
        (root / "fan-curves.json").write_text(json.dumps({"calibration": CALIB, **(caps or {})}))
        asus = root / "sys/class/hwmon/hwmon6"
        core = root / "sys/class/hwmon/hwmon10/temp1_input"
        steps = []
        for tick in ticks:
            if isinstance(tick, str):
                steps.append(tick)
                continue
            t, c, *r = tick
            pre = "".join(f'echo {r[0]} > "{asus}/fan{f}_input"; ' for f in (1, 2, 3)) if r else ""
            steps.append(f'{pre}echo {c * 1000} > "{core}"; FAN_NOW={t} fan_tick performance; '
                         f'echo "AT {t} $(cat "{curve}/pwm1_auto_point1_pwm")"')
        head = "FAN_DOWN_HOLD_S=0\n"
        head += f'curve_for() {{ echo "50 60 70 80 85 90 95 100|{curve_pwms}"; }}\n' if curve_pwms else ""
        out, _ = fan_tick(root, curve, steps, extra=head + extra)
        return out, curve

    def test_latch_releases_after_30_s_of_fast_fans_even_when_hot(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 93), (10, 93), (20, 93), (22, 93, 6000), (30, 93), (51, 93), (52, 93)]
            out, _ = self.latch_run(Path(d), ticks)
            # latched at 20 s (hold 20 s at 93 C, no cap: 255); the fans are fast from 22 s; 29 s later
            # still latched, 30 s later the curve (208 at 93 C) is back although the package is still hot
            self.assertEqual(at(out), ["208", "208", "255", "255", "255", "255", "208"], out)
            self.assertEqual(out.count("interlock: each fan raised"), 1, out)
            self.assertEqual(out.count("Interlock released"), 1, out)

    def test_latch_is_not_released_while_a_fan_is_still_slow(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.latch_run(Path(d), [(0, 93), (10, 93), (20, 93), (40, 93), (60, 93), (80, 93)])
            self.assertEqual(at(out)[2:], ["255"] * 4, out)               # a stuck fan keeps it latched
            self.assertNotIn("Interlock released", out)

    def test_a_stuck_fan_below_93_keeps_the_latch(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 94), (10, 94), (20, 94), (30, 90), (50, 90), (60, 90)]
            out, _ = self.latch_run(Path(d), ticks)
            # latched at 20 s; the CPU cools to 90 C but the fans are still stuck at 3500 rpm: no release
            self.assertEqual(at(out)[2:], ["255"] * 4, out)
            self.assertNotIn("Interlock released", out)

    def test_a_slow_fan_restarts_the_30_s_count(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 93), (10, 93), (20, 93), (22, 93, 6000), (40, 93, 3500), (42, 93, 6000),
                     (60, 93), (71, 93), (72, 93)]
            out, _ = self.latch_run(Path(d), ticks)
            # fast from 22 s, slow again at 40 s: the count restarts at 42 s and ends at 72 s
            self.assertEqual(at(out), ["208", "208", "255", "255", "255", "255", "255", "255", "208"], out)

    def test_latch_released_when_the_dgpu_is_unreadable_and_the_cpu_cools(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 95), (10, 95), (20, 95), (22, 80)]
            out, _ = self.latch_run(Path(d), ticks, gpu="active", extra='gpu_smi_temp() { echo ERR; }')
            # the dGPU stand-in (100 C) tripped the gpu fan, and it must not hold the latch afterwards;
            # the cpu fan follows the 91 C mean of the window (196)
            self.assertIn("GPU temperature unreadable", out)              # the stand-in was in force
            self.assertEqual(at(out)[2:], ["255", "196"], out)
            self.assertEqual(out.count("Interlock released"), 1, out)

    def test_latch_still_waits_below_88_while_a_readable_sensor_is_hot(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 95), (10, 95), (20, 95), (22, 88), (24, 88)]
            out, _ = self.latch_run(Path(d), ticks, gpu="active", extra='gpu_smi_temp() { echo ERR; }')
            self.assertEqual(at(out)[2:], ["255", "255", "255"], out)    # 88 C is not under 88
            self.assertNotIn("Interlock released", out)

    def test_a_fan_ramping_to_5000_rpm_in_16_s_does_not_trip(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = []
            for t in range(0, 26, 2):
                ticks.append((t, 94, min(5000, 3200 + t * 1125 // 10)))      # 3200 -> 5000 rpm in 16 s
                if t in (14, 16):
                    ticks.append('echo "SINCE=$FC_HOT_SINCE"')
            out, _ = self.latch_run(Path(d), ticks)
            self.assertIn("SINCE=0\n", out)                               # the slow timer did run ...
            self.assertIn("SINCE=\n", out)                                # ... and was cleared at 16 s
            self.assertNotIn("interlock: each fan raised", out)

    def test_a_stuck_fan_trips_after_20_s_and_writes_the_cap_pwm(self):
        with tempfile.TemporaryDirectory() as d:
            caps = {"cap_rpm": {"cpu": 6000, "gpu": 6000, "mid": 6000}}
            ticks = [(0, 94), (10, 94), (19, 94), (20, 94), (25, 94)]
            out, curve = self.latch_run(Path(d), ticks, caps=caps, curve_pwms=self.LOW_CURVE)
            self.assertEqual(at(out), ["108"] * 3 + ["205"] * 2, out)    # 19 s: not yet; 20 s: the cap pwm
            self.assertEqual(self.fans(curve), [205, 201, 180], out)     # never 255
            self.assertEqual(out.count("interlock: each fan raised"), 1, out)

    def test_capped_latch_through_the_profile_cap_path(self):
        with tempfile.TemporaryDirectory() as d:
            caps = {"profiles": {"performance": {"cap_rpm": {"cpu": 6000, "gpu": 6000, "mid": 6000}}}}
            out, curve = self.latch_run(Path(d), [(0, 94), (20, 94), (22, 94)], caps=caps, curve_pwms=self.LOW_CURVE)
            self.assertEqual(self.fans(curve), [205, 201, 180], out)
            self.assertRegex(out, r"this fan: pwm (205|201|180)")         # the log names the cap pwm

    def test_quiet_cap_below_5000_rpm_does_not_always_trip(self):
        caps = {"cap_rpm": {"cpu": 4500, "gpu": 4500, "mid": 4500}}
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.latch_run(Path(d), [(t, 95) for t in range(0, 41, 4)], rpm=4400, caps=caps)
            self.assertNotIn("interlock: each fan raised", out)           # 4400 rpm is a healthy fan at a 4500 cap
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.latch_run(Path(d), [(0, 95), (20, 95), (22, 95)], caps=caps, curve_pwms=self.LOW_CURVE)
            self.assertIn("interlock: each fan raised", out)              # a really stuck fan still trips ...
            self.assertEqual(self.fans(curve), [127, 126, 112], out)      # ... at the cap pwm, not the 150 floor

    def test_slow_fan_threshold_is_the_smaller_of_5000_and_90_percent_of_the_cap(self):
        for cap, rpm, trips in ((4500, 4049, True), (4500, 4050, False),
                                (5000, 4499, True), (5000, 4500, False),
                                (6000, 4999, True), (6000, 5000, False),
                                (None, 4999, True), (None, 5000, False)):
            caps = {"cap_rpm": {"cpu": cap, "gpu": cap, "mid": cap}} if cap else {}
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.latch_run(Path(d), [(0, 95), (20, 95)], rpm=rpm, caps=caps)
                self.assertEqual("interlock: each fan raised" in out, trips, f"cap {cap} rpm {rpm}: {out}")

    def test_the_dgpu_stand_in_is_forgotten_when_the_dgpu_returns(self):
        with tempfile.TemporaryDirectory() as d:
            ticks = [(0, 60), (2, 60), 'gpu_smi_temp() { echo ERR; }', (4, 60), (6, 60),
                     'gpu_smi_temp() { echo "55, 5"; }', (8, 60)]
            out, _ = self.latch_run(Path(d), ticks, rpm=6000, gpu="active",
                                    extra='FAN_EMERGENCY_HOLD_S=0\nFAN_BOOST_HOLD_S=0\ngpu_smi_temp() { echo "50, 5"; }')
            # without the fix the median of 100, 100, 55 is 100 C on the first readable tick: with a
            # zero hold that is an emergency step (and a boost step)
            self.assertIn("GPU temperature readable again", out)
            self.assertNotIn("Emergency", out)
            self.assertNotIn("Boost", out)

    # --- smoothed control temperature -----------------------------------------------------

    def test_one_hot_reading_barely_moves_the_control_temperature(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [(60, 85)] * 8 + [(60, 98)])
            # 7 x 85 + 98 -> mean 86 C -> 166 (a raw or median-of-3 control would give 160 / 232)
            self.assertEqual(at(out), ["160"] * 8 + ["166"], out)

    def test_the_window_holds_eight_readings(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [(60, 60)] * 8 + [(60, 96)] * 4)
            # means over 8: 64, 69, 73, 78 C; a window of 7 or 9 gives other values at the end
            self.assertEqual(at(out)[8:], ["82", "97", "109", "124"], out)

    def test_a_steady_temperature_is_followed_exactly(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.idle_run(Path(d), [(60, 85)] * 3 + [(60, 95)] * 8)
            # 8th reading at 95 C: the whole window is 95 C -> 220; the 7th (mean 93) gives 208
            self.assertEqual(at(out)[-2:], ["208", "220"], out)

    def test_profile_change_and_sensor_loss_restart_the_window(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 60, gpu="active")
            core = root / "sys/class/hwmon/hwmon10/temp1_input"
            steps = [f'echo 60000 > "{core}"; FAN_NOW={n * 2} fan_tick performance' for n in range(8)]
            steps += [f'echo 96000 > "{core}"; FAN_NOW=16 fan_tick balanced; echo "AT $(cat "{curve}/pwm1_auto_point1_pwm")"']
            out, _ = fan_tick(root, curve, steps, extra='FAN_DOWN_HOLD_S=0\ngpu_smi_temp() { echo "40, 5"; }')
            self.assertEqual([l for l in out.splitlines() if l.startswith("AT")], ["AT 224"], out)
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 60, gpu="active")
            core = root / "sys/class/hwmon/hwmon10/temp1_input"
            steps = [f'echo 60000 > "{core}"; FAN_NOW={n * 2} fan_tick performance' for n in range(8)]
            steps += [f': > "{core}"; FAN_NOW=16 fan_tick performance',
                      f'echo 96000 > "{core}"; FAN_NOW=18 fan_tick performance; echo "AT $(cat "{curve}/pwm1_auto_point1_pwm")"']
            out, _ = fan_tick(root, curve, steps, extra='FAN_DOWN_HOLD_S=0\ngpu_smi_temp() { echo "40, 5"; }')
            self.assertEqual([l for l in out.splitlines() if l.startswith("AT")], ["AT 224"], out)

    # --- emergency step -------------------------------------------------------------------

    CAP6100 = {"cap_rpm": {"cpu": 6100, "gpu": 6100, "mid": 6100}}
    CAP6000 = {"cap_rpm": {"cpu": 6000, "gpu": 6000, "mid": 6000}}

    def emergency(self, root, series, **kw):
        return self.idle_run(root, series, caps=kw.pop("caps", self.CAP6100), pwms=LOW_TOP, **kw)

    def test_emergency_after_6_s_at_99_overrides_the_cap(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 100)] * 4)
            # 0, 2, 4 s: 6 s not reached yet (the curve tops out at 200, under the 210 cap);
            # at 6 s every fan goes to 255 although the cap is 6100 rpm
            # (the boost tier, 97 C for 6 s, is reached on the same tick and loses to 255)
            self.assertEqual(at(out), ["200", "200", "200", "255"], out)
            self.assertEqual(self.fans(curve), [255, 255, 255], out)
            self.assertEqual(out.count("Emergency fan step on"), 1, out)
            self.assertNotIn("interlock: each fan raised", out)           # the slow-fan check never tripped

    def test_emergency_thresholds(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 98)] * 8)
            self.assertNotIn("Emergency", out)                            # 98 C is boost territory, never 255
            self.assertNotIn("255", at(out), out)
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 99)] * 4)
            self.assertEqual(at(out)[-1], "255", out)                     # exactly 99 C does

    def test_emergency_counts_any_fans_own_sensor(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 60)] * 4, gpu="99, 5")   # only the dGPU is hot
            self.assertEqual(self.fans(curve), [255, 255, 255], out)

    def test_gpu_lost_after_a_calm_history_goes_to_the_top_at_once(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            curve = tree(root, 6000, 60, gpu="active")
            core = root / "sys/class/hwmon/hwmon10/temp1_input"
            calm = [f'echo 60000 > "{core}"; FAN_NOW={n * 2} fan_tick performance' for n in range(8)]
            lost = [f'gpu_smi_temp() {{ echo ERR; }}; FAN_NOW=16 fan_tick performance; echo "AT $(cat "{curve}/pwm2_auto_point1_pwm")"',
                    f'gpu_smi_temp() {{ echo "40, 5"; }}; FAN_NOW=18 fan_tick performance; echo "AT $(cat "{curve}/pwm2_auto_point1_pwm")"']
            out, _ = fan_tick(root, curve, calm + lost, extra='FAN_DOWN_HOLD_S=0\ngpu_smi_temp() { echo "40, 5"; }')
            # the dGPU unreadable (100 C stand-in) is not averaged with 60 C: top of the curve (240) on that tick;
            # back to a fresh window one tick later (40 C -> 50)
            self.assertEqual([l for l in out.splitlines() if l.startswith("AT")], ["AT 240", "AT 50"], out)

    def test_unreadable_gpu_is_not_an_emergency(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 60)] * 8, gpu="ERR")   # reported as 100 C
            self.assertIn("GPU temperature unreadable", out)
            self.assertNotIn("Emergency", out)
            self.assertEqual(self.fans(curve)[0], 70, out)                # cpu fan still follows the CPU (60 C)

    def test_emergency_uses_the_median_of_three(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.emergency(Path(d), [(60, 60)] * 3 + [(60, 99), (60, 60)] * 5)
            self.assertNotIn("Emergency", out)                            # isolated hot readings
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(60, 60)] * 3 + [(60, 99), (60, 99), (60, 60)] * 3)
            self.assertIn("Emergency fan step on", out)                   # 2 of 3 hot: the median stays hot
            self.assertEqual(self.fans(curve), [255, 255, 255], out)

    def test_emergency_releases_only_below_98(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.emergency(Path(d), [(60, 100)] * 4 + [(60, 98)] * 12 + [(60, 97)] * 4)
            # latched at 6 s; the median is 100, then 98 for 12 ticks (not below 98: still latched, even
            # past the 20 s minimum) and 97 from the 2nd of the last ticks (t = 34 s)
            self.assertEqual(at(out)[3:17], ["255"] * 14, out)
            self.assertNotEqual(at(out)[17], "255", out)
            self.assertEqual((out.count("Emergency fan step on"), out.count("Emergency fan step off")), (1, 1), out)

    def test_emergency_stays_at_least_20_s(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.emergency(Path(d), [(60, 100)] * 4 + [(60, 90)] * 12)
            # on at t = 6 s; the median is under 98 from t = 10 s but the step lasts until t = 26 s
            self.assertEqual(at(out)[3:13], ["255"] * 10, out)
            self.assertNotEqual(at(out)[13], "255", out)

    def test_emergency_release_skips_the_down_hold(self):
        with tempfile.TemporaryDirectory() as d:
            # 97 keeps the boost tier on, so only the emergency release can skip the down hold
            out, _ = self.emergency(Path(d), [(60, 100)] * 4 + [(60, 97)] * 12, hold=True)
            # on at t = 6 s, off at t = 26 s: the boost pwm at once, not 255 held for 12 s more
            self.assertEqual(at(out)[12], "255", out)
            self.assertNotEqual(at(out)[13], "255", out)

    def test_emergency_drops_to_boost_then_to_the_curve(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.emergency(Path(d), [(60, 100)] * 4 + [(60, 97)] * 16 + [(60, 95)] * 4,
                                    caps=self.CAP6000)
            # 255 until t = 24 s; at t = 26 s the median 97 is under 98 and the step is old enough:
            # boost (cpu pwm for 6500 rpm) while the median stays at 96 or more; the curve from t = 42 s
            self.assertEqual(at(out)[3:13], ["255"] * 10, out)
            self.assertEqual(at(out)[13:21], ["226"] * 8, out)
            self.assertEqual(at(out)[21:], ["200"] * 3, out)
            self.assertEqual((out.count("Emergency fan step off"), out.count("Boost fan step off")), (1, 1), out)

    def test_emergency_beats_the_idle_cap_and_the_down_hold(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.emergency(Path(d), [(10, 85)] * 8 + [(10, 100)] * 6, hold=True)
            self.assertIn("Idle fan cap on", out)                         # the idle cap was in force
            self.assertEqual(self.fans(curve), [255, 255, 255], out)
            self.assertEqual(at(out)[-1], "255", out)

    # --- boost step (owner policy 2026-12-05: 94-96 C in a game is normal, 97 C and more gets 6500 rpm) ---

    BOOST_PWMS = [226, 225, 201]   # cap_to_pwm(6500) on CALIB: cpu 210 + 25 * 402.5 / 600, gpu 210 + 25 * 302.5 / 500, mid 180 + 30 * 502.5 / 700
    BELOW_BOOST = "50 70 100 130 160 170 180 180"   # a curve under every fan's boost pwm

    def boost(self, root, series, caps=None, pwms=BELOW_BOOST, **kw):
        return self.idle_run(root, [s if isinstance(s, tuple) else (60, s) for s in series],
                             caps=self.CAP6000 if caps is None else caps, pwms=pwms, **kw)

    def test_game_trace_spike_to_97_boosts_then_returns_to_the_curve(self):
        # CPU 95 C in a game, 8 s at 97 C, then 95 C for 60 s: the boost leaves again, never 255
        for hold in (False, True):
            with tempfile.TemporaryDirectory() as d:
                out, curve = self.boost(Path(d), [95] * 3 + [97] * 5 + [95] * 31, pwms=LOW_TOP, hold=hold)
                got = at(out)
                self.assertEqual(out.count("Boost fan step on"), 1, out)
                self.assertEqual(out.count("Boost fan step off"), 1, out)
                self.assertNotIn("Emergency", out)
                self.assertNotIn("255", got, out)
                # 97 C medians from t = 8 s: the 6 s hold ends at t = 14 s; the median is back under 96 C
                # at t = 18 s, the step ends at the 20 s minimum (t = 34 s)
                self.assertEqual(got[:7], ["200"] * 7, out)
                self.assertEqual(got[7:17], ["226"] * 10, out)
                self.assertEqual(got[17:], ["200"] * 22, out)             # straight back to the curve (cap 6000)
                self.assertEqual(self.fans(curve), [200, 200, 200], out)

    def test_boost_after_6_s_at_97_raises_every_fan_to_its_6500_rpm_pwm(self):
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.boost(Path(d), [98] * 4)
            self.assertEqual(at(out), ["180"] * 3 + ["226"], out)       # 6 s not reached at 0, 2, 4 s
            self.assertEqual(self.fans(curve), self.BOOST_PWMS, out)    # each fan through its own calibration
            self.assertEqual((out.count("Boost fan step on"), out.count("Emergency")), (1, 0), out)

    def test_boost_thresholds(self):
        for sub, temp, boosted in (("96", 96, False), ("97", 97, True)):
            with tempfile.TemporaryDirectory() as d:
                out, _ = self.boost(Path(d), [temp] * 8)
                self.assertEqual("Boost fan step on" in out, boosted, f"{sub}: {out}")

    def test_boost_hold_is_6_s_of_the_median(self):
        # three readings at 97 C: the median is hot for 4 s only; four readings: 6 s
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [95] * 3 + [97] * 3 + [95] * 6)
            self.assertNotIn("Boost fan step on", out)
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [95] * 3 + [97] * 4 + [95] * 6)
            self.assertEqual(at(out)[6], "180", out)
            self.assertEqual(at(out)[7], "226", out)
            self.assertEqual(out.count("Boost fan step on"), 1, out)

    def test_a_single_hot_reading_triggers_neither_tier(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [95] * 3 + [105, 95, 95] * 6)
            self.assertNotIn("Boost", out)
            self.assertNotIn("Emergency", out)
            self.assertEqual(set(at(out)), {"180"}, out)

    def test_boost_stays_at_least_20_s_and_leaves_at_20(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [98] * 4 + [90] * 12)
            # on at t = 6 s, the median is under 96 from t = 10 s, off at t = 26 s
            self.assertEqual(at(out)[3:13], ["226"] * 10, out)
            self.assertEqual(at(out)[13:], ["170"] * 3, out)           # the curve at the 90 C mean

    def test_boost_releases_only_below_96(self):
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [98] * 4 + [96] * 14 + [95] * 3)
            self.assertEqual(at(out)[3:19], ["226"] * 16, out)           # 96 C is not under 96, 20 s long gone
            self.assertEqual(at(out)[19:], ["180"] * 2, out)            # the median is 95 at t = 38 s

    def test_boost_never_lowers_a_higher_curve_value_or_a_cap_over_6500(self):
        top = "50 70 100 130 160 190 240 240"
        with tempfile.TemporaryDirectory() as d:
            out, curve = self.boost(Path(d), [98] * 4, caps={"cap_rpm": {"cpu": 7000, "gpu": 7000, "mid": 7000}}, pwms=top)
            self.assertIn("Boost fan step on", out)
            self.assertEqual(self.fans(curve), [240, 240, 240], out)    # 240 is above every boost pwm

    def test_boost_overrides_the_profile_cap_and_the_global_cap(self):
        # the cap computes pwm 140 at 4800 rpm; the boost still goes to the 6500 rpm pwm
        low = {"cap_rpm": {"cpu": 4800, "gpu": 4800, "mid": 4800}}
        for caps in (low, {"profiles": {"performance": low}}):
            with tempfile.TemporaryDirectory() as d:
                out, curve = self.boost(Path(d), [98] * 4, caps=caps)
                self.assertEqual(self.fans(curve), self.BOOST_PWMS, out)

    def test_boost_pwm_helper_ignores_every_cap_and_falls_back_to_the_max_rpm_estimate(self):
        def run(js):
            with tempfile.TemporaryDirectory() as d:
                f = Path(d) / "c.json"
                f.write_text(json.dumps(js))
                return [subprocess.run(["bash", "-c", f'source "{SCRIPT}"; cap_pwm_for performance {fan} "{f}" boost'],
                                       capture_output=True, text=True, stdin=subprocess.DEVNULL,
                                       cwd=tempfile.gettempdir()).stdout.strip() for fan in (1, 2, 3)]
        self.assertEqual(run({"calibration": CALIB, "cap_rpm": {"cpu": 4000}}), ["226", "225", "201"])
        self.assertEqual(run({"calibration": CALIB, "gaming_cap_rpm": 4000}), ["226", "225", "201"])
        # no calibration: int(6500 * 0.985 * 255 / max_rpm) with the factory estimates 7000, 6900, 7500
        self.assertEqual(run({}), ["233", "236", "217"])
        # a calibration that tops out under 6500 rpm: full speed
        self.assertEqual(run({"calibration": {"cpu": [[90, 3000], [255, 6000]]}})[0], "255")

    def test_boost_pwm_is_loaded_per_fan_with_the_curves(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            tree(root, 6000, 60)
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; CURVE_HWMON="{root}/sys/class/hwmon/hwmon7"; '
                                f'find_curves_json() {{ echo "{root}/fan-curves.json"; }}; load_fan_curves performance 0; '
                                'echo "${FC_BOOST_PWM[1]} ${FC_BOOST_PWM[2]} ${FC_BOOST_PWM[3]}"'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL, cwd=tempfile.gettempdir(),
                               env={**os.environ, "ROG_SYSFS_ROOT": str(root)})
            self.assertEqual(r.stdout.split(), ["226", "225", "201"], r.stderr)

    def test_a_tier_release_skips_the_down_hold(self):
        # with the 12 s down hold on, the release tick writes the curve at once (the tier already lasted 20 s)
        with tempfile.TemporaryDirectory() as d:
            out, _ = self.boost(Path(d), [98] * 4 + [90] * 12, hold=True)
            self.assertEqual(at(out)[12:14], ["226", "170"], out)

    def test_tier_hold_and_minimum_are_exact_on_1_s_ticks(self):
        # the loop runs every 2 s; 1 s ticks make the 6 s hold and the 20 s minimum observable to the second
        extra = ('FAN_DOWN_HOLD_S=0\ncurve_for() { echo "50 60 70 80 85 90 95 100|50 70 100 130 160 170 180 180"; }')
        for hot, step, on_value in ((98, "Boost", "226"), (100, "Emergency", "255")):
            with tempfile.TemporaryDirectory() as d:
                root = Path(d)
                curve = tree(root, 6000, 60)
                steps = [(t, hot) for t in range(0, 7)] + [(t, 90) for t in range(7, 28)]
                out, _ = fan_tick(root, curve, steps, extra=extra)
                got = at(out)
                self.assertEqual(got[:6], ["180"] * 6, f"{step}: {out}")           # t = 5 s: the hold is not over
                self.assertEqual(got[6:26], [on_value] * 20, f"{step}: {out}")     # on at 6 s, still on at 25 s
                self.assertEqual(got[26], "170", f"{step}: {out}")                 # off at 26 s: the curve at 90 C

    def test_a_profile_change_or_a_lost_cpu_sensor_resets_both_tiers(self):
        # the profile change re-arms the 6 s holds at once (still 100 C); the lost sensor leaves nothing armed
        for sub, lost, after in (("profile change", 'FAN_NOW=%d fan_tick balanced', "STATE 0 0 [10] [10]"),
                                 ("cpu sensor lost", None, "STATE 0 0 [] []")):
            with tempfile.TemporaryDirectory() as d:
                root = Path(d)
                curve = tree(root, 6000, 60)
                core = root / "sys/class/hwmon/hwmon10/temp1_input"
                hot = [f'echo 100000 > "{core}"; FAN_NOW={t} fan_tick performance' for t in range(0, 9, 2)]
                state = 'echo "STATE $FC_EMERGENCY $FC_BOOST [$FC_EMERGENCY_SINCE] [$FC_BOOST_SINCE]"'
                if lost:
                    change = [f'echo 100000 > "{core}"; ' + lost % 10]
                else:
                    change = [f': > "{core}"; FAN_NOW=10 fan_tick performance']
                steps = hot + [state] + change + [state]
                out, _ = fan_tick(root, curve, steps, extra="FAN_DOWN_HOLD_S=0")
                states = [line for line in out.splitlines() if line.startswith("STATE")]
                self.assertEqual(states, ["STATE 1 1 [0] [0]", after], f"{sub}: {out}")
                self.assertEqual((out.count("Emergency fan step on"), out.count("Boost fan step on")), (1, 1), out)

    def test_boost_and_cap_digits_from_json_are_bounded_and_bools_rejected(self):
        def run(js, mode):
            with tempfile.TemporaryDirectory() as d:
                f = Path(d) / "c.json"
                f.write_text(js)
                return subprocess.run(["bash", "-c", f'source "{SCRIPT}"; cap_pwm_for performance 1 "{f}" {mode}'],
                                      capture_output=True, text=True, stdin=subprocess.DEVNULL,
                                      cwd=tempfile.gettempdir()).stdout.strip()
        for js in ('{"cap_rpm": {"cpu": true}}', '{"profiles": {"performance": {"cap_rpm": {"cpu": true}}}}',
                   '{"cap_rpm": {"cpu": false}}', '{"cap_rpm": {"cpu": 1e30}}', '{"cap_rpm": {"cpu": 123456}}'):
            for mode in ("cap", "caprpm"):
                self.assertEqual(run(js, mode), "", f"{js} {mode}")
        self.assertEqual(run('{"cap_rpm": {"cpu": 99999}}', "caprpm"), "99999")      # five digits are fine
        self.assertEqual(run('{"cap_rpm": {"cpu": 6000}}', "caprpm"), "6000")


class SetCurveRetry(unittest.TestCase):
    def test_enable_is_retried_once(self):
        # EINVAL del primer enable (asusd escribiendo a la vez): un reintento y sigue
        with tempfile.TemporaryDirectory() as d:
            hw = Path(d)
            r = subprocess.run(["bash", "-c", f'''
source "{SCRIPT}"; CURVE_RETRY_S=0; n=0
printf() {{ if [[ "$1" == '1\\n' && $((n++)) -eq 0 ]]; then return 1; fi; builtin printf "$@"; }}
set_curve "{hw}" 1 "50 60 68 75 82 88 92 96" "20 36 56 82 112 143 168 184" && echo OK n=$n'''],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            self.assertIn("OK n=2", r.stdout, r.stderr)
            self.assertEqual((hw / "pwm1_enable").read_text(), "1\n")
            self.assertEqual((hw / "pwm1_auto_point8_pwm").read_text(), "184\n")


class PowerLimitRetry(unittest.TestCase):
    """Límites de potencia: EBUSY tras cambiar de perfil -> reintentar en las vueltas siguientes."""

    def run_steps(self, fail_first: int, steps: int, target="performance", retry_s=0, step_s=0):
        with tempfile.TemporaryDirectory() as d:
            fake = Path(d) / "rog-py.sh"
            cnt = Path(d) / "n"
            cnt.write_text("0")
            fake.write_text(f'#!/bin/bash\nn=$(( $(cat {cnt}) + 1 )); echo $n > {cnt}\n'
                            f'(( n > {fail_first} )) || {{ echo "Device or resource busy" >&2; exit 1; }}\n')
            fake.chmod(0o755)
            calls = "".join(f'POWER_NOW={1000 + i * step_s} sync_power {target}; echo "last=${{LAST_POWER_PROFILE:-}}";\n'
                            for i in range(steps))
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; ROG_PY="{fake}"; POWER_RETRY_S={retry_s}\n{calls}'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            return r.stdout.split(), r.stderr, int(cnt.read_text())

    def test_busy_then_ok_is_retried(self):
        last, err, tries = self.run_steps(fail_first=2, steps=4)
        self.assertEqual(last, ["last=", "last=", "last=performance", "last=performance"])
        self.assertEqual(tries, 3)                      # no reintenta tras el éxito
        self.assertIn("Applied performance power limits", err)

    def test_retries_keep_30_s_spacing_on_the_2_s_loop(self):
        last, _, tries = self.run_steps(fail_first=99, steps=16, retry_s=30, step_s=2)
        self.assertEqual(tries, 2)                      # at 0 s and 30 s, not every 2 s

    def test_gives_up_after_five(self):
        last, err, tries = self.run_steps(fail_first=99, steps=7)
        self.assertEqual(tries, 5)
        self.assertIn("Giving up", err)
        self.assertEqual(last[-1], "last=performance")


class CurvesMatch(unittest.TestCase):
    def check(self, temps, pwms):
        with tempfile.TemporaryDirectory() as d:
            curve = tree(Path(d), 3000, 60)
            r = subprocess.run(["bash", "-c", f'source "{SCRIPT}"; curves_match "{curve}" 1 '
                                f'"{" ".join(map(str, temps))}" "{" ".join(map(str, pwms))}" && echo SAME'],
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            return "SAME" in r.stdout

    def test_all_points_are_compared(self):
        t, p = PERF
        self.assertTrue(self.check(t, p))
        self.assertTrue(self.check(t, [v + 1 for v in p]))           # redondeo del driver
        self.assertFalse(self.check([50] + t[1:], p))                 # cambia solo el punto 1
        self.assertFalse(self.check(t, [p[0] + 20] + p[1:]))
