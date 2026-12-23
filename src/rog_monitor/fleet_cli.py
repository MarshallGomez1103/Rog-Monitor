"""Command-line side of the fleet: add, remove and list servers, open the view."""

import re
import sys

from . import fleet

_TARGET = re.compile(r"(?P<user>[^@\s]+)@(?:\[(?P<v6>[^\]]+)\]|(?P<host>[^:\s]+))(?::(?P<port>\d{1,5}))?\Z")


def parse_target(text):
    """Server fields from user@host, user@host:port or user@[ipv6]:port."""
    m = _TARGET.fullmatch(text or "")
    if not m:
        raise ValueError("expected USER@HOST[:PORT]")
    return {"user": m["user"], "host": m["v6"] or m["host"],
            "port": int(m["port"]) if m["port"] else 22}


def main(args, out=sys.stdout, err=sys.stderr, path=fleet.FLEET_FILE, known_hosts=fleet.KNOWN_HOSTS):
    writes = args.fleet_add or args.fleet_remove or getattr(args, "fleet_alarm", None)
    if writes and fleet.loses_entries(path):
        print(f"rog-monitor: {path} has an error and was not changed; fix it first, "
              "or the servers it names would be lost", file=err)
        return 2
    servers = fleet.load(path)
    if args.fleet_add:
        alias, target = args.fleet_add
        try:
            entry = dict(parse_target(target), alias=alias)
            if args.fleet_key:
                entry["identity"] = args.fleet_key
            new = fleet.Server.from_dict(entry)
            fleet.save(servers + [new], path)
        except ValueError as exc:
            print(f"rog-monitor: {exc}", file=err)
            return 2
        print(f"{new.alias}: {new.user}@{new.host}:{new.port}. "
              "Run `monitor --fleet` and press `a` on it to check its fingerprint.", file=out)
        return 0
    if args.fleet_remove:
        keep = [s for s in servers if s.alias.casefold() != args.fleet_remove.strip().casefold()]
        if len(keep) == len(servers):
            print(f"rog-monitor: no server called {args.fleet_remove!r}", file=err)
            return 2
        gone = next(s for s in servers if s not in keep)
        fleet.save(keep, path)
        if not any(fleet.host_pattern(s) == fleet.host_pattern(gone) for s in keep):
            fleet.forget_host_key(gone, known_hosts)
        print(f"{gone.alias} removed.", file=out)
        return 0
    if getattr(args, "fleet_alarm", None):
        alias, metric, value = args.fleet_alarm
        target = next((s for s in servers if s.alias.casefold() == alias.strip().casefold()), None)
        if target is None:
            print(f"rog-monitor: no server called {alias!r}", file=err)
            return 2
        try:
            overrides = dict(target.alarm_overrides)
            if value == "default":
                overrides.pop(metric, None)
                if metric not in fleet.ALARM_DEFAULTS:
                    raise ValueError(f"unknown alarm {metric!r}")
            else:
                overrides[metric] = None if value == "off" else float(value)
                if overrides[metric] is not None and overrides[metric].is_integer():
                    overrides[metric] = int(overrides[metric])
            entry = dict(target.to_dict(), alarms=overrides)
            new = fleet.Server.from_dict(entry)
        except ValueError as exc:
            print(f"rog-monitor: {exc}", file=err)
            return 2
        fleet.save([new if s is target else s for s in servers], path)
        print(f"{new.alias}: {metric} = {new.alarms[metric] if new.alarms[metric] is not None else 'off'}",
              file=out)
        return 0
    if args.fleet_list:
        for s in servers:
            tags = f"  [{', '.join(s.tags)}]" if s.tags else ""
            print(f"{s.alias}\t{s.user}@{s.host}:{s.port}{tags}", file=out)
        return 0
    from .i18n import Translator
    if getattr(args, "fleet_json", False):
        from .fleet_json import run as run_json
        return run_json(Translator(args.lang), servers, interval=args.interval or 2.0)
    from .fleet_tui import run
    return run(Translator(args.lang), servers, interval=args.interval or 2.0)
