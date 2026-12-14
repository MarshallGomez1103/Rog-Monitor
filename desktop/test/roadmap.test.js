'use strict';
// N-C-02 / N-C-03: el roadmap vive en dos sitios (docs/roadmap.md y desktop/renderer/roadmap.js).
// Este test los obliga a coincidir en estados (hecho / parcial / futuro / pendiente), a mencionar v22,
// a no prometer de más (overlay y benchmarks PARCIALES, helper único PARCIAL; Guardian 2.0 fuera del roadmap) y a que
// cada texto del roadmap de la app exista de verdad en los 8 idiomas (no solo "tiene 8 claves").
// roadmap.js es un script clásico (sin exports): se evalúa en un vm con window/document mínimos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const JS_SRC = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'roadmap.js'), 'utf8');
const MD_SRC = fs.readFileSync(path.join(ROOT, 'docs', 'roadmap.md'), 'utf8');
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

// ---------- carga de roadmap.js ----------
const registered = {};
const sandbox = {
  console,
  __lang: 'es',
  window: {
    i18n: {
      register(map) { Object.assign(registered, map); },
      get() { return sandbox.__lang; },
      onChange() {},
    },
  },
  document: { getElementById() { return null; }, addEventListener() {} },
};
vm.createContext(sandbox);
vm.runInContext(JS_SRC, sandbox);
const { ROADMAP_CURRENT, ROADMAP_DONE, ROADMAP_TODO } = vm.runInContext(
  '({ ROADMAP_CURRENT, ROADMAP_DONE, ROADMAP_TODO })', sandbox);

// ---------- (1) 8 idiomas reales ----------
// Nombres propios / siglas que pueden coincidir con el inglés.
const SAME_AS_EN_OK = new Set(['AMD', 'Roadmap', 'OpenRGB', 'RGB completo']);
const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v) && ('es' in v || 'en' in v);

function walkMaps(node, where, out) {
  if (Array.isArray(node)) { node.forEach((n, i) => walkMaps(n, `${where}[${i}]`, out)); return out; }
  if (isMap(node)) { out.push({ where, map: node }); return out; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) walkMaps(v, `${where}.${k}`, out);
  }
  return out;
}

const ALL_MAPS = [
  ...walkMaps(ROADMAP_CURRENT, 'CURRENT', []),
  ...walkMaps(ROADMAP_DONE, 'DONE', []),
  ...walkMaps(ROADMAP_TODO, 'TODO', []),
  ...Object.entries(registered).map(([k, map]) => ({ where: `register.${k}`, map })),
];

test('hay textos que revisar (el recorrido no es vacío)', () => {
  assert.ok(ALL_MAPS.length > 200, `solo ${ALL_MAPS.length} mapas de texto`);
});

test('ningún campo traducible del roadmap es un string suelto (todo es mapa de 8 idiomas)', () => {
  const bad = [];
  const need = (obj, keys, where) => {
    for (const k of keys) if (obj[k] != null && typeof obj[k] === 'string') bad.push(`${where}.${k}`);
  };
  need(ROADMAP_CURRENT, ['label'], 'CURRENT');
  ROADMAP_CURRENT.features.forEach((f, i) => { if (typeof f === 'string') bad.push(`CURRENT.features[${i}]`); });
  ROADMAP_DONE.forEach((d, i) => {
    need(d, ['title'], `DONE[${i}]`);
    (d.points || []).forEach((p, j) => { if (typeof p === 'string') bad.push(`DONE[${i}].points[${j}]`); });
  });
  ROADMAP_TODO.forEach((ph, i) => {
    need(ph, ['phase', 'note'], `TODO[${i}]`);
    (ph.items || []).forEach((it, j) => {
      need(it, ['title'], `TODO[${i}].items[${j}]`);
      (it.points || []).forEach((p, k) => { if (typeof p === 'string') bad.push(`TODO[${i}].items[${j}].points[${k}]`); });
    });
  });
  assert.deepStrictEqual(bad, []);
});

test('cada texto tiene exactamente es,en,fr,it,pt,zh,ja,ko y ninguno vacío', () => {
  const bad = [];
  for (const { where, map } of ALL_MAPS) {
    const keys = Object.keys(map).sort();
    if (keys.join() !== [...LANGS].sort().join()) bad.push(`${where}: claves ${keys.join('/')}`);
    for (const l of LANGS) {
      if (typeof map[l] !== 'string' || !map[l].trim()) bad.push(`${where}.${l}: vacío`);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('las traducciones son reales: distintas del inglés (salvo nombres propios) y con el alfabeto correcto', () => {
  const bad = [];
  const HAN = /[一-鿿]/;
  const KANA = /[぀-ヿ]/;
  const HANGUL = /[가-힯]/;
  for (const { where, map } of ALL_MAPS) {
    const en = map.en;
    for (const l of ['es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
      if (map[l] === en && !SAME_AS_EN_OK.has(en)) bad.push(`${where}.${l}: igual al inglés «${en.slice(0, 40)}»`);
    }
    if (!HAN.test(map.zh) && !SAME_AS_EN_OK.has(en)) bad.push(`${where}.zh: sin caracteres chinos`);
    if (!KANA.test(map.ja) && !HAN.test(map.ja) && !SAME_AS_EN_OK.has(en)) bad.push(`${where}.ja: sin kana/kanji`);
    if (!HANGUL.test(map.ko) && !SAME_AS_EN_OK.has(en)) bad.push(`${where}.ko: sin hangul`);
    // Una traducción tampoco puede ser el texto español pegado (salvo coincidencias legítimas cortas).
    for (const l of ['fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
      if (map[l] === map.es && map.es.length > 25) bad.push(`${where}.${l}: igual al español`);
    }
  }
  assert.deepStrictEqual(bad, []);
});

test('las etiquetas estáticas registradas (título, HECHO, POR HACER, Cerrar) existen en los 8 idiomas', () => {
  for (const k of ['roadmap.title', 'roadmap.done', 'roadmap.todo', 'roadmap.current', 'common.close']) {
    assert.ok(registered[k], `falta ${k}`);
    for (const l of LANGS) assert.ok(registered[k][l] && registered[k][l].trim(), `${k}.${l}`);
  }
});

test('el modal renderiza en cada idioma con el texto de ese idioma (no cae a español/inglés)', () => {
  const esc = (s) => vm.runInContext('_escHtml', sandbox)(s);
  const build = vm.runInContext('_buildRoadmapContent', sandbox);
  const pillMaps = [ROADMAP_CURRENT.label];
  const titleMaps = [
    ...ROADMAP_DONE.map((d) => d.title),
    ...ROADMAP_TODO.flatMap((ph) => [ph.phase, ph.note, ...ph.items.map((i) => i.title)]),
  ];
  const pointMaps = [
    ...ROADMAP_CURRENT.features,
    ...ROADMAP_DONE.flatMap((d) => d.points),
    ...ROADMAP_TODO.flatMap((ph) => ph.items.flatMap((i) => i.points)),
  ];
  for (const lang of LANGS) {
    sandbox.__lang = lang;
    const html = build();
    for (const m of [...pillMaps, ...titleMaps, ...pointMaps]) {
      assert.ok(html.includes(esc(m[lang])), `${lang}: no aparece «${m[lang].slice(0, 50)}»`);
    }
  }
  sandbox.__lang = 'es';
});

test('_loc cae a es, luego a en, si el idioma activo no existe', () => {
  const loc = vm.runInContext('_loc', sandbox);
  sandbox.__lang = 'xx';
  assert.strictEqual(loc({ es: 'hola', en: 'hi' }), 'hola');
  assert.strictEqual(loc({ en: 'hi' }), 'hi');
  sandbox.__lang = 'es';
});

// ---------- (3) versiones ----------
test('la cabecera y la versión actual no están viejas; v22 aparece en la app y en el .md', () => {
  assert.match(JS_SRC.split('\n')[0], /Roadmap \(v22\)/);
  assert.strictEqual(ROADMAP_CURRENT.version, undefined, 'el pill no lleva versión (solo Ayuda > Acerca de)');
  assert.ok(ROADMAP_DONE.some((d) => /^v22\./.test(d.version)), 'falta la entrada v22 en HECHO');
  assert.match(MD_SRC, /^## Done — v22\.0\.0/m);
  assert.doesNotMatch(MD_SRC, /^## In progress/m, 'v22 ya está publicada');
  const major = VERSION.split('.')[0];
  assert.match(MD_SRC, new RegExp(`^## Current \\(done\\) — through v${major}\\b`, 'm'));
  // La entrada v22 es la última de HECHO y las fechas no retroceden.
  assert.strictEqual(ROADMAP_DONE[ROADMAP_DONE.length - 1].version, `v${VERSION}`, 'la última entrada del historial es la versión de VERSION');
  const dates = Array.from(ROADMAP_DONE, (d) => d.date);
  assert.deepStrictEqual([...dates].sort(), dates);
});

// ---------- (2) correspondencia semántica .md <-> .js ----------
function parseMd(src) {
  const bullets = [];
  let section = '';
  let cur = null;
  for (const line of src.split('\n')) {
    const h = /^## (.*)/.exec(line);
    if (h) { section = h[1]; cur = null; continue; }
    const b = /^\* \[( |x|~)\] (.*)/.exec(line);
    if (b) { cur = { mark: b[1], text: b[2], section }; bullets.push(cur); continue; }
    if (cur && /^ {2,}\S/.test(line)) { cur.text += ' ' + line.trim(); continue; }
    if (!line.trim() || /^\* /.test(line) || /^#/.test(line)) cur = null;
  }
  return bullets;
}
const MD = parseMd(MD_SRC);

function mdState(b) {
  if (b.mark === 'x') return 'done';
  if (b.mark === '~') return 'partial';
  return /\*future\b/i.test(b.text) ? 'future' : 'todo';
}

// Estado de un ítem de POR HACER en la app: lo dice su primer punto «Status: …».
const STATUS_RE = { partial: /^Status: PARTIAL/, future: /^Status: FUTURE/ };
function jsTodoState(item) {
  const first = item.points[0].en;
  if (STATUS_RE.partial.test(first)) return 'partial';
  if (STATUS_RE.future.test(first)) return 'future';
  return 'todo';
}
const TODO_ITEMS = ROADMAP_TODO.flatMap((ph) => ph.items.map((it) => ({ ...it, phaseEn: ph.phase.en })));
const findTodo = (re) => TODO_ITEMS.filter((it) => re.test(it.title.en));

const V22 = ROADMAP_DONE.find((d) => /^v22\./.test(d.version));
const doneTexts = (entry) => (entry ? entry.points.map((p) => p.en) : []);
const ALL_DONE_EN = [
  ...ROADMAP_CURRENT.features.map((f) => f.en),
  ...ROADMAP_DONE.flatMap((d) => d.points.map((p) => p.en)),
];

// Ítems de POR HACER (las dos fuentes deben coincidir en estado y en fase P1/P2/P3).
const TODO_MAP = [
  { id: 'overlay', state: 'partial', phase: 'P1', md: /Customizable overlay/, js: /^Customizable overlay$/ },
  { id: 'benchmarks', state: 'partial', phase: 'P1', md: /Serious benchmarks/, js: /^Serious benchmarks/ },
  { id: 'helper', state: 'partial', phase: 'P1', md: /\*\*Single privileged helper\*\*/, js: /^Single privileged helper$/ },
  { id: 'amd', state: 'partial', phase: 'P2', md: /\*\*AMD\*\*/, js: /^AMD$/ },
  { id: 'flatpak', state: 'partial', phase: 'P2', md: /Packaging — Flatpak/, js: /Flatpak/ },
  { id: 'disk-depth', state: 'partial', phase: 'P2', md: /\*\*Disk depth\*\*/, js: /^Disk depth/ },
  { id: 'provenance', state: 'partial', phase: 'P2', md: /System provenance/, js: /provenance/i },
  { id: 'drivers', state: 'partial', phase: 'P2', md: /\*\*Driver manager\*\*/, js: /^Driver manager$/ },
  { id: 'layout', state: 'todo', phase: 'P2', md: /Smarter, space-aware layout/, js: /space/i },
  { id: 'rgb', state: 'partial', phase: 'P2', md: /\*\*Full RGB\*\*/, js: /^Full RGB$/ },
  { id: 'history', state: 'partial', phase: 'P3', md: /\*\*Persistent history\*\*/, js: /^Persistent history/ },
  { id: 'crowd', state: 'todo', phase: 'P3', md: /Crowdsourced device profiles/, js: /^Crowdsourced/ },
  { id: 'plasma', state: 'partial', phase: 'P3', md: /\*\*Plasma widget\*\*/, js: /^Plasma widget/ },
  { id: 'windows', state: 'todo', phase: 'P3', md: /\*\*Windows app\*\*/, js: /^Windows app$/ },
  { id: 'macos', state: 'partial', phase: 'P3', md: /\*\*macOS\*\*/, js: /^macOS support$/ },
];

test('los perfiles por juego / app ya no están en el roadmap', () => {
  assert.strictEqual(findTodo(/Per-game/).length, 0);
  assert.strictEqual(MD.filter((b) => /Per-game/.test(b.text)).length, 0);
});

for (const it of TODO_MAP) {
  test(`pendiente «${it.id}»: ${it.state} y en ${it.phase} en el .md y en la app`, () => {
    const md = MD.filter((b) => it.md.test(b.text));
    assert.strictEqual(md.length, 1, `el .md debe tener exactamente 1 viñeta (hay ${md.length})`);
    assert.strictEqual(mdState(md[0]), it.state, `.md: «${md[0].text.slice(0, 60)}»`);
    assert.ok(md[0].section.startsWith(it.phase), `.md: fase ${md[0].section}`);
    const js = findTodo(it.js);
    assert.strictEqual(js.length, 1, `la app debe tener exactamente 1 ítem (hay ${js.length})`);
    assert.strictEqual(jsTodoState(js[0]), it.state, `app: ${js[0].title.en}`);
    assert.ok(js[0].phaseEn.startsWith(it.phase), `app: fase ${js[0].phaseEn}`);
  });
}

test('PARCIAL/FUTURO se dicen en los 8 idiomas en la primera línea de cada ítem con estado', () => {
  const MARK = {
    partial: { es: 'PARCIAL', en: 'PARTIAL', fr: 'PARTIEL', it: 'PARZIALE', pt: 'PARCIAL', zh: '部分', ja: '一部', ko: '부분' },
    future: { es: 'FUTURO', en: 'FUTURE', fr: 'FUTUR', it: 'FUTURO', pt: 'FUTURO', zh: '未来', ja: '将来', ko: '향후' },
  };
  for (const it of TODO_MAP.filter((m) => m.state !== 'todo')) {
    const item = findTodo(it.js)[0];
    for (const l of LANGS) {
      const first = item.points[0][l];
      assert.ok(first.includes(MARK[it.state][l]), `${it.id}.${l}: falta «${MARK[it.state][l]}» en «${first.slice(0, 50)}»`);
      const other = it.state === 'partial' ? 'future' : 'partial';
      assert.ok(!first.includes(MARK[other][l]) || l === 'es' || l === 'pt', `${it.id}.${l}: mezcla estados`);
    }
    // Guardian/helper siguen diciendo qué existe ya (v21); overlay/benchmarks, qué falta.
    assert.match(item.points[0].en, /done|Done|already|Already/i);
  }
});

test('Guardian 2.0 is off the roadmap (owner decision) and the single helper says what was done in v21 in both documents', () => {
  const helper = MD.find((x) => /\*\*Single privileged helper\*\*/.test(x.text));
  assert.ok(helper && helper.mark === '~' && /Done \(v21\)/.test(helper.text) && /polkit/.test(helper.text));
  assert.deepStrictEqual(MD.filter((x) => /\*\*Guardian 2\.0\*\*/.test(x.text)), []);
  assert.strictEqual(findTodo(/Guardian/).length, 0);
  assert.match(findTodo(/^Single privileged helper$/)[0].points[0].en, /^Status: PARTIAL — done \(v21\)/);
  // Lo hecho en v21 ya no se vende como «Guardián 2.0» en el historial.
  const vendido = ALL_DONE_EN.filter((t) => /Guardian 2\.0|Gardien 2\.0/.test(t));
  assert.deepStrictEqual(vendido, []);
  for (const d of ROADMAP_DONE) {
    for (const p of d.points) for (const l of LANGS) assert.ok(!/2\.0/.test(p[l]) || !/(Guardi|Gardien|守护|ガーディアン|가디언)/.test(p[l]), `DONE ${d.version}.${l}`);
  }
});

test('overlay y benchmarks siguen PARCIALES con su lista de lo que falta; el path tracing está hecho sin prometer RTX', () => {
  const ov = MD.find((b) => /Customizable overlay/.test(b.text));
  const bm = MD.find((b) => /Serious benchmarks/.test(b.text));
  assert.strictEqual(ov.mark, '~');
  assert.strictEqual(bm.mark, '~');
  assert.match(ov.text, /\*partial\*/);
  assert.match(bm.text, /\*partial\*/);
  // done: skins, order, preview, offset, the new metrics and dragging; missing: KDE Wayland
  assert.match(ov.text, /Done:[^]*3 skins[^]*row order[^]*live preview[^]*Missing:/);
  assert.match(ov.text, /Done:[^]*disk read\/write and battery[^]*Missing:/);
  assert.ok(!/Missing:[^]*CPU-usage/.test(ov.text), 'CPU usage already exists: it cannot stay under "Missing"');
  assert.match(ov.text, /Done \(unreleased\):[^]*dragging[^]*Missing:/);
  assert.ok(!/Missing:[^]*drag/.test(ov.text), 'dragging is done: it cannot stay under "Missing"');
  assert.match(ov.text, /Missing:[^]*KDE Wayland/);
  // Path tracing: hecho (sin publicar) y sin asumir RTX; lo que falta es probarlo en GPU reales y el camino RT opcional.
  assert.match(bm.text, /Done \(unreleased\):[^]*path tracing[^]*without RT cores[^]*Missing:/);
  assert.match(bm.text, /Missing:[^]*real NVIDIA, AMD and Intel GPUs[^]*RT-core path[^]*do \*\*not\*\* assume RTX/);
  const jsOv = findTodo(/^Customizable overlay$/)[0].points[0];
  assert.match(jsOv.en, /done:[^]*3 skins[^]*row order[^]*live preview[^]*Missing:/);
  assert.ok(!/Missing:[^]*CPU usage/i.test(jsOv.en), 'app: CPU usage already exists');
  assert.match(jsOv.en, /dragging[^]*Missing:/);
  assert.ok(!/Missing:[^]*drag/.test(jsOv.en), 'app: dragging is done');
  assert.match(jsOv.en, /Missing:[^]*KDE Wayland/);
  for (const l of LANGS) assert.ok(/KDE Wayland/.test(jsOv[l]), `overlay.${l}: KDE Wayland`);
  const jsBm = findTodo(/^Serious benchmarks/)[0];
  assert.match(jsBm.points[0].en, /Done \(unreleased\):[^]*path tracing in Vulkan[^]*without RT cores[^]*Missing:/);
  for (const l of LANGS) assert.match(jsBm.points[0][l], /Vulkan/, `benchmarks.${l}: Vulkan`);
  assert.ok(jsBm.points.some((p) => /real GPUs/.test(p.en)), 'falta probarlo en GPU reales');
  assert.ok(jsBm.points.some((p) => /RT-core path[^]*do NOT assume RTX/.test(p.en)), 'camino RT opcional, sin asumir RTX');
  // Nunca en la sección de lo hecho, ni en el .md fuera de benchmarks.
  assert.deepStrictEqual(ALL_DONE_EN.filter((t) => /Path Tracing/i.test(t)), []);
  assert.deepStrictEqual(MD.filter((b) => /Path Tracing/.test(b.text) && b !== bm), []);
  assert.ok(!/Path Tracing/i.test(MD_SRC.split('## P1')[0]), 'Path Tracing no se menciona en lo hecho/v22 del .md');
});

test('alineaciones puntuales: profundidad de disco y métricas de CPU del overlay en ambos documentos', () => {
  const d = MD.find((b) => /\*\*Disk depth\*\*/.test(b.text)).text;
  assert.match(d, /SMART self-tests/);
  assert.match(d, /predictive/i);
  assert.match(d, /temperature\s+history/i);
  const djs = findTodo(/^Disk depth/)[0].points.map((p) => p.en).join(' ');
  assert.match(djs, /SMART self-tests/);
  assert.match(djs, /predictive/i);
  assert.match(djs, /temperature history/i);
});

// CoolerControl-level fans: covered by the v22 fan control -> under "done".
test('CoolerControl-level fans: DONE in both and out of TO DO', () => {
  const b = MD.filter((x) => /CoolerControl-level fans/.test(x.text));
  assert.strictEqual(b.length, 1);
  assert.ok(b[0].mark === 'x' && /^Current/.test(b[0].section), '.md: must be [x] under Current');
  assert.strictEqual(findTodo(/CoolerControl/).length, 0, 'the app does not list it as pending');
  const f = ROADMAP_CURRENT.features.filter((t) => /CoolerControl/.test(t.en));
  assert.strictEqual(f.length, 1);
  for (const l of LANGS) assert.ok(f[0][l].includes('88 °C'), `coolercontrol.${l}`);
});

// Batería: el límite de carga ya está hecho (battery.js, commands.js) -> en «hecho», no en «por hacer».
test('batería: límite de carga HECHO en ambos y fuera de POR HACER', () => {
  const b = MD.filter((x) => /charge-limit|charge limit/i.test(x.text));
  assert.ok(b.length >= 1);
  assert.ok(b.every((x) => x.mark === 'x' && /^Current/.test(x.section)), '.md: must be [x] under Current');
  assert.deepStrictEqual(MD.filter((x) => /^P[123]/.test(x.section) && /Battery/.test(x.text)), []);
  assert.strictEqual(findTodo(/Batter/i).length, 0, 'la app no lo lista como pendiente');
  const txt = ALL_DONE_EN.filter((t) => /charge limit/i.test(t));
  assert.ok(txt.length >= 1, 'la app lo lista como hecho');
  // Y de verdad existe en el código.
  assert.match(fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'battery.js'), 'utf8'), /battery\.limit/);
  assert.match(fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'commands.js'), 'utf8'), /battery-limit/);
  for (const t of ROADMAP_CURRENT.features.concat(ROADMAP_DONE.flatMap((d) => d.points))) {
    if (/charge limit/i.test(t.en)) for (const l of LANGS) assert.ok(t[l].trim(), `charge limit.${l}`);
  }
});

// Lo hecho en v22: cada hecho está en el .md ([x], sección v22) y en la entrada v22 de la app,
// y su traducción conserva los datos que no se traducen (cifras, nombres de archivo).
const V22_MAP = [
  { id: 'metrics-cpu', md: /usage %/, js: /Usage % on the CPU card/, tokens: ['0-100'] },
  { id: 'fans-stuck', md: /stay stuck high/, js: /stayed stuck high/, tokens: [] },
  { id: 'alerts-iops', md: /disk-full alerts/, js: /disk-full alerts/, tokens: [] },
  { id: 'chart-editor', md: /chart editor/i, js: /chart editor/i, tokens: [] },
  { id: 'no-data', md: /NO DATA/, js: /NO DATA/, tokens: ['6'] },
  { id: 'bench-undo', md: /Undo/, js: /Undo/, tokens: [] },
  { id: 'proc-tables', md: /aria-sort/, js: /aria-sort/, tokens: ['aria-sort'] },
  { id: 'fans-reactive', md: /Reactive fans/, js: /Reactive fans/, tokens: ['50 °C', '3000', 'PL1/PL2', 'install-system.sh'] },
  { id: 'robustness', md: /failing reader/, js: /failing reader/, tokens: ['null'] },
  { id: 'battery-uah', md: /µAh/, js: /µAh/, tokens: ['µAh', 'Wh'] },
  { id: 'coverage-ci', md: /coverage/i, js: /coverage/i, tokens: ['80', '90', '95'] },
  { id: 'electron', md: /Electron 44/, js: /Electron 44/, tokens: ['Electron 44'] },
  { id: 'atomic-tui', md: /atomic config writes/, js: /atomic/, tokens: ['TUI'] },
];

for (const it of V22_MAP) {
  test(`v22 hecho «${it.id}» figura [x] en el .md y en la entrada v22 de la app, en 8 idiomas`, () => {
    const mdHits = MD.filter((b) => /^Done — v22/.test(b.section) && it.md.test(b.text));
    assert.ok(mdHits.length >= 1, '.md: falta en la sección v22');
    assert.ok(mdHits.every((b) => b.mark === 'x'), '.md: debe estar [x]');
    const jsHits = V22 ? V22.points.filter((p) => it.js.test(p.en)) : [];
    assert.ok(jsHits.length >= 1, 'app: falta en la entrada v22');
    for (const p of jsHits) {
      for (const l of LANGS) {
        for (const tok of it.tokens) assert.ok(p[l].includes(tok), `app.${l}: falta «${tok}» en «${p[l].slice(0, 60)}»`);
      }
    }
  });
}

test('lo parcial/pendiente de v22 no se cuela como hecho: nada de Guardian real, helper, Path Tracing ni overlay completo en v22', () => {
  const v22en = doneTexts(V22).join(' ');
  assert.ok(!/Guardian 2\.0|polkit|Path Tracing|themes\/skins/i.test(v22en));
  const mdV22 = MD.filter((b) => /^Done — v22/.test(b.section)).map((b) => b.text).join(' ');
  assert.ok(!/Guardian 2\.0|polkit|Path Tracing|themes\/skins/i.test(mdV22));
});

test('full RGB: PARTIAL with what is done (zones/rainbow) and what is missing; Redragon still BLOCKED', () => {
  const md = MD.find((b) => /\*\*Full RGB\*\*/.test(b.text));
  assert.strictEqual(md.mark, '~');
  assert.match(md.text, /\*partial\*/);
  assert.match(md.text, /Done[^]*zones[^]*rainbow/i);
  assert.match(md.text, /Missing:[^]*real 4-zone hardware[^]*OpenRGB[^]*AniMe Matrix/);
  assert.match(md.text, /Redragon\*\* stays BLOCKED/);
  const js = findTodo(/^Full RGB$/)[0];
  assert.match(js.points[0].en, /^Status: PARTIAL — done:[^]*zones[^]*rainbow[^]*Missing:[^]*real 4-zone keyboard/);
  for (const l of LANGS) assert.ok(/--zone/.test(js.points[0][l]), `rgb.${l}: --zone`);
  assert.match(js.points[1].en, /^Redragon BLOCKED/);
});

test('Flatpak and Plasma widget: PARTIAL, they say what is missing and what is done exists in the repo', () => {
  const fp = MD.find((b) => /Packaging — Flatpak/.test(b.text));
  assert.strictEqual(fp.mark, '~');
  assert.match(fp.text, /\*partial\*/);
  assert.match(fp.text, /Done:[^]*real `flatpak-builder` build[^]*host bridge[^]*Missing:[^]*ASUS hardware/);
  const pl = MD.find((b) => /\*\*Plasma widget\*\*/.test(b.text));
  assert.strictEqual(pl.mark, '~');
  assert.match(pl.text, /Missing:[^]*real Plasma session[^]*OEM/);
  const jsFp = findTodo(/Flatpak/)[0].points[0].en;
  assert.match(jsFp, /done:[^]*real flatpak-builder build[^]*host bridge[^]*Missing:[^]*ASUS/);
  assert.doesNotMatch(jsFp, /not wired/);
  const jsPl = findTodo(/^Plasma widget/)[0].points[0].en;
  assert.match(jsPl, /Missing:[^]*real Plasma session/);
  for (const rel of ['packaging/flatpak/io.github.marshallgomez1103.RogMonitor.json', 'docs/FLATPAK.md',
    '.github/workflows/flatpak.yml', 'packaging/flatpak/smoke.sh', 'desktop/flatpak-host.js', 'src/rog_monitor/flatpak_host.py',
    'packaging/plasma/metadata.json', 'packaging/plasma/contents/ui/main.qml', 'desktop/renderer/modal-focus.js']) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
  }
});

test('P2 says it is mostly done and P3 says it is next, in both documents and in the 8 languages', () => {
  assert.match(MD_SRC.split('## P2')[1].split('\n* ')[0], /Mostly done/);
  assert.match(MD_SRC.split('## P3')[1].split('\n* ')[0], /Next up/);
  const p2 = ROADMAP_TODO.find((ph) => ph.phase.en.startsWith('P2'));
  const p3 = ROADMAP_TODO.find((ph) => ph.phase.en.startsWith('P3'));
  assert.match(p2.note.en, /^Mostly done/);
  assert.match(p3.note.en, /^Next up/);
  for (const l of LANGS) assert.ok(p2.note[l] && p3.note[l], l);
});
