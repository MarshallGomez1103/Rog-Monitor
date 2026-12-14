"""Fleet alarms: thresholds per server (docs/fleet/spec.md, stories F-13 to F-15).

A value must stay over its threshold for `hold` seconds (two minutes) before it
fires, so a short spike says nothing. It fires once per episode; the episode
ends only when the value drops `margin` below the threshold, so a value that
hovers at the edge does not fire again and again. A server that stays down
fires after its own `down_min`; a changed host key fires at once. Silencing a
server holds back the notifications until the time is up, but its card still
shows what is wrong.
"""

import shutil
import subprocess
import time

from .fleet import ALARM_DEFAULTS

DEFAULTS = ALARM_DEFAULTS
METRICS = ("cpu", "ram", "disk", "temp", "load")
_UNITS = {"cpu": "%", "ram": "%", "disk": "%", "temp": "°C", "load": ""}
_DOWN = {"unreachable", "error", "auth_failed", "no_python", "host_key_unknown"}


def _margin(metric, threshold):
    return threshold * 0.1 if metric == "load" else 5


def _fmt(metric, value):
    return f"{value:.2f}" if metric == "load" else f"{value:.0f}{_UNITS[metric]}"


def desktop_notify(title, body):
    """notify-send where there is one; otherwise nothing (the card still shows it)."""
    exe = shutil.which("notify-send")
    if exe:
        try:
            subprocess.Popen([exe, "--app-name=Rog-Monitor", f"Rog-Monitor · {title}", body],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
        except OSError:
            pass


class Watcher:
    def __init__(self, notify=desktop_notify, clock=time.time, hold=120, label=None):
        self.notify = notify
        self.clock = clock
        self.hold = hold
        self.label = label or (lambda name: name)
        self._since = {}      # (alias, key) -> when the condition started
        self._on = {}         # (alias, key) -> message of an active episode
        self._sent = set()    # (alias, key) episodes already notified
        self._quiet = {}      # alias -> silenced until

    def silence(self, alias, seconds):
        self._quiet[alias] = self.clock() + seconds

    def unsilence(self, alias):
        self._quiet.pop(alias, None)

    def silenced(self, alias):
        return self._quiet.get(alias, 0) > self.clock()

    def active(self, alias):
        return [msg for (a, _k), msg in sorted(self._on.items()) if a == alias]

    def _end(self, alias, key):
        self._since.pop((alias, key), None)
        self._on.pop((alias, key), None)
        self._sent.discard((alias, key))

    def _hold(self, alias, key, message, now, wait):
        k = (alias, key)
        start = self._since.setdefault(k, now)
        if k in self._on or now - start >= wait:
            self._on[k] = message
            if k not in self._sent and not self.silenced(alias):
                self._sent.add(k)
                self.notify(alias, message)

    def check(self, servers, rows):
        now = self.clock()
        by_alias = {r["alias"]: r for r in rows}
        for server in servers:
            alias = server.alias
            row = by_alias.get(alias)
            if row is None:
                continue
            limits = server.alarms
            state = row.get("state")
            if state == "host_key_changed":
                self._hold(alias, "~key", self.label("host key changed"), now, 0)
            else:
                self._end(alias, "~key")
            down_min = limits.get("down_min")
            if state in _DOWN and down_min:
                self._hold(alias, "~down", self.label("down") + f" {down_min} min", now, down_min * 60)
            else:
                self._end(alias, "~down")
            card = row.get("card") or {}
            for metric in METRICS:
                threshold = limits.get(metric)
                value = card.get(metric) if state == "online" else None
                key = (alias, metric)
                if threshold is None or value is None:
                    self._end(alias, metric)
                    continue
                over = value >= threshold or (key in self._on and value > threshold - _margin(metric, threshold))
                if over:
                    self._hold(alias, metric, f"{self.label(metric)} {_fmt(metric, value)}", now, self.hold)
                else:
                    self._end(alias, metric)
