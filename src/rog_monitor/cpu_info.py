"""Read-only CPU capabilities, cached independently of live utilization samples."""

import copy
import re
from pathlib import Path

from . import hw_names

MAX_CPU_ID = 65535


def parse_cpu_list(raw: str | None) -> list[int] | None:
    """Parse a kernel CPU list; unknown/malformed input stays unknown."""
    if raw is None:
        return None
    if not raw.strip():
        return []
    cpus = set()
    for part in raw.strip().split(','):
        match = re.fullmatch(r'([0-9]+)(?:-([0-9]+))?', part)
        if not match:
            return None
        first = int(match[1])
        last = int(match[2]) if match[2] is not None else first
        if first > last or last > MAX_CPU_ID:
            return None
        cpus.update(range(first, last + 1))
    return sorted(cpus)


def parse_cache_size(raw: str | None) -> int | None:
    """Kernel cache sizes use KiB (K), MiB (M), GiB (G), or bare KiB."""
    match = re.fullmatch(r'([1-9][0-9]*)([KMG]?)', (raw or '').strip())
    if not match:
        return None
    return int(match[1]) * {'': 1, 'K': 1, 'M': 1024, 'G': 1024 * 1024}[match[2]]


def _text(path):
    try:
        return path.read_text(encoding='utf-8').strip() or None
    except (OSError, UnicodeError):
        return None


def _uint(raw):
    return int(raw) if raw is not None and re.fullmatch(r'[0-9]+', raw) else None


class CpuInfoReader:
    """Lazily cache static procfs/sysfs information and return independent copies."""

    def __init__(self, proc_root='/proc', sys_root='/sys'):
        self.proc_root = Path(proc_root)
        self.sys_root = Path(sys_root)
        self._info = None

    def read(self) -> dict:
        if self._info is None:
            self._info = self._collect()
        return copy.deepcopy(self._info)

    def _collect(self):
        fields = ('model', 'sockets', 'physical_cores', 'logical_cpus',
                  'performance_cores', 'efficiency_cores', 'microcode', 'base_ghz', 'max_ghz',
                  'tjmax')
        info = dict.fromkeys(fields)
        source = dict.fromkeys((*fields, 'caches', 'cache_totals_kib',
                                'virtualization.supported', 'virtualization.firmware_enabled',
                                'virtualization.nested'))
        rows = []
        for block in re.split(r'\n\s*\n', _text(self.proc_root / 'cpuinfo') or ''):
            row = {}
            for line in block.splitlines():
                if ':' in line:
                    key, value = line.split(':', 1)
                    row[key.strip()] = value.strip()
            rows.append(row)
        for field, key in (('model', 'model name'), ('microcode', 'microcode')):
            shown = hw_names.clean if field == 'model' else str
            values = sorted({shown(row[key]) for row in rows if row.get(key)})
            if values:
                info[field] = ', '.join(values)
                source[field] = f'procfs:cpuinfo/{key}'

        cpu_root = self.sys_root / 'devices/system/cpu'
        cpus = parse_cpu_list(_text(cpu_root / 'present'))
        logical_source = 'sysfs:cpu/present'
        if not cpus:
            cpus = sorted({_uint(row.get('processor')) for row in rows
                           if _uint(row.get('processor')) is not None})
            logical_source = 'procfs:cpuinfo/processor'
        if not cpus:
            cpus = sorted(int(p.name[3:]) for p in cpu_root.glob('cpu[0-9]*')
                          if re.fullmatch(r'cpu[0-9]+', p.name))
            logical_source = 'sysfs:cpu*'
        if cpus:
            info['logical_cpus'] = len(cpus)
            source['logical_cpus'] = logical_source

        packages, cores = {}, {}
        for cpu in cpus:
            topology = cpu_root / f'cpu{cpu}/topology'
            packages[cpu] = _uint(_text(topology / 'physical_package_id'))
            core = _uint(_text(topology / 'core_id'))
            cores[cpu] = (packages[cpu], core) if packages[cpu] is not None and core is not None else None
        if cpus and all(p is not None for p in packages.values()):
            info['sockets'] = len(set(packages.values()))
            source['sockets'] = 'sysfs:cpu*/topology/physical_package_id'
        if cpus and all(c is not None for c in cores.values()):
            info['physical_cores'] = len(set(cores.values()))
            source['physical_cores'] = 'sysfs:cpu*/topology/physical_package_id+core_id'
            # Intel hybrid PMU CPU lists are an explicit kernel classification.
            # https://github.com/torvalds/linux/blob/master/tools/perf/Documentation/intel-hybrid.txt
            pmu = self.sys_root / 'bus/event_source/devices'
            p_cpus = parse_cpu_list(_text(pmu / 'cpu_core/cpus'))
            e_cpus = parse_cpu_list(_text(pmu / 'cpu_atom/cpus'))
            if p_cpus is not None and e_cpus is not None:
                p_set, e_set = set(p_cpus), set(e_cpus)
                if not p_set & e_set and p_set | e_set == set(cpus):
                    p_cores, e_cores = {cores[c] for c in p_set}, {cores[c] for c in e_set}
                    if not p_cores & e_cores:
                        info['performance_cores'], info['efficiency_cores'] = len(p_cores), len(e_cores)
                        source['performance_cores'] = 'sysfs:pmu/cpu_core/cpus'
                        source['efficiency_cores'] = 'sysfs:pmu/cpu_atom/cpus'

        caches = {}
        for cpu in cpus:
            for index in sorted((cpu_root / f'cpu{cpu}/cache').glob('index*')):
                level = _uint(_text(index / 'level'))
                kind = _text(index / 'type')
                size = parse_cache_size(_text(index / 'size'))
                shared = parse_cpu_list(_text(index / 'shared_cpu_list'))
                if level not in (1, 2, 3) or kind not in ('Data', 'Instruction', 'Unified') or size is None or not shared:
                    continue
                identity = (packages[cpu], level, kind, tuple(shared))
                caches[identity] = {'level': level, 'type': kind, 'size_kib': size, 'shared_cpus': shared}
        info['caches'] = list(caches.values())
        totals = dict.fromkeys(('l1d', 'l1i', 'l2', 'l3'))
        coverage = {key: set() for key in totals}
        for cache in caches.values():
            level, kind = cache['level'], cache['type']
            key = ('l1d' if kind == 'Data' else 'l1i') if level == 1 else f'l{level}'
            if level == 1 and kind == 'Unified':
                continue  # A unified L1 is not separately an L1d or L1i cache.
            totals[key] = (totals[key] or 0) + cache['size_kib']
            coverage[key].update(cache['shared_cpus'])
        for key in totals:
            if not set(cpus).issubset(coverage[key]):
                totals[key] = None
        info['cache_totals_kib'] = totals
        if caches:
            source['caches'] = 'sysfs:cpu*/cache/index*'
        if any(total is not None for total in totals.values()):
            source['cache_totals_kib'] = 'sysfs:cpu*/cache/index*'

        freq_dirs = list((cpu_root / 'cpufreq').glob('policy*'))
        freq_dirs.extend(cpu_root / f'cpu{cpu}/cpufreq' for cpu in cpus)
        for field, filename in (('base_ghz', 'base_frequency'), ('max_ghz', 'cpuinfo_max_freq')):
            values = [_uint(_text(p / filename)) for p in freq_dirs]
            values = [value for value in values if value is not None and value > 0]
            if values:
                info[field] = round(max(values) / 1_000_000, 6)
                source[field] = f'sysfs:cpufreq/{filename}'

        # the package ceiling: temp1 of the CPU sensor, critical or else maximum
        for chip in sorted((self.sys_root / 'class/hwmon').glob('hwmon*')):
            if _text(chip / 'name') not in ('coretemp', 'k10temp', 'zenpower'):
                continue
            raw = _uint(_text(chip / 'temp1_crit')) or _uint(_text(chip / 'temp1_max'))
            if raw:
                info['tjmax'] = raw // 1000
                source['tjmax'] = f'sysfs:hwmon/{_text(chip / "name")}/temp1'
                break

        flags = set().union(*(row.get('flags', '').split() for row in rows))
        supported = bool(flags & {'vmx', 'svm'}) if any('flags' in row for row in rows) else None
        nested = None
        if supported:
            module = 'kvm_intel' if 'vmx' in flags else 'kvm_amd'
            raw = _text(self.sys_root / f'module/{module}/parameters/nested')
            if raw in ('Y', '1', 'N', '0'):
                nested = raw in ('Y', '1')
                source['virtualization.nested'] = f'sysfs:module/{module}/parameters/nested'
        if supported is not None:
            source['virtualization.supported'] = 'procfs:cpuinfo/flags'
        info['virtualization'] = {'supported': supported, 'firmware_enabled': None, 'nested': nested}
        info['source'] = source
        return info
