'use strict';
// renderer/fleet-view.js: the Servers view model and its HTML (no DOM needed).
const test = require('node:test');
const assert = require('node:assert');
const view = require('../renderer/fleet-view.js');

const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const online = {
  alias: 'Casa', host: '10.0.0.5', state: 'online', mode: 'full', tags: [],
  card: { cpu: 12.3, ram: 40, disk: 93, temp: 69, load: 0.5, uptime_h: 3.25, model: 'Xeon' },
  disks: [{ mount: '/', percent: 93, used_gb: 90, total_gb: 100, temp: null }],
  procs: [{ pid: 1, name: 'nginx', cpu: 2.5, mem_mb: 100 }],
  alarms: ['disk 93%'], silenced_until: null, limits: { cpu: 95, ram: 90, disk: 90, temp: 90, load: null },
};

test('every word has the eight languages', () => {
  for (const [key, tr] of Object.entries(view.TEXT)) assert.deepEqual(Object.keys(tr), LANGS, key);
  for (const s of view.STATES) assert.ok(view.TEXT['fleet.s_' + s], s);
});

test('levels follow each server’s own thresholds', () => {
  assert.equal(view.level(null, 90), 'none');
  assert.equal(view.level(50, null), 'ok');
  assert.equal(view.level(85, 90), 'hot');
  assert.equal(view.level(91, 90), 'crit');
});

test('an online server shows its numbers, alarm and summary', () => {
  const m = view.viewModel({ servers: [online, { alias: 'AWS', host: 'h', state: 'host_key_unknown' }] }, null);
  assert.equal(m.summary, '2 servers · 1 online');
  const c = m.cards[0];
  assert.equal(c.metrics.find((x) => x.key === 'disk').level, 'crit');
  assert.equal(c.metrics.find((x) => x.key === 'cpu').value, '12.3%');
  assert.deepEqual(c.alarms, ['disk 93%']);
  assert.match(c.uptime, /3\.3 h|3\.2 h/);
  assert.equal(m.cards[1].canRetry, true);
  assert.match(m.cards[1].hint, /monitor --fleet/);
});

test('the HTML escapes what servers send and opens the detail only for the picked one', () => {
  const evil = { ...online, alias: '<img src=x onerror=alert(1)>', procs: [{ pid: 2, name: '<script>', cpu: 1, mem_mb: 1 }] };
  const closed = view.render({ servers: [evil] }, null, null);
  assert.doesNotMatch(closed, /<img|<script>/);
  assert.doesNotMatch(closed, /fleet-table/);
  const open = view.render({ servers: [evil] }, null, evil.alias);
  assert.match(open, /fleet-table/);
  assert.match(open, /&lt;script&gt;/);
});

test('changed key and refused key say what to do; unknown states fall back to error', () => {
  const m = view.viewModel({ servers: [{ alias: 'a', state: 'host_key_changed' }, { alias: 'b', state: 'auth_failed' }, { alias: 'c', state: 'weird' }] }, null);
  assert.match(m.cards[0].hint, /identity changed/i);
  assert.equal(m.cards[0].canRetry, false);
  assert.match(m.cards[1].hint, /ssh-copy-id/);
  assert.equal(m.cards[2].state, 'error');
});

test('the late answer to our own stop is not an error; an end by itself is', () => {
  for (const echo of [{ reason: 'stopped' }, { reason: 'stopped', code: 0 }, { reason: 'stopped', code: null }]) {
    assert.equal(view.endedByItself({ running: false, ...echo }), false);
  }
  for (const end of [{ reason: 'exited', code: 1 }, { reason: 'spawn_failed' }, { reason: 'stopped', code: 2 }]) {
    assert.equal(view.endedByItself({ running: false, ...end }), true);
  }
  assert.equal(view.endedByItself({ running: true }), false);
});

test('basic mode is named and an empty fleet shows how to add one', () => {
  const html = view.render({ servers: [{ ...online, mode: 'basic', alarms: [] }] }, null);
  assert.match(html, /basic mode \(no Python\)/);
  assert.match(view.render({ servers: [] }, null), /monitor --fleet-add/);
  assert.match(view.render(null, null), /monitor --fleet-add/);
});
