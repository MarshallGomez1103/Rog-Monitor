'use strict';
// V22-D10: una sola fuente de versión (archivo VERSION). Este test falla si cualquier copia
// (package.json, package-lock.json en sus dos campos, roadmap, CHANGELOG) diverge, y prueba
// scripts/bump-version.mjs sobre un árbol temporal (nunca toca el repo real).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const VERSION = read('VERSION').trim();

let mod;
test.before(async () => { mod = await import(path.join(ROOT, 'scripts', 'bump-version.mjs')); });

const sink = () => { const l = []; return { lines: l, log: (s) => l.push(String(s)), error: (s) => l.push(String(s)) }; };

/** Árbol mínimo con las copias que el script gestiona (y las que solo comprueba). */
function fixture({ version = '1.2.3', lockRoot = version, lockPkg = version, pkg = version } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-ver-'));
  fs.mkdirSync(path.join(dir, 'desktop'));
  fs.writeFileSync(path.join(dir, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(dir, 'desktop', 'package.json'),
    `${JSON.stringify({ name: 'rog-monitor', version: pkg, main: 'main.js' }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'desktop', 'package-lock.json'),
    `${JSON.stringify({ name: 'rog-monitor', version: lockRoot, lockfileVersion: 3, packages: { '': { name: 'rog-monitor', version: lockPkg }, 'node_modules/x': { version: '9.9.9' } } }, null, 2)}\n`);
  return dir;
}
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// ---------------------------------------------------------------- repo real
test('VERSION es semver X.Y.Z', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test('package.json coincide con VERSION', () => {
  assert.equal(JSON.parse(read('desktop/package.json')).version, VERSION);
});

test('package-lock.json coincide con VERSION en la raíz y en packages[""]', () => {
  const lock = JSON.parse(read('desktop/package-lock.json'));
  assert.equal(lock.version, VERSION, 'lock.version');
  assert.equal(lock.packages[''].version, VERSION, 'lock.packages[""].version');
});

test('el comprobador del script no encuentra ninguna copia divergente en el repo', () => {
  assert.deepEqual(mod.checkVersions(ROOT), []);
});

test('el proceso principal lee la versión solo de VERSION (main.js y los módulos desktop/*.js)', () => {
  const files = fs.readdirSync(path.join(ROOT, 'desktop')).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('main.js') && files.includes('backend-bridge.js'));
  for (const f of files) {
    const src = read(`desktop/${f}`);
    assert.ok(!/require\(['"]\.\/package\.json['"]\)\.version/.test(src), `${f} no debe leer la versión de package.json`);
    assert.ok(!/ROG_MONITOR_VERSION/.test(src), `${f}: sin ROG_MONITOR_VERSION`);
  }
});

test('ROADMAP_CURRENT ya no lleva literal de versión (el pill no la muestra)', () => {
  const js = read('desktop/renderer/roadmap.js');
  const cur = js.slice(js.indexOf('const ROADMAP_CURRENT'), js.indexOf('features:'));
  assert.ok(!/version\s*:/.test(cur), 'ROADMAP_CURRENT.version debe desaparecer');
  assert.ok(!/NOTA: mantener esta versión/.test(js));
});

// ---------------------------------------------------------------- comprobador
test('checkVersions detecta package.json, lock raíz y lock packages[""] divergentes', () => {
  for (const [opts, needle] of [
    [{ pkg: '9.9.9' }, 'desktop/package.json'],
    [{ lockRoot: '9.9.9' }, 'package-lock.json (version)'],
    [{ lockPkg: '9.9.9' }, 'package-lock.json (packages[""])'],
  ]) {
    const dir = fixture(opts);
    try {
      const fails = mod.checkVersions(dir);
      assert.equal(fails.length, 1, JSON.stringify(fails));
      assert.ok(fails[0].includes(needle), fails[0]);
      assert.ok(fails[0].includes('9.9.9') && fails[0].includes('1.2.3'));
    } finally { cleanup(dir); }
  }
});

test('checkVersions detecta VERSION inválida y roadmap/CHANGELOG/docs con otra versión', () => {
  const dir = fixture();
  try {
    fs.mkdirSync(path.join(dir, 'desktop', 'renderer'));
    fs.mkdirSync(path.join(dir, 'docs'));
    fs.writeFileSync(path.join(dir, 'desktop', 'renderer', 'roadmap.js'), "x = [{ version: 'v1.2.3' }, { version: 'v1.9.0' }];\n");
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## 1.2.0 — 2026-01-01\n');
    fs.writeFileSync(path.join(dir, 'docs', 'roadmap.md'), '## Current (done) — through v0\n');
    const fails = mod.checkVersions(dir).join('\n');
    assert.match(fails, /roadmap\.js/);
    assert.match(fails, /CHANGELOG\.md/);
    assert.match(fails, /docs\/roadmap\.md/);
    fs.writeFileSync(path.join(dir, 'VERSION'), 'abc\n');
    assert.match(mod.checkVersions(dir).join('\n'), /VERSION.*semver/);
    fs.rmSync(path.join(dir, 'VERSION'));
    assert.match(mod.checkVersions(dir).join('\n'), /VERSION/);
  } finally { cleanup(dir); }
});

// ---------------------------------------------------------------- bump
test('bump escribe VERSION, package.json y package-lock (raíz y packages[""]) conservando el formato', () => {
  const dir = fixture();
  try {
    const out = sink();
    assert.equal(mod.main(['3.4.5', '--root', dir], out), 0);
    assert.equal(fs.readFileSync(path.join(dir, 'VERSION'), 'utf8'), '3.4.5\n');
    const rawPkg = fs.readFileSync(path.join(dir, 'desktop', 'package.json'), 'utf8');
    assert.ok(rawPkg.endsWith('}\n') && rawPkg.includes('\n  "version": "3.4.5"'), 'indentado de 2 espacios y salto final');
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'desktop', 'package-lock.json'), 'utf8'));
    assert.equal(lock.version, '3.4.5');
    assert.equal(lock.packages[''].version, '3.4.5');
    assert.equal(lock.packages['node_modules/x'].version, '9.9.9', 'no toca dependencias');
    assert.deepEqual(mod.checkVersions(dir), []);
    assert.match(out.lines.join('\n'), /CHANGELOG/);
    assert.match(out.lines.join('\n'), /roadmap/i);
  } finally { cleanup(dir); }
});

test('bump respeta el indentado existente (4 espacios) y --dry-run no escribe nada', () => {
  const dir = fixture();
  try {
    const p = path.join(dir, 'desktop', 'package.json');
    fs.writeFileSync(p, JSON.stringify(JSON.parse(fs.readFileSync(p, 'utf8')), null, 4) + '\n');
    const before = fs.readFileSync(p, 'utf8');
    assert.equal(mod.main(['4.0.0', '--root', dir, '--dry-run'], sink()), 0);
    assert.equal(fs.readFileSync(p, 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(dir, 'VERSION'), 'utf8'), '1.2.3\n');
    assert.equal(mod.main(['4.0.0', '--root', dir], sink()), 0);
    assert.ok(fs.readFileSync(p, 'utf8').includes('\n    "version": "4.0.0"'));
  } finally { cleanup(dir); }
});

test('bump cambia solo la línea de versión: arrays en una línea y resto del formato intactos', () => {
  const dir = fixture();
  try {
    const p = path.join(dir, 'desktop', 'package.json');
    const pkgText = '{\n  "name": "rog-monitor",\n  "version": "1.2.3",\n  "build": {\n    "files": ["**/*", "!dist/**"],\n    "version": "no-tocar"\n  }\n}\n';
    fs.writeFileSync(p, pkgText);
    const lp = path.join(dir, 'desktop', 'package-lock.json');
    const lockText = fs.readFileSync(lp, 'utf8');
    assert.equal(mod.main(['1.2.4', '--root', dir], sink()), 0);
    assert.equal(fs.readFileSync(p, 'utf8'), pkgText.replace('"version": "1.2.3"', '"version": "1.2.4"'));
    const after = fs.readFileSync(lp, 'utf8');
    assert.equal(after, lockText.replace(/"version": "1\.2\.3"/g, '"version": "1.2.4"'));
    assert.equal((after.match(/1\.2\.4/g) || []).length, 2);
  } finally { cleanup(dir); }
});

test('bump falla sin tocar nada si un package*.json no tiene clave "version" o falta', () => {
  const dir = fixture();
  try {
    fs.writeFileSync(path.join(dir, 'desktop', 'package.json'), '{ "name": "rog-monitor" }\n');
    const out = sink();
    assert.equal(mod.main(['2.0.0', '--root', dir], out), 1);
    assert.match(out.lines.join('\n'), /package\.json/);
    assert.equal(fs.readFileSync(path.join(dir, 'VERSION'), 'utf8'), '1.2.3\n', 'no deja VERSION a medias');
    fs.rmSync(path.join(dir, 'desktop', 'package-lock.json'));
    assert.equal(mod.main(['2.0.0', '--root', dir], sink()), 1);
  } finally { cleanup(dir); }
});

test('bump rechaza versiones que no son X.Y.Z y no modifica nada', () => {
  const dir = fixture();
  try {
    for (const bad of ['22', '22.0', 'v22.0.0', '22.0.0-rc1', '1.2.x', '']) {
      const out = sink();
      assert.equal(mod.main([bad, '--root', dir], out), 1, bad);
    }
    assert.equal(mod.main(['--root', dir], sink()), 1, 'sin argumento');
    assert.equal(fs.readFileSync(path.join(dir, 'VERSION'), 'utf8'), '1.2.3\n');
  } finally { cleanup(dir); }
});

test('--check devuelve 0 si todo coincide y 1 si algo diverge', () => {
  const ok = fixture();
  const bad = fixture({ lockPkg: '0.0.1' });
  try {
    assert.equal(mod.main(['--check', '--root', ok], sink()), 0);
    const out = sink();
    assert.equal(mod.main(['--check', '--root', bad], out), 1);
    assert.match(out.lines.join('\n'), /packages\[""\]/);
  } finally { cleanup(ok); cleanup(bad); }
});

// ---------------------------------------------------------------- packaging (plasmoid / Flatpak)
test('real repo: plasmoid and Flatpak metainfo follow VERSION', () => {
  assert.equal(JSON.parse(read('packaging/plasma/metadata.json')).KPlugin.Version, VERSION);
  const meta = read('packaging/flatpak/io.github.marshallgomez1103.RogMonitor.metainfo.xml');
  assert.equal(/<release\b[^>]*\bversion="([^"]+)"/.exec(meta)[1], VERSION);
});

test('bump updates packaging/plasma/metadata.json if it exists and --check catches an old plasmoid/metainfo', () => {
  const dir = fixture();
  try {
    fs.mkdirSync(path.join(dir, 'packaging', 'plasma'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packaging', 'flatpak'), { recursive: true });
    const metaPath = path.join(dir, 'packaging', 'plasma', 'metadata.json');
    fs.writeFileSync(metaPath, `${JSON.stringify({ KPlugin: { Id: 'x', Version: '1.2.3' }, KPackageStructure: 'Plasma/Applet' }, null, 4)}\n`);
    const xml = path.join(dir, 'packaging', 'flatpak', 'io.github.marshallgomez1103.RogMonitor.metainfo.xml');
    fs.writeFileSync(xml, '<component><releases><release version="1.2.3" date="2026-01-01"/></releases></component>\n');
    assert.deepEqual(mod.checkVersions(dir), []);
    const out = sink();
    assert.equal(mod.main(['3.4.5', '--root', dir], out), 0);
    const raw = fs.readFileSync(metaPath, 'utf8');
    assert.equal(JSON.parse(raw).KPlugin.Version, '3.4.5');
    assert.ok(raw.includes('\n        "Version": "3.4.5"'), 'keeps the indentation');
    assert.match(out.lines.join('\n'), /metainfo\.xml: new <release version="3\.4\.5"/);
    // the metainfo is not written automatically: --check flags it until someone adds the <release>
    assert.match(mod.checkVersions(dir).join('\n'), /metainfo\.xml: the first <release> is "1\.2\.3"/);
    fs.writeFileSync(xml, '<component><releases><release version="3.4.5" date="2026-02-01"/><release version="1.2.3"/></releases></component>\n');
    assert.deepEqual(mod.checkVersions(dir), []);
    fs.writeFileSync(metaPath, '{"KPlugin": {"Version": "0.0.1"}}');
    assert.match(mod.checkVersions(dir).join('\n'), /metadata\.json: the version does not match/);
    fs.writeFileSync(metaPath, 'no json');
    assert.match(mod.checkVersions(dir).join('\n'), /metadata\.json/);
    assert.equal(mod.main(['3.4.6', '--root', dir], sink()), 1, 'unreadable metadata.json: writes nothing');
    assert.equal(fs.readFileSync(path.join(dir, 'VERSION'), 'utf8'), '3.4.5\n');
    fs.writeFileSync(xml, '<component/>');
    assert.match(mod.checkVersions(dir).join('\n'), /\(none\)/);
  } finally { cleanup(dir); }
});
