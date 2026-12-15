'use strict';
// Unit, fixture, DOM interaction, and accessibility coverage for the v25 Summary view.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SUMMARY_PATH = path.join(__dirname, '..', 'renderer', 'v25-summary.js');
const SNAPSHOT_V1_PATH = path.join(__dirname, '..', '..', 'tests', 'fixtures', 'snapshot-v1.json');
const NDJSON_V2_PATH = path.join(__dirname, '..', '..', 'tests', 'fixtures', 'ndjson', 'linux-v2-stream.ndjson');

const Sum = require(SUMMARY_PATH);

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

function createFakeDom(opts = {}) {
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
      const self = this;
      this._style = {};
      if (attrs.style) {
        for (const decl of String(attrs.style).split(';')) {
          const idx = decl.indexOf(':');
          if (idx > 0) {
            const k = decl.slice(0, idx).trim();
            const v = decl.slice(idx + 1).trim();
            if (k) self._style[k] = v;
          }
        }
      }
      this.style = new Proxy(this._style, {
        set(target, prop, val) {
          target[prop] = String(val);
          self.attrs.style = Object.entries(target).map(([k, v]) => `${k}: ${v}`).join('; ');
          return true;
        },
        get(target, prop) {
          return target[prop];
        },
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
    _classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
    setAttribute(name, val) {
      this.attrs[name] = String(val);
      if (name === 'style') {
        for (const k of Object.keys(this._style)) delete this._style[k];
        for (const decl of String(val).split(';')) {
          const idx = decl.indexOf(':');
          if (idx > 0) this._style[decl.slice(0, idx).trim()] = decl.slice(idx + 1).trim();
        }
      }
    }
    removeAttribute(name) { delete this.attrs[name]; }

    appendChild(node) {
      node.parentNode = this;
      this.childNodes.push(node);
      if (node.nodeType === 1) this.children.push(node);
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

    set innerHTML(html) {
      this._clearChildren();
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(String(html || '')))) {
        if (m[4] !== undefined) {
          const text = decodeEntities(m[4]);
          if (text) stack[stack.length - 1].appendChild(new TextNode(text));
          continue;
        }
        const isClose = Boolean(m[1]);
        const tag = m[2].toLowerCase();
        if (isClose) {
          if (stack.length > 1 && stack[stack.length - 1].tagName === tag.toUpperCase()) stack.pop();
          continue;
        }
        const el = new FakeElement(tag, parseAttrs(m[3] || ''));
        stack[stack.length - 1].appendChild(el);
        if (!/\/\s*$/.test(m[3] || '')) stack.push(el);
      }
    }

    matches(selector) {
      return selector.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        const chunks = part.split(/\s+/);
        if (chunks.length > 1) {
          if (!this._matchesSimple(chunks[chunks.length - 1])) return false;
          let cur = this.parentNode;
          for (let i = chunks.length - 2; i >= 0; i -= 1) {
            while (cur && cur.nodeType === 1 && !cur._matchesSimple(chunks[i])) cur = cur.parentNode;
            if (!cur || cur.nodeType !== 1) return false;
            cur = cur.parentNode;
          }
          return true;
        }
        return this._matchesSimple(part);
      });
    }

    _matchesSimple(part) {
      let rest = part;
      const tagM = /^([a-zA-Z][\w-]*)/.exec(rest);
      if (tagM) {
        if (this.tagName !== tagM[1].toUpperCase()) return false;
        rest = rest.slice(tagM[0].length);
      }
      for (const attrM of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        const actual = this.getAttribute(attrM[1]);
        if (actual === null) return false;
        if (attrM[2] !== undefined && actual !== attrM[2]) return false;
      }
      const noAttrs = rest.replace(/\[[^\]]*\]/g, '');
      for (const idM of noAttrs.matchAll(/#([\w-]+)/g)) {
        if (this.attrs.id !== idM[1]) return false;
      }
      for (const clsM of noAttrs.matchAll(/\.([\w-]+)/g)) {
        if (!this.classList.contains(clsM[1])) return false;
      }
      return true;
    }

    closest(selector) {
      for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
        if (cur.matches(selector)) return cur;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }

    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) {
      const list = this.listeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
  }

  doc = {
    documentElement: new FakeElement('html', { lang: opts.lang || 'en' }),
    body: new FakeElement('body'),
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    getElementById(id) {
      const stack = [this.body];
      while (stack.length) {
        const cur = stack.shift();
        if (cur.attrs && cur.attrs.id === id) return cur;
        stack.unshift(...cur.children);
      }
      return null;
    },
  };
  doc.documentElement.lang = opts.lang || 'en';
  doc.documentElement.appendChild(doc.body);
  const pageSum = new FakeElement('section', { id: 'page-sum' });
  doc.body.appendChild(pageSum);

  function click(el) {
    const evt = { target: el, preventDefault() {} };
    for (let cur = el; cur; cur = cur.parentNode) {
      for (const fn of (cur.listeners && cur.listeners.click) || []) fn(evt);
    }
  }

  return { doc, pageSum, click };
}

test('extractSummaryModel() parses snapshot-v1.json and linux-v2-stream.ndjson accurately', () => {
  const snapV1 = JSON.parse(fs.readFileSync(SNAPSHOT_V1_PATH, 'utf8'));
  const m1 = Sum.extractSummaryModel(snapV1);
  assert.equal(m1.cpu.model, '13th Gen Intel(R) Core(TM) i7-13650HX');
  assert.equal(m1.cpu.temp, 69);
  assert.equal(m1.cpu.tempKind, 'package');
  assert.equal(m1.cpu.avg, 62);
  assert.equal(m1.cpu.max, 66);
  assert.equal(m1.cpu.usage, 3.4);
  assert.equal(m1.cpu.power, 6.8);
  assert.equal(m1.cpu.clockGhz, 1.34);

  assert.equal(m1.gpu.present, true);
  assert.equal(m1.gpu.name, 'NVIDIA GeForce RTX 4060 Laptop GPU');
  assert.equal(m1.gpu.temp, 51);
  assert.equal(m1.gpu.usage, 2);
  assert.equal(m1.gpu.power, 3.19);
  assert.equal(m1.gpu.clockMhz, 210);

  assert.equal(m1.memory.ramPct, 40);
  assert.equal(m1.fans.length, 3);
  assert.deepEqual(m1.fans.map((f) => [f.id, f.rpm, f.percent]), [
    ['fan1', 4200, 63],
    ['fan2', 2600, 39],
    ['fan3', 4200, 63],
  ]);
  assert.equal(m1.disks.length, 2);
  assert.equal(m1.disks[0].dev, 'nvme0n1');
  assert.equal(m1.disks[0].mount, '/mnt/disk0');

  const lines = fs.readFileSync(NDJSON_V2_PATH, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.length >= 2);
  const mNd0 = Sum.extractSummaryModel(lines[0]);
  const mNd1 = Sum.extractSummaryModel(lines[1]);
  assert.equal(mNd0.cpu.usage, 11.8);
  assert.equal(mNd1.cpu.usage, 13.3);
  assert.equal(mNd0.power.profileKey, 'balanced');
  assert.equal(mNd0.network.rxMbps, 2.4);
  assert.equal(mNd0.network.txMbps, 0.6);
});

test('handles null/asleep dGPU, null snapshot, and valid zero telemetry without NaN', () => {
  const nullModel = Sum.extractSummaryModel(null);
  assert.equal(nullModel.cpu.temp, null);
  assert.equal(nullModel.gpu.present, false);
  assert.deepEqual(nullModel.fans, []);
  assert.deepEqual(nullModel.disks, []);

  const zeroAndAsleepSnap = {
    cpu: { model: 'Test CPU', package: 0, avg: 0, max: 0, usage: 0, freq_ghz: 0, epp: 'power' },
    cpu_watts: 0,
    rapl_available: true,
    gpu: { mode: 'Integrated', active: null },
    fans: [{ label: 'cpu_fan', rpm: 0, percent: 0, cap: 6000 }],
    battery: { capacity: 0, on_ac: false, charge_limit: 80, health_percent: 90 },
    sys: {
      ram_used_gb: 0, ram_total_gb: 16, ram_percent: 0,
      swap_used_gb: 0, swap_total_gb: 0,
      rx_mbps: 0, tx_mbps: 0,
      disks: [{ block_dev: 'nvme0n1', mount: '/', used_gb: 0, total_gb: 500, percent: 0, temp: 0, read_mbps: 0, write_mbps: 0 }],
    },
  };

  const { doc, pageSum } = createFakeDom();
  const sum = Sum.createSummary({ container: pageSum, document: doc, snapshot: zeroAndAsleepSnap });

  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-temp"]').textContent, '0');
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-unit"]').textContent, '°C');
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-usage"]').textContent, '0 %');
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-power"]').textContent, '0.0 W');
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-clock"]').textContent, '0.00 GHz');

  assert.equal(pageSum.querySelector('[data-v25-sum="gpu-model"]').textContent, '—');
  assert.equal(pageSum.querySelector('[data-v25-sum="gpu-temp"]').textContent, '—');
  assert.equal(pageSum.querySelector('[data-v25-sum="gpu-unit"]').textContent, '');
  assert.equal(pageSum.querySelector('[data-v25-sum="gpu-usage"]').textContent, '—');
  assert.equal(pageSum.querySelector('[data-v25-sum="vram-text"]').textContent, '—');

  assert.equal(pageSum.querySelector('[data-v25-sum="bat-pct"]').textContent, '0 %');
  assert.equal(pageSum.querySelector('[data-v25-sum="net-rx"]').textContent, '0.0 Mb/s');
  sum.update({ ...zeroAndAsleepSnap, sys: { ...zeroAndAsleepSnap.sys, rx_mbps: 0.22 } });
  assert.equal(pageSum.querySelector('[data-v25-sum="net-rx"]').textContent, '220 kb/s');
  assert.equal(pageSum.querySelector('.v25-sum-fan-rpm').textContent, '0 rpm');
  assert.equal(pageSum.querySelector('.v25-sum-fan-pct').textContent, '0 %');
  assert.ok(!pageSum.querySelector('.v25-sum-grid').textContent.includes('NaN'));

  // When rapl_available is false, CPU power must not fabricate 0 W
  sum.update({ ...zeroAndAsleepSnap, rapl_available: false, cpu_watts: 0 });
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-power"]').textContent, '—');
  sum.destroy();
});

test('fan curve limit marker positions left: <pct>% accurately and clamps 0..100', () => {
  const snap = {
    fans: [
      { label: 'cpu_fan', rpm: 3800, percent: 87, cap: 6700 },
      { label: 'gpu_fan', rpm: 2700, percent: 60, curve_limit_percent: 140 },
      { label: 'mid_fan', rpm: 1200, percent: 20, curve_limit_percent: -10 },
    ],
  };

  const m = Sum.extractSummaryModel(snap, { curveLimits: { fan1: 92 } });
  assert.deepEqual(m.fans.map((f) => f.curveLimitPercent), [92, 100, 0]);

  const { doc, pageSum } = createFakeDom();
  const sum = Sum.createSummary({
    container: pageSum,
    document: doc,
    snapshot: snap,
    curveLimits: { fan1: 92 },
  });

  const ticks = pageSum.querySelectorAll('.v25-fanbar-limit');
  assert.equal(ticks.length, 3);
  assert.equal(ticks[0].style.left, '92%');
  assert.equal(ticks[1].style.left, '100%');
  assert.equal(ticks[2].style.left, '0%');

  // Verify cap / maxRpm derivation and activeCurve fallback
  const mCap = Sum.extractSummaryModel(
    { fans: [{ label: 'cpu_fan', rpm: 3000, percent: 50, cap: 5600 }] },
    { maxRpm: { cpu: 7000 } }
  );
  assert.equal(mCap.fans[0].curveLimitPercent, 80);

  const mCurve = Sum.extractSummaryModel(
    { fans: [{ label: 'cpu_fan', rpm: 3000, percent: 50 }] },
    { activeCurve: { cpu: { temps: [40, 80], pwms: [64, 204] } } }
  );
  assert.equal(mCurve.fans[0].curveLimitPercent, 80);

  sum.destroy();
});

test('window switching (1m / 3m / 15m) updates aria-pressed, axis label, and graph paths', () => {
  const { doc, pageSum, click } = createFakeDom();
  const fx = Sum.buildDemoFixture();
  const sum = Sum.createSummary({
    container: pageSum,
    document: doc,
    history: fx.history,
    snapshot: fx.snapshots[fx.snapshots.length - 1],
  });

  const pathLenFor = () => pageSum.querySelector('[data-v25-graph="cpu_temp"] .v25-graph-line').getAttribute('d').length;

  assert.equal(sum.windowKey, '3m');
  assert.equal(pageSum.querySelector('[data-v25-sum="hist-ago"]').textContent, '3 min ago');
  assert.equal(pageSum.querySelector('[data-v25-win="3m"]').getAttribute('aria-pressed'), 'true');
  assert.equal(pageSum.querySelector('[data-v25-win="1m"]').getAttribute('aria-pressed'), 'false');
  const len3m = pathLenFor();

  click(pageSum.querySelector('[data-v25-win="1m"]'));
  assert.equal(sum.windowKey, '1m');
  assert.equal(pageSum.querySelector('[data-v25-sum="hist-ago"]').textContent, '1 min ago');
  assert.equal(pageSum.querySelector('[data-v25-win="1m"]').getAttribute('aria-pressed'), 'true');
  assert.equal(pageSum.querySelector('[data-v25-win="3m"]').getAttribute('aria-pressed'), 'false');
  const len1m = pathLenFor();

  click(pageSum.querySelector('[data-v25-win="15m"]'));
  assert.equal(sum.windowKey, '15m');
  assert.equal(pageSum.querySelector('[data-v25-sum="hist-ago"]').textContent, '15 min ago');
  assert.equal(pageSum.querySelector('[data-v25-win="15m"]').getAttribute('aria-pressed'), 'true');
  const len15m = pathLenFor();

  assert.ok(len1m < len3m && len3m < len15m, `expected 1m (${len1m}) < 3m (${len3m}) < 15m (${len15m})`);
  assert.equal(pageSum.querySelectorAll('.v25-graph-line').length, 7);
  sum.destroy();
});

test('buildDemoFixture() is deterministic and hydrates automatically on ?fixture=v25-demo', () => {
  const a = Sum.buildDemoFixture();
  const b = Sum.buildDemoFixture();
  assert.deepEqual(a, b);
  assert.equal(a.history.cpuTemp.length, 900);
  assert.equal(a.history.net.length, 180);
  assert.ok(a.snapshots.length >= 1);

  const { doc, pageSum } = createFakeDom();
  const fakeWin = { location: { search: '?fixture=v25-demo' } };
  assert.equal(Sum.isDemoFixtureActive(fakeWin), true);

  const sum = Sum.createSummary({ container: pageSum, document: doc, window: fakeWin });
  assert.equal(pageSum.querySelector('[data-v25-sum="cpu-model"]').textContent, 'Intel Core i7-13650HX');
  assert.ok(pageSum.querySelector('[data-v25-graph="cpu_temp"] .v25-graph-line').getAttribute('d').startsWith('M0 '));
  assert.ok(pageSum.querySelector('[data-v25-graph="net"] .v25-graph-line').getAttribute('d').startsWith('M0 '));
  sum.destroy();
});

test('.v25-num is ONLY on CPU & GPU main temperature numbers, zero AI slop, accessible buttons, navigation & i18n', () => {
  const { doc, pageSum, click } = createFakeDom({ lang: 'es' });
  const snapV1 = JSON.parse(fs.readFileSync(SNAPSHOT_V1_PATH, 'utf8'));
  const navCalls = [];
  const sum = Sum.createSummary({
    container: pageSum,
    document: doc,
    snapshot: snapV1,
    onNavigate: (id) => navCalls.push(id),
  });

  // Strictly 2 .v25-num elements: cpu-temp and gpu-temp
  const numEls = pageSum.querySelectorAll('.v25-num');
  assert.equal(numEls.length, 2);
  assert.deepEqual(
    numEls.map((el) => el.getAttribute('data-v25-sum')),
    ['cpu-temp', 'gpu-temp']
  );

  // Zero AI slop strings anywhere in rendered DOM
  const text = pageSum.textContent;
  const banned = [
    'Normal', 'Connected', 'Under the curve', 'At limit', 'Healthy', 'Guardian active',
    'Bajo la curva', 'En el límite', 'Vigilante activo', 'Conectado', 'Conectada', 'SMART: sano',
  ];
  for (const word of banned) {
    assert.ok(!text.includes(word), `rendered text must not contain banned slop "${word}"`);
  }

  // Every <button> in rendered DOM has accessible name
  const domButtons = pageSum.querySelectorAll('button');
  assert.ok(domButtons.length >= 10);
  for (const btn of domButtons) {
    const hasAccessibleName = Boolean(
      btn.textContent.trim()
      || btn.getAttribute('aria-label')
      || btn.getAttribute('title')
      || btn.getAttribute('data-i18n')
    );
    assert.ok(hasAccessibleName, `button missing accessible name: ${JSON.stringify(btn.attrs)}`);
  }

  // Static template check matching a11y.test.js regex
  const src = fs.readFileSync(SUMMARY_PATH, 'utf8');
  const re = /<button\b([^>]*)>([^]*?)<\/button>/g;
  let m;
  while ((m = re.exec(src))) {
    const inner = m[2].replace(/<[^>]+>/g, '').trim();
    const hasAttrName = /\b(aria-label|aria-labelledby|title)=/.test(m[1]) || /data-i18n=/.test(m[1]);
    assert.ok(inner || hasAttrName, `static <button${m[1]}> has no accessible name`);
  }

  // Navigation callbacks on fan & disk row clicks
  click(pageSum.querySelector('[data-v25-go="fan2"]'));
  click(pageSum.querySelector('[data-v25-go="d1"]'));
  assert.deepEqual(navCalls, ['fan2', 'd1']);

  // refreshLabels updates localized strings when language switches
  assert.equal(pageSum.querySelector('[data-v25-lbl="summary.memory"]').textContent, 'Memoria');
  doc.documentElement.lang = 'en';
  sum.refreshLabels();
  assert.equal(pageSum.querySelector('[data-v25-lbl="summary.memory"]').textContent, 'Memory');
  assert.equal(pageSum.querySelector('[data-v25-sum="hist-ago"]').textContent, '3 min ago');

  sum.destroy();
  assert.equal(pageSum.children.length, 0);
});
