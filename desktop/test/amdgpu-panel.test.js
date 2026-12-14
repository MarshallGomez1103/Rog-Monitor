'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const amd = require('../renderer/amdgpu-panel');

const card = {
  card: 'card1', name: 'Radeon RX 7600S', power_cap_w: 85.4, power_cap_min_w: 45, power_cap_max_w: 100.9,
  power_cap_default_w: 90, perf_level: 'auto', perf_levels: ['auto', 'low', 'high', 'manual'], vram_mb: 8176,
};

test('cardView: range from the kernel, rounded inward; unknown levels dropped', () => {
  const v = amd.cardView(card);
  assert.equal(v.canCap, true);
  assert.deepEqual([v.min, v.max, v.cur, v.def], [45, 100, 85, 90]);
  assert.deepEqual(v.levels, ['auto', 'low', 'high']);
  assert.equal(v.level, 'auto');
});

test('cardView: no min/max means no power-limit control', () => {
  const v = amd.cardView({ card: 'card0', power_cap_w: 50, perf_level: 'manual' });
  assert.equal(v.canCap, false);
  assert.equal(v.canLevel, false);
  assert.equal(amd.capRequest(v, 50), null);
  assert.equal(amd.resetRequest(v), null);
});

test('requests stay inside the card range and the known levels', () => {
  const v = amd.cardView(card);
  assert.deepEqual(amd.capRequest(v, 60), { card: 'card1', action: 'power-cap', value: 60 });
  assert.equal(amd.capRequest(v, 44), null);
  assert.equal(amd.capRequest(v, 101), null);
  assert.equal(amd.capRequest(v, 60.5), null);
  assert.deepEqual(amd.resetRequest(v), { card: 'card1', action: 'power-cap-reset', value: null });
  assert.deepEqual(amd.levelRequest(v, 'low'), { card: 'card1', action: 'perf-level', value: 'low' });
  assert.equal(amd.levelRequest(v, 'manual'), null);
});

test('the panel is loaded before power.js and every request passes priv.amdgpuArgs', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('amdgpu-panel.js') > 0 && html.indexOf('amdgpu-panel.js') < html.indexOf('power.js'));
  const priv = require('../priv');
  const v = amd.cardView(card);
  for (const r of [amd.capRequest(v, 70), amd.resetRequest(v), amd.levelRequest(v, 'high')]) {
    assert.ok(priv.amdgpuArgs(r.card, r.action, r.value), JSON.stringify(r));
  }
});
