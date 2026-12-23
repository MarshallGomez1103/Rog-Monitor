'use strict';
// Automated verification of v25 copy rules, credits attribution, 8-language i18n completeness,
// version placement, and zero AI-slop UI text across shell, summary, and credits views.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const VERSION_PATH = path.join(ROOT_DIR, 'VERSION');
const I18N_PATH = path.join(RENDERER_DIR, 'i18n.js');
const V25_I18N_PATH = path.join(RENDERER_DIR, 'v25-i18n.js');
const V25_SHELL_PATH = path.join(RENDERER_DIR, 'v25-shell.js');
const V25_SUMMARY_PATH = path.join(RENDERER_DIR, 'v25-summary.js');
const V25_CREDITS_PATH = path.join(RENDERER_DIR, 'v25-credits.js');

const V25I18n = require(V25_I18N_PATH);
const Shell = require(V25_SHELL_PATH);
const Sum = require(V25_SUMMARY_PATH);
const Credits = require(V25_CREDITS_PATH);

const EXPECTED_LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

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

    get innerHTML() { return this._html || ''; }
    set innerHTML(html) {
      this._html = String(html || '');
      this._clearChildren();
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(this._html))) {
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
    documentElement: new FakeElement('html', { lang }),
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
  doc.documentElement.lang = lang;
  doc.documentElement.appendChild(doc.body);
  const pageSum = new FakeElement('section', { id: 'page-sum' });
  const pageCred = new FakeElement('section', { id: 'page-cred' });
  doc.body.appendChild(pageSum);
  doc.body.appendChild(pageCred);
  return { doc, pageSum, pageCred, FakeElement };
}

function loadI18nRuntime(initialLang = 'en') {
  const docEl = { lang: initialLang };
  const sandbox = {
    document: {
      readyState: 'loading',
      documentElement: docEl,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: initialLang },
    CustomEvent: function CustomEvent() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(I18N_PATH, 'utf8'), sandbox, { filename: 'i18n.js' });
  sandbox.window.i18n.register(V25I18n.V25_STRINGS);
  sandbox.window.i18n.set(initialLang);
  return {
    i18n: sandbox.window.i18n,
    t: sandbox.window.t,
    dict: sandbox.window.i18n.dump(),
  };
}

function extractVisibleText(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

test('CREDITS_REFS contains all 4 required attributions with exact HTTPS URLs', () => {
  const actual = Credits.CREDITS_REFS.map((ref) => [ref.name, ref.url]);
  assert.deepEqual(actual, [
    ['Mission Center', 'https://missioncenter.io'],
    ['Resources', 'https://github.com/nokyan/resources'],
    ['TMOG · Task Manager OG', 'https://tmog.org'],
    ['btop', 'https://github.com/aristocratos/btop'],
  ]);
});

test('renderCreditsHtml() renders all 4 cards with safe external links and escapes injected HTML', () => {
  const { i18n, t } = loadI18nRuntime('en');
  const htmlEn = Credits.renderCreditsHtml(t);

  assert.equal((htmlEn.match(/<article class="v25-card">/g) || []).length, 4);
  assert.equal((htmlEn.match(/target="_blank"/g) || []).length, 4);
  assert.equal((htmlEn.match(/rel="noopener noreferrer"/g) || []).length, 4);
  for (const ref of Credits.CREDITS_REFS) {
    assert.ok(htmlEn.includes(`href="${ref.url}"`), `missing link ${ref.url}`);
    assert.ok(htmlEn.includes(ref.name), `missing credit name ${ref.name}`);
  }
  assert.ok(htmlEn.includes('only a visual inspiration'));

  i18n.set('es');
  const htmlEs = Credits.renderCreditsHtml(t);
  assert.ok(htmlEs.includes('Créditos'));
  assert.ok(htmlEs.includes('solo una inspiración visual'));

  const maliciousT = (key) => (
    key === 'credits.title'
      ? '<script>alert("title")</script>'
      : (key === 'credits.mission_desc' ? '"><script>alert(1)</script>' : key)
  );
  const escapedHtml = Credits.renderCreditsHtml(maliciousT);
  assert.ok(!escapedHtml.includes('<script>'), 'rendered credits must not contain unescaped <script>');
  assert.ok(escapedHtml.includes('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;'));
  assert.ok(escapedHtml.includes('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('isSafeHttpsUrl() accepts HTTPS hosts and rejects http://, javascript:, file://, and empty values', () => {
  for (const ref of Credits.CREDITS_REFS) {
    assert.equal(Credits.isSafeHttpsUrl(ref.url), true);
  }
  const rejected = [
    'http://missioncenter.io',
    'http://github.com/nokyan/resources',
    'javascript:alert(1)',
    'file:///etc/passwd',
    '',
    '   ',
    'https://',
    null,
    undefined,
    123,
  ];
  for (const bad of rejected) {
    assert.equal(Credits.isSafeHttpsUrl(bad), false, `expected rejection for ${String(bad)}`);
  }
});

test('mountCredits() renders into container and refresh() updates text on language change', () => {
  assert.equal(Credits.mountCredits(null), null);

  const { i18n, t } = loadI18nRuntime('en');
  const { pageCred } = createFakeDom('en');
  const handle = Credits.mountCredits(pageCred, t);
  assert.ok(handle && typeof handle.refresh === 'function');
  assert.equal(pageCred.querySelector('h1').textContent, 'Credits');
  assert.equal(pageCred.querySelectorAll('article.v25-card').length, 4);
  assert.ok(pageCred.textContent.includes('only a visual inspiration'));

  i18n.set('es');
  handle.refresh();
  assert.equal(pageCred.querySelector('h1').textContent, 'Créditos');
  assert.ok(pageCred.textContent.includes('solo una inspiración visual'));
  const links = pageCred.querySelectorAll('a');
  assert.equal(links.length, 4);
  for (const link of links) {
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  }
});

test('V25_STRINGS defines all 8 languages with identical non-empty key sets (> 100 keys)', () => {
  assert.deepEqual(V25I18n.LANGS, EXPECTED_LANGS);
  const enKeys = Object.keys(V25I18n.V25_STRINGS.en).sort();
  assert.ok(enKeys.length > 100, `expected > 100 keys, got ${enKeys.length}`);

  for (const lang of EXPECTED_LANGS) {
    const table = V25I18n.V25_STRINGS[lang];
    assert.ok(table && typeof table === 'object', `missing language table for ${lang}`);
    assert.deepEqual(Object.keys(table).sort(), enKeys, `key mismatch for language ${lang}`);
    for (const key of enKeys) {
      assert.equal(typeof table[key], 'string', `${lang}.${key} must be a string`);
      assert.ok(table[key].trim().length > 0, `${lang}.${key} must not be blank`);
    }
  }
});

test('every v25.*, summary.*, and credits.* key referenced by v25 modules exists in all 8 languages', () => {
  const { dict } = loadI18nRuntime('en');
  const referenced = new Set();

  for (const filePath of [V25_SHELL_PATH, V25_SUMMARY_PATH, V25_CREDITS_PATH]) {
    const src = fs.readFileSync(filePath, 'utf8');
    for (const m of src.matchAll(/'((?:v25|summary|credits)\.[a-z0-9_.]+)'/g)) {
      referenced.add(m[1]);
    }
  }

  for (const g of Shell.V25_GROUPS) referenced.add(g.labelKey);
  for (const p of Shell.V25_PAGES) {
    referenced.add(p.titleKey);
    if (p.sub && p.sub.en) referenced.add(`${p.titleKey}_sub`);
  }
  for (const w of Sum.WIN_KEYS) referenced.add(`summary.win_${w}`);
  for (const kind of ['package', 'max', 'avg']) referenced.add(`summary.${kind}`);

  assert.ok(referenced.size > 90);
  for (const key of referenced) {
    const source = key === 'v25.page.cred' ? dict[key] : Object.fromEntries(
      EXPECTED_LANGS.map((lang) => [lang, V25I18n.V25_STRINGS[lang][key]])
    );
    assert.ok(source, `missing key ${key}`);
    for (const lang of EXPECTED_LANGS) {
      assert.equal(typeof source[lang], 'string', `missing ${key}[${lang}]`);
      assert.ok(source[lang].trim().length > 0, `blank ${key}[${lang}]`);
    }
  }
});

test('rendered v25 shell, summary, and credits in EN and ES contain zero banned AI-slop text and zero version numbers', () => {
  const version = fs.readFileSync(VERSION_PATH, 'utf8').trim();
  assert.ok(version.length > 0);

  const bannedPhrases = [
    'Normal',
    'Connected · not charging',
    'Conectado · no carga',
    'Connected',
    'Conectado',
    'Conectada',
    'Disconnected',
    'Desconectado',
    'Under the curve',
    'Bajo la curva',
    'At limit',
    'En el límite',
    'Guardian active',
    'Vigilante activo',
    'Thermal: normal',
    'Estado térmico: normal',
    'Térmico: normal',
    'SMART: healthy',
    'SMART: sano',
    'Following the beat',
    'Sigue el ritmo',
    'status-pill',
  ];

  const { i18n, t } = loadI18nRuntime('en');
  const fx = Sum.buildDemoFixture();
  const snap = fx.snapshots[fx.snapshots.length - 1];

  for (const lang of ['en', 'es']) {
    i18n.set(lang);
    const { doc, pageSum, FakeElement } = createFakeDom(lang);

    const groups = Shell.buildSidebarModel(snap, 'sum', t, doc);
    const sidebarHtml = Shell.renderSidebarItemsHtml(groups);
    const shellHtml = Shell.renderShellMarkup({ document: doc, t, theme: 'neon' }, groups);

    const shellRoot = new FakeElement('div');
    shellRoot.innerHTML = shellHtml;
    const topbarEl = shellRoot.querySelector('#v25-topbar');
    assert.ok(topbarEl, 'topbar must render');

    const sum = Sum.createSummary({
      container: pageSum,
      document: doc,
      t,
      history: fx.history,
      snapshot: snap,
    });
    const creditsHtml = Credits.renderCreditsHtml(t);

    const visibleShell = extractVisibleText(shellHtml);
    const visibleSidebar = extractVisibleText(sidebarHtml);
    const visibleSummary = pageSum.textContent.replace(/\s+/g, ' ').trim();
    const visibleCredits = extractVisibleText(creditsHtml);

    const rawOutputs = [shellHtml, sidebarHtml, creditsHtml, pageSum.innerHTML];
    const visibleOutputs = [visibleShell, visibleSidebar, visibleSummary, visibleCredits];

    for (const raw of rawOutputs) {
      assert.ok(!raw.includes('status-pill'), `[${lang}] rendered markup must not contain status-pill`);
    }
    assert.equal(pageSum.querySelectorAll('.status-pill').length, 0);
    assert.equal(shellRoot.querySelectorAll('.status-pill').length, 0);

    const attrTexts = [
      ...pageSum.querySelectorAll('[title], [aria-label]'),
      ...shellRoot.querySelectorAll('[title], [aria-label]'),
    ].flatMap((el) => [el.getAttribute('title'), el.getAttribute('aria-label')].filter(Boolean));

    for (const text of [...visibleOutputs, ...attrTexts]) {
      for (const phrase of bannedPhrases) {
        const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const pattern = /^[A-Za-z]+$/.test(phrase)
          ? new RegExp(`\\b${escaped}\\b`, 'i')
          : new RegExp(escaped, 'i');
        assert.ok(!pattern.test(text), `[${lang}] found banned copy "${phrase}" in "${text}"`);
      }
    }

    const topbarText = topbarEl.textContent.replace(/\s+/g, ' ').trim();
    for (const surfaceText of [topbarText, visibleSummary]) {
      assert.ok(!surfaceText.includes(version), `[${lang}] version ${version} must not appear in topbar/Summary`);
      assert.ok(!/\bv\d+\.\d+(?:\.\d+)?\b/i.test(surfaceText), `[${lang}] version tag must not appear in "${surfaceText}"`);
    }

    sum.destroy();
  }
});

test('mountCredits uses h1->h2 heading hierarchy, opens HTTPS links via window.rog.openExternal, and detaches on destroy', () => {
  const vm = require('node:vm');
  const opened = [];
  const win = {
    rog: {
      openExternal: (url) => {
        opened.push(url);
        return Promise.resolve();
      },
    },
  };
  vm.runInNewContext(fs.readFileSync(V25_CREDITS_PATH, 'utf8'), {
    window: win,
    URL,
    module: { exports: {} },
  }, { filename: V25_CREDITS_PATH });

  const mod = win.RogV25Credits;
  assert.ok(mod && typeof mod.mountCredits === 'function');

  const listeners = new Map();
  const container = {
    innerHTML: '',
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    },
  };

  const mounted = mod.mountCredits(container, (_k, fb) => fb);
  assert.ok(container.innerHTML.includes('<h1'));
  assert.ok(container.innerHTML.includes('<h2'));
  assert.ok(!container.innerHTML.includes('<h3'));
  assert.ok(listeners.has('click'));

  let prevented = false;
  listeners.get('click')({
    target: { tagName: 'A', getAttribute: () => 'https://missioncenter.io' },
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(opened, ['https://missioncenter.io']);

  let blockedPrevented = false;
  listeners.get('click')({
    target: { tagName: 'A', getAttribute: () => 'javascript:alert(1)' },
    preventDefault() {
      blockedPrevented = true;
    },
  });
  assert.equal(blockedPrevented, true);
  assert.equal(opened.length, 1);

  mounted.destroy();
  assert.equal(listeners.has('click'), false);
});
