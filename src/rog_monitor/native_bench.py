"""Native vector kernel for the CPU split benchmark (honest AVX measurement).

Python cannot issue AVX instructions, so the split benchmark builds one small C file
(``native/vec_fma.c``) with the system C compiler the first time it is needed and keeps the
program in the user's cache. Each kernel asks for its own instruction set (no ``-march``)
and the program checks the CPU before running one, so the same build works on any x86-64.

Nothing here needs root, nothing is downloaded and the compiler only ever sees that file.
Without a C compiler, or on a CPU that is not x86, the benchmark says so instead of
guessing."""

from __future__ import annotations

import hashlib
import os
import platform
import shutil
import subprocess
import tempfile
from importlib import resources
from pathlib import Path

SOURCE_NAME = "vec_fma.c"
MODES = ("scalar", "avx2", "avx512")
COMPILERS = ("cc", "gcc", "clang")
BUILD_TIMEOUT_S = 60
PROBE_TIMEOUT_S = 5
X86 = {"x86_64", "amd64", "i386", "i486", "i586", "i686", "x86"}


def is_x86(machine: str | None = None) -> bool:
    return (machine if machine is not None else platform.machine()).lower() in X86


def source_bytes() -> bytes | None:
    """The C source, also from inside the portable .pyz."""
    try:
        return resources.files(__package__).joinpath("native", SOURCE_NAME).read_bytes()
    except (OSError, ModuleNotFoundError, AttributeError):
        return None


def find_compiler(which=shutil.which) -> str | None:
    for name in COMPILERS:
        path = which(name)
        if path:
            return path
    return None


def cache_dir(env=None) -> Path:
    env = os.environ if env is None else env
    base = env.get("XDG_CACHE_HOME") or os.path.join(os.path.expanduser("~"), ".cache")
    return Path(base) / "rog-monitor" / "native"


def binary_path(src: bytes, compiler: str, env=None) -> Path:
    """One program per source + compiler: a new version of the file builds again."""
    tag = hashlib.sha256(src + b"\0" + os.path.basename(compiler).encode()).hexdigest()[:12]
    return cache_dir(env) / f"vec_fma-{tag}"


def build(env=None, which=shutil.which, run=subprocess.run, machine: str | None = None) -> tuple[str | None, str | None, str | None]:
    """(program, compiler name, None) or (None, compiler name or None, reason)."""
    if not is_x86(machine):
        return None, None, "not_x86"
    src = source_bytes()
    if src is None:
        return None, None, "source_missing"
    cc = find_compiler(which)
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
            tmp_bin = os.path.join(tmp, "vec_fma")
            res = run([cc, "-O2", "-std=c11", "-o", tmp_bin, c_file], stdin=subprocess.DEVNULL,
                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=BUILD_TIMEOUT_S, check=False)
            if res.returncode != 0 or not os.path.isfile(tmp_bin):
                return None, name, "build_failed"
            staged = out.with_name(out.name + f".{os.getpid()}.tmp")
            shutil.copyfile(tmp_bin, staged)
            os.chmod(staged, 0o700)
            os.replace(staged, out)   # atomic: two benchmarks at once never see half a file
    except (OSError, subprocess.SubprocessError):
        return None, name, "build_failed"
    return str(out), name, None


def probe(program: str, run=subprocess.run) -> list[str]:
    """Modes this CPU can run, as the program reports them."""
    try:
        res = run([program, "probe"], stdin=subprocess.DEVNULL, capture_output=True, text=True,
                  timeout=PROBE_TIMEOUT_S, check=False)
    except (OSError, subprocess.SubprocessError):
        return []
    if res.returncode != 0:
        return []
    return [m for m in (res.stdout or "").split() if m in MODES]


def prepare(**kw) -> dict:
    """{"program", "modes", "compiler"} ready to run, or {"program": None, "reason", ...}."""
    program, compiler, reason = build(**{k: v for k, v in kw.items() if k in ("env", "which", "run", "machine")})
    if not program:
        return {"program": None, "modes": [], "compiler": compiler, "reason": reason}
    modes = probe(program, kw.get("run", subprocess.run))
    if not modes:
        return {"program": None, "modes": [], "compiler": compiler, "reason": "probe_failed"}
    return {"program": program, "modes": modes, "compiler": compiler, "reason": None}
