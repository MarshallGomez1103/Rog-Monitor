'use strict';
// S11b: modelo del overlay v2 (desktop/renderer/overlay-metrics.js, UMD): métricas elegibles una a una,
// migración desde las filas antiguas, escala S/M/L/XL, formateo con "—" (nunca 0 falso, S03),
// contraste WCAG de la paleta tipo MangoHud y mapeo a claves de MangoHud.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../renderer/overlay-metrics.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const plain = (v) => JSON.parse(JSON.stringify(v));

test('catálogo: 8 filas (orden de catálogo); CPU y GPU con uso, temperatura, vatios y frecuencia; disco y batería', () => {
  assert.deepStrictEqual(M.ROWS.map((r) => r.id), ['cpu', 'gpu', 'ram', 'vram', 'fps', 'fan', 'disk', 'bat']);
  assert.deepStrictEqual(M.ROWS[0].metrics, ['cpu_usage', 'cpu_temp', 'cpu_power', 'cpu_freq']);
  assert.deepStrictEqual(M.ROWS[1].metrics, ['gpu_usage', 'gpu_temp', 'gpu_power', 'gpu_freq']);
  assert.deepStrictEqual(M.ROWS[6].metrics, ['disk_read', 'disk_write']);
  assert.deepStrictEqual(M.ROWS[7].metrics, ['bat_pct', 'bat_power']);
  assert.deepStrictEqual(M.ROWS[4].metrics, ['fps', 'fps_low1']);
  assert.strictEqual(M.METRICS.length, 17);
  assert.deepStrictEqual(M.DEFAULT_ORDER, M.ROW_IDS);
});

test('defaults: uso+temp+W de CPU y GPU, FPS y FAN; la temperatura y el uso de CPU van activados', () => {
  assert.deepStrictEqual(M.DEFAULT_METRICS,
    ['cpu_usage', 'cpu_temp', 'cpu_power', 'gpu_usage', 'gpu_temp', 'gpu_power', 'fps', 'fan']);
  for (const k of ['cpu_usage', 'cpu_temp', 'gpu_temp']) assert.ok(M.DEFAULT_METRICS.includes(k), k);
});

test('normalizeMetrics: filtra desconocidas y duplicadas, ordena por catálogo; vacío es válido', () => {
  assert.deepStrictEqual(M.normalizeMetrics(['fan', 'cpu_freq', 'evil', 'cpu_freq', 'gpu_temp']), ['cpu_freq', 'gpu_temp', 'fan']);
  assert.deepStrictEqual(M.normalizeMetrics([]), []);
  assert.deepStrictEqual(M.normalizeMetrics('cpu_temp'), M.DEFAULT_METRICS);
  assert.deepStrictEqual(M.normalizeMetrics(null), M.DEFAULT_METRICS);
});

test('migrate: prefs antiguas por filas (show) -> métricas; sin show -> defaults', () => {
  assert.deepStrictEqual(M.migrateShow(undefined), M.DEFAULT_METRICS);
  assert.deepStrictEqual(M.migrateShow({ cpu: true, gpu: false, fans: false }), ['cpu_usage', 'cpu_temp', 'cpu_power', 'fps']);
  assert.deepStrictEqual(M.migrateShow({ fps: false }), ['cpu_usage', 'cpu_temp', 'cpu_power', 'gpu_usage', 'gpu_temp', 'gpu_power', 'fan']);
});

test('escala: S/M/L/XL = 100/125/150/200 %; default M; inválida -> M', () => {
  assert.deepStrictEqual(M.SCALE_IDS, ['S', 'M', 'L', 'XL']);
  assert.deepStrictEqual(M.SCALE_IDS.map(M.scaleFactor), [1, 1.25, 1.5, 2]);
  assert.strictEqual(M.DEFAULT_SCALE, 'M');
  for (const bad of [undefined, null, 'xl', 'XXL', 2, '__proto__']) assert.strictEqual(M.normalizeScale(bad), 'M', String(bad));
  assert.strictEqual(M.scaleFactor('nope'), 1.25);
});

test('fmt: sin dato (null, NaN, texto) -> "—", nunca 0 falso', () => {
  assert.strictEqual(M.fmt(null), '—');
  assert.strictEqual(M.fmt(undefined), '—');
  assert.strictEqual(M.fmt(NaN), '—');
  assert.strictEqual(M.fmt('x'), '—');
  assert.strictEqual(M.fmt(0), '0');
  assert.strictEqual(M.fmt(4.26, 1), '4.3');
});

const FULL = {
  cpu: { usage: 37.4, avg: 61.6, package: 70, freq_ghz: 4.234 },
  rapl_available: true, cpu_watts: 28.4,
  gpu: { active: { util: 55, temp: 71, power: 95.2, clock_mhz: 1830, vram_used: 3584 } },
  sys: { ram_used_gb: 11.46 },
  fps: 143.7,
  fans: [{ label: 'cpu_fan', rpm: 3200 }, { label: 'gpu_fan', rpm: 0 }],
};
const cellsOf = (rows, id) => (rows.find((r) => r.id === id) || { cells: [] }).cells.map((c) => [c.text, c.unit]);

test('rows: cada métrica elegida es una celda con su unidad; valores del contrato F2-01', () => {
  const rows = plain(M.rows(FULL, M.METRICS));
  assert.deepStrictEqual(rows.map((r) => r.id), ['cpu', 'gpu', 'ram', 'vram', 'fps', 'fan', 'disk', 'bat']);
  // FULL no trae disco ni batería: "—", nunca 0
  assert.deepStrictEqual(cellsOf(rows, 'disk'), [['—', 'MB/s'], ['—', 'MB/s']]);
  assert.deepStrictEqual(cellsOf(rows, 'bat'), [['—', '%'], ['—', 'W']]);
  assert.deepStrictEqual(cellsOf(rows, 'cpu'), [['37', '%'], ['62', '°C'], ['28', 'W'], ['4.2', 'GHz']]);
  assert.deepStrictEqual(cellsOf(rows, 'gpu'), [['55', '%'], ['71', '°C'], ['95', 'W'], ['1830', 'MHz']]);
  assert.deepStrictEqual(cellsOf(rows, 'ram'), [['11.5', 'GB']]);
  assert.deepStrictEqual(cellsOf(rows, 'vram'), [['3.5', 'GB']]);
  assert.deepStrictEqual(cellsOf(rows, 'fps'), [['144', ''], ['—', '']]); // FULL sin fps_low1
  assert.deepStrictEqual(cellsOf(rows, 'fan'), [['3200', 'RPM'], ['0', 'RPM']]);
  assert.deepStrictEqual(rows.find((r) => r.id === 'fan').cells.map((c) => c.key), ['CPU', 'GPU']);
  assert.deepStrictEqual(rows[0].cells.map((c) => c.metric), ['cpu_usage', 'cpu_temp', 'cpu_power', 'cpu_freq']);
});

test('1% low: celda propia en la fila FPS con clave «1% LOW», entera, "—" sin dato; no va por defecto', () => {
  assert.ok(!M.DEFAULT_METRICS.includes('fps_low1'));
  const fpsRow = (stats, metrics) => plain(M.rows(stats, metrics)).find((r) => r.id === 'fps');
  const row = fpsRow({ fps: 143.7, fps_low1: 97.6 }, ['fps', 'fps_low1']);
  assert.deepStrictEqual(row.cells.map((c) => [c.metric, c.key, c.text, c.unit, c.level]),
    [['fps', undefined, '144', '', null], ['fps_low1', '1% LOW', '98', '', null]]);
  // solo el 1% low (sin FPS): la fila sigue siendo FPS, con una celda
  assert.deepStrictEqual(fpsRow({ fps_low1: 40 }, ['fps_low1']).cells.map((c) => c.text), ['40']);
  for (const bad of [null, undefined, NaN, 'x', Infinity]) {
    assert.strictEqual(fpsRow({ fps: 60, fps_low1: bad }, ['fps_low1']).cells[0].text, '—', String(bad));
  }
  assert.strictEqual(fpsRow({ fps_low1: 0 }, ['fps_low1']).cells[0].text, '0');
  // el orden de filas elegido se respeta y la celda va detrás del FPS dentro de la fila
  const ids = plain(M.rows({ fps: 60, fps_low1: 45 }, ['fps_low1', 'cpu_temp', 'fps'], null, ['fps', 'cpu']));
  assert.deepStrictEqual(ids.map((r) => r.id), ['fps', 'cpu']);
  assert.deepStrictEqual(ids[0].cells.map((c) => c.metric), ['fps', 'fps_low1']);
  assert.strictEqual(M.metricKey('fps_low1'), 'overlay.m_low1');
  for (const l of LANGS) assert.ok(M.STRINGS['overlay.m_low1'][l], l);
  assert.strictEqual(M.SAMPLE_STATS.fps_low1, 98);
  assert.ok(M.SAMPLE_STATS.fps_low1 <= M.SAMPLE_STATS.fps);
});

test('rows: una fila sin métricas elegidas no se pinta; solo la métrica elegida aparece', () => {
  const rows = plain(M.rows(FULL, ['cpu_freq', 'gpu_freq']));
  assert.deepStrictEqual(rows.map((r) => r.id), ['cpu', 'gpu']);
  assert.deepStrictEqual(cellsOf(rows, 'cpu'), [['4.2', 'GHz']]);
  assert.deepStrictEqual(plain(M.rows(FULL, [])), []);
});

test('rows: sin dato -> "—" (no 0); RAM 0 del schema 1 es sin dato; sin RAPL no hay vatios de CPU', () => {
  const rows = plain(M.rows({ cpu: {}, gpu: {}, sys: { ram_used_gb: 0 }, fans: [], rapl_available: false, cpu_watts: 12 }, M.METRICS));
  for (const r of rows) for (const c of r.cells) assert.strictEqual(c.text, '—', `${r.id}/${c.metric}`);
  assert.deepStrictEqual(cellsOf(rows, 'fan'), [['—', 'RPM']]);
  assert.deepStrictEqual(plain(M.rows(null, ['cpu_temp']))[0].cells[0].text, '—');
  // temperatura: package si falta avg
  assert.strictEqual(M.rows({ cpu: { package: 80 } }, ['cpu_temp'])[0].cells[0].text, '80');
});

test('nivel de temperatura: umbrales del dashboard; solo la temperatura lleva nivel', () => {
  const lim = { cpu: [70, 85, 92], gpu: [60, 75, 83] };
  const lv = (c, g) => M.rows({ cpu: { avg: c }, gpu: { active: { temp: g } } }, ['cpu_temp', 'gpu_temp'], lim).map((r) => r.cells[0].level);
  assert.deepStrictEqual(lv(50, 50), ['ok', 'ok']);
  assert.deepStrictEqual(lv(75, 70), ['warn', 'warn']);
  assert.deepStrictEqual(lv(90, 80), ['hot', 'hot']);
  assert.deepStrictEqual(lv(95, 90), ['crit', 'crit']);
  assert.deepStrictEqual(lv(null, null), [null, null]);
  assert.strictEqual(M.rows(FULL, ['cpu_usage'], lim)[0].cells[0].level, null);
  assert.strictEqual(M.rows({ cpu: { avg: 75 } }, ['cpu_temp'])[0].cells[0].level, 'warn'); // defaults
});

test('contraste WCAG: valores, unidades, etiquetas y niveles >= 4.5:1 sobre el fondo 85 % negro, incluso con un juego blanco detrás', () => {
  assert.strictEqual(M.PALETTE.bg, '#000000');
  assert.strictEqual(M.PALETTE.bgAlpha, 0.85);
  assert.strictEqual(M.PALETTE.value, '#ffffff');
  assert.ok(Math.abs(M.contrast('#ffffff', '#000000') - 21) < 1e-9);
  assert.ok(Math.abs(M.contrast('#777777', '#ffffff') - 4.48) < 0.01);
  const worst = M.composite(M.PALETTE.bg, M.PALETTE.bgAlpha, '#ffffff'); // fondo sobre escena blanca
  assert.strictEqual(worst, '#262626');
  const fgs = { value: M.PALETTE.value, unit: M.PALETTE.unit, ...M.PALETTE.levels };
  for (const r of M.ROWS) fgs[`label ${r.id}`] = r.color;
  fgs['label profile'] = M.PALETTE.profile;
  // las 6 filas originales tienen cada una su color; las añadidas (disco, batería) no traen tono
  // nuevo: usan el gris neutro de las unidades
  const hued = M.ROWS.filter((r) => r.color !== M.PALETTE.unit);
  assert.deepStrictEqual(hued.map((r) => r.id), ['cpu', 'gpu', 'ram', 'vram', 'fps', 'fan']);
  assert.strictEqual(new Set(hued.map((r) => r.color.toLowerCase())).size, hued.length, 'cada fila con tono tiene el suyo');
  for (const [name, fg] of Object.entries(fgs)) {
    const ratio = M.contrast(fg, worst);
    assert.ok(ratio >= 4.5, `${name} ${fg}: ${ratio.toFixed(2)}:1`);
  }
});

test('MangoHud: cada métrica tiene su clave equivalente (FAN no existe en MangoHud)', () => {
  assert.deepStrictEqual(plain(M.MANGO_KEYS), {
    cpu_usage: 'cpu_stats', cpu_temp: 'cpu_temp', cpu_power: 'cpu_power', cpu_freq: 'cpu_mhz',
    gpu_usage: 'gpu_stats', gpu_temp: 'gpu_temp', gpu_power: 'gpu_power', gpu_freq: 'gpu_core_clock',
    ram: 'ram', vram: 'vram', fps: 'fps', fps_low1: null, fan: null,
    disk_read: null, disk_write: null, bat_pct: null, bat_power: null,
  });
});

test('toggleMetric (editor): activa/desactiva una métrica suelta sin tocar las demás; orden del catálogo', () => {
  assert.deepStrictEqual(M.toggleMetric(['cpu_temp', 'fan'], 'cpu_usage', true), ['cpu_usage', 'cpu_temp', 'fan']);
  assert.deepStrictEqual(M.toggleMetric(['cpu_temp', 'fan'], 'cpu_temp', false), ['fan']);
  assert.deepStrictEqual(M.toggleMetric(['fan'], 'fan', true), ['fan']);
  assert.deepStrictEqual(M.toggleMetric(['fan'], 'evil', true), ['fan']);
});

test('scaleOptions (editor): S/M/L/XL con su porcentaje', () => {
  assert.deepStrictEqual(plain(M.scaleOptions()), [{ id: 'S', pct: 100 }, { id: 'M', pct: 125 }, { id: 'L', pct: 150 }, { id: 'XL', pct: 200 }]);
});

test('i18n: los textos nuevos existen en los 8 idiomas', () => {
  assert.ok(Object.keys(M.STRINGS).length >= 10);
  for (const [k, v] of Object.entries(M.STRINGS)) {
    for (const L of LANGS) assert.ok(v[L] && String(v[L]).trim(), `${k} [${L}]`);
  }
  for (const r of M.ROWS) for (const m of r.metrics) assert.ok(M.STRINGS[M.metricKey(m)], m);
});

/* ---- orden de filas, disco, batería y pieles ---------------------------------------------- */

test('normalizeOrder: conserva el orden guardado, quita desconocidos y repetidos, añade los que falten al final', () => {
  assert.deepStrictEqual(M.normalizeOrder(undefined), M.ROW_IDS);
  assert.deepStrictEqual(M.normalizeOrder('fps'), M.ROW_IDS);
  assert.deepStrictEqual(M.normalizeOrder(['fps', 'evil', 'fps', 'cpu', '__proto__']),
    ['fps', 'cpu', 'gpu', 'ram', 'vram', 'fan', 'disk', 'bat']);
  // prefs de antes de disco/batería: las filas nuevas aparecen al final sin tocar lo elegido
  assert.deepStrictEqual(M.normalizeOrder(['fan', 'fps', 'vram', 'ram', 'gpu', 'cpu']),
    ['fan', 'fps', 'vram', 'ram', 'gpu', 'cpu', 'disk', 'bat']);
  const mine = ['bat', 'cpu'];
  M.normalizeOrder(mine);
  assert.deepStrictEqual(mine, ['bat', 'cpu'], 'no muta la entrada');
});

test('moveRow: sube/baja un puesto; en el borde o con id/delta inválido no cambia nada', () => {
  assert.deepStrictEqual(M.moveRow(undefined, 'gpu', -1).slice(0, 3), ['gpu', 'cpu', 'ram']);
  assert.deepStrictEqual(M.moveRow(undefined, 'cpu', 1).slice(0, 3), ['gpu', 'cpu', 'ram']);
  assert.deepStrictEqual(M.moveRow(undefined, 'cpu', -1), M.ROW_IDS);
  assert.deepStrictEqual(M.moveRow(undefined, 'bat', 1), M.ROW_IDS);
  assert.deepStrictEqual(M.moveRow(undefined, 'evil', 1), M.ROW_IDS);
  assert.deepStrictEqual(M.moveRow(undefined, 'gpu', 0), M.ROW_IDS);
  assert.deepStrictEqual(M.moveRow(undefined, 'gpu', 'x'), M.ROW_IDS);
  // un delta grande sigue siendo un solo puesto (botones subir/bajar)
  assert.deepStrictEqual(M.moveRow(undefined, 'fan', -5).indexOf('fan'), 4);
  let o = M.ROW_IDS.slice();
  for (let i = 0; i < 10; i++) o = M.moveRow(o, 'fps', -1);
  assert.strictEqual(o[0], 'fps');
});

test('rows: respeta el orden elegido de filas; dentro de la fila, orden de catálogo', () => {
  const ids = (order) => M.rows(FULL, ['fan', 'cpu_temp', 'cpu_usage', 'fps'], null, order).map((r) => r.id);
  assert.deepStrictEqual(ids(undefined), ['cpu', 'fps', 'fan']);
  assert.deepStrictEqual(ids(['fan', 'fps']), ['fan', 'fps', 'cpu']);
  assert.deepStrictEqual(M.rows(FULL, ['cpu_temp', 'cpu_usage'], null, ['cpu'])[0].cells.map((c) => c.metric), ['cpu_usage', 'cpu_temp']);
});

test('disco: suma lectura/escritura de los discos completos (MB/s, claves RD/WR); sin lista -> "—"', () => {
  const s = { sys: { disk_io: [{ dev: 'nvme0n1', read_mbps: 12.25, write_mbps: 1 }, { dev: 'sda', read_mbps: 0.5, write_mbps: 'x' }] } };
  const r = plain(M.rows(s, ['disk_read', 'disk_write']))[0];
  assert.strictEqual(r.label, 'DISK');
  assert.deepStrictEqual(r.cells.map((c) => [c.key, c.text, c.unit, c.level]), [['RD', '12.8', 'MB/s', null], ['WR', '1.0', 'MB/s', null]]);
  assert.strictEqual(M.diskSum({ sys: { disk_io: [] } }, 'read_mbps'), null);
  assert.strictEqual(M.diskSum({ sys: { disk_io: [{ read_mbps: null }] } }, 'read_mbps'), null);
  assert.strictEqual(M.diskSum({}, 'read_mbps'), null);
  assert.strictEqual(M.diskSum({ sys: { disk_io: [{ read_mbps: 0 }] } }, 'read_mbps'), 0, '0 MB/s es un valor real');
});

test('batería: % y W del contrato; amarillo <= 20 % y rojo <= 10 % solo descargando', () => {
  const cells = (battery) => M.rows({ battery }, ['bat_pct', 'bat_power'])[0].cells.map((c) => [c.text, c.unit, c.level]);
  assert.deepStrictEqual(cells({ capacity: 64, watts: 18.24, status: 'Discharging', on_ac: false }), [['64', '%', 'ok'], ['18.2', 'W', null]]);
  assert.deepStrictEqual(cells({ capacity: 18, watts: 9, status: 'Discharging' }).map((c) => c[2]), ['warn', null]);
  assert.deepStrictEqual(cells({ capacity: 9, watts: 9, on_ac: false }).map((c) => c[2]), ['crit', null]);
  assert.deepStrictEqual(cells({ capacity: 9, watts: 0, status: 'Charging', on_ac: true }).map((c) => c[2]), ['ok', null], 'enchufada no alerta');
  assert.deepStrictEqual(cells(null), [['—', '%', null], ['—', 'W', null]], 'sin batería (sobremesa): "—"');
  assert.deepStrictEqual(cells({ capacity: 50, watts: 0 }), [['50', '%', 'ok'], ['0.0', 'W', null]], '0 W es un valor real');
  assert.strictEqual(M.batteryLevel(20, { on_ac: false }), 'warn');
  assert.strictEqual(M.batteryLevel(21, { on_ac: false }), 'ok');
  assert.strictEqual(M.batteryLevel(10, { status: 'DISCHARGING' }), 'crit');
  assert.strictEqual(M.batteryLevel(null, { on_ac: false }), null);
});

test('pieles: clásico (por defecto), sin fondo y fila compacta; inválida -> clásico; clase CSS', () => {
  assert.deepStrictEqual(M.SKIN_IDS, ['mango', 'plain', 'compact']);
  assert.strictEqual(M.DEFAULT_SKIN, 'mango');
  for (const bad of [undefined, null, 'neon', 3, '__proto__', 'constructor']) assert.strictEqual(M.normalizeSkin(bad), 'mango', String(bad));
  assert.strictEqual(M.normalizeSkin('compact'), 'compact');
  assert.strictEqual(M.skinClass('plain'), 'skin-plain');
  assert.strictEqual(M.skinClass('nope'), 'skin-mango');
  // la piel por defecto es exactamente el look de antes (mismo panel)
  assert.strictEqual(M.SKINS.mango.bg, M.PALETTE.bg);
  assert.strictEqual(M.SKINS.mango.bgAlpha, M.PALETTE.bgAlpha);
  assert.strictEqual(M.SKINS.compact.layout, 'row');
  assert.strictEqual(M.SKINS.plain.bg, null);
});

test('pieles: contraste >= 4.5:1 de todo texto en cada piel (panel sobre escena blanca; sin fondo, contra el contorno negro)', () => {
  for (const id of M.SKIN_IDS) {
    const pairs = M.skinContrast(id);
    assert.ok(pairs.length >= 12, id);
    for (const p of pairs) assert.ok(p.ratio >= 4.5, `${id} ${p.name} ${p.fg} sobre ${p.bg}: ${p.ratio.toFixed(2)}:1`);
  }
  assert.strictEqual(M.skinContrast('mango')[0].bg, '#262626');
  assert.strictEqual(M.skinContrast('plain')[0].bg, '#000000');
});

test('SAMPLE_STATS (vista previa sin backend): cada métrica tiene un valor de ejemplo, ninguna "—"', () => {
  for (const r of M.rows(M.SAMPLE_STATS, M.METRICS)) {
    for (const c of r.cells) assert.notStrictEqual(c.text, '—', `${r.id}/${c.metric}`);
  }
});
