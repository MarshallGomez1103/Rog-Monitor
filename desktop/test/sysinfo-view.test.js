'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'sysinfo-view.js');
const M = require(file);
const U = require('../renderer/ui-utils.js');

const f = (id, group, value, kind, confidence, extra = {}) =>
  ({ id, group, value, kind, source: '/sys/x/' + id, confidence, note: null, ...extra });
const snapshot = () => ({ provenance: { ts_epoch: 1, fields: [
  f('sys_vendor', 'machine', 'ASUSTeK <COMPUTER>', 'text', 'hardware'),
  f('serial', 'machine', null, 'text', 'not_exposed', { note: 'needs_root' }),
  f('bios_date', 'machine', '2024-03-01', 'text', 'hardware', { note: 'bios_changes' }),
  f('os_install_estimate', 'age', Date.UTC(2024, 4, 10, 12) / 1000, 'date', 'kernel', { note: 'earliest' }),
  f('uptime', 'age', 90061, 'seconds', 'kernel'),
  f('cpu_hours', 'usage', null, 'hours', 'not_exposed', { note: 'no_interface', source: '' }),
  f('gpu_hours', 'usage', null, 'hours', 'hardware', { note: 'no_interface' }),
  f('disk_hours', 'usage', 12345, 'hours', 'hardware', { device: 'nvme0n1', age_s: 7200, stale: false, note: 'smart_cache' }),
  f('disk_cycles', 'usage', 812, 'count', 'hardware', { device: 'nvme0n1', age_s: 100000, stale: true }),
  f('battery_cycles', 'battery', 0, 'count', 'hardware', { note: 'may_be_unreported' }),
  f('battery_energy_full', 'battery', 70.12, 'wh', 'hardware'),
  f('battery_energy_design', 'battery', 4000, 'mah', 'hardware'),
  f('battery_health', 'battery', 87.6, 'percent', 'hardware'),
  f('weird', 'nogroup', 1, 'text', 'hardware'),
  null,
] } });

test('groups in order, formatted values and confidence never invented', () => {
  const vm1 = M.viewModel(snapshot(), null);
  assert.equal(vm1.empty, false);
  assert.deepEqual(vm1.groups.map((g) => g.id), ['machine', 'age', 'usage', 'battery']);
  const rows = Object.fromEntries(vm1.groups.flatMap((g) => g.rows).map((r) => [r.id + (r.device || ''), r]));
  assert.equal(rows.sys_vendor.confLabel, 'Hardware-reported');
  assert.equal(rows.serial.value, '—');
  assert.equal(rows.serial.confidence, 'not_exposed');
  assert.equal(rows.serial.note, 'Needs root; not read.');
  assert.equal(rows.uptime.value, '1 d 1 h 1 min');
  assert.equal(rows.os_install_estimate.value, '2024-05-10');
  assert.equal(rows.os_install_estimate.confLabel, 'Kernel/OS estimate');
  // a null value is "not exposed" even if the backend says otherwise
  assert.equal(rows.gpu_hours.confidence, 'not_exposed');
  assert.ok(rows.cpu_hours.note.includes('lifetime-hours'));
  assert.equal(rows.disk_hoursnvme0n1.label, 'Power-on hours · nvme0n1');
  assert.equal(rows.disk_hoursnvme0n1.value, '12 345 h');
  assert.equal(rows.disk_hoursnvme0n1.ago, 'read 2 h ago');
  assert.equal(rows.disk_cyclesnvme0n1.ago, 'read 1 d ago');
  assert.equal(rows.disk_cyclesnvme0n1.stale, true);
  assert.equal(rows.battery_cycles.value, '0');
  assert.ok(rows.battery_cycles.note.startsWith('0 can mean'));
  assert.equal(rows.battery_energy_full.value, '70.12 Wh');
  assert.equal(rows.battery_energy_design.value, '4000 mAh');
  assert.equal(rows.battery_health.value, '87.6 %');
  assert.equal(rows.weird, undefined);
});

test('formatValue: minutes, non-finite values and injected translation', () => {
  assert.equal(M.formatValue({ value: Infinity, kind: 'hours' }), '—');
  assert.equal(M.formatValue({ value: 'x', kind: 'text' }), 'x');
  const t = (key, vars) => (key === 'prov.duration' ? `${vars.days}d` : key === 'prov.f.sys_vendor' ? 'Fabricante' : key);
  assert.equal(M.formatValue({ value: 200000, kind: 'seconds' }, t), '2d');
  const r = M.viewModel(snapshot(), t).groups[0].rows[0];
  assert.equal(r.label, 'Fabricante');
  const ago = M.viewModel({ provenance: { fields: [f('disk_hours', 'usage', 1, 'hours', 'hardware', { age_s: 30 })] } }, null);
  assert.equal(ago.groups[0].rows[0].ago, 'read 1 min ago');
});

test('render escapes the hardware text and shows source, note and stale', () => {
  const html = M.render(snapshot(), null);
  assert.ok(html.includes('ASUSTeK &lt;COMPUTER&gt;'));
  assert.ok(!html.includes('<COMPUTER>'));
  assert.ok(html.includes('Source: /sys/x/sys_vendor'));
  assert.ok(html.includes('data-conf="not_exposed"'));
  assert.ok(html.includes('sysinfo-stale'));
  assert.ok(html.includes('Changes when the BIOS is updated.'));
  assert.equal(M.viewModel({}, null).empty, true);
  assert.ok(M.render({ provenance: { fields: 'x' } }, null).includes('Not exposed'));
});

test('text table: 8 languages with no gaps', () => {
  const src = fs.readFileSync(file, 'utf8');
  const words = JSON.parse('{' + src.split('/* WORDS:BEGIN */')[1].split('/* WORDS:END */')[0]
    .replace(/^\s*const WORDS = \{/, '').replace(/\};\s*$/, '') + '}');
  for (const [key, values] of Object.entries(words)) {
    assert.equal(values.length, 8, key);
    values.forEach((v) => assert.ok(typeof v === 'string' && v.trim(), key));
  }
});

function browser() {
  const ids = new Map(), listeners = {}, stats = [], changes = [];
  const document = { readyState: 'loading', getElementById: (id) => ids.get(id), activeElement: null,
    addEventListener: (key, fn) => { (listeners[key] ||= []).push(fn); } };
  function element() {
    const classes = new Set(), callbacks = {};
    const node = { dataset: {}, textContent: '', isConnected: true,
      classList: { add: (v) => classes.add(v), remove: (v) => classes.delete(v), contains: (v) => classes.has(v) },
      setAttribute() {}, appendChild() {}, focus() { document.activeElement = node; },
      querySelector: (selector) => ids.get(selector.slice(1)),
      addEventListener: (key, fn) => { (callbacks[key] ||= []).push(fn); },
      dispatch(key, event = {}) { for (const fn of callbacks[key] || []) fn({ target: node, ...event }); } };
    Object.defineProperty(node, 'id', { set(id) { ids.set(id, node); } });
    Object.defineProperty(node, 'className', { set(value) { value.split(' ').forEach((v) => classes.add(v)); } });
    let html = '';
    Object.defineProperty(node, 'innerHTML', { get() { return html; }, set(value) { html = value; for (const [, id] of value.matchAll(/id="([^"]+)"/g)) element().id = id; } });
    return node;
  }
  document.createElement = element; document.body = element(); document.activeElement = element();
  const button = element(); button.id = 'sysinfo-btn';
  const window = { RogUiUtils: U, t: null, i18n: { register() {}, onChange: (fn) => changes.push(fn) },
    rog: { onStats: (fn) => stats.push(fn) } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document }, { filename: file });
  window.RogSysInfo.init(); window.RogSysInfo.init();
  return { document, button, get: (id) => ids.get('sysinfo-' + id), api: window.RogSysInfo, changes,
    push(data) { stats.forEach((fn) => fn(data)); },
    key(key) { const e = { key, preventDefault() { this.prevented = true; } }; (listeners.keydown || []).forEach((fn) => fn(e)); return e; },
    subscribers: () => stats.length };
}

test('modal: the menu button opens, ticks refresh only while open, closes by button/backdrop/Escape with focus', () => {
  const b = browser();
  assert.equal(b.subscribers(), 1);
  b.push(snapshot());
  b.button.dispatch('click');
  assert.equal(b.get('modal').classList.contains('hidden'), false);
  assert.equal(b.get('title').textContent, 'My system');
  assert.ok(b.get('body').innerHTML.includes('ASUSTeK'));
  assert.equal(b.document.activeElement, b.get('close'));
  const tab = b.key('Tab'); assert.equal(tab.prevented, true);
  b.push({ provenance: { fields: [f('sys_vendor', 'machine', 'Other', 'text', 'hardware')] } });
  assert.ok(b.get('body').innerHTML.includes('Other'));
  b.get('close').dispatch('click');
  assert.equal(b.get('modal').classList.contains('hidden'), true);
  assert.equal(b.document.activeElement, b.button);
  b.push(snapshot()); // cerrado: no redibuja
  assert.ok(b.get('body').innerHTML.includes('Other'));
  b.api.open(b.button); b.get('modal').dispatch('click');
  assert.equal(b.get('modal').classList.contains('hidden'), true);
  b.api.open(b.button); b.key('Escape');
  assert.equal(b.get('modal').classList.contains('hidden'), true);
  b.key('Escape'); b.api.close(); // cerrar dos veces no falla
  b.changes.forEach((fn) => fn());
});
