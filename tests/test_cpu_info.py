"""CPU topology/capabilities from synthetic procfs and sysfs trees only."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from rog_monitor.cpu_info import CpuInfoReader, parse_cpu_list, parse_cache_size


class CpuParsers(unittest.TestCase):
    def test_cpu_list_expands_ranges_sorts_and_deduplicates(self):
        self.assertEqual(parse_cpu_list(' 0-2,5,1,8-9\n'), [0, 1, 2, 5, 8, 9])
        self.assertEqual(parse_cpu_list(''), [])

    def test_cpu_list_rejects_malformed_ranges_and_unbounded_expansion(self):
        for value in (None, 'x', '-1', '3-1', '1-', '1,,2', '0-1000000000', '999999999999'):
            with self.subTest(value=value):
                self.assertIsNone(parse_cpu_list(value))

    def test_cache_size_uses_kib_and_binary_suffixes(self):
        for raw, expected in [('32K', 32), ('2M', 2048), ('1G', 1048576),
                              ('64', 64), (' 48K\n', 48)]:
            self.assertEqual(parse_cache_size(raw), expected)
        for value in (None, '', '2.5M', 'bad', '-1K', '0K', '1KB', '1T'):
            self.assertIsNone(parse_cache_size(value))


class CpuInfoCase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.proc = self.root / 'proc'
        self.sys = self.root / 'sys'
        self.proc.mkdir()
        self.sys.mkdir()
        self.cpu = self.sys / 'devices/system/cpu'
        self.reader = CpuInfoReader(proc_root=self.proc, sys_root=self.sys)

    def put(self, root, name, value):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(str(value))
        return path

    def cpuinfo(self, count=4, flags='fpu vmx', model='Fixture Intel Hybrid', vendor='GenuineIntel'):
        blocks = []
        for i in range(count):
            blocks.append(f'processor : {i}\nvendor_id : {vendor}\nmodel name : {model}\n'
                          f'microcode : 0x123\nflags : {flags}\n')
        self.put(self.proc, 'cpuinfo', '\n'.join(blocks))

    def topology(self, cpus):
        self.put(self.cpu, 'present', ','.join(str(i) for i in range(len(cpus))))
        for i, (package, core) in enumerate(cpus):
            self.put(self.cpu, f'cpu{i}/topology/physical_package_id', package)
            self.put(self.cpu, f'cpu{i}/topology/core_id', core)

    def cache(self, cpu, index, level, kind, size, shared):
        for name, value in {'level': level, 'type': kind, 'size': size, 'shared_cpu_list': shared}.items():
            self.put(self.cpu, f'cpu{cpu}/cache/index{index}/{name}', value)

    def intel(self):
        self.cpuinfo()
        self.topology([(0, 0), (0, 0), (0, 1), (0, 2)])
        self.put(self.sys, 'bus/event_source/devices/cpu_core/cpus', '0-1')
        self.put(self.sys, 'bus/event_source/devices/cpu_atom/cpus', '2-3')
        self.put(self.sys, 'module/kvm_intel/parameters/nested', 'Y')


class CpuInfo(CpuInfoCase):
    def test_intel_physical_cores_and_explicit_hybrid_masks(self):
        self.intel()
        info = self.reader.read()
        self.assertEqual(info['model'], 'Fixture Intel Hybrid')
        self.assertEqual(info['microcode'], '0x123')
        self.assertEqual((info['sockets'], info['physical_cores'], info['logical_cpus']), (1, 3, 4))
        self.assertEqual((info['performance_cores'], info['efficiency_cores']), (1, 2))
        self.assertEqual(info['virtualization'], {'supported': True, 'firmware_enabled': None, 'nested': True})
        self.assertEqual(info['source']['performance_cores'], 'sysfs:pmu/cpu_core/cpus')
        self.assertEqual(info['source']['logical_cpus'], 'sysfs:cpu/present')

    def test_amd_same_core_id_on_different_sockets_is_not_deduplicated(self):
        self.cpuinfo(flags='fpu svm', model='Fixture AMD', vendor='AuthenticAMD')
        self.topology([(0, 0), (0, 0), (1, 0), (1, 0)])
        self.put(self.sys, 'module/kvm_amd/parameters/nested', '1')
        info = self.reader.read()
        self.assertEqual((info['sockets'], info['physical_cores'], info['logical_cpus']), (2, 2, 4))
        self.assertIsNone(info['performance_cores'])
        self.assertIsNone(info['efficiency_cores'])
        self.assertTrue(info['virtualization']['nested'])
        self.assertIsNone(info['virtualization']['firmware_enabled'])

    def test_caches_deduplicate_threads_and_shared_last_level(self):
        self.intel()
        for cpu in range(4):
            shared = '0-1' if cpu < 2 else str(cpu)
            self.cache(cpu, 0, 1, 'Data', '32K', shared)
            self.cache(cpu, 1, 1, 'Instruction', '32K', shared)
            self.cache(cpu, 2, 2, 'Unified', '1M', shared)
            self.cache(cpu, 3, 3, 'Unified', '8M', '0-3')
        info = self.reader.read()
        self.assertEqual(info['cache_totals_kib'], {'l1d': 96, 'l1i': 96, 'l2': 3072, 'l3': 8192})
        self.assertEqual(len(info['caches']), 10)
        self.assertIn({'level': 3, 'type': 'Unified', 'size_kib': 8192, 'shared_cpus': [0, 1, 2, 3]}, info['caches'])

    def test_cache_identity_includes_socket(self):
        self.topology([(0, 0), (1, 0)])
        for cpu in (0, 1):
            self.cache(cpu, 3, 3, 'Unified', '8M', '0-1')
        info = self.reader.read()
        self.assertEqual(info['cache_totals_kib']['l3'], 16384)
        self.assertEqual(len(info['caches']), 2)

    def test_partial_cache_coverage_is_observed_without_claiming_an_exact_total(self):
        self.topology([(0, 0), (0, 1)])
        self.cache(0, 0, 1, 'Data', '32K', '0')
        info = self.reader.read()
        self.assertEqual(len(info['caches']), 1)
        self.assertEqual(info['caches'][0]['size_kib'], 32)
        self.assertIsNone(info['cache_totals_kib']['l1d'])
        self.assertIsNone(info['source']['cache_totals_kib'])
        self.assertEqual(info['source']['caches'], 'sysfs:cpu*/cache/index*')

    def test_shared_cache_covering_all_cpus_is_complete_despite_missing_duplicate_index(self):
        self.topology([(0, 0), (0, 1)])
        self.cache(0, 0, 1, 'Data', '32K', '0')
        self.cache(1, 1, 1, 'Instruction', '32K', '1')
        self.cache(0, 3, 3, 'Unified', '8M', '0-1')
        info = self.reader.read()
        self.assertEqual(info['cache_totals_kib'], {'l1d': None, 'l1i': None, 'l2': None, 'l3': 8192})
        self.assertEqual(info['source']['cache_totals_kib'], 'sysfs:cpu*/cache/index*')

    def test_frequency_capabilities_use_policy_maxima_not_current_or_scaling_cap(self):
        self.intel()
        for policy, base, maximum in ((0, 2400000, 5200000), (2, 1800000, 4000000)):
            self.put(self.cpu, f'cpufreq/policy{policy}/base_frequency', base)
            self.put(self.cpu, f'cpufreq/policy{policy}/cpuinfo_max_freq', maximum)
            self.put(self.cpu, f'cpufreq/policy{policy}/scaling_max_freq', 900000)
            self.put(self.cpu, f'cpufreq/policy{policy}/scaling_cur_freq', 500000)
        info = self.reader.read()
        self.assertEqual(info['base_ghz'], 2.4)
        self.assertEqual(info['max_ghz'], 5.2)
        self.assertEqual(info['source']['max_ghz'], 'sysfs:cpufreq/cpuinfo_max_freq')

    def test_cpu_directory_cpufreq_is_supported_without_policy_directory(self):
        self.topology([(0, 0)])
        self.put(self.cpu, 'cpu0/cpufreq/base_frequency', 3000000)
        self.put(self.cpu, 'cpu0/cpufreq/cpuinfo_max_freq', 4200000)
        info = self.reader.read()
        self.assertEqual((info['base_ghz'], info['max_ghz']), (3.0, 4.2))

    def test_no_cpufreq_and_no_hybrid_sources_stay_unknown(self):
        self.cpuinfo()
        self.topology([(0, 0), (0, 0), (0, 1), (0, 1)])
        info = self.reader.read()
        for name in ('base_ghz', 'max_ghz', 'performance_cores', 'efficiency_cores'):
            self.assertIsNone(info[name])
            self.assertIsNone(info['source'][name])
        self.assertIsNone(info['virtualization']['nested'])
        json.dumps(info, allow_nan=False)

    def test_all_missing_is_unknown_not_zero_or_a_fictitious_cpu(self):
        info = self.reader.read()
        for name in ('model', 'microcode', 'sockets', 'physical_cores', 'logical_cpus',
                     'performance_cores', 'efficiency_cores', 'base_ghz', 'max_ghz'):
            self.assertIsNone(info[name], name)
        self.assertEqual(info['caches'], [])
        self.assertEqual(info['cache_totals_kib'], dict.fromkeys(('l1d', 'l1i', 'l2', 'l3')))
        self.assertEqual(info['virtualization'], dict.fromkeys(('supported', 'firmware_enabled', 'nested')))

    def test_partial_topology_never_reports_incomplete_physical_counts(self):
        self.cpuinfo(count=2)
        self.topology([(0, 0), (0, 1)])
        (self.cpu / 'cpu1/topology/core_id').unlink()
        info = self.reader.read()
        self.assertEqual(info['sockets'], 1)
        self.assertIsNone(info['physical_cores'])
        (self.cpu / 'cpu1/topology/physical_package_id').unlink()
        info = CpuInfoReader(self.proc, self.sys).read()
        self.assertIsNone(info['sockets'])

    def test_unknown_negative_or_malformed_topology_ids_are_not_real_sockets(self):
        self.topology([(-1, 'garbage')])
        info = self.reader.read()
        self.assertEqual(info['logical_cpus'], 1)
        self.assertIsNone(info['sockets'])
        self.assertIsNone(info['physical_cores'])

    def test_present_cpus_include_offline_processors(self):
        self.cpuinfo(count=1)
        self.topology([(0, 0), (0, 1)])
        self.assertEqual(self.reader.read()['logical_cpus'], 2)

    def test_logical_cpu_count_falls_back_to_cpuinfo_then_sysfs_directories(self):
        self.cpuinfo(count=2)
        info = self.reader.read()
        self.assertEqual(info['logical_cpus'], 2)
        self.assertEqual(info['source']['logical_cpus'], 'procfs:cpuinfo/processor')
        (self.proc / 'cpuinfo').unlink()
        self.put(self.cpu, 'cpu7/topology/core_id', 0)
        self.put(self.cpu, 'cpuidle/ignored', 'not a cpu')
        self.assertEqual(CpuInfoReader(self.proc, self.sys).read()['logical_cpus'], 1)

    def test_virtualization_support_and_nested_are_separate_from_firmware(self):
        self.cpuinfo(flags='fpu')
        info = self.reader.read()
        self.assertFalse(info['virtualization']['supported'])
        self.assertIsNone(info['virtualization']['firmware_enabled'])
        self.assertIsNone(info['virtualization']['nested'])
        for raw, expected in [('N', False), ('0', False), ('Y', True), ('1', True), ('invalid', None)]:
            self.cpuinfo(flags='vmx')
            self.put(self.sys, 'module/kvm_intel/parameters/nested', raw)
            info = CpuInfoReader(self.proc, self.sys).read()
            self.assertIs(info['virtualization']['nested'], expected)
            self.assertIsNone(info['virtualization']['firmware_enabled'])

    def test_malformed_cpuinfo_and_unknown_flags_are_safe(self):
        self.put(self.proc, 'cpuinfo', 'broken line\nprocessor : x\nmodel name : Test\n')
        info = self.reader.read()
        self.assertEqual(info['model'], 'Test')
        self.assertIsNone(info['logical_cpus'])
        self.assertIsNone(info['virtualization']['supported'])

    def test_overlapping_incomplete_or_core_splitting_hybrid_masks_are_unknown(self):
        self.intel()
        for p_mask, e_mask in [('0-2', '2-3'), ('0', '2-3'), ('0,2', '1,3'), ('0-999', 'x')]:
            self.put(self.sys, 'bus/event_source/devices/cpu_core/cpus', p_mask)
            self.put(self.sys, 'bus/event_source/devices/cpu_atom/cpus', e_mask)
            info = CpuInfoReader(self.proc, self.sys).read()
            self.assertIsNone(info['performance_cores'])
            self.assertIsNone(info['efficiency_cores'])

    def test_invalid_cache_records_are_skipped_without_fabricating_totals(self):
        self.topology([(0, 0)])
        for index, (level, kind, size, shared) in enumerate([
            (0, 'Data', '32K', '0'), (1, 'bad', '32K', '0'),
            (1, 'Data', 'bad', '0'), (1, 'Data', '32K', 'x'),
            (1, 'Data', '32K', ''), ('bad', 'Data', '32K', '0'),
        ]):
            self.cache(0, index, level, kind, size, shared)
        info = self.reader.read()
        self.assertEqual(info['caches'], [])
        self.assertIsNone(info['cache_totals_kib']['l1d'])

    def test_unified_l1_is_not_double_counted_as_instruction_and_data(self):
        self.topology([(0, 0)])
        self.cache(0, 0, 1, 'Unified', '64K', '0')
        info = self.reader.read()
        self.assertEqual(info['caches'], [{'level': 1, 'type': 'Unified', 'size_kib': 64,
                                           'shared_cpus': [0]}])
        self.assertIsNone(info['cache_totals_kib']['l1d'])
        self.assertIsNone(info['cache_totals_kib']['l1i'])

    def test_cache_static_read_returns_deep_copy_without_new_io(self):
        self.intel()
        reader = self.reader
        self.cache(0, 0, 1, 'Data', '32K', '0-1')
        original = reader.read()
        original['virtualization']['nested'] = 'mutated'
        original['source']['model'] = 'mutated'
        original['caches'][0]['shared_cpus'].append(99)
        with mock.patch.object(Path, 'read_text', side_effect=AssertionError('static data reread')), \
                mock.patch.object(Path, 'glob', side_effect=AssertionError('static data rescanned')):
            again = reader.read()
        self.assertTrue(again['virtualization']['nested'])
        self.assertEqual(again['caches'][0]['shared_cpus'], [0, 1])
        self.assertEqual(again['source']['model'], 'procfs:cpuinfo/model name')
        self.assertNotIn(str(self.root), json.dumps(again))

    def test_invalid_or_nonpositive_frequency_is_unknown(self):
        self.put(self.cpu, 'cpufreq/policy0/base_frequency', 'NaN')
        self.put(self.cpu, 'cpufreq/policy0/cpuinfo_max_freq', '-1')
        info = self.reader.read()
        self.assertIsNone(info['base_ghz'])
        self.assertIsNone(info['max_ghz'])


if __name__ == '__main__':
    unittest.main()
