'use strict';
// Sidebar, Summary and GPU page for any graphics hardware: Intel, AMD and NVIDIA, alone or
// together. The real modules are driven through their public functions.
//
// Snapshot interface these tests rely on, in `gpu`:
// - `igpu` and `active` as today; `info.reason_code` tells about the NVIDIA card only.
// - `dgpu` exists only while an AMD or Intel card that is not integrated is asleep:
//   { vendor, state: 'suspended' }, with no readings. Such a card still exists and is a
//   dedicated one, even without a `kind`.
// - With `active`, `igpu` and `dgpu` all empty there is nothing to list when `reason_code`
//   is 'no_nvidia' (no graphics chip) or 'gpu_disabled' (graphics reading switched off).
//   Any other reason means an NVIDIA card without readings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const PageGpu = require(path.join(RENDERER_DIR, 'v25-page-gpu.js'));
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

const UHD = { vendor: 'intel', kind: 'integrated', name: 'Intel UHD Graphics', util: 8, util_source: 'awake', temp: null, power: 0.8, clock_mhz: 1550, shared_memory: true };
const RTX = { vendor: 'nvidia', name: 'RTX 4060', util: 3, temp: 58, power: 4, vram_used: 82, vram_total: 8188 };
const APU = { vendor: 'amd', kind: 'integrated', name: 'Radeon 780M', util: 12, temp: 48, power: 6.5 };
const RX = { vendor: 'amd', kind: 'dedicated', name: 'Radeon RX 7800 XT', util: 61, temp: 62, power: 180, vram_total: 16384 };
// A lone amdgpu chip carries no `kind`: the reader cannot tell which sort it is.
const LONE_AMD = { vendor: 'amd', name: 'Radeon RX 7600S', util: 37, temp: 50, power: 24.5 };
const ARC = { vendor: 'intel', kind: 'dedicated', name: 'Intel Arc A750', util: 55, temp: 58, power: 48, vram_total: 8192 };
const SLEEPING_AMD = { vendor: 'amd', state: 'suspended' };
const SLEEPING_ARC = { vendor: 'intel', state: 'suspended' };

const STATE_OF = { no_nvidia: 'unavailable', runtime_unknown: 'unavailable', dgpu_asleep: 'asleep', gpu_disabled: 'disabled' };

function snap({ igpu = null, active = null, dgpu, reason = null, mode = null, supported = [] }) {
  return {
    cpu: { model: 'Test CPU', package: 50 },
    cpu_watts: 20,
    gpu: {
      mode, pending: null, pending_action: null, supported, active, igpu,
      info: { state: STATE_OF[reason] || 'active', reason_code: reason },
      ...(dgpu ? { dgpu } : {}),
    },
  };
}

const TOPOLOGIES = {
  'Intel + NVIDIA awake': snap({ igpu: UHD, active: RTX }),
  'Intel + NVIDIA asleep': snap({ igpu: UHD, reason: 'dgpu_asleep' }),
  'Intel integrated alone': snap({ igpu: UHD, reason: 'no_nvidia' }),
  'AMD integrated + NVIDIA awake': snap({ igpu: APU, active: RTX }),
  'NVIDIA alone awake': snap({ active: RTX }),
  'NVIDIA alone asleep': snap({ reason: 'dgpu_asleep' }),
  'NVIDIA alone unreadable': snap({ reason: 'nvml_unavailable' }),
  'AMD alone awake': snap({ active: LONE_AMD, reason: 'no_nvidia' }),
  'AMD alone asleep': snap({ dgpu: SLEEPING_AMD, reason: 'no_nvidia' }),
  'Arc alone awake': snap({ active: ARC, reason: 'no_nvidia' }),
  'Arc alone asleep': snap({ dgpu: SLEEPING_ARC, reason: 'no_nvidia' }),
  'AMD + AMD awake': snap({ igpu: APU, active: RX, reason: 'no_nvidia' }),
  'AMD + AMD asleep': snap({ igpu: APU, dgpu: SLEEPING_AMD, reason: 'no_nvidia' }),
  'Intel + Arc awake': snap({ igpu: UHD, active: ARC, reason: 'no_nvidia' }),
  'Intel + Arc asleep': snap({ igpu: UHD, dgpu: SLEEPING_ARC, reason: 'no_nvidia' }),
  'AMD + Arc awake': snap({ igpu: APU, active: ARC, reason: 'no_nvidia' }),
  'Intel + AMD awake': snap({ igpu: UHD, active: LONE_AMD, reason: 'no_nvidia' }),
  'no graphics chip': snap({ reason: 'no_nvidia' }),
  'graphics reading disabled': snap({ reason: 'gpu_disabled' }),
};

const isGpu = (id) => id === 'g0' || id === 'g1';

/** The graphics entries of the sidebar as [id, subtitle, value]; the page list must match. */
function rows(snapshot) {
  const items = Shell.buildSidebarModel(snapshot, 'sum').flatMap((g) => g.items).filter((i) => isGpu(i.id));
  assert.deepEqual(Shell.visiblePages(snapshot).map((p) => p.id).filter(isGpu), items.map((i) => i.id));
  return items.map((i) => [i.id, i.subtitle, i.value]);
}

const page = (snapshot, index) => PageGpu.extractGpuModel(snapshot, index);
const hasChip = (model) => model.sleeping || model.vendor !== null;
const summary = (snapshot) => Summary.extractSummaryModel(snapshot).gpu;

function assertOneUnnamedEntry(snapshot, id) {
  const list = rows(snapshot);
  assert.deepEqual(list.map((r) => r[0]), [id]);
  assert.notEqual(list[0][1], 'Integrated', 'no phantom integrated chip');
  assert.equal(list[0][2], '', 'no numbers for a card without readings');
}

test('NVIDIA alone and asleep is one entry, the NVIDIA card', () => {
  const asleep = TOPOLOGIES['NVIDIA alone asleep'];
  assertOneUnnamedEntry(asleep, 'g1');
  const thumbs = Shell.extractThumbValues(asleep);
  assert.deepEqual([thumbs.g0, thumbs.g1], [null, null]);
});

for (const reason of ['nvml_unavailable', 'runtime_unknown', null]) {
  test(`NVIDIA alone without readings (reason ${reason}) is one entry`, () => {
    assertOneUnnamedEntry(snap({ reason }), 'g1');
  });
}

test('a computer with no graphics chip has no graphics entry', () => {
  const none = TOPOLOGIES['no graphics chip'];
  assert.deepEqual(rows(none), []);
  const thumbs = Shell.extractThumbValues(none);
  assert.deepEqual([thumbs.g0, thumbs.g1], [null, null]);
});

test('switched-off graphics reading lists no graphics entry', () => {
  assert.deepEqual(rows(TOPOLOGIES['graphics reading disabled']), []);
});

test('AMD alone or Arc alone is one entry on GPU 0', () => {
  assert.deepEqual(rows(TOPOLOGIES['AMD alone awake']), [['g0', 'Radeon RX 7600S', '37 % · 50 °C']]);
  assert.deepEqual(rows(TOPOLOGIES['Arc alone awake']), [['g0', 'Intel Arc A750', '55 % · 58 °C']]);
});

test('AMD alone stays one entry when the machine offers graphics modes', () => {
  const supported = ['Hybrid', 'AsusMuxDgpu'];
  const listed = snap({ active: LONE_AMD, reason: 'no_nvidia', mode: 'AsusMuxDgpu', supported });
  const list = rows(listed);
  assert.equal(list.length, 1);
  assert.equal(list[0][1], 'Radeon RX 7600S');
  const index = list[0][0] === 'g0' ? 0 : 1;
  assert.equal(page(listed, index).name, 'Radeon RX 7600S');
  assert.equal(hasChip(page(listed, 1 - index)), false);
});

test('AMD alone or Arc alone keeps its entry while asleep', () => {
  assertOneUnnamedEntry(TOPOLOGIES['AMD alone asleep'], 'g0');
  assertOneUnnamedEntry(TOPOLOGIES['Arc alone asleep'], 'g0');
});

test('Intel + NVIDIA stays exactly as before', () => {
  assert.deepEqual(rows(TOPOLOGIES['Intel + NVIDIA awake']),
    [['g0', 'Intel UHD Graphics', '8 %'], ['g1', 'RTX 4060', '3 % · 58 °C']]);
  assert.deepEqual(rows(TOPOLOGIES['Intel + NVIDIA asleep']),
    [['g0', 'Intel UHD Graphics', '8 %'], ['g1', 'Dedicated', '']]);
  assert.equal(summary(TOPOLOGIES['Intel + NVIDIA awake']).name, 'RTX 4060');
  const asleep = summary(TOPOLOGIES['Intel + NVIDIA asleep']);
  assert.deepEqual([asleep.name, asleep.usage, asleep.temp, asleep.power], [null, null, null, null]);
});

test('two chips are two entries, integrated first', () => {
  for (const [name, first, second] of [
    ['AMD + AMD awake', APU.name, RX.name],
    ['Intel + Arc awake', UHD.name, ARC.name],
    ['AMD + Arc awake', APU.name, ARC.name],
    ['AMD integrated + NVIDIA awake', APU.name, RTX.name],
    ['Intel + AMD awake', UHD.name, LONE_AMD.name],
  ]) {
    assert.deepEqual(rows(TOPOLOGIES[name]).map((r) => r.slice(0, 2)), [['g0', first], ['g1', second]], name);
  }
});

test('a sleeping AMD or Arc card keeps its entry next to the integrated chip', () => {
  for (const [name, first] of [['AMD + AMD asleep', APU.name], ['Intel + Arc asleep', UHD.name]]) {
    const list = rows(TOPOLOGIES[name]);
    assert.deepEqual(list.map((r) => r[0]), ['g0', 'g1'], name);
    assert.equal(list[0][1], first, name);
    assert.deepEqual(list[1].slice(1), ['Dedicated', ''], name);
  }
});

test('the GPU page shows a sleeping AMD or Arc card as suspended, with no numbers', () => {
  for (const [name, index, vendor] of [
    ['AMD + AMD asleep', 1, 'amd'], ['Intel + Arc asleep', 1, 'intel'],
    ['AMD alone asleep', 0, 'amd'], ['Arc alone asleep', 0, 'intel'],
  ]) {
    const model = page(TOPOLOGIES[name], index);
    assert.deepEqual([model.sleeping, model.vendor, model.kind], [true, vendor, 'dedicated'], name);
    assert.deepEqual([model.util, model.temp, model.power, model.clockMhz], [null, null, null, null], name);
    assert.equal(page(TOPOLOGIES[name], 1 - index).sleeping, false, name);
  }
});

test('sidebar and GPU page agree about which chip is GPU 0 and GPU 1', () => {
  for (const [name, snapshot] of Object.entries(TOPOLOGIES)) {
    const list = rows(snapshot);
    for (const index of [0, 1]) {
      const entry = list.find((r) => r[0] === `g${index}`);
      const model = page(snapshot, index);
      assert.equal(hasChip(model), Boolean(entry), `${name}: GPU ${index}`);
      if (entry && model.name) assert.equal(entry[1], model.name, `${name}: GPU ${index} name`);
    }
  }
});

test('Summary shows the integrated chip when it is the only one', () => {
  const gpu = summary(TOPOLOGIES['Intel integrated alone']);
  assert.deepEqual([gpu.present, gpu.name, gpu.usage, gpu.power, gpu.temp],
    [true, 'Intel UHD Graphics', 8, 0.8, null]);
});

test('Summary names the dedicated or only card, and never lends it another chip numbers', () => {
  for (const [name, expected] of [
    ['AMD alone awake', LONE_AMD.name], ['Arc alone awake', ARC.name], ['AMD + AMD awake', RX.name],
    ['Intel + Arc awake', ARC.name], ['AMD + Arc awake', ARC.name], ['Intel + AMD awake', LONE_AMD.name], ['NVIDIA alone awake', RTX.name],
  ]) {
    assert.equal(summary(TOPOLOGIES[name]).name, expected, name);
  }
  for (const name of Object.keys(TOPOLOGIES).filter((n) => /asleep|unreadable|no graphics|disabled/.test(n))) {
    const gpu = summary(TOPOLOGIES[name]);
    assert.deepEqual([gpu.name, gpu.usage, gpu.temp, gpu.power], [null, null, null, null], name);
  }
});

test('the page tests use the real shell, not a copy of its slot logic', () => {
  const text = fs.readFileSync(path.join(__dirname, 'v25-page-gpu-any.test.js'), 'utf8');
  assert.doesNotMatch(text, /function\s+\w*gpuSlots/i);
  assert.doesNotMatch(text, /wiring snippet/i);
});
