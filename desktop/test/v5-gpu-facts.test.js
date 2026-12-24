'use strict';
// The two graphics pages, drawn with what the Python readers really produce for a hybrid laptop.
// The machine is fake (tests/test_v5_gpu_facts.py): a field name only a demo knows turns this red.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PageGpu = require(path.join(RENDERER_DIR, 'v25-page-gpu.js'));

const real = JSON.parse(execFileSync(process.env.PYTHON || 'python3',
  [path.join(ROOT_DIR, 'tests', 'test_v5_gpu_facts.py'), '--dump'],
  { env: { ...process.env, PYTHONPATH: path.join(ROOT_DIR, 'src') }, encoding: 'utf8', timeout: 30000 }));
const clone = (value) => JSON.parse(JSON.stringify(value));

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

function i18nWindow(lang) {
  const win = { document: { documentElement: { dataset: {}, lang }, querySelectorAll: () => [] },
    localStorage: { getItem: () => lang, setItem() {} }, navigator: { language: lang }, console };
  win.window = win;
  vm.createContext(win);
  for (const file of ['i18n.js', 'v25-i18n.js', 'v25-page-gpu.js']) {
    vm.runInContext(fs.readFileSync(path.join(RENDERER_DIR, file), 'utf8'), win, { filename: file });
  }
  return win;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function open(index, snapshot, { facts = real.facts, hidden = false } = {}) {
  const { doc, container } = createFakeDom(`page-g${index}`);
  container.hidden = hidden;
  const calls = [];
  const rog = { getGpuApis: async () => { calls.push(1); return clone(facts); } };
  const page = PageGpu.createGpuPage({ index, container, document: doc, rog, snapshot: clone(snapshot) });
  await flush();
  const one = (selector) => container.querySelector(selector);
  return {
    page, calls, container,
    stat: (id) => one(`[data-v25-gpu="stat-${id}"]`).textContent,
    statLabel: (id) => one(`[data-v25-gpu="lbl-${id}"]`).textContent,
    statShown: (id) => !one(`[data-v25-gpu-cell="${id}"]`).hidden,
    spec: (id) => one(`[data-v25-gpu="spec-${id}"]`).textContent,
    specShown: (id) => !one(`[data-v25-gpu-row="${id}"]`).hidden,
  };
}

test('integrated card: shared memory, engines and the processor temperature are on the page', async () => {
  const view = await open(0, real.live);
  assert.equal(view.stat('vram'), '412 MiB');
  assert.equal(view.statLabel('vram'), 'Shared memory in use');
  assert.equal(view.stat('engine_3d'), '30 %');
  assert.equal(view.stat('engine_video'), '50 %');
  assert.equal(view.stat('temp'), '71 °C');
  assert.equal(view.statLabel('temp'), 'CPU package temperature');
  assert.equal(view.statShown('vram_clock'), false, 'an integrated card has no memory clock of its own');
  assert.equal(view.statShown('fan'), false, 'nor a fan');
  const note = view.container.querySelector('[data-v25-gpu="own-note"]');
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /count only your own programs/);
  assert.equal(view.page.buffers.encode.latest(), 50);
  assert.equal(view.page.buffers.temp.latest(), 71);
  assert.ok(Math.abs(view.page.buffers.vram.latest() - 412 / 1024) < 1e-9);
});

test('integrated card: specifications come from the card, and what it does not have is not listed', async () => {
  const view = await open(0, real.live);
  assert.equal(view.spec('vulkan'), '1.4.318');
  assert.equal(view.spec('opengl'), '4.6');
  assert.equal(view.spec('arch'), 'Raptor Lake-S');
  assert.equal(view.spec('pci'), '0000:00:02.0');
  assert.equal(view.spec('mode'), 'Sleeps when idle');
  assert.equal(view.spec('pstate'), 'Awake · D0');
  assert.equal(view.spec('max_clock'), '1.55 GHz');
  assert.equal(view.spec('compute'), '32');
  for (const id of ['vbios', 'link', 'max_power', 'slowdown', 'boot_hours', 'gpu_hours']) {
    assert.equal(view.specShown(id), false, `${id} is not listed`);
  }
});

test('dedicated card: its specifications and hours under load, with no fan on a laptop', async () => {
  const view = await open(1, real.live);
  assert.equal(view.spec('vulkan'), '1.4.312');
  assert.equal(view.spec('opengl'), '4.6');
  assert.equal(view.spec('arch'), 'Ada Lovelace');
  assert.equal(view.spec('pci'), '0000:01:00.0');
  assert.equal(view.spec('mode'), 'Sleeps when idle');
  assert.equal(view.spec('pstate'), 'P8 · D0');
  assert.equal(view.spec('vbios'), '95.07.31.00.4E');
  assert.equal(view.spec('link'), 'PCIe 4.0 ×8');
  assert.equal(view.spec('max_clock'), '3.10 GHz · memory 8.00 GHz');
  assert.equal(view.spec('max_power'), '140 W');
  assert.match(view.spec('gpu_hours'), /^0\.0 h in the last \d+ days$/);
  assert.equal(view.statShown('fan'), false);
  assert.equal(view.statShown('vram_clock'), true);
  assert.equal(view.statShown('engine_3d'), false);
});

test('a desktop card with its own fan shows it', async () => {
  const snapshot = clone(real.live);
  snapshot.gpu.info = real.desktop_info;
  const view = await open(1, snapshot);
  assert.equal(view.statShown('fan'), true);
  assert.equal(view.stat('fan'), '37 %');
});

test('a sleeping dedicated card says why a version is missing', async () => {
  const facts = clone(real.facts);
  Object.assign(facts.cards['0000:01:00.0'],
    { vulkan: null, vulkan_reason: 'asleep', opengl: null, opengl_reason: 'asleep' });
  const view = await open(1, real.asleep, { facts });
  assert.equal(view.spec('vulkan'), 'Read when the card wakes');
  assert.equal(view.spec('opengl'), 'Read when the card wakes');
  assert.equal(view.spec('pstate'), 'Asleep · D3cold');
  assert.equal(view.spec('pci'), '0000:01:00.0');
  assert.ok(!view.container.textContent.includes('NaN'));
});

test('the versions are asked once, only when the page is on screen', async () => {
  const view = await open(0, real.live, { hidden: true });
  assert.equal(view.calls.length, 0);
  view.container.hidden = false;
  for (let i = 0; i < 3; i += 1) view.page.update(clone(real.live));
  await flush();
  assert.equal(view.calls.length, 1);
  assert.equal(view.spec('vulkan'), '1.4.318');
});

test('the new words exist in the eight languages', () => {
  const texts = PageGpu.TEXT;
  assert.ok(Object.keys(texts).length >= 15);
  for (const [key, entry] of Object.entries(texts)) {
    for (const lang of ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
      assert.ok(entry[lang] && entry[lang].trim(), `${key} has no ${lang}`);
    }
  }
  const win = i18nWindow('fr');
  const { doc, container } = createFakeDom('page-g0');
  doc.documentElement.lang = 'fr';
  win.RogV25PageGpu.createGpuPage({ index: 0, container, document: doc, window: win, t: win.t,
    graph: require(path.join(RENDERER_DIR, 'v25-graph.js')), snapshot: clone(real.live) });
  assert.equal(container.querySelector('[data-v25-gpu="lbl-vram"]').textContent, texts['gpupage.stat_shared'].fr);
  assert.equal(container.querySelector('[data-v25-gpu="lbl-temp"]').textContent, texts['gpupage.temp_package'].fr);
});
