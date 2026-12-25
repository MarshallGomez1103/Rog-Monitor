"""GPU capabilities without waking suspended devices; graphics tools are opt-in."""

import argparse
import copy
import ctypes
import json
import math
import os
import re
import shutil
import subprocess
import time

from . import gpu, gpu_apis, gpu_clocks, hw_names, hwmon

_FIELDS = {'driver': None, 'cuda': None, 'util_overall': '%', 'encoder': '%', 'decoder': '%',
           'pcie_gen': 'generation', 'pcie_gen_max': 'generation', 'pcie_width': 'lanes',
           'pcie_width_max': 'lanes', 'power_limit_w': 'W',
           'vram_total_mib': 'MiB', 'vram_used_mib': 'MiB', 'engine_3d': '%', 'engine_copy': '%',
           'vbios': None, 'arch': None, 'pstate': None, 'fan_percent': '%',
           'clock_max_mhz': 'MHz', 'vram_clock_max_mhz': 'MHz', 'power_max_w': 'W'}
# nvmlDeviceArchitecture_t
_ARCHITECTURES = {2: 'Kepler', 3: 'Maxwell', 4: 'Pascal', 5: 'Volta', 6: 'Turing', 7: 'Ampere',
                  8: 'Ada Lovelace', 9: 'Hopper', 10: 'Blackwell'}
_MAX_TOOL_OUTPUT = 262144


def _metric(value, unit, source, now, stale=False):
    if isinstance(value, float) and not math.isfinite(value):
        value = None
    if unit == '%' and (type(value) not in (int, float) or not 0 <= value <= 100):
        value = None
    return {'supported': value is not None, 'value': value, 'unit': unit,
            'source': source, 'ts': now if value is not None else None, 'stale': stale}


def _read_nvml_info(allowed):
    """NVML device 0, matching GpuReader; release initialization after every read.

    Signatures/units: https://docs.nvidia.com/deploy/nvml-api/latest/api/group__nvmlDeviceQueries.html
    CUDA is the driver API version, not an installed toolkit version.
    """
    if not allowed():
        return {}
    lib = gpu_clocks._load_nvml()
    if not allowed():
        return {}
    gpu_clocks._nvml_init(lib)
    try:
        if not allowed():
            return {}
        dev = gpu_clocks._get_device(lib, 0)

        def query(name, *args):
            if not allowed():
                return False
            try:
                return getattr(lib, name)(*args) == 0
            except (AttributeError, OSError, TypeError):
                return False

        def scalar(name, global_query=False, sample_period=False):
            value = ctypes.c_int() if global_query else ctypes.c_uint()
            args = [] if global_query else [dev]
            args.append(ctypes.byref(value))
            if sample_period:
                period = ctypes.c_uint()
                args.append(ctypes.byref(period))
            return value.value if query(name, *args) else None

        result = {}
        driver = ctypes.create_string_buffer(96)
        result['driver'] = driver.value.decode(errors='replace') if query(
            'nvmlSystemGetDriverVersion', driver, len(driver)) else None
        cuda_fn = ('nvmlSystemGetCudaDriverVersion_v2' if hasattr(lib, 'nvmlSystemGetCudaDriverVersion_v2')
                   else 'nvmlSystemGetCudaDriverVersion')
        cuda = scalar(cuda_fn, global_query=True)
        result['cuda'] = f'{cuda // 1000}.{cuda % 1000 // 10}' if cuda else None
        for field, function in (('pcie_gen', 'CurrPcieLinkGeneration'), ('pcie_gen_max', 'MaxPcieLinkGeneration'),
                                ('pcie_width', 'CurrPcieLinkWidth'), ('pcie_width_max', 'MaxPcieLinkWidth'),
                                ('power_limit_w', 'PowerManagementLimit')):
            result[field] = scalar('nvmlDeviceGet' + function)
        if result['power_limit_w'] is not None:
            result['power_limit_w'] /= 1000
        for field in ('encoder', 'decoder'):
            result[field] = scalar(f'nvmlDeviceGet{field.title()}Utilization', sample_period=True)
        util = gpu_clocks._Util()
        result['util_overall'] = util.gpu if query('nvmlDeviceGetUtilizationRates', dev, ctypes.byref(util)) else None
        memory = gpu_clocks._Mem()
        memory.version = ctypes.sizeof(memory) | (2 << 24)
        mem_ok = query('nvmlDeviceGetMemoryInfo_v2', dev, ctypes.byref(memory))
        result['vram_total_mib'] = memory.total / 1048576 if mem_ok else None
        result['vram_used_mib'] = memory.used / 1048576 if mem_ok else None
        vbios = ctypes.create_string_buffer(96)
        result['vbios'] = vbios.value.decode(errors='replace') if query(
            'nvmlDeviceGetVbiosVersion', dev, vbios, len(vbios)) else None
        result['arch'] = _ARCHITECTURES.get(scalar('nvmlDeviceGetArchitecture'))
        pstate = scalar('nvmlDeviceGetPerformanceState')
        result['pstate'] = f'P{pstate}' if pstate is not None and pstate <= 15 else None  # 32: unknown
        result['fan_percent'] = scalar('nvmlDeviceGetFanSpeed')  # a laptop card has none
        for field, clock in (('clock_max_mhz', 0), ('vram_clock_max_mhz', 2)):
            value = ctypes.c_uint()
            result[field] = value.value if query(
                'nvmlDeviceGetMaxClockInfo', dev, clock, ctypes.byref(value)) else None
        low, high = ctypes.c_uint(), ctypes.c_uint()
        result['power_max_w'] = high.value / 1000 if query(
            'nvmlDeviceGetPowerManagementLimitConstraints', dev, ctypes.byref(low), ctypes.byref(high)) else None
        return result
    finally:
        gpu_clocks._nvml_shutdown(lib)


def parse_vulkan(output):
    """Keep each reported device separate; do not attribute it to the dGPU."""
    devices = []
    for block in re.split(r'(?m)^\s*GPU[0-9]+\s*:\s*$', output)[1:]:
        fields = dict(re.findall(r'(?m)^\s*(deviceName|apiVersion|deviceType)\s*=\s*(.+?)\s*$', block))
        if not fields.get('deviceName') or not re.fullmatch(r'[0-9]+\.[0-9]+(?:\.[0-9]+)?', fields.get('apiVersion', '')):
            continue
        kind = fields.get('deviceType', '').removeprefix('PHYSICAL_DEVICE_TYPE_').removesuffix('_GPU').lower()
        devices.append({'name': fields['deviceName'], 'api_version': fields['apiVersion'],
                        'device_type': kind if kind in ('discrete', 'integrated', 'virtual', 'cpu', 'other') else None})
    return devices or None


def parse_opengl(output):
    """OpenGL versions belong to the context's renderer, including an iGPU."""
    fields = dict(re.findall(r'(?m)^OpenGL (vendor|renderer|core profile version|version) string:\s*(.+)$', output))
    version = fields.get('core profile version') or fields.get('version', '')
    if not fields.get('renderer') or not re.match(r'^[0-9]+\.[0-9]+', version):
        return None
    return {'vendor': fields.get('vendor'), 'renderer': fields['renderer'], 'version': version}


class GpuInfoReader:
    """PCI-gated NVML (5 s cache), plus explicit graphics-tool queries (300 s)."""

    def __init__(self, enabled=True, *, pci_reader=None, status_reader=None, nvml_reader=None,
                 runner=None, which=None, clock=None):
        self.enabled = enabled
        self._pci = pci_reader or gpu._nvidia_pci
        self._status = status_reader or hwmon.read_str
        self._nvml = nvml_reader or _read_nvml_info
        self._runner = runner or subprocess.run
        self._which = which or shutil.which
        self._clock = clock or time.time
        self._cache = self._api_cache = None
        self._cache_at = self._api_at = 0

    def _runtime(self):
        if not self.enabled:
            return 'disabled', 'gpu_disabled', []
        devices = self._pci()
        if not devices:
            return 'unavailable', 'no_nvidia', []
        statuses = [self._status(p / 'power/runtime_status') for p in devices]
        if any(s in ('suspended', 'suspending') for s in statuses):
            return 'asleep', 'dgpu_asleep', devices
        if not all(s == 'active' for s in statuses):
            return 'unavailable', 'runtime_unknown', devices
        return 'active', None, devices

    def _allowed(self, devices):
        return self.enabled and bool(devices) and all(self._status(p / 'power/runtime_status') == 'active' for p in devices)

    def _empty(self, state, reason, now):
        stale = state != 'active'
        result = {'state': state, 'reason_code': reason}
        result.update({field: _metric(None, unit, None, now, stale) for field, unit in _FIELDS.items()})
        result['apis'] = {name: _metric(None, None, None, now, stale) for name in ('vulkan', 'opengl')}
        return result

    def _interrupted(self, now):
        self._cache = self._api_cache = None
        state, reason, _ = self._runtime()
        if state == 'active':
            state, reason = 'unavailable', 'runtime_unknown'
        return self._empty(state, reason, now)

    def read(self):
        result = self._read()
        devices = self._pci() if self.enabled else []
        if devices:  # kept by the kernel: true while the card sleeps too
            dev = devices[0]
            result['pci'] = {'pci_slot': dev.name, 'power_state': self._status(dev / 'power_state'),
                             'runtime_control': self._status(dev / 'power/control')}
        return result

    def _read(self):
        now = self._clock()
        state, reason, devices = self._runtime()
        if state != 'active':
            self._cache = self._api_cache = None
            return self._empty(state, reason, now)
        if self._cache is not None and 0 <= now - self._cache_at < 5:
            result = copy.deepcopy(self._cache)
        else:
            result = self._empty(state, reason, now)
            try:
                values = self._nvml(lambda: self._allowed(devices))
            except (OSError, gpu_clocks.NvmlError, AttributeError):
                values = {}
            if not self._allowed(devices):
                return self._interrupted(now)
            for field, unit in _FIELDS.items():
                if field not in ('engine_3d', 'engine_copy'):
                    result[field] = _metric(values.get(field), unit, f'nvml:{field}', now)
            if not any(result[field]['supported'] for field in _FIELDS):
                result['reason_code'] = 'nvml_unavailable'
            self._cache, self._cache_at = copy.deepcopy(result), now
        if self._api_cache is not None and 0 <= now - self._api_at < 300:
            result['apis'] = copy.deepcopy(self._api_cache)
        return result

    def read_apis(self):
        result = self.read()
        if result['state'] != 'active':
            return result
        now = self._clock()
        if self._api_cache is not None and 0 <= now - self._api_at < 300:
            result['apis'] = copy.deepcopy(self._api_cache)
            return result
        apis = {}
        for name, binary, args, parser in (
            ('vulkan', 'vulkaninfo', ['--summary'], parse_vulkan),
            ('opengl', 'glxinfo', ['-B'], parse_opengl),
        ):
            state, _, _ = self._runtime()
            if state != 'active':
                return self._interrupted(now)
            value = None
            command = self._which(binary)
            if command:
                if self._runtime()[0] != 'active':
                    return self._interrupted(now)
                try:
                    proc = self._runner([command, *args], capture_output=True, text=True, timeout=5,
                                        stdin=subprocess.DEVNULL, env={**os.environ, 'LC_ALL': 'C'})
                    if proc.returncode == 0 and isinstance(proc.stdout, str) and len(proc.stdout) <= _MAX_TOOL_OUTPUT:
                        value = parser(proc.stdout)
                except (OSError, subprocess.SubprocessError):
                    pass
            apis[name] = _metric(value, None, f'tool:{binary}', now)
        if self._runtime()[0] != 'active':
            return self._interrupted(now)
        self._api_cache, self._api_at = copy.deepcopy(apis), now
        result['apis'] = apis
        return result


def _shown_names(cards, nvidia_awake):
    """{pci slot: name}, the same one the sensor readers show for that card."""
    names = {card['pci_slot']: card['name'] for card in cards}
    first = next((card['pci_slot'] for card in cards if card['vendor'] == '0x10de'), None)
    if first and nvidia_awake:  # the driver's own name, asked only to a card that is awake
        try:
            names[first] = gpu_clocks.read_telemetry()['name'] or names[first]
        except (OSError, AttributeError, gpu_clocks.NvmlError):
            pass
    return {slot: hw_names.clean(name) or slot for slot, name in names.items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description='Read GPU details without waking suspended devices.')
    parser.add_argument('--json', action='store_true', help='print GPU details as JSON')
    parser.add_argument('--apis', action='store_true', help='explicitly query graphics API tools')
    parser.add_argument('--no-gpu', action='store_true', help='disable PCI/NVML/tool queries')
    args = parser.parse_args(argv)
    reader = GpuInfoReader(enabled=not args.no_gpu)
    if args.apis and not args.no_gpu:  # the graphics tools run only for what the cache lacks
        cards = gpu.display_cards()
        versions = gpu_apis.card_versions(cards)
        result = reader.read()
        names = _shown_names(cards, result['state'] == 'active')
        apis = {}
        for name in gpu_apis.APIS:
            known = [f"{names[card['pci_slot']]} · {versions[card['pci_slot']][name]}"
                     for card in cards if versions[card['pci_slot']][name]]
            apis[name] = _metric('; '.join(known) or None, None, f'tool:{name}', time.time())
        result.update(apis=apis, cards=versions, load=gpu_apis.load_hours())
    else:
        result = reader.read_apis() if args.apis else reader.read()
    print(json.dumps(result, allow_nan=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
