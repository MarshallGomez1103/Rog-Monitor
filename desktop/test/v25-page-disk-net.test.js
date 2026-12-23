'use strict';
// Unit, dynamic-topology, SMART interaction, XSS, i18n, and accessibility coverage for v25 Disk & Network/VPN pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const DISK_PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-disk.js');
const NET_PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-net.js');
const SHELL_PATH = path.join(RENDERER_DIR, 'v25-shell.js');
const V25_I18N_PATH = path.join(RENDERER_DIR, 'v25-i18n.js');
const I18N_PATH = path.join(RENDERER_DIR, 'i18n.js');

const PageDisk = require(DISK_PAGE_PATH);
const PageNet = require(NET_PAGE_PATH);
const Shell = require(SHELL_PATH);
const V25I18n = require(V25_I18n_PATH_FIX(V25_I18N_PATH));

function V25_I18n_PATH_FIX(p) { return p; }

const EXPECTED_LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const BANNED_COPY = [
  'Normal', 'Connected', 'Disconnected', 'Under the curve', 'At limit', 'Guardian active',
  'Thermal: normal', 'SMART: healthy', 'Following the beat', 'Healthy',
  'Conectado', 'Conectada', 'Desconectado', 'Bajo la curva', 'Vigilante activo', 'SMART: sano',
];

function decodeEntities(str) {
  return String(str)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs[m[1]] = m[2] !== undefined ? decodeEntities(m[2]) : '';
  }
  return attrs;
}

function createFakeDom(id = 'page-d0', lang = 'en') {
  let doc;

  class TextNode {
    constructor(text) {
      this.nodeType = 3;
      this.parentNode = null;
      this._text = text;
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
  }

  class FakeElement {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.childNodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.disabled = 'disabled' in attrs;
      const self = this;
      this._style = {};
      if (attrs.style) {
        for (const decl of String(attrs.style).split(';')) {
          const idx = decl.indexOf(':');
          if (idx > 0) self._style[decl.slice(0, idx).trim()] = decl.slice(idx + 1).trim();
        }
      }
      this.style = new Proxy(this._style, {
        set(target, prop, val) {
          target[prop] = String(val);
          self.attrs.style = Object.entries(target).map(([k, v]) => `${k}: ${v}`).join('; ');
          return true;
        },
        get(target, prop) { return target[prop]; },
      });
      this.classList = {
        contains: (c) => self._classes().includes(c),
        add: (...cs) => {
          const list = self._classes();
          for (const c of cs) if (c && !list.includes(c)) list.push(c);
          self.attrs.class = list.join(' ');
        },
        remove: (...cs) => {
          const next = self._classes().filter((c) => !cs.includes(c));
          if (next.length) self.attrs.class = next.join(' ');
          else delete self.attrs.class;
        },
      };
    }

    get ownerDocument() { return doc; }
    get id() { return this.attrs.id || ''; }
    get hidden() { return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden'); }
    set hidden(v) {
      if (v) this.attrs.hidden = '';
      else delete this.attrs.hidden;
    }
    _classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
    setAttribute(name, val) {
      this.attrs[name] = String(val);
      if (name === 'hidden') this._hidden = true;
    }
    removeAttribute(name) { delete this.attrs[name]; }

    appendChild(node) {
      node.parentNode = this;
      this.childNodes.push(node);
      if (node.nodeType === 1) this.children.push(node);
      return node;
    }

    insertBefore(node, ref) {
      node.parentNode = this;
      const cnIdx = this.childNodes.indexOf(ref);
      if (cnIdx >= 0) this.childNodes.splice(cnIdx, 0, node);
      else this.childNodes.push(node);
      if (node.nodeType === 1) {
        const cIdx = this.children.indexOf(ref);
        if (cIdx >= 0) this.children.splice(cIdx, 0, node);
        else this.children.push(node);
      }
      return node;
    }

    _clearChildren() {
      for (const n of this.childNodes) n.parentNode = null;
      this.childNodes = [];
      this.children = [];
    }

    replaceChildren(...nodes) {
      this._clearChildren();
      for (const n of nodes) this.appendChild(n);
    }

    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      this._clearChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new TextNode(s));
    }

    get innerHTML() { return this._html || ''; }
    set innerHTML(html) {
      this._html = String(html || '');
      this._clearChildren();
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(this._html))) {
        if (m[4] !== undefined) {
          const txt = decodeEntities(m[4]);
          if (txt) stack[stack.length - 1].appendChild(new TextNode(txt));
        } else if (m[1]) {
          if (stack.length > 1) stack.pop();
        } else {
          const rawAttrs = m[3] || '';
          const selfClosing = rawAttrs.endsWith('/');
          const el = new FakeElement(m[2], parseAttrs(selfClosing ? rawAttrs.slice(0, -1) : rawAttrs));
          stack[stack.length - 1].appendChild(el);
          if (!selfClosing && !rawAttrs.trim().endsWith('/')) stack.push(el);
        }
      }
    }

    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    click() {
      for (const fn of (this.listeners.click || []).slice()) fn({ type: 'click', target: this });
    }

    _matchesSimple(part) {
      let rest = part;
      const attrRe = /\[([\w-]+)(?:="([^"]*)")?\]/g;
      let m;
      while ((m = attrRe.exec(part))) {
        const val = this.getAttribute(m[1]);
        if (m[2] !== undefined ? val !== m[2] : val === null) return false;
      }
      rest = rest.replace(attrRe, '');
      const idM = /#([\w-]+)/.exec(rest);
      if (idM) {
        if (this.attrs.id !== idM[1]) return false;
        rest = rest.replace(/#[\w-]+/g, '');
      }
      for (const cm of rest.matchAll(/\.([\w-]+)/g)) {
        if (!this.classList.contains(cm[1])) return false;
      }
      rest = rest.replace(/\.[\w-]+/g, '');
      if (rest && this.tagName !== rest.toUpperCase()) return false;
      return true;
    }

    _matches(sel) {
      return sel.split(',').some((s) => this._matchesSimple(s.trim()));
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch._matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  doc = {
    documentElement: new FakeElement('html', { lang }),
    body: new FakeElement('body'),
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    getElementById(targetId) {
      const stack = [this.body];
      while (stack.length) {
        const cur = stack.shift();
        if (cur.attrs && cur.attrs.id === targetId) return cur;
        stack.unshift(...cur.children);
      }
      return null;
    },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement.appendChild(doc.body);
  const container = new FakeElement('section', { id });
  doc.body.appendChild(container);
  return { doc, container, FakeElement };
}

function createI18nHarness() {
  const sandbox = {
    window: null,
    document: { documentElement: { dataset: {}, lang: 'en' }, querySelectorAll: () => [] },
    localStorage: { getItem: () => 'en', setItem() {} },
    navigator: { language: 'en' },
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(I18N_PATH, 'utf8'), sandbox, { filename: 'i18n.js' });
  vm.runInContext(fs.readFileSync(V25_I18N_PATH, 'utf8'), sandbox, { filename: 'v25-i18n.js' });
  return sandbox;
}

function assertNoBannedCopy(text, label = '') {
  for (const phrase of BANNED_COPY) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = /^[A-Za-z]+$/.test(phrase) ? new RegExp(`\\b${escaped}\\b`, 'i') : new RegExp(escaped, 'i');
    assert.ok(!re.test(text), `${label} contains banned copy "${phrase}": ${text}`);
  }
}

test('v25-shell and v25-page-disk handle 1-disk and 3+-disk dynamic layouts end-to-end', () => {
  assert.equal(Shell.V25_PAGES.length, 26);

  const singleSnap = {
    sys: { disks: [{ block_dev: 'nvme0n1', mount: '/', model: 'WD SN850X', total_gb: 1000, used_gb: 420, percent: 42, read_mbps: 12.5, write_mbps: 4.1, busy_pct: 18, temp: 44 }] },
  };
  const singleIds = Shell.visiblePages(singleSnap).map((p) => p.id);
  assert.ok(singleIds.includes('d0'));
  assert.equal(singleIds.includes('d1'), false);
  assert.equal(singleIds.includes('d2'), false);

  const threeDiskSnap = {
    sys: {
      disks: [
        { block_dev: 'nvme0n1', mount: '/', model: 'WD SN850X', total_gb: 1000, used_gb: 400, percent: 40, busy_pct: 10, temp: 42 },
        { block_dev: 'nvme1n1', mount: '/games', model: 'Samsung 990', total_gb: 2000, used_gb: 900, percent: 45, busy_pct: 22, temp: 46 },
        { block_dev: 'sda', mount: '/archive', model: 'Crucial MX500', fstype: 'ext4', total_gb: 4000, used_gb: 1200, percent: 30, read_mbps: 145.2, write_mbps: 88.4, busy_pct: 64, temp: 38 },
      ],
    },
  };
  const threeIds = Shell.visiblePages(threeDiskSnap).map((p) => p.id);
  assert.ok(threeIds.includes('d0'));
  assert.ok(threeIds.includes('d1'));
  assert.ok(threeIds.includes('d2'));
  assert.equal(threeIds.indexOf('d2'), threeIds.indexOf('d1') + 1);

  const thumbs = Shell.extractThumbValues(threeDiskSnap);
  assert.equal(thumbs.d0, 10);
  assert.equal(thumbs.d1, 22);
  assert.equal(thumbs.d2, 64);

  const groups = Shell.buildSidebarModel(threeDiskSnap, 'd2');
  const perfItems = groups.find((g) => g.id === 'performance').items;
  const d2Item = perfItems.find((i) => i.id === 'd2');
  assert.ok(d2Item);
  assert.equal(d2Item.title, 'Crucial MX500');
  assert.equal(d2Item.subtitle, '/archive');
  assert.equal(d2Item.value, '64 % · 38 °C');

  const { doc, FakeElement } = createFakeDom('shell-root');
  const shellHost = doc.getElementById('shell-root');
  const shell = Shell.createShell({ document: doc, container: shellHost, snapshot: threeDiskSnap });
  assert.equal(shell.navigate('d2'), 'd2');
  const pageD2 = doc.getElementById('page-d2');
  assert.ok(pageD2 instanceof FakeElement);
  assert.equal(pageD2.hidden, false);
  assert.equal(doc.getElementById('v25-route-live').textContent, 'Crucial MX500');

  const disk2 = PageDisk.createDiskPage({ index: 2, container: pageD2, document: doc, snapshot: threeDiskSnap });
  assert.equal(pageD2.querySelector('[data-v25-disk="title"]').textContent, 'Disk 2');
  assert.equal(pageD2.querySelector('[data-v25-disk="subtitle"]').textContent, 'sda · Crucial MX500 · /archive');
  assert.equal(pageD2.querySelector('[data-v25-disk="stat-read"]').textContent, '145.2 MB/s');
  assert.equal(pageD2.querySelector('[data-v25-disk="stat-write"]').textContent, '88.4 MB/s');
  assert.equal(pageD2.querySelector('[data-v25-disk="stat-busy"]').textContent, '64 %');
  assert.equal(pageD2.querySelector('[data-v25-disk="spec-fs"]').textContent, 'ext4');
  assert.equal(pageD2.querySelector('[data-v25-disk="spec-type"]').textContent, 'SATA');
  assert.ok(!pageD2.textContent.includes('bytes/s'));

  disk2.destroy();
  shell.destroy();
});

test('disk page renders NVMe & SATA SMART metrics, dual-series MB/s chart, and handles interactive readSmart success + denied', async () => {
  const { doc, container } = createFakeDom('page-d0');

  const nvmeSnap = {
    sys: {
      disks: [{
        block_dev: 'nvme0n1',
        model: 'SK hynix P41',
        mount: '/home',
        fstype: 'btrfs',
        used_gb: 540,
        total_gb: 1000,
        percent: 54,
        read_mbps: 310.5,
        write_mbps: 120.2,
        read_iops: 4200,
        write_iops: 1850,
        busy_pct: 37,
        temp: 49,
        smart: { smartctl: true, type: 'nvme', has_cache: true },
        smart_cached: {
          ok: true,
          health_passed: true,
          power_on_hours: 1234,
          power_cycles: 420,
          unsafe_shutdowns: 14,
          data_written_tb: 12.45,
          percentage_used: 3,
          available_spare: 100,
          media_errors: 0,
        },
      }],
    },
  };

  let resolveSmart;
  const calledArgs = [];
  const page = PageDisk.createDiskPage({
    index: 0,
    container,
    document: doc,
    snapshot: nvmeSnap,
    readSmart: (devArg) => {
      calledArgs.push(devArg);
      return new Promise((res) => { resolveSmart = res; });
    },
  });

  assert.equal(container.querySelector('[data-v25-disk="smart-status"]').textContent, 'Passed');
  assert.equal(container.querySelector('[data-v25-disk="smart-hours"]').textContent, '1 234 h');
  assert.equal(container.querySelector('[data-v25-disk="smart-cycles"]').textContent, '420');
  assert.equal(container.querySelector('[data-v25-disk="smart-unsafe"]').textContent, '14');
  assert.equal(container.querySelector('[data-v25-disk="smart-written"]').textContent, '12.45 TB');
  assert.equal(container.querySelector('[data-v25-disk="smart-wear"]').textContent, '3 %');
  assert.equal(container.querySelector('[data-v25-disk="smart-spare"]').textContent, '100 %');
  assert.equal(container.querySelector('[data-v25-disk="smart-media"]').textContent, '0');
  assert.equal(container.querySelectorAll('.status-pill').length, 0);
  assertNoBannedCopy(container.textContent, 'nvme disk');

  // Dual-series chart uses --disk primary and --mem dashed secondary
  const tpGraph = container.querySelector('[data-v25-disk-graph="throughput"]');
  const line1 = tpGraph.querySelector('.v25-graph-line');
  const line2 = tpGraph.querySelector('.v25-graph-line2');
  assert.ok(line1.getAttribute('style').includes('var(--disk)'));
  assert.ok(line2.getAttribute('style').includes('var(--mem)'));
  assert.ok(line2.getAttribute('style').includes('stroke-dasharray'));
  assert.ok(line1.getAttribute('d').length > 0);
  assert.ok(line2.getAttribute('d').length > 0);

  // Interactive click -> loading -> success with fresh smartctl -j JSON
  const btn = container.querySelector('[data-v25-disk="smart-btn"]');
  assert.equal(btn.getAttribute('type'), 'button');
  assert.ok(btn.textContent.trim().length > 0);
  const p = page.triggerSmartRead();
  assert.deepEqual(calledArgs, ['/dev/nvme0n1']);
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute('aria-busy'), 'true');

  resolveSmart({
    ok: true,
    json: {
      smart_status: { passed: true },
      nvme_smart_health_information_log: {
        power_on_hours: 1250,
        power_cycles: 425,
        unsafe_shutdowns: 15,
        data_units_written: 25000000, // 25e6 * 512000 / 1e12 = 12.80 TB
        percentage_used: 4,
        available_spare: 99,
        media_errors: 0,
      },
    },
  });
  await p;
  assert.equal(btn.disabled, false);
  assert.equal(btn.getAttribute('aria-busy'), 'false');
  assert.equal(container.querySelector('[data-v25-disk="smart-hours"]').textContent, '1 250 h');
  assert.equal(container.querySelector('[data-v25-disk="smart-cycles"]').textContent, '425');
  assert.equal(container.querySelector('[data-v25-disk="smart-unsafe"]').textContent, '15');
  assert.equal(container.querySelector('[data-v25-disk="smart-written"]').textContent, '12.80 TB');
  assert.equal(container.querySelector('[data-v25-disk="smart-wear"]').textContent, '4 %');

  // Denied readSmart error keeps prior SMART values and shows error message
  const failPage = PageDisk.createDiskPage({
    index: 0,
    container,
    document: doc,
    snapshot: nvmeSnap,
    readSmart: async () => ({ ok: false, reason: 'denied', err: 'polkit denied' }),
  });
  await failPage.triggerSmartRead();
  assert.equal(container.querySelector('[data-v25-disk="smart-hours"]').textContent, '1 234 h');
  assert.equal(container.querySelector('[data-v25-disk="smart-msg"]').hidden, false);
  assert.equal(container.querySelector('[data-v25-disk="smart-msg"]').textContent, 'Permission denied');

  // SATA SMART attributes render optional SATA rows
  failPage.update({
    sys: {
      disks: [{
        block_dev: 'sda',
        model: 'Samsung 870 EVO',
        smart: { smartctl: true, type: 'sata', has_cache: true },
        smart_cached: {
          ok: true,
          health_passed: false,
          power_on_hours: 8900,
          power_cycles: 310,
          unsafe_shutdowns: 2,
          data_written_tb: 4.5,
          reallocated: 12,
          pending_sectors: 3,
          uncorrectable: 1,
        },
      }],
    },
  });
  assert.equal(container.querySelector('[data-v25-disk="smart-status"]').textContent, 'Failed');
  assert.equal(container.querySelector('[data-v25-disk-smart-row="realloc"]').hidden, false);
  assert.equal(container.querySelector('[data-v25-disk="smart-realloc"]').textContent, '12');
  assert.equal(container.querySelector('[data-v25-disk="smart-pending"]').textContent, '3');
  assert.equal(container.querySelector('[data-v25-disk="smart-uncorr"]').textContent, '1');

  failPage.destroy();
  page.destroy();
});

test('net pages render Wi-Fi, Ethernet, Tailscale, WireGuard, dynamic OpenVPN (vpn-tun0), and legacy fallback', () => {
  const netSnap = {
    sys: {
      net_ifaces: [
        { iface: 'wlan0', kind: 'wifi', vpn_kind: null, operstate: 'up', link_up: true, rx_kbs: 1250, tx_kbs: 62.5, rx_bytes: 5368709120, tx_bytes: 104857600, speed_mbps: 1201, mtu: 1500, mac: 'a4:11:22:33:44:55', driver: 'mt7921e', signal_dbm: -54 },
        { iface: 'enp4s0', kind: 'ethernet', vpn_kind: null, operstate: 'up', link_up: true, rx_kbs: 0, tx_kbs: 0, rx_bytes: 0, tx_bytes: 0, speed_mbps: null, mtu: 1500, mac: '9c:11:22:33:44:01', driver: 'r8169', signal_dbm: null },
        { iface: 'tailscale0', kind: 'vpn', vpn_kind: 'tailscale', operstate: 'unknown', link_up: true, rx_kbs: 125, tx_kbs: 25, rx_bytes: 204800, tx_bytes: 51200, speed_mbps: null, mtu: 1280, mac: null, driver: null, signal_dbm: null },
        { iface: 'wg0', kind: 'vpn', vpn_kind: 'wireguard', operstate: 'unknown', link_up: true, rx_kbs: 500, tx_kbs: 250, rx_bytes: 1048576, tx_bytes: 524288, speed_mbps: null, mtu: 1420, mac: null, driver: 'wireguard', signal_dbm: null },
        { iface: 'tun0', kind: 'vpn', vpn_kind: 'openvpn', operstate: 'unknown', link_up: true, rx_kbs: 250, tx_kbs: 100, rx_bytes: 409600, tx_bytes: 204800, speed_mbps: null, mtu: 1500, mac: null, driver: 'tun', signal_dbm: null },
      ],
    },
    tailscale: {
      backend_state: 'Running',
      tailnet: 'example.ts.net',
      self: { dns_name: 'laptop.example.ts.net', tailscale_ips: ['100.64.0.12'] },
      exit_node: 'home-exit',
      peers_online: 4,
    },
  };

  // Shell dynamically exposes vpn-tun0 in visiblePages, extractThumbValues, and sidebar
  const vis = Shell.visiblePages(netSnap).map((p) => p.id);
  assert.ok(vis.includes('vpn-tun0'));
  assert.equal(vis.indexOf('vpn-tun0'), vis.indexOf('wg') + 1);
  const thumbs = Shell.extractThumbValues(netSnap);
  assert.ok(typeof thumbs.wifi === 'number' && thumbs.wifi > 0);
  assert.equal(thumbs.eth, 0);
  assert.ok(typeof thumbs['vpn-tun0'] === 'number' && thumbs['vpn-tun0'] > 0);

  const { doc } = createFakeDom('page-wifi');

  // Wi-Fi
  const wifiHost = doc.createElement('section');
  const wifi = PageNet.createNetPage({ pageId: 'wifi', container: wifiHost, document: doc, snapshot: netSnap });
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-recv"]').textContent, '10.0 Mb/s');
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-send"]').textContent, '500 kb/s');
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-state"]').textContent, 'Up');
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-speed"]').textContent, '1 201 Mb/s');
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-signal"]').textContent, '-54 dBm');
  assert.equal(wifiHost.querySelector('[data-v25-net="stat-rx_total"]').textContent, '5.00 GiB');
  assert.equal(wifiHost.querySelector('[data-v25-net="spec-driver"]').textContent, 'mt7921e');
  assert.equal(wifiHost.querySelector('[data-v25-net="spec-mac"]').textContent, 'a4:11:22:33:44:55');
  assert.equal(wifiHost.querySelector('[data-v25-net="spec-mtu"]').textContent, '1500');
  const netLine1 = wifiHost.querySelector('.v25-graph-line');
  const netLine2 = wifiHost.querySelector('.v25-graph-line2');
  assert.ok(netLine1.getAttribute('style').includes('var(--net)'));
  assert.ok(netLine2.getAttribute('style').includes('var(--mem)'));
  assert.ok(netLine2.getAttribute('style').includes('stroke-dasharray'));
  assertNoBannedCopy(wifiHost.textContent, 'wifi');
  wifi.destroy();

  // Ethernet connected but idle: valid zeros
  const ethHost = doc.createElement('section');
  const eth = PageNet.createNetPage({ pageId: 'eth', container: ethHost, document: doc, snapshot: netSnap });
  assert.equal(ethHost.querySelector('[data-v25-net="stat-state"]').textContent, 'Up');
  assert.equal(ethHost.querySelector('[data-v25-net="stat-recv"]').textContent, '0 kb/s');
  assert.equal(ethHost.querySelector('[data-v25-net="stat-send"]').textContent, '0 kb/s');
  assert.equal(ethHost.querySelector('[data-v25-net="stat-rx_total"]').textContent, '0 B');
  assert.equal(ethHost.querySelector('[data-v25-net-stat-cell="signal"]').hidden, true);
  assertNoBannedCopy(ethHost.textContent, 'eth');
  eth.destroy();

  // Tailscale with metadata card
  const tsHost = doc.createElement('section');
  const ts = PageNet.createNetPage({ pageId: 'ts', container: tsHost, document: doc, snapshot: netSnap });
  assert.equal(tsHost.querySelector('[data-v25-net="ts-card"]').hidden, false);
  assert.equal(tsHost.querySelector('[data-v25-net="ts-state"]').textContent, 'Running');
  assert.equal(tsHost.querySelector('[data-v25-net="ts-tailnet"]').textContent, 'example.ts.net');
  assert.equal(tsHost.querySelector('[data-v25-net="ts-dns"]').textContent, 'laptop.example.ts.net');
  assert.equal(tsHost.querySelector('[data-v25-net="ts-ips"]').textContent, '100.64.0.12');
  assert.equal(tsHost.querySelector('[data-v25-net="ts-exit_node"]').textContent, 'home-exit');
  assert.equal(tsHost.querySelector('[data-v25-net="ts-peers"]').textContent, '4');
  assertNoBannedCopy(tsHost.textContent, 'tailscale');
  ts.destroy();

  // WireGuard + dynamic OpenVPN tun0
  const wgHost = doc.createElement('section');
  const wg = PageNet.createNetPage({ pageId: 'wg', container: wgHost, document: doc, snapshot: netSnap });
  assert.equal(wgHost.querySelector('[data-v25-net="spec-iface"]').textContent, 'wg0');
  assert.equal(wgHost.querySelector('[data-v25-net="spec-mtu"]').textContent, '1420');
  wg.destroy();

  const ovpnHost = doc.createElement('section');
  const ovpn = PageNet.createNetPage({ pageId: 'vpn-tun0', container: ovpnHost, document: doc, snapshot: netSnap });
  assert.equal(ovpnHost.querySelector('[data-v25-net="title"]').textContent, 'tun0');
  assert.equal(ovpnHost.querySelector('[data-v25-net="subtitle"]').textContent, 'tun0 · OpenVPN');
  assert.equal(ovpnHost.querySelector('[data-v25-net="stat-recv"]').textContent, '2.0 Mb/s');
  assert.equal(ovpnHost.querySelector('[data-v25-net="stat-send"]').textContent, '800 kb/s');
  ovpn.destroy();

  // Legacy net_rx_kbs / net_tx_kbs fallback when net_ifaces is absent
  const legHost = doc.createElement('section');
  const leg = PageNet.createNetPage({
    pageId: 'wifi',
    container: legHost,
    document: doc,
    snapshot: { sys: { net_rx_kbs: 250, net_tx_kbs: 50 } },
  });
  assert.equal(legHost.querySelector('[data-v25-net="stat-recv"]').textContent, '2.0 Mb/s');
  assert.equal(legHost.querySelector('[data-v25-net="stat-send"]').textContent, '400 kb/s');
  leg.destroy();
});

test('disk & net pages escape XSS payloads, preserve valid zeros, and pass 8-language i18n + zero banned copy', () => {
  const xss = '<img src=x onerror=alert(1)>';
  const { doc } = createFakeDom('page-xss');

  const diskHost = doc.createElement('section');
  const disk = PageDisk.createDiskPage({
    index: 0,
    container: diskHost,
    document: doc,
    snapshot: {
      sys: {
        disks: [{
          block_dev: xss,
          model: xss,
          mount: xss,
          fstype: xss,
          read_mbps: 0,
          write_mbps: 0,
          busy_pct: 0,
          read_iops: 0,
          write_iops: 0,
          smart_cached: {
            ok: true,
            health_passed: true,
            power_on_hours: 0,
            power_cycles: 0,
            unsafe_shutdowns: 0,
            data_written_tb: 0,
            percentage_used: 0,
            available_spare: 100,
            media_errors: 0,
          },
        }],
      },
    },
  });
  assert.equal(diskHost.querySelectorAll('img').length, 0);
  assert.ok(!diskHost.textContent.includes('NaN'));
  assert.equal(diskHost.querySelector('[data-v25-disk="stat-read"]').textContent, '0.0 MB/s');
  assert.equal(diskHost.querySelector('[data-v25-disk="stat-busy"]').textContent, '0 %');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-hours"]').textContent, '0 h');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-cycles"]').textContent, '0');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-unsafe"]').textContent, '0');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-written"]').textContent, '0.00 TB');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-wear"]').textContent, '0 %');
  assert.equal(diskHost.querySelector('[data-v25-disk="smart-media"]').textContent, '0');

  const netHost = doc.createElement('section');
  const net = PageNet.createNetPage({
    pageId: 'ts',
    container: netHost,
    document: doc,
    snapshot: {
      sys: {
        net_ifaces: [{
          iface: xss,
          kind: 'vpn',
          vpn_kind: 'tailscale',
          operstate: 'Connected',
          link_up: true,
          rx_kbs: 0,
          tx_kbs: 0,
          rx_bytes: 0,
          tx_bytes: 0,
          driver: xss,
          mac: xss,
        }],
      },
      tailscale: { backend_state: 'Connected', tailnet: xss },
    },
  });
  assert.equal(netHost.querySelectorAll('img').length, 0);
  assertNoBannedCopy(netHost.textContent, 'sanitized ts');

  // Verify every key in V25_STRINGS and I18N_FALLBACKS across all 8 languages + refreshLabels()
  const harness = createI18nHarness();
  for (const key of [...Object.keys(PageDisk.I18N_FALLBACKS), ...Object.keys(PageNet.I18N_FALLBACKS), 'v25.page.disk_n', 'v25.page.vpn_custom']) {
    for (const lang of EXPECTED_LANGS) {
      const val = V25I18n.V25_STRINGS[lang][key];
      assert.equal(typeof val, 'string', `missing ${key}[${lang}]`);
      assert.ok(val.trim().length > 0, `blank ${key}[${lang}]`);
      assertNoBannedCopy(val, `${key}[${lang}]`);
    }
  }

  for (const lang of EXPECTED_LANGS) {
    harness.window.i18n.set(lang);
    const lHost = doc.createElement('section');
    const dCtrl = PageDisk.createDiskPage({ index: 0, container: lHost, document: doc, window: harness.window, t: harness.window.t });
    dCtrl.refreshLabels();
    assert.ok(lHost.querySelector('[data-v25-disk="smart-btn"]').textContent.trim().length > 0);
    const nHost = doc.createElement('section');
    const nCtrl = PageNet.createNetPage({ pageId: 'wifi', container: nHost, document: doc, window: harness.window, t: harness.window.t });
    nCtrl.refreshLabels();
    assert.equal(nHost.querySelector('[data-v25-net-lbl="net.stats_title"]').textContent, V25I18n.V25_STRINGS[lang]['net.stats_title']);
    dCtrl.destroy();
    nCtrl.destroy();
  }

  disk.destroy();
  net.destroy();
});
