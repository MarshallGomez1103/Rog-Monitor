"""GPU details use injected PCI state, NVML and commands; no host reads."""
import contextlib
import io
import json
import runpy
import sys
import warnings
import subprocess
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from rog_monitor import gpu_clocks
from rog_monitor.gpu_info import GpuInfoReader, _read_nvml_info, main, parse_vulkan, parse_opengl
from tests.test_v5_gpu_facts import DGPU, EGL, IGPU, VULKAN as TWO_CARDS, Machine

VULKAN = '''Vulkan Instance Version: 1.3.280
Devices:
GPU0:
 apiVersion = 1.3.280
 deviceType = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU
 deviceName = Fixture NVIDIA
GPU1:
 apiVersion = 1.3.250
 deviceType = PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU
 deviceName = Fixture Intel
'''
OPENGL = '''OpenGL vendor string: Fixture Mesa
OpenGL renderer string: Fixture Intel Graphics
OpenGL core profile version string: 4.6 (Core Profile) Mesa 24
OpenGL version string: 3.1 Mesa 24
'''


class GpuInfoCase(unittest.TestCase):
    def setUp(self):
        self.now = 1_700_000_000.0
        self.pci = mock.Mock(return_value=[Path('/fake/pci/0000:01:00.0')])
        self.status = mock.Mock(return_value='active')
        self.nvml = mock.Mock(return_value={'driver': '610.43', 'cuda': '13.0',
                                           'util_overall': 24, 'encoder': 0, 'decoder': 2,
                                           'vram_total_mib': 8192, 'vram_used_mib': 0})
        self.runner = mock.Mock(side_effect=lambda argv, **kw: subprocess.CompletedProcess(
            argv, 0, stdout=VULKAN if 'vulkaninfo' in argv[0] else OPENGL, stderr=''))
        self.which = mock.Mock(side_effect=lambda name: '/fake/bin/' + name)
        self.reader = GpuInfoReader(pci_reader=self.pci, status_reader=self.status,
                                    nvml_reader=self.nvml, runner=self.runner, which=self.which,
                                    clock=lambda: self.now)

    def test_active_metrics_keep_zero_units_sources_and_timestamp(self):
        info = self.reader.read()
        self.assertEqual(info['state'], 'active')
        self.assertEqual(info['encoder'], {'supported': True, 'value': 0, 'unit': '%',
                                          'source': 'nvml:encoder', 'ts': self.now, 'stale': False})
        self.assertEqual(info['vram_used_mib']['value'], 0)
        for field in ('engine_3d', 'engine_copy'):
            self.assertFalse(info[field]['supported'])
            self.assertIsNone(info[field]['value'])
        self.runner.assert_not_called()
        self.which.assert_not_called()
        json.dumps(info, allow_nan=False)

    def test_disabled_skips_even_pci_discovery(self):
        self.reader.enabled = False
        self.assertEqual(self.reader.read()['state'], 'disabled')
        self.reader.read_apis()
        self.pci.assert_not_called()
        self.nvml.assert_not_called()
        self.runner.assert_not_called()

    def test_suspended_unknown_and_missing_runtime_status_never_query(self):
        for status, state in [('suspended', 'asleep'), ('suspending', 'asleep'),
                              ('unknown', 'unavailable'), (None, 'unavailable'), ('resuming', 'unavailable')]:
            self.status.return_value = status
            info = self.reader.read_apis()
            self.assertEqual(info['state'], state)
            self.assertTrue(info['driver']['stale'])
        self.nvml.assert_not_called()
        self.runner.assert_not_called()
        self.which.assert_not_called()

    def test_no_nvidia_or_one_suspended_device_is_safe(self):
        self.pci.return_value = []
        self.assertEqual(self.reader.read()['reason_code'], 'no_nvidia')
        self.pci.return_value = [Path('/fake/pci/one'), Path('/fake/pci/two')]
        self.status.side_effect = lambda p: 'active' if 'one' in str(p) else 'suspended'
        self.assertEqual(self.reader.read()['state'], 'asleep')
        self.nvml.assert_not_called()

    def test_sleep_invalidates_cache_and_discards_old_measurements(self):
        self.reader.read_apis()
        self.status.return_value = 'suspended'
        info = self.reader.read()
        self.assertIsNone(info['driver']['value'])
        self.assertFalse(info['apis']['vulkan']['supported'])
        self.status.return_value = 'active'
        self.reader.read()
        self.assertEqual(self.nvml.call_count, 2)

    def test_cache_is_bounded_by_time_and_returns_independent_data(self):
        info = self.reader.read()
        info['driver']['value'] = 'mutated'
        self.now += 4
        self.assertEqual(self.reader.read()['driver']['value'], '610.43')
        self.assertEqual(self.nvml.call_count, 1)
        self.now += 1
        self.reader.read()
        self.assertEqual(self.nvml.call_count, 2)
        self.now -= 20
        self.reader.read()
        self.assertEqual(self.nvml.call_count, 3)

    def test_missing_nvml_and_nonfinite_provider_fields_are_unsupported(self):
        self.nvml.side_effect = OSError('no library')
        info = self.reader.read()
        self.assertEqual(info['reason_code'], 'nvml_unavailable')
        self.assertFalse(info['driver']['supported'])
        self.nvml.side_effect = None
        self.nvml.return_value = {'encoder': float('nan'), 'decoder': 101}
        self.now += 6
        info = self.reader.read()
        self.assertFalse(info['encoder']['supported'])
        self.assertFalse(info['decoder']['supported'])
        json.dumps(info, allow_nan=False)

    def test_runtime_change_during_nvml_read_discards_result(self):
        def read(allowed):
            self.status.return_value = 'suspended'
            self.assertFalse(allowed())
            return {'driver': 'old'}
        self.nvml.side_effect = read
        info = self.reader.read()
        self.assertEqual(info['state'], 'asleep')
        self.assertIsNone(info['driver']['value'])

    def test_flapping_runtime_state_does_not_retry_nvml_recursively(self):
        self.status.side_effect = lambda p: 'active'
        def read(allowed):
            self.status.side_effect = None
            self.status.return_value = 'suspended'
            self.assertFalse(allowed())
            self.status.return_value = 'active'
            return {'driver': 'discarded'}
        self.nvml.side_effect = read
        # A fresh status can be active again after a blocked query; do not retry.
        with mock.patch.object(self.reader, '_allowed', return_value=False):
            info = self.reader.read()
        self.assertEqual(info['state'], 'unavailable')
        self.assertEqual(self.nvml.call_count, 1)

    def test_apis_only_on_demand_and_cache_for_300_seconds(self):
        self.reader.read()
        self.runner.assert_not_called()
        info = self.reader.read_apis()
        self.assertEqual(len(info['apis']['vulkan']['value']), 2)
        self.assertEqual(info['apis']['opengl']['value']['renderer'], 'Fixture Intel Graphics')
        info['apis']['vulkan']['value'].clear()
        self.now += 299
        self.assertEqual(len(self.reader.read_apis()['apis']['vulkan']['value']), 2)
        self.assertEqual(self.runner.call_count, 2)
        self.now += 1
        self.reader.read_apis()
        self.assertEqual(self.runner.call_count, 4)
        for call in self.runner.call_args_list:
            argv = call.args[0]
            self.assertIn(argv[1:], (['--summary'], ['-B']))
            self.assertIs(call.kwargs['stdin'], subprocess.DEVNULL)
            self.assertEqual(call.kwargs['timeout'], 5)
            self.assertEqual(call.kwargs['env']['LC_ALL'], 'C')
            self.assertFalse(call.kwargs.get('shell', False))

    def test_tool_absent_timeout_error_or_corrupt_output_is_unsupported(self):
        self.which.side_effect = None
        self.which.return_value = None
        info = self.reader.read_apis()
        self.assertFalse(info['apis']['vulkan']['supported'])
        self.runner.assert_not_called()
        self.which.side_effect = lambda name: '/fake/bin/' + name
        for result in (subprocess.TimeoutExpired('fake', 5), OSError('missing'),
                       subprocess.CompletedProcess([], 1, stdout=VULKAN),
                       subprocess.CompletedProcess([], 0, stdout='localizado sin datos'),
                       subprocess.CompletedProcess([], 0, stdout='x' * 262145)):
            self.now += 301
            self.runner.side_effect = result if isinstance(result, Exception) else None
            self.runner.return_value = result
            info = self.reader.read_apis()
            self.assertFalse(info['apis']['vulkan']['supported'])
            self.assertFalse(info['apis']['opengl']['supported'])

    def test_state_rechecked_before_second_graphics_command(self):
        def run(argv, **kw):
            self.status.return_value = 'suspended'
            return subprocess.CompletedProcess(argv, 0, stdout=VULKAN)
        self.runner.side_effect = run
        info = self.reader.read_apis()
        self.assertEqual(self.runner.call_count, 1)
        self.assertEqual(info['state'], 'asleep')
        self.assertFalse(info['apis']['vulkan']['supported'])

    def test_state_change_during_tool_lookup_skips_command(self):
        def which(binary):
            self.status.return_value = 'suspended'
            return '/fake/bin/' + binary
        self.which.side_effect = which
        info = self.reader.read_apis()
        self.runner.assert_not_called()
        self.assertEqual(info['state'], 'asleep')

    def test_state_change_after_final_command_discards_both_apis(self):
        def run(argv, **kw):
            if 'glxinfo' in argv[0]:
                self.status.return_value = 'suspended'
            return subprocess.CompletedProcess(argv, 0, stdout=VULKAN if 'vulkaninfo' in argv[0] else OPENGL)
        self.runner.side_effect = run
        info = self.reader.read_apis()
        self.assertEqual(self.runner.call_count, 2)
        self.assertEqual(info['state'], 'asleep')
        self.assertFalse(info['apis']['vulkan']['supported'])


class ApiParsers(unittest.TestCase):
    def test_vulkan_devices_are_separate_and_corrupt_devices_are_ignored(self):
        self.assertEqual(parse_vulkan(VULKAN), [
            {'name': 'Fixture NVIDIA', 'api_version': '1.3.280', 'device_type': 'discrete'},
            {'name': 'Fixture Intel', 'api_version': '1.3.250', 'device_type': 'integrated'}])
        self.assertIsNone(parse_vulkan(''))
        self.assertIsNone(parse_vulkan('GPU0:\n deviceName = Fixture\n apiVersion = corrupt'))

    def test_opengl_identifies_actual_context_instead_of_assuming_discrete_gpu(self):
        self.assertEqual(parse_opengl(OPENGL), {'vendor': 'Fixture Mesa',
                         'renderer': 'Fixture Intel Graphics', 'version': '4.6 (Core Profile) Mesa 24'})
        self.assertEqual(parse_opengl(OPENGL.replace('OpenGL core profile version string:', 'Other:'))['version'], '3.1 Mesa 24')
        self.assertIsNone(parse_opengl('Versión OpenGL: 4.6'))
        self.assertIsNone(parse_opengl('OpenGL renderer string: Unknown\nOpenGL version string: bad'))


class NvmlAdapter(unittest.TestCase):
    def fake_lib(self):
        lib = SimpleNamespace()
        def scalar(value):
            def query(*args):
                args[-1]._obj.value = value
                return 0
            return query
        lib.nvmlSystemGetDriverVersion = lambda buf, size: setattr(buf, 'value', b'610.43') or 0
        lib.nvmlSystemGetCudaDriverVersion_v2 = scalar(13010)
        lib.nvmlDeviceGetEncoderUtilization = lambda dev, util, period: setattr(util._obj, 'value', 0) or 0
        lib.nvmlDeviceGetDecoderUtilization = lambda dev, util, period: setattr(util._obj, 'value', 20) or 0
        for name, value in [('CurrPcieLinkGeneration', 1), ('MaxPcieLinkGeneration', 4),
                            ('CurrPcieLinkWidth', 8), ('MaxPcieLinkWidth', 8), ('PowerManagementLimit', 80000)]:
            setattr(lib, 'nvmlDeviceGet' + name, scalar(value))
        lib.nvmlDeviceGetUtilizationRates = lambda dev, out: setattr(out._obj, 'gpu', 30) or 0
        def memory(dev, out):
            out._obj.total, out._obj.used = 8 * 1048576, 0
            return 0
        lib.nvmlDeviceGetMemoryInfo_v2 = memory
        return lib

    def test_adapter_uses_nvml_units_and_always_shuts_down(self):
        with mock.patch.object(gpu_clocks, '_load_nvml', return_value=self.fake_lib()), \
                mock.patch.object(gpu_clocks, '_nvml_init') as init, \
                mock.patch.object(gpu_clocks, '_get_device', return_value='device0'), \
                mock.patch.object(gpu_clocks, '_nvml_shutdown') as shutdown:
            values = _read_nvml_info(lambda: True)
        init.assert_called_once()
        shutdown.assert_called_once()
        self.assertEqual(values['driver'], '610.43')
        self.assertEqual(values['cuda'], '13.1')
        self.assertEqual(values['power_limit_w'], 80)
        self.assertEqual(values['vram_total_mib'], 8)
        self.assertEqual(values['vram_used_mib'], 0)
        self.assertEqual(values['encoder'], 0)
        self.assertEqual(values['util_overall'], 30)
        self.assertNotIn('engine_3d', values)

    def test_blocked_state_never_loads_or_initializes_nvml(self):
        with mock.patch.object(gpu_clocks, '_load_nvml') as load, \
                mock.patch.object(gpu_clocks, '_nvml_init') as init:
            self.assertEqual(_read_nvml_info(lambda: False), {})
        load.assert_not_called()
        init.assert_not_called()

    def test_missing_symbols_failed_queries_and_device_error_cleanup(self):
        lib = SimpleNamespace(nvmlSystemGetDriverVersion=lambda *a: 3)
        with mock.patch.object(gpu_clocks, '_load_nvml', return_value=lib), \
                mock.patch.object(gpu_clocks, '_nvml_init'), \
                mock.patch.object(gpu_clocks, '_get_device', return_value='device0'), \
                mock.patch.object(gpu_clocks, '_nvml_shutdown') as shutdown:
            values = _read_nvml_info(lambda: True)
            self.assertIsNone(values['driver'])
            self.assertIsNone(values['encoder'])
        shutdown.assert_called_once()
        with mock.patch.object(gpu_clocks, '_load_nvml', return_value=lib), \
                mock.patch.object(gpu_clocks, '_nvml_init'), \
                mock.patch.object(gpu_clocks, '_get_device', side_effect=OSError('device lost')), \
                mock.patch.object(gpu_clocks, '_nvml_shutdown') as shutdown:
            with self.assertRaises(OSError):
                _read_nvml_info(lambda: True)
        shutdown.assert_called_once()

    def test_state_is_checked_before_each_nvml_query(self):
        allowed = mock.Mock(side_effect=[True, True, True, False] + [False] * 30)
        lib = self.fake_lib()
        driver = mock.Mock(wraps=lib.nvmlSystemGetDriverVersion)
        lib.nvmlSystemGetDriverVersion = driver
        with mock.patch.object(gpu_clocks, '_load_nvml', return_value=lib), \
                mock.patch.object(gpu_clocks, '_nvml_init'), \
                mock.patch.object(gpu_clocks, '_get_device', return_value='device0'), \
                mock.patch.object(gpu_clocks, '_nvml_shutdown'):
            values = _read_nvml_info(allowed)
        driver.assert_not_called()
        self.assertIsNone(values['driver'])

    def test_state_change_before_init_or_handle_never_queries_device(self):
        for sequence, initialized in (([True, False], False), ([True, True, False], True)):
            with mock.patch.object(gpu_clocks, '_load_nvml', return_value=self.fake_lib()), \
                    mock.patch.object(gpu_clocks, '_nvml_init') as init, \
                    mock.patch.object(gpu_clocks, '_get_device') as device, \
                    mock.patch.object(gpu_clocks, '_nvml_shutdown') as shutdown:
                self.assertEqual(_read_nvml_info(mock.Mock(side_effect=sequence)), {})
            self.assertEqual(init.called, initialized)
            self.assertEqual(shutdown.called, initialized)
            device.assert_not_called()


class Cli(unittest.TestCase):
    def test_cli_json_and_explicit_apis_use_injected_reader(self):
        for argv, method in [(['--json'], 'read'), (['--json', '--apis', '--no-gpu'], 'read_apis')]:
            output = io.StringIO()
            with mock.patch('rog_monitor.gpu_info.GpuInfoReader') as cls, contextlib.redirect_stdout(output):
                getattr(cls.return_value, method).return_value = {'state': 'disabled'}
                self.assertEqual(main(argv), 0)
            self.assertEqual(json.loads(output.getvalue()), {'state': 'disabled'})
            cls.assert_called_once_with(enabled='--no-gpu' not in argv)

    def test_cli_apis_run_the_tools_once_per_driver_and_answer_from_the_cache(self):
        machine = Machine(self)
        first = machine.reply()
        self.assertEqual(machine.commands, [['vulkaninfo', '--summary'], ['eglinfo', '-B']])
        self.assertEqual(first['apis']['vulkan']['value'],
                         'Raptor Lake-S UHD Graphics · 1.4.318; '
                         'AD107M [GeForce RTX 4060 Max-Q / Mobile] · 1.4.312')
        self.assertTrue(first['apis']['opengl']['supported'])
        self.assertEqual(first['driver']['value'], '620.85.02')
        machine.commands.clear()
        second = machine.reply()
        self.assertEqual(machine.commands, [])
        self.assertEqual(second['cards'], first['cards'])
        self.assertEqual(second['apis']['vulkan']['value'], first['apis']['vulkan']['value'])

    def test_cli_apis_ask_again_only_for_the_api_the_cache_lacks(self):
        machine = Machine(self)
        broken = {'eglinfo'}

        def run(argv, **kwargs):
            tool = Path(argv[0]).name
            machine.commands.append([tool])
            if tool in broken:
                raise subprocess.TimeoutExpired(argv, 4)
            return subprocess.CompletedProcess(argv, 0, stdout=TWO_CARDS if tool == 'vulkaninfo' else EGL, stderr='')
        machine.run = run
        reply = machine.reply()
        self.assertEqual(machine.commands, [['vulkaninfo'], ['eglinfo']])
        self.assertFalse(reply['apis']['opengl']['supported'])
        self.assertEqual(reply['cards'][DGPU]['opengl_reason'], 'failed')
        machine.commands.clear()
        broken.clear()
        reply = machine.reply()
        self.assertEqual(machine.commands, [['eglinfo']])
        self.assertEqual((reply['cards'][IGPU]['vulkan'], reply['cards'][IGPU]['opengl']), ('1.4.318', '4.6'))

    def test_module_entrypoint_disabled_is_safe_without_patching_reader(self):
        output = io.StringIO()
        with mock.patch.object(sys, 'argv', ['gpu_info', '--json', '--apis', '--no-gpu']), \
                contextlib.redirect_stdout(output), warnings.catch_warnings():
            warnings.simplefilter('ignore', RuntimeWarning)
            with self.assertRaises(SystemExit) as exit_status:
                runpy.run_module('rog_monitor.gpu_info', run_name='__main__')
        self.assertEqual(exit_status.exception.code, 0)
        self.assertEqual(json.loads(output.getvalue())['state'], 'disabled')
