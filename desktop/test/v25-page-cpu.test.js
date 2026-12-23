'use strict';
// Unit, fixture, and accessibility coverage for the v25 CPU page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const CPU_PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-cpu.js');
const V25_I18N_PATH = path.join(RENDERER_DIR, 'v25-i18n.js');
const I18N_PATH = path.join(RENDERER_DIR, 'i18n.js');

const PageCpu = require(CPU_PAGE_PATH);
const V25I18n = require(V25_I18N_PATH);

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

function createFakeDom(lang = 'en') {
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
      this.style = new Proxy(this._style, {
        set(target, prop, val) { target[prop] = String(val); return true; },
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
          const selfClosing = rawAttrs.endsWith('/') || ['svg', 'path', 'line'].includes(m[2].toLowerCase()) && rawAttrs.endsWith('/');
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
  const container = new FakeElement('section', { id: 'page-cpu', 'data-v25-page-view': 'cpu' });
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
  vm.runInContext(fs.readFileSync(I18N_PATH, 'utf8'), sandbox);
  sandbox.window.i18n.register(V25I18n.V25_STRINGS);
  return {
    setLang: (lang) => { sandbox.window.i18n.set(lang); },
    t: sandbox.window.t,
  };
}

function intelHybridSnapshot(usage = 24, watts = 32.5) {
  return {
    cpu: {
      model: '13th Gen Intel Core i7-13650HX',
      usage,
      package: 79,
      max: 72,
      avg: 68,
      freq_ghz: 3.45,
      driver: 'intel_pstate',
      governor: 'powersave',
      epp: 'performance',
      throttle_count: 2,
      throttle_ms: 45,
      tjmax: 100,
      core_grid: Array.from({ length: 20 }, (_, i) => ({
        cpu: i,
        usage: (usage + i * 3) % 100,
        usage_ok: true,
        ghz: i < 12 ? 3.8 : 2.5,
        temp: 66 + (i % 6),
        core_id: i < 12 ? Math.floor(i / 2) : i - 6,
      })),
      info: {
        sockets: 1,
        physical_cores: 14,
        logical_cpus: 20,
        performance_cores: 6,
        efficiency_cores: 8,
        base_ghz: 2.6,
        max_ghz: 4.9,
        cache_totals_kib: { l1d: 512, l1i: 768, l2: 20480, l3: 24576 },
        virtualization: { supported: true, firmware_enabled: null, nested: true },
      },
    },
    cpu_watts: watts,
    rapl_available: true,
    sys: {
      processes: 412,
      threads: 2318,
      fds: 18904,
      uptime_s: 9000,
      load: [5.61, 4.73, 3.57],
    },
    power_control: {
      controls: {
        pl1: { value: 35 },
        pl2: { value: 45 },
        nv_temp_target: { value: 75 },
      },
    },
    provenance: {
      fields: [
        {
          id: 'system_boot_hours',
          group: 'usage',
          value: 1312,
          kind: 'hours',
          source: 'journalctl --list-boots',
          confidence: 'kernel',
          note: 'journal_retained_includes_sleep',
        },
      ],
    },
  };
}

function amdSnapshot() {
  return {
    cpu: {
      model: 'AMD Ryzen 7 7840HS w/ Radeon 780M Graphics',
      usage: 18,
      package: 61,
      max: null,
      avg: null,
      freq_ghz: 3.8,
      driver: 'amd-pstate-epp',
      governor: 'powersave',
      epp: 'balance_performance',
      throttle_count: null,
      throttle_ms: null,
      core_grid: Array.from({ length: 16 }, (_, i) => ({
        cpu: i,
        usage: 15 + (i % 5),
        usage_ok: true,
        ghz: 3.8,
        temp: null,
        core_id: Math.floor(i / 2),
      })),
      info: {
        sockets: 1,
        physical_cores: 8,
        logical_cpus: 16,
        performance_cores: null,
        efficiency_cores: null,
        base_ghz: 3.8,
        max_ghz: 5.1,
        cache_totals_kib: { l1d: 256, l1i: 256, l2: 8192, l3: 16384 },
        virtualization: { supported: true, type: 'svm', nested: true },
      },
    },
    cpu_watts: 22.4,
    rapl_available: true,
    sys: {
      uptime_s: 3660,
      load: [1.1, 0.95, 0.8],
    },
    provenance: { fields: [] },
  };
}

test('Intel hybrid CPU fixture renders P/E core grid, 3-temp explainer, history graphs, specs, and boot hours', () => {
  const { doc, container } = createFakeDom('en');
  const i18n = createI18nHarness();
  const page = PageCpu.createCpuPage({ container, document: doc, t: i18n.t });

  page.update(intelHybridSnapshot(24, 32.5));
  page.update(intelHybridSnapshot(30, 62.0));

  assert.equal(container.querySelector('[data-v25-cpu="model"]').textContent, '13th Gen Intel Core i7-13650HX');
  assert.equal(container.querySelector('[data-v25-cpu="grid-summary"]').textContent, '14 cores (6 P + 8 E) · 20 threads');

  const coreCells = container.querySelectorAll('.v25-core-cell');
  assert.equal(coreCells.length, 20);
  const tags = container.querySelectorAll('.v25-core-tag').map((el) => el.textContent);
  assert.equal(tags.slice(0, 12).every((v) => v === 'P'), true);
  assert.equal(tags.slice(12).every((v) => v === 'E'), true);

  assert.equal(container.querySelector('[data-v25-cpu="temp-package"]').textContent, '79 °C');
  assert.equal(container.querySelector('[data-v25-cpu="temp-max"]').textContent, '72 °C');
  assert.equal(container.querySelector('[data-v25-cpu="temp-avg"]').textContent, '68 °C');

  // History graphs should have non-empty SVG line paths & dynamic power ceiling >= 62 -> 70 W
  const tempHost = container.querySelector('[data-v25-cpu-graph="pkg_temp"]');
  const tempLine = tempHost.querySelector('.v25-graph-line');
  const pwrHost = container.querySelector('[data-v25-cpu-graph="pkg_power"]');
  assert.ok(tempLine.getAttribute('d').length > 0);
  assert.ok(pwrHost.querySelector('.v25-graph-line').getAttribute('d').length > 0);
  assert.ok(pwrHost.textContent.includes('70 W'));

  assert.equal(container.querySelector('[data-v25-cpu="stat-usage"]').textContent, '30 %');
  assert.equal(container.querySelector('[data-v25-cpu="stat-clock"]').textContent, '3.45 GHz');
  assert.equal(container.querySelector('[data-v25-cpu="stat-processes"]').textContent, '412');
  assert.equal(container.querySelector('[data-v25-cpu="stat-threads"]').textContent, '2 318');
  assert.equal(container.querySelector('[data-v25-cpu="stat-fds"]').textContent, '18 904');
  assert.equal(container.querySelector('[data-v25-cpu="stat-uptime"]').textContent, '2 h 30 min');
  assert.equal(container.querySelector('[data-v25-cpu="stat-package"]').textContent, '79 °C');
  assert.equal(container.querySelector('[data-v25-cpu="stat-power"]').textContent, '62.0 W');

  assert.equal(container.querySelector('[data-v25-cpu="spec-base"]').textContent, '2.60 GHz');
  assert.equal(container.querySelector('[data-v25-cpu="spec-turbo"]').textContent, '4.90 GHz');
  assert.equal(container.querySelector('[data-v25-cpu="spec-sockets"]').textContent, '1');
  assert.equal(container.querySelector('[data-v25-cpu="spec-cores"]').textContent, '14 (6 P + 8 E)');
  assert.equal(container.querySelector('[data-v25-cpu="spec-logical"]').textContent, '20');
  assert.equal(container.querySelector('[data-v25-cpu="spec-virt"]').textContent, 'VT-x');
  assert.equal(container.querySelector('[data-v25-cpu="spec-l1"]').textContent, '1.25 MiB');
  assert.equal(container.querySelector('[data-v25-cpu="spec-l2"]').textContent, '20 MiB');
  assert.equal(container.querySelector('[data-v25-cpu="spec-l3"]').textContent, '24 MiB');
  assert.equal(container.querySelector('[data-v25-cpu="spec-power_limits"]').textContent, '35 W / 45 W');
  assert.equal(container.querySelector('[data-v25-cpu="spec-thermal_ceiling"]').textContent, '100 °C');
  assert.equal(container.querySelector('[data-v25-cpu="spec-driver"]').textContent, 'intel_pstate');
  assert.equal(container.querySelector('[data-v25-cpu="spec-governor"]').textContent, 'powersave');
  assert.equal(container.querySelector('[data-v25-cpu="spec-epp"]').textContent, 'performance');
  assert.equal(container.querySelector('[data-v25-cpu="spec-throttling"]').textContent, '2 events · 45 ms');
  assert.equal(container.querySelector('[data-v25-cpu="spec-load"]').textContent, '5.61 · 4.73 · 3.57');
  assert.equal(container.querySelector('[data-v25-cpu="spec-boot_hours"]').textContent, '1 312 h · journalctl --list-boots');

  const bootTip = container.querySelector('[data-v25-cpu="boot-tip"]');
  assert.ok(bootTip.getAttribute('title').includes('journalctl --list-boots'));
  assert.ok(bootTip.getAttribute('aria-label').includes('suspend/sleep'));

  page.destroy();
});

test('AMD homogeneous fixture omits P/E tags, shows AMD-V, and renders — for missing per-core temps', () => {
  const { doc, container } = createFakeDom('en');
  const i18n = createI18nHarness();
  const page = PageCpu.createCpuPage({ container, document: doc, t: i18n.t, snapshot: amdSnapshot() });

  assert.equal(container.querySelector('[data-v25-cpu="grid-summary"]').textContent, '8 cores · 16 threads');
  assert.equal(container.querySelectorAll('.v25-core-cell').length, 16);
  assert.equal(container.querySelectorAll('.v25-core-tag').length, 0);

  assert.equal(container.querySelector('[data-v25-cpu="temp-package"]').textContent, '61 °C');
  assert.equal(container.querySelector('[data-v25-cpu="temp-max"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="temp-avg"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="spec-virt"]').textContent, 'AMD-V');
  assert.equal(container.querySelector('[data-v25-cpu="spec-boot_hours"]').textContent, '—');
  assert.ok(!container.textContent.includes('NaN'));
  assert.ok(!container.textContent.includes('undefined'));

  page.destroy();
});

test('Null/missing fields and rapl_available=false render — with zero NaN', () => {
  const { doc, container } = createFakeDom('en');
  const i18n = createI18nHarness();
  const page = PageCpu.createCpuPage({ container, document: doc, t: i18n.t });

  page.update({ cpu: { model: 'Unknown CPU' }, rapl_available: false, cpu_watts: 25 });
  assert.equal(container.querySelector('[data-v25-cpu="stat-power"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="spec-power_limits"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="spec-thermal_ceiling"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="spec-boot_hours"]').textContent, '—');
  assert.ok(!container.textContent.includes('NaN'));
  assert.ok(!container.textContent.includes('undefined'));

  // GPU power_control nv_temp_target/thermal_target must NEVER populate CPU Thermal ceiling
  page.update({
    cpu: {
      model: 'Test CPU',
      throttle_count: 3,
      throttle_ms: null,
      core_grid: [{ cpu: 0, usage: 0, usage_ok: false, ghz: 1.2, temp: null }],
    },
    sys: { uptime_s: 2700 },
    power_control: { controls: { nv_temp_target: { value: 87 }, thermal_target: { value: 82 } } },
  });
  assert.equal(container.querySelector('[data-v25-cpu="spec-thermal_ceiling"]').textContent, '—');
  assert.equal(container.querySelector('[data-v25-cpu="stat-uptime"]').textContent, '45 min');
  assert.equal(container.querySelector('[data-v25-cpu="spec-throttling"]').textContent, '3 events');
  assert.equal(container.querySelector('.v25-core-pct').textContent, '—');

  // >= 1 day uptime, empty core_grid, and push:false buffer preservation
  page.update({ cpu: { model: 'Test CPU', package: 55, core_grid: [] }, sys: { uptime_s: 90060 } });
  assert.equal(container.querySelector('[data-v25-cpu="stat-uptime"]').textContent, '1 d 1 h 1 min');
  assert.equal(container.querySelector('.v25-core-grid').textContent, '—');
  const beforeLen = page.buffers.pkg_temp.slice(180).filter((v) => !Number.isNaN(v)).length;
  page.update({ cpu: { model: 'Test CPU', package: 60 } }, { push: false });
  const afterLen = page.buffers.pkg_temp.slice(180).filter((v) => !Number.isNaN(v)).length;
  assert.equal(afterLen, beforeLen);

  page.destroy();
});

test('Zero AI slop, accessible headings/buttons, and 8-language refreshLabels()', () => {
  const { doc, container } = createFakeDom('en');
  const i18n = createI18nHarness();
  const page = PageCpu.createCpuPage({ container, document: doc, t: i18n.t, snapshot: intelHybridSnapshot() });

  assert.equal(container.querySelectorAll('h1').length, 1);
  assert.ok(container.querySelectorAll('h2').length >= 4);
  assert.equal(container.querySelectorAll('.status-pill').length, 0);
  for (const btn of container.querySelectorAll('button')) {
    assert.equal(btn.getAttribute('type'), 'button');
    assert.ok(btn.getAttribute('aria-label'));
  }

  for (const lang of EXPECTED_LANGS) {
    i18n.setLang(lang);
    doc.documentElement.setAttribute('lang', lang);
    page.refreshLabels();
    const txt = container.textContent;
    assert.ok(!txt.includes('cpu.'), `[${lang}] raw i18n key leaked in "${txt}"`);
    for (const phrase of BANNED_COPY) {
      const re = /^[A-Za-z]+$/.test(phrase) ? new RegExp(`\\b${phrase}\\b`, 'i') : new RegExp(phrase, 'i');
      assert.ok(!re.test(txt), `[${lang}] banned phrase "${phrase}" in "${txt}"`);
    }
  }

  page.destroy();
});

test('power-on hours keep their row while the boot log is still being read', () => {
  const fields = (...ids) => ({ sys: { uptime_s: 60 }, provenance: { fields: ids.map((id) => ({ id })) } });
  const { doc, container } = createFakeDom('en');
  const page = PageCpu.createCpuPage({ container, document: doc });
  const hidden = () => container.querySelector('[data-v25-cpu-row="boot_hours"]').hidden;
  page.update(fields('uptime'));
  assert.equal(hidden(), false, 'the log has not answered yet');
  page.update(fields('uptime', 'boot_count'));
  assert.equal(hidden(), true, 'it answered and has no total');
  page.update({ sys: { uptime_s: 60 } });
  assert.equal(hidden(), true, 'a system with no such log');
});
