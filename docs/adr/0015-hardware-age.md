# ADR-0015: Hardware age and power-on hours

- Status: accepted
- Applies to: `src/rog_monitor/provenance.py`, `src/rog_monitor/provenance_view.py`, `tests/test_provenance.py`

## Context

Users inspecting a laptop's provenance ("My system" / anti-scam report) ask how old each major component is and how many hours it has been used. Hardware counters differ sharply by subsystem:

- **NVMe and SATA disks** record persistent power-on hours, power cycles, and unsafe shutdowns in SMART attributes / log pages (`nvme smart-log`, `smartctl -A` via the root helper cache).
- **Batteries** expose cycle counts (`cycle_count`), full-charge vs design capacity (`energy_full`, `energy_full_design`), and sometimes manufacture dates through `/sys/class/power_supply/BAT*`.
- **RAM modules** expose manufacture week/year, serial, and part number in SPD EEPROM (`ee1004`, `spd5118`, `decode-dimms`), with no lifetime operating-hour counter.
- **CPUs and GPUs** from Intel, AMD, and NVIDIA expose **no documented persistent lifetime operating-hour register**. CPU-Z, GPU-Z, Linux `coretemp`/MSRs, NVML/`nvidia-smi`, and `amdgpu` sysfs provide current uptime, thermals, and clocks, never cumulative chip power-on hours.

On Linux, the closest OS-level record of total machine power-on time is the systemd journal boot index (`journalctl --list-boots --no-pager -q -o json`), where each retained boot carries `first_entry` and `last_entry` timestamps in microseconds. Real-host inspection shows three caveats that must be handled explicitly:

1. **Retention bound:** the journal only covers boots still retained by the current OS installation.
2. **Suspend/sleep inclusion:** `last_entry - first_entry` spans wall-clock boot time, including time spent suspended/asleep.
3. **Clock-jump overlaps:** NTP steps or RTC adjustments can make consecutive boot spans overlap (for example, a previous boot ending after the next boot's `first_entry`), which would double-count hours if summed naively.

## Decision

1. **Never fabricate CPU or GPU lifetime hour counters:**
   - Keep `cpu_hours` and `gpu_hours` in `src/rog_monitor/provenance.py` as `None` with `confidence: "not_exposed"` and `note: "no_interface"`. Revisit only if a vendor ever documents a hardware counter.
2. **Use explicit per-part hardware sources where they exist:**
   - Read disk SMART power-on hours and power cycles from the app SMART cache (`disk_hours`, `disk_cycles`), battery cycles and health ratios from `/sys/class/power_supply/BAT*`, and treat RAM SPD manufacture dates as age clues without inventing hours.
3. **Derive system power-on hours from OS boot logs with interval clamping:**
   - Parse `first_entry` and `last_entry` (microseconds converted to integer seconds) from `journalctl --list-boots --no-pager -q -o json` in `ProvenanceReader._read_journal()`.
   - Normalize and merge overlapping or adjacent `(start_epoch_s, end_epoch_s)` spans using pure `merge_boot_intervals()` (ignoring non-positive or inverted `end <= start` intervals) before summing unique seconds.
   - When total merged seconds `> 0`, emit `system_boot_hours` (`group: "usage"`, `kind: "hours"`, `confidence: "kernel"`, `source: "journalctl --list-boots"`, `note: "journal_retained_includes_sleep"`), explicitly labeling retention and suspend/sleep caveats.
   - Pair OS boot-log hours with Rog-Monitor's own measured GPU time under load rather than claiming chip-level lifetime counters.

## Consequences

- **Honest provenance without double-counting:** clock-jump overlaps in `journalctl --list-boots` cannot inflate `system_boot_hours`, and users see exact source, confidence, retention, and sleep caveats.
- **Zero new dependencies and non-blocking reads:** `merge_boot_intervals()` uses pure Python stdlib inside the existing background-cached `_read_journal()` path.
- **Cross-platform alignment:** future Windows support can apply the same interval-merging rule to System Event Log `6005`/`6006` boot spans without changing the provenance field schema.

## Verification

- `PYTHONPATH=src python3 -m unittest tests.test_provenance tests.test_architecture_fitness tests.test_contract` verifies `merge_boot_intervals()` edge cases, overlapping journal JSON clamping, text-only/unreadable journal omission, `cpu_hours`/`gpu_hours` invariants, 8-language view rendering, layer rules (`ADR-0009`), and NDJSON contract compatibility.
- `node scripts/check-docs.mjs` validates documentation rules and absence of private paths.
- `nice -n 10 bash scripts/gate.sh --fast` validates fast lint, Python, and Node test gates.
