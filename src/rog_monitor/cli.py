"""Command-line interface."""

import argparse

from . import __version__
from .i18n import STRINGS
from .osinfo import IS_MAC, IS_WINDOWS


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        prog="rog-monitor",
        description="Real-time hardware monitor for ASUS ROG laptops on Linux, with a "
                    "read-only terminal view for other Linux laptops, Windows and macOS.",
    )
    parser.add_argument("--once", action="store_true",
                        help="print one snapshot and exit")
    parser.add_argument("--desktop", action="store_true",
                        help="launch the Electron desktop app")
    parser.add_argument("--json", action="store_true",
                        help="print one snapshot as JSON and exit")
    parser.add_argument("--json-summary", action="store_true",
                        help="print a small one-shot JSON (CPU/GPU temp and usage, "
                             "profile) for panel widgets and exit")
    parser.add_argument("--json-stream", action="store_true",
                        help="emit one JSON snapshot per interval (NDJSON)")
    parser.add_argument("--telemetry-schema", type=int, choices=[1, 2], default=1,
                        help="JSON transport version (default: 1; 2 enables deltas)")
    parser.add_argument("--procs-all", action="store_true",
                        help="print the full active-process list as JSON and exit "
                             "(on-demand; lighter than spinning up the full app)")
    parser.add_argument("--interval", type=float, default=None,
                        help="refresh interval in seconds (default: config, 1.0)")
    parser.add_argument("--no-gpu", action="store_true",
                        help="skip discrete GPU queries")
    parser.add_argument("--theme", choices=["rog", "ice", "matrix"], default=None,
                        help="color theme")
    parser.add_argument("--lang", choices=sorted(STRINGS), default=None,
                        help="UI language (default: auto from $LANG)")
    fleet = parser.add_argument_group("fleet (watch other machines over SSH, read-only)")
    fleet.add_argument("--fleet", action="store_true",
                       help="show every server of the fleet (docs/fleet/spec.md)")
    fleet.add_argument("--fleet-add", nargs=2, metavar=("ALIAS", "USER@HOST[:PORT]"),
                       help="add a server (keys only; its fingerprint is checked on first use)")
    fleet.add_argument("--fleet-key", metavar="PATH",
                       help="with --fleet-add: the private key to use (default: ssh-agent / ~/.ssh)")
    fleet.add_argument("--fleet-remove", metavar="ALIAS", help="remove a server and its host key")
    fleet.add_argument("--fleet-list", action="store_true", help="list the servers of the fleet")
    fleet.add_argument("--fleet-json", action="store_true",
                       help="the fleet as one JSON line per tick (for the desktop app; stops when stdin closes)")
    fleet.add_argument("--fleet-alarm", nargs=3, metavar=("ALIAS", "METRIC", "VALUE"),
                       help="set one alarm of a server: cpu, ram, disk (%%), temp (°C), load, "
                            "down_min (minutes); VALUE is a number, off or default")
    parser.add_argument("--version", action="version",
                        version=f"%(prog)s {__version__}")
    return parser.parse_args(argv)


def _utf8_stdout() -> None:
    """Windows: a pipe or file gets the ANSI code page (cp1252) and the box-drawing
    characters of --once raise UnicodeEncodeError. The console itself is Unicode."""
    import sys
    if IS_WINDOWS and hasattr(sys.stdout, "reconfigure") and not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def main(argv=None) -> int:
    args = parse_args(argv)
    _utf8_stdout()

    if args.procs_all:
        import json
        import time
        if IS_WINDOWS:
            from .winsys import WinApi, WinProcReader
            pr = WinProcReader(WinApi())
        elif IS_MAC:
            from .macsys import MacApi, MacProcReader
            pr = MacProcReader(MacApi(), ps_ttl=0.0)
        else:
            from .procs import ProcReader
            pr = ProcReader()
        pr.read(top=1, include_idle=True)   # prime los deltas de CPU
        time.sleep(0.5)
        rows = pr.read(top=100000, include_idle=True)
        print(json.dumps({"procs": rows, "count": len(rows)}))
        return 0

    if args.fleet or args.fleet_add or args.fleet_remove or args.fleet_list or args.fleet_alarm or args.fleet_json:
        from .fleet_cli import main as fleet_main
        return fleet_main(args)

    if args.desktop:
        if IS_WINDOWS or IS_MAC:
            import sys
            cmd = "py -m rog_monitor" if IS_WINDOWS else "python3 -m rog_monitor"
            print(f"The desktop app is Linux-only for now; run `{cmd}` "
                  "for the terminal view.", file=sys.stderr)
            return 2
        import pathlib
        import subprocess

        start = pathlib.Path(__file__).resolve().parents[2] / "desktop" / "start.sh"
        subprocess.Popen(["bash", str(start)], start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
        return 0

    from .app import App

    app = App(args)
    if args.json_summary:
        app.run_json(stream=False, summary=True)
    elif args.json or args.json_stream:
        app.run_json(stream=args.json_stream, schema=args.telemetry_schema)
    elif args.once:
        app.run_once()
    else:
        app.run()
    return 0
