/* Historial a largo plazo (SQLite del backend, rog_monitor.history_store).
 * Modal con selector 24 h / 7 d / 30 d, gráficas con el drawChart de app.js y
 * exportación CSV. Datos bajo demanda por IPC (history-query / history-export):
 * nada se lee por tick. Helpers puros exportados para node:test. */
(function (root) {
  'use strict';

  const RANGES = ['24h', '7d', '30d'];
  const RETENTION_CHOICES = [7, 30, 90, 365];
  /* métrica -> [color CSS existente, opts de drawChart, clave i18n] (colores del catálogo) */
  const CHARTS = [
    ['cpu_temp', '--cold', { unit: '°C' }, 'chart.cpu_temp'],
    ['gpu_temp', '--okstate', { unit: '°C' }, 'chart.gpu_temp'],
    ['cpu_usage', '--cold', { max: 100, unit: '%' }, 'chart.cpu_usage'],
    ['gpu_util', '--hot', { max: 100, unit: '%' }, 'chart.gpu_usage'],
    ['ram_used', '--accent', { max: 100, unit: '%' }, 'lt.ram_used'],
    ['cpu_power', '--accent', { fromZero: true, unit: 'W' }, 'chart.cpu_power'],
    ['gpu_power', '--hot', { fromZero: true, unit: 'W' }, 'chart.gpu_power'],
    ['fan_rpm', '--ink', { fromZero: true, unit: 'rpm' }, 'lt.fan_rpm'],
  ];

  const tr = (translate) => translate || (root && root.t) || ((key) => key);

  function validRange(range) { return RANGES.includes(range) ? range : '24h'; }

  function fmt(value, unit) {
    if (!Number.isFinite(value)) return '--';
    return unit === 'rpm' ? String(Math.round(value)) : value.toFixed(1);
  }

  /* Texto «hace …» para el cubo `back` posiciones antes del último (paso en segundos). */
  function agoText(back, stepS, translate) {
    const t = tr(translate);
    const secs = Math.max(0, Math.round(back * stepS));
    if (secs < 60) return t('chart.now');
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    if (days >= 1) return t('lt.ago_dh', { d: days, h: hours });
    return t('lt.ago_hm', { h: hours, m: Math.floor((secs % 3600) / 60) });
  }

  /* Resultado de `history_store query` -> modelo de vista (sin DOM). */
  function viewModel(result, range, translate) {
    const t = tr(translate);
    range = validRange(range);
    if (!result || result.ok === false) {
      return { ok: false, error: (result && result.err) || '?', charts: [], rows: 0 };
    }
    const series = result.series || {};
    const stats = result.stats || {};
    const step = Number.isFinite(result.bucket_s) && result.bucket_s > 0 ? result.bucket_s : 60;
    const charts = CHARTS.map(([metric, color, opts, key]) => {
      const raw = Array.isArray(series[metric + '_avg']) ? series[metric + '_avg'] : [];
      const values = raw.map((v) => (Number.isFinite(v) ? v : null));
      const st = stats[metric] || {};
      const hasData = values.some((v) => v !== null);
      return {
        metric, color, key, label: t(key), values, hasData,
        opts: { ...opts, keepAll: true, axisLeft: t('lt.axis_' + range), stepS: step },
        statsText: hasData
          ? t('lt.stats', { min: fmt(st.min, opts.unit), avg: fmt(st.avg, opts.unit), max: fmt(st.max, opts.unit) })
          : t('lt.no_data'),
      };
    });
    const rows = Number.isFinite(result.rows) ? result.rows : 0;
    return {
      ok: true, range, rows, step, charts,
      empty: rows === 0,
      enabled: result.enabled !== false,
      retention: Number.isFinite(result.retention_days) ? result.retention_days : 30,
    };
  }

  function retentionOptions(current) {
    const list = RETENTION_CHOICES.includes(current) || !Number.isFinite(current)
      ? RETENTION_CHOICES.slice() : [...RETENTION_CHOICES, current].sort((a, b) => a - b);
    return list;
  }

  /* ---------------------------------------------------------------- UI (renderer) */

  let modal = null, range = '24h', returnFocus = null, generation = 0, lastResult = null;
  const $m = (sel) => modal.querySelector(sel);

  function esc(s) { return root.RogUiUtils.escapeHtml(String(s)); }
  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  function build() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'lt-history-modal';
    modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'lt-title');
    modal.innerHTML =
      '<div class="modal-card lt-card">' +
      '<h3 id="lt-title"></h3><p class="sub" id="lt-sub"></p>' +
      '<div class="lt-toolbar"><div class="hist-seg" role="group" id="lt-range">' +
      RANGES.map((r) => `<button type="button" class="hist-seg-btn" data-range="${r}" aria-pressed="false"></button>`).join('') +
      '</div><button type="button" class="ghost" id="lt-export"></button></div>' +
      '<p class="lt-status" id="lt-status" role="status" aria-live="polite"></p>' +
      '<div class="chart-row grid2 lt-charts">' +
      CHARTS.map(([metric]) =>
        `<div class="chart" data-lt="${metric}"><label></label><small class="lt-stats"></small><canvas id="lt-chart-${metric}"></canvas></div>`).join('') +
      '</div>' +
      '<div class="lt-settings"><label class="check-row" for="lt-enabled"><input type="checkbox" id="lt-enabled"> <span id="lt-enabled-label"></span></label>' +
      '<label class="lt-retention"><span id="lt-retention-label"></span> <select id="lt-retention"></select></label></div>' +
      '<button class="ghost modal-close" type="button" id="lt-close"></button></div>';
    document.body.appendChild(modal);
    $m('#lt-range').addEventListener('click', (e) => {
      const b = e.target.closest('[data-range]');
      if (b) load(b.dataset.range);
    });
    $m('#lt-export').addEventListener('click', exportCsv);
    $m('#lt-close').addEventListener('click', close);
    $m('#lt-enabled').addEventListener('change', saveSettings);
    $m('#lt-retention').addEventListener('change', saveSettings);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.addEventListener('keydown', (e) => {
      if (modal && !modal.classList.contains('hidden') && e.key === 'Escape') close();
    });
    if (typeof root.wireChartHover === 'function') {
      CHARTS.forEach(([metric, , opts]) => root.wireChartHover('lt-chart-' + metric, opts.unit));
    }
  }

  function texts() {
    const t = tr();
    $m('#lt-title').textContent = t('lt.title');
    $m('#lt-range').setAttribute('aria-label', t('lt.range'));
    modal.querySelectorAll('[data-range]').forEach((b) => {
      b.textContent = t('lt.range_' + b.dataset.range);
      b.setAttribute('aria-pressed', String(b.dataset.range === range));
    });
    $m('#lt-export').textContent = t('lt.export');
    $m('#lt-close').textContent = t('common.close');
    $m('#lt-enabled-label').textContent = t('lt.enabled');
    $m('#lt-retention-label').textContent = t('lt.retention');
  }

  function isOpen() { return !!modal && !modal.classList.contains('hidden'); }

  /* Repinta desde el último resultado crudo (así un cambio de idioma retraduce todo). */
  function render() {
    if (!lastResult) return;
    const t = tr();
    const view = viewModel(lastResult, range);
    texts();
    $m('#lt-sub').textContent = view.ok ? t('lt.sub', { n: view.rows }) : '';
    const status = !view.ok ? t('lt.load_failed', { err: view.error })
      : view.empty ? t('lt.empty') : (!view.enabled ? t('lt.disabled_note') : '');
    $m('#lt-status').textContent = status;
    if (view.ok) {
      $m('#lt-enabled').checked = view.enabled;
      $m('#lt-retention').innerHTML = retentionOptions(view.retention).map((d) =>
        `<option value="${d}"${d === view.retention ? ' selected' : ''}>${esc(t('lt.days', { n: d }))}</option>`).join('');
    }
    for (const c of view.charts) {
      const box = modal.querySelector(`[data-lt="${c.metric}"]`);
      box.querySelector('label').textContent = c.label;
      box.querySelector('.lt-stats').textContent = c.statsText;
      const opts = { ...c.opts, agoFn: (back) => agoText(back, c.opts.stepS) };
      if (typeof root.drawChart === 'function') root.drawChart(box.querySelector('canvas'), c.values, cssVar(c.color), opts);
    }
  }

  async function load(next) {
    range = validRange(next || range);
    const request = ++generation;
    texts();
    $m('#lt-status').textContent = tr()('lt.loading');
    let result;
    try {
      result = await root.rog.historyQuery(range);
    } catch (err) {
      result = { ok: false, err: String((err && err.message) || err) };
    }
    if (request !== generation || !isOpen()) return;
    lastResult = result;
    render();
  }

  async function exportCsv() {
    const t = tr();
    const btn = $m('#lt-export');
    btn.disabled = true;
    try {
      const res = await root.rog.historyExport(range);
      if (res && res.ok) $m('#lt-status').textContent = t('lt.exported', { path: res.path, n: res.rows });
      else if (!(res && res.cancelled)) $m('#lt-status').textContent = t('lt.export_failed', { err: (res && res.err) || '?' });
    } catch (err) {
      $m('#lt-status').textContent = t('lt.export_failed', { err: String((err && err.message) || err) });
    } finally { btn.disabled = false; }
  }

  async function saveSettings() {
    const t = tr();
    const payload = { history: { enabled: $m('#lt-enabled').checked, retention_days: Number($m('#lt-retention').value) } };
    let res;
    try { res = await root.rog.saveSettings(payload); } catch (err) { res = { ok: false, err: String(err) }; }
    if (!res || !res.ok) {
      $m('#lt-status').textContent = t('lt.save_failed', { err: (res && res.err) || '?' });
      return;
    }
    if (lastResult && lastResult.ok !== false) {
      lastResult = { ...lastResult, enabled: payload.history.enabled, retention_days: payload.history.retention_days };
      render();
    }
  }

  function open(trigger) {
    build();
    if (modal.classList.contains('hidden')) returnFocus = trigger || document.activeElement;
    modal.classList.remove('hidden');
    texts();
    $m('#lt-close').focus();
    load(range);
  }

  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    generation++;
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  }

  function init() {
    if (!root || typeof document === 'undefined') return;
    const btn = document.getElementById('hist-longterm');
    if (btn) btn.addEventListener('click', () => open(btn));
    if (root.i18n && typeof root.i18n.onChange === 'function') {
      root.i18n.onChange(() => { if (isOpen()) render(); });
    }
    root.addEventListener('resize', () => { if (isOpen()) render(); });
  }

  const api = { RANGES, CHARTS, validRange, fmt, agoText, viewModel, retentionOptions, open, close };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogLongHistory = api;
  if (root && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : null);
