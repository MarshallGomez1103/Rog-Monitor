"""Game FPS via MangoHud CSV logs (best effort, no injection of our own).

Only something running inside the game (MangoHud) can know its real FPS.
When MangoHud logging is enabled with an `output_folder`, it appends one CSV
row per `log_interval` while the game runs. We tail the freshest CSV and
report its last fps value; if no log was touched recently, fps is None and
the overlay hides the row. `read_fps_low1` derives the "1% low" from the
`frametime` column of the same log (see its docstring for the definition).
"""

from __future__ import annotations

import math
import os
import time
from pathlib import Path

MANGOHUD_CONF = Path.home() / ".config" / "MangoHud" / "MangoHud.conf"
# Folder the app offers to configure for MangoHud logging.
DEFAULT_LOG_DIR = Path.home() / ".local" / "share" / "rog-monitor" / "mangohud-logs"
FRESH_SECONDS = 5.0
_TAIL_BYTES = 4096

# 1% low: ventana reciente acotada (ver read_fps_low1).
LOW1_WINDOW_S = 10.0     # ventana objetivo
LOW1_MAX_SPAN_S = 60.0   # nunca más atrás que esto, aunque falten filas
LOW1_MIN_ROWS = 100      # con menos filas el «1 %» no significa nada -> None
LOW1_TTL_S = 2.0         # a lo sumo un glob + una lectura cada 2 s
_LOW1_TAIL_BYTES = 32768
_low1_cache: dict = {}


def _configured_log_dir() -> Path | None:
    try:
        for raw in MANGOHUD_CONF.read_text().splitlines():
            line = raw.strip()
            if line.startswith("output_folder="):
                value = line.split("=", 1)[1].strip()
                if value:
                    return Path(os.path.expanduser(value))
    except OSError:
        pass
    return None


def _freshest_csv(folder: Path) -> Path | None:
    try:
        candidates = [
            (path.stat().st_mtime, path)
            for path in folder.glob("*.csv")
        ]
    except OSError:
        return None
    if not candidates:
        return None
    mtime, path = max(candidates)
    if time.time() - mtime > FRESH_SECONDS:
        return None
    return path


def _last_fps(path: Path) -> float | None:
    """fps from the last data row; MangoHud puts the column header (`fps,
    frametime,...`) some lines into the file, after a system-info preamble.

    One binary read of head and tail. A tail that starts mid-row or a last row
    without its trailing newline may be cut inside a number ("6" of "60.5"),
    so those partial lines are dropped; nan/inf/negative values are never
    reported.
    """
    try:
        with open(path, "rb") as fh:
            head = fh.read(2048).decode("utf-8", "replace")
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            start = max(0, size - _TAIL_BYTES)
            fh.seek(start)
            tail = fh.read().decode("utf-8", "replace")
    except OSError:
        return None

    fps_col = None
    for line in head.splitlines():
        cells = [c.strip().lower() for c in line.split(",")]
        if "fps" in cells:
            fps_col = cells.index("fps")
            break
    if fps_col is None:
        return None

    lines = tail.split("\n")
    if not tail.endswith("\n"):
        lines.pop()  # last row is still being written / truncated
    if start > 0 and lines:
        lines.pop(0)  # tail begins mid-row

    for line in reversed(lines):
        cells = line.split(",")
        if len(cells) <= fps_col:
            continue
        try:
            value = float(cells[fps_col])
        except ValueError:
            continue  # header or partial row
        if not math.isfinite(value) or value < 0:
            continue
        return round(value, 1)
    return None


def _low1_from_csv(path: Path) -> float | None:
    """1% low (FPS) from the recent `frametime` rows of one MangoHud CSV.

    Definition: 1000 / mean of the slowest 1 % of the frametimes (ms) in the
    window, with at least one row (k = max(1, n // 100)). The window is the
    last LOW1_WINDOW_S seconds of rows by the `elapsed` column (ns since the
    log started) when present, extended backwards until LOW1_MIN_ROWS rows but
    never past LOW1_MAX_SPAN_S; without `elapsed`, the last LOW1_MIN_ROWS rows.
    Fewer than LOW1_MIN_ROWS usable rows -> None (no invented number).

    Approximation: MangoHud writes one row per `log_interval` (its default is
    100 ms; the FPS logging ROG Monitor configures uses 500 ms), and a row's
    frametime is a sample for that interval, not every frame, so a single
    hitch between two rows can be diluted or missed. Unless log_interval=0
    (one row per frame) this approximates the per-frame 1% low that frame
    capture tools report; a long hitch still shows.

    One bounded binary read (head + last 32 KiB): at very short intervals the
    window is whatever rows fit in the tail. Partial lines, nan/inf and
    non-positive frametimes are dropped like in `_last_fps`.
    """
    try:
        with open(path, "rb") as fh:
            head = fh.read(2048).decode("utf-8", "replace")
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            start = max(0, size - _LOW1_TAIL_BYTES)
            fh.seek(start)
            tail = fh.read().decode("utf-8", "replace")
    except OSError:
        return None

    header = None
    for line in head.splitlines():
        cells = [c.strip().lower() for c in line.split(",")]
        if "frametime" in cells:
            header = cells
            break
    if header is None:
        return None
    ft_col = header.index("frametime")
    el_col = header.index("elapsed") if "elapsed" in header else None

    lines = tail.split("\n")
    if not tail.endswith("\n"):
        lines.pop()  # última fila a medio escribir
    if start > 0:
        if lines:
            lines.pop(0)  # el tail empieza a mitad de fila
    else:
        # archivo entero en el tail: solo cuentan las filas tras la cabecera
        # (el preámbulo de sistema puede tener números en esa columna)
        for i, line in enumerate(lines):
            if [c.strip().lower() for c in line.split(",")] == header:
                lines = lines[i + 1:]
                break

    samples: list[tuple[float | None, float]] = []
    for line in lines:
        cells = line.split(",")
        if len(cells) <= ft_col:
            continue
        try:
            ft = float(cells[ft_col])
        except ValueError:
            continue
        if not math.isfinite(ft) or ft <= 0:
            continue
        t = None
        if el_col is not None and len(cells) > el_col:
            try:
                t = float(cells[el_col])
            except ValueError:
                t = None
            if t is not None and not math.isfinite(t):
                t = None
        samples.append((t, ft))

    if samples and all(t is not None for t, _ in samples):
        last = samples[-1][0]
        window: list[float] = []
        for t, ft in reversed(samples):
            age = (last - t) / 1e9
            if age < 0 or age > LOW1_MAX_SPAN_S:
                break  # fuera de orden o demasiado viejo
            if age > LOW1_WINDOW_S and len(window) >= LOW1_MIN_ROWS:
                break
            window.append(ft)
    else:
        window = [ft for _, ft in samples[-LOW1_MIN_ROWS:]]

    if len(window) < LOW1_MIN_ROWS:
        return None
    window.sort(reverse=True)
    worst = window[:max(1, len(window) // 100)]
    return round(1000.0 / (sum(worst) / len(worst)), 1)


def read_fps_low1() -> float | None:
    """1% low of the freshest MangoHud log, cached for LOW1_TTL_S (one glob and
    one 32 KiB read at most every 2 s, never per tick). None without a fresh
    log, without a `frametime` column or with too few rows."""
    now = time.monotonic()
    if _low1_cache and now - _low1_cache["at"] < LOW1_TTL_S:
        return _low1_cache["value"]
    folder = _configured_log_dir() or DEFAULT_LOG_DIR
    csv = _freshest_csv(folder)
    value = None if csv is None else _low1_from_csv(csv)
    _low1_cache.update(at=now, value=value)
    return value


def read_fps() -> float | None:
    folder = _configured_log_dir() or DEFAULT_LOG_DIR
    csv = _freshest_csv(folder)
    if csv is None:
        return None
    return _last_fps(csv)


if __name__ == "__main__":
    print(read_fps(), read_fps_low1())
