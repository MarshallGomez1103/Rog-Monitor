/* Long-term history (backend SQLite, rog_monitor.history_store).
 * Modal with a 24 h / 7 d / 30 d selector, charts with app.js's drawChart and
 * CSV export. Data on demand over IPC (history-query / history-export):
 * nothing is read per tick. Pure helpers exported for node:test. */
(function (root) {
  'use strict';

  const RANGES = ['24h', '7d', '30d'];
  const RETENTION_CHOICES = [7, 30, 90, 365];
  const MAX_DISK_CHARTS = 16;
  /* metric -> [existing CSS colour, drawChart opts, i18n key] (catalogue colours) */
  const CHARTS = [
    ['cpu_temp', '--cold', { unit: '°C' }, 'chart.cpu_temp'],
    ['gpu_temp', '--okstate', { unit: '°C' }, 'chart.gpu_temp'],
    ['cpu_usage', '--cold', { max: 100, unit: '%' }, 'chart.cpu_usage'],
    ['gpu_util', '--hot', { max: 100, unit: '%' }, 'chart.gpu_usage'],
    ['ram_used', '--accent', { max: 100, unit: '%' }, 'lt.ram_used'],
    ['cpu_power', '--accent', { fromZero: true, unit: 'W' }, 'chart.cpu_power'],
    ['gpu_power', '--hot', { fromZero: true, unit: 'W' }, 'chart.gpu_power'],
    ['fan_rpm', '--fan', { fromZero: true, unit: 'rpm' }, 'lt.fan_rpm'],
  ];

  const tr = (translate) => translate || (root && root.t) || ((key) => key);

  /* Failure messages in plain words: the reason the read gave stays out of the screen. */
  if (root && root.i18n && typeof root.i18n.register === 'function') {
    root.i18n.register({
      'lt.empty': { es: 'Aún no hay historial. Mientras la app está abierta se guarda una fila por minuto.', en: 'No history yet. One row per minute is saved while the app is open.', fr: 'Pas encore d’historique. Une ligne par minute est enregistrée tant que l’application est ouverte.', it: 'Ancora nessuno storico. Con l’app aperta viene salvata una riga al minuto.', pt: 'Ainda não há histórico. Com o app aberto é salva uma linha por minuto.', zh: '暂无历史。应用打开时每分钟保存一行。', ja: '履歴はまだありません。アプリを開いている間、1分ごとに1行保存されます。', ko: '아직 기록이 없습니다. 앱이 열려 있는 동안 1분마다 한 줄씩 저장됩니다.' },
      'lt.load_failed': { es: 'No se pudo leer el historial.', en: 'The history could not be read.', fr: 'Impossible de lire l’historique.', it: 'Impossibile leggere lo storico.', pt: 'Não foi possível ler o histórico.', zh: '无法读取历史。', ja: '履歴を読み込めませんでした。', ko: '기록을 읽을 수 없습니다.' },
      'lt.export_failed': { es: 'No se pudo exportar el historial. Vuelve a intentarlo.', en: 'The history could not be exported. Try again.', fr: 'Impossible d’exporter l’historique. Réessayez.', it: 'Impossibile esportare lo storico. Riprova.', pt: 'Não foi possível exportar o histórico. Tente novamente.', zh: '无法导出历史。请重试。', ja: '履歴を書き出せませんでした。もう一度お試しください。', ko: '기록을 내보낼 수 없습니다. 다시 시도하세요.' },
      'lt.save_failed': { es: 'No se pudo guardar el ajuste. Vuelve a intentarlo.', en: 'The setting could not be saved. Try again.', fr: 'Impossible d’enregistrer le réglage. Réessayez.', it: 'Impossibile salvare l’impostazione. Riprova.', pt: 'Não foi possível guardar a definição. Tente novamente.', zh: '无法保存设置。请重试。', ja: '設定を保存できませんでした。もう一度お試しください。', ko: '설정을 저장할 수 없습니다. 다시 시도하세요.' },
    });
  }

  function validRange(range) { return RANGES.includes(range) ? range : '24h'; }

  function fmt(value, unit) {
    if (!Number.isFinite(value)) return '--';
    return unit === 'rpm' ? String(Math.round(value)) : value.toFixed(1);
  }

  /* "… ago" text for the bucket `back` positions before the last one (step in seconds). */
  function agoText(back, stepS, translate) {
    const t = tr(translate);
    const secs = Math.max(0, Math.round(back * stepS));
    if (secs < 60) return t('chart.now');
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    if (days >= 1) return t('lt.ago_dh', { d: days, h: hours });
    return t('lt.ago_hm', { h: hours, m: Math.floor((secs % 3600) / 60) });
  }

  /* `history_store query` result -> view model (no DOM). */
  function viewModel(result, range, translate) {
    const t = tr(translate);
    range = validRange(range);
    if (!result || result.ok === false) {
      return { ok: false, error: (result && result.err) || '?', charts: [], disks: [], rows: 0 };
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
    // Per-disk temperature (live sensors only), one chart per disk, same buckets as the rest.
    const disks = (Array.isArray(result.disks) ? result.disks : []).slice(0, MAX_DISK_CHARTS)
      .filter((d) => d && typeof d.disk === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(d.disk))
      .map((d) => {
        const values = (Array.isArray(d.avg) ? d.avg : []).map((v) => (Number.isFinite(v) ? v : null));
        const st = d.stats || {};
        const hasData = values.some((v) => v !== null);
        const model = typeof d.model === 'string' && d.model.trim() ? d.model.trim().slice(0, 64) : '';
        return {
          metric: 'disk-' + d.disk, color: '--okstate', values, hasData,
          label: t('lt.disk_temp', { name: model ? `${model} (${d.disk})` : d.disk }),
          opts: { unit: '°C', keepAll: true, axisLeft: t('lt.axis_' + range), stepS: step },
          statsText: hasData
            ? t('lt.stats', { min: fmt(st.min, '°C'), avg: fmt(st.avg, '°C'), max: fmt(st.max, '°C') })
            : t('lt.no_data'),
        };
      });
    const rows = Number.isFinite(result.rows) ? result.rows : 0;
    return {
      ok: true, range, rows, step, charts, disks,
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
      '<button class="ghost modal-close" type="button" id="lt-close"></button>' +
      '<h3 id="lt-title"></h3><p class="sub" id="lt-sub"></p>' +
      '<div class="lt-toolbar"><div class="v25-segs" role="group" id="lt-range">' +
      RANGES.map((r) => `<button type="button" class="hist-seg-btn v25-seg" data-range="${r}" aria-pressed="false"></button>`).join('') +
      '</div><button type="button" class="v25-btn" id="lt-export"></button></div>' +
      '<p class="lt-status" id="lt-status" role="status" aria-live="polite"></p>' +
      '<button type="button" class="v25-btn hidden" id="lt-retry" data-i18n="config.retry"></button>' +
      '<div id="lt-body">' +
      '<div class="chart-row grid2 lt-charts">' +
      CHARTS.map(([metric]) =>
        `<div class="chart" data-lt="${metric}"><label></label><small class="lt-stats"></small><canvas id="lt-chart-${metric}"></canvas></div>`).join('') +
      '</div>' +
      '<h4 class="lt-disks-title hidden" id="lt-disks-title"></h4>' +
      '<div class="chart-row grid2 lt-charts" id="lt-disks"></div></div>' +
      '<div class="lt-settings"><label class="check-row" for="lt-enabled"><input type="checkbox" id="lt-enabled"> <span id="lt-enabled-label"></span></label>' +
      '<label class="lt-retention"><span id="lt-retention-label"></span> <select id="lt-retention"></select></label></div>' +
      '</div>';
    document.body.appendChild(modal);
    $m('#lt-range').addEventListener('click', (e) => {
      const b = e.target.closest('[data-range]');
      if (b) load(b.dataset.range);
    });
    $m('#lt-retry').addEventListener('click', () => { $m('#lt-close').focus(); load(); });
    $m('#lt-export').addEventListener('click', exportCsv);
    $m('#lt-close').addEventListener('click', close);
    $m('#lt-enabled').addEventListener('change', saveSettings);
    $m('#lt-retention').addEventListener('change', saveSettings);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    document.addEventListener('keydown', (e) => {
      if (modal && !modal.classList.contains('hidden') && e.key === 'Escape') { e.preventDefault?.(); close(); }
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
      b.classList[b.dataset.range === range ? 'add' : 'remove']('on');
    });
    $m('#lt-export').textContent = t('lt.export');
    $m('#lt-close').textContent = t('common.close');
    $m('#lt-retry').textContent = t('config.retry');
    $m('#lt-enabled-label').textContent = t('lt.enabled');
    $m('#lt-retention-label').textContent = t('lt.retention');
  }

  function isOpen() { return !!modal && !modal.classList.contains('hidden'); }

  /* Repaints from the last raw result (so a language change retranslates everything). */
  function render() {
    if (!lastResult) return;
    const t = tr();
    const view = viewModel(lastResult, range);
    texts();
    $m('#lt-sub').textContent = view.ok ? t('lt.sub', { n: view.rows }) : '';
    // Turned off wins over empty: an empty history must not promise rows that are not being saved.
    const status = !view.ok ? t('lt.load_failed', { err: view.error })
      : !view.enabled ? t('lt.disabled_note') : (view.empty ? t('lt.empty') : '');
    $m('#lt-status').textContent = status;
    show('#lt-retry', !view.ok);
    show('#lt-body', view.ok && !view.empty); // before drawing: a hidden canvas has no width
    canSave(view.ok);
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
    renderDisks(view.disks || []);
  }

  function show(sel, on) { $m(sel).classList[on ? 'remove' : 'add']('hidden'); }

  /* The switch and the retention show the saved values only after a good read. */
  function canSave(on) {
    $m('#lt-enabled').disabled = !on;
    $m('#lt-retention').disabled = !on;
  }

  /* One chart per disk; the boxes are rebuilt only when the set of disks changes. */
  function renderDisks(disks) {
    const holder = $m('#lt-disks');
    const title = $m('#lt-disks-title');
    title.textContent = tr()('lt.disks_title');
    if (disks.length) title.classList.remove('hidden'); else title.classList.add('hidden');
    const key = disks.map((d) => d.metric).join('|');
    if (holder.dataset.key !== key) {
      holder.dataset.key = key;
      // metric is "disk-" + a name already checked against [A-Za-z0-9_-]
      holder.innerHTML = disks.map((d) =>
        `<div class="chart" data-lt="${esc(d.metric)}"><label></label><small class="lt-stats"></small><canvas id="lt-chart-${esc(d.metric)}"></canvas></div>`).join('');
      if (typeof root.wireChartHover === 'function') disks.forEach((d) => root.wireChartHover('lt-chart-' + d.metric, '°C'));
    }
    for (const d of disks) {
      const box = holder.querySelector(`[data-lt="${d.metric}"]`);
      if (!box) continue;
      box.querySelector('label').textContent = d.label;
      box.querySelector('.lt-stats').textContent = d.statsText;
      const opts = { ...d.opts, agoFn: (back) => agoText(back, d.opts.stepS) };
      if (typeof root.drawChart === 'function') root.drawChart(box.querySelector('canvas'), d.values, cssVar(d.color), opts);
    }
  }

  async function load(next) {
    range = validRange(next || range);
    const request = ++generation;
    lastResult = null; // the charts of another range are not this range's
    texts();
    $m('#lt-status').textContent = tr()('lt.loading');
    $m('#lt-sub').textContent = '';
    show('#lt-retry', false);
    show('#lt-body', false);
    canSave(false);
    const paint = (result) => {
      if (request !== generation || !isOpen()) return;
      lastResult = result || { ok: false };
      render();
    };
    // After 10 s it stops looking like loading; a good answer that comes later is still painted.
    const late = typeof setTimeout === 'function' ? setTimeout(() => paint(null), 10000) : null;
    let result;
    try {
      result = await root.rog.historyQuery(range);
    } catch (err) {
      result = { ok: false, err: String((err && err.message) || err) };
    }
    if (late !== null) clearTimeout(late);
    paint(result);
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
    // From the menu the trigger is a button nobody can see: the focus goes back to where it was.
    const usable = trigger && (!trigger.getClientRects || trigger.getClientRects().length > 0);
    const from = usable ? trigger : document.activeElement;
    // An option of a menu that has just closed cannot take the focus: its button does.
    const menu = from && from.closest && from.closest('[role="menu"]');
    const menuButton = menu && document.querySelector(`[aria-controls="${menu.id}"]`);
    if (modal.classList.contains('hidden')) returnFocus = menuButton || from;
    modal.classList.remove('hidden');
    texts();
    $m('#lt-close').focus({ preventScroll: true }); // the dialog opens at its top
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
