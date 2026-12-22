'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FANS_PAGE_PATH = path.resolve(__dirname, '..', 'renderer', 'v25-page-fans.js');
const PageFans = require(FANS_PAGE_PATH);
const { createEnv } = require('./helpers/dom-shim.js');

const BANNED_COPY = [
  'Normal', 'Healthy', 'Connected', 'Disconnected',
  'Under the curve', 'At limit', 'Guardian active',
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

function createFakeDom(id = 'page-fan1', lang = 'en') {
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
      this._value = attrs.value !== undefined ? String(attrs.value) : '';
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
    get value() { return this._value; }
    set value(v) {
      this._value = String(v ?? '');
      this.attrs.value = this._value;
    }
    get hidden() { return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden'); }
    set hidden(v) {
      if (v) this.attrs.hidden = '';
      else delete this.attrs.hidden;
    }
    _classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
    setAttribute(name, val) {
      this.attrs[name] = String(val);
      if (name === 'value') this._value = String(val);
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
          const selfClosing = rawAttrs.trim().endsWith('/') || /^(input|br|hr|img|meta|link)$/i.test(m[2]);
          const el = new FakeElement(m[2], parseAttrs(rawAttrs.replace(/\/\s*$/, '')));
          stack[stack.length - 1].appendChild(el);
          if (!selfClosing) stack.push(el);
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

    dispatch(type, target = this) {
      for (const fn of (this.listeners[type] || []).slice()) {
        fn({ type, target });
      }
    }

    click() { this.dispatch('click'); }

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
  return { doc, container };
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function sampleSnapshot(overrides = {}) {
  return Object.assign({
    cpu: { model: 'Intel Core i9-13980HX', tjmax: 100, package_temp: 68 },
    gpu: { name: 'NVIDIA GeForce RTX 4080', slowdown_temp: 87, temp: 62 },
    fans: [
      { label: 'cpu_fan', rpm: 3800, percent: 54, curve_limit_percent: 85, max_rpm: 7000 },
      { label: 'gpu_fan', rpm: 3200, percent: 48, curve_limit_percent: 80, max_rpm: 6900 },
      { label: 'mid_fan', rpm: 4100, percent: 58, curve_limit_percent: 90, max_rpm: 7500 },
    ],
  }, overrides);
}

test('constants exported', () => {
  assert.equal(PageFans.RISK_MIN_C, 55);
  assert.equal(PageFans.RISK_MAX_C, 100);
  assert.equal(PageFans.DEFAULT_RISK_C, 85);
  assert.equal(PageFans.CALIBRATION_KEY, 'v25FanCalibration');
  assert.equal(PageFans.RISK_ZONE_PREFIX, 'v25RiskZone:');
});

test('deriveRiskZone handles Intel CPU, AMD CPU, NVIDIA GPU, AMD GPU, mid, extra, default, and overrides', () => {
  const intel = PageFans.deriveRiskZone('cpu', {
    cpu: { model: 'Intel Core Ultra 9 185H', tjmax: 105 },
  });
  assert.equal(intel.riskTempC, 90);
  assert.equal(intel.reasonKey, 'fans.reason_intel_cpu');
  assert.equal(intel.isCustom, false);

  const amdCpu = PageFans.deriveRiskZone('cpu', {
    cpu: { model: 'AMD Ryzen 9 7945HX', tctl_max: 95 },
  });
  assert.equal(amdCpu.riskTempC, 80);
  assert.equal(amdCpu.reasonKey, 'fans.reason_amd_cpu');

  const amdCpuNoVendor = PageFans.deriveRiskZone('cpu', {
    cpu: { tctl_max: 92 },
  });
  assert.equal(amdCpuNoVendor.riskTempC, 77);
  assert.equal(amdCpuNoVendor.reasonKey, 'fans.reason_amd_cpu');

  const nvidia = PageFans.deriveRiskZone('gpu', {
    gpu: { name: 'NVIDIA RTX 4090', slowdown_temp: 87 },
  });
  assert.equal(nvidia.riskTempC, 85);
  assert.equal(nvidia.reasonKey, 'fans.reason_nvidia_gpu');

  const nvidiaFallbackMax = PageFans.deriveRiskZone('gpu', {
    gpus: [{ vendor: 'NVIDIA', max_temp: 90 }],
  });
  assert.equal(nvidiaFallbackMax.riskTempC, 88);
  assert.equal(nvidiaFallbackMax.reasonKey, 'fans.reason_nvidia_gpu');

  const amdGpu = PageFans.deriveRiskZone('gpu', {
    gpu: { name: 'AMD Radeon RX 7900M', crit_temp: 100 },
  });
  assert.equal(amdGpu.riskTempC, 85);
  assert.equal(amdGpu.reasonKey, 'fans.reason_amd_gpu');

  const amdGpuLowClamp = PageFans.deriveRiskZone('gpu', {
    gpu: { vendor: 'AMD', crit_temp: 70 },
  });
  assert.equal(amdGpuLowClamp.riskTempC, 65);

  const amdGpuHighClamp = PageFans.deriveRiskZone('gpu', {
    gpu: { vendor: 'AMD', crit_temp: 120 },
  });
  assert.equal(amdGpuHighClamp.riskTempC, 95);

  const mid = PageFans.deriveRiskZone('mid', {
    cpu: { model: 'Intel Core i9', tjmax: 100 },
    gpu: { name: 'NVIDIA RTX 4080', slowdown_temp: 84 },
  });
  assert.equal(mid.riskTempC, 82);
  assert.equal(mid.reasonKey, 'fans.reason_mid');

  const midOneSensor = PageFans.deriveRiskZone('mid', {
    cpu: { model: 'Intel Core i9', tjmax: 100 },
  });
  assert.equal(midOneSensor.riskTempC, 85);
  assert.equal(midOneSensor.reasonKey, 'fans.reason_mid');

  const extraFan4 = PageFans.deriveRiskZone('fan4', {
    cpu: { model: 'AMD Ryzen 7', tctl_max: 95 },
    gpu: { name: 'NVIDIA RTX 4070', slowdown_temp: 88 },
  });
  assert.equal(extraFan4.riskTempC, 80);
  assert.equal(extraFan4.reasonKey, 'fans.reason_mid');

  const fallback = PageFans.deriveRiskZone('cpu', null);
  assert.equal(fallback.riskTempC, 85);
  assert.equal(fallback.source, 'default');
  assert.equal(fallback.reasonKey, 'fans.reason_default');

  const wrapped = PageFans.deriveRiskZone('gpu', {
    data: { gpu: { vendor: 'NVIDIA', slowdown_temp: 89 } },
  });
  assert.equal(wrapped.riskTempC, 87);

  const customValid = PageFans.deriveRiskZone('cpu', {
    cpu: { model: 'Intel', tjmax: 100 },
  }, { cpu: 72 });
  assert.equal(customValid.riskTempC, 72);
  assert.equal(customValid.derivedTempC, 85);
  assert.equal(customValid.isCustom, true);
  assert.equal(customValid.reasonKey, 'fans.reason_custom');

  const customLow = PageFans.deriveRiskZone('cpu', {}, { cpu: 30 });
  assert.equal(customLow.riskTempC, 55);
  assert.equal(customLow.isCustom, true);

  const customHigh = PageFans.deriveRiskZone('gpu', {}, { gpu: 130 });
  assert.equal(customHigh.riskTempC, 100);
  assert.equal(customHigh.isCustom, true);

  const resetToDerived = PageFans.deriveRiskZone('cpu', {
    cpu: { model: 'Intel', tjmax: 100 },
  }, {});
  assert.equal(resetToDerived.riskTempC, 85);
  assert.equal(resetToDerived.isCustom, false);
});

test('extractFanModel works dynamically for 1-fan, 4-fan, and 5-fan machines', () => {
  const oneFan = {
    cpu: { model: 'Intel', tjmax: 100, temp: 55 },
    fans: [{ label: 'cpu_fan', rpm: 2800, percent: 40 }],
  };
  const m1 = PageFans.extractFanModel(oneFan, 0);
  assert.equal(m1.id, 'fan1');
  assert.equal(m1.key, 'cpu');
  assert.equal(m1.rpm, 2800);
  assert.equal(m1.sensorTempC, 55);
  assert.equal(m1.curvePoints.length, 8);
  assert.ok(m1.dbaEst > 24);

  const fourFans = {
    cpu: { model: 'AMD Ryzen 9', tctl_max: 95, temp: 70 },
    gpu: { name: 'NVIDIA RTX 4080', slowdown_temp: 87, temp: 65 },
    fans: [
      { label: 'fan1', rpm: 3100, percent: 45 },
      { label: 'fan2', rpm: 3400, percent: 50 },
      { label: 'fan3', rpm: 2900, percent: 42 },
      { label: 'fan4', rpm: 2500, percent: 38 },
    ],
  };
  const f4 = PageFans.extractFanModel(fourFans, 3);
  assert.equal(f4.id, 'fan4');
  assert.equal(f4.key, 'fan4');
  assert.equal(f4.rpm, 2500);
  assert.equal(f4.sensorTempC, 70);
  assert.equal(f4.riskZone.riskTempC, 80);
  assert.equal(f4.riskZone.reasonKey, 'fans.reason_mid');

  const fiveFans = {
    fans: [
      { label: 'cpu_fan', rpm: 1000, percent: 20 },
      { label: 'gpu_fan', rpm: 1200, percent: 22 },
      { label: 'mid_fan', rpm: 1300, percent: 25 },
      { label: 'fan4', rpm: 1400, percent: 28 },
      { label: 'fan5', rpm: 1500, percent: 30 },
    ],
  };
  const f5 = PageFans.extractFanModel(fiveFans, 4);
  assert.equal(f5.id, 'fan5');
  assert.equal(f5.key, 'fan5');
  assert.equal(f5.rpm, 1500);
  assert.equal(f5.percent, 30);
  assert.equal(f5.riskZone.reasonKey, 'fans.reason_default');

  const missingSlot = PageFans.extractFanModel(oneFan, 2);
  assert.equal(missingSlot.rpm, null);
  assert.equal(missingSlot.percent, null);
  assert.equal(missingSlot.dbaEst, null);
});

test('saveCalibration, loadCalibration, and broken storage safety', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(PageFans.loadCalibration(storage), {});

  const ok = PageFans.saveCalibration(storage, 'cpu', {
    points: [[60, 2600], [255, 6800]],
    maxRpm: 6800,
    minRpm: 2600,
    calibrated: true,
  });
  assert.equal(ok, true);
  assert.equal(PageFans.loadCalibration(storage).cpu.maxRpm, 6800);

  // Broken JSON
  assert.deepEqual(PageFans.loadCalibration({ getItem: () => '{bad json' }), {});
  assert.deepEqual(PageFans.loadCalibration({ getItem: () => '[]' }), {});
  assert.deepEqual(PageFans.loadCalibration({ getItem: () => { throw new Error('blocked'); } }), {});
  assert.equal(PageFans.saveCalibration({
    getItem: () => '{}',
    setItem: () => { throw new Error('quota'); },
  }, 'cpu', { maxRpm: 6000 }), false);
  assert.equal(PageFans.saveCalibration(null, 'cpu', {}), false);
  assert.deepEqual(PageFans.loadCalibration(null), {});
  // Reject prototype-polluting keys
  assert.equal(PageFans.saveCalibration(storage, '__proto__', { maxRpm: 1 }), false);
  assert.equal(PageFans.saveCalibration(storage, 'constructor', { maxRpm: 1 }), false);
  assert.equal(PageFans.saveCalibration(storage, 'prototype', { maxRpm: 1 }), false);
});

test('computeCalibrationHeadroom works with RogFanCurveModel and pure-math fallback', () => {
  const store = {
    cpu: { points: [[50, 2400], [150, 4600], [255, 6800]], maxRpm: 6800, minRpm: 2400, calibrated: true },
  };
  const hr = PageFans.computeCalibrationHeadroom({ key: 'cpu', cap: 4600 }, store);
  assert.equal(hr.calibrated, true);
  assert.equal(hr.minRpm, 2400);
  assert.equal(hr.maxRpm, 6800);
  assert.ok(hr.curveLimitPct > 0 && hr.curveLimitPct <= 100);

  const uncal = PageFans.computeCalibrationHeadroom({
    key: 'gpu',
    curve: { temps: [40, 100], pwms: [0, 204] },
  }, {});
  assert.equal(uncal.calibrated, false);
  assert.equal(uncal.maxRpm, 6900);
  assert.equal(uncal.curveLimitPct, 80);

  // Load module in isolated VM without RogFanCurveModel to test pure math fallback
  const src = fs.readFileSync(FANS_PAGE_PATH, 'utf8');
  const mod = { exports: {} };
  vm.runInNewContext(src, { module: mod, exports: mod.exports });
  const fallbackHr = mod.exports.computeCalibrationHeadroom({ key: 'cpu', cap: 3500, max_rpm: 7000 }, {});
  assert.equal(fallbackHr.calibrated, false);
  assert.equal(fallbackHr.maxRpm, 7000);
  assert.equal(fallbackHr.curveLimitPct, 50);
  const fallbackModel = mod.exports.extractFanModel({
    fans: [{ label: 'cpu_fan', rpm: 3500, percent: 50, max_rpm: 7000 }],
  }, 0);
  assert.ok(fallbackModel.dbaEst > 24);
});

test('renderCurveSvg outputs grid, shaded risk zone, polyline, 8 points, and operating dot', () => {
  const curve = [
    { temp: 30, pct: 0 },
    { temp: 40, pct: 15 },
    { temp: 50, pct: 25 },
    { temp: 60, pct: 40 },
    { temp: 70, pct: 55 },
    { temp: 80, pct: 70 },
    { temp: 90, pct: 85 },
    { temp: 100, pct: 100 },
  ];
  const svg = PageFans.renderCurveSvg(curve, {
    riskTempC: 85,
    sensorTempC: 68,
    percent: 54,
    maxRpm: 7000,
  });
  assert.match(svg, /<svg[^>]*class="v25-fan-curve-svg"/);
  assert.match(svg, /<rect[^>]*class="v25-fan-risk-zone"/);
  assert.match(svg, /<line[^>]*class="v25-fan-risk-line"/);
  assert.doesNotMatch(svg, /--danger|#e05252/i);
  assert.match(svg, /<polyline[^>]*class="v25-fan-curve-line"/);
  const ptMatches = svg.match(/class="v25-fan-curve-pt"/g) || [];
  assert.equal(ptMatches.length, 8);
  assert.match(svg, /class="v25-fan-op-dot"/);
  const ariaMatches = svg.match(/aria-label="/g) || [];
  assert.ok(ariaMatches.length >= 9);

  // Without sensor temp / percent, no operating dot
  const svgNoOp = PageFans.renderCurveSvg({ temps: [30, 50, 70, 90], pwms: [0, 64, 128, 255] }, { riskTempC: 80 });
  assert.doesNotMatch(svgNoOp, /v25-fan-op-dot/);
});

test('createFanPage curve editing, setFanConfig apply (ok + fail), calibration, and risk override', async () => {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  const storage = createMemoryStorage();
  const applyCalls = [];
  const riskEvents = [];
  const calEvents = [];
  let applyResult = { ok: true };
  let benchResult = {
    ok: true,
    max: { cpu: 6850, gpu: 6750 },
    calibration: {
      cpu: [[50, 2400], [150, 4600], [255, 6850]],
      gpu: [[50, 2300], [255, 6750]],
    },
  };

  const rog = {
    setFanConfig: async (payload) => {
      applyCalls.push(payload);
      if (applyResult instanceof Error) throw applyResult;
      return applyResult;
    },
    fanBenchmark: async () => {
      if (benchResult instanceof Error) throw benchResult;
      return benchResult;
    },
  };

  const page = PageFans.createFanPage({
    index: 0,
    container,
    document: doc,
    rog,
    storage,
    onRiskChange: (role, temp) => riskEvents.push([role, temp]),
    onCalibrationChange: (key, cal) => calEvents.push([key, cal]),
    snapshot: sampleSnapshot(),
    fanCfg: {
      profile: 'performance',
      curves: {
        cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 26, 51, 89, 128, 179, 217, 255] },
      },
      cap: { cpu: 6500 },
    },
  });

  // Edit point 0 temp and pct
  const tInput0 = container.querySelector('[data-v25-fan-temp="0"]');
  tInput0.value = '35';
  tInput0.dispatch('change', tInput0);
  const pInput0 = container.querySelector('[data-v25-fan-pct="0"]');
  pInput0.value = '12';
  pInput0.dispatch('change', pInput0);
  assert.equal(page.getState().curveDraft[0].temp, 35);
  assert.equal(page.getState().curveDraft[0].pct, 12);

  // Enforce strictly ascending clamp: point 0 cannot go >= point 1 (40)
  const tInput0Clamp = container.querySelector('[data-v25-fan-temp="0"]');
  tInput0Clamp.value = '50';
  tInput0Clamp.dispatch('change', tInput0Clamp);
  assert.equal(page.getState().curveDraft[0].temp, 39);

  // Apply curve success
  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].profile, 'performance');
  assert.equal(applyCalls[0].curves.cpu.temps[0], 39);
  assert.equal(page.getState().statusMsg, 'Curve applied.');

  // Apply curve error response
  applyResult = { ok: false, err: 'denied' };
  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /denied/);

  // Apply curve thrown error
  applyResult = new Error('ipc down');
  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /ipc down/);

  // Calibrate success persists to storage & notifies callback
  container.querySelector('[data-v25-fan="calibrate-btn"]').click();
  await flushMicrotasks();
  assert.equal(calEvents.length, 1);
  assert.equal(calEvents[0][0], 'cpu');
  assert.equal(PageFans.loadCalibration(storage).cpu.maxRpm, 6850);
  assert.equal(page.getState().statusMsg, 'Calibrated limits saved.');

  // Calibrate failure
  benchResult = { ok: false, err: 'cancelled' };
  container.querySelector('[data-v25-fan="calibrate-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /cancelled/);

  // Calibrate throw
  benchResult = new Error('timeout');
  container.querySelector('[data-v25-fan="calibrate-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /timeout/);

  // Risk override + reset
  const riskInput = container.querySelector('[data-v25-fan="risk-input"]');
  riskInput.value = '74';
  riskInput.dispatch('change', riskInput);
  assert.equal(page.getState().model.riskZone.riskTempC, 74);
  assert.equal(page.getState().model.riskZone.isCustom, true);
  assert.deepEqual(riskEvents[0], ['cpu', 74]);

  container.querySelector('[data-v25-fan="risk-reset"]').click();
  assert.equal(page.getState().model.riskZone.riskTempC, 85);
  assert.equal(page.getState().model.riskZone.isCustom, false);

  // refreshLabels + update + destroy
  page.refreshLabels();
  page.update(sampleSnapshot({ fans: [{ label: 'cpu_fan', rpm: 4200, percent: 60 }] }), {
    curves: { cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 30, 60, 90, 120, 160, 210, 255] } },
  });
  assert.equal(page.getState().model.rpm, 4200);
  page.destroy();
  assert.equal(container.children.length, 0);
});

test('worst-case values (100 %, 9999 rpm, 105 °C) keep nowrap and tabular-nums', () => {
  const { doc, container } = createFakeDom('page-fan2', 'en');
  const page = PageFans.createFanPage({
    index: 1,
    container,
    document: doc,
    snapshot: {
      gpu: { name: 'NVIDIA RTX 4090', slowdown_temp: 105, temp: 105 },
      fans: [
        { label: 'cpu_fan', rpm: 9999, percent: 100, max_rpm: 9999 },
        { label: 'gpu_fan', rpm: 9999, percent: 100, max_rpm: 9999 },
      ],
    },
  });

  const heroRpm = container.querySelector('[data-v25-fan="hero-rpm"]');
  const heroPct = container.querySelector('[data-v25-fan="hero-pct"]');
  const heroTemp = container.querySelector('[data-v25-fan="hero-temp"]');
  assert.equal(heroRpm.textContent, '9999 rpm');
  assert.equal(heroPct.textContent, '100 %');
  assert.equal(heroTemp.textContent, '105 °C');
  for (const el of [heroRpm, heroPct, heroTemp]) {
    assert.ok(el.classList.contains('v25-nowrap'));
    assert.ok(el.classList.contains('v25-tnum'));
    assert.equal(el.style['white-space'], 'nowrap');
    assert.equal(el.style['font-variant-numeric'], 'tabular-nums');
  }
  assert.equal(container.querySelector('[data-v25-fan="going-at"]').textContent, 'Going at 100 % · your curve allows 100 % at 105 °C');
  assert.doesNotMatch(container.textContent, /\{\w+\}/);
  page.destroy();
});

test('no AI-slop copy, pills, or badges appear in rendered output or source', () => {
  const src = fs.readFileSync(FANS_PAGE_PATH, 'utf8');
  assert.doesNotMatch(src, /\b(pill|badge)\b/i);

  const { doc, container } = createFakeDom('page-fan3', 'en');
  const page = PageFans.createFanPage({
    index: 2,
    container,
    document: doc,
    snapshot: sampleSnapshot(),
  });
  const html = container.innerHTML;
  assert.doesNotMatch(html, /\b(pill|badge)\b/i);
  const fullText = container.textContent;
  for (const banned of BANNED_COPY) {
    assert.ok(!new RegExp(`\\b${banned}\\b`, 'i').test(fullText), `Banned word found: ${banned}`);
  }
  page.destroy();
});

test('createFanPage handles missing container, unavailable rog methods, and Spanish fallback', async () => {
  assert.throws(() => PageFans.createFanPage({}), /container/);

  const { doc, container } = createFakeDom('page-fan4', 'es');
  const page = PageFans.createFanPage({
    index: 3,
    container,
    document: doc,
    snapshot: {
      fans: [
        { label: 'cpu_fan', rpm: 2000, percent: 30 },
        { label: 'gpu_fan', rpm: 2000, percent: 30 },
        { label: 'mid_fan', rpm: 2000, percent: 30 },
        { label: 'fan4', rpm: 2100, percent: 35 },
      ],
    },
  });
  assert.equal(container.querySelector('[data-v25-fan="title"]').textContent, 'Ventilador 4');
  assert.equal(container.querySelector('[data-v25-fan="going-at"]').textContent, 'Va en 35 % · tu curva permite 100 %');
  assert.doesNotMatch(container.textContent, /\{\w+\}/);

  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /No se pudo aplicar la curva/);

  container.querySelector('[data-v25-fan="calibrate-btn"]').click();
  await flushMicrotasks();
  assert.match(page.getState().statusMsg, /Error de calibración/);
  page.destroy();

  // Empty snapshot + custom t() + invalid risk input + calibrated without minRpm
  const { doc: doc2, container: c2 } = createFakeDom('page-fan5', 'en');
  const emptyPage = PageFans.createFanPage({
    index: 0,
    container: c2,
    document: doc2,
    t: (k) => (k === 'fans.title_cpu' ? 'Custom CPU Fan' : k),
    storage: createMemoryStorage({
      v25FanCalibration: JSON.stringify({ cpu: { maxRpm: 6500, calibrated: true } }),
    }),
  });
  assert.equal(c2.querySelector('[data-v25-fan="title"]').textContent, 'Custom CPU Fan');
  assert.equal(c2.querySelector('[data-v25-fan="going-at"]').textContent, '—');
  assert.equal(c2.querySelector('[data-v25-fan="spec-calibrated"]').textContent, '6500 rpm');
  const rIn = c2.querySelector('[data-v25-fan="risk-input"]');
  rIn.value = 'abc';
  rIn.dispatch('change', rIn);
  assert.equal(emptyPage.getState().model.riskZone.isCustom, false);
  emptyPage.destroy();
});

test('B1: curveDirty survives 1 Hz update ticks, null fanCfg keeps cached cfg, and applyCurve fetches getFanConfig fail-closed', async () => {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  const initialCfg = {
    profile: 'performance',
    curves: {
      cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 26, 51, 89, 128, 179, 217, 255] },
      gpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [10, 30, 60, 90, 130, 180, 220, 255] },
      mid: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [20, 40, 70, 100, 140, 190, 230, 255] },
    },
    cap: { cpu: 6500, gpu: 6400 },
  };
  const nextCfgFromTick = {
    profile: 'performance',
    curves: {
      cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 0, 0, 0, 0, 0, 0, 255] },
    },
  };
  const setCalls = [];
  const page = PageFans.createFanPage({
    index: 0,
    container,
    document: doc,
    snapshot: sampleSnapshot(),
    fanCfg: initialCfg,
    rog: {
      setFanConfig: async (payload) => { setCalls.push(payload); return { ok: true }; },
    },
  });

  // (a) Mark curve dirty and send new fanCfg on 1 Hz tick -> unsaved edit preserved
  const pctIn = container.querySelector('[data-v25-fan-pct="1"]');
  pctIn.value = '44';
  pctIn.dispatch('change', pctIn);
  assert.equal(page.getState().curveDirty, true);
  page.update(sampleSnapshot(), nextCfgFromTick);
  assert.equal(page.getState().curveDraft[1].pct, 44);

  // Apply clears dirty flag and preserves sibling curves + capByFan
  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.equal(page.getState().curveDirty, false);
  assert.equal(setCalls.length, 1);

  // (b) update(stats, null) after apply keeps cached lastFanCfg
  page.update(sampleSnapshot(), null);
  container.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.equal(setCalls.length, 2);
  assert.ok(setCalls[1].curves.cpu);
  page.destroy();

  // (c) applyCurve with lastFanCfg === null fetches getFanConfig first and preserves siblings & cap_rpm
  const { doc: d2, container: c2 } = createFakeDom('page-fan1', 'en');
  const getCalls = [];
  const setCalls2 = [];
  const coldPage = PageFans.createFanPage({
    index: 0,
    container: c2,
    document: d2,
    snapshot: sampleSnapshot({ ppd_profile: 'balanced' }),
    rog: {
      getFanConfig: async (prof) => {
        getCalls.push(prof);
        return {
          ok: true,
          profile: prof,
          curves: {
            cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 20, 40, 60, 100, 150, 200, 255] },
            gpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [15, 35, 55, 75, 115, 165, 215, 255] },
            mid: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [25, 45, 65, 85, 125, 175, 225, 255] },
          },
          cap_rpm: { cpu: 6200, gpu: 6100 },
        };
      },
      setFanConfig: async (payload) => { setCalls2.push(payload); return { ok: true }; },
    },
  });
  c2.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.deepEqual(getCalls, ['balanced']);
  assert.equal(setCalls2.length, 1);
  assert.deepEqual(Object.keys(setCalls2[0].curves).sort(), ['cpu', 'gpu', 'mid']);
  assert.deepEqual(setCalls2[0].capByFan, { cpu: 6200, gpu: 6100 });
  coldPage.destroy();

  // Fail closed when getFanConfig fails
  const { doc: d3, container: c3 } = createFakeDom('page-fan1', 'en');
  let setCalledOnFail = false;
  const failPage = PageFans.createFanPage({
    index: 0,
    container: c3,
    document: d3,
    snapshot: sampleSnapshot({ asus_profile: 'quiet' }),
    rog: {
      getFanConfig: async () => ({ ok: false, err: 'missing file' }),
      setFanConfig: async () => { setCalledOnFail = true; return { ok: true }; },
    },
  });
  c3.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.equal(setCalledOnFail, false);
  assert.match(failPage.getState().statusMsg, /missing file/);
  failPage.destroy();

  // Fail closed when getFanConfig missing
  const { doc: d4, container: c4 } = createFakeDom('page-fan1', 'en');
  let setCalledNoGet = false;
  const noGetPage = PageFans.createFanPage({
    index: 0,
    container: c4,
    document: d4,
    snapshot: sampleSnapshot(),
    rog: {
      setFanConfig: async () => { setCalledNoGet = true; return { ok: true }; },
    },
  });
  c4.querySelector('[data-v25-fan="apply-btn"]').click();
  await flushMicrotasks();
  assert.equal(setCalledNoGet, false);
  assert.match(noGetPage.getState().statusMsg, /getFanConfig unavailable/);
  noGetPage.destroy();
});

test('B2: real tests/fixtures/snapshot-v1.json parses cpu.package (69) and gpu.active (51)', () => {
  const fixturePath = path.resolve(__dirname, '..', '..', 'tests', 'fixtures', 'snapshot-v1.json');
  const snap = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  const cpuModel = PageFans.extractFanModel(snap, 0);
  const gpuModel = PageFans.extractFanModel(snap, 1);
  const midModel = PageFans.extractFanModel(snap, 2);

  assert.equal(cpuModel.sensorTempC, 69);
  assert.equal(gpuModel.sensorTempC, 51);
  assert.equal(midModel.sensorTempC, 69);
  assert.equal(cpuModel.riskZone.model, '13th Gen Intel(R) Core(TM) i7-13650HX');
  assert.equal(gpuModel.riskZone.model, 'NVIDIA GeForce RTX 4060 Laptop GPU');

  // Wrapper with active: null and no gpus returns null GPU gracefully
  const emptyGpu = PageFans.deriveRiskZone('gpu', { gpu: { active: null, supported: [] } });
  assert.equal(emptyGpu.source, 'default');
});

test('B3 & a11y: risk-zone overrides persist under v25RiskZone:<fanKey> and label/input share for/id', () => {
  const storage = createMemoryStorage();
  assert.equal(PageFans.loadRiskOverride(storage, 'cpu'), null);
  assert.equal(PageFans.saveRiskOverride(storage, 'cpu', 73), true);
  assert.equal(storage.getItem('v25RiskZone:cpu'), '73');
  assert.equal(PageFans.loadRiskOverride(storage, 'cpu'), 73);
  assert.equal(PageFans.saveRiskOverride(storage, 'gpu', 150), true);
  assert.equal(PageFans.loadRiskOverride(storage, 'gpu'), 100);
  assert.equal(PageFans.saveRiskOverride(storage, 'mid', 20), true);
  assert.equal(PageFans.loadRiskOverride(storage, 'mid'), 55);

  // Malformed & broken storage safety
  assert.equal(PageFans.loadRiskOverride({ getItem: () => '   ' }, 'cpu'), null);
  assert.equal(PageFans.loadRiskOverride({ getItem: () => 'not-a-num' }, 'cpu'), null);
  assert.equal(PageFans.loadRiskOverride({ getItem: () => { throw new Error('boom'); } }, 'cpu'), null);
  assert.equal(PageFans.saveRiskOverride({ setItem: () => { throw new Error('quota'); } }, 'cpu', 70), false);
  assert.equal(PageFans.saveRiskOverride(storage, '__proto__', 70), false);
  assert.equal(PageFans.clearRiskOverride({ removeItem: () => { throw new Error('boom'); } }, 'cpu'), false);
  assert.equal(PageFans.clearRiskOverride({}, 'cpu'), false);

  // Persistence across fresh createFanPage + reset removal
  const { doc: d1, container: c1 } = createFakeDom('page-fan1', 'en');
  const p1 = PageFans.createFanPage({ index: 0, container: c1, document: d1, storage, snapshot: sampleSnapshot() });
  assert.equal(p1.getState().model.riskZone.riskTempC, 73);
  assert.equal(p1.getState().model.riskZone.isCustom, true);

  // Check label for / input id pair
  const riskLabel = c1.querySelector('label[data-v25-fan-lbl="fans.risk_label"]');
  const riskInput = c1.querySelector('[data-v25-fan="risk-input"]');
  assert.ok(riskLabel.getAttribute('for'));
  assert.equal(riskLabel.getAttribute('for'), riskInput.getAttribute('id'));

  riskInput.value = '78';
  riskInput.dispatch('change', riskInput);
  assert.equal(storage.getItem('v25RiskZone:cpu'), '78');
  p1.destroy();

  const { doc: d2, container: c2 } = createFakeDom('page-fan1', 'en');
  const p2 = PageFans.createFanPage({ index: 0, container: c2, document: d2, storage, snapshot: sampleSnapshot() });
  assert.equal(p2.getState().model.riskZone.riskTempC, 78);
  assert.equal(p2.getState().model.riskZone.isCustom, true);
  c2.querySelector('[data-v25-fan="risk-reset"]').click();
  assert.equal(storage.getItem('v25RiskZone:cpu'), null);
  assert.equal(p2.getState().model.riskZone.isCustom, false);
  p2.destroy();
});

test('a live tick keeps the curve fields, and a field removed by a redraw is not an edit', () => {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  const page = PageFans.createFanPage({
    index: 0,
    container,
    document: doc,
    snapshot: sampleSnapshot(),
    fanCfg: {
      profile: 'performance',
      curves: { cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 26, 51, 89, 128, 179, 217, 255] } },
    },
  });
  const field = () => container.querySelector('[data-v25-fan-pct="7"]');
  const typedIn = field();
  page.update(sampleSnapshot());
  assert.ok(field() === typedIn, 'the field being typed in stays'); // equal() would diff the whole fake DOM

  // A redraw that does change the table: a browser fires `change` on the half-typed field it removes.
  const tbody = container.querySelector('[data-v25-fan="curve-tbody"]');
  const redraw = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(tbody), 'innerHTML').set;
  let removed = 0;
  Object.defineProperty(tbody, 'innerHTML', {
    configurable: true,
    set(html) {
      if (removed === 0) {
        removed += 1;
        typedIn.value = '4';
        typedIn.dispatch('change', typedIn);
      }
      redraw.call(this, html);
    },
  });
  page.update(sampleSnapshot({ fans: [{ label: 'cpu_fan', rpm: 3800, percent: 54, max_rpm: 7200 }] }));

  assert.equal(removed, 1, 'the table was redrawn');
  assert.equal(page.getState().curveDraft[7].pct, 100);
  assert.equal(page.getState().curveDirty, false);
  assert.equal(field().value, '100');

  // A clamped value does not stay in the field, even when the curve does not move.
  const temp = () => container.querySelector('[data-v25-fan-temp="0"]');
  for (let n = 0; n < 2; n += 1) {
    temp().value = '50';
    temp().dispatch('change', temp());
    assert.equal(temp().value, '39');
  }
  page.destroy();
});

/* ---------- Apply against a saved store: slow answers and saves that report a failure ---------- */

const STORED_PWMS = { performance: [37, 53, 83, 113, 153, 193, 233, 252], balanced: [22, 43, 63, 93, 133, 173, 213, 242] };

function storedRog() {
  const rog = {
    store: Object.fromEntries(Object.entries(STORED_PWMS).map(([name, pwms]) => [name, { cpu: { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: pwms.slice() } }])),
    writes: [],
    result: { ok: true },
    held: null, // a list while answers are held back
    wait(name, value) {
      return rog.held ? new Promise((resolve) => rog.held.push({ name, send: () => resolve(value) })) : Promise.resolve(value);
    },
    getFanConfig: (profile) => rog.wait(profile, structuredClone({ ok: true, profile, curves: rog.store[profile], cap: {} })),
    setFanConfig(payload) { // stores first, as the main process does
      rog.writes.push(structuredClone(payload));
      rog.store[payload.profile] = structuredClone(payload.curves);
      return rog.wait('write', rog.result);
    },
    async release(name) {
      for (const p of rog.held.filter((h) => h.name === name)) p.send();
      await flushMicrotasks();
    },
  };
  return rog;
}

async function storedPage({ index = 0, rog = storedRog() } = {}) {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  const page = PageFans.createFanPage({ index, container, document: doc, rog, storage: null });
  const tick = async (profile) => { page.update(sampleSnapshot({ ppd_profile: profile })); await flushMicrotasks(); };
  const el = (sel) => container.querySelector(sel);
  const type = (field, value) => { const input = el(`[data-v25-fan-${field}]`); input.value = String(value); input.dispatch('change', input); };
  const apply = () => el('[data-v25-fan="apply-btn"]');
  const press = async () => { apply().click(); await flushMicrotasks(); };
  await tick('performance');
  return { rog, page, tick, type, apply, press, status: () => el('[data-v25-fan="status-msg"]').textContent };
}

test('typing the old value back after a save that reports a failure can still be applied', async () => {
  const { rog, page, type, apply, press } = await storedPage();
  rog.result = { ok: false, err: 'service' };
  type('temp="1"', 42);
  await press();
  type('temp="1"', 40);
  assert.equal(apply().disabled, false, 'the saved file holds 42, not what the field shows');

  rog.result = { ok: true };
  await press();
  assert.equal(rog.store.performance.cpu.temps[1], 40);
  assert.equal(apply().disabled, true);
  page.destroy();
});

test('a profile change while Apply reads writes nothing, even when the new profile answers first', async () => {
  const { rog, page, tick, type, press } = await storedPage();
  type('pct="1"', 44);
  rog.held = [];
  await press();
  await tick('balanced');
  await rog.release('balanced');
  await rog.release('performance');

  assert.equal(rog.writes.length, 0);
  assert.deepEqual(page.getState().curveDraft.map((p) => p.pwm), STORED_PWMS.balanced);
  page.destroy();
});

test('a profile change while the write is pending leaves the new profile and its edit alone', async () => {
  const { rog, page, tick, type, apply, press, status } = await storedPage();
  type('pct="1"', 44);
  rog.held = [];
  await press();
  await rog.release('performance'); // the re-read answers, the write stays pending
  await tick('balanced');
  await rog.release('balanced');
  type('pct="2"', 45);
  await rog.release('write');

  assert.equal(rog.writes.length, 1);
  assert.equal(status(), '', 'nothing about the other profile');
  assert.equal(page.getState().curveDraft[2].pct, 45);
  assert.equal(apply().disabled, false);

  rog.held = null;
  await press();
  assert.equal(rog.writes[1].profile, 'balanced', 'the new profile still applies over its own curve');
  page.destroy();
});

test('an edit made while the write is pending stays applicable', async () => {
  const { rog, page, type, apply, press } = await storedPage();
  type('pct="1"', 44);
  rog.held = [];
  await press();
  await rog.release('performance');
  type('pct="2"', 45);
  assert.equal(apply().disabled, true, 'busy');
  await rog.release('write');

  assert.equal(apply().disabled, false);
  assert.equal(page.getState().curveDraft[2].pct, 45);
  page.destroy();
});

test('an emptied curve field keeps its value and is not an edit', async () => {
  const { page, type, apply } = await storedPage();
  const before = page.getState().curveDraft;
  for (const field of ['pct="3"', 'temp="3"']) {
    for (const raw of ['', ' ']) {
      type(field, raw);
      assert.deepEqual(page.getState().curveDraft, before, `${field} "${raw}"`);
      assert.equal(apply().disabled, true);
    }
  }
  type('pct="0"', 0);
  assert.equal(page.getState().curveDraft[0].pct, 0, 'a typed 0 still counts');
  assert.equal(apply().disabled, false);
  page.destroy();
});

test('two fan pages applied during the same read do not undo each other', async () => {
  const rog = storedRog();
  rog.store.performance.gpu = structuredClone(rog.store.performance.cpu);
  const cpu = await storedPage({ rog });
  const gpu = await storedPage({ index: 1, rog });
  cpu.type('pct="1"', 44);
  gpu.type('pct="2"', 45);
  rog.held = [];
  await cpu.press();
  await gpu.press();
  await rog.release('performance'); // both reads answer with the store before either write
  await rog.release('write');

  assert.equal(rog.writes.length, 1);
  assert.match(gpu.status(), /Could not apply curve/);
  assert.equal(gpu.page.getState().curveDraft[2].pct, 45, 'the refused edit stays');
  assert.equal(gpu.apply().disabled, false);

  rog.held = null;
  await gpu.press();
  assert.equal(rog.writes.length, 2);
  assert.equal(rog.store.performance.cpu.pwms[1], 112);
  assert.equal(rog.store.performance.gpu.pwms[2], 115);
  cpu.page.destroy();
  gpu.page.destroy();
});

test('typing a new speed and then the saved one back is not an edit, at every point', async () => {
  const { rog, page, type, apply, press } = await storedPage();
  const saved = page.getState().curveDraft;
  for (let i = 0; i < saved.length; i += 1) {
    type(`pct="${i}"`, saved[i].pct === 90 ? 80 : 90);
    assert.equal(apply().disabled, false, `point ${i} was edited`);
    type(`pct="${i}"`, saved[i].pct);
    assert.deepEqual(page.getState().curveDraft, saved, `point ${i} is back at its exact PWM`);
    assert.equal(apply().disabled, true, 'a browser sends no click to a disabled button');
  }
  assert.equal(rog.writes.length, 0);

  // Beside a real edit, the restored point is written with the value it had.
  type('pct="2"', 90);
  type('pct="2"', saved[2].pct);
  type('pct="1"', 44);
  await press();
  assert.equal(rog.writes.length, 1);
  assert.deepEqual(rog.store.performance.cpu.pwms, STORED_PWMS.performance.with(1, 112));
  page.destroy();
});

test('an unmeasured fan under a cap says nothing about what the curve allows', () => {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  const page = PageFans.createFanPage({ index: 0, container, document: doc, storage: null });
  const sentence = () => container.querySelector('[data-v25-fan="going-at"]').textContent;
  const fans = (extra) => ({ fans: [{ label: 'cpu_fan', rpm: 3600, percent: 60, cap: 6000, ...extra }] });

  page.update(fans({}));
  assert.equal(sentence(), '');
  page.update(fans({ max_rpm: 7000 }));
  assert.equal(sentence(), 'Going at 51 % · your curve allows 86 %');
  page.destroy();
});

test('Measure takes the focus back after its dialog and refuses a second run without dropping it', async () => {
  const { doc, container } = createFakeDom('page-fan1', 'en');
  let finish;
  let runs = 0;
  const fanBenchmark = () => { runs += 1; return new Promise((resolve) => { finish = resolve; }); };
  const window = { rogConfirm: () => Promise.resolve(true) };
  const page = PageFans.createFanPage({ index: 0, container, document: doc, window, storage: null, rog: { fanBenchmark } });
  const button = container.querySelector('[data-v25-fan="calibrate-btn"]');
  let focused = 0;
  button.focus = () => { focused += 1; };

  button.click();
  await new Promise((resolve) => setImmediate(resolve));
  button.click();
  assert.deepEqual([runs, focused], [1, 1]);
  assert.equal(button.disabled, false, 'a disabled button drops the focus');
  assert.equal(button.getAttribute('aria-disabled'), 'true');

  finish({ ok: false, err: 'x' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(button.getAttribute('aria-disabled'), 'false');
  page.destroy();
});

test('a measurement stands when reading it back fails, or when an older read ends late', async () => {
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const OLD = { ok: true, max_rpm: { cpu: 6500 }, calibration: { cpu: [[255, 6500]] } };
  const measured = { ok: true, max: { cpu: 7300 }, calibration: { cpu: [[255, 7300]] } };
  const failures = { rejected: () => Promise.reject(new Error('ipc down')), refused: () => Promise.resolve({ ok: false, err: 'x' }) };
  for (const [name, failed] of Object.entries(failures)) {
    let read = () => Promise.resolve(OLD);
    const env = createEnv({ rogDefault: { ok: true }, rog: { getFanConfig: () => read(), fanBenchmark: () => Promise.resolve(measured) } });
    Object.assign(env.window, { fetch: () => Promise.reject(new Error('offline')), structuredClone, URLSearchParams, CSS: { escape: String } });
    env.window.console = { ...console, error() {}, warn() {}, log() {} };
    env.document.querySelectorAll = () => [];
    env.load(
      'i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js', 'drivers-info.js', 'capability-reasons.js',
      'process-action-view.js', 'battery.js', 'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js',
      'procs-table.js', 'paged-list.js', 'widget-status-view.js', 'chart-editor-model.js', 'charts-catalog.js',
      'fan-curve-model.js', 'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js',
      'v25-page-fans.js', 'app.js',
    );
    const tick = async (profile) => {
      const fan = { label: 'cpu_fan', rpm: 3600, percent: 60, cap: 6000 };
      env.pushStats({ ppd_profile: profile, fans: [fan] });
      await flush();
      return [fan.max_rpm, fan.calibration?.[0][1]];
    };

    await tick('balanced');
    assert.deepEqual(await tick('balanced'), [6500, 6500], `${name}: before`);
    let endLateRead;
    read = () => new Promise((resolve) => { endLateRead = () => resolve(OLD); });
    await tick('performance');
    read = failed;
    await env.run('benchmarkFans()');
    endLateRead();
    await flush();
    await tick('performance');
    assert.deepEqual(await tick('performance'), [7300, 7300], `${name}: after`);
  }
});
