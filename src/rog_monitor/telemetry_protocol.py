"""Opt-in schema-2 transport; schema-1 snapshots remain the data contract."""

import json
import sys
import re

MAX_SERIES = 128
MAX_POINTS = 86400
_SERIES_ID = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")
_RESERVED_IDS = {"__proto__", "constructor", "prototype"}


def _finite_number(value):
    return type(value) in (int, float) and -sys.float_info.max <= value <= sys.float_info.max


class TelemetryEncoder:
    """Encode one stream without reading clocks, sensors or configuration."""

    def __init__(self, stream: str, snapshot_interval: int = 30):
        if not isinstance(stream, str) or not 1 <= len(stream) <= 128:
            raise ValueError("invalid stream")
        if type(snapshot_interval) is not int or not 1 <= snapshot_interval <= 30:
            raise ValueError("invalid snapshot interval")
        self.stream = stream
        self.snapshot_interval = snapshot_interval
        self._seq = 0
        self._previous = None

    def encode(self, snapshot: dict) -> dict:
        """Return an independent message; invalid inputs do not advance sequence."""
        # Validation already serializes the snapshot: that text is reused as a deep copy
        # (C json) instead of two copy.deepcopy per tick, which were the biggest cost of the encoder.
        current = json.loads(self._validate(snapshot))
        message = {"schema": 2, "type": "snapshot", "stream": self.stream,
                   "seq": self._seq, "data": current}
        if self._seq % self.snapshot_interval:
            message["type"] = "delta"
            series = current.pop("series")
            previous = self._previous
            patches = {}
            for name, values in series.items():
                old = previous.get(name)
                if old is None:
                    patches[name] = {"replace": values}
                elif old != values:
                    drop = len(old) + 1 - len(values)
                    # Each sampler tick adds one point; arbitrary edits use replace.
                    if values and 0 <= drop <= len(old) and old[drop:] == values[:-1]:
                        patches[name] = {"drop": drop, "append": values[-1:]}
                    else:
                        patches[name] = {"replace": values}
            patches.update({name: {"remove": True} for name in previous if name not in series})
            message["series"] = patches
        # Only the series are compared on the next tick; their values are numbers or None.
        self._previous = {name: list(values) for name, values in snapshot["series"].items()}
        self._seq += 1
        return message

    @staticmethod
    def _validate(snapshot):
        if not isinstance(snapshot, dict) or type(snapshot.get("schema")) is not int \
                or snapshot["schema"] != 1:
            raise ValueError("expected schema 1 snapshot")
        if "ts" in snapshot and (not _finite_number(snapshot["ts"]) or snapshot["ts"] < 0):
            raise ValueError("invalid timestamp")
        series = snapshot.get("series")
        if not isinstance(series, dict) or len(series) > MAX_SERIES:
            raise ValueError("invalid series")
        for name, values in series.items():
            if not isinstance(name, str) or not _SERIES_ID.fullmatch(name) or name in _RESERVED_IDS:
                raise ValueError("invalid series id")
            if not isinstance(values, list) or len(values) > MAX_POINTS:
                raise ValueError("invalid series window")
            for value in values:
                if value is not None and not _finite_number(value):
                    raise ValueError("invalid series value")
        try:
            return json.dumps(snapshot, allow_nan=False)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError("snapshot is not finite JSON") from exc
