"""GPU stress by path tracing on Vulkan compute (``native/vk_pathtrace.c``).

The GPU benchmark used to run demos (glmark2, vkmark, vkcube, glxgears) that load the GPU but
measure nothing. This module builds a small path tracer with the system C compiler the first
time it is needed and keeps it in the user's cache, next to the AVX kernel. It renders a fixed
scene of about 40 000 triangles at 1920 x 1080, four diffuse bounces per path, and counts the
camera paths it finishes, so the run has a real throughput (paths per second) that can drop
when the GPU throttles.

The BVH is built on the CPU and walked in software inside a compute shader: it runs on any
Vulkan 1.0 GPU (NVIDIA, AMD, Intel) and never needs ray-tracing cores or extensions. No Vulkan
headers or shader compiler are needed (the SPIR-V is inside the C file and the loader is
opened at run time); only a C compiler and a Vulkan driver. Nothing runs as root and nothing
is downloaded. A software (CPU) Vulkan device is never used for the benchmark.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import subprocess
import tempfile
from importlib import resources
from pathlib import Path

from . import native_bench

SOURCE_NAME = "vk_pathtrace.c"
BUILD_TIMEOUT_S = 90
PROBE_TIMEOUT_S = 15
WIDTH = 1920
HEIGHT = 1080
BOUNCES = 4
SUPPORTED_SYSTEMS = {"Linux"}
REASONS = ("unsupported_os", "source_missing", "no_compiler", "build_failed", "no_vulkan_loader",
           "no_vulkan_instance", "no_vulkan_device", "only_cpu_device", "probe_failed")


def source_bytes() -> bytes | None:
    try:
        return resources.files(__package__).joinpath("native", SOURCE_NAME).read_bytes()
    except (OSError, ModuleNotFoundError, AttributeError):
        return None


def binary_path(src: bytes, compiler: str, env=None) -> Path:
    tag = hashlib.sha256(src + b"\0" + os.path.basename(compiler).encode()).hexdigest()[:12]
    return native_bench.cache_dir(env) / f"vk_pathtrace-{tag}"


def build(env=None, which=shutil.which, run=subprocess.run,
          system: str | None = None) -> tuple[str | None, str | None, str | None]:
    """(program, compiler name, None) or (None, compiler name or None, reason)."""
    if (system or platform.system()) not in SUPPORTED_SYSTEMS:
        return None, None, "unsupported_os"
    src = source_bytes()
    if src is None:
        return None, None, "source_missing"
    cc = native_bench.find_compiler(which)
    if not cc:
        return None, None, "no_compiler"
    name = os.path.basename(cc)
    out = binary_path(src, cc, env)
    if out.is_file() and os.access(out, os.X_OK):
        return str(out), name, None
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="rog-native-") as tmp:
            c_file = os.path.join(tmp, SOURCE_NAME)
            with open(c_file, "wb") as fh:
                fh.write(src)
            tmp_bin = os.path.join(tmp, "vk_pathtrace")
            res = run([cc, "-O2", "-std=c11", "-o", tmp_bin, c_file, "-ldl", "-lm"], stdin=subprocess.DEVNULL,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=BUILD_TIMEOUT_S, check=False)
            if res.returncode != 0 or not os.path.isfile(tmp_bin):
                return None, name, "build_failed"
            staged = out.with_name(out.name + f".{os.getpid()}.tmp")
            shutil.copyfile(tmp_bin, staged)
            os.chmod(staged, 0o700)
            os.replace(staged, out)
    except (OSError, subprocess.SubprocessError):
        return None, name, "build_failed"
    return str(out), name, None


def probe(program: str, run=subprocess.run, allow_cpu: bool = False) -> dict:
    """What the program reports about the Vulkan devices: {"ok", "device", "type", ...}."""
    argv = [program, "probe"] + (["--allow-cpu"] if allow_cpu else [])
    try:
        res = run(argv, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                  timeout=PROBE_TIMEOUT_S, check=False)
    except (OSError, subprocess.SubprocessError):
        return {"ok": False, "reason": "probe_failed"}
    line = (res.stdout or "").strip().splitlines()[:1]
    try:
        info = json.loads(line[0]) if line else None
    except ValueError:
        info = None
    if not isinstance(info, dict):
        return {"ok": False, "reason": "probe_failed"}
    if not info.get("ok"):
        reason = info.get("reason")
        info["reason"] = reason if reason in REASONS else "probe_failed"
    return info


def prepare(**kw) -> dict:
    """{"program", "device", "type", "vendor", "api", "compiler"} or {"program": None, "reason"}."""
    program, compiler, reason = build(**{k: v for k, v in kw.items() if k in ("env", "which", "run", "system")})
    if not program:
        return {"program": None, "compiler": compiler, "reason": reason}
    info = probe(program, kw.get("run", subprocess.run))
    if not info.get("ok"):
        return {"program": None, "compiler": compiler, "reason": info.get("reason") or "probe_failed",
                "devices": info.get("devices") or []}
    return {"program": program, "compiler": compiler, "reason": None, "device": info.get("device"),
            "type": info.get("type"), "vendor": info.get("vendor"), "api": info.get("api"),
            "devices": info.get("devices") or []}


def run_argv(program: str, width: int = WIDTH, height: int = HEIGHT, bounces: int = BOUNCES) -> list[str]:
    """The command for one stress run; the counter file goes last."""
    return [program, "run", "--width", str(width), "--height", str(height), "--bounces", str(bounces)]
