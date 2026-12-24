/*
 * v25 Memory page: RAM usage history, stacked memory composition bar,
 * swap usage history, and right-hand live stats & specifications.
 * Classic IIFE exposing window.RogV25PageMem and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FALLBACK_GRAPH = typeof require === 'function' ? (() => {
    try { return require('./v25-graph.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_SHELL = typeof require === 'function' ? (() => {
    try { return require('./v25-shell.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_I18N = typeof require === 'function' ? (() => {
    try { return require('./v25-i18n.js'); } catch (_) { return null; }
  })() : null;

  const HIST_CAPACITY = 180;

  const I18N_FALLBACKS = {
    'mem.title': { en: 'Memory', es: 'Memoria' },
    'mem.sub_fmt': { en: '{total} GiB {type}', es: '{total} GiB {type}' },
    'mem.sub_plain': { en: '{total} GiB', es: '{total} GiB' },
    'mem.graph_usage': { en: 'Memory usage', es: 'Uso de memoria' },
    'mem.graph_swap': { en: 'Swap', es: 'Swap' },
    'mem.comp_aria': { en: 'Memory composition', es: 'Composición de memoria' },
    'mem.comp_used': { en: 'In use', es: 'En uso' },
    'mem.comp_buffers': { en: 'Buffers', es: 'Búferes' },
    'mem.comp_cached': { en: 'Cached', es: 'En caché' },
    'mem.comp_free': { en: 'Free', es: 'Libre' },
    'mem.stats_title': { en: 'Live stats', es: 'Métricas actuales' },
    'mem.specs_title': { en: 'Specifications', es: 'Especificaciones' },
    'mem.stat_in_use': { en: 'In use', es: 'En uso' },
    'mem.stat_available': { en: 'Available', es: 'Disponible' },
    'mem.stat_committed': { en: 'Committed', es: 'Comprometida' },
    'mem.stat_cached': { en: 'Cached', es: 'En caché' },
    'mem.stat_swap': { en: 'Swap', es: 'Swap' },
    'mem.stat_zram': { en: 'zram', es: 'zram' },
    'mem.zram_active': { en: 'Active', es: 'Activo' },
    'mem.zram_fmt': { en: '{gb} GiB · {ratio}×', es: '{gb} GiB · {ratio}×' },
    'mem.spec_speed': { en: 'Speed', es: 'Velocidad' },
    'mem.spec_slots': { en: 'Slots used', es: 'Ranuras usadas' },
    'mem.slots_fmt': { en: '{used} of {total}', es: '{used} de {total}' },
    'mem.spec_type': { en: 'Type', es: 'Tipo' },
    'mem.spec_form_factor': { en: 'Form factor', es: 'Factor de forma' },
    'mem.spec_buffers': { en: 'Buffers', es: 'Búferes' },
    'mem.spec_hw_reserved': { en: 'Hardware reserved', es: 'Reservada por hardware' },
    'mem.spec_shared': { en: 'Shared', es: 'Compartida' },
    'mem.spec_boot_hours': { en: 'Power-on hours', es: 'Horas encendida' },
    'mem.boot_hours_val': { en: '{h} h · journalctl --list-boots', es: '{h} h · journalctl --list-boots' },
    'mem.boot_hours_tip': {
      en: 'Summed from retained OS boot logs (journalctl --list-boots), including suspend/sleep. RAM modules do not track operating hours.',
      es: 'Suma de arranques conservados en el diario del SO (journalctl --list-boots), incluida la suspensión. Los módulos de RAM no registran horas de uso.',
    },
    'mem.spec_spd_date': { en: 'SPD manufacture date', es: 'Fecha SPD de fabricación' },
    'mem.no_data': { en: '—', es: '—' },
  };

  const TEXT = {
    'mem.spec_speed_rated': {
      en: 'Module ratings', es: 'Máximo de cada módulo', fr: 'Vitesses des barrettes', it: 'Velocità dei moduli',
      pt: 'Máximo dos módulos', zh: '内存条标称', ja: 'モジュール定格', ko: '모듈 정격',
    },
    'mem.modules_title': {
      en: 'Memory modules', es: 'Módulos de memoria', fr: 'Barrettes mémoire', it: 'Moduli di memoria',
      pt: 'Módulos de memória', zh: '内存条', ja: 'メモリモジュール', ko: '메모리 모듈',
    },
    'mem.module_n': {
      en: 'Module {n}', es: 'Módulo {n}', fr: 'Barrette {n}', it: 'Modulo {n}',
      pt: 'Módulo {n}', zh: '内存条 {n}', ja: 'モジュール {n}', ko: '모듈 {n}',
    },
    'mem.not_read': {
      en: 'Could not be read', es: 'No se pudo leer', fr: 'Lecture impossible', it: 'Non leggibile',
      pt: 'Não foi possível ler', zh: '无法读取', ja: '読み取れません', ko: '읽을 수 없음',
    },
    'mem.log_denied': {
      en: 'Log not readable', es: 'Registro sin acceso', fr: 'Journal inaccessible', it: 'Registro inaccessibile',
      pt: 'Registro sem acesso', zh: '无法读取日志', ja: 'ログを読めません', ko: '로그를 읽을 수 없음',
    },
  };
  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function numOrNull(v) {
    return isNum(v) ? (v === 0 ? 0 : v) : null;
  }

  function strOrNull(v) {
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }

  function clampPct(v) {
    return isNum(v) ? Math.max(0, Math.min(100, v)) : 0;
  }

  function esc(value) {
    if (root && root.RogUiUtils && typeof root.RogUiUtils.escapeHtml === 'function') {
      return root.RogUiUtils.escapeHtml(value);
    }
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function currentLang(doc) {
    try {
      if (root && root.i18n && typeof root.i18n.get === 'function') {
        const l = root.i18n.get();
        if (l) return String(l).slice(0, 2).toLowerCase();
      }
      if (root && root.RogI18n && typeof root.RogI18n.getLang === 'function') {
        const l = root.RogI18n.getLang();
        if (l) return String(l).slice(0, 2).toLowerCase();
      }
      const d = doc || (typeof document !== 'undefined' ? document : null);
      const lang = d && d.documentElement && (
        d.documentElement.lang
        || (typeof d.documentElement.getAttribute === 'function' && d.documentElement.getAttribute('lang'))
      );
      if (lang) return String(lang).slice(0, 2).toLowerCase();
    } catch (_) { /* ignore */ }
    return 'en';
  }

  function formatVars(template, vars) {
    if (!vars || typeof vars !== 'object') return String(template);
    return String(template).replace(/\{(\w+)\}/g, (m, k) => (
      vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m
    ));
  }

  function tr(translateFn, key, vars, doc) {
    if (typeof translateFn === 'function') {
      const out = translateFn(key, vars && typeof vars === 'object' ? vars : undefined);
      if (typeof out === 'string' && out && out !== key) return formatVars(out, vars);
    }
    const lang = currentLang(doc);
    const i18nStrings = (root && root.RogV25I18n && root.RogV25I18n.V25_STRINGS)
      || (FALLBACK_I18N && FALLBACK_I18N.V25_STRINGS);
    if (i18nStrings && i18nStrings[lang] && i18nStrings[lang][key]) {
      return formatVars(i18nStrings[lang][key], vars);
    }
    const entry = I18N_FALLBACKS[key] || TEXT[key];
    const fb = typeof entry === 'string' ? entry : ((entry && (entry[lang] || entry.en)) || '');
    return fb ? formatVars(fb, vars) : key;
  }

  function group3(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function fmtGib(gb, decimals = 2) {
    if (!isNum(gb) || gb < 0) return null;
    return `${gb.toFixed(decimals)} GiB`;
  }

  function fmtMemSize(gb) {
    if (!isNum(gb) || gb < 0) return null;
    if (gb > 0 && gb < 1) return `${Math.round(gb * 1024)} MiB`;
    return `${gb.toFixed(2)} GiB`;
  }

  function fmtTotalGib(gb) {
    if (!isNum(gb) || gb <= 0) return null;
    return Number.isInteger(gb) ? String(gb) : gb.toFixed(1).replace(/\.0$/, '');
  }

  function iconSvg(shell, name, size) {
    if (shell && typeof shell.iconSvg === 'function') return shell.iconSvg(name, size);
    const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 14;
    const path = 'M8 8m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M8 7v4.5M8 4.6h.01';
    return `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"></path></svg>`;
  }

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function setSegment(el, pct) {
    if (!el) return;
    const widthVal = `${clampPct(pct)}%`;
    if (el.style && typeof el.style === 'object') {
      el.style.width = widthVal;
      el.style.borderRight = pct > 0 ? '' : 'none';
    } else if (typeof el.setAttribute === 'function') {
      el.setAttribute('style', pct > 0 ? `width: ${widthVal}` : `width: ${widthVal}; border-right: none`);
    }
  }

  function extractMemModel(snapshot) {
    const snap = unwrapSnapshot(snapshot);
    const sys = snap && snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const provFields = snap && snap.provenance && Array.isArray(snap.provenance.fields)
      ? snap.provenance.fields
      : [];

    const totalGb = numOrNull(sys.ram_total_gb);
    const hasTotal = totalGb !== null && totalGb > 0;
    const usedGb = hasTotal ? numOrNull(sys.ram_used_gb) : null;
    const availableGb = hasTotal ? numOrNull(sys.ram_available_gb) : null;
    const buffersGb = hasTotal ? numOrNull(sys.ram_buffers_gb) : null;
    const cachedGb = hasTotal ? numOrNull(sys.ram_cached_gb) : null;

    let usedPct = 0;
    let bufPct = 0;
    let cachedPct = 0;
    let freePct = 0;
    if (hasTotal && usedGb !== null) {
      usedPct = clampPct((usedGb / totalGb) * 100);
      const rem1 = Math.max(0, 100 - usedPct);
      bufPct = buffersGb !== null ? Math.min(rem1, clampPct((buffersGb / totalGb) * 100)) : 0;
      const rem2 = Math.max(0, rem1 - bufPct);
      cachedPct = cachedGb !== null ? Math.min(rem2, clampPct((cachedGb / totalGb) * 100)) : 0;
      freePct = Math.max(0, 100 - usedPct - bufPct - cachedPct);
    }

    const swapTotalGb = numOrNull(sys.swap_total_gb);
    const swapUsedGb = numOrNull(sys.swap_used_gb);
    const bootField = provFields.find((f) => f && f.id === 'system_boot_hours');
    const spdField = provFields.find((f) => f && f.id === 'ram_spd_date');
    const bootDenied = provFields.some((f) => f && f.id === 'boot_count' && f.note === 'journal_no_access');
    const rated = Array.isArray(sys.mem_speed_rated_mts) ? sys.mem_speed_rated_mts.filter(isNum) : [];
    const modules = (Array.isArray(sys.mem_modules) ? sys.mem_modules : [])
      .filter((m) => m && isNum(m.size_gb));
    const spdDate = (spdField && strOrNull(String(spdField.value ?? '')))
      || strOrNull(sys.spd_date)
      || strOrNull(sys.ram_spd_date);

    return {
      hasTotal,
      totalGb: hasTotal ? totalGb : null,
      usedGb,
      availableGb,
      buffersGb,
      cachedGb,
      committedGb: numOrNull(sys.committed_gb),
      commitLimitGb: numOrNull(sys.commit_limit_gb),
      swapTotalGb,
      swapUsedGb,
      zramActive: Boolean(sys.zram_active),
      zramUsedGb: numOrNull(sys.zram_used_gb),
      zramRatio: numOrNull(sys.zram_ratio),
      composition: {
        usedPct: Math.round(usedPct * 10) / 10,
        bufPct: Math.round(bufPct * 10) / 10,
        cachedPct: Math.round(cachedPct * 10) / 10,
        freePct: Math.round(freePct * 10) / 10,
      },
      specs: {
        speedMts: numOrNull(sys.mem_speed_mts),
        slotsUsed: Number.isInteger(sys.mem_slots_used) ? sys.mem_slots_used : null,
        slotsTotal: Number.isInteger(sys.mem_slots_total) ? sys.mem_slots_total : null,
        type: strOrNull(sys.mem_type),
        formFactor: strOrNull(sys.mem_form_factor),
        buffersGb,
        hwReservedMb: numOrNull(sys.hw_reserved_mb),
        sharedGb: numOrNull(sys.shared_gb),
        bootHours: bootField && isNum(bootField.value) ? bootField.value : null,
        bootDenied,
        // the log is read in the background: its figures join the snapshot about a minute in
        bootPending: provFields.length > 0 && !provFields.some((f) => f && f.id === 'boot_count'),
        spdDate,
        speedRated: rated,
        unread: sys.mem_dmi_failed === true,
      },
      modules,
    };
  }

  const STAT_KEYS = [
    ['in_use', 'mem.stat_in_use'],
    ['available', 'mem.stat_available'],
    ['committed', 'mem.stat_committed'],
    ['cached', 'mem.stat_cached'],
    ['swap', 'mem.stat_swap'],
    ['zram', 'mem.stat_zram'],
  ];

  const SPEC_KEYS = [
    ['speed', 'mem.spec_speed'],
    ['speed_rated', 'mem.spec_speed_rated'],
    ['slots', 'mem.spec_slots'],
    ['type', 'mem.spec_type'],
    ['form_factor', 'mem.spec_form_factor'],
    ['buffers', 'mem.spec_buffers'],
    ['hw_reserved', 'mem.spec_hw_reserved'],
    ['shared', 'mem.spec_shared'],
    ['boot_hours', 'mem.spec_boot_hours'],
    ['spd_date', 'mem.spec_spd_date'],
  ];

  function renderPageSkeleton(tFn, doc, shellApi) {
    const statCells = STAT_KEYS.map(([id, key]) => (
      `<div class="v25-stat-cell" data-v25-mem-row="${id}">`
      + `<span class="v25-lb" data-v25-mem-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-stat-val" data-v25-mem="stat-${id}">—</span>`
      + '</div>'
    )).join('');

    const bootTip = tr(tFn, 'mem.boot_hours_tip', null, doc);
    const infoBtn = `<button type="button" class="v25-sum-info" data-v25-mem="boot-tip" title="${esc(bootTip)}" aria-label="${esc(bootTip)}">${iconSvg(shellApi, 'info', 14)}</button>`;

    const specRows = SPEC_KEYS.map(([id, key]) => {
      const tipHtml = id === 'boot_hours' ? ` ${infoBtn}` : '';
      return `<div class="v25-kv-row" data-v25-mem-row="${id}"${id === 'speed_rated' ? ' hidden' : ''}>`
        + `<dt class="v25-kv-key"><span data-v25-mem-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>${tipHtml}</dt>`
        + `<dd class="v25-kv-val" data-v25-mem="spec-${id}">—</dd>`
        + '</div>';
    }).join('');

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-mem-lbl="mem.title">${esc(tr(tFn, 'mem.title', null, doc))}</h1>`
      + '<span class="v25-page-sub" data-v25-mem="subtitle">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div data-v25-mem-graph="usage"></div>'
      + '<div class="v25-mem-comp" data-v25-mem="comp-bar" role="img" aria-label="Memory composition">'
      + '<div class="v25-mem-seg-used" data-v25-mem="seg-used" style="width: 0%"></div>'
      + '<div class="v25-mem-seg-buf" data-v25-mem="seg-buf" style="width: 0%"></div>'
      + '<div class="v25-mem-seg-cached" data-v25-mem="seg-cached" style="width: 0%"></div>'
      + '<div class="v25-mem-seg-free"></div>'
      + '</div>'
      + '<div class="v25-mem-legend">'
      + '<span class="v25-mem-legend-items">'
      + `<span class="v25-mem-legend-item"><span class="v25-mem-swatch v25-mem-swatch-used" aria-hidden="true"></span><span data-v25-mem-lbl="mem.comp_used">${esc(tr(tFn, 'mem.comp_used', null, doc))}</span></span>`
      + `<span class="v25-mem-legend-item"><span class="v25-mem-swatch v25-mem-swatch-buf" aria-hidden="true"></span><span data-v25-mem-lbl="mem.comp_buffers">${esc(tr(tFn, 'mem.comp_buffers', null, doc))}</span></span>`
      + `<span class="v25-mem-legend-item"><span class="v25-mem-swatch v25-mem-swatch-cached" aria-hidden="true"></span><span data-v25-mem-lbl="mem.comp_cached">${esc(tr(tFn, 'mem.comp_cached', null, doc))}</span></span>`
      + '</span>'
      + `<span class="v25-mem-legend-item"><span class="v25-mem-swatch" aria-hidden="true"></span><span data-v25-mem-lbl="mem.comp_free">${esc(tr(tFn, 'mem.comp_free', null, doc))}</span></span>`
      + '</div>'
      + '<div data-v25-mem-graph="swap"></div>'
      + '</section>'
      + '<section class="v25-card" data-v25-mem-row="modules" hidden>'
      + `<h2 class="v25-ch" data-v25-mem-lbl="mem.modules_title">${esc(tr(tFn, 'mem.modules_title', null, doc))}</h2>`
      + '<dl class="v25-kv-list" data-v25-mem="modules"></dl>'
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-mem-lbl="mem.stats_title">${esc(tr(tFn, 'mem.stats_title', null, doc))}</h2>`
      + `<div class="v25-stat-grid">${statCells}</div>`
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-mem-lbl="mem.specs_title">${esc(tr(tFn, 'mem.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createMemPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById('page-mem')) || null;
    if (!container) throw new TypeError('createMemPage requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createMemPage');
    const shellApi = opts.shell || (root && root.RogV25Shell) || FALLBACK_SHELL;
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let lastSnapshot = opts.snapshot || null;
    const buffers = {
      usage: graphApi.createRingBuffer(HIST_CAPACITY),
      swap: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    container.innerHTML = renderPageSkeleton(translateFn, doc, shellApi);
    const users = root && root.RogV25MemoryUsers ? root.RogV25MemoryUsers.create({
      container: container.querySelector('.v25-split-main'),
      target: 'ram',
      document: doc,
      window: win,
      t: translateFn,
    }) : null;

    const refs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-mem]')) {
        refs[el.getAttribute('data-v25-mem')] = el;
      }
    }

    const rows = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-mem-row]')) {
        rows[el.getAttribute('data-v25-mem-row')] = el;
      }
    }
    let modulesHtml = '';

    const usageHost = container.querySelector('[data-v25-mem-graph="usage"]');
    const swapHost = container.querySelector('[data-v25-mem-graph="swap"]');
    const usageCtrl = usageHost ? graphApi.createGraphController(usageHost, {
      document: doc,
      resource: 'mem',
      height: 190,
      min: 0,
      max: 16,
      tl: tr(translateFn, 'mem.graph_usage', null, doc),
      tr: '—',
    }) : null;
    const swapCtrl = swapHost ? graphApi.createGraphController(swapHost, {
      document: doc,
      resource: 'mem',
      height: 76,
      min: 0,
      max: 1,
      tl: tr(translateFn, 'mem.graph_swap', null, doc),
      tr: '1 GiB',
    }) : null;

    function renderModel(model) {
      const noData = tr(translateFn, 'mem.no_data', null, doc);
      if (refs.subtitle) {
        const totStr = fmtTotalGib(model.totalGb);
        if (totStr && model.specs.type) {
          refs.subtitle.textContent = tr(translateFn, 'mem.sub_fmt', { total: totStr, type: model.specs.type }, doc);
        } else if (totStr) {
          refs.subtitle.textContent = tr(translateFn, 'mem.sub_plain', { total: totStr }, doc);
        } else {
          refs.subtitle.textContent = noData;
        }
      }

      setSegment(refs['seg-used'], model.composition.usedPct);
      setSegment(refs['seg-buf'], model.composition.bufPct);
      setSegment(refs['seg-cached'], model.composition.cachedPct);

      if (refs['stat-in_use']) refs['stat-in_use'].textContent = fmtGib(model.usedGb) || noData;
      if (refs['stat-available']) refs['stat-available'].textContent = fmtGib(model.availableGb) || noData;
      if (refs['stat-committed']) {
        if (isNum(model.committedGb) && isNum(model.commitLimitGb)) {
          refs['stat-committed'].textContent = `${model.committedGb.toFixed(1)} / ${model.commitLimitGb.toFixed(1).replace(/\.0$/, '')} GiB`;
        } else {
          refs['stat-committed'].textContent = fmtGib(model.committedGb, 1) || noData;
        }
      }
      if (refs['stat-cached']) refs['stat-cached'].textContent = fmtGib(model.cachedGb) || noData;
      if (refs['stat-swap']) {
        if (isNum(model.swapTotalGb) && model.swapTotalGb > 0 && isNum(model.swapUsedGb)) {
          const tot = Number.isInteger(model.swapTotalGb) ? String(model.swapTotalGb) : model.swapTotalGb.toFixed(1);
          refs['stat-swap'].textContent = `${model.swapUsedGb.toFixed(2)} / ${tot} GiB`;
        } else {
          refs['stat-swap'].textContent = noData;
        }
      }
      if (refs['stat-zram']) {
        if (isNum(model.zramUsedGb) && isNum(model.zramRatio)) {
          refs['stat-zram'].textContent = tr(translateFn, 'mem.zram_fmt', {
            gb: model.zramUsedGb.toFixed(1),
            ratio: model.zramRatio.toFixed(1),
          }, doc);
        } else if (model.zramActive) {
          refs['stat-zram'].textContent = tr(translateFn, 'mem.zram_active', null, doc);
        } else {
          refs['stat-zram'].textContent = noData;
        }
      }

      const sp = model.specs;
      if (refs['spec-speed']) refs['spec-speed'].textContent = isNum(sp.speedMts) ? `${group3(sp.speedMts)} MT/s` : noData;
      if (refs['spec-slots']) {
        if (sp.slotsUsed !== null && sp.slotsTotal !== null) {
          refs['spec-slots'].textContent = tr(translateFn, 'mem.slots_fmt', { used: sp.slotsUsed, total: sp.slotsTotal }, doc);
        } else {
          refs['spec-slots'].textContent = sp.slotsUsed !== null ? String(sp.slotsUsed) : noData;
        }
      }
      if (refs['spec-type']) refs['spec-type'].textContent = sp.type || noData;
      if (refs['spec-form_factor']) refs['spec-form_factor'].textContent = sp.formFactor || noData;
      if (refs['spec-buffers']) refs['spec-buffers'].textContent = fmtMemSize(sp.buffersGb) || noData;
      if (refs['spec-hw_reserved']) refs['spec-hw_reserved'].textContent = isNum(sp.hwReservedMb) ? `${group3(sp.hwReservedMb)} MiB` : noData;
      if (refs['spec-shared']) refs['spec-shared'].textContent = fmtMemSize(sp.sharedGb) || noData;
      if (refs['spec-boot_hours']) {
        // one line: only the hours show; the (i) button says where they come from
        const [hours, source] = (isNum(sp.bootHours)
          ? tr(translateFn, 'mem.boot_hours_val', { h: group3(sp.bootHours) }, doc)
          : noData).split(' · ');
        refs['spec-boot_hours'].textContent = hours;
        if (source) {
          const hidden = doc.createElement('span');
          hidden.hidden = true;
          hidden.textContent = ` · ${source}`;
          refs['spec-boot_hours'].appendChild(hidden);
        }
      }
      if (refs['spec-spd_date']) refs['spec-spd_date'].textContent = sp.spdDate || noData;
      if (refs['spec-speed_rated']) {
        refs['spec-speed_rated'].textContent = sp.speedRated.length
          ? `${sp.speedRated.map(group3).join(' · ')} MT/s` : noData;
      }
      if (sp.unread) {
        const why = tr(translateFn, 'mem.not_read', null, doc);
        for (const id of ['speed', 'slots', 'type', 'form_factor', 'hw_reserved']) {
          if (refs[`spec-${id}`]) refs[`spec-${id}`].textContent = why;
        }
      }
      if (sp.bootHours === null && sp.bootDenied && refs['spec-boot_hours']) {
        refs['spec-boot_hours'].textContent = tr(translateFn, 'mem.log_denied', null, doc);
      }

      const html = model.modules.map((m, i) => {
        const name = [m.maker, m.part].filter((v) => strOrNull(v)).join(' · ')
          || tr(translateFn, 'mem.module_n', { n: i + 1 }, doc);
        const facts = [`${fmtTotalGib(m.size_gb)} GiB`, isNum(m.speed_mts) ? `${group3(m.speed_mts)} MT/s` : null];
        return `<div class="v25-kv-row"><dt class="v25-kv-key">${esc(name)}</dt>`
          + `<dd class="v25-kv-val">${esc(facts.filter(Boolean).join(' · '))}</dd></div>`;
      }).join('');
      // rewritten only when it changes, not on every tick
      if (refs.modules && html !== modulesHtml) {
        modulesHtml = html;
        refs.modules.innerHTML = html;
      }

      // a row this computer has nothing for leaves; while nothing was read at all, every row stays
      const firmware = (value) => value === null && !sp.unread;
      const gone = {
        committed: model.committedGb === null,
        zram: model.zramUsedGb === null && !model.zramActive,
        speed: firmware(sp.speedMts),
        slots: firmware(sp.slotsUsed),
        type: firmware(sp.type),
        form_factor: firmware(sp.formFactor),
        hw_reserved: firmware(sp.hwReservedMb),
        shared: sp.sharedGb === null,
        boot_hours: sp.bootHours === null && !sp.bootDenied && !sp.bootPending,
        spd_date: !sp.spdDate,
      };
      for (const [id, missing] of Object.entries(gone)) {
        if (rows[id]) rows[id].hidden = model.hasTotal && missing;
      }
      if (rows.speed_rated) rows.speed_rated.hidden = sp.speedRated.length < 2;
      if (rows.modules) rows.modules.hidden = !model.modules.length;
    }

    function renderGraphs(model) {
      const noData = tr(translateFn, 'mem.no_data', null, doc);
      if (usageCtrl) {
        const ceil = model.hasTotal ? model.totalGb : 1;
        const totStr = fmtTotalGib(model.totalGb);
        usageCtrl.setLabels({ tr: totStr ? `${totStr} GiB` : noData });
        usageCtrl.update(buffers.usage.slice(HIST_CAPACITY), null, { max: ceil });
      }
      if (swapCtrl) {
        const swapCeil = isNum(model.swapTotalGb) && model.swapTotalGb > 0 ? model.swapTotalGb : 1;
        const swapLbl = isNum(model.swapTotalGb) && model.swapTotalGb > 0
          ? `${fmtTotalGib(model.swapTotalGb)} GiB`
          : '1 GiB';
        swapCtrl.setLabels({ tr: swapLbl });
        swapCtrl.update(buffers.swap.slice(HIST_CAPACITY), null, { max: swapCeil });
      }
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractMemModel(lastSnapshot);
      const shouldPush = !updateOpts || updateOpts.push !== false;
      if (shouldPush) {
        buffers.usage.push(model.usedGb);
        buffers.swap.push(isNum(model.swapTotalGb) && model.swapTotalGb > 0 ? model.swapUsedGb : null);
      }
      renderModel(model);
      renderGraphs(model);
      return model;
    }

    function refreshLabels() {
      if (users) users.refreshLabels();
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-mem-lbl]')) {
          const k = el.getAttribute('data-v25-mem-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      if (refs['comp-bar']) {
        refs['comp-bar'].setAttribute('aria-label', tr(translateFn, 'mem.comp_aria', null, doc));
      }
      if (refs['boot-tip']) {
        const bootTip = tr(translateFn, 'mem.boot_hours_tip', null, doc);
        refs['boot-tip'].setAttribute('title', bootTip);
        refs['boot-tip'].setAttribute('aria-label', bootTip);
      }
      if (usageCtrl) usageCtrl.setLabels({ tl: tr(translateFn, 'mem.graph_usage', null, doc) });
      if (swapCtrl) swapCtrl.setLabels({ tl: tr(translateFn, 'mem.graph_swap', null, doc) });
      const model = extractMemModel(lastSnapshot);
      renderModel(model);
      renderGraphs(model);
    }

    if (refs['comp-bar']) {
      refs['comp-bar'].setAttribute('aria-label', tr(translateFn, 'mem.comp_aria', null, doc));
    }
    if (opts.snapshot) {
      update(opts.snapshot, { push: true });
    } else {
      const emptyModel = extractMemModel(null);
      renderModel(emptyModel);
      renderGraphs(emptyModel);
    }

    return {
      buffers,
      update,
      refreshLabels,
      destroy() {
        if (users) users.destroy();
        if (usageCtrl) usageCtrl.destroy();
        if (swapCtrl) swapCtrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  function renderMemPage(opts) {
    return createMemPage(opts);
  }

  const api = {
    I18N_FALLBACKS,
    extractMemModel,
    createMemPage,
    renderMemPage,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageMem = api;
})(typeof window !== 'undefined' ? window : null);
