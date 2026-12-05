"""Terminal time-series chart: fixed-scale block rendering, time resampling, span text."""

BLOCKS = " ▁▂▃▄▅▆▇█"
GAP = "·"  # column without data (None): marker on the bottom row, not a fake 0


def render(values: list[float | None], width: int, height: int, lo: float, hi: float) -> list[str]:
    """Render values as `height` rows of block characters, newest at right, on the fixed
    scale lo..hi (values outside are clamped). None = gap: GAP marker on the bottom row."""
    data = values[-width:]
    pad = width - len(data)
    levels = height * 8
    span = (hi - lo) or 1.0
    scaled = [None if v is None else
              max(1, round((min(max(v, lo), hi) - lo) / span * (levels - 1)) + 1)
              for v in data]
    rows = []
    for row in range(height - 1, -1, -1):
        base = row * 8
        line = " " * pad
        for s in scaled:
            if s is None:
                line += GAP if row == 0 else " "
                continue
            line += BLOCKS[min(max(s - base, 0), 8)]
        rows.append(line)
    return rows


def resample(samples: list[tuple[float, float | None]], now: float,
             width: int) -> list[float | None]:
    """Time-bucket mean of (t, value) samples over [first sample, now] into `width` columns.
    A bucket holding only None stays a gap; a bucket with no sample repeats the previous one.
    shortcut: sample-and-hold when there are fewer samples than columns (no interpolation),
    upgrade only if a sparse history needs to look smoother."""
    if len(samples) < 2:  # render() pads the left with blanks
        return [v for _, v in samples]
    t0 = samples[0][0]
    span = max(now - t0, 1e-9)
    buckets = [[] for _ in range(width)]
    for t, v in samples:
        buckets[min(max(int((t - t0) / span * width), 0), width - 1)].append(v)
    out, prev = [], None
    for bucket in buckets:
        if bucket:
            nums = [v for v in bucket if v is not None]
            prev = sum(nums) / len(nums) if nums else None
        out.append(prev)
    return out


def span_text(seconds: float) -> str:
    """Left end of the time axis: '-40 s' or '-6 min'; '' when there is no span to show."""
    if seconds < 1:
        return ""
    return f"-{round(seconds / 60)} min" if seconds >= 60 else f"-{round(seconds)} s"
