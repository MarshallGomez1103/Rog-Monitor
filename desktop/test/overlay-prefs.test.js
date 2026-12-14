'use strict';
// S11: preferencias y avisos del overlay en el renderer (desktop/renderer/overlay-prefs.js, UMD).
// app.js solo cablea: aquí se prueba la lógica (prefs corruptas/antiguas, selector de monitor,
// aviso honesto por sesión, atajo de teclado) y que los textos nuevos existan en los 8 idiomas.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../renderer/overlay-prefs.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const t = (k, v) => (v ? `${k}${JSON.stringify(v)}` : k);

const OM = require('../renderer/overlay-metrics.js');
const DEF = { v: 3, enabled: false, monitor: null, displayId: null, corner: 'top-right', offsetX: 0, offsetY: 0,
  metrics: OM.DEFAULT_METRICS, scale: 'M', order: OM.DEFAULT_ORDER, skin: 'mango' };

test('parse: JSON corrupto o vacío -> defaults seguros (arriba-derecha, métricas por defecto, tamaño M)', () => {
  for (const raw of [null, '', '{', '[]', '42', '"x"']) assert.deepStrictEqual(P.parse(raw), DEF, String(raw));
});

test('parse: preferencias antiguas (v1/S11: displayId, layout, show por filas, sin escala) se migran sin perder lo elegido', () => {
  const old = JSON.stringify({ enabled: true, displayId: 22, corner: 'top-center', layout: 'box', show: { fans: false }, accent: '#fff' });
  assert.deepStrictEqual(P.parse(old), { ...DEF, enabled: true, displayId: 22, corner: 'top-center',
    metrics: ['cpu_usage', 'cpu_temp', 'cpu_power', 'gpu_usage', 'gpu_temp', 'gpu_power', 'fps'] });
  // S11 v2 sin escala -> M; layout viejo se ignora (siempre vertical)
  const v2 = P.parse(JSON.stringify({ v: 2, layout: 'row', show: { cpu: true, gpu: false, fans: true } }));
  assert.strictEqual(v2.scale, 'M');
  assert.strictEqual('layout' in v2, false);
  assert.strictEqual('show' in v2, false);
  assert.deepStrictEqual(v2.metrics, ['cpu_usage', 'cpu_temp', 'cpu_power', 'fps', 'fan']);
});

test('normalize: valores fuera de rango o de tipo incorrecto se corrigen', () => {
  const p = P.normalize({ enabled: 'yes', monitor: 2.5, corner: 'middle', offsetX: 99999, offsetY: '-12', scale: 'XXL', metrics: ['gpu_freq', 'evil', 'cpu_freq'] });
  assert.strictEqual(p.enabled, false);
  assert.strictEqual(p.monitor, null);
  assert.strictEqual(p.corner, 'top-right');
  assert.strictEqual(p.offsetX, 2000);
  assert.strictEqual(p.offsetY, -12);
  assert.strictEqual(p.scale, 'M');
  assert.deepStrictEqual(p.metrics, ['cpu_freq', 'gpu_freq']);
  assert.strictEqual(P.normalize({ monitor: 1 }).monitor, 1);
  assert.strictEqual(P.normalize({ scale: 'XL' }).scale, 'XL');
  assert.deepStrictEqual(P.normalize({ metrics: [] }).metrics, [], 'todo apagado es una elección válida');
  // las métricas guardadas mandan sobre un show viejo que quedara al lado
  assert.deepStrictEqual(P.normalize({ metrics: ['ram'], show: { cpu: true } }).metrics, ['ram']);
});

test('v3: v2 prefs (no order or skin) migrate to the original overlay: catalogue order and classic skin', () => {
  const v2 = { v: 2, enabled: true, monitor: 1, displayId: null, corner: 'bottom-left', offsetX: -40, offsetY: 25,
    metrics: ['cpu_temp', 'gpu_temp', 'fps'], scale: 'L' };
  assert.deepStrictEqual(P.parse(JSON.stringify(v2)), { ...v2, v: 3, order: OM.DEFAULT_ORDER, skin: 'mango' });
  // saved v3 prefs are kept; garbage is fixed field by field
  const v3 = P.normalize({ ...v2, v: 3, order: ['fps', 'gpu', 'cpu'], skin: 'compact' });
  assert.deepStrictEqual(v3.order, ['fps', 'gpu', 'cpu', 'ram', 'vram', 'fan', 'disk', 'bat']);
  assert.strictEqual(v3.skin, 'compact');
  const bad = P.normalize({ order: 'fps', skin: 'glow' });
  assert.deepStrictEqual(bad.order, OM.DEFAULT_ORDER);
  assert.strictEqual(bad.skin, 'mango');
  // a JSON round trip (what localStorage does) loses nothing
  assert.deepStrictEqual(P.parse(JSON.stringify(v3)), v3);
  assert.strictEqual(P.VERSION, 3);
});

test('clampOffset: bounds to the real monitor range (or to ±2000 without a range); non-numeric text -> 0', () => {
  const range = { x: [-1282, 0], y: [0, 752] };
  assert.strictEqual(P.clampOffset(-5000, range, 'x'), -1282);
  assert.strictEqual(P.clampOffset('40', range, 'x'), 0);
  assert.strictEqual(P.clampOffset(12.6, range, 'y'), 13);
  assert.strictEqual(P.clampOffset(900, range, 'y'), 752);
  assert.strictEqual(P.clampOffset('abc', range, 'y'), 0);
  assert.strictEqual(P.clampOffset(99999, null, 'x'), 2000);
  assert.strictEqual(P.clampOffset(-99999, {}, 'y'), -2000);
  // broken range (inverted, NaN, bad length) -> global cap, never a blocked field
  assert.strictEqual(P.clampOffset(300, { x: [10, -10] }, 'x'), 300);
  assert.strictEqual(P.clampOffset(300, { x: [NaN, 5] }, 'x'), 300);
  assert.strictEqual(P.clampOffset(300, { x: [5] }, 'x'), 300);
  // a range wider than the global cap is cut to the cap
  assert.strictEqual(P.clampOffset(9000, { x: [-9000, 9000] }, 'x'), 2000);
});

test('offsetLimits / offsetRangeText: min/max of the fields and the sentence that explains them', () => {
  const range = { x: [-1282, 0], y: [0, 752] };
  assert.deepStrictEqual(P.offsetLimits(range), { x: { min: -1282, max: 0 }, y: { min: 0, max: 752 } });
  assert.deepStrictEqual(P.offsetLimits(null), { x: { min: -2000, max: 2000 }, y: { min: -2000, max: 2000 } });
  assert.strictEqual(P.offsetRangeText(range, t), 'overlay.offset_range{"x0":-1282,"x1":0,"y0":0,"y1":752}');
  assert.strictEqual(P.offsetRangeText(null, t), '');
});

test('monitorOptions: "Monitor N" por índice estable, tamaño, conector y principal', () => {
  const opts = P.monitorOptions([
    { index: 0, width: 1600, height: 1000, primary: false, name: 'eDP-1' },
    { index: 1, width: 1920, height: 1080, primary: true, name: '' },
  ], t);
  assert.deepStrictEqual(opts, [
    { value: '0', label: 'overlay.monitor_n{"n":1} · 1600×1000 · eDP-1' },
    { value: '1', label: 'overlay.monitor_n{"n":2} · 1920×1080 · overlay.primary' },
  ]);
  assert.deepStrictEqual(P.monitorOptions(null, t), []);
});

test('notice: aviso honesto según sesión y modo compatibilidad', () => {
  const W = { session: 'wayland', xwayland: true, x11Active: false, compat: false };
  assert.deepStrictEqual(P.notice(W), { key: 'overlay.notice_wayland', level: 'warn', action: 'enable' });
  assert.deepStrictEqual(P.notice({ ...W, compat: true }), { key: 'overlay.notice_restart', level: 'warn', action: 'restart' });
  assert.deepStrictEqual(P.notice({ ...W, xwayland: false }), { key: 'overlay.notice_no_xwayland', level: 'warn', action: null });
  assert.deepStrictEqual(P.notice({ ...W, x11Active: true, compat: true }), { key: 'overlay.notice_compat_on', level: 'ok', action: 'disable' });
  assert.deepStrictEqual(P.notice({ ...W, x11Active: true, compat: false }), { key: 'overlay.notice_restart_off', level: 'warn', action: 'restart' });
  assert.strictEqual(P.notice({ session: 'x11', xwayland: false, x11Active: true }), null);
  assert.strictEqual(P.notice(null), null);
});

test('noticeView: lo que pinta el modal (texto, nivel, acción, si ofrece compatibilidad)', () => {
  const W = { session: 'wayland', xwayland: true, x11Active: false, compat: false };
  assert.deepStrictEqual(P.noticeView({ mode: W, fallback: false }, t), {
    text: 'overlay.notice_wayland', level: 'warn', action: 'enable', actionLabel: 'overlay.enable_compat', offerCompat: true });
  assert.deepStrictEqual(P.noticeView({ mode: { ...W, compat: true }, fallback: true }, t), {
    text: 'overlay.notice_fallback overlay.notice_restart', level: 'warn', action: 'restart', actionLabel: 'overlay.restart_now', offerCompat: true });
  assert.deepStrictEqual(P.noticeView({ mode: { ...W, x11Active: true, compat: true } }, t), {
    text: 'overlay.notice_compat_on', level: 'ok', action: '', actionLabel: 'overlay.enable_compat', offerCompat: true });
  assert.deepStrictEqual(P.noticeView({ mode: { ...W, xwayland: false } }, t).offerCompat, false);
  assert.deepStrictEqual(P.noticeView({ mode: { session: 'x11' } }, t), {
    text: '', level: '', action: '', actionLabel: 'overlay.enable_compat', offerCompat: false });
  assert.strictEqual(P.noticeView({}, t).text, '');
});

test('missingText: filas que MangoHud no muestra, traducidas; vacío si no falta nada', () => {
  assert.strictEqual(P.missingText(['fans'], t), 'overlay.game_missing{"rows":"overlay.row_fans"}');
  assert.strictEqual(P.missingText(['fans', 'disk', 'bat'], t),
    'overlay.game_missing{"rows":"overlay.row_fans, overlay.row_disk, overlay.row_bat"}');
  assert.strictEqual(P.missingText([], t), '');
  assert.strictEqual(P.missingText(undefined, t), '');
});

test('isToggleShortcut: Ctrl+Shift+O (sin Alt/Meta), tecla o código', () => {
  assert.strictEqual(P.isToggleShortcut({ ctrlKey: true, shiftKey: true, key: 'O' }), true);
  assert.strictEqual(P.isToggleShortcut({ ctrlKey: true, shiftKey: true, key: 'x', code: 'KeyO' }), true);
  assert.strictEqual(P.isToggleShortcut({ ctrlKey: true, shiftKey: false, key: 'o' }), false);
  assert.strictEqual(P.isToggleShortcut({ ctrlKey: true, shiftKey: true, altKey: true, key: 'O' }), false);
  assert.strictEqual(P.isToggleShortcut({ ctrlKey: true, shiftKey: true, metaKey: true, key: 'O' }), false);
  assert.strictEqual(P.isToggleShortcut(null), false);
});

test('STRINGS: cada clave nueva tiene los 8 idiomas, sin vacíos', () => {
  const keys = Object.keys(P.STRINGS);
  assert.ok(keys.length >= 20);
  for (const k of keys) {
    for (const L of LANGS) assert.ok(String(P.STRINGS[k][L] || '').trim(), `${k} [${L}]`);
  }
  for (const k of ['overlay.notice_wayland', 'overlay.notice_restart', 'overlay.notice_restart_off', 'overlay.notice_no_xwayland',
    'overlay.notice_compat_on', 'overlay.monitor_n', 'overlay.primary', 'overlay.row_disk', 'overlay.row_bat',
    'overlay.offset_range', 'overlay.offset_reset']) assert.ok(P.STRINGS[k], k);
});

// ---- placement map (drag the overlay with the mouse) ----
{
  const PLACE = { width: 1920, height: 1080, size: { width: 220, height: 120 }, base: { x: 1682, y: 18 } };
  const RANGE = { x: [-1682, 18], y: [-18, 942] };

  test('placement map: the monitor fits the map and the box sits at the anchor plus the offset', () => {
    const v = P.mapView(PLACE, { x: 0, y: 0 }, RANGE);
    assert.strictEqual(v.width, 280);
    assert.strictEqual(v.height, 158);
    assert.strictEqual(v.box.left, Math.round(1682 * v.scale));
    assert.strictEqual(v.box.top, Math.round(18 * v.scale));
    const moved = P.mapView(PLACE, { x: -100, y: 50 }, RANGE);
    assert.ok(moved.box.left < v.box.left && moved.box.top > v.box.top);
  });

  test('placement map: nothing usable from main gives no map', () => {
    assert.strictEqual(P.mapView(null, { x: 0, y: 0 }, RANGE), null);
    assert.strictEqual(P.mapView({ width: 0, height: 1080, size: { width: 1, height: 1 }, base: { x: 0, y: 0 } }, {}, null), null);
  });

  test('placement map: a drag scales map pixels to screen pixels and stays on the monitor', () => {
    const v = P.mapView(PLACE, {}, RANGE);
    const o = P.dragOffset({ x: 0, y: 0 }, -28, 14, v.scale, RANGE);
    assert.deepStrictEqual(o, { x: Math.round(-28 / v.scale), y: Math.round(14 / v.scale) });
    assert.deepStrictEqual(P.dragOffset({ x: 0, y: 0 }, -5000, -5000, v.scale, RANGE), { x: -1682, y: -18 });
    assert.deepStrictEqual(P.dragOffset({ x: 0, y: 0 }, 5000, 5000, v.scale, RANGE), { x: 18, y: 942 });
  });

  test('placement map: a click on the empty map centres the box there', () => {
    const v = P.mapView(PLACE, {}, RANGE);
    const o = P.offsetAt(PLACE, 960 * v.scale, 540 * v.scale, v.scale, RANGE);
    // centre of the monitor: x = 960 - 110 - 1682, y = 540 - 60 - 18
    assert.deepStrictEqual(o, { x: 960 - 110 - 1682, y: 540 - 60 - 18 });
  });

  test('placement map: arrow keys move 10 px, 50 with Shift, other keys do nothing', () => {
    assert.deepStrictEqual(P.nudgeOffset({ x: 0, y: 0 }, 'ArrowLeft', false, RANGE), { x: -10, y: 0 });
    assert.deepStrictEqual(P.nudgeOffset({ x: 0, y: 0 }, 'ArrowDown', true, RANGE), { x: 0, y: 50 });
    assert.deepStrictEqual(P.nudgeOffset({ x: 10, y: 0 }, 'ArrowRight', true, RANGE), { x: 18, y: 0 });
    assert.strictEqual(P.nudgeOffset({ x: 0, y: 0 }, 'Enter', false, RANGE), null);
  });
}
