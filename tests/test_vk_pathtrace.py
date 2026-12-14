"""GPU stress by Vulkan path tracing: native/vk_pathtrace.c, gpu_pathtrace.py and the GPU run.

The C declarations are checked against the real Vulkan headers and the shader is rendered on a
software Vulkan device (Mesa lavapipe, with --allow-cpu) when those are installed; the rest runs
everywhere with fakes."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from rog_monitor import bench_view, benchmarks, gpu_pathtrace as gp  # noqa: E402
from rog_monitor.i18n import Translator  # noqa: E402

NATIVE = ROOT / "src" / "rog_monitor" / "native"
C_FILE = NATIVE / "vk_pathtrace.c"
CC = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
LINUX = sys.platform.startswith("linux")
HEADERS = Path("/usr/include/vulkan/vulkan.h").is_file()


def _built() -> str | None:
    if not (CC and LINUX):
        return None
    out = Path(tempfile.gettempdir()) / f"rog-test-vk_pathtrace-{os.getpid()}"
    if not out.exists():
        res = subprocess.run([CC, "-O2", "-std=c11", "-Wall", "-Wextra", "-Werror", "-o", str(out), str(C_FILE),
                              "-ldl", "-lm"], capture_output=True, text=True)
        if res.returncode != 0:
            raise AssertionError(res.stderr)
    return str(out)


def _software_vulkan(program: str) -> bool:
    res = subprocess.run([program, "probe", "--allow-cpu"], capture_output=True, text=True, timeout=30)
    return res.returncode == 0 and json.loads(res.stdout).get("ok") is True


class Source(unittest.TestCase):
    def test_ships_with_the_package_with_its_shader(self):
        src = gp.source_bytes()
        self.assertIsNotNone(src)
        self.assertIn(b"PATHTRACE_SPV[] = {\n    0x07230203u", src)  # SPIR-V magic, already embedded
        self.assertTrue((NATIVE / "pathtrace.comp").is_file())

    def test_no_ray_tracing_extension_is_needed(self):
        shader = (NATIVE / "pathtrace.comp").read_text()
        for word in ("GL_EXT_ray_query", "GL_EXT_ray_tracing", "accelerationStructure"):
            self.assertNotIn(word, shader)
        src = C_FILE.read_text()
        self.assertNotIn("VK_KHR_ray", src)
        self.assertNotIn("#include <vulkan", src)  # builds with no Vulkan headers

    @unittest.skipUnless(shutil.which("glslangValidator"), "glslangValidator not installed")
    def test_embedded_spirv_matches_the_shader(self):
        res = subprocess.run([sys.executable, str(ROOT / "scripts" / "gen-pathtrace-spv.py"), "--check"],
                             capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    @unittest.skipUnless(CC and HEADERS, "C compiler or Vulkan headers not installed")
    def test_declarations_match_the_vulkan_headers(self):
        pairs = {
            "RmApplicationInfo": ("VkApplicationInfo", ["pApplicationName", "apiVersion"]),
            "RmInstanceCreateInfo": ("VkInstanceCreateInfo", ["pApplicationInfo", "ppEnabledExtensionNames"]),
            "RmPhysicalDeviceProperties": ("VkPhysicalDeviceProperties", ["deviceType", "deviceName", "pipelineCacheUUID"]),
            "RmQueueFamilyProperties": ("VkQueueFamilyProperties", ["queueFlags", "minImageTransferGranularity"]),
            "RmPhysicalDeviceMemoryProperties": ("VkPhysicalDeviceMemoryProperties", ["memoryTypes", "memoryHeapCount", "memoryHeaps"]),
            "RmDeviceQueueCreateInfo": ("VkDeviceQueueCreateInfo", ["queueFamilyIndex", "pQueuePriorities"]),
            "RmDeviceCreateInfo": ("VkDeviceCreateInfo", ["pQueueCreateInfos", "pEnabledFeatures"]),
            "RmBufferCreateInfo": ("VkBufferCreateInfo", ["size", "usage", "sharingMode", "pQueueFamilyIndices"]),
            "RmMemoryRequirements": ("VkMemoryRequirements", ["alignment", "memoryTypeBits"]),
            "RmMemoryAllocateInfo": ("VkMemoryAllocateInfo", ["allocationSize", "memoryTypeIndex"]),
            "RmShaderModuleCreateInfo": ("VkShaderModuleCreateInfo", ["codeSize", "pCode"]),
            "RmDescriptorSetLayoutBinding": ("VkDescriptorSetLayoutBinding", ["stageFlags", "pImmutableSamplers"]),
            "RmDescriptorSetLayoutCreateInfo": ("VkDescriptorSetLayoutCreateInfo", ["bindingCount", "pBindings"]),
            "RmPushConstantRange": ("VkPushConstantRange", ["offset", "size"]),
            "RmPipelineLayoutCreateInfo": ("VkPipelineLayoutCreateInfo", ["pSetLayouts", "pPushConstantRanges"]),
            "RmPipelineShaderStageCreateInfo": ("VkPipelineShaderStageCreateInfo", ["stage", "module", "pName"]),
            "RmComputePipelineCreateInfo": ("VkComputePipelineCreateInfo", ["stage", "layout", "basePipelineIndex"]),
            "RmDescriptorPoolSize": ("VkDescriptorPoolSize", ["descriptorCount"]),
            "RmDescriptorPoolCreateInfo": ("VkDescriptorPoolCreateInfo", ["maxSets", "pPoolSizes"]),
            "RmDescriptorSetAllocateInfo": ("VkDescriptorSetAllocateInfo", ["descriptorPool", "pSetLayouts"]),
            "RmDescriptorBufferInfo": ("VkDescriptorBufferInfo", ["offset", "range"]),
            "RmWriteDescriptorSet": ("VkWriteDescriptorSet", ["dstSet", "descriptorType", "pBufferInfo", "pTexelBufferView"]),
            "RmCommandPoolCreateInfo": ("VkCommandPoolCreateInfo", ["queueFamilyIndex"]),
            "RmCommandBufferAllocateInfo": ("VkCommandBufferAllocateInfo", ["commandPool", "level", "commandBufferCount"]),
            "RmCommandBufferBeginInfo": ("VkCommandBufferBeginInfo", ["flags", "pInheritanceInfo"]),
            "RmSubmitInfo": ("VkSubmitInfo", ["pWaitDstStageMask", "pCommandBuffers", "pSignalSemaphores"]),
            "RmFenceCreateInfo": ("VkFenceCreateInfo", ["flags"]),
            "RmMemoryBarrier": ("VkMemoryBarrier", ["srcAccessMask", "dstAccessMask"]),
            "RmBufferCopy": ("VkBufferCopy", ["dstOffset", "size"]),
        }
        consts = {
            "RM_ST_APPLICATION_INFO": "VK_STRUCTURE_TYPE_APPLICATION_INFO",
            "RM_ST_INSTANCE_CREATE_INFO": "VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO",
            "RM_ST_DEVICE_QUEUE_CREATE_INFO": "VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO",
            "RM_ST_DEVICE_CREATE_INFO": "VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO",
            "RM_ST_SUBMIT_INFO": "VK_STRUCTURE_TYPE_SUBMIT_INFO",
            "RM_ST_MEMORY_ALLOCATE_INFO": "VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO",
            "RM_ST_FENCE_CREATE_INFO": "VK_STRUCTURE_TYPE_FENCE_CREATE_INFO",
            "RM_ST_BUFFER_CREATE_INFO": "VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO",
            "RM_ST_SHADER_MODULE_CREATE_INFO": "VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO",
            "RM_ST_PIPELINE_SHADER_STAGE_CREATE_INFO": "VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO",
            "RM_ST_COMPUTE_PIPELINE_CREATE_INFO": "VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO",
            "RM_ST_PIPELINE_LAYOUT_CREATE_INFO": "VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO",
            "RM_ST_DESCRIPTOR_SET_LAYOUT_CREATE_INFO": "VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO",
            "RM_ST_DESCRIPTOR_POOL_CREATE_INFO": "VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO",
            "RM_ST_DESCRIPTOR_SET_ALLOCATE_INFO": "VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO",
            "RM_ST_WRITE_DESCRIPTOR_SET": "VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET",
            "RM_ST_COMMAND_POOL_CREATE_INFO": "VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO",
            "RM_ST_COMMAND_BUFFER_ALLOCATE_INFO": "VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO",
            "RM_ST_COMMAND_BUFFER_BEGIN_INFO": "VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO",
            "RM_ST_MEMORY_BARRIER": "VK_STRUCTURE_TYPE_MEMORY_BARRIER",
            "RM_DEVICE_TYPE_INTEGRATED_GPU": "VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU",
            "RM_DEVICE_TYPE_DISCRETE_GPU": "VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU",
            "RM_DEVICE_TYPE_VIRTUAL_GPU": "VK_PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU",
            "RM_DEVICE_TYPE_CPU": "VK_PHYSICAL_DEVICE_TYPE_CPU",
            "RM_QUEUE_COMPUTE_BIT": "VK_QUEUE_COMPUTE_BIT",
            "RM_MEMORY_DEVICE_LOCAL": "VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT",
            "RM_MEMORY_HOST_VISIBLE": "VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT",
            "RM_MEMORY_HOST_COHERENT": "VK_MEMORY_PROPERTY_HOST_COHERENT_BIT",
            "RM_BUFFER_USAGE_TRANSFER_SRC": "VK_BUFFER_USAGE_TRANSFER_SRC_BIT",
            "RM_BUFFER_USAGE_TRANSFER_DST": "VK_BUFFER_USAGE_TRANSFER_DST_BIT",
            "RM_BUFFER_USAGE_STORAGE": "VK_BUFFER_USAGE_STORAGE_BUFFER_BIT",
            "RM_DESCRIPTOR_STORAGE_BUFFER": "VK_DESCRIPTOR_TYPE_STORAGE_BUFFER",
            "RM_SHADER_STAGE_COMPUTE": "VK_SHADER_STAGE_COMPUTE_BIT",
            "RM_PIPELINE_BIND_POINT_COMPUTE": "VK_PIPELINE_BIND_POINT_COMPUTE",
            "RM_COMMAND_POOL_RESET_COMMAND_BUFFER": "VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT",
            "RM_COMMAND_BUFFER_ONE_TIME_SUBMIT": "VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT",
            "RM_STAGE_COMPUTE_SHADER": "VK_PIPELINE_STAGE_COMPUTE_SHADER_BIT",
            "RM_STAGE_TRANSFER": "VK_PIPELINE_STAGE_TRANSFER_BIT",
            "RM_STAGE_HOST": "VK_PIPELINE_STAGE_HOST_BIT",
            "RM_ACCESS_SHADER_READ": "VK_ACCESS_SHADER_READ_BIT",
            "RM_ACCESS_SHADER_WRITE": "VK_ACCESS_SHADER_WRITE_BIT",
            "RM_ACCESS_TRANSFER_READ": "VK_ACCESS_TRANSFER_READ_BIT",
            "RM_ACCESS_TRANSFER_WRITE": "VK_ACCESS_TRANSFER_WRITE_BIT",
            "RM_ACCESS_HOST_READ": "VK_ACCESS_HOST_READ_BIT",
            "RM_TIMEOUT": "VK_TIMEOUT",
            "RM_API_1_0": "VK_API_VERSION_1_0",
        }
        lines = ["#define main rm_vk_pathtrace_main", f'#include "{C_FILE}"', "#undef main",
                 "#include <vulkan/vulkan.h>"]
        for rm, (vkname, fields) in pairs.items():
            lines.append(f'_Static_assert(sizeof({rm}) == sizeof({vkname}), "size {rm}");')
            lines.append(f'_Static_assert(_Alignof({rm}) == _Alignof({vkname}), "align {rm}");')
            for f in fields + (["sType", "pNext"] if "sType" in _fields_of(vkname) else []):
                lines.append(f'_Static_assert(offsetof({rm}, {f}) == offsetof({vkname}, {f}), "{rm}.{f}");')
        for rm, vkname in consts.items():
            lines.append(f'_Static_assert((long long)({rm}) == (long long)({vkname}), "{rm}");')
        lines.append("int main(void) { return 0; }")
        with tempfile.TemporaryDirectory(prefix="rog-vk-layout-") as tmp:
            src = Path(tmp) / "layout.c"
            src.write_text("\n".join(lines) + "\n")
            res = subprocess.run([CC, "-std=c11", "-fsyntax-only", str(src)], capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr[-3000:])


NO_STYPE = {"VkPhysicalDeviceProperties", "VkQueueFamilyProperties", "VkPhysicalDeviceMemoryProperties",
            "VkMemoryRequirements", "VkDescriptorSetLayoutBinding", "VkPushConstantRange",
            "VkDescriptorPoolSize", "VkDescriptorBufferInfo", "VkBufferCopy"}


def _fields_of(vkname: str) -> str:
    return "" if vkname in NO_STYPE else "sType"


@unittest.skipUnless(CC and LINUX, "needs a C compiler on Linux")
class NativeProgram(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.program = _built()

    @classmethod
    def tearDownClass(cls):
        if cls.program:
            Path(cls.program).unlink(missing_ok=True)

    def test_builds_warning_free_without_vulkan_headers(self):
        self.assertTrue(os.access(self.program, os.X_OK))

    def test_probe_answers_one_json_line(self):
        res = subprocess.run([self.program, "probe"], capture_output=True, text=True, timeout=30)
        info = json.loads(res.stdout.strip().splitlines()[0])
        if info["ok"]:
            self.assertNotEqual(info["type"], "cpu")  # a software device is never picked by default
        else:
            self.assertIn(info["reason"], gp.REASONS)

    def test_usage_on_unknown_command(self):
        res = subprocess.run([self.program, "nope"], capture_output=True, text=True, timeout=10)
        self.assertEqual(res.returncode, 64)

    def test_renders_a_finite_lit_image_on_a_software_device(self):
        if not _software_vulkan(self.program):
            self.skipTest("no software Vulkan device (install mesa-vulkan-drivers)")
        res = subprocess.run([self.program, "check", "--allow-cpu", "--width", "48", "--height", "32",
                              "--frames", "3"], capture_output=True, text=True, timeout=120)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        info = json.loads(res.stdout)
        self.assertTrue(info["ok"])
        self.assertEqual(info["not_finite"], 0)
        self.assertEqual(info["full_samples"], 48 * 32)   # every pixel got every frame
        self.assertGreater(info["lit"], 48 * 32 * 0.9)
        self.assertTrue(0.05 < info["mean"] < 5.0, info["mean"])
        self.assertGreater(info["triangles"], 30000)
        self.assertLessEqual(info["bvh_depth"], 40)
        self.assertGreater(info["bvh_nodes"], info["triangles"] // 8)

    def test_run_publishes_a_growing_counter_and_stops_on_sigterm(self):
        if not _software_vulkan(self.program):
            self.skipTest("no software Vulkan device (install mesa-vulkan-drivers)")
        load = benchmarks._PathTraceLoad([self.program, "run", "--width", "32", "--height", "24", "--allow-cpu"])
        load.start()
        try:
            import time
            deadline = time.monotonic() + 60
            first = 0
            while time.monotonic() < deadline and not first:
                first = load.work() or 0
                time.sleep(0.2)
            self.assertGreater(first, 0)
            time.sleep(1.0)
            self.assertGreater(load.work(), first)
            self.assertTrue(load.alive())
        finally:
            load.stop()
        self.assertFalse(load.alive())
        self.assertEqual(load.info.get("type"), "cpu")
        self.assertGreater(load.info.get("triangles", 0), 30000)


class Build(unittest.TestCase):
    def test_only_linux_for_now(self):
        self.assertEqual(gp.build(system="Windows")[2], "unsupported_os")
        self.assertEqual(gp.build(system="Darwin")[2], "unsupported_os")

    def test_no_compiler(self):
        self.assertEqual(gp.build(which=lambda _n: None, system="Linux"), (None, None, "no_compiler"))

    def test_builds_once_into_the_cache_with_dl_and_m(self):
        calls = []
        with tempfile.TemporaryDirectory() as cache:
            env = {"XDG_CACHE_HOME": cache}

            def run(argv, **_kw):
                calls.append(argv)
                Path(argv[argv.index("-o") + 1]).write_bytes(b"#!/bin/sh\n")
                return types.SimpleNamespace(returncode=0)

            prog, name, why = gp.build(env=env, which=lambda n: "/usr/bin/" + n, run=run, system="Linux")
            self.assertIsNone(why)
            self.assertEqual(name, "cc")
            self.assertTrue(prog.startswith(cache))
            self.assertEqual(calls[0][-2:], ["-ldl", "-lm"])
            again = gp.build(env=env, which=lambda n: "/usr/bin/" + n, run=run, system="Linux")
            self.assertEqual(again[0], prog)
            self.assertEqual(len(calls), 1)

    def test_build_failure_is_reported(self):
        with tempfile.TemporaryDirectory() as cache:
            out = gp.build(env={"XDG_CACHE_HOME": cache}, which=lambda n: "/usr/bin/" + n,
                           run=lambda *a, **k: types.SimpleNamespace(returncode=1), system="Linux")
        self.assertEqual(out, (None, "cc", "build_failed"))


class Probe(unittest.TestCase):
    def _run(self, stdout, code=0):
        return lambda *a, **k: types.SimpleNamespace(returncode=code, stdout=stdout)

    def test_device(self):
        info = gp.probe("/x", self._run('{"ok":true,"device":"RTX","type":"discrete","vendor":"0x10de"}\n'))
        self.assertEqual((info["ok"], info["device"], info["type"]), (True, "RTX", "discrete"))

    def test_known_and_unknown_reasons(self):
        self.assertEqual(gp.probe("/x", self._run('{"ok":false,"reason":"only_cpu_device"}', 2))["reason"],
                         "only_cpu_device")
        self.assertEqual(gp.probe("/x", self._run('{"ok":false,"reason":"<b>evil</b>"}', 2))["reason"],
                         "probe_failed")
        self.assertEqual(gp.probe("/x", self._run("garbage"))["reason"], "probe_failed")
        self.assertEqual(gp.probe("/x", self._run(""))["reason"], "probe_failed")

    def test_prepare_passes_the_reason(self):
        with tempfile.TemporaryDirectory() as cache:
            out = gp.prepare(env={"XDG_CACHE_HOME": cache}, which=lambda _n: None, system="Linux")
        self.assertEqual((out["program"], out["reason"]), (None, "no_compiler"))

    def test_run_argv(self):
        self.assertEqual(gp.run_argv("/p"), ["/p", "run", "--width", "1920", "--height", "1080", "--bounces", "4"])


FAKE_TRACER = (
    "import os, struct, sys, time\n"
    "print('{\"ok\":true,\"device\":\"Fake GPU\",\"type\":\"discrete\",\"triangles\":39682,"
    "\"bvh_nodes\":25103,\"bvh_depth\":20}', flush=True)\n"
    "fd = os.open(sys.argv[-1], os.O_WRONLY | os.O_CREAT, 0o600)\n"
    "done = 0\n"
    "while True:\n"
    "    done += 1000000\n"
    "    os.pwrite(fd, struct.pack('<Q', done), 0)\n"
    "    time.sleep(0.05)\n"
)


class GpuRun(unittest.TestCase):
    def setUp(self):
        self._prepare = gp.prepare
        self._plan = benchmarks._gpu_load_plan

    def tearDown(self):
        gp.prepare = self._prepare
        benchmarks._gpu_load_plan = self._plan

    def test_path_tracer_first(self):
        gp.prepare = lambda **_k: {"program": "/p", "device": "RTX 4060", "type": "discrete", "compiler": "cc"}
        load, label, extra = benchmarks._gpu_load(env={})
        self.assertIsInstance(load, benchmarks._PathTraceLoad)
        self.assertIn("RTX 4060", label)
        self.assertTrue(extra["pathtrace"]["used"])
        self.assertFalse(extra["pathtrace"]["rt_cores"])
        self.assertEqual(load.argv[:2], ["/p", "run"])

    def test_demos_when_it_cannot_run_and_says_why(self):
        gp.prepare = lambda **_k: {"program": None, "reason": "no_compiler", "compiler": None}
        benchmarks._gpu_load_plan = lambda: ([["/usr/bin/vkcube"]], "vkcube")
        load, label, extra = benchmarks._gpu_load(env={})
        self.assertIsInstance(load, benchmarks._GpuLoad)
        self.assertEqual(extra["pathtrace"], {"used": False, "reason": "no_compiler", "compiler": None})

    def test_demos_on_request(self):
        gp.prepare = lambda **_k: self.fail("must not build")
        benchmarks._gpu_load_plan = lambda: ([["/usr/bin/vkcube"]], "vkcube")
        _load, _label, extra = benchmarks._gpu_load(env={"ROG_MONITOR_GPU_LOAD": "demos"})
        self.assertEqual(extra["pathtrace"]["reason"], "disabled")

    def test_nothing_at_all(self):
        gp.prepare = lambda **_k: {"program": None, "reason": "no_compiler"}
        benchmarks._gpu_load_plan = lambda: None
        res = benchmarks.run_gpu_benchmark(seconds=1, warmup=0, cooldown=0)
        self.assertFalse(res["ok"])
        self.assertEqual(res["pathtrace"]["reason"], "no_compiler")

    def test_a_traced_run_has_a_throughput_in_paths(self):
        load = benchmarks._PathTraceLoad([sys.executable, "-c", FAKE_TRACER])
        orig = benchmarks._gpu_load
        benchmarks._gpu_load = lambda env=None: (load, "Vulkan path tracing · Fake GPU", {
            "instances": 1, "pathtrace": {"used": True, "device": "Fake GPU", "width": 1920, "height": 1080,
                                          "bounces": 4, "rt_cores": False}})
        try:
            res = benchmarks.run_gpu_benchmark(seconds=3, warmup=1, reps=1, cooldown=0)
        finally:
            benchmarks._gpu_load = orig
        self.assertTrue(res["ok"], res.get("err"))
        self.assertEqual(res["throughput"]["unit"], "paths/s")
        self.assertGreater(res["throughput"]["score_ips"], 1e6)
        self.assertEqual(res["pathtrace"]["triangles"], 39682)
        self.assertEqual(res["verdict"]["signals"]["drop_metric"], "throughput")
        text = bench_view.render_text(res, Translator("en"))
        self.assertIn("M paths/s", text)
        self.assertIn("no RT cores used", text)

    def test_a_tracer_that_never_renders_is_an_error(self):
        load = benchmarks._PathTraceLoad([sys.executable, "-c",
                                          "print('{\"ok\":false,\"reason\":\"device_lost\"}')"])
        orig = benchmarks._gpu_load
        benchmarks._gpu_load = lambda env=None: (load, "x", {"instances": 1, "pathtrace": {"used": True}})
        try:
            res = benchmarks.run_gpu_benchmark(seconds=2, warmup=0, reps=1, cooldown=0)
        finally:
            benchmarks._gpu_load = orig
        self.assertFalse(res["ok"])
        self.assertIn("device_lost", res["err"])


class View(unittest.TestCase):
    def test_rate_and_lines(self):
        self.assertEqual(bench_view.fmt_rate(123_456_789, "paths/s"), "123.46 M paths/s")
        t = Translator("es")
        self.assertEqual(bench_view.pathtrace_lines(None, t), [])
        self.assertIn("no_compiler", bench_view.pathtrace_lines({"used": False, "reason": "no_compiler"}, t)[0])
        line = bench_view.pathtrace_lines({"used": True, "device": "RTX", "triangles": 39682, "bvh_nodes": 25103,
                                           "width": 1920, "height": 1080, "bounces": 4}, t)[0]
        self.assertIn("39682", line)
        self.assertIn("no usa núcleos RT", line)


if __name__ == "__main__":
    unittest.main()
