"""Story F-8 (performance): 50 servers at once stay cheap for the client.

The real interval is 2 s; here every fake server sends a full snapshot every
0.5 s, four times the real rate, and the client's own CPU time is measured
while all 50 are online. Budget: under 3% of one core at the real rate, so
under 12% here.
"""
import json
import os
import sys
import time
import unittest

from rog_monitor import fleet, fleet_runner

from test_fleet_runner import SNAP, Base, wait_for


@unittest.skipIf(os.name == "nt", "the fake ssh is a POSIX shell script")
class FiftyServers(Base):
    def test_f8_fifty_servers_cost_the_client_little(self):
        self.collector.write_text(
            "import sys,time\n"
            f"line = {json.dumps(json.dumps(json.loads(SNAP)))}\n"
            "for _ in range(400):\n"
            "    print(line, flush=True); time.sleep(0.5)\n")
        self.sha = fleet_runner.file_sha256(self.collector)
        servers = [fleet.Server.from_dict({"alias": f"s{i:02}", "host": f"h{i}", "user": "u"})
                   for i in range(50)]
        f = fleet_runner.Fleet(servers, collector=(self.collector, self.sha), ssh=self.ssh,
                               known_hosts=self.kh, interval=0.5, max_opening=16)
        started = time.monotonic()
        f.start()
        try:
            ok = wait_for(lambda: all(r["state"] == "online" for r in f.rows()), 90)
            self.assertTrue(ok, sorted({(r["state"], r["error"]) for r in f.rows()}))
            all_online = time.monotonic() - started
            time.sleep(1.0)                      # let the start-up settle
            cpu0, wall0 = time.process_time(), time.monotonic()
            time.sleep(4.0)
            rows = f.rows()                      # what the TUI reads every frame
            cpu = time.process_time() - cpu0
            wall = time.monotonic() - wall0
            share = cpu / wall
            sys.stderr.write(f"\n[perf] 50 servers online in {all_online:.1f} s; client CPU "
                             f"{share * 100:.1f}% of one core at 4x the real rate\n")
            self.assertTrue(all(r["card"] for r in rows))
            self.assertLess(share, 0.12)
        finally:
            f.stop()
        self.assertTrue(wait_for(lambda: not any(f.link(s.alias).alive() for s in servers), 15))


if __name__ == "__main__":
    unittest.main()
