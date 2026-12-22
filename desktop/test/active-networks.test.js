'use strict';
// Only connected networks are listed.
//
// Interface these tests rely on:
//  - A network is connected only when its row in sys.net_ifaces has link_up === true.
//    false, null and a missing key are not connected.
//  - Without a snapshot, or without a net_ifaces key, the full list stays.
//  - With nothing connected, the Network header stays, followed by a plain row (not a link,
//    not a sidebar item) reading "No connection", defined in v25-i18n.js in eight languages.
//  - A network page shows no readings for a network that is not connected.
//  - Leaving a page whose network went away is announced through #v25-route-live.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./helpers/dom-shim.js');
const Shell = require('../renderer/v25-shell.js');
const PageNet = require('../renderer/v25-page-net.js');
const { V25_STRINGS } = require('../renderer/v25-i18n.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const NETS = {
  wifi: { iface: 'wlan0', kind: 'wifi', vpn_kind: null, operstate: 'up' },
  eth: { iface: 'enp4s0', kind: 'ethernet', vpn_kind: null, operstate: 'up' },
  ts: { iface: 'tailscale0', kind: 'vpn', vpn_kind: 'tailscale', operstate: 'unknown' },
  wg: { iface: 'wg0', kind: 'vpn', vpn_kind: 'wireguard', operstate: 'unknown' },
  'vpn-tun0': { iface: 'tun0', kind: 'vpn', vpn_kind: 'openvpn', operstate: 'unknown' },
};
const NOT_CONNECTED = [false, null, 'missing'];

// 125 KiB/s received is 1.0 Mb/s on screen.
function row(id, linkUp, extra = {}) {
  const out = { ...NETS[id], rx_kbs: 125, tx_kbs: 25, ...extra };
  if (linkUp !== 'missing') out.link_up = linkUp;
  return out;
}
const snap = (...rows) => ({ sys: { net_ifaces: rows } });
const isNetId = (id) => id in NETS || id.startsWith('vpn-');
const netIds = (snapshot) => Shell.visiblePages(snapshot).map((p) => p.id).filter(isNetId);
const netItems = (snapshot) => {
  const group = Shell.buildSidebarModel(snapshot, 'sum').find((g) => g.id === 'network');
  return group ? group.items : [];
};

/* ---------- a small DOM that parses the markup the renderer writes ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function createDom(lang = 'en') {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = []; // elements and { text } entries, in order
      this.parentNode = null;
      this.listeners = {};
      this.style = {};
      this._hidden = 'hidden' in this.attrs;
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.attrs.class = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.attrs.class = this.classes().filter((c) => !cs.includes(c)).join(' '); },
      };
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === doc.body) return true; return false; }
    get hidden() { return this._hidden; }
    set hidden(v) { this._hidden = Boolean(v); }
    get id() { return this.attrs.id || ''; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); if (n === 'hidden') this._hidden = true; }
    removeAttribute(n) { delete this.attrs[n]; if (n === 'hidden') this._hidden = false; }
    detach(node) { if (node.parentNode) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    appendChild(node) { this.detach(node); node.parentNode = this; this.nodes.push(node); return node; }
    insertBefore(node, ref) {
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      for (const n of nodes) this.appendChild(n);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n.text)).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.nodes.push({ text: s, parentNode: this }); }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(String(html || '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.nodes.push({ text: decode(m[4]), parentNode: top }); continue; }
        if (m[1]) { if (stack.length > 1 && top.tagName === m[2].toUpperCase()) stack.pop(); continue; }
        const attrs = {};
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) attrs[a[1]] = a[2] !== undefined ? decode(a[2]) : '';
        const el = top.appendChild(new El(m[2], attrs));
        if (!/\/\s*$/.test(m[3])) stack.push(el);
      }
    }
    matches(selector) {
      return selector.split(',').map((s) => s.trim()).some((part) => {
        const tag = /^[a-zA-Z][\w-]*/.exec(part);
        if (tag && this.tagName !== tag[0].toUpperCase()) return false;
        const rest = part.slice(tag ? tag[0].length : 0);
        const attrs = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
        const bare = rest.replace(/\[[^\]]*\]/g, '');
        return [...bare.matchAll(/#([\w-]+)/g)].every((x) => this.attrs.id === x[1])
          && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => this.classList.contains(x[1]))
          && attrs.every((x) => this.getAttribute(x[1]) !== null && (x[2] === undefined || this.getAttribute(x[1]) === x[2]));
      });
    }
    closest(selector) { for (let c = this; c; c = c.parentNode) if (c.matches(selector)) return c; return null; }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    focus() { doc.activeElement = this; }
  }

  const body = new El('body');
  doc = {
    body,
    documentElement: new El('html', { lang }),
    activeElement: body,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  const container = body.appendChild(new El('div', { id: 'shell-root' }));
  const win = { location: { href: 'http://localhost/index.html', search: '' }, history: { replaceState() {} } };
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const click = (target) => {
    const ev = { type: 'click', target, preventDefault() {}, stopPropagation() {} };
    for (let c = target; c; c = c.parentNode) for (const fn of c.listeners.click || []) fn(ev);
  };
  return { doc, win, container, storage, click };
}

const link = (dom, id) => dom.doc.getElementById('v25-sidebar').querySelector(`[data-v25-page="${id}"]`);

// The elements between the given group header and the next one.
function sectionRows(dom, label) {
  const head = dom.doc.getElementById('v25-sidebar').querySelectorAll('.v25-sg').find((h) => h.textContent === label);
  assert.ok(head, `the "${label}" header is in the sidebar`);
  const siblings = head.parentNode.children;
  const out = [];
  for (let i = siblings.indexOf(head) + 1; i < siblings.length && !siblings[i].classList.contains('v25-sg'); i += 1) {
    out.push(siblings[i], ...siblings[i].querySelectorAll('*'));
  }
  return out;
}

const textRow = (rows, text) => rows.filter((el) => el.textContent.trim() === text).pop() || null;

// Assertions compare booleans, not nodes: printing a node tree on failure stalls the run.
function assertPlainRow(rows, text) {
  const el = textRow(rows, text);
  assert.ok(el, `the sidebar has a "${text}" row in the expected place`);
  assert.ok(!el.closest('a'), 'the row is not a link');
  assert.ok(!el.closest('[data-v25-page]'), 'the row opens no page');
  assert.ok(!el.closest('.v25-it'), 'the row is not a sidebar item');
  assert.notEqual(el.getAttribute('tabindex'), '0', 'the row takes no focus');
}

/* ---------- the real app.js, with the shell drawn into the parsing DOM ---------- */

async function bootApp() {
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
    },
  });
  const win = env.window;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URLSearchParams,
    CSS: { escape: String },
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  env.document.hidden = false;
  env.document.querySelectorAll = () => [];

  const dom = createDom('en');
  env.load(
    'i18n.js', 'v25-i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
    'drivers-info.js', 'capability-reasons.js', 'process-action-view.js', 'battery.js',
    'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js', 'procs-table.js',
    'paged-list.js', 'widget-status-view.js', 'chart-editor-model.js', 'charts-catalog.js',
    'fan-curve-model.js', 'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js',
    'overlay-prefs.js', 'v25-graph.js', 'v25-shell.js',
  );

  // Count the small sidebar graphs that were built and not destroyed.
  const liveThumbs = new Set();
  const graph = win.RogV25Graph;
  win.RogV25Graph = {
    ...graph,
    createGraphController(el, opts) {
      const ctrl = graph.createGraphController(el, opts);
      if (!opts || !opts.thumb) return ctrl;
      const tracked = { ...ctrl, destroy() { liveThumbs.delete(tracked); ctrl.destroy(); } };
      liveThumbs.add(tracked);
      return tracked;
    },
  };
  let shell = null;
  const shellApi = win.RogV25Shell;
  win.RogV25Shell = {
    ...shellApi,
    createShell(opts) {
      shell = shellApi.createShell({
        ...opts, document: dom.doc, window: dom.win, container: dom.container, storage: dom.storage,
      });
      return shell;
    },
  };

  env.load(
    'v25-summary.js', 'v25-page-cpu.js', 'v25-page-mem.js', 'v25-page-gpu.js',
    'v25-page-disk.js', 'v25-page-net.js', 'v25-credits.js', 'app.js',
  );
  for (let i = 0; i < 10; i += 1) await null;
  win.i18n.set('en');
  assert.ok(shell, 'app.js created the shell');

  const push = (...rows) => env.pushStats({
    cpu: {}, gpu: {}, sys: { net_ifaces: rows }, battery: null, events: [], procs: [], rapl_available: false,
  });
  return { env, dom, shell, liveThumbs, push };
}

/* ---------- tests ---------- */

test('a network is listed only when its link is up', () => {
  const actual = {};
  const expected = {};
  for (const id of Object.keys(NETS)) {
    for (const linkUp of [true, ...NOT_CONNECTED]) {
      actual[`${id} link_up=${linkUp}`] = netIds(snap(row(id, linkUp)));
      expected[`${id} link_up=${linkUp}`] = linkUp === true ? [id] : [];
    }
  }
  assert.deepEqual(actual, expected);
  assert.deepEqual(netIds(snap()), [], 'an empty list lists nothing');
});

// Guard: this already holds and must keep holding.
test('without a snapshot or without network data the full list stays', () => {
  for (const snapshot of [null, {}, { sys: {} }, { sys: { rx_mbps: 1 } }]) {
    assert.deepEqual(netIds(snapshot), ['wifi', 'eth', 'ts', 'wg'], JSON.stringify(snapshot));
  }
});

test('small graphs and numbers come only from a connected network', () => {
  const values = Shell.extractThumbValues(snap(...Object.keys(NETS).map((id) => row(id, false))));
  for (const id of Object.keys(NETS)) {
    assert.notEqual(typeof values[id], 'number', `${id} has no graph value while disconnected`);
  }

  const two = snap(row('wifi', false, { iface: 'wlan0', rx_kbs: 9000 }), row('wifi', true, { iface: 'wlan1' }));
  assert.deepEqual(netItems(two).map((i) => [i.id, i.subtitle, i.value]), [['wifi', 'wlan1', '↓ 1.0 Mb/s']]);
});

test('a disconnected WireGuard hides neither other VPNs nor a second tunnel', () => {
  const others = snap(row('wg', false), row('vpn-tun0', true), row('vpn-tun0', true, { iface: 'nord0', vpn_kind: null }));
  assert.deepEqual(netIds(others), ['vpn-tun0', 'vpn-nord0']);
  const values = Shell.extractThumbValues(others);
  assert.ok(values['vpn-tun0'] > 0 && values['vpn-nord0'] > 0);

  const tunnels = netItems(snap(row('wg', false), row('wg', true, { iface: 'wg1' })));
  assert.equal(tunnels.length, 1, 'only the connected tunnel is listed');
  assert.match(`${tunnels[0].title} ${tunnels[0].subtitle}`, /wg1/);
});

test('a network page shows no readings for a disconnected network', () => {
  const received = (pageId, snapshot) => {
    const dom = createDom();
    const page = PageNet.createNetPage({
      pageId,
      iface: pageId.startsWith('vpn-') ? pageId.slice(4) : undefined,
      container: dom.container,
      document: dom.doc,
      snapshot,
    });
    const text = dom.container.querySelector('[data-v25-net="stat-recv"]').textContent;
    page.destroy();
    return text;
  };
  const actual = {};
  const expected = {};
  for (const id of Object.keys(NETS)) {
    for (const linkUp of [true, ...NOT_CONNECTED]) {
      actual[`${id} link_up=${linkUp}`] = received(id, snap(row(id, linkUp)));
      expected[`${id} link_up=${linkUp}`] = linkUp === true ? '1.0 Mb/s' : '—';
    }
  }
  assert.deepEqual(actual, expected);
});

test('nothing connected leaves the Network group with a plain "No connection" row', () => {
  const dom = createDom();
  const shell = Shell.createShell({ document: dom.doc, window: dom.win, container: dom.container, storage: dom.storage });

  for (const snapshot of [snap(), snap(...Object.keys(NETS).map((id) => row(id, false)))]) {
    shell.updateSnapshot(snap(row('wifi', true)));
    assert.ok(link(dom, 'wifi'));
    assert.ok(!textRow(sectionRows(dom, 'Network'), 'No connection'), 'no such row while connected');

    shell.updateSnapshot(snapshot);
    assertPlainRow(sectionRows(dom, 'Network'), 'No connection');
    for (const id of Object.keys(NETS)) assert.ok(!link(dom, id), `${id} is not listed`);
  }

  shell.updateSnapshot(snap(row('eth', true)));
  assert.ok(link(dom, 'eth'));
  assert.ok(!textRow(sectionRows(dom, 'Network'), 'No connection'), 'the row leaves on reconnect');
  shell.destroy();
});

test('in the app, "No connection" follows the language in all eight languages', async () => {
  const { env, dom, push } = await bootApp();
  const key = Object.keys(V25_STRINGS.en).find((k) => V25_STRINGS.en[k] === 'No connection');
  assert.ok(key, 'v25-i18n.js defines "No connection"');
  push(row('wifi', false));
  for (const lang of LANGS) {
    const text = V25_STRINGS[lang][key];
    assert.ok(text, `${lang} has the string`);
    if (lang !== 'en') assert.notEqual(text, 'No connection', `${lang} is translated`);
    env.window.i18n.set(lang);
    // The position is checked in English above; here only the wording and the kind of row.
    assertPlainRow(dom.doc.getElementById('v25-sidebar').querySelectorAll('*'), text);
  }
});

test('in the app, the open page of a dropped network gives way to an announced Summary', async () => {
  const { dom, shell, push } = await bootApp();
  const received = () => dom.doc.getElementById('page-wifi').querySelector('[data-v25-net="stat-recv"]');
  const live = dom.doc.getElementById('v25-route-live');

  push(row('wifi', true), row('ts', true));
  dom.click(link(dom, 'wifi'));
  assert.equal(shell.activePage, 'wifi');
  assert.equal(received().textContent, '1.0 Mb/s');

  live.textContent = '';
  push(row('wifi', false), row('ts', true));
  assert.ok(!link(dom, 'wifi'), 'the dropped network leaves the sidebar');
  assert.equal(shell.activePage, 'sum');
  assert.equal(dom.doc.getElementById('page-sum').hidden, false);
  assert.match(live.textContent, /Summary/);

  push(row('wifi', true), row('ts', true));
  assert.ok(link(dom, 'wifi'), 'the network is listed again');
  assert.equal(shell.activePage, 'sum', 'the app does not jump back');
  dom.click(link(dom, 'wifi'));
  assert.equal(received().textContent, '1.0 Mb/s');
});

test('in the app, fifty network changes leave one small graph per sidebar slot', async () => {
  const { dom, liveThumbs, push } = await bootApp();
  const slots = () => dom.doc.getElementById('v25-sidebar').querySelectorAll('.v25-thumb-slot');
  const states = [
    [row('wifi', true), row('ts', true)],
    [row('wifi', true), row('ts', true), row('vpn-tun0', true)],
    [row('wifi', false), row('ts', true)],
    [row('wifi', true), row('eth', true)],
    [],
  ];

  push(...states[0]);
  assert.equal(liveThumbs.size, slots().length, 'one graph per slot after the first reading');
  for (let i = 1; i <= 50; i += 1) push(...states[i % states.length]);

  assert.equal(liveThumbs.size, slots().length, 'no graph is left behind');
  for (const slot of slots()) {
    assert.deepEqual(slot.children.map((c) => c.tagName), ['SVG'], `${slot.getAttribute('data-v25-thumb')} is drawn once`);
  }
});
