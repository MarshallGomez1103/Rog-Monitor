#!/usr/bin/env python3
"""A stand-in for `flatpak` used by tests/test_flatpak_packaging.py.

It "installs" the app by running the manifest's build-commands with /app replaced by
FAKE_APP, runs commands with HOME and XDG_* set like the sandbox does, and prints the
permissions from the manifest's finish-args the way `flatpak info --show-permissions` does.
Only the subcommands packaging/flatpak/smoke.sh uses exist.
"""
import json
import os
import subprocess
import sys

APP = os.environ["FAKE_APP"]
MANIFEST = json.load(open(os.environ["FAKE_MANIFEST"]))


def sandbox_env(app_id):
    home = os.environ["HOME"]
    env = dict(os.environ)
    env["XDG_CONFIG_HOME"] = f"{home}/.var/app/{app_id}/config"
    env["XDG_DATA_HOME"] = f"{home}/.var/app/{app_id}/data"
    env["FLATPAK_ID"] = app_id
    # flatpak-env.sh prepends /app/lib/rog-monitor/src; this is where that is here
    env["PYTHONPATH"] = f"{APP}/lib/rog-monitor/src"
    return env


XDG_BASE = {"xdg-config": ".config", "xdg-data": ".local/share", "xdg-cache": ".cache"}


def create_exported_dirs():
    # flatpak creates the host folder of a --filesystem=xdg-*/name:create permission
    for arg in MANIFEST["finish-args"]:
        if arg.startswith("--filesystem=") and arg.endswith(":create"):
            base, _, name = arg[len("--filesystem="):-len(":create")].partition("/")
            if base in XDG_BASE and name:
                os.makedirs(os.path.join(os.environ["HOME"], XDG_BASE[base], name), exist_ok=True)


def run(args):
    create_exported_dirs()
    command = None
    while args and args[0].startswith("--"):
        if args[0].startswith("--command="):
            command = args[0].split("=", 1)[1]
        args = args[1:]
    app_id, rest = args[0], args[1:]
    env = sandbox_env(app_id)
    if command == "sh":
        rest = [a.replace("/app/", APP + "/") for a in rest]
        return subprocess.call(["sh", *rest], env=env)
    launcher = f"{APP}/bin/{command or MANIFEST['command']}"
    script = open(launcher).read().replace("/app/", APP + "/")
    return subprocess.call(["sh", "-c", script, launcher, *rest], env=env)


def info(args):
    keys = {"share": "shared", "socket": "sockets", "device": "devices", "filesystem": "filesystems"}
    ctx, talk = {}, []
    for arg in MANIFEST["finish-args"]:
        k, v = arg[2:].split("=", 1)
        if k == "talk-name":
            talk.append(v)
        elif k in keys:
            ctx.setdefault(keys[k], []).append(v)
    print("[Context]")
    for k, vals in ctx.items():
        print(f"{k}={';'.join(vals)};")
    print("\n[Session Bus Policy]")
    for name in talk:
        print(f"{name}=talk")
    return 0


if __name__ == "__main__":
    sub, rest = sys.argv[1], sys.argv[2:]
    sys.exit({"run": run, "info": info}[sub](rest))
