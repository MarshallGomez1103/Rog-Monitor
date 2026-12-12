"""Read-only driver inventory: kernel, GPU, Wi-Fi/Bluetooth, PCI drivers and ASUS bits.

Nothing here installs, updates or loads anything. For each driver the inventory only
*suggests* the command the user can copy to update it with the distro's package manager.

Honesty rules:
* "outdated" is set only where an offline check is real: the NVIDIA kernel module and the
  user-space library disagree (a driver update is waiting for a reboot), or the running
  kernel's module directory is gone (the kernel package was upgraded underneath it).
  Everything else is "unchecked": without network there is no way to know the latest version.
* The dGPU is never woken: the NVIDIA user-space version comes from the libnvidia-ml file
  name; nvidia-smi runs only when every NVIDIA PCI function is already runtime-active.
* Kernel messages about missing firmware need root (dmesg); they are not read.
* Mesa's version comes from the installed package (glxinfo would need a display and may
  pick the dGPU), so it is "unknown" when the package database cannot be read.
"""

from __future__ import annotations

import argparse
import copy
import fnmatch
import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

from .hwmon import read_str

PCI_IDS = ("usr/share/hwdata/pci.ids", "usr/share/misc/pci.ids")
TTL_S = 300.0
_MAX_TOOL_OUTPUT = 8 * 1024 * 1024
# Package names copied into a shell command: anything else is dropped, never quoted.
_SAFE_PKG = re.compile(r"[A-Za-z0-9][A-Za-z0-9.+_-]{0,99}\Z")
_VERSION = re.compile(r"[0-9]+(?:\.[0-9]+)+")
_NV_PROC = re.compile(r"Kernel Module\b.*?\s([0-9]+\.[0-9]+(?:\.[0-9]+)?)\s")
_NV_LIB = re.compile(r"libnvidia-ml\.so\.([0-9]+\.[0-9]+(?:\.[0-9]+)?)\Z")
_NV_LIB_DIRS = ("usr/lib", "usr/lib64", "usr/lib/x86_64-linux-gnu",
                "usr/lib/x86_64-linux-gnu/nvidia/current", "usr/lib/nvidia")

FAMILIES = ("arch", "fedora", "fedora-atomic", "debian", "opensuse")
_FAMILY_IDS = {
    "arch": {"arch", "omarchy", "manjaro", "endeavouros", "cachyos", "garuda", "artix"},
    "fedora": {"fedora", "nobara", "rhel", "centos", "rocky", "almalinux", "ultramarine"},
    "debian": {"debian", "ubuntu", "pop", "linuxmint", "elementary", "zorin", "kali", "neon"},
    "opensuse": {"opensuse", "opensuse-tumbleweed", "opensuse-leap", "suse", "sles"},
}
PACKAGE_MANAGER = {"arch": "pacman", "fedora": "dnf", "fedora-atomic": "rpm-ostree",
                   "debian": "apt", "opensuse": "zypper"}

# Candidate packages per component. Only the installed ones go into the command; with none
# installed (or no package database) the command is the distro's full upgrade.
CANDIDATES = {
    "arch": {
        "nvidia": ["nvidia-utils", "nvidia", "nvidia-open", "nvidia-dkms", "nvidia-open-dkms",
                   "lib32-nvidia-utils"],
        "mesa": ["mesa", "vulkan-radeon", "vulkan-intel", "lib32-mesa"],
        "kernel": ["linux", "linux-lts", "linux-zen", "linux-hardened", "linux-g14", "linux-cachyos"],
        "firmware": ["linux-firmware"],
        "asus": ["asusctl", "supergfxctl"],
    },
    "fedora": {
        "nvidia": ["akmod-nvidia", "xorg-x11-drv-nvidia", "xorg-x11-drv-nvidia-cuda"],
        "mesa": ["mesa-dri-drivers", "mesa-vulkan-drivers"],
        "kernel": ["kernel"],
        "firmware": ["linux-firmware"],
        "asus": ["asusctl", "supergfxctl"],
    },
    "debian": {
        "nvidia": ["nvidia-driver", "nvidia-driver-[0-9]*"],
        "mesa": ["libgl1-mesa-dri", "mesa-vulkan-drivers"],
        "kernel": ["linux-image-generic", "linux-image-amd64"],
        "firmware": ["linux-firmware", "firmware-linux-nonfree", "firmware-iwlwifi",
                     "firmware-realtek", "firmware-misc-nonfree", "firmware-amd-graphics"],
        "asus": ["asusctl", "supergfxctl"],
    },
    "opensuse": {
        "nvidia": ["nvidia-video-G06", "nvidia-gl-G06", "nvidia-compute-utils-G06",
                   "nvidia-open-driver-G06-signed-kmp-default"],
        "mesa": ["Mesa", "Mesa-dri"],
        "kernel": ["kernel-default"],
        "firmware": ["kernel-firmware-all", "kernel-firmware-[a-z]*"],
        "asus": ["asusctl", "supergfxctl"],
    },
}
CANDIDATES["fedora-atomic"] = CANDIDATES["fedora"]
MESA_PACKAGE = {"arch": "mesa", "fedora": "mesa-dri-drivers", "fedora-atomic": "mesa-dri-drivers",
                "debian": "libgl1-mesa-dri", "opensuse": "Mesa"}

# Drivers whose user-space half is Mesa (OpenGL/Vulkan).
MESA_DRIVERS = {"amdgpu", "radeon", "i915", "xe", "nouveau"}

# PCI class (first 4 hex digits after 0x) -> category.
_CATEGORY_BY_CLASS = (("0280", "wifi"), ("0200", "ethernet"), ("03", "gpu"), ("0403", "audio"),
                      ("01", "storage"), ("0c03", "usb"), ("0c05", "smbus"), ("06", "bridge"),
                      ("0d11", "bluetooth"), ("0d", "wireless"))


def _clean(value: str | None, limit: int = 120) -> str | None:
    """Printable, single-line, bounded text (names come from files and tools)."""
    if not isinstance(value, str):
        return None
    value = "".join(ch for ch in value if ch.isprintable()).strip()
    return value[:limit] or None


def _link_name(path: Path) -> str | None:
    try:
        return os.path.basename(os.readlink(path)) or None
    except OSError:
        return None


def read_os_release(root: Path) -> dict:
    for rel in ("etc/os-release", "usr/lib/os-release"):
        text = read_str(root / rel)
        if text is None:
            continue
        out = {}
        for line in text.splitlines():
            key, sep, value = line.partition("=")
            if sep and re.fullmatch(r"[A-Z_]+", key.strip()):
                out[key.strip()] = value.strip().strip("\"'")
        return out
    return {}


def distro_family(osr: dict, root: Path) -> str | None:
    """arch / fedora / fedora-atomic / debian / opensuse, or None when unknown."""
    ids = [osr.get("ID", "").lower(), *osr.get("ID_LIKE", "").lower().split()]
    family = None
    for candidate in ids:
        family = next((fam for fam, names in _FAMILY_IDS.items() if candidate in names), None)
        if family is None and candidate.startswith("opensuse"):
            family = "opensuse"
        if family:
            break
    # Fedora Atomic (Silverblue, Kinoite, Bazzite, Bluefin...): packages come from the image.
    if (root / "run/ostree-booted").exists() and family in ("fedora", None):
        family = "fedora-atomic"
    return family


def kernel_release(root: Path) -> str | None:
    release = read_str(root / "proc/sys/kernel/osrelease")
    if release is None and root == Path("/"):
        release = os.uname().release
    return _clean(release, 80)


def parse_pci_ids(text: str, wanted: set[tuple[str, str]]) -> dict:
    """{(vendor, device): (vendor_name, device_name)} for the wanted ids only. A device the
    database lacks keeps the vendor name and device_name None."""
    vendors = {v for v, _ in wanted}
    names: dict = {}
    vendor = vendor_name = None
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        if line.startswith("C "):  # class list at the end of the file
            break
        if not line.startswith("\t"):
            vendor, _, rest = line.partition("  ")
            vendor = vendor.strip().lower()
            vendor_name = rest.strip() if vendor in vendors else None
            if vendor_name:
                for v, d in wanted:
                    if v == vendor:
                        names.setdefault((v, d), (vendor_name, None))
            continue
        if vendor_name and not line.startswith("\t\t"):
            device, _, rest = line.strip().partition("  ")
            key = (vendor, device.strip().lower())
            if key in wanted:
                names[key] = (vendor_name, rest.strip())
    return names


def _category(pci_class: str | None) -> str:
    code = (pci_class or "").lower().removeprefix("0x")
    return next((cat for prefix, cat in _CATEGORY_BY_CLASS if code.startswith(prefix)), "other")


def pci_devices(root: Path) -> list[dict]:
    out = []
    base = root / "sys/bus/pci/devices"
    try:
        entries = sorted(base.iterdir())
    except OSError:
        return out
    for dev in entries:
        vendor = (read_str(dev / "vendor") or "").lower().removeprefix("0x")
        device = (read_str(dev / "device") or "").lower().removeprefix("0x")
        pci_class = read_str(dev / "class")
        driver = _link_name(dev / "driver")
        module = _link_name(dev / "driver/module") if driver else None
        out.append({"slot": dev.name, "vendor_id": vendor or None, "device_id": device or None,
                    "class": pci_class, "category": _category(pci_class),
                    "driver": _clean(driver, 60), "module": _clean(module, 60),
                    "runtime_status": read_str(dev / "power/runtime_status")})
    return out


def module_version(root: Path, module: str | None) -> str | None:
    """Out-of-tree modules (nvidia, ...) publish /sys/module/<m>/version; in-tree ones do not."""
    if not module:
        return None
    return _clean(read_str(root / "sys/module" / module / "version"), 40)


def nvidia_kernel_version(root: Path) -> tuple[str | None, str | None]:
    text = read_str(root / "proc/driver/nvidia/version") or ""
    match = _NV_PROC.search(text + " ")
    if match:
        return match.group(1), "/proc/driver/nvidia/version"
    version = module_version(root, "nvidia")
    return (version, "/sys/module/nvidia/version") if version else (None, None)


def nvidia_userspace_version(root: Path) -> tuple[str | None, str | None]:
    """libnvidia-ml.so.<version> is installed by the user-space driver: reading the file
    name does not touch the GPU."""
    found = set()
    for rel in _NV_LIB_DIRS:
        try:
            names = os.listdir(root / rel)
        except OSError:
            continue
        for name in names:
            match = _NV_LIB.match(name)
            if match:
                found.add(match.group(1))
    if not found:
        return None, None
    # Several copies (lib32 + lib64) normally agree; a disagreement is reported as is.
    return ", ".join(sorted(found)), "libnvidia-ml"


def parse_package_list(family: str, text: str) -> dict:
    packages = {}
    for line in text.splitlines():
        if family == "debian":
            parts = line.split("\t")
            if len(parts) != 3 or not parts[0].startswith("ii"):
                continue
            name, version = parts[1], parts[2]
        else:
            name, _, version = line.strip().partition(" ")
        if _SAFE_PKG.match(name) and version.strip():
            packages[name] = _clean(version, 60)
    return packages


def _package_query(family: str | None) -> list[str] | None:
    if family == "arch":
        return ["pacman", "-Q"]
    if family in ("fedora", "fedora-atomic", "opensuse"):
        return ["rpm", "-qa", "--qf", "%{NAME} %{VERSION}-%{RELEASE}\n"]
    if family == "debian":
        return ["dpkg-query", "-W", "-f=${db:Status-Abbrev}\t${Package}\t${Version}\n"]
    return None


def matching_packages(family: str | None, component: str, packages: dict, limit: int = 3) -> list[dict]:
    out = []
    for pattern in CANDIDATES.get(family or "", {}).get(component, []):
        names = sorted(n for n in packages if fnmatch.fnmatchcase(n, pattern))[:limit]
        out.extend({"name": n, "version": packages[n]} for n in names
                   if all(p["name"] != n for p in out))
    return out


def update_command(family: str | None, names: list[str]) -> str | None:
    """Text for the user to copy; never executed by the app."""
    names = [n for n in dict.fromkeys(names) if _SAFE_PKG.match(n)]
    tail = (" " + " ".join(names)) if names else ""
    if family == "arch":
        return "sudo pacman -Syu" + tail  # partial upgrades are unsupported on Arch
    if family == "fedora":
        return "sudo dnf upgrade --refresh" + tail
    if family == "fedora-atomic":
        return "rpm-ostree upgrade"  # drivers ship in the image: one upgrade, then reboot
    if family == "debian":
        return ("sudo apt update && sudo apt install --only-upgrade" + tail) if names \
            else "sudo apt update && sudo apt upgrade"
    if family == "opensuse":
        return "sudo zypper refresh && sudo zypper update" + tail
    return None


class DriverInventory:
    """Builds the inventory from an injectable root (fake trees in tests); cached TTL_S."""

    def __init__(self, root: Path | str = "/", *, runner=None, which=None, clock=None, ttl: float = TTL_S):
        self.root = Path(root)
        self._runner = runner or subprocess.run
        self._which = which or shutil.which
        self._clock = clock or time.monotonic
        self.ttl = ttl
        self._cache = None
        self._cache_at = 0.0

    # -- tools ---------------------------------------------------------------------------
    def _run(self, argv: list[str], timeout: float = 10.0) -> str | None:
        command = self._which(argv[0])
        if not command:
            return None
        try:
            proc = self._runner([command, *argv[1:]], capture_output=True, text=True, timeout=timeout,
                                stdin=subprocess.DEVNULL, env={**os.environ, "LC_ALL": "C"})
        except (OSError, subprocess.SubprocessError):
            return None
        out = proc.stdout if isinstance(proc.stdout, str) else None
        if out is None or len(out) > _MAX_TOOL_OUTPUT:
            return None
        return out if proc.returncode == 0 else None

    def _packages(self, family: str | None) -> tuple[dict, str | None]:
        query = _package_query(family)
        if not query:
            return {}, None
        out = self._run(query, timeout=15.0)
        return (parse_package_list(family, out), query[0]) if out else ({}, None)

    def _ethtool(self, iface: str) -> dict:
        out = self._run(["ethtool", "-i", iface], timeout=3.0) if re.fullmatch(r"[\w.:-]{1,15}", iface) else None
        fields = dict(re.findall(r"(?m)^([a-z-]+):\s*(.*?)\s*$", out or ""))
        firmware = _clean(fields.get("firmware-version"), 80)
        return {"firmware": firmware if firmware and firmware.lower() not in ("n/a", "na") else None,
                "driver_version": _clean(fields.get("version"), 60)}

    def _nvidia_smi_version(self, gpus: list[dict]) -> str | None:
        # Waking a suspended dGPU only to print a version is not acceptable.
        if not gpus or any(g.get("runtime_status") != "active" for g in gpus):
            return None
        out = self._run(["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"], timeout=5.0)
        first = (out or "").strip().splitlines()[:1]
        return first[0].strip() if first and _VERSION.fullmatch(first[0].strip()) else None

    # -- pieces --------------------------------------------------------------------------
    def _names(self, devices: list[dict]) -> dict:
        wanted = {(d["vendor_id"], d["device_id"]) for d in devices if d["vendor_id"] and d["device_id"]}
        for rel in PCI_IDS:
            path = self.root / rel
            try:
                if path.stat().st_size > 16 * 1024 * 1024:
                    continue
                text = path.read_text(errors="replace")
            except OSError:
                continue
            return {"source": "/" + rel, "names": parse_pci_ids(text, wanted)}
        return {"source": None, "names": {}}

    def _net(self) -> dict:
        """iface info keyed by PCI slot (wifi/ethernet backed by a real device)."""
        out = {}
        base = self.root / "sys/class/net"
        try:
            ifaces = sorted(p.name for p in base.iterdir())
        except OSError:
            return out
        for iface in ifaces:
            dev = base / iface
            if not (dev / "device").exists():
                continue  # lo, bridges, tun, VPN...
            wireless = (dev / "wireless").exists() or (dev / "phy80211").exists()
            slot = os.path.basename(os.path.realpath(dev / "device"))
            info = {"iface": iface, "wireless": wireless,
                    "driver": _clean(_link_name(dev / "device/driver"), 60)}
            info.update(self._ethtool(iface))
            out.setdefault(slot, info)
        return out

    def _bluetooth(self, kernel: str | None) -> list[dict]:
        out = []
        base = self.root / "sys/class/bluetooth"
        try:
            hcis = sorted(p for p in base.iterdir() if re.fullmatch(r"hci[0-9]+", p.name))
        except OSError:
            return out
        for hci in hcis:
            iface = hci / "device"
            driver = _clean(_link_name(iface / "driver"), 60)
            usb = iface / ".."  # USB interface -> USB device (idVendor/idProduct/product)
            vendor = read_str(usb / "idVendor")
            product = read_str(usb / "idProduct")
            name = _clean(read_str(usb / "product"))
            module = _clean(_link_name(iface / "driver/module"), 60) if driver else None
            version = module_version(self.root, module)
            out.append({"category": "bluetooth", "device": name or (f"USB {vendor}:{product}" if vendor and product else hci.name),
                        "slot": hci.name, "vendor_id": vendor, "device_id": product,
                        "driver": driver, "module": module,
                        "version": version or kernel, "version_source": "module" if version else "in-kernel",
                        # Intel/Realtek BT firmware versions are printed only in dmesg (root).
                        "firmware": None, "firmware_source": None})
        return out

    def read(self, force: bool = False) -> dict:
        now = self._clock()
        if not force and self._cache is not None and 0 <= now - self._cache_at < self.ttl:
            return copy.deepcopy(self._cache)
        result = self._build()
        self._cache, self._cache_at = copy.deepcopy(result), now
        return result

    def _build(self) -> dict:
        root = self.root
        osr = read_os_release(root)
        family = distro_family(osr, root)
        packages, pkg_source = self._packages(family)
        kernel = kernel_release(root)

        def command(*components: str) -> tuple[str | None, list[dict]]:
            pkgs = []
            for comp in components:
                pkgs.extend(p for p in matching_packages(family, comp, packages)
                            if all(q["name"] != p["name"] for q in pkgs))
            return update_command(family, [p["name"] for p in pkgs]), pkgs

        installed = set()
        for rel in ("usr/lib/modules", "lib/modules"):
            try:
                installed.update(p.name for p in (root / rel).iterdir() if p.is_dir())
            except OSError:
                pass
        # Only a real signal when other kernels are installed but not the running one (Arch
        # removes the old tree on upgrade). No tree at all (containers, VMs) proves nothing.
        modules_dir = (kernel in installed) if kernel and installed else None
        kcmd, kpkgs = command("kernel")
        kernel_info = {"release": kernel, "modules_dir": modules_dir,
                       "installed": sorted(_clean(n, 80) for n in installed)[:8],
                       "status": "outdated" if modules_dir is False else "unchecked",
                       "reason_code": "kernel_modules_missing" if modules_dir is False else None,
                       "packages": kpkgs, "update": kcmd}

        devices = pci_devices(root)
        names = self._names(devices)
        net = self._net()
        mesa = packages.get(MESA_PACKAGE.get(family or "", ""))
        nv_gpus = [d for d in devices if d["vendor_id"] == "10de" and d["category"] == "gpu"]
        nv_kernel, nv_kernel_src = nvidia_kernel_version(root)
        nv_user, nv_user_src = nvidia_userspace_version(root)
        if nv_user is None and nv_gpus:
            nv_user = self._nvidia_smi_version(nv_gpus)
            nv_user_src = "nvidia-smi" if nv_user else None

        drivers = []
        for dev in devices:
            vendor_name, device_name = names["names"].get((dev["vendor_id"], dev["device_id"]), (None, None))
            label = " ".join(x for x in (vendor_name, device_name) if x) or \
                f"PCI {dev['vendor_id'] or '?'}:{dev['device_id'] or '?'}"
            netinfo = net.get(dev["slot"])
            category = dev["category"]
            if netinfo and category in ("other", "wireless", "ethernet", "wifi"):
                category = "wifi" if netinfo["wireless"] else "ethernet"
            entry = {"category": category, "device": _clean(label), "slot": dev["slot"],
                     "vendor_id": dev["vendor_id"], "device_id": dev["device_id"],
                     "driver": dev["driver"], "module": dev["module"],
                     "version": None, "version_source": None, "firmware": None, "firmware_source": None,
                     "userspace": None, "userspace_source": None,
                     "status": "unchecked", "reason_code": None, "packages": [], "update": None}
            if netinfo:
                entry["iface"] = netinfo["iface"]
                if netinfo["firmware"]:
                    entry["firmware"], entry["firmware_source"] = netinfo["firmware"], "ethtool -i"
            if not dev["driver"]:
                entry.update(status="no_driver")
                drivers.append(entry)
                continue
            if dev["driver"] == "nvidia":
                entry.update(version=nv_kernel, version_source=nv_kernel_src,
                             userspace=nv_user, userspace_source=nv_user_src)
                entry["update"], entry["packages"] = command("nvidia")
                # Two different libnvidia-ml copies cannot be compared honestly: left unchecked.
                if nv_kernel and nv_user and "," not in nv_user:
                    match = nv_kernel == nv_user
                    entry.update(status="consistent" if match else "outdated",
                                 reason_code=None if match else "nvidia_mismatch")
                drivers.append(entry)
                continue
            version = module_version(root, dev["module"])
            entry.update(version=version or kernel, version_source="module" if version else "in-kernel")
            if dev["driver"] in MESA_DRIVERS:
                entry.update(userspace=mesa and f"Mesa {mesa}", userspace_source=pkg_source if mesa else None)
                entry["update"], entry["packages"] = command("mesa", "kernel", "firmware")
            elif category in ("wifi", "ethernet", "bluetooth", "wireless"):
                entry["update"], entry["packages"] = command("kernel", "firmware")
            else:
                entry["update"], entry["packages"] = command("kernel")
            drivers.append(entry)

        for bt in self._bluetooth(kernel):
            bt.update(status="unchecked", reason_code=None, userspace=None, userspace_source=None)
            bt["update"], bt["packages"] = command("kernel", "firmware")
            drivers.append(bt)

        order = {c: i for i, c in enumerate(("gpu", "wifi", "bluetooth", "ethernet", "audio", "storage",
                                              "usb", "bridge", "smbus", "wireless", "other"))}
        drivers.sort(key=lambda d: (order.get(d["category"], 99), d["slot"]))

        asus_pkgs = matching_packages(family, "asus", packages)
        asusctl = packages.get("asusctl")
        acmd, _ = command("asus")
        asus = {"asus_nb_wmi": (root / "sys/module/asus_nb_wmi").is_dir(),
                "asus_wmi": (root / "sys/module/asus_wmi").is_dir(),
                "platform_device": (root / "sys/devices/platform/asus-nb-wmi").is_dir(),
                # asusd ships in the asusctl package; the daemon binary is never executed.
                "asusd": asusctl, "asusd_source": pkg_source if asusctl else None,
                "asusd_installed": bool(asusctl) or bool(self._which("asusd")),
                "packages": asus_pkgs, "update": acmd if asus_pkgs else None}

        return {"schema": 1, "ts": round(time.time(), 3),
                "distro": {"id": _clean(osr.get("ID"), 40), "name": _clean(osr.get("PRETTY_NAME") or osr.get("NAME")),
                           "family": family, "package_manager": PACKAGE_MANAGER.get(family or ""),
                           "packages_read": bool(packages), "full_upgrade": update_command(family, [])},
                "kernel": kernel_info, "drivers": drivers, "asus": asus,
                "mesa": {"version": mesa, "source": pkg_source if mesa else None},
                "pci_ids": names["source"],
                "not_checked": ["firmware_messages_need_root", "latest_versions_need_network"]}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Read-only driver inventory (never installs anything).")
    parser.add_argument("--json", action="store_true", help="print the inventory as JSON")
    parser.parse_args(argv)
    print(json.dumps(DriverInventory().read(), allow_nan=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
