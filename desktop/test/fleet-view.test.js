'use strict';
// renderer/fleet-view.js: the Servers view model, its HTML and what the page does between frames.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const vm = require('node:vm');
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
  const html = view.render({ servers: [{ ...online, mode: 'basic', alarms: [] }] }, null, online.alias);
  assert.match(html, /basic mode \(no Python\)/);
  assert.match(view.render({ servers: [] }, null), /fleet-empty|monitor --fleet-add/);
  assert.match(view.render(null, null), /fleet-empty|monitor --fleet-add/);
});

/* ------------------------------------------------------------ the page between frames */

// The smallest document the page needs: its own nodes plus the cards and buttons of the HTML it writes.
function openPage() {
  const doc = { activeElement: null, createElement: () => new Node() };
  class Node {
    constructor(attrs = {}) { Object.assign(this, { attrs, kids: [], parent: null, on: {}, hidden: false, textContent: '' }); }
    get ownerDocument() { return doc; }
    get dataset() { return { alias: this.attrs['data-alias'], cmd: this.attrs['data-cmd'] }; }
    get isConnected() { return host.contains(this); }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    append(...nodes) { for (const n of nodes) { n.parent = this; this.kids.push(n); } }
    contains(n) { for (let c = n; c; c = c.parent) if (c === this) return true; return false; }
    set innerHTML(html) {
      if (this.contains(doc.activeElement)) doc.activeElement = null; // a browser gives the focus back to the body
      this.kids.forEach((n) => { n.parent = null; });
      this.kids = [];
      for (const [, tag] of html.matchAll(/<((?:article|button) [^>]*)>/g)) {
        this.append(new Node(Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))));
      }
    }
    querySelectorAll(sel) {
      return this.kids.filter((n) => (sel === '.fleet-card' ? /fleet-card/.test(n.attrs.class)
        : [...sel.matchAll(/\[([\w-]+)\]/g)].every((m) => m[1] in n.attrs)));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) { this.on[type] = fn; }
    focus() { doc.activeElement = this; }
  }
  const host = new Node();
  const timers = new Map();
  const subs = {};
  let last = 0;
  const window = {
    RogUiUtils: require('../renderer/ui-utils.js'),
    rog: { fleetStart: async () => ({ ok: true }), fleetStop: async () => ({ ok: true }),
      onFleetUpdate: (fn) => { subs.frame = fn; }, onFleetState: (fn) => { subs.state = fn; } },
    setTimeout: (fn, ms) => { timers.set(++last, { fn, ms }); return last; },
    clearTimeout: (id) => timers.delete(id),
  };
  const file = require.resolve('../renderer/fleet-view.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  window.RogFleet.enter(host);
  const message = host.kids.find((n) => /fleet-message/.test(n.attrs.class));
  const body = host.kids.find((n) => n.attrs.id === 'fleet-body');
  const [status, again] = message.kids;
  return { doc, body, status, again, host, message, timers, leave: () => window.RogFleet.leave(),
    frame: (...servers) => subs.frame({ schema: 1, servers }), state: (s) => subs.state(s),
    focused: (alias, cmd) => doc.activeElement?.dataset.alias === alias && doc.activeElement.dataset.cmd === cmd,
    find: (alias, cmd) => body.kids.find((n) => n.dataset.alias === alias && n.dataset.cmd === cmd),
    // a button may be on the closed card or in its detail: open the card when it is not there
    reveal(alias, cmd) {
      if (!this.find(alias, cmd)) {
        const card = this.find(alias, undefined);
        body.on.click({ target: { closest: (sel) => (sel === '.fleet-card' ? card : null) }, stopPropagation() {} });
      }
      return this.find(alias, cmd);
    } };
}
const down = { alias: 'lab', host: 'h', state: 'unreachable' };

test('the keyboard focus stays on the page when a redraw takes the focused control away', () => {
  const p = openPage();
  p.frame(online, down);
  p.reveal('lab', 'silence').focus();
  p.frame({ ...online, card: { cpu: 1 } }, down);
  assert.ok(p.focused('lab', 'silence'), 'the same button while it is there');
  p.find('lab', 'retry').focus();
  p.frame(online, { ...down, state: 'connecting' });
  assert.ok(p.focused('lab', undefined), 'the server’s card once its "Try again" is gone');
  p.frame(online);
  assert.ok(p.focused('Casa', undefined), 'another card once the server is gone');
  p.state({ running: false, reason: 'exited', code: 1 });
  assert.ok(p.doc.activeElement === p.again, 'the page’s "Try again" once the cards are gone');
  p.again.on.click();
  assert.ok(p.doc.activeElement === p.status);
  p.frame(online);
  assert.ok(p.focused('Casa', undefined), 'the first card when the message goes away');
  p.state({ running: false, reason: 'exited', code: 1 });
  p.again.on.click();
  p.frame();
  assert.ok(p.doc.activeElement === p.body, 'the list itself when there is no server');
  assert.equal(p.body.attrs.tabindex, '-1', 'and it can take the focus');
});

test('a redraw never takes the focus from outside the page', () => {
  const p = openPage();
  const outside = p.doc.createElement('button');
  outside.focus();
  p.frame(online, down);
  p.state({ running: false, reason: 'exited', code: 1 });
  p.frame(online);
  assert.ok(p.doc.activeElement === outside);
});

test('Enter and Space on a button inside a card belong to that button, not to the card', () => {
  const p = openPage();
  p.frame(online, down);
  const button = { closest: (sel) => (sel === '[data-cmd]' ? button : null), classList: { contains: () => false } };
  for (const key of ['Enter', ' ', 'Tab']) {
    let passed = true; // whether the app-wide "Enter = click on the nearest role=button" gets to see it
    p.body.on.keydown({ key, target: button, stopPropagation() { passed = false; }, preventDefault() { assert.fail('the button needs its own click'); } });
    assert.equal(passed, key === 'Tab', key);
  }
});

test('values stop looking live when the readings stop without a word', () => {
  const p = openPage();
  p.frame(online);
  p.frame(online);
  p.state({ running: false, reason: 'stopped', code: 0 }); // told apart from our own stop only by the silence
  assert.equal(p.timers.size, 1, 'every reading starts the wait again');
  const [wait] = p.timers.values();
  assert.ok(wait.ms > 11000 && wait.ms <= 30000, String(wait.ms));
  wait.fn();
  assert.equal(p.body.kids.length, 0, 'no old value is left');
  assert.equal(p.message.hidden, false);
  assert.equal(p.again.hidden, false);
  assert.match(p.status.textContent, /connections stopped/i);
  p.frame(online);
  assert.equal(p.message.hidden, true, 'a late reading brings the servers back');
  p.leave();
  assert.equal(p.timers.size, 0, 'nothing waits after leaving');
});
