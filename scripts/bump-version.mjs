#!/usr/bin/env node
// Versión única (V22-D10): el archivo VERSION es la fuente; este script propaga una versión
// nueva a las copias literales y comprueba que ninguna diverja. Solo módulos de node.
//
//   node scripts/bump-version.mjs 22.1.0            escribe VERSION + package.json + package-lock.json + Cargo.toml (Tauri)
//                                                    (+ packaging/plasma/metadata.json si existe)
//   node scripts/bump-version.mjs 22.1.0 --dry-run  lo mismo sin escribir
//   node scripts/bump-version.mjs --check           falla (exit 1) si alguna copia difiere de VERSION
//   --root <dir>                                     raíz alternativa (tests)
//
// Lo que NO es literal y se lee solo de VERSION: src/rog_monitor/__init__.py, desktop/main.js
// (APP_VERSION, export de config, ventana Ayuda > Acerca de) y el helper root instalado
// (install-system.sh copia VERSION; la app compara ambos).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^\d+\.\d+\.\d+$/;

const readText = (root, rel) => readFileSync(path.join(root, rel), 'utf8');
const has = (root, rel) => existsSync(path.join(root, rel));

/** Cambia solo el valor del primer "version" de `raw` que case con `re` (grupo 1 = prefijo). */
function replaceVersion(raw, re, version) {
  const m = re.exec(raw);
  if (!m) throw new Error('no encuentro la clave "version"');
  return raw.slice(0, m.index) + m[1] + `"${version}"` + raw.slice(m.index + m[0].length);
}

// Edición textual y no JSON.stringify: así no se reformatea nada (arrays en una línea, etc.) y
// el diff de un bump son 1 línea en package.json y 2 en package-lock.json.
const TOP_VERSION = /^([ \t]*"version"[ \t]*:[ \t]*)"[^"]*"/m;                       // 1.º del archivo: la raíz
const LOCK_ROOT_PKG = /("packages"\s*:\s*\{\s*""\s*:\s*\{[^}]*?"version"\s*:\s*)"[^"]*"/;  // packages[""]

/** Copias JSON gestionadas: apply(texto, versión) -> texto nuevo; verify(datos, versión) -> bool. */
const JSON_COPIES = [
  {
    rel: 'desktop/package.json',
    apply: (raw, v) => replaceVersion(raw, TOP_VERSION, v),
    verify: (d, v) => d.version === v,
  },
  {
    rel: 'desktop/package-lock.json',
    apply: (raw, v) => replaceVersion(replaceVersion(raw, TOP_VERSION, v), LOCK_ROOT_PKG, v),
    verify: (d, v) => d.version === v && d.packages && d.packages[''] && d.packages[''].version === v,
  },
];

// Shell Tauri: la versión del binario sale de Cargo.toml ([package], primera clave version).
// tauri.conf.json no la repite: apunta a desktop/package.json.
const CARGO_TOML = 'desktop/src-tauri/Cargo.toml';
const CARGO_VERSION = /^(version[ \t]*=[ \t]*)"([^"]*)"/m;
const CARGO_LOCK = 'desktop/src-tauri/Cargo.lock';
const CARGO_LOCK_ROOT = /(\[\[package\]\]\r?\nname = "rog-monitor"\r?\nversion = )"([^"]*)"/;  // si no, --locked falla
// Copias opcionales: se actualizan y comprueban solo si el archivo existe (árboles de prueba).
const PLASMA_VERSION = /("Version"[ \t]*:[ \t]*)"[^"]*"/;   // KPlugin.Version del plasmoide
const OPTIONAL_JSON_COPIES = [
  {
    rel: 'packaging/plasma/metadata.json',
    apply: (raw, v) => replaceVersion(raw, PLASMA_VERSION, v),
    verify: (d, v) => Boolean(d.KPlugin) && d.KPlugin.Version === v,
  },
];
// AppStream del Flatpak: la primera <release> es la versión publicada más nueva. No se
// escribe sola (lleva fecha), solo se comprueba.
const METAINFO = 'packaging/flatpak/io.github.marshallgomez1103.RogMonitor.metainfo.xml';

/** Problemas de coherencia respecto a VERSION; [] = todo coincide. */
export function checkVersions(root = DEFAULT_ROOT) {
  const fails = [];
  if (!has(root, 'VERSION')) return ['VERSION: no existe (es la fuente única)'];
  const version = readText(root, 'VERSION').trim();
  if (!SEMVER.test(version)) return [`VERSION: "${version}" no es semver X.Y.Z`];

  const cmp = (label, found) => { if (found !== version) fails.push(`${label}: dice "${found}", VERSION dice "${version}"`); };
  if (has(root, 'desktop/package.json')) {
    cmp('desktop/package.json', JSON.parse(readText(root, 'desktop/package.json')).version);
  } else fails.push('desktop/package.json: no existe');
  if (has(root, 'desktop/package-lock.json')) {
    const lock = JSON.parse(readText(root, 'desktop/package-lock.json'));
    cmp('desktop/package-lock.json (version)', lock.version);
    cmp('desktop/package-lock.json (packages[""])', lock.packages && lock.packages[''] && lock.packages[''].version);
  } else fails.push('desktop/package-lock.json: no existe');

  // Copias opcionales (existen en el repo real; en árboles de prueba pueden faltar).
  if (has(root, CARGO_TOML)) {
    const m = CARGO_VERSION.exec(readText(root, CARGO_TOML));
    cmp(CARGO_TOML, m ? m[2] : '(sin version)');
  }
  if (has(root, CARGO_LOCK)) {
    const m = CARGO_LOCK_ROOT.exec(readText(root, CARGO_LOCK));
    cmp(CARGO_LOCK, m ? m[2] : '(sin rog-monitor)');
  }
  if (has(root, 'desktop/renderer/roadmap.js')) {
    const all = [...readText(root, 'desktop/renderer/roadmap.js').matchAll(/\bversion:\s*'v(\d+\.\d+\.\d+)'/g)].map((m) => m[1]);
    if (all.length && all[all.length - 1] !== version) {
      fails.push(`desktop/renderer/roadmap.js: la última entrada del historial es v${all[all.length - 1]}, VERSION dice "${version}"`);
    }
  }
  if (has(root, 'CHANGELOG.md')) {
    const heads = [...readText(root, 'CHANGELOG.md').matchAll(/^## (\S+)/gm)].map((m) => m[1]).filter((h) => !/^unreleased/i.test(h));
    if (heads.length && heads[0] !== version) fails.push(`CHANGELOG.md: la última versión publicada es "${heads[0]}", VERSION dice "${version}"`);
  }
  for (const c of OPTIONAL_JSON_COPIES) {
    if (!has(root, c.rel)) continue;
    let ok = false;
    try { ok = c.verify(JSON.parse(readText(root, c.rel)), version); } catch (_) { ok = false; }
    if (!ok) fails.push(`${c.rel}: la versión no coincide con VERSION "${version}"`);
  }
  if (has(root, METAINFO)) {
    const m = /<release\b[^>]*\bversion="([^"]+)"/.exec(readText(root, METAINFO));
    if (!m || m[1] !== version) fails.push(`${METAINFO}: la primera <release> es "${m ? m[1] : '(ninguna)'}", VERSION dice "${version}"`);
  }
  if (has(root, 'docs/roadmap.md')) {
    const m = /^## Current \(done\) — through v(\d+)\b/m.exec(readText(root, 'docs/roadmap.md'));
    const major = version.split('.')[0];
    if (m && m[1] !== major) fails.push(`docs/roadmap.md: "through v${m[1]}", VERSION dice mayor ${major}`);
  }
  return fails;
}

const CHECKLIST = (v) => [
  'Pendiente a mano (el script no inventa texto):',
  `  [ ] CHANGELOG.md: encabezado "## ${v} — AAAA-MM-DD" con las secciones de la versión`,
  `  [ ] desktop/renderer/roadmap.js: nueva entrada "v${v}" en ROADMAP_DONE (8 idiomas, al final)`,
  `  [ ] docs/roadmap.md: "Current (done) — through v${v.split('.')[0]}" y la lista de lo nuevo`,
  `  [ ] ${METAINFO}: nueva <release version="${v}" date="AAAA-MM-DD"> la primera`,
  '  [ ] README.md: nota de actualización si cambian scripts root (la app pedirá reinstalar: VERSION cambia)',
  '  [ ] node scripts/bump-version.mjs --check && node --test desktop/test/*.test.js',
  '  [ ] sudo bash scripts/install-system.sh (copia VERSION al helper root; sin esto la app pide reinstalar)',
];

export function main(argv = process.argv.slice(2), out = console) {
  let root = DEFAULT_ROOT;
  let dry = false;
  let check = false;
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--root') { root = path.resolve(argv[i + 1] || ''); i += 1; }
    else if (argv[i] === '--dry-run') dry = true;
    else if (argv[i] === '--check') check = true;
    else pos.push(argv[i]);
  }

  if (check) {
    const fails = checkVersions(root);
    if (fails.length === 0) { out.log(`bump-version: OK (todas las copias coinciden con VERSION ${readText(root, 'VERSION').trim()})`); return 0; }
    for (const f of fails) out.error(`FAIL ${f}`);
    out.error(`bump-version: ${fails.length} copia(s) divergente(s); usa: node scripts/bump-version.mjs X.Y.Z`);
    return 1;
  }

  const version = (pos[0] || '').trim();
  if (!SEMVER.test(version)) {
    out.error(`uso: node scripts/bump-version.mjs X.Y.Z [--dry-run] | --check   (recibido: "${pos[0] ?? ''}")`);
    return 1;
  }

  const writes = [{ rel: 'VERSION', text: `${version}\n` }];
  for (const c of JSON_COPIES) {
    if (!has(root, c.rel)) { out.error(`falta ${c.rel}`); return 1; }
    let text;
    try {
      text = c.apply(readText(root, c.rel), version);
      if (!c.verify(JSON.parse(text), version)) throw new Error('el resultado no tiene la versión esperada');
    } catch (err) { out.error(`${c.rel}: ${err.message}`); return 1; }
    writes.push({ rel: c.rel, text });
  }
  if (has(root, CARGO_TOML)) {
    const raw = readText(root, CARGO_TOML);
    if (!CARGO_VERSION.test(raw)) { out.error(`${CARGO_TOML}: no encuentro la clave version`); return 1; }
    writes.push({ rel: CARGO_TOML, text: raw.replace(CARGO_VERSION, `$1"${version}"`) });
  }
  if (has(root, CARGO_LOCK)) {
    const raw = readText(root, CARGO_LOCK);
    if (!CARGO_LOCK_ROOT.test(raw)) { out.error(`${CARGO_LOCK}: no encuentro el paquete rog-monitor`); return 1; }
    writes.push({ rel: CARGO_LOCK, text: raw.replace(CARGO_LOCK_ROOT, `$1"${version}"`) });
  }
  for (const c of OPTIONAL_JSON_COPIES) {
    if (!has(root, c.rel)) continue;
    let text;
    try {
      text = c.apply(readText(root, c.rel), version);
      if (!c.verify(JSON.parse(text), version)) throw new Error('el resultado no tiene la versión esperada');
    } catch (err) { out.error(`${c.rel}: ${err.message}`); return 1; }
    writes.push({ rel: c.rel, text });
  }
  for (const w of writes) {
    if (!dry) writeFileSync(path.join(root, w.rel), w.text);
    out.log(`${dry ? '[dry-run] ' : ''}${w.rel} -> ${version}`);
  }
  for (const line of CHECKLIST(version)) out.log(line);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
