'use strict';
// Multi-vendor GPU page resolution tests covering all 7 topologies, and the pages the
// sidebar lists for them.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const PageGpu = require(path.join(RENDERER_DIR, 'v25-page-gpu.js'));
const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

function createFakeDom(id = 'page-g0', lang = 'en') {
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

  class FakeElement {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.childNodes = [];
      this.parentNode = null;
      this._style = {};
      const self = this;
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
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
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
          const selfClosing = rawAttrs.trim().endsWith('/');
          const el = new FakeElement(m[2], parseAttrs(selfClosing ? rawAttrs.slice(0, -1) : rawAttrs));
          stack[stack.length - 1].appendChild(el);
          if (!selfClosing) stack.push(el);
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
    _matches(sel) { return sel.split(',').some((s) => this._matchesSimple(s.trim())); }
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
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  doc = {
    documentElement: new FakeElement('html', { lang }),
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
  };
  return { doc, container: new FakeElement('section', { id }) };
}

test('AMD-only GPU renders on GPU 0 (not blank) and does not duplicate onto GPU 1', () => {
  const amdOnly = {
    gpu: {
      supported: [],
      active: { vendor: 'amd', name: 'Radeon RX 7600S', util: 37, temp: 50, power: 24.5, clock_mhz: 1850 },
    },
  };
  const { doc, container } = createFakeDom('page-g0');
  const page = PageGpu.createGpuPage({ index: 0, container, document: doc, snapshot: amdOnly });
  assert.equal(container.querySelector('[data-v25-gpu="subtitle"]').textContent, 'Radeon RX 7600S');
  assert.equal(container.querySelector('[data-v25-gpu="stat-usage"]').textContent, '37 %');
  assert.equal(container.querySelector('[data-v25-gpu="stat-temp"]').textContent, '50 °C');
  assert.equal(container.querySelector('[data-v25-gpu="stat-power"]').textContent, '24.5 W');
  assert.equal(PageGpu.resolveGpuEntry(amdOnly, 1).gpu, null);
  page.destroy();
  // Integrated mode does tell which sort the lone chip is.
  assert.equal(PageGpu.resolveGpuEntry({ gpu: { ...amdOnly.gpu, mode: 'Integrated' } }, 0).kind, 'integrated');
  // Next to another chip the slot tells it.
  const withIgpu = { gpu: { ...amdOnly.gpu, igpu: { vendor: 'intel', name: 'UHD' } } };
  assert.deepEqual([0, 1].map((i) => PageGpu.resolveGpuEntry(withIgpu, i).kind), ['integrated', 'dedicated']);

  // Explicit kind: 'dedicated' on an AMD-only desktop card keeps its Dedicated label on GPU 0.
  const amdDesk = {
    gpu: {
      supported: [],
      active: { vendor: 'amd', kind: 'dedicated', name: 'Radeon RX 7800 XT', util: 61, temp: 62 },
    },
  };
  assert.equal(PageGpu.resolveGpuEntry(amdDesk, 0).gpu.name, 'Radeon RX 7800 XT');
  assert.equal(PageGpu.resolveGpuEntry(amdDesk, 0).kind, 'dedicated');
  assert.equal(PageGpu.resolveGpuEntry(amdDesk, 1).gpu, null);
});

test('AMD iGPU + NVIDIA and AMD iGPU + AMD dGPU map cleanly to GPU 0 and GPU 1', () => {
  const amdNvAwake = {
    gpu: {
      mode: 'Hybrid',
      igpu: { vendor: 'amd', kind: 'integrated', name: 'Radeon 780M', util: 12, temp: 48 },
      active: { vendor: 'nvidia', name: 'RTX 4060', util: 45, temp: 63 },
    },
  };
  assert.equal(PageGpu.resolveGpuEntry(amdNvAwake, 0).gpu.name, 'Radeon 780M');
  assert.equal(PageGpu.resolveGpuEntry(amdNvAwake, 1).gpu.name, 'RTX 4060');

  const amdNvSleep = {
    gpu: {
      mode: 'Hybrid',
      igpu: { vendor: 'amd', kind: 'integrated', name: 'Radeon 780M', util: 9 },
      active: null,
      info: { reason_code: 'dgpu_asleep' },
    },
  };
  assert.equal(PageGpu.resolveGpuEntry(amdNvSleep, 0).gpu.name, 'Radeon 780M');
  assert.equal(PageGpu.resolveGpuEntry(amdNvSleep, 1).sleeping, true);

  const amdDual = {
    gpu: {
      igpu: { vendor: 'amd', kind: 'integrated', name: 'Radeon 680M', util: 5 },
      active: { vendor: 'amd', kind: 'dedicated', name: 'Radeon RX 7600S', util: 80, vram_total: 8192 },
    },
  };
  assert.equal(PageGpu.resolveGpuEntry(amdDual, 0).gpu.name, 'Radeon 680M');
  assert.equal(PageGpu.resolveGpuEntry(amdDual, 1).gpu.name, 'Radeon RX 7600S');
  assert.equal(PageGpu.resolveGpuEntry(amdDual, 1).kind, 'dedicated');
});

test('Intel xe iGPU + Intel Arc dGPU, Arc only, NVIDIA only, and no GPU', () => {
  const xePlusArc = {
    gpu: {
      igpu: { vendor: 'intel', kind: 'integrated', name: 'Intel Meteor Lake', driver: 'xe', util: 15, util_source: 'awake', shared_memory: true },
      active: { vendor: 'intel', kind: 'dedicated', name: 'Intel Arc A750', driver: 'xe', util: 55, temp: 58, vram_total: 8192, shared_memory: false },
    },
  };
  const { doc: d0, container: c0 } = createFakeDom('page-g0');
  const p0 = PageGpu.createGpuPage({ index: 0, container: c0, document: d0, snapshot: xePlusArc });
  assert.equal(c0.querySelector('[data-v25-gpu="lbl-usage"]').textContent, 'Active time');
  assert.equal(c0.querySelector('[data-v25-gpu="stat-vram"]').textContent, 'Shared');
  p0.destroy();

  const { doc: d1, container: c1 } = createFakeDom('page-g1');
  const p1 = PageGpu.createGpuPage({ index: 1, container: c1, document: d1, snapshot: xePlusArc });
  assert.equal(c1.querySelector('[data-v25-gpu="subtitle"]').textContent, 'Intel Arc A750 · Dedicated');
  assert.equal(c1.querySelector('[data-v25-gpu="lbl-compute"]').textContent, 'Execution units');
  assert.equal(c1.querySelector('[data-v25-gpu="stat-usage"]').textContent, '55 %');
  p1.destroy();

  // Standalone Intel Arc appears on GPU 0 as Dedicated
  const arcOnly = {
    gpu: {
      active: { vendor: 'intel', kind: 'dedicated', name: 'Intel Arc A770', util: 22, temp: 51, vram_total: 16384 },
    },
  };
  assert.equal(PageGpu.resolveGpuEntry(arcOnly, 0).gpu.name, 'Intel Arc A770');
  assert.equal(PageGpu.resolveGpuEntry(arcOnly, 0).kind, 'dedicated');
  assert.equal(PageGpu.resolveGpuEntry(arcOnly, 1).gpu, null);

  // NVIDIA only (awake & asleep) never occupies GPU 0
  const nvOnly = { gpu: { active: { vendor: 'nvidia', name: 'RTX 4080', util: 20 } } };
  assert.equal(PageGpu.resolveGpuEntry(nvOnly, 0).gpu, null);
  assert.equal(PageGpu.resolveGpuEntry(nvOnly, 1).gpu.name, 'RTX 4080');

  // Hybrid dGPU-only still resolves to GPU 1 only
  const dgpuHybrid = { gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', kind: 'dedicated', name: 'RTX 4060' } } };
  assert.equal(PageGpu.resolveGpuEntry(dgpuHybrid, 0).gpu, null);
  assert.equal(PageGpu.resolveGpuEntry(dgpuHybrid, 1).gpu.name, 'RTX 4060');

  // No GPU renders dashes and never NaN
  const { doc: dNone, container: cNone } = createFakeDom('page-g0');
  const pNone = PageGpu.createGpuPage({ index: 0, container: cNone, document: dNone, snapshot: { gpu: { active: null, igpu: null } } });
  assert.equal(cNone.querySelector('[data-v25-gpu="stat-usage"]').textContent, '—');
  assert.ok(!cNone.textContent.includes('NaN'));
  pNone.destroy();
});

test('the sidebar lists only the graphics chips that exist', () => {
  const listed = (gpu) => Shell.visiblePages({ gpu: { supported: [], ...gpu } })
    .map((p) => p.id).filter((id) => id === 'g0' || id === 'g1');
  const uhd = { vendor: 'intel', name: 'UHD' };
  const reason = (code) => ({ info: { reason_code: code } });
  assert.deepEqual(listed({ igpu: null, active: null, ...reason('dgpu_asleep') }), ['g1']);
  assert.deepEqual(listed({ igpu: null, active: null, ...reason('no_nvidia') }), []);
  assert.deepEqual(listed({ igpu: uhd, active: null, ...reason('dgpu_asleep') }), ['g0', 'g1']);
  assert.deepEqual(listed({ igpu: uhd, active: null, ...reason('no_nvidia') }), ['g0']);
  assert.deepEqual(listed({ active: { vendor: 'nvidia', name: 'RTX 4060' } }), ['g1']);
  assert.deepEqual(listed({ active: { vendor: 'amd', name: 'RX 7600S' } }), ['g0']);
  // a reader that failed tells nothing about the chips: both stay
  assert.deepEqual(listed({ igpu: null, active: null, info: {} }), ['g0', 'g1']);
});

test('Summary names a sleeping card as the sidebar does, with no numbers', () => {
  const igpu = { vendor: 'intel', kind: 'integrated', name: 'UHD', util: 8 };
  const dgpu = { vendor: 'intel', state: 'suspended', name: 'Intel Arc A750' };
  const gpu = Summary.extractSummaryModel({ gpu: { igpu, active: null, dgpu, info: { reason_code: 'no_nvidia' } } }).gpu;
  assert.deepEqual([gpu.name, gpu.usage, gpu.temp, gpu.power], ['Intel Arc A750', null, null, null]);
});
