'use strict';
// Plasmoide de packaging/plasma: su lógica pura (contents/ui/logic.js) se evalúa en un vm,
// como roadmap.js. Sin Plasma aquí: lo que depende de QML se comprueba de forma estática
// (imports, motor executable, comando por defecto, colores solo del tema).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const PKG = path.join(ROOT, 'packaging', 'plasma');
const read = (...p) => fs.readFileSync(path.join(PKG, ...p), 'utf8');
const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

const ctx = {};
vm.createContext(ctx);
vm.runInContext(read('contents', 'ui', 'logic.js'), ctx);
const L = ctx;
const SUMMARY = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'summary-v1.json'), 'utf8'));

test('cada texto del plasmoide está en los 8 idiomas, sin vacíos', () => {
  assert.deepStrictEqual(Array.from(L.LANGS), LANGS);
  const bad = [];
  for (const [key, map] of Object.entries(L.STRINGS)) {
    if (Object.keys(map).sort().join() !== [...LANGS].sort().join()) bad.push(`${key}: claves`);
    for (const l of LANGS) if (typeof map[l] !== 'string' || !map[l].trim()) bad.push(`${key}.${l}`);
  }
  assert.deepStrictEqual(bad, []);
});

test('las traducciones son reales (distintas del inglés salvo siglas y nombres de perfil de la app)', () => {
  const SAME_OK = new Set(['cpu', 'gpu', 'profile_balanced', 'profile_performance', 'settings_general']);
  const bad = [];
  for (const [key, map] of Object.entries(L.STRINGS)) {
    if (SAME_OK.has(key)) continue;
    for (const l of LANGS.filter((x) => x !== 'en')) if (map[l] === map.en) bad.push(`${key}.${l}`);
    if (!/[一-鿿]/.test(map.zh)) bad.push(`${key}.zh`);
    if (!/[぀-ヿ一-鿿]/.test(map.ja)) bad.push(`${key}.ja`);
    if (!/[가-힯]/.test(map.ko)) bad.push(`${key}.ko`);
  }
  assert.deepStrictEqual(bad, []);
});

test('los nombres de perfil son los mismos que usa la app (desktop/renderer/i18n.js)', () => {
  const i18n = fs.readFileSync(path.join(ROOT, 'desktop', 'renderer', 'i18n.js'), 'utf8');
  for (const [appKey, key] of [['profile.power_saver', 'profile_power_saver'], ['profile.balanced', 'profile_balanced'], ['profile.performance', 'profile_performance']]) {
    const line = i18n.split('\n').find((l) => l.includes(`'${appKey}':`));
    assert.ok(line, appKey);
    for (const l of LANGS) assert.ok(line.includes(`${l}: '${L.STRINGS[key][l]}'`), `${key}.${l}`);
  }
});

test('langOf: locale de Qt -> idioma soportado, en por defecto', () => {
  assert.strictEqual(L.langOf('es_CO'), 'es');
  assert.strictEqual(L.langOf('pt-BR'), 'pt');
  assert.strictEqual(L.langOf('zh_CN.UTF-8'), 'zh');
  assert.strictEqual(L.langOf('de_DE'), 'en');
  assert.strictEqual(L.langOf(''), 'en');
  assert.strictEqual(L.langOf(undefined), 'en');
});

test('tr: idioma, respaldo inglés, clave desconocida y variables', () => {
  assert.strictEqual(L.tr('usage', 'fr'), 'Utilisation');
  assert.strictEqual(L.tr('usage', 'xx'), 'Usage');
  assert.strictEqual(L.tr('nope', 'es'), 'nope');
  assert.strictEqual(L.tr('stale', 'en', { s: 12 }), 'Data from 12 s ago');
});

test('parseSummary acepta la salida grabada del backend y rechaza basura', () => {
  const s = L.parseSummary(JSON.stringify(SUMMARY) + '\n');
  assert.strictEqual(s.cpu.temp, 62);
  assert.strictEqual(s.gpu.name, 'NVIDIA GeForce RTX 4060 Laptop GPU');
  for (const bad of ['', 'not json', 'null', '[]', '{"schema":2}', JSON.stringify({ ...SUMMARY, schema: undefined })]) {
    assert.strictEqual(L.parseSummary(bad), null, bad);
  }
  const partial = L.parseSummary('{"schema":1,"cpu":null}');
  assert.deepStrictEqual([typeof partial.cpu, typeof partial.gpu], ['object', 'object']);
});

test('formatos: sin dato es «—», nunca un 0 falso; porcentajes acotados', () => {
  assert.strictEqual(L.fmtTemp(61.6), '62°');
  assert.strictEqual(L.fmtTemp(null), '—');
  assert.strictEqual(L.fmtTemp(NaN), '—');
  assert.strictEqual(L.fmtPct(3.4), '3%');
  assert.strictEqual(L.fmtPct(140), '100%');
  assert.strictEqual(L.fmtPct(-2), '0%');
  assert.strictEqual(L.fmtPct(undefined), '—');
});

test('color solo en umbrales y siempre con texto: hot -> ámbar, crit -> rojo, resto neutro', () => {
  assert.strictEqual(L.levelRole('crit'), 'negative');
  assert.strictEqual(L.levelRole('hot'), 'neutral');
  for (const lv of ['ok', 'na', undefined, 'x']) assert.strictEqual(L.levelRole(lv), 'normal');
  assert.strictEqual(L.levelText('crit', 'es'), 'crítico');
  assert.strictEqual(L.levelText('hot', 'en'), 'hot');
  assert.strictEqual(L.levelText('ok', 'en'), '');
  assert.strictEqual(L.worstLevel('ok', 'crit'), 'crit');
  assert.strictEqual(L.worstLevel('hot', 'ok'), 'hot');
  assert.strictEqual(L.worstLevel(undefined, undefined), 'na');
});

test('perfil, datos viejos, línea compacta y tooltip', () => {
  assert.strictEqual(L.profileLabel('power-saver', 'es'), 'AHORRO');
  assert.strictEqual(L.profileLabel('custom', 'es'), 'custom');
  assert.strictEqual(L.profileLabel(null, 'es'), '—');
  assert.strictEqual(L.isStale(0, 99999, 5), false);
  assert.strictEqual(L.isStale(1000, 1000 + 15000, 5), false);
  assert.strictEqual(L.isStale(1000, 1000 + 15001, 5), true);
  assert.strictEqual(L.isStale(1000, 1000 + 6001, 1), true, 'intervalo mínimo 2 s');
  const s = L.parseSummary(JSON.stringify(SUMMARY));
  assert.strictEqual(L.compactLine(s), '62° 51°');
  assert.strictEqual(L.compactLine(L.parseSummary('{"schema":1,"cpu":{"temp":40}}')), '40°');
  assert.strictEqual(L.compactLine(null), '—');
  assert.strictEqual(L.tooltipText(s, 'en'), 'CPU 62° · 3%\nGPU 51° · 2%\nProfile PERFORMANCE');
  const hot = L.parseSummary(JSON.stringify({ ...SUMMARY, gpu: {}, cpu: { temp: 93, usage: 80, level: 'crit' } }));
  assert.strictEqual(L.tooltipText(hot, 'es'), 'CPU 93° · 80% (crítico)\nPerfil PERFORMANCE');
  assert.strictEqual(L.tooltipText(null, 'ja'), 'データなし');
});

test('paquete: metadata.json de Plasma 6 válido y coherente', () => {
  const meta = JSON.parse(read('metadata.json'));
  assert.strictEqual(meta.KPackageStructure, 'Plasma/Applet');
  assert.strictEqual(meta['X-Plasma-API-Minimum-Version'], '6.0');
  assert.match(meta.KPlugin.Id, /^io\.github\.marshallgomez1103\./);
  assert.strictEqual(meta.KPlugin.License, 'MIT');
  const version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
  assert.strictEqual(meta.KPlugin.Version, version, 'metadata.json sigue a VERSION');
});

test('main.qml: lee --json-summary por el motor executable, importa logic.js y usa solo colores del tema', () => {
  const qml = read('contents', 'ui', 'main.qml');
  assert.match(qml, /import org\.kde\.plasma\.plasma5support as P5Support/);
  assert.match(qml, /engine: "executable"/);
  assert.match(qml, /disconnectSource\(sourceName\)/, 'sin desconectar, la fuente no se vuelve a ejecutar');
  assert.match(qml, /import "logic\.js" as Logic/);
  assert.match(read('contents', 'config', 'main.xml'), /<default>monitor --json-summary<\/default>/);
  for (const f of [['contents', 'ui', 'main.qml'], ['contents', 'ui', 'configGeneral.qml']]) {
    const src = read(...f);
    assert.doesNotMatch(src, /#[0-9a-fA-F]{3,8}\b|Qt\.rgba|Qt\.rgb\(|"(red|orange|yellow|amber)"/, `${f.join('/')}: color fijo`);
    assert.doesNotMatch(src, /radius\s*:/, `${f.join('/')}: sin esquinas redondeadas propias`);
  }
  assert.match(qml, /Kirigami\.Theme\.negativeTextColor/);
  assert.match(qml, /Kirigami\.Theme\.neutralTextColor/);
});
