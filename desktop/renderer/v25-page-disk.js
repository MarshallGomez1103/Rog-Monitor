/*
 * v25 Disk page: supports arbitrary dynamic disk index (0, 1, 2, ...),
 * dual-series Read/Write throughput graph (MB/s), activity graph (%),
 * capacity/filesystem/mount specs, and SMART panel with on-demand pkexec refresh.
 * Classic IIFE exposing window.RogV25PageDisk and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FALLBACK_GRAPH = typeof require === 'function' ? (() => {
    try { return require('./v25-graph.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_I18N = typeof require === 'function' ? (() => {
    try { return require('./v25-i18n.js'); } catch (_) { return null; }
  })() : null;

  const HIST_CAPACITY = 180;
  const THROUGHPUT_STEPS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

  const I18N_FALLBACKS = {
    'disk.title_n': { en: 'Disk {n}', es: 'Disco {n}' },
    'disk.graph_throughput': { en: 'Read & write throughput', es: 'Velocidad de lectura y escritura' },
    'disk.throughput_legend': { en: 'Read (solid) · Write (dashed)', es: 'Lectura (sólida) · Escritura (discontinua)' },
    'disk.graph_activity': { en: 'Active time', es: 'Tiempo activo' },
    'disk.capacity_aria': { en: 'Disk space used', es: 'Espacio usado en disco' },
    'disk.capacity_fmt': { en: '{used} / {total} GB · {free} GB free', es: '{used} / {total} GB · {free} GB libres' },
    'disk.stats_title': { en: 'Live stats', es: 'Métricas actuales' },
    'disk.specs_title': { en: 'Specifications', es: 'Especificaciones' },
    'disk.smart_title': { en: 'SMART', es: 'SMART' },
    'disk.smart_refresh': { en: 'Read SMART', es: 'Leer SMART' },
    'disk.smart_loading': { en: 'Reading SMART…', es: 'Leyendo SMART…' },
    'disk.smart_passed': { en: 'Passed', es: 'Aprobado' },
    'disk.smart_failed': { en: 'Failed', es: 'Fallido' },
    'disk.smart_status': { en: 'Status', es: 'Estado' },
    'disk.smart_hours': { en: 'Power-on hours', es: 'Horas encendida' },
    'disk.smart_cycles': { en: 'Power cycles', es: 'Ciclos de encendido' },
    'disk.smart_unsafe': { en: 'Unsafe shutdowns', es: 'Apagados inseguros' },
    'disk.smart_written': { en: 'Data written', es: 'Datos escritos' },
    'disk.smart_wear': { en: 'Wear used', es: 'Desgaste usado' },
    'disk.smart_spare': { en: 'Available spare', es: 'Reserva disponible' },
    'disk.smart_media': { en: 'Media errors', es: 'Errores de medio' },
    'disk.smart_realloc': { en: 'Reallocated sectors', es: 'Sectores reasignados' },
    'disk.smart_pending': { en: 'Pending sectors', es: 'Sectores pendientes' },
    'disk.smart_uncorr': { en: 'Uncorrectable errors', es: 'Errores incorregibles' },
    'disk.smart_err_cancelled': { en: 'Authentication cancelled', es: 'Autenticación cancelada' },
    'disk.smart_err_denied': { en: 'Permission denied', es: 'Permiso denegado' },
    'disk.smart_err_unavailable': { en: 'SMART reader unavailable', es: 'Lector SMART no disponible' },
    'disk.smart_err_missing': { en: 'smartctl is not installed', es: 'smartctl no está instalado' },
    'disk.smart_err_generic': { en: 'SMART read failed: {err}', es: 'Error al leer SMART: {err}' },
    'disk.stat_read': { en: 'Read', es: 'Lectura' },
    'disk.stat_write': { en: 'Write', es: 'Escritura' },
    'disk.stat_busy': { en: 'Activity', es: 'Actividad' },
    'disk.stat_temp': { en: 'Temperature', es: 'Temperatura' },
    'disk.stat_read_iops': { en: 'Read IOPS', es: 'IOPS lectura' },
    'disk.stat_write_iops': { en: 'Write IOPS', es: 'IOPS escritura' },
    'disk.spec_device': { en: 'Device', es: 'Dispositivo' },
    'disk.spec_model': { en: 'Model', es: 'Modelo' },
    'disk.spec_capacity': { en: 'Capacity', es: 'Capacidad' },
    'disk.spec_used': { en: 'Used', es: 'Usado' },
    'disk.spec_free': { en: 'Free', es: 'Libre' },
    'disk.spec_fs': { en: 'Filesystem', es: 'Sistema de archivos' },
    'disk.spec_mount': { en: 'Mount point', es: 'Punto de montaje' },
    'disk.spec_type': { en: 'Interface', es: 'Interfaz' },
    'disk.no_data': { en: '—', es: '—' },
  };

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
    const entry = I18N_FALLBACKS[key];
    const fb = typeof entry === 'string' ? entry : ((entry && (entry[lang] || entry.en)) || '');
    return fb ? formatVars(fb, vars) : key;
  }

  function group3(n) {
    return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function resolveDiskEntry(snapshot, index = 0) {
    const idx = Number.isInteger(index) && index >= 0 ? index : 0;
    const snap = unwrapSnapshot(snapshot);
    if (!snap) return null;

    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const disksList = Array.isArray(sys.disks) && sys.disks.length
      ? sys.disks
      : (Array.isArray(snap.disks) ? snap.disks : []);
    const ioList = Array.isArray(sys.disk_io) && sys.disk_io.length
      ? sys.disk_io
      : (Array.isArray(snap.disk_io) ? snap.disk_io : []);

    if (disksList.length > 0) {
      const disk = disksList[idx];
      if (!disk || typeof disk !== 'object') return null;
      const devName = strOrNull(disk.block_dev) || strOrNull(disk.dev);
      const matchedIo = devName
        ? ioList.find((e) => e && (e.dev === devName || e.block_dev === devName))
        : ioList[idx];
      return matchedIo && typeof matchedIo === 'object' ? Object.assign({}, matchedIo, disk) : disk;
    }

    if (ioList.length > 0) {
      const io = ioList[idx];
      return io && typeof io === 'object' ? io : null;
    }

    return null;
  }

  function parseSmartctlJson(json) {
    if (!json || typeof json !== 'object') return null;
    const st = json.smart_status;
    const healthPassed = st && typeof st.passed === 'boolean' ? st.passed : null;
    const nvme = json.nvme_smart_health_information_log || {};
    const ata = {};
    const table = (json.ata_smart_attributes && Array.isArray(json.ata_smart_attributes.table))
      ? json.ata_smart_attributes.table
      : [];
    for (const row of table) {
      if (row && row.name && row.raw) ata[row.name] = row.raw.value;
    }

    const hours = numOrNull(nvme.power_on_hours)
      ?? numOrNull((json.power_on_time || {}).hours)
      ?? numOrNull(ata.Power_On_Hours);
    const cycles = numOrNull(nvme.power_cycles)
      ?? numOrNull(json.power_cycle_count)
      ?? numOrNull(ata.Power_Cycle_Count);
    const unsafeShutdowns = numOrNull(nvme.unsafe_shutdowns)
      ?? numOrNull(ata.Unsafe_Shutdown_Count)
      ?? numOrNull(ata['Power-Off_Retract_Count']);
    const dataUnits = numOrNull(nvme.data_units_written);
    const ataLbas = numOrNull(ata.Total_LBAs_Written);
    const rawTb = dataUnits !== null && dataUnits >= 0
      ? (dataUnits * 512000) / 1e12
      : (ataLbas !== null && ataLbas >= 0 ? (ataLbas * 512) / 1e12 : null);

    const parsed = {
      ok: true,
      health_passed: healthPassed,
      temp_c: numOrNull((json.temperature || {}).current) ?? numOrNull(nvme.temperature) ?? numOrNull(ata.Temperature_Celsius),
      percentage_used: numOrNull(nvme.percentage_used),
      power_on_hours: hours,
      power_cycles: cycles,
      unsafe_shutdowns: unsafeShutdowns,
      data_units_written: dataUnits,
      data_written_tb: rawTb !== null ? Math.round(rawTb * 100) / 100 : null,
      available_spare: numOrNull(nvme.available_spare),
      media_errors: numOrNull(nvme.media_errors),
      reallocated: numOrNull(ata.Reallocated_Sector_Ct),
      pending_sectors: numOrNull(ata.Current_Pending_Sector),
      uncorrectable: numOrNull(ata.Offline_Uncorrectable) ?? numOrNull(ata.Reported_Uncorrect),
    };
    const hasAnyMetric = healthPassed !== null || hours !== null || cycles !== null
      || parsed.percentage_used !== null || parsed.data_written_tb !== null || unsafeShutdowns !== null;
    return hasAnyMetric ? parsed : null;
  }

  function normalizeSmartCache(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const dataUnits = numOrNull(entry.data_units_written);
    let dataWrittenTb = numOrNull(entry.data_written_tb);
    if (dataWrittenTb === null && dataUnits !== null && dataUnits >= 0) {
      dataWrittenTb = Math.round(((dataUnits * 512000) / 1e12) * 100) / 100;
    }
    return {
      ok: entry.ok !== false,
      health_passed: typeof entry.health_passed === 'boolean' ? entry.health_passed : null,
      temp_c: numOrNull(entry.temp_c),
      percentage_used: numOrNull(entry.percentage_used),
      power_on_hours: numOrNull(entry.power_on_hours),
      power_cycles: numOrNull(entry.power_cycles),
      unsafe_shutdowns: numOrNull(entry.unsafe_shutdowns),
      data_units_written: dataUnits,
      data_written_tb: dataWrittenTb,
      available_spare: numOrNull(entry.available_spare),
      media_errors: numOrNull(entry.media_errors),
      reallocated: numOrNull(entry.reallocated),
      pending_sectors: numOrNull(entry.pending_sectors),
      uncorrectable: numOrNull(entry.uncorrectable),
    };
  }

  function extractDiskModel(snapshot, index = 0, freshSmart = null) {
    const idx = Number.isInteger(index) && index >= 0 ? index : 0;
    const entry = resolveDiskEntry(snapshot, idx);
    if (!entry) {
      return {
        index: idx,
        present: false,
        dev: null,
        model: null,
        mount: null,
        label: null,
        fstype: null,
        busType: null,
        totalGb: null,
        usedGb: null,
        freeGb: null,
        usedPct: null,
        readMbps: null,
        writeMbps: null,
        busyPct: null,
        readIops: null,
        writeIops: null,
        temp: null,
        smart: normalizeSmartCache(freshSmart),
      };
    }

    const totalGb = numOrNull(entry.total_gb);
    const usedGb = numOrNull(entry.used_gb);
    const freeGb = totalGb !== null && usedGb !== null ? Math.max(0, totalGb - usedGb) : null;
    const rawPct = numOrNull(entry.percent);
    const usedPct = rawPct !== null
      ? clampPct(rawPct)
      : (totalGb !== null && totalGb > 0 && usedGb !== null ? clampPct((usedGb / totalGb) * 100) : null);

    const dev = strOrNull(entry.block_dev) || strOrNull(entry.dev);
    const smartCap = entry.smart && typeof entry.smart === 'object' ? entry.smart : {};
    const busType = strOrNull(smartCap.type)
      || (dev && dev.startsWith('nvme') ? 'nvme' : (dev && /^sd[a-z]+$/.test(dev) ? 'sata' : null));

    const cachedSmart = normalizeSmartCache(freshSmart || entry.smart_cached);

    return {
      index: idx,
      present: true,
      dev,
      model: strOrNull(entry.model),
      mount: strOrNull(entry.mount),
      label: strOrNull(entry.label),
      fstype: strOrNull(entry.fstype),
      busType: busType ? busType.toUpperCase() : null,
      totalGb,
      usedGb,
      freeGb,
      usedPct,
      readMbps: numOrNull(entry.read_mbps),
      writeMbps: numOrNull(entry.write_mbps),
      busyPct: numOrNull(entry.busy_pct),
      readIops: numOrNull(entry.read_iops),
      writeIops: numOrNull(entry.write_iops),
      temp: numOrNull(entry.temp) ?? (cachedSmart ? cachedSmart.temp_c : null),
      smart: cachedSmart,
    };
  }

  function dynamicThroughputMax(readSamples, writeSamples) {
    let peak = 0;
    for (const arr of [readSamples, writeSamples]) {
      if (!arr) continue;
      for (const v of arr) {
        if (isNum(v) && v > peak) peak = v;
      }
    }
    for (const step of THROUGHPUT_STEPS) {
      if (peak <= step) return step;
    }
    return Math.ceil(peak / 1000) * 1000;
  }

  function fmtDataWritten(tb, dataUnits) {
    const tbVal = isNum(tb)
      ? tb
      : (isNum(dataUnits) && dataUnits >= 0 ? (dataUnits * 512000) / 1e12 : null);
    if (!isNum(tbVal)) return null;
    if (tbVal > 0 && tbVal < 0.01) {
      return `${(tbVal * 1000).toFixed(1)} GB`;
    }
    return `${tbVal.toFixed(2)} TB`;
  }

  function fmtGb(gb) {
    if (!isNum(gb) || gb < 0) return null;
    if (gb >= 100) return `${Math.round(gb)} GB`;
    return `${gb.toFixed(1)} GB`;
  }

  function setBarWidth(el, pct) {
    if (!el) return;
    const widthVal = `${clampPct(pct)}%`;
    if (el.style && typeof el.style === 'object') {
      el.style.width = widthVal;
    } else if (typeof el.setAttribute === 'function') {
      el.setAttribute('style', `width: ${widthVal}`);
    }
  }

  const STAT_KEYS = [
    ['read', 'disk.stat_read'],
    ['write', 'disk.stat_write'],
    ['busy', 'disk.stat_busy'],
    ['temp', 'disk.stat_temp'],
    ['read_iops', 'disk.stat_read_iops'],
    ['write_iops', 'disk.stat_write_iops'],
  ];

  const SPEC_KEYS = [
    ['device', 'disk.spec_device'],
    ['model', 'disk.spec_model'],
    ['capacity', 'disk.spec_capacity'],
    ['used', 'disk.spec_used'],
    ['free', 'disk.spec_free'],
    ['fs', 'disk.spec_fs'],
    ['mount', 'disk.spec_mount'],
    ['type', 'disk.spec_type'],
  ];

  const SMART_KEYS = [
    ['status', 'disk.smart_status', false],
    ['hours', 'disk.smart_hours', false],
    ['cycles', 'disk.smart_cycles', false],
    ['unsafe', 'disk.smart_unsafe', false],
    ['written', 'disk.smart_written', false],
    ['wear', 'disk.smart_wear', false],
    ['spare', 'disk.smart_spare', false],
    ['media', 'disk.smart_media', false],
    ['realloc', 'disk.smart_realloc', true],
    ['pending', 'disk.smart_pending', true],
    ['uncorr', 'disk.smart_uncorr', true],
  ];

  function renderPageSkeleton(idx, tFn, doc) {
    const statCells = STAT_KEYS.map(([id, key]) => (
      '<div class="v25-stat-cell">'
      + `<span class="v25-lb" data-v25-disk-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-stat-val" data-v25-disk="stat-${id}">—</span>`
      + '</div>'
    )).join('');

    const specRows = SPEC_KEYS.map(([id, key]) => (
      '<div class="v25-kv-row">'
      + `<dt class="v25-kv-key"><span data-v25-disk-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span></dt>`
      + `<dd class="v25-kv-val" data-v25-disk="spec-${id}">—</dd>`
      + '</div>'
    )).join('');

    const smartRows = SMART_KEYS.map(([id, key, optional]) => (
      `<div class="v25-kv-row" data-v25-disk-smart-row="${id}"${optional ? ' hidden' : ''}>`
      + `<dt class="v25-kv-key"><span data-v25-disk-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span></dt>`
      + `<dd class="v25-kv-val" data-v25-disk="smart-${id}">—</dd>`
      + '</div>'
    )).join('');

    const refreshTxt = tr(tFn, 'disk.smart_refresh', null, doc);

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-disk="title">${esc(tr(tFn, 'disk.title_n', { n: idx }, doc))}</h1>`
      + '<span class="v25-page-sub" data-v25-disk="subtitle">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div data-v25-disk-graph="throughput"></div>'
      + `<div class="v25-gpu-legend" data-v25-disk-lbl="disk.throughput_legend">${esc(tr(tFn, 'disk.throughput_legend', null, doc))}</div>`
      + '<div data-v25-disk-graph="activity"></div>'
      + '<div class="v25-disk-cap" data-v25-disk="cap-wrap">'
      + `<div class="v25-bar" data-v25-disk="cap-bar" role="img" aria-label="${esc(tr(tFn, 'disk.capacity_aria', null, doc))}">`
      + '<div class="v25-bar-fill" data-v25-disk="cap-fill" style="width: 0%; color: var(--disk)"></div>'
      + '</div>'
      + '<div class="v25-gl"><span data-v25-disk="cap-text">—</span><span data-v25-disk="cap-pct">—</span></div>'
      + '</div>'
      + '</section>'
      + '<section class="v25-card">'
      + '<div class="v25-smart-head">'
      + `<h2 class="v25-ch" data-v25-disk-lbl="disk.smart_title">${esc(tr(tFn, 'disk.smart_title', null, doc))}</h2>`
      + `<button type="button" class="v25-btn" data-v25-disk="smart-btn" aria-label="${esc(refreshTxt)}">${esc(refreshTxt)}</button>`
      + '</div>'
      + '<div class="v25-lb" data-v25-disk="smart-msg" hidden></div>'
      + `<dl class="v25-kv-list">${smartRows}</dl>`
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-disk-lbl="disk.stats_title">${esc(tr(tFn, 'disk.stats_title', null, doc))}</h2>`
      + `<div class="v25-stat-grid">${statCells}</div>`
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-disk-lbl="disk.specs_title">${esc(tr(tFn, 'disk.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createDiskPage(opts = {}) {
    const idx = Number.isInteger(opts.index) && opts.index >= 0 ? opts.index : 0;
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById(`page-d${idx}`)) || null;
    if (!container) throw new TypeError('createDiskPage requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createDiskPage');
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let lastSnapshot = opts.snapshot || null;
    const freshSmartByDev = new Map();
    let smartLoading = false;
    let smartStatusMsg = null;

    const buffers = {
      read: graphApi.createRingBuffer(HIST_CAPACITY),
      write: graphApi.createRingBuffer(HIST_CAPACITY),
      activity: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    container.innerHTML = renderPageSkeleton(idx, translateFn, doc);

    const refs = {};
    const smartRowRefs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-disk]')) {
        refs[el.getAttribute('data-v25-disk')] = el;
      }
      for (const el of container.querySelectorAll('[data-v25-disk-smart-row]')) {
        smartRowRefs[el.getAttribute('data-v25-disk-smart-row')] = el;
      }
    }

    const throughputHost = container.querySelector('[data-v25-disk-graph="throughput"]');
    const activityHost = container.querySelector('[data-v25-disk-graph="activity"]');

    const ctrls = {
      throughput: graphApi.createGraphController(throughputHost, {
        document: doc,
        resource: 'disk',
        secondaryResource: 'mem',
        height: 150,
        min: 0,
        max: 50,
        tl: tr(translateFn, 'disk.graph_throughput', null, doc),
        tr: '50 MB/s',
      }),
      activity: graphApi.createGraphController(activityHost, {
        document: doc,
        resource: 'disk',
        height: 84,
        min: 0,
        max: 100,
        tl: tr(translateFn, 'disk.graph_activity', null, doc),
        tr: '100 %',
      }),
    };

    function getFreshForSnapshot(snap) {
      const entry = resolveDiskEntry(snap, idx);
      const dev = entry && (strOrNull(entry.block_dev) || strOrNull(entry.dev));
      return dev ? freshSmartByDev.get(dev) || null : null;
    }

    function formatSmartError(errObj) {
      if (!errObj) return '';
      switch (errObj.reason) {
        case 'cancelled': return tr(translateFn, 'disk.smart_err_cancelled', null, doc);
        case 'denied': return tr(translateFn, 'disk.smart_err_denied', null, doc);
        case 'unavailable': return tr(translateFn, 'disk.smart_err_unavailable', null, doc);
        case 'no_smartctl':
        case 'needs_install': return tr(translateFn, 'disk.smart_err_missing', null, doc);
        default: return tr(translateFn, 'disk.smart_err_generic', { err: errObj.err || '?' }, doc);
      }
    }

    function renderSmartSection(model) {
      const noData = tr(translateFn, 'disk.no_data', null, doc);
      const btn = refs['smart-btn'];
      if (btn) {
        btn.disabled = smartLoading;
        btn.setAttribute('aria-busy', smartLoading ? 'true' : 'false');
        const btnTxt = tr(translateFn, smartLoading ? 'disk.smart_loading' : 'disk.smart_refresh', null, doc);
        btn.textContent = btnTxt;
        btn.setAttribute('aria-label', btnTxt);
      }
      if (refs['smart-msg']) {
        const msg = smartLoading
          ? tr(translateFn, 'disk.smart_loading', null, doc)
          : (smartStatusMsg ? formatSmartError(smartStatusMsg) : '');
        refs['smart-msg'].textContent = msg;
        refs['smart-msg'].hidden = !msg;
      }

      const sm = model.smart;
      if (refs['smart-status']) {
        if (sm && typeof sm.health_passed === 'boolean') {
          refs['smart-status'].textContent = tr(
            translateFn,
            sm.health_passed ? 'disk.smart_passed' : 'disk.smart_failed',
            null,
            doc
          );
        } else {
          refs['smart-status'].textContent = noData;
        }
      }
      if (refs['smart-hours']) {
        refs['smart-hours'].textContent = sm && isNum(sm.power_on_hours) ? `${group3(sm.power_on_hours)} h` : noData;
      }
      if (refs['smart-cycles']) {
        refs['smart-cycles'].textContent = sm && isNum(sm.power_cycles) ? group3(sm.power_cycles) : noData;
      }
      if (refs['smart-unsafe']) {
        refs['smart-unsafe'].textContent = sm && isNum(sm.unsafe_shutdowns) ? group3(sm.unsafe_shutdowns) : noData;
      }
      if (refs['smart-written']) {
        const writtenTxt = sm ? fmtDataWritten(sm.data_written_tb, sm.data_units_written) : null;
        refs['smart-written'].textContent = writtenTxt || noData;
      }
      if (refs['smart-wear']) {
        refs['smart-wear'].textContent = sm && isNum(sm.percentage_used) ? `${Math.round(sm.percentage_used)} %` : noData;
      }
      if (refs['smart-spare']) {
        refs['smart-spare'].textContent = sm && isNum(sm.available_spare) ? `${Math.round(sm.available_spare)} %` : noData;
      }
      if (refs['smart-media']) {
        refs['smart-media'].textContent = sm && isNum(sm.media_errors) ? group3(sm.media_errors) : noData;
      }

      const optAta = [
        ['realloc', sm ? sm.reallocated : null],
        ['pending', sm ? sm.pending_sectors : null],
        ['uncorr', sm ? sm.uncorrectable : null],
      ];
      for (const [k, val] of optAta) {
        if (smartRowRefs[k]) smartRowRefs[k].hidden = !isNum(val);
        if (refs[`smart-${k}`]) refs[`smart-${k}`].textContent = isNum(val) ? group3(val) : noData;
      }
    }

    function renderModel(model) {
      const noData = tr(translateFn, 'disk.no_data', null, doc);
      if (refs.title) refs.title.textContent = tr(translateFn, 'disk.title_n', { n: idx }, doc);
      if (refs.subtitle) {
        const name = model.model || model.label;
        const parts = [name, model.mount === name ? null : model.mount].filter(Boolean);
        refs.subtitle.textContent = parts.length ? parts.join(' · ') : noData;
      }

      if (refs['stat-read']) {
        refs['stat-read'].textContent = isNum(model.readMbps) ? `${model.readMbps.toFixed(1)} MB/s` : noData;
      }
      if (refs['stat-write']) {
        refs['stat-write'].textContent = isNum(model.writeMbps) ? `${model.writeMbps.toFixed(1)} MB/s` : noData;
      }
      if (refs['stat-busy']) {
        refs['stat-busy'].textContent = isNum(model.busyPct) ? `${Math.round(model.busyPct)} %` : noData;
      }
      if (refs['stat-temp']) {
        refs['stat-temp'].textContent = isNum(model.temp) ? `${Math.round(model.temp)} °C` : noData;
      }
      if (refs['stat-read_iops']) {
        refs['stat-read_iops'].textContent = isNum(model.readIops) ? group3(model.readIops) : noData;
      }
      if (refs['stat-write_iops']) {
        refs['stat-write_iops'].textContent = isNum(model.writeIops) ? group3(model.writeIops) : noData;
      }

      if (refs['spec-device']) refs['spec-device'].textContent = model.dev || noData;
      if (refs['spec-model']) refs['spec-model'].textContent = model.model || noData;
      if (refs['spec-capacity']) refs['spec-capacity'].textContent = fmtGb(model.totalGb) || noData;
      if (refs['spec-used']) refs['spec-used'].textContent = fmtGb(model.usedGb) || noData;
      if (refs['spec-free']) refs['spec-free'].textContent = fmtGb(model.freeGb) || noData;
      if (refs['spec-fs']) refs['spec-fs'].textContent = model.fstype || noData;
      if (refs['spec-mount']) refs['spec-mount'].textContent = model.mount || noData;
      if (refs['spec-type']) refs['spec-type'].textContent = model.busType || noData;

      setBarWidth(refs['cap-fill'], model.usedPct !== null ? model.usedPct : 0);
      if (refs['cap-text']) {
        if (isNum(model.usedGb) && isNum(model.totalGb) && isNum(model.freeGb)) {
          refs['cap-text'].textContent = tr(translateFn, 'disk.capacity_fmt', {
            used: Math.round(model.usedGb),
            total: Math.round(model.totalGb),
            free: Math.round(model.freeGb),
          }, doc);
        } else {
          refs['cap-text'].textContent = noData;
        }
      }
      if (refs['cap-pct']) {
        refs['cap-pct'].textContent = isNum(model.usedPct) ? `${Math.round(model.usedPct)} %` : noData;
      }

      renderSmartSection(model);
    }

    function renderGraphs() {
      const rSamples = buffers.read.slice(HIST_CAPACITY);
      const wSamples = buffers.write.slice(HIST_CAPACITY);
      const ceil = dynamicThroughputMax(rSamples, wSamples);
      ctrls.throughput.setLabels({ tr: `${ceil} MB/s` });
      ctrls.throughput.update(rSamples, wSamples, { max: ceil });
      ctrls.activity.update(buffers.activity.slice(HIST_CAPACITY));
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractDiskModel(lastSnapshot, idx, getFreshForSnapshot(lastSnapshot));
      const shouldPush = !updateOpts || updateOpts.push !== false;
      if (shouldPush) {
        buffers.read.push(model.readMbps);
        buffers.write.push(model.writeMbps);
        buffers.activity.push(model.busyPct);
      }
      renderModel(model);
      renderGraphs();
      return model;
    }

    function refreshLabels() {
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-disk-lbl]')) {
          const k = el.getAttribute('data-v25-disk-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      if (refs['cap-bar']) {
        refs['cap-bar'].setAttribute('aria-label', tr(translateFn, 'disk.capacity_aria', null, doc));
      }
      ctrls.throughput.setLabels({ tl: tr(translateFn, 'disk.graph_throughput', null, doc) });
      ctrls.activity.setLabels({ tl: tr(translateFn, 'disk.graph_activity', null, doc) });
      const model = extractDiskModel(lastSnapshot, idx, getFreshForSnapshot(lastSnapshot));
      renderModel(model);
      renderGraphs();
    }

    let destroyed = false;
    function triggerSmartRead() {
      if (destroyed || smartLoading) return Promise.resolve(null);
      const readSmartFn = opts.readSmart || (win && win.rog && win.rog.readSmart);
      const model = extractDiskModel(lastSnapshot, idx, getFreshForSnapshot(lastSnapshot));
      const dev = model.dev;
      if (typeof readSmartFn !== 'function' || !dev) {
        smartStatusMsg = { reason: 'unavailable', err: 'readSmart unavailable' };
        renderSmartSection(model);
        return Promise.resolve({ ok: false, reason: 'unavailable' });
      }

      const devArg = dev.startsWith('/dev/') ? dev : `/dev/${dev}`;
      smartLoading = true;
      smartStatusMsg = null;
      renderSmartSection(model);

      return Promise.resolve(readSmartFn(devArg)).then((result) => {
        if (destroyed) return result;
        smartLoading = false;
        if (result && result.ok) {
          const topPayload = result && (result.smart_status || result.nvme_smart_health_information_log || result.ata_smart_attributes)
            ? result
            : null;
          const parsed = parseSmartctlJson(result.json || result.data || topPayload)
            || normalizeSmartCache(result.cached);
          if (parsed) {
            freshSmartByDev.set(dev, parsed);
            smartStatusMsg = null;
          } else {
            smartStatusMsg = { reason: 'empty', err: 'No SMART payload' };
          }
        } else {
          smartStatusMsg = {
            reason: (result && result.reason) || 'error',
            err: (result && result.err) || 'SMART read failed',
          };
        }
        renderSmartSection(extractDiskModel(lastSnapshot, idx, getFreshForSnapshot(lastSnapshot)));
        return result;
      }).catch((err) => {
        if (destroyed) return { ok: false, reason: 'destroyed' };
        smartLoading = false;
        smartStatusMsg = { reason: 'ipc', err: String(err && err.message ? err.message : err) };
        renderSmartSection(extractDiskModel(lastSnapshot, idx, getFreshForSnapshot(lastSnapshot)));
        return { ok: false, reason: 'ipc', err: smartStatusMsg.err };
      });
    }

    const smartBtn = refs['smart-btn'];
    const onSmartClick = () => { triggerSmartRead(); };
    if (smartBtn && typeof smartBtn.addEventListener === 'function') {
      smartBtn.addEventListener('click', onSmartClick);
    }

    if (opts.snapshot) {
      update(opts.snapshot, { push: true });
    } else {
      const emptyModel = extractDiskModel(null, idx);
      renderModel(emptyModel);
      renderGraphs();
    }

    return {
      index: idx,
      buffers,
      update,
      refreshLabels,
      triggerSmartRead,
      destroy() {
        destroyed = true;
        if (smartBtn && typeof smartBtn.removeEventListener === 'function') {
          smartBtn.removeEventListener('click', onSmartClick);
        }
        for (const ctrl of Object.values(ctrls)) ctrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  function renderDiskPage(opts) {
    return createDiskPage(opts);
  }

  const api = {
    I18N_FALLBACKS,
    resolveDiskEntry,
    parseSmartctlJson,
    extractDiskModel,
    createDiskPage,
    renderDiskPage,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageDisk = api;
})(typeof window !== 'undefined' ? window : null);
