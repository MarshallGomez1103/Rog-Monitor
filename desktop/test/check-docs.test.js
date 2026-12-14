'use strict';
// Comprobador documental (scripts/check-docs.mjs, N-C-01/N-C-04): reglas, enlaces y salida.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
let mod;
test.before(async () => { mod = await import(path.join(ROOT, 'scripts', 'check-docs.mjs')); });

const ids = (fails) => fails.map((f) => f.id);

test('los README y CHANGELOG reales pasan el comprobador', () => {
  const docs = {
    README: fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'),
    CHANGELOG: fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'),
  };
  assert.deepEqual(mod.checkDocs(docs), []);
});

test('textos vacíos fallan casi todas las reglas y devuelven id + motivo', () => {
  const fails = mod.checkDocs({ README: '', CHANGELOG: '' });
  assert.ok(fails.length >= mod.RULES.length - 10);
  assert.ok(ids(fails).includes('readme-electron45'));
  assert.ok(ids(fails).includes('changelog-current'));
  assert.ok(fails.every((f) => f.id && f.why));
});

test('Electron 42 como versión actual, "Four widget states" y "1200 RPM" se rechazan', () => {
  const fails = mod.checkDocs({
    README: 'Electron 42 y Four widget states',
    CHANGELOG: '## 22.0.0 — 2026-10-14\n\n### Fixed\n- Electron 42 si queda >1200 RPM\n\n## 21.0.0\n',
  }, { version: '22.0.0' });
  assert.ok(ids(fails).includes('readme-no-electron42'));
  assert.ok(ids(fails).includes('readme-no-four-states'));
  assert.ok(ids(fails).includes('changelog-electron45'));
  assert.ok(ids(fails).includes('changelog-watchdog-criterion'));
});

test('Electron 42 en la historia (21.0.0) no cuenta contra la versión actual', () => {
  const cl = '## 22.0.0 — 2026-10-14\n\nElectron 44\n\n## 21.0.0\n- Electron 42.11.12\n';
  assert.equal(mod.releaseSection(cl, '22.0.0').includes('Electron 42'), false);
  assert.equal(mod.releaseSection(cl, '22.0.0').includes('Electron 44'), true);
  assert.equal(mod.releaseSection('sin sección', '22.0.0'), '');
  assert.equal(mod.releaseSection(cl, '22.0'), '', 'versión no semver => sin sección');
  assert.equal(mod.releaseSection(cl, '2.0.0'), '', 'el punto no es comodín ni prefijo');
});

test('el encabezado del CHANGELOG debe coincidir con VERSION (no con "Unreleased (v22)")', () => {
  const body = '\n\nElectron 45\n\n## 21.0.0\n';
  const base = (h) => mod.checkDocs({ README: '', CHANGELOG: `${h}${body}` }, { version: '22.0.0' });
  assert.equal(ids(base('## 22.0.0 — 2026-10-14')).includes('changelog-current'), false);
  assert.equal(ids(base('## Unreleased (v22)')).includes('changelog-current'), true);
  assert.equal(ids(base('## 22.0.1 — 2026-10-15')).includes('changelog-current'), true);
  const f = base('## 21.5.0 — 2026-10-10').find((x) => x.id === 'changelog-current');
  assert.match(f.why, /VERSION/);
});

test('rutas personales se detectan en cualquiera de los dos documentos', () => {
  const fails = mod.checkDocs({ README: 'ver /home/alguien/x y ~/MyFiles', CHANGELOG: '/var/home/x' });
  assert.ok(ids(fails).includes('readme-private-path'));
  assert.ok(ids(fails).includes('changelog-private-path'));
});

test('relativeLinks ignora URLs, anclas y mailto; quita ancla y query', () => {
  const t = '[a](docs/x.md#s) [b](https://x.io/y) [c](#top) [d](mailto:a@b.c) <img src="assets/a.png"> [e](SECURITY.md "t") <a href="//cdn/x">';
  assert.deepEqual(mod.relativeLinks(t), ['docs/x.md', 'assets/a.png', 'SECURITY.md']);
});

test('enlace relativo inexistente falla; existente pasa (exists inyectado)', () => {
  const docs = { README: '[x](docs/nope.md) [y](docs/ok.md)', CHANGELOG: '' };
  const fails = mod.checkDocs(docs, { exists: (p) => p === 'docs/ok.md' });
  const broken = fails.filter((f) => f.id === 'readme-broken-link');
  assert.equal(broken.length, 1);
  assert.match(broken[0].why, /docs\/nope\.md/);
});

test('main devuelve 0 con documentos reales y 1 con documentos malos', () => {
  const log = []; const err = [];
  const out = { log: (m) => log.push(m), error: (m) => err.push(m) };
  assert.equal(mod.main(out), 0);
  assert.match(log[0], /OK/);
  assert.equal(mod.main(out, () => 'nada'), 1);
  assert.ok(err.some((l) => l.startsWith('FAIL readme-requirements')));
  assert.match(err[err.length - 1], /fallo\(s\)/);
});

test('la sección Known limits exige las cuatro limitaciones', () => {
  const base = (lim) => `## 22.0.0 — 2026-10-14\n\n### Known limits / pending validation\n${lim}\n\n## 21.0.0\n`;
  const ok = mod.checkDocs({ README: '', CHANGELOG: base('- Wayland overlay\n- installer VM\n- thermal test') }, { version: '22.0.0' });
  const bad = mod.checkDocs({ README: '', CHANGELOG: base('- Wayland overlay') }, { version: '22.0.0' });
  assert.equal(ids(ok).includes('changelog-known-limits'), false);
  assert.equal(ids(bad).includes('changelog-known-limits'), true);
});

test('the 22.0.0 facts (watchdog, NO DATA) are required in their own section even when VERSION is later', () => {
  const v22ok = '## 22.0.0 — 2026-10-14\n- 3000 rpm, max(900 rpm, 25 %)\n- NO DATA, stale\n\n## 21.0.0\n';
  const v22bad = '## 22.0.0 — 2026-10-14\n- >1200 RPM\n\n## 21.0.0\n';
  const check = (cl) => ids(mod.checkDocs({ README: '', CHANGELOG: `## 24.0.0 — unreleased\n- macOS\n\n${cl}` }, { version: '24.0.0' }));
  for (const id of ['changelog-watchdog-criterion', 'changelog-states-stale']) {
    assert.equal(check(v22ok).includes(id), false, `${id} with a correct 22.0.0`);
    assert.equal(check(v22bad).includes(id), true, `${id} with an incorrect 22.0.0`);
  }
  // The structure rules still look at the current version.
  assert.equal(check(v22ok).includes('changelog-current'), false);
  assert.equal(check(v22ok).includes('changelog-sections'), true);
});

test('el CHANGELOG solo puede nombrar el path tracing si dice que falta probarlo en GPU reales', () => {
  const check = (cl) => ids(mod.checkDocs({ README: '', CHANGELOG: cl })).includes('changelog-path-tracing-honest');
  assert.equal(check('## 24.0.0\n- nada\n'), false);
  assert.equal(check('## 24.0.0\n- GPU path tracing, fully validated\n'), true);
  assert.equal(check('## 24.0.0\n- Path tracing in Vulkan, no RT cores needed. Not yet tried on real GPUs: CI uses software Vulkan.\n'), false);
});
