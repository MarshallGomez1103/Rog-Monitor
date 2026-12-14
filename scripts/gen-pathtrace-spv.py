#!/usr/bin/env python3
"""Compile src/rog_monitor/native/pathtrace.comp to SPIR-V and embed it in vk_pathtrace.c.

Needs glslangValidator (package glslang-tools / glslang). The SPIR-V is kept in the C file so
that building the GPU stress on a user's machine needs only a C compiler, never a shader
compiler. tests/test_vk_pathtrace.py checks that the embedded words match the shader source.

    python3 scripts/gen-pathtrace-spv.py           rewrite the C file
    python3 scripts/gen-pathtrace-spv.py --check   exit 1 when the C file is out of date
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NATIVE = ROOT / "src" / "rog_monitor" / "native"
SHADER = NATIVE / "pathtrace.comp"
C_FILE = NATIVE / "vk_pathtrace.c"
BEGIN = "/* BEGIN GENERATED SPIR-V (scripts/gen-pathtrace-spv.py from pathtrace.comp) */"
END = "/* END GENERATED SPIR-V */"


def compile_words(glslang: str) -> list[int]:
    with tempfile.TemporaryDirectory(prefix="rog-spv-") as tmp:
        out = Path(tmp) / "pathtrace.spv"
        subprocess.run([glslang, "-V", "--target-env", "vulkan1.0", "-o", str(out), str(SHADER)],
                       check=True, stdout=subprocess.DEVNULL)
        data = out.read_bytes()
    if len(data) % 4:
        raise SystemExit("SPIR-V size is not a multiple of 4")
    return [int.from_bytes(data[i:i + 4], "little") for i in range(0, len(data), 4)]


def block(words: list[int]) -> str:
    lines = [BEGIN, "static const uint32_t PATHTRACE_SPV[] = {"]
    for i in range(0, len(words), 8):
        lines.append("    " + ", ".join(f"0x{w:08x}u" for w in words[i:i + 8]) + ",")
    lines.append("};")
    lines.append(END)
    return "\n".join(lines)


def render(text: str, words: list[int]) -> str:
    start = text.index(BEGIN)
    stop = text.index(END) + len(END)
    return text[:start] + block(words) + text[stop:]


def main(argv: list[str]) -> int:
    glslang = shutil.which("glslangValidator")
    if not glslang:
        print("glslangValidator not found (install glslang-tools)", file=sys.stderr)
        return 2
    text = C_FILE.read_text()
    new = render(text, compile_words(glslang))
    if "--check" in argv:
        if new != text:
            print("vk_pathtrace.c: embedded SPIR-V is out of date; run scripts/gen-pathtrace-spv.py")
            return 1
        return 0
    if new != text:
        C_FILE.write_text(new)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
