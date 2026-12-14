'use strict';
// CP-7.09: exportación de benchmark (JSON + CSV con esquema, versión y condiciones).
// bench-detail.js es un script clásico (IIFE sobre window): se evalúa en un vm con window mínima.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'bench-detail.js'), 'utf8');
const sandbox = { window: { i18n: { register() {} } }, console };
vm.createContext(sandbox);
vm.runInContext(src, sandbox);
const { buildExport } = sandbox.window.RogBenchDetail;

const item = {
  id: 'bench-cpu-1', kind: 'cpu', started_at: '2026-10-10T12:00:00+00:00', schema: 2,
  conditions: { app_version: '20.0.0', schema: 2, kernel: '7.2.8', cpu_model: 'i7, "13th"', power_source: 'ac',
    fan_caps: { cpu_fan: 6700 }, ambient_start: { cpu_temp: 41.5, gpu_temp: null } },
  samples: [
    { t: 0.1, rep: 1, warmup: true, cpu_temp: 60.5, cpu_watts: 90, fans: { cpu_fan: 3000 } },
    { t: 1.1, rep: 1, warmup: false, cpu_temp: 70, cpu_watts: null, fans: { cpu_fan: 4200, gpu_fan: 2600 }, work: 100 },
  ],
};

test('JSON lleva esquema de export, versión de la app y las condiciones', () => {
  const out = buildExport(item);
  const obj = JSON.parse(out.text);
  assert.strictEqual(obj.export_schema, 'rog-monitor-benchmark-export/1');
  assert.strictEqual(obj.schema, 2);
  assert.strictEqual(obj.app_version, '20.0.0');
  assert.strictEqual(obj.conditions.kernel, '7.2.8');
  assert.strictEqual(obj.samples.length, 2);
  assert.strictEqual(out.kind, 'cpu');
});

test('CSV: cabecera # con condiciones, columnas fijas + ventiladores, vacío para null', () => {
  const lines = buildExport(item).csv.trimEnd().split('\n');
  assert.ok(lines.includes('# app_version: 20.0.0'));
  assert.ok(lines.includes('# schema: 2'));
  assert.ok(lines.includes('# fan_caps: {"cpu_fan":6700}'));
  const headerIdx = lines.findIndex((l) => !l.startsWith('#'));
  const cols = lines[headerIdx].split(',');
  assert.deepStrictEqual(cols.slice(0, 5), ['t', 'rep', 'warmup', 'cpu_temp', 'cpu_package']);
  assert.deepStrictEqual(cols.slice(-2), ['fan_cpu_fan', 'fan_gpu_fan']);
  const row2 = lines[headerIdx + 2].split(',');
  assert.strictEqual(row2[cols.indexOf('cpu_watts')], '');       // null -> vacío
  assert.strictEqual(row2[cols.indexOf('warmup')], 'false');
  assert.strictEqual(row2[cols.indexOf('work')], '100');
  assert.strictEqual(row2[cols.indexOf('fan_gpu_fan')], '2600');
  assert.strictEqual(lines[headerIdx + 1].split(',')[cols.indexOf('fan_gpu_fan')], ''); // fan ausente
});

test('resultado antiguo sin condiciones exporta igual (schema 1, app_version null)', () => {
  const obj = JSON.parse(buildExport({ id: 'old', kind: 'gpu', samples: [] }).text);
  assert.strictEqual(obj.schema, 1);
  assert.strictEqual(obj.app_version, null);
});

// ---- Verdict and CPU sub-tests: presentation (the computation is Python, here it is only painted) ----
const registered = {};
const tSandbox = {
  window: {
    i18n: { register(map) { Object.assign(registered, map); } },
    t(key, vars) {
      const tr = registered[key];
      if (!tr) return key;
      return String(tr[tSandbox.__lang] || tr.es).replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? vars[k] : m));
    },
  },
  __lang: 'es',
  console,
};
vm.createContext(tSandbox);
vm.runInContext(src, tSandbox);
const BD = tSandbox.window.RogBenchDetail;
const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

const verdictItem = (verdict, severity, reasons) => ({ kind: 'cpu', verdict: { verdict, severity, reasons } });

test('verdict: labels and texts registered in the 8 languages', () => {
  const keys = Object.keys(registered).filter((k) => k.startsWith('bench.v.') || k.startsWith('bench.split.'));
  assert.ok(keys.length >= 35, `only ${keys.length} keys`);
  for (const k of keys) for (const l of LANGS) assert.ok(registered[k][l] && registered[k][l].trim(), `${k}.${l}`);
});

test('critical THROTTLING verdict: red, explanation and the reasons with figures', () => {
  const html = BD.verdictBlock(verdictItem('throttling', 'crit', [
    { code: 'temp_at_limit', sensor: 'cpu', value: 98.25, limit: 100, margin: 1.75 },
    { code: 'throughput_drop', value: 10, limit: 8 },
  ]));
  assert.match(html, /class="benchd-verdict is-crit"/);
  assert.match(html, /THROTTLING/);
  assert.match(html, /No sostuvo la carga/);
  assert.match(html, /CPU p95 98\.3 °C, a 1\.8 °C del límite de 100 °C\./);
  assert.match(html, /El rendimiento cayó 10 % entre el primer y el último tercio \(umbral 8 %\)\./);
});

test('non-critical THROTTLING is amber; STABLE, HEADROOM and no verdict are neutral', () => {
  assert.match(BD.verdictBlock(verdictItem('throttling', 'warn', [{ code: 'throttle_time', value: 500, share: 4.56, limit: 2 }])),
    /class="benchd-verdict is-warn"[^]*4\.6 % del tiempo medido/);
  for (const [v, word] of [['stable', 'ESTABLE'], ['headroom', 'MARGEN'], [null, 'SIN VEREDICTO']]) {
    const html = BD.verdictBlock(verdictItem(v, null, [{ code: 'insufficient_data' }]));
    assert.match(html, /class="benchd-verdict"/);
    assert.ok(html.includes(word), word);
    assert.doesNotMatch(html, /is-warn|is-crit/);
  }
});

test('clock in GHz with 2 decimals; fan with its cap; no reasons means no list', () => {
  assert.strictEqual(BD.reasonText({ code: 'clock_low', value: 2.345, max: 4.9, ratio: 47.857, limit: 55 }),
    'Reloj CPU p50 2.35 GHz = 47.9 % del máximo de 4.9 GHz (umbral 55 %).');
  assert.match(BD.reasonText({ code: 'fan_cap_exceeded', fan: 'cpu_fan', value: 4600, limit: 4000 }), /cpu_fan llegó a 4600 RPM con un tope de 4000/);
  assert.doesNotMatch(BD.verdictBlock(verdictItem('stable', null, [])), /benchd-verdict-r/);
});

test('old result without verdict or split: paints nothing', () => {
  assert.strictEqual(BD.verdictBlock({ kind: 'cpu' }), '');
  assert.strictEqual(BD.verdictBlock(null), '');
  assert.strictEqual(BD.splitBlock({ kind: 'cpu' }), '');
  assert.strictEqual(BD.splitBlock({ cpu_split: { groups: [] } }), '');
});

test('split: table per P/E group with per-thread figures, "unpinned" and an honest AVX note', () => {
  const html = BD.splitBlock({ cpu_split: {
    kinds: ['int', 'float', 'bulk'], seconds: 3, warmup_seconds: 1, elapsed_s: 26.4,
    avx: { measured: false, reason: 'native_code_required' },
    groups: [
      { name: 'P', cpus: '0-11', threads: 12, pinned: true, results: {
        int: { per_thread: 1.13e7, unit: 'iter/s' }, float: { per_thread: 2.0e7, unit: 'iter/s' }, bulk: { per_thread: 5232.4, unit: 'MiB/s' } } },
      { name: 'E', cpus: '12-19', threads: 8, pinned: false, results: { int: { per_thread: null, unit: 'iter/s' } } },
    ] } });
  assert.match(html, /class="benchd-table benchd-split"/);
  assert.match(html, /<th>Núcleos<\/th><th>Hilos<\/th><th>Entero<\/th><th>Coma flotante<\/th><th>Bulk \(C nativo\)<\/th>/);
  assert.match(html, /Núcleos P<\/th><td>12 · 0-11<\/td><td>11\.3 M iter\/s<\/td><td>20 M iter\/s<\/td><td>5232 MiB\/s<\/td>/);
  assert.match(html, /Núcleos E \(sin fijar\)<\/th><td>8 · 12-19<\/td><td>--<\/td><td>--<\/td><td>--<\/td>/);
  assert.match(html, /Total 26\.4 s/);
  assert.match(html, /AVX: no medido/);
  const measured = BD.splitBlock({ cpu_split: { kinds: ['int'], avx: { measured: true, compiler: 'gcc' }, groups: [{ name: 'all', pinned: true, results: {} }] } });
  assert.match(measured, /AVX medido con código nativo[^<]*gcc/);
  assert.doesNotMatch(measured, /no medido/);
  assert.match(measured, /Todos<\/th><td>-- · <\/td>/);
});

test('split: native vector columns in GFLOP/s and a note for each reason AVX was not measured', () => {
  const html = BD.splitBlock({ cpu_split: {
    kinds: ['int', 'vec_scalar', 'vec_avx2', 'vec_avx512'], seconds: 3, warmup_seconds: 1, elapsed_s: 40,
    avx: { measured: true, modes: ['scalar', 'avx2', 'avx512'], compiler: 'clang' },
    groups: [{ name: 'all', cpus: '0-3', threads: 4, pinned: true, results: {
      vec_scalar: { per_thread: 9.27, unit: 'GFLOP/s' }, vec_avx2: { per_thread: 122.6, unit: 'GFLOP/s' }, vec_avx512: { per_thread: 210.3, unit: 'GFLOP/s' } } }] } });
  assert.match(html, /<th>Escalar fp32<\/th><th>AVX2 \+ FMA<\/th><th>AVX-512<\/th>/);
  assert.match(html, /<td>9\.3 GFLOP\/s<\/td><td>122\.6 GFLOP\/s<\/td><td>210\.3 GFLOP\/s<\/td>/);
  const note = (reason) => BD.splitBlock({ cpu_split: { kinds: ['int'], avx: { measured: false, reason }, groups: [{ name: 'all', pinned: true, results: {} }] } });
  assert.match(note('no_compiler'), /gcc o clang/);
  assert.match(note('not_x86'), /no es x86/);
  assert.match(note('build_failed'), /no se pudo preparar/);
  assert.match(note('native_code_required'), /Python no puede emitir/);
});

test('number format equal to the terminal one (bench_view.fmt_num / fmt_rate)', () => {
  assert.strictEqual(BD.fmtNum(12), '12');
  assert.strictEqual(BD.fmtNum(12.04), '12');
  assert.strictEqual(BD.fmtNum(12.345), '12.3');
  assert.strictEqual(BD.fmtNum(null), '--');
  assert.strictEqual(BD.fmtNum(5, 0), '5');
  assert.strictEqual(BD.fmtRate(64.5e6, 'iter/s'), '64.5 M iter/s');
  assert.strictEqual(BD.fmtRate(900, 'iter/s'), '900 iter/s');
  assert.strictEqual(BD.fmtRate(null, 'MiB/s'), '--');
});

test('the verdict shows in every language', () => {
  for (const l of LANGS) {
    tSandbox.__lang = l;
    const html = BD.verdictBlock(verdictItem('headroom', null, [{ code: 'throughput_steady', value: 1.2, limit: 3 }]));
    assert.ok(html.includes(registered['bench.v.headroom'][l]), l);
    assert.ok(html.includes(registered['bench.v.explain_headroom'][l].replace(/'/g, '&#39;')) || html.includes(registered['bench.v.explain_headroom'][l]), l);
  }
  tSandbox.__lang = 'es';
});
