"""A browser hides the executable and the shared-page figures of its sandboxed processes: they
must still count as the browser, without counting the shared pages once per process."""

import os
import tempfile
import unittest
from pathlib import Path

from rog_monitor import memory_users
from rog_monitor.procs import PAGE_KB


class SandboxedProcessesTest(unittest.TestCase):
    def test_helpers_without_a_readable_executable_count_as_their_browser(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        proc = Path(tmp.name)
        (proc / "meminfo").write_text("MemTotal: 16777216 kB\n")

        def process(pid, name, ppid, rss, shared, exe=None):
            entry = proc / str(pid)
            entry.mkdir()
            fields = ["0"] * 30
            fields[0], fields[1], fields[21] = "S", str(ppid), str(rss * 1024 // PAGE_KB)
            (entry / "stat").write_text(f"{pid} ({name}) {' '.join(fields)}\n")
            pages = [rss, rss, shared]
            (entry / "statm").write_text(" ".join(str(mb * 1024 // PAGE_KB) for mb in pages))
            (entry / "cmdline").write_bytes(b"/usr/lib64/firefox/firefox\0-contentproc\0")
            if exe:
                os.symlink(exe, entry / "exe")

        process(10, "firefox", 1, 500, 100, exe="/usr/lib64/firefox/firefox")
        process(11, "Isolated Web Co", 10, 400, 150)
        process(12, "Web Content", 10, 300, 150)
        self.assertEqual(memory_users.read("ram", proc=proc)["programs"],
                         [{"name": "firefox", "count": 3, "mb": 800.0}])


if __name__ == "__main__":
    unittest.main()
