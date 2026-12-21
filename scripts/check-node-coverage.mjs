#!/usr/bin/env node
// Dual Node coverage gate for the desktop runtime code.
//  1. Load check: every runtime desktop/**/*.js file must appear in the V8 coverage report.
//  2. Core gate: lines in the core set (desktop/*.js except main.js, plus renderer/v25-*.js) >= 90 %.
//  3. Ratchet: full-tree line coverage may not fall below scripts/node-coverage-baseline.json (-0.05 pp tolerance).
// Usage: node scripts/check-node-coverage.mjs [--update]   (--update raises the baseline, never lowers it)
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, 'scripts', 'node-coverage-baseline.json');
const CORE_MIN = 90;
// Dev-only files that ship in the tree but are never run by the app.
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'test', 'src-tauri', 'assets']);
const EXCLUDE_FILES = new Set(['desktop/renderer/__selfcheck_bench_i18n.js']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!EXCLUDE_DIRS.has(name)) walk(p, out); }
    else if (name.endsWith('.js')) out.push(relative(ROOT, p));
  }
  return out;
}

export function isCore(f) {
  return (/^desktop\/[^/]+\.js$/.test(f) && f !== 'desktop/main.js') || /^desktop\/renderer\/v25-[^/]+\.js$/.test(f);
}

export function parseLcov(text) {
  const files = {};
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) cur = files[line.slice(3).trim()] = { lf: 0, lh: 0 };
    else if (cur && line.startsWith('LF:')) cur.lf = Number(line.slice(3));
    else if (cur && line.startsWith('LH:')) cur.lh = Number(line.slice(3));
    else if (line === 'end_of_record') cur = null;
  }
  const byRel = {};
  for (const [abs, v] of Object.entries(files)) byRel[relative(ROOT, abs)] = v;
  return byRel;
}

export function evaluate(runtime, cov, baseline) {
  const errors = [];
  const missing = runtime.filter((f) => !cov[f]);
  if (missing.length) errors.push(`not loaded by any test (no coverage entry): ${missing.join(', ')}`);
  const pct = (fs) => {
    const t = fs.reduce((a, f) => ({ lf: a.lf + (cov[f]?.lf || 0), lh: a.lh + (cov[f]?.lh || 0) }), { lf: 0, lh: 0 });
    return t.lf ? (100 * t.lh) / t.lf : 0;
  };
  const core = pct(runtime.filter(isCore));
  const tree = pct(runtime);
  if (core < CORE_MIN) errors.push(`core/v25 line coverage ${core.toFixed(2)}% < ${CORE_MIN}%`);
  if (baseline != null && tree + 0.05 < baseline) errors.push(`full-tree line coverage ${tree.toFixed(2)}% fell below the baseline ${baseline}%`);
  return { errors, core, tree };
}

function main() {
  const runtime = [...walk(join(ROOT, 'desktop'))].filter((f) => !EXCLUDE_FILES.has(f)).sort();
  const tests = readdirSync(join(ROOT, 'desktop', 'test')).filter((n) => n.endsWith('.test.js')).map((n) => join('desktop', 'test', n));
  const tmpDir = mkdtempSync(join(tmpdir(), 'rogcov-'));
  const out = join(tmpDir, 'lcov.info');
  try {
    const r = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', `--test-reporter-destination=${out}`, ...tests], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
    if (r.error || r.status !== 0) { if (r.error) console.error(r.error); console.error('check-node-coverage: node tests failed'); process.exitCode = 1; return; }
    const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')).lines : null;
    const { errors, core, tree } = evaluate(runtime, parseLcov(readFileSync(out, 'utf8')), baseline);
    console.log(`check-node-coverage: ${runtime.length} runtime files; core/v25 ${core.toFixed(2)}% (min ${CORE_MIN}); full tree ${tree.toFixed(2)}% (baseline ${baseline ?? 'none'})`);
    if (errors.length) { errors.forEach((e) => console.error(`  FAIL ${e}`)); process.exitCode = 1; return; }
    const next = Math.floor(tree * 100) / 100;
    if (process.argv.includes('--update') && (baseline == null || next > baseline)) {
      writeFileSync(BASELINE, JSON.stringify({ lines: next }, null, 2) + '\n');
      console.log(`baseline raised to ${next}%`);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
