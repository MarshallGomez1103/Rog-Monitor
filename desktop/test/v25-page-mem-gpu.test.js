'use strict';
// Unit, fixture, multi-vendor, and accessibility coverage for v25 Memory & GPU pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const MEM_PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-mem.js');
const GPU_PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-gpu.js');
const V25_I18N_PATH = path.join(RENDERER_DIR, 'v25-i18n.js');
const I18N_PATH = path.join(RENDERER_DIR, 'i18n.js');

const PageMem = require(MEM_PAGE_PATH);
const PageGpu = require(GPU_PAGE_PATH);
const V25I18n = require(V25_I18N_PATH);
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

const EXPECTED_LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const BANNED_COPY = [
  'Normal', 'Connected', 'Under the curve', 'At limit', 'Guardian active',
  'Thermal: normal', 'SMART: healthy', 'Following the beat', 'Healthy',
  'Conectado', 'Bajo la curva', 'Vigilante activo', 'SMART: sano',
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

function createFakeDom(id = 'page-mem', lang = 'en') {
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
    get hidden() { return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden'); }
    set hidden(v) {
      if (v) this.attrs.hidden = '';
      else delete this.attrs.hidden;
    }
    _classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
    setAttribute(name, val) { this.attrs[name] = String(val); }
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
          const selfClosing = rawAttrs.endsWith('/') || (['svg', 'path', 'line'].includes(m[2].toLowerCase()) && rawAttrs.endsWith('/'));
          const el = new FakeElement(m[2], parseAttrs(selfClosing ? rawAttrs.slice(0, -1) : rawAttrs));
          stack[stack.length - 1].appendChild(el);
          if (!selfClosing && !rawAttrs.trim().endsWith('/')) stack.push(el);
        }
      }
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
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
  };
  const container = new FakeElement('section', { id });
  return { doc, container };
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

test('mem page renders composition bar, swap/zram, boot hours, SPD date, and handles missing MemTotal without NaN', () => {
  const { doc, container } = createFakeDom('page-mem');
  const fx = Summary.buildDemoFixture();
  const snap = {
    ...fx.snapshots[fx.snapshots.length - 1],
    provenance: {
      fields: [
        { id: 'system_boot_hours', value: 1312 },
        { id: 'ram_spd_date', value: '2023-W18' },
      ],
    },
  };

  const page = PageMem.createMemPage({ container, document: doc, snapshot: snap });

  assert.equal(container.querySelector('[data-v25-mem="subtitle"]').textContent, '46.7 GiB DDR5');
  assert.equal(container.querySelector('[data-v25-mem="seg-used"]').style.width, '28.3%');
  assert.equal(container.querySelector('[data-v25-mem="seg-buf"]').style.width, '0.9%');
  assert.equal(container.querySelector('[data-v25-mem="seg-cached"]').style.width, '31.3%');
  assert.equal(container.querySelector('[data-v25-mem="stat-in_use"]').textContent, '13.20 GiB');
  assert.equal(container.querySelector('[data-v25-mem="stat-available"]').textContent, '33.50 GiB');
  assert.equal(container.querySelector('[data-v25-mem="stat-committed"]').textContent, '19.6 / 54.7 GiB');
  assert.equal(container.querySelector('[data-v25-mem="stat-cached"]').textContent, '14.60 GiB');
  assert.equal(container.querySelector('[data-v25-mem="stat-swap"]').textContent, '0.00 / 8 GiB');
  assert.equal(container.querySelector('[data-v25-mem="stat-zram"]').textContent, '0.4 GiB · 3.1×');
  assert.equal(container.querySelector('[data-v25-mem="spec-speed"]').textContent, '4 800 MT/s');
  assert.equal(container.querySelector('[data-v25-mem="spec-slots"]').textContent, '2 of 2');
  assert.equal(container.querySelector('[data-v25-mem="spec-buffers"]').textContent, '410 MiB');
  assert.equal(container.querySelector('[data-v25-mem="spec-hw_reserved"]').textContent, '612 MiB');
  assert.equal(container.querySelector('[data-v25-mem="spec-boot_hours"]').textContent, '1 312 h · journalctl --list-boots');
  assert.equal(container.querySelector('[data-v25-mem="spec-spd_date"]').textContent, '2023-W18');

  // push: false leaves ring buffer untouched
  const beforeLen = page.buffers.usage.slice(5);
  page.update({ sys: { ram_total_gb: 32, ram_used_gb: 20 } }, { push: false });
  assert.deepEqual(page.buffers.usage.slice(5), beforeLen);

  // Missing MemTotal -> dashes, 0% bar widths, no NaN
  page.update({ sys: { zram_active: true } });
  assert.equal(container.querySelector('[data-v25-mem="subtitle"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-mem="seg-used"]').style.width, '0%');
  assert.equal(container.querySelector('[data-v25-mem="stat-in_use"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-mem="stat-zram"]').textContent, 'Active');
  assert.ok(!container.textContent.includes('NaN'));

  page.destroy();
});

test('gpu page handles NVIDIA dedicated, AMD Radeon, Intel iGPU, and sleeping dGPU without misattribution or NaN', () => {
  // 1. NVIDIA dedicated (g1)
  const { doc: docNv, container: cNv } = createFakeDom('page-g1');
  const nvSnap = {
    gpu: { mode: 'Hybrid' },
    gpus: [
      { vendor: 'intel', kind: 'integrated', name: 'Intel UHD Graphics', util: 4, temp: 55, shared_memory: true },
      {
        vendor: 'nvidia',
        kind: 'dedicated',
        name: 'NVIDIA GeForce RTX 4060 Laptop GPU',
        util: 52,
        temp: 64,
        hotspot: 73,
        power: 88.4,
        power_limit_w: 115,
        clock_mhz: 2130,
        vram_used: 3174,
        vram_total: 8192,
        vram_clock_mhz: 8000,
        encode_util: 14,
        decode_util: 22,
        fan_percent: 66,
        driver: 'nvidia 580',
        vulkan: '1.4.303',
        opengl: '4.6',
        cuda: '13.0',
        arch: 'Ada Lovelace',
        pcie_bus: '0000:01:00.0',
        pstate: 'P2',
        gpu_hours: 42.5,
      },
    ],
    power_control: { controls: { nv_temp_target: { value: 75 } } },
    provenance: { fields: [{ id: 'system_boot_hours', value: 1312 }] },
  };
  const g1Nv = PageGpu.createGpuPage({ index: 1, container: cNv, document: docNv, snapshot: nvSnap });
  assert.equal(cNv.querySelector('[data-v25-gpu="subtitle"]').textContent, 'NVIDIA GeForce RTX 4060 Laptop GPU · Dedicated');
  assert.equal(cNv.querySelector('[data-v25-gpu="stat-clock"]').textContent, '2.13 GHz');
  assert.equal(cNv.querySelector('[data-v25-gpu="stat-vram"]').textContent, '3.1 / 8 GiB');
  assert.equal(cNv.querySelector('[data-v25-gpu="stat-temp"]').textContent, '64 °C · hotspot 73 °C');
  assert.equal(cNv.querySelector('[data-v25-gpu="stat-power"]').textContent, '88.4 / 115 W');
  assert.equal(cNv.querySelector('[data-v25-gpu="stat-fan"]').textContent, '66 %');
  assert.equal(cNv.querySelector('[data-v25-gpu="lbl-compute"]').textContent, 'CUDA');
  assert.equal(cNv.querySelector('[data-v25-gpu="spec-compute"]').textContent, '13.0');
  assert.equal(cNv.querySelector('[data-v25-gpu="spec-slowdown"]').textContent, '75 °C');
  assert.equal(cNv.querySelector('[data-v25-gpu-row="slowdown"]').hidden, false);
  assert.equal(cNv.querySelector('[data-v25-gpu="spec-gpu_hours"]').textContent, '42.5 h · Rog-Monitor');
  g1Nv.update({ ...nvSnap, power_control: { controls: {} } });
  assert.equal(cNv.querySelector('[data-v25-gpu-row="slowdown"]').hidden, true, 'no limit was read: no row');
  g1Nv.update({ ...nvSnap, power_control: { controls: { thermal_target: { key: 'thermal_target', value: 87 } } } });
  assert.equal(cNv.querySelector('[data-v25-gpu-row="slowdown"]').hidden, false, 'the key the power reader sends');
  assert.equal(cNv.querySelector('[data-v25-gpu="spec-slowdown"]').textContent, '87 °C');
  assert.ok(cNv.querySelectorAll('.v25-graph-line2').length >= 1);
  g1Nv.destroy();

  // 2. AMD Radeon (g0 integrated) - never shows nv_temp_target
  const { doc: docAmd, container: cAmd } = createFakeDom('page-g0');
  const amdSnap = {
    gpu: {
      mode: 'Hybrid',
      igpu: {
        vendor: 'amd',
        kind: 'integrated',
        name: 'AMD Radeon 780M',
        util: 9,
        temp: 58,
        power: 6.0,
        clock_mhz: 800,
        vram_used: 614,
        vram_total: 2048,
        driver: 'amdgpu · Mesa 24.3',
        vulkan: '1.3.296',
        opengl: '4.6',
        compute_units: 12,
        arch: 'RDNA 3',
        pcie_bus: '0000:65:00.0',
      },
    },
    power_control: { controls: { nv_temp_target: { value: 75 } } },
  };
  const g0Amd = PageGpu.createGpuPage({ index: 0, container: cAmd, document: docAmd, snapshot: amdSnap });
  assert.equal(cAmd.querySelector('[data-v25-gpu="subtitle"]').textContent, 'AMD Radeon 780M · Integrated');
  assert.equal(cAmd.querySelector('[data-v25-gpu="lbl-compute"]').textContent, 'Compute units');
  assert.equal(cAmd.querySelector('[data-v25-gpu="spec-compute"]').textContent, '12');
  assert.equal(cAmd.querySelector('[data-v25-gpu="spec-arch"]').textContent, 'RDNA 3');
  assert.equal(cAmd.querySelector('[data-v25-gpu-row="slowdown"]').hidden, true);
  assert.equal(cAmd.querySelector('[data-v25-gpu="spec-slowdown"]').textContent, '—');
  g0Amd.destroy();

  // 3. Intel iGPU (g0) with shared memory & push: false
  const { doc: docInt, container: cInt } = createFakeDom('page-g0');
  const intSnap = {
    gpu: { mode: 'Integrated', devices: [{ vendor: 'intel', kind: 'integrated', name: 'Intel UHD Graphics', util: 3, temp: 68, clock_mhz: 350, shared_memory: true, driver: 'i915 · Mesa 25.2', execution_units: 16 }] },
    power_control: { controls: { nv_temp_target: { value: 80 } } },
  };
  const g0Int = PageGpu.createGpuPage({ index: 0, container: cInt, document: docInt, snapshot: intSnap });
  assert.equal(cInt.querySelector('[data-v25-gpu="stat-vram"]').textContent, 'Shared');
  assert.equal(cInt.querySelector('[data-v25-gpu="lbl-compute"]').textContent, 'Execution units');
  assert.equal(cInt.querySelector('[data-v25-gpu="spec-compute"]').textContent, '16');
  assert.equal(cInt.querySelector('[data-v25-gpu-row="slowdown"]').hidden, true);
  const beforeUtil = g0Int.buffers.util.slice(5);
  g0Int.update({ gpu: { devices: [{ vendor: 'intel', kind: 'integrated', util: 99 }] } }, { push: false });
  assert.deepEqual(g0Int.buffers.util.slice(5), beforeUtil);
  g0Int.destroy();

  // 4. Sleeping dGPU (active: null / dgpu_asleep) -> no fabricated 0s, no NaN, plain subtitle note
  const { doc: docSleep, container: cSleep } = createFakeDom('page-g1');
  const sleepSnap = {
    gpu: { mode: 'Hybrid', active: null, igpu: { vendor: 'intel', kind: 'integrated', name: 'Intel UHD Graphics', util: 5 } },
    gpu_info: { state: 'asleep', reason_code: 'dgpu_asleep' },
  };
  const g1Sleep = PageGpu.createGpuPage({ index: 1, container: cSleep, document: docSleep, snapshot: sleepSnap });
  assert.equal(cSleep.querySelector('[data-v25-gpu="subtitle"]').textContent, 'Dedicated · Suspended / asleep');
  assert.equal(cSleep.querySelector('[data-v25-gpu="stat-usage"]').textContent, '—');
  assert.equal(cSleep.querySelector('[data-v25-gpu="stat-temp"]').textContent, '—');
  assert.equal(cSleep.querySelector('[data-v25-gpu="stat-power"]').textContent, '—');
  assert.ok(!cSleep.textContent.includes('NaN'));

  // resolveGpuEntry never misattributes dGPU-only active to iGPU (index 0)
  const dgpuOnly = { gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', kind: 'dedicated', name: 'RTX 4060' } } };
  assert.equal(PageGpu.resolveGpuEntry(dgpuOnly, 0).gpu, null);
  assert.equal(PageGpu.resolveGpuEntry(dgpuOnly, 1).gpu.name, 'RTX 4060');
  g1Sleep.destroy();
});

test('integrated GPU page names its percentage as active time and keeps it after a language change', () => {
  const { doc, container } = createFakeDom('page-g0');
  const igpu = { vendor: 'intel', kind: 'integrated', name: 'Intel UHD', util: 8, util_source: 'awake', clock_mhz: 1550, power: 0.8, shared_memory: true, pci_slot: '0000:00:02.0' };
  const snapshot = { gpu: { mode: null, igpu, active: { vendor: 'nvidia', name: 'RTX 4060', util: 70, temp: 60 } } };
  const page = PageGpu.createGpuPage({ index: 0, container, document: doc, snapshot });
  const text = (id) => container.querySelector(`[data-v25-gpu="${id}"]`).textContent;
  assert.equal(text('subtitle'), 'Intel UHD · Integrated');
  assert.equal(text('stat-usage'), '8 %');
  assert.equal(text('stat-clock'), '1.55 GHz');
  assert.equal(text('stat-power'), '0.8 W');
  assert.equal(text('stat-temp'), '—');
  assert.equal(text('lbl-usage'), 'Active time');
  page.refreshLabels();
  assert.equal(text('lbl-usage'), 'Active time');
  page.update({ gpu: { igpu: { ...igpu, util_source: undefined } } });
  assert.equal(text('lbl-usage'), 'Usage');
  page.destroy();
});

test('mem & gpu pages have 8-language translations, zero AI slop, and accessible controls', () => {
  const memKeys = Object.keys(PageMem.I18N_FALLBACKS);
  const gpuKeys = Object.keys(PageGpu.I18N_FALLBACKS);
  for (const k of [...memKeys, ...gpuKeys]) {
    for (const lang of EXPECTED_LANGS) {
      const val = V25I18n.V25_STRINGS[lang][k];
      assert.ok(val && String(val).trim(), `Missing ${lang} translation for ${k}`);
    }
  }

  const sandbox = createI18nHarness();
  const { doc: mDoc, container: mCon } = createFakeDom('page-mem', 'en');
  const { doc: gDoc, container: gCon } = createFakeDom('page-g1', 'en');
  const fx = Summary.buildDemoFixture();
  const snap = fx.snapshots[fx.snapshots.length - 1];

  const memPage = PageMem.createMemPage({ container: mCon, document: mDoc, window: sandbox, t: sandbox.t, snapshot: snap });
  const gpuPage = PageGpu.createGpuPage({ index: 1, container: gCon, document: gDoc, window: sandbox, t: sandbox.t, snapshot: snap });

  for (const lang of EXPECTED_LANGS) {
    sandbox.i18n.set(lang);
    mDoc.documentElement.lang = lang;
    gDoc.documentElement.lang = lang;
    memPage.refreshLabels();
    gpuPage.refreshLabels();
    assert.equal(mCon.querySelector('h1').textContent, V25I18n.V25_STRINGS[lang]['mem.title']);
    assert.equal(gCon.querySelector('[data-v25-gpu-lbl="gpu.stats_title"]').textContent, V25I18n.V25_STRINGS[lang]['gpu.stats_title']);
  }

  // Zero AI-slop copy and accessible buttons/headings
  for (const [label, rootEl] of [['mem', mCon], ['gpu', gCon]]) {
    const txt = rootEl.textContent;
    for (const banned of BANNED_COPY) {
      assert.ok(!txt.includes(banned), `${label} contains banned copy: ${banned}`);
    }
    for (const btn of rootEl.querySelectorAll('button')) {
      const hasName = Boolean(btn.textContent.trim() || btn.getAttribute('aria-label') || btn.getAttribute('title'));
      assert.ok(hasName, `${label} button missing accessible name`);
    }
    assert.equal(rootEl.querySelectorAll('h1').length, 1);
  }

  memPage.destroy();
  gpuPage.destroy();
});

test('gpu page unwraps live snapshot.gpu.info envelopes, Vulkan/OpenGL structures, type/kind aliases, zero telemetry, and sleep guards', () => {
  // 1. Live snapshot.gpu.info wrapper with Vulkan device array, OpenGL object, and active dGPU telemetry
  const { doc: docLive, container: cLive } = createFakeDom('page-g1');
  const liveSnap = {
    gpu: {
      mode: 'Hybrid',
      active: {
        type: 'dedicated',
        vendor: 'nvidia',
        name: 'NVIDIA GeForce RTX 4070 Laptop GPU',
        util: 0,
        temp: 0,
        power: 0,
        clock_mhz: 0,
        vram_used: 0,
        vram_total: 8192,
        fan_percent: 0,
      },
      info: {
        driver: { supported: true, stale: false, value: '560.35.03' },
        cuda: { supported: true, stale: false, value: '12.6' },
        power_limit_w: { supported: true, stale: false, value: 140 },
        encoder: { supported: true, stale: false, value: 0 },
        decoder: { supported: true, stale: false, value: 18 },
        apis: {
          vulkan: {
            supported: true,
            value: [
              { name: 'Intel Iris Xe', device_type: 'integrated', api_version: '1.3.274' },
              { name: 'RTX 4070', device_type: 'discrete', api_version: '1.3.289' },
            ],
          },
          opengl: {
            supported: true,
            value: { vendor: 'NVIDIA', renderer: 'RTX 4070', version: '4.6.0 NVIDIA 560.35' },
          },
        },
      },
    },
  };
  const g1Live = PageGpu.createGpuPage({ index: 1, container: cLive, document: docLive, snapshot: liveSnap });
  assert.equal(cLive.querySelector('[data-v25-gpu="subtitle"]').textContent, 'NVIDIA GeForce RTX 4070 Laptop GPU · Dedicated');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-usage"]').textContent, '0 %');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-clock"]').textContent, '0 MHz');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-temp"]').textContent, '0 °C');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-power"]').textContent, '0.0 / 140 W');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-vram"]').textContent, '0.0 / 8 GiB');
  assert.equal(cLive.querySelector('[data-v25-gpu="stat-fan"]').textContent, '0 %');
  assert.equal(cLive.querySelector('[data-v25-gpu="spec-driver"]').textContent, '560.35.03');
  assert.equal(cLive.querySelector('[data-v25-gpu="spec-vulkan"]').textContent, '1.3.289');
  assert.equal(cLive.querySelector('[data-v25-gpu="spec-opengl"]').textContent, '4.6.0 NVIDIA 560.35');
  assert.equal(cLive.querySelector('[data-v25-gpu="spec-compute"]').textContent, '12.6');
  assert.equal(g1Live.buffers.encode.latest(), 0);
  assert.equal(g1Live.buffers.decode.latest(), 18);
  g1Live.destroy();

  // 2. Stale / unsupported wrappers in gpu.info resolve to '—'
  const { doc: docStale, container: cStale } = createFakeDom('page-g1');
  const staleSnap = {
    gpu: {
      mode: 'Hybrid',
      active: { kind: 'discrete', vendor: 'nvidia', name: 'RTX 4060' },
      info: {
        driver: { supported: false, value: 'ignored' },
        cuda: { supported: true, stale: true, value: '12.0' },
        apis: {
          vulkan: { supported: false, value: [{ device_type: 'discrete', api_version: '1.3.200' }] },
          opengl: { supported: true, stale: true, value: { version: '4.6' } },
        },
      },
    },
  };
  const g1Stale = PageGpu.createGpuPage({ index: 1, container: cStale, document: docStale, snapshot: staleSnap });
  assert.equal(cStale.querySelector('[data-v25-gpu="spec-driver"]').textContent, '—');
  assert.equal(cStale.querySelector('[data-v25-gpu="spec-vulkan"]').textContent, '—');
  assert.equal(cStale.querySelector('[data-v25-gpu="spec-opengl"]').textContent, '—');
  assert.equal(cStale.querySelector('[data-v25-gpu="spec-compute"]').textContent, '—');
  g1Stale.destroy();

  // 3. Dedicated AMD GPU resolves type:'discrete' alias and hides NVIDIA thermal slowdown limit
  const { doc: docAmdD, container: cAmdD } = createFakeDom('page-g1');
  const amdDedSnap = {
    gpu: { mode: 'Hybrid' },
    gpus: [
      { vendor: 'amd', kind: 'igpu', name: 'AMD Radeon 680M', util: 5 },
      { vendor: 'amd', type: 'discrete', name: 'AMD Radeon RX 7700S', util: 40, compute_units: 32 },
    ],
    power_control: { controls: { nv_temp_target: { value: 78 } } },
  };
  const g1Amd = PageGpu.createGpuPage({ index: 1, container: cAmdD, document: docAmdD, snapshot: amdDedSnap });
  assert.equal(cAmdD.querySelector('[data-v25-gpu="subtitle"]').textContent, 'AMD Radeon RX 7700S · Dedicated');
  assert.equal(cAmdD.querySelector('[data-v25-gpu="spec-compute"]').textContent, '32');
  assert.equal(cAmdD.querySelector('[data-v25-gpu-row="slowdown"]').hidden, true);
  g1Amd.destroy();

  // 4. dgpu_asleep via gpu.info vs Integrated / no_nvidia / gpu_disabled non-sleep guards
  const { doc: docSleep, container: cSleep } = createFakeDom('page-g1');
  const sleepSnap = {
    gpu: {
      mode: 'Hybrid',
      active: null,
      info: { state: 'asleep', reason_code: 'dgpu_asleep' },
    },
  };
  const g1Sleep = PageGpu.createGpuPage({ index: 1, container: cSleep, document: docSleep, snapshot: sleepSnap });
  assert.ok(cSleep.querySelector('[data-v25-gpu="subtitle"]').textContent.includes('Suspended / asleep'));
  g1Sleep.destroy();

  for (const disabledSnap of [
    { gpu: { mode: 'Integrated', active: null, info: { state: 'off', reason_code: 'gpu_disabled' } } },
    { gpu: { mode: 'Hybrid', active: null, info: { reason_code: 'no_nvidia' } } },
  ]) {
    const { doc: dDoc, container: dCont } = createFakeDom('page-g1');
    const g1Dis = PageGpu.createGpuPage({ index: 1, container: dCont, document: dDoc, snapshot: disabledSnap });
    assert.ok(!dCont.querySelector('[data-v25-gpu="subtitle"]').textContent.includes('Suspended / asleep'));
    g1Dis.destroy();
  }
});

test('mem page clamps overflowing composition, suppresses zero-width borders, scales sub-1 GiB swap, and localizes comp-bar aria-label', () => {
  const env = createI18nHarness();
  env.i18n.set('es');
  const { doc, container } = createFakeDom('page-mem', 'es');
  const page = PageMem.createMemPage({
    container,
    document: doc,
    t: env.t,
    snapshot: {
      sys: {
        ram_total_gb: 16,
        ram_used_gb: 14,
        ram_available_gb: 2,
        ram_buffers_gb: 4,
        ram_cached_gb: 4,
        swap_total_gb: 0.5,
        swap_used_gb: 0.25,
      },
    },
  });

  const compBar = container.querySelector('[data-v25-mem="comp-bar"]');
  assert.equal(compBar.getAttribute('aria-label'), 'Composición de memoria');

  // Switch locale via refreshLabels
  env.i18n.set('fr');
  doc.documentElement.setAttribute('lang', 'fr');
  page.refreshLabels();
  assert.equal(compBar.getAttribute('aria-label'), 'Répartition mémoire');

  // Overflowing composition must clamp sum <= 100%
  const segUsed = parseFloat(container.querySelector('[data-v25-mem="seg-used"]').style.width);
  const segBuf = parseFloat(container.querySelector('[data-v25-mem="seg-buf"]').style.width);
  const segCached = parseFloat(container.querySelector('[data-v25-mem="seg-cached"]').style.width);
  assert.ok(segUsed + segBuf + segCached <= 100.01);

  // Swap < 1 GiB should scale the swap chart ceiling to 0.5 GiB
  const swapGraph = container.querySelector('[data-v25-mem-graph="swap"]');
  assert.ok(swapGraph.textContent.includes('0.5 GiB'));

  // Zero buffers/cached segments clear right borders
  page.update({
    sys: {
      ram_total_gb: 16,
      ram_used_gb: 4,
      ram_available_gb: 12,
      ram_buffers_gb: 0,
      ram_cached_gb: 0,
      swap_total_gb: 0,
    },
  });
  assert.equal(container.querySelector('[data-v25-mem="seg-buf"]').style.width, '0%');
  assert.equal(container.querySelector('[data-v25-mem="seg-buf"]').style.borderRight, 'none');
  assert.equal(container.querySelector('[data-v25-mem="seg-cached"]').style.borderRight, 'none');
  page.destroy();
});

test('gpu page asks for the versions again when a sleeping card wakes, and never lends it the processor temperature', async () => {
  const { doc, container } = createFakeDom('page-g1');
  let calls = 0;
  const rog = { getGpuApis: async () => { calls += 1; return { cards: {} }; } };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const asleep = { cpu: { package: 71 }, gpu: { mode: 'Hybrid', active: null,
    info: { state: 'asleep', reason_code: 'dgpu_asleep' } } };
  const awake = { cpu: { package: 71 }, gpu: { mode: 'Hybrid', info: { state: 'active' },
    active: { kind: 'discrete', vendor: 'nvidia', name: 'RTX 4060', util: 3 } } };
  const page = PageGpu.createGpuPage({ index: 1, container, document: doc, rog, snapshot: asleep });
  await settle();
  page.update(asleep);
  await settle();
  assert.equal(calls, 1);
  page.update(awake);
  await settle();
  page.update(awake);
  await settle();
  assert.equal(calls, 2);
  assert.equal(container.querySelector('[data-v25-gpu="stat-temp"]').textContent, '—');
  page.destroy();
});
