#!/usr/bin/env python3
"""Measure the JSON transport on synthetic data, without hardware collectors.

Run from the repository: PYTHONPATH=src python scripts/measure-telemetry.py --schema 1
Repeat with --schema 2; each process reports its own CPU time and PSS.
"""
import argparse
import json
import time
from pathlib import Path

from rog_monitor.telemetry_protocol import TelemetryEncoder


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--schema', type=int, choices=(1, 2), required=True)
    args = parser.parse_args()
    base = json.loads((Path(__file__).resolve().parents[1] / 'tests/fixtures/snapshot-v1.json').read_text())
    ids = ('cpu_temp', 'gpu_temp', 'cpu_power', 'gpu_power', 'cpu_usage', 'ram_used', 'swap_used', 'gpu_util')
    histories = {name: [None if j % 13 == 0 else float(j % (17 + i)) for j in range(600)] for i, name in enumerate(ids)}
    encoder = TelemetryEncoder('measure')
    size = 0
    started = time.process_time()
    for tick in range(1000):
        for i, values in enumerate(histories.values()):
            values.append(None if tick % 97 == 0 else float((tick + i) % 100))
            del values[:-600]
        base['series'] = histories
        base['ts'] = 1700000000 + tick
        line = json.dumps(base)
        if args.schema == 2:
            line = json.dumps(encoder.encode(json.loads(line)), separators=(',', ':'), allow_nan=False)
        size += len(line.encode()) + 1
    cpu_ms = (time.process_time() - started) * 1000
    pss = None
    try:
        pss = int(next(line.split()[1] for line in Path('/proc/self/smaps_rollup').read_text().splitlines() if line.startswith('Pss:')))
    except (OSError, StopIteration, ValueError):
        pass
    print(json.dumps({'schema': args.schema, 'ticks': 1000, 'series': 8, 'window_points': 600,
                      'bytes_per_tick': size / 1000, 'cpu_ms_per_tick': cpu_ms / 1000, 'pss_kib': pss}))


if __name__ == '__main__':
    main()
