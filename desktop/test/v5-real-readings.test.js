'use strict';

// The CPU, Memory, Network and Battery pages fed with what the Python readers really publish:
// a field name that only the demo data knows leaves these rows empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

global.document = {
  readyState: 'complete', documentElement: { lang: 'en' },
  querySelectorAll: () => [], querySelector: () => null, addEventListener() {},
};
global.window = {};
require('../renderer/i18n.js');
require('../renderer/ui-utils.js');
global.window.RogUiUtils = require('../renderer/ui-utils.js');
const PageCpu = require('../renderer/v25-page-cpu.js');
const PageMem = require('../renderer/v25-page-mem.js');
const PageNet = require('../renderer/v25-page-net.js');
const PageBattery = require('../renderer/v25-page-battery.js');

const DASH = '—';

function dump(...args) {
  const script = path.join(__dirname, '..', '..', 'tests', 'test_v5_real_readings.py');
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-X', 'utf8', '-I', script, '--dump', ...args], { encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const REAL = dump();
const BARE = dump('--bare');

// One stub per selector: enough to read back what a page writes and hides.
function stubElement(attrs = {}) {
  const found = new Map();
  let children = [];
  let text = '';
  const el = {
    innerHTML: '', hidden: false, value: '', readOnly: false,
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    get textContent() { return text + children.map((c) => c.textContent).join(' '); },
    set textContent(v) { text = String(v); children = []; },
    set className(v) { this.cls = v; },
    get className() { return this.cls || ''; },
    get firstElementChild() { return null; },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
    getAttribute: (name) => attrs[name] ?? null,
    appendChild(node) { children.push(node); return node; },
    replaceChildren(...nodes) { text = ''; children = nodes; },
    querySelector(selector) {
      if (!found.has(selector)) {
        const [, name, value] = /\[([\w-]+)="([^"]*)"\]/.exec(selector) || [];
        found.set(selector, stubElement(name ? { [name]: value } : {}));
      }
      return found.get(selector);
    },
    querySelectorAll(selector) {
      const [, name] = /^\[([\w-]+)\]$/.exec(selector) || [];
      if (!name) return [];
      return [...el.innerHTML.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))]
        .map((m) => el.querySelector(`[${name}="${m[1]}"]`));
    },
  };
  return el;
}

const graph = {
  createRingBuffer: () => {
    const list = [];
    return { push: (v) => list.push(v), slice: () => [...list] };
  },
  createGraphController: () => ({ update() {}, setLabels() {}, destroy() {} }),
};

function mount(create, ns, snapshot, extra = {}) {
  const container = stubElement();
  const doc = {
    documentElement: { lang: 'en' },
    createElement: () => stubElement(), createElementNS: () => stubElement(),
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
  };
  const page = create({ container, document: doc, window: global.window, graph, ...extra });
  page.update(snapshot);
  const at = (attr, id) => container.querySelector(`[${attr}="${id}"]`);
  return {
    text: (id) => at(`data-v25-${ns}`, id).textContent,
    html: (id) => at(`data-v25-${ns}`, id).innerHTML,
    rowHidden: (id) => at(`data-v25-${ns}-row`, id).hidden,
    cellHidden: (id) => at('data-v25-net-stat-cell', id).hidden,
  };
}
const cpuPage = (snap) => mount(PageCpu.createCpuPage, 'cpu', snap);
const memPage = (snap) => mount(PageMem.createMemPage, 'mem', snap);
const netPage = (snap, pageId) => mount((o) => PageNet.createNetPage({ ...o, pageId }), 'net', snap);
const batPage = (snap) => mount(PageBattery.createBatteryPage, 'battery', snap,
  { t: global.window.t, rog: {} });

test('the CPU page counts processes, threads and file descriptors and names the ceiling', () => {
  const page = cpuPage(REAL);
  assert.equal(page.text('stat-processes'), '4');
  assert.equal(page.text('stat-threads'), '2 534');
  assert.equal(page.text('stat-fds'), '18 137');
  assert.equal(page.text('spec-thermal_ceiling'), '100 °C');
});

test('the Memory page shows commit, zram and what the firmware says about the modules', () => {
  const page = memPage(REAL);
  assert.equal(page.text('stat-committed'), '61.1 / 39.3 GiB');
  assert.equal(page.text('stat-zram'), '2.5 GiB · 3.0×');
  assert.equal(page.text('subtitle'), '46.7 GiB DDR5');
  assert.equal(page.text('spec-speed'), '4 800 MT/s');
  assert.equal(page.text('spec-speed_rated'), '4 800 · 5 600 MT/s');
  assert.equal(page.text('spec-slots'), '2 of 2');
  assert.equal(page.text('spec-form_factor'), 'SODIMM');
  assert.equal(page.text('spec-hw_reserved'), '1 377 MiB');
  assert.equal(page.text('spec-shared'), '2.34 GiB');
  for (const part of ['Maker One', 'PART-16', '16 GiB', 'Maker Two', 'PART-32', '32 GiB']) {
    assert.ok(page.html('modules').includes(part), part);
  }
  assert.equal(page.rowHidden('spd_date'), true, 'no source for it without root');
});

test('rows this computer does not have leave, and a failed read says so', () => {
  const page = memPage(BARE);
  assert.equal(page.rowHidden('zram'), true);
  for (const id of ['speed', 'slots', 'type', 'form_factor', 'hw_reserved']) {
    assert.equal(page.rowHidden(id), false, id);
    assert.equal(page.text(`spec-${id}`), 'Could not be read', id);
  }
  assert.equal(page.rowHidden('speed_rated'), true);
  const mac = memPage({ sys: { ram_total_gb: 16, ram_used_gb: 8 } });
  for (const id of ['committed', 'zram', 'speed', 'slots', 'type', 'shared']) {
    assert.equal(mac.rowHidden(id), true, id);
  }
});

test('the Wi-Fi page shows the link speed and the signal, or why it cannot', () => {
  const page = netPage(REAL, 'wifi');
  assert.match(page.text('stat-speed'), /^1.?201 Mb\/s$/);
  assert.equal(page.text('stat-signal'), '-52 dBm');
  const failed = netPage(BARE, 'wifi');
  assert.equal(failed.text('stat-speed'), 'Could not be read');
  assert.equal(failed.text('stat-signal'), 'Could not be read');
});

test('a tunnel shows no MAC address, driver or link speed', () => {
  const page = netPage(REAL, 'ts');
  assert.equal(page.rowHidden('mac'), true);
  assert.equal(page.rowHidden('driver'), true);
  assert.equal(page.cellHidden('speed'), true);
  assert.equal(page.rowHidden('mtu'), false);
  const wired = netPage(REAL, 'eth');
  assert.equal(wired.rowHidden('mac'), false);
  assert.equal(wired.cellHidden('speed'), false);
});

test('a battery that does not count cycles, stopped at its limit, says both', () => {
  const page = batPage(REAL);
  assert.equal(page.text('cycles'), 'Not reported by this battery');
  assert.equal(page.text('power'), '0 W · not charging');
  const counted = batPage({ battery: { ...REAL.battery, cycle_count: 212, watts: 22.6, status: 'Charging' } });
  assert.equal(counted.text('cycles'), '212');
  assert.equal(counted.text('power'), '22.6 W');
  assert.notEqual(counted.text('charge'), DASH);
});
