'use strict';
// What a person reads in the sidebar and the top bar.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { FakeEl, createEnv } = require('./helpers/dom-shim.js');

const RENDERER = path.join(__dirname, '..', 'renderer');
const S = require(path.join(RENDERER, 'v25-shell.js'));
const PageNet = require(path.join(RENDERER, 'v25-page-net.js'));

const MOCK_ICONS = ['sum', 'srv', 'cpu', 'mem', 'gear', 'more', 'menu', 'sun', 'search', 'back', 'globe',
  'palette', 'chart', 'bolt', 'fan', 'bell', 'layers', 'bulb', 'lock', 'term', 'wrench', 'info', 'kb',
  'help', 'up', 'quit', 'ok', 'err', 'x'];

const rows = (snap) => S.buildSidebarModel(snap, 'sum').flatMap((g) => g.items);
const wifi = (mbps) => ({
  sys: { net_ifaces: [{ iface: 'wlan0', kind: 'wifi', link_up: true, rx_kbs: mbps * 125, tx_kbs: 0 }] },
});

// what is on screen under the title of each rendered row
function lines(snap) {
  const html = S.renderSidebarItemsHtml(S.buildSidebarModel(snap, 'sum'));
  const out = {};
  for (const [, id, body] of html.matchAll(/<a [^>]*data-v25-page="([^"]+)"[^>]*>(.*?)<\/a>/g)) {
    const shown = [...body.matchAll(/<span class="v25-lb [^"]*"( hidden)?>([^<]*)<\/span>/g)];
    out[id] = shown.filter((m) => !m[1]).map((m) => m[2]);
  }
  return out;
}

// the "Receiving" figure of the Network page
function pageReceives(mbps) {
  const env = createEnv();
  const host = new FakeEl('section', env.document);
  const refs = {};
  host.querySelectorAll = (sel) => (sel !== '[data-v25-net]' ? []
    : [...host.innerHTML.matchAll(/data-v25-net="([^"]+)"/g)].map(([, name]) => {
      refs[name] = new FakeEl('span', env.document);
      refs[name].setAttribute('data-v25-net', name);
      return refs[name];
    }));
  const graph = {
    createRingBuffer: () => ({ push() {}, slice: () => [] }),
    createGraphController: () => ({ update() {}, setLabels() {}, destroy() {} }),
  };
  PageNet.createNetPage({ pageId: 'wifi', container: host, document: env.document, graph, snapshot: wifi(mbps) });
  return refs['stat-recv'].textContent;
}

test('the sidebar writes a network rate as the Network page does, "0 kb/s" at rest', () => {
  const row = (mbps) => rows(wifi(mbps)).find((i) => i.id === 'wifi').value;
  assert.equal(row(0), '↓ 0 kb/s');
  assert.equal(row(0.4), '↓ 400 kb/s');
  for (const mbps of [0, 0.4, 4.5, 1200]) assert.equal(row(mbps), `↓ ${pageReceives(mbps)}`, `${mbps} Mb/s`);
  const old = rows({ sys: { rx_mbps: 0, tx_mbps: 0 } }).find((i) => i.id === 'wifi');
  assert.equal(old.value, '↓ 0 kb/s');
});

test('a disk is named by its model, else its label, never by its kernel name', () => {
  const snap = {
    sys: {
      disks: [
        { block_dev: 'nvme0n1', model: 'WD SN850X', label: 'home', mount: '/var/home', busy_pct: 4 },
        { block_dev: 'nvme1n1', model: '', label: 'games', mount: '/mnt/games', busy_pct: 9 },
      ],
    },
  };
  assert.deepEqual(rows(snap).filter((i) => /^d\d$/.test(i.id)).map((i) => i.title), ['WD SN850X', 'games']);
  const bare = { disk_io: [{ dev: 'nvme1n1', busy_pct: 2 }] };
  assert.equal(rows(bare).find((i) => i.id === 'd0').title, 'Disk 0');
  for (const s of [snap, bare]) assert.ok(!/nvme/.test(S.renderSidebarItemsHtml(S.buildSidebarModel(s, 'd0'))));
});

test('each sidebar row has one line under its title, and Summary has its own graph', () => {
  const snap = {
    cpu: { model: 'i7-13650HX', usage: 7, package: 81 },
    gpu: { active: { vendor: 'nvidia', name: 'RTX 4060', util: 3, temp: 45 } },
    sys: { ram_used_gb: 16.6, ram_total_gb: 47, ram_percent: 35 },
    fans: [{ rpm: 3800, percent: 54 }],
  };
  const shown = lines(snap);
  assert.deepEqual(shown.sum, ['i7-13650HX']);
  assert.deepEqual(shown.cpu, ['7 % · 81 °C']);
  assert.deepEqual(shown.mem, ['16.6 / 47 GiB']);
  assert.deepEqual(shown.fan1, ['3800 rpm']);
  assert.deepEqual(shown.procs, []);
  assert.equal(rows(snap).find((i) => i.id === 'sum').resource, 'cpu');
  assert.equal(S.extractThumbValues(snap).sum, 7);
});

test('the theme button shows only a palette; the theme name is in its tooltip and name', () => {
  const Icons = require(path.join(RENDERER, 'v25-icons.js'));
  const markup = S.renderShellMarkup({ theme: 'dark' }, []);
  const [, attrs, inner] = /<button id="v25-theme-btn"([^>]*)>(.*?)<\/button>/.exec(markup);
  assert.equal(inner.replace(/<[^>]+>/g, ''), '');
  assert.ok(inner.includes(/ d="([^"]+)"/.exec(Icons.svg('palette'))[1]));
  assert.match(attrs, /aria-label="Change theme: Dark"/);
  assert.match(attrs, /title="Change theme: Dark"/);

  const env = createEnv();
  const shell = S.createShell({ document: env.document, window: env.window, theme: 'dark' });
  env.el('v25-theme-btn').click();
  for (const name of ['aria-label', 'title']) {
    assert.equal(env.el('v25-theme-btn').getAttribute(name), 'Change theme: Light', name);
  }
  shell.destroy();
});

test('the menu button stays in the top bar and opens and closes the sidebar', () => {
  const env = createEnv();
  const shell = S.createShell({ document: env.document, window: env.window });
  const btn = env.el('v25-sidebar-open-btn');
  const state = () => [shell.sidebarOpen, btn.hidden, btn.getAttribute('aria-expanded'), btn.getAttribute('aria-label')];
  assert.deepEqual(state(), [true, false, 'true', 'Close sidebar']);
  btn.click();
  assert.deepEqual(state(), [false, false, 'false', 'Open sidebar']);
  assert.equal(env.el('v25-sidebar').hidden, true);
  btn.click();
  assert.deepEqual(state(), [true, false, 'true', 'Close sidebar']);
  shell.destroy();
});

test('the sidebar starts with its first group: no "Devices" head', () => {
  const markup = S.renderShellMarkup({}, S.buildSidebarModel(null, 'sum'));
  assert.ok(!markup.includes('Devices'));
  assert.match(markup, /<nav id="v25-sidebar"[^>]*><div id="v25-sidebar-list"[^>]*><div class="v25-sg">Overview/);
});

test('the icon set draws every icon of the design and nothing for an unknown name', () => {
  const Icons = require(path.join(RENDERER, 'v25-icons.js'));
  for (const name of MOCK_ICONS) {
    assert.match(Icons.svg(name), /^<svg width="16" height="16" viewBox="0 0 16 16".* stroke="currentColor" stroke-width="1.3".*<path d="M[^"]+"><\/path><\/svg>$/, name);
  }
  assert.match(Icons.svg('cpu', 24), /^<svg width="24" height="24"/);
  for (const name of ['nope', 'toString', '__proto__', '']) assert.equal(Icons.svg(name), '', name);
});

test('the icons of the top bar are those of the design', () => {
  const Icons = require(path.join(RENDERER, 'v25-icons.js'));
  const markup = S.renderShellMarkup({}, []);
  const d = (svg) => / d="([^"]+)"/.exec(svg)[1];
  for (const [id, name] of [['sidebar-open', 'menu'], ['settings', 'gear'], ['theme', 'palette'], ['more', 'more']]) {
    const [button] = new RegExp(`<button id="v25-${id}-btn".*?</button>`).exec(markup);
    assert.equal(d(button), d(Icons.svg(name)), name);
  }
});
