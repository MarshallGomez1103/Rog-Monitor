/*
 * v25 CPU page: per-logical-CPU mini sparklines (P/E hybrid aware),
 * 3-temperature explainer card, package temp/power history graphs,
 * and right-hand live stats & specifications including boot-log hours.
 * Classic IIFE exposing window.RogV25PageCpu and CommonJS module.exports.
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

  const CORE_CAPACITY = 60;
  const HIST_CAPACITY = 180;
  const POWER_FLOOR_W = 45;

  const I18N_FALLBACKS = {
    'cpu.title': { en: 'CPU', es: 'CPU' },
    'cpu.grid_head': { en: 'Logical CPU utilization', es: 'Uso por CPU lógica' },
    'cpu.grid_summary_hybrid': { en: '{cores} cores ({p} P + {e} E) · {threads} threads', es: '{cores} núcleos ({p} P + {e} E) · {threads} hilos' },
    'cpu.grid_summary_uniform': { en: '{cores} cores · {threads} threads', es: '{cores} núcleos · {threads} hilos' },
    'cpu.grid_scale': { en: '100 %', es: '100 %' },
    'cpu.core_label': { en: 'C{n}', es: 'C{n}' },
    'cpu.core_p': { en: 'P', es: 'P' },
    'cpu.core_e': { en: 'E', es: 'E' },
    'cpu.temp_package_hint': {
      en: 'Throttling sensor', es: 'Sensor de frenado térmico', fr: 'Capteur de bridage', it: 'Sensore del throttling',
      pt: 'Sensor de redução', zh: '降频传感器', ja: '制限の基準', ko: '스로틀링 센서',
    },
    'cpu.temp_max_hint': {
      en: 'Hottest core now', es: 'Núcleo más caliente', fr: 'Cœur le plus chaud', it: 'Core più caldo',
      pt: 'Núcleo mais quente', zh: '最热核心', ja: '最も熱いコア', ko: '가장 뜨거운 코어',
    },
    'cpu.temp_avg_hint': {
      en: 'Average of cores', es: 'Media de los núcleos', fr: 'Moyenne des cœurs', it: 'Media dei core',
      pt: 'Média dos núcleos', zh: '核心平均值', ja: 'コアの平均', ko: '코어 평균',
    },
    'cpu.temp_card_title': { en: 'Temperatures', es: 'Temperaturas' },
    'cpu.temp_package': { en: 'Package', es: 'Paquete' },
    'cpu.temp_package_desc': { en: 'The sensor the CPU uses to throttle frequency.', es: 'El sensor que usa el procesador para bajar la frecuencia.' },
    'cpu.temp_max': { en: 'Max', es: 'Máximo' },
    'cpu.temp_max_desc': { en: 'Hottest core reported right now.', es: 'El núcleo más caliente en este momento.' },
    'cpu.temp_avg': { en: 'Avg', es: 'Promedio' },
    'cpu.temp_avg_desc': { en: 'Mean across reported cores to track trend.', es: 'Media de los núcleos para seguir la tendencia.' },
    'cpu.graph_pkg_temp': { en: 'Package temperature', es: 'Temperatura del paquete' },
    'cpu.graph_pkg_power': { en: 'Package power', es: 'Potencia del paquete' },
    'cpu.stats_title': { en: 'Live stats', es: 'Métricas actuales' },
    'cpu.specs_title': { en: 'Specifications', es: 'Especificaciones' },
    'cpu.stat_usage': { en: 'Usage', es: 'Uso' },
    'cpu.stat_clock': { en: 'Clock', es: 'Reloj' },
    'cpu.stat_processes': { en: 'Processes', es: 'Procesos' },
    'cpu.stat_threads': { en: 'Threads', es: 'Hilos' },
    'cpu.stat_fds': { en: 'File descriptors', es: 'Descriptores' },
    'cpu.stat_uptime': { en: 'Uptime', es: 'Encendido' },
    'cpu.stat_package': { en: 'Package', es: 'Paquete' },
    'cpu.stat_power': { en: 'Power', es: 'Potencia' },
    'cpu.spec_base': { en: 'Base clock', es: 'Velocidad base' },
    'cpu.spec_turbo': { en: 'Max turbo', es: 'Turbo máx.' },
    'cpu.spec_sockets': { en: 'Sockets', es: 'Sockets' },
    'cpu.spec_cores': { en: 'Physical cores', es: 'Núcleos físicos' },
    'cpu.spec_logical': { en: 'Logical CPUs', es: 'Procesadores lógicos' },
    'cpu.spec_virt': { en: 'Virtualization', es: 'Virtualización' },
    'cpu.spec_l1': { en: 'L1 cache', es: 'Caché L1' },
    'cpu.spec_l2': { en: 'L2 cache', es: 'Caché L2' },
    'cpu.spec_l3': { en: 'L3 cache', es: 'Caché L3' },
    'cpu.spec_power_limits': { en: 'PL1 / PL2', es: 'PL1 / PL2' },
    'cpu.spec_thermal_ceiling': { en: 'Thermal ceiling', es: 'Techo térmico' },
    'cpu.spec_driver': { en: 'cpufreq driver', es: 'Driver cpufreq' },
    'cpu.spec_governor': { en: 'Governor', es: 'Gobernador' },
    'cpu.spec_epp': { en: 'EPP', es: 'EPP' },
    'cpu.spec_throttling': { en: 'Throttling', es: 'Estrangulamiento' },
    'cpu.spec_load': { en: 'Load 1 / 5 / 15', es: 'Carga 1 / 5 / 15' },
    'cpu.spec_boot_hours': { en: 'Power-on hours', es: 'Horas encendida' },
    'cpu.boot_hours_val': { en: '{h} h · journalctl --list-boots', es: '{h} h · journalctl --list-boots' },
    'cpu.boot_hours_tip': {
      en: 'Summed from retained OS boot logs (journalctl --list-boots), including suspend/sleep. The CPU chip does not store lifetime hours.',
      es: 'Suma de arranques conservados en el diario del SO (journalctl --list-boots), incluida la suspensión. El chip de CPU no guarda horas de vida.',
    },
    'cpu.throttle_fmt': { en: '{count} events · {ms} ms', es: '{count} eventos · {ms} ms' },
    'cpu.throttle_count_only': { en: '{count} events', es: '{count} eventos' },
    'cpu.virt_supported': { en: 'Supported', es: 'Compatible' },
    'cpu.virt_unsupported': { en: 'No', es: 'No' },
    'cpu.no_data': { en: '—', es: '—' },
    'cpu.uptime_dhm': { en: '{d} d {h} h {m} min', es: '{d} d {h} h {m} min' },
    'cpu.uptime_hm': { en: '{h} h {m} min', es: '{h} h {m} min' },
    'cpu.uptime_m': { en: '{m} min', es: '{m} min' },
  };

  const TEXT = {
    'cpu.log_denied': {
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
      const lang = d && d.documentElement && d.documentElement.lang;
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

  function fmtKib(kib) {
    if (!isNum(kib) || kib < 0) return null;
    if (kib >= 1024) {
      return `${(kib / 1024).toFixed(2).replace(/\.?0+$/, '')} MiB`;
    }
    return `${Math.round(kib)} KiB`;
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

  function readControlVal(controls, keys) {
    if (!controls || typeof controls !== 'object') return null;
    for (const k of keys) {
      const entry = controls[k];
      if (isNum(entry)) return entry;
      if (entry && typeof entry === 'object') {
        const v = numOrNull(entry.value ?? entry.current);
        if (v !== null) return v;
      }
    }
    return null;
  }

  function resolveVirtualization(info, model) {
    const virt = info.virtualization;
    if (typeof virt === 'string') {
      const low = virt.toLowerCase();
      if (low === 'vmx' || low === 'vt-x') return { raw: 'VT-x', key: null };
      if (low === 'svm' || low === 'amd-v') return { raw: 'AMD-V', key: null };
      return { raw: strOrNull(virt), key: null };
    }
    if (!virt || typeof virt !== 'object') return { raw: null, key: null };
    const typeHint = strOrNull(virt.type || virt.tech || virt.kind);
    if (typeHint) {
      const low = typeHint.toLowerCase();
      if (low === 'vmx' || low === 'vt-x') return { raw: 'VT-x', key: null };
      if (low === 'svm' || low === 'amd-v') return { raw: 'AMD-V', key: null };
      return { raw: typeHint, key: null };
    }
    if (virt.supported === true) {
      const nestedSrc = strOrNull(info.source && info.source['virtualization.nested']) || '';
      const m = `${model || ''} ${nestedSrc}`.toLowerCase();
      if (m.includes('intel') || m.includes('kvm_intel')) return { raw: 'VT-x', key: null };
      if (m.includes('amd') || m.includes('ryzen') || m.includes('epyc') || m.includes('kvm_amd')) {
        return { raw: 'AMD-V', key: null };
      }
      return { raw: null, key: 'cpu.virt_supported' };
    }
    if (virt.supported === false) return { raw: null, key: 'cpu.virt_unsupported' };
    return { raw: null, key: null };
  }

  function extractCpuModel(snapshot) {
    const snap = unwrapSnapshot(snapshot);
    const cpu = snap && snap.cpu && typeof snap.cpu === 'object' ? snap.cpu : {};
    const info = cpu.info && typeof cpu.info === 'object' ? cpu.info : {};
    const sys = snap && snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const controls = snap && snap.power_control && snap.power_control.controls;
    const provFields = snap && snap.provenance && Array.isArray(snap.provenance.fields)
      ? snap.provenance.fields
      : [];

    const model = strOrNull(cpu.model) || strOrNull(info.model);
    const perfCores = Number.isInteger(info.performance_cores) && info.performance_cores > 0 ? info.performance_cores : null;
    const effCores = Number.isInteger(info.efficiency_cores) && info.efficiency_cores > 0 ? info.efficiency_cores : null;
    const isHybrid = perfCores !== null && effCores !== null;

    const rawGrid = Array.isArray(cpu.core_grid) ? cpu.core_grid : [];
    const logicalCount = Number.isInteger(info.logical_cpus) ? info.logical_cpus : (rawGrid.length || null);
    const physicalCores = Number.isInteger(info.physical_cores) ? info.physical_cores : null;
    const pLogicalCutoff = isHybrid
      ? (logicalCount && logicalCount > effCores ? logicalCount - effCores : perfCores * 2)
      : 0;

    const coreGrid = rawGrid.map((entry, idx) => {
      const item = entry && typeof entry === 'object' ? entry : {};
      const cpuId = Number.isInteger(item.cpu) ? item.cpu : idx;
      const usageOk = item.usage_ok !== false;
      const usage = usageOk && isNum(item.usage) ? Math.max(0, Math.min(100, Math.round(item.usage))) : null;
      let kind = null;
      if (isHybrid) {
        const rawKind = strOrNull(item.kind || item.core_type);
        if (rawKind && (rawKind.toUpperCase() === 'P' || rawKind.toUpperCase() === 'E')) {
          kind = rawKind.toUpperCase();
        } else {
          kind = idx < pLogicalCutoff ? 'P' : 'E';
        }
      }
      return {
        cpu: cpuId,
        usage,
        usageOk,
        ghz: numOrNull(item.ghz),
        temp: numOrNull(item.temp),
        kind,
      };
    });

    const caches = info.cache_totals_kib && typeof info.cache_totals_kib === 'object'
      ? info.cache_totals_kib
      : {};
    const l1d = numOrNull(caches.l1d);
    const l1i = numOrNull(caches.l1i);
    const l1Kib = (l1d !== null || l1i !== null) ? (l1d || 0) + (l1i || 0) : null;

    const pl1 = readControlVal(controls, ['pl1', 'ppt_pl1_spl']);
    const pl2 = readControlVal(controls, ['pl2', 'ppt_pl2_sppt']);
    const thermalCeiling = numOrNull(cpu.tjmax) ?? numOrNull(info.tjmax)
      ?? readControlVal(controls, ['cpu_temp_target', 'cpu_thermal_target']);

    const loadRaw = Array.isArray(sys.load_avg) ? sys.load_avg
      : (Array.isArray(sys.load) ? sys.load
        : (Array.isArray(snap && snap.load_avg) ? snap.load_avg : null));
    const load = loadRaw && loadRaw.length >= 3 && loadRaw.slice(0, 3).every(isNum)
      ? loadRaw.slice(0, 3)
      : null;

    const bootField = provFields.find((f) => f && f.id === 'system_boot_hours');
    const bootHours = bootField && isNum(bootField.value) ? bootField.value : null;

    const power = snap && snap.rapl_available === false ? null : numOrNull(snap && snap.cpu_watts);

    return {
      model,
      isHybrid,
      perfCores,
      effCores,
      physicalCores,
      logicalCount,
      coreGrid,
      temps: {
        package: numOrNull(cpu.package),
        max: numOrNull(cpu.max),
        avg: numOrNull(cpu.avg),
      },
      stats: {
        usage: numOrNull(cpu.usage ?? cpu.util),
        clockGhz: numOrNull(cpu.freq_ghz),
        processes: numOrNull(sys.processes ?? sys.procs_count ?? (snap && snap.process_count)),
        threads: numOrNull(sys.threads ?? (snap && snap.threads)),
        fds: numOrNull(sys.fds ?? sys.file_descriptors ?? (snap && snap.fds)),
        uptimeS: numOrNull(sys.uptime_s),
        package: numOrNull(cpu.package),
        power,
      },
      specs: {
        baseGhz: numOrNull(info.base_ghz),
        maxGhz: numOrNull(info.max_ghz),
        sockets: Number.isInteger(info.sockets) ? info.sockets : null,
        physicalCores,
        logicalCpus: Number.isInteger(info.logical_cpus) ? info.logical_cpus : null,
        virtualization: resolveVirtualization(info, model),
        l1Kib,
        l2Kib: numOrNull(caches.l2),
        l3Kib: numOrNull(caches.l3),
        pl1,
        pl2,
        thermalCeiling,
        driver: strOrNull(cpu.driver),
        governor: strOrNull(cpu.governor),
        epp: strOrNull(cpu.epp),
        throttleCount: numOrNull(cpu.throttle_count),
        throttleMs: numOrNull(cpu.throttle_ms),
        load,
        bootHours,
        bootDenied: provFields.some((f) => f && f.id === 'boot_count' && f.note === 'journal_no_access'),
        // the log is read in the background: its figures join the snapshot about a minute in
        bootPending: provFields.length > 0 && !provFields.some((f) => f && f.id === 'boot_count'),
      },
      // the system readings arrived, so a count that is missing has no source on this computer
      read: isNum(sys.ram_total_gb) || isNum(sys.uptime_s),
    };
  }

  function fmtUptime(seconds, tFn, doc) {
    if (!isNum(seconds) || seconds < 0) return null;
    const totalMin = Math.floor(seconds / 60);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    if (d > 0) return tr(tFn, 'cpu.uptime_dhm', { d, h, m }, doc);
    if (h > 0) return tr(tFn, 'cpu.uptime_hm', { h, m }, doc);
    return tr(tFn, 'cpu.uptime_m', { m }, doc);
  }

  function dynamicPowerMax(samples, floor) {
    let peak = floor;
    for (let i = 0; i < samples.length; i += 1) {
      if (isNum(samples[i]) && samples[i] > peak) peak = samples[i];
    }
    return Math.max(floor, Math.ceil(peak / 10) * 10);
  }

  const STAT_KEYS = [
    ['usage', 'cpu.stat_usage'],
    ['clock', 'cpu.stat_clock'],
    ['processes', 'cpu.stat_processes'],
    ['threads', 'cpu.stat_threads'],
    ['fds', 'cpu.stat_fds'],
    ['uptime', 'cpu.stat_uptime'],
    ['package', 'cpu.stat_package'],
    ['power', 'cpu.stat_power'],
  ];

  const SPEC_KEYS = [
    ['base', 'cpu.spec_base'],
    ['turbo', 'cpu.spec_turbo'],
    ['sockets', 'cpu.spec_sockets'],
    ['cores', 'cpu.spec_cores'],
    ['logical', 'cpu.spec_logical'],
    ['virt', 'cpu.spec_virt'],
    ['l1', 'cpu.spec_l1'],
    ['l2', 'cpu.spec_l2'],
    ['l3', 'cpu.spec_l3'],
    ['power_limits', 'cpu.spec_power_limits'],
    ['thermal_ceiling', 'cpu.spec_thermal_ceiling'],
    ['driver', 'cpu.spec_driver'],
    ['governor', 'cpu.spec_governor'],
    ['epp', 'cpu.spec_epp'],
    ['throttling', 'cpu.spec_throttling'],
    ['load', 'cpu.spec_load'],
    ['boot_hours', 'cpu.spec_boot_hours'],
  ];

  function renderPageSkeleton(tFn, doc, shellApi) {
    const statCells = STAT_KEYS.map(([id, key]) => (
      `<div class="v25-stat-cell" data-v25-cpu-row="${id}">`
      + `<span class="v25-lb" data-v25-cpu-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-stat-val" data-v25-cpu="stat-${id}">—</span>`
      + '</div>'
    )).join('');

    const bootTip = tr(tFn, 'cpu.boot_hours_tip', null, doc);
    const infoBtn = `<button type="button" class="v25-sum-info" data-v25-cpu="boot-tip" title="${esc(bootTip)}" aria-label="${esc(bootTip)}">${iconSvg(shellApi, 'info', 14)}</button>`;

    const specRows = SPEC_KEYS.map(([id, key]) => {
      const tipHtml = id === 'boot_hours' ? ` ${infoBtn}` : '';
      return `<div class="v25-kv-row" data-v25-cpu-row="${id}">`
        + `<dt class="v25-kv-key"><span data-v25-cpu-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>${tipHtml}</dt>`
        + `<dd class="v25-kv-val" data-v25-cpu="spec-${id}">—</dd>`
        + '</div>';
    }).join('');

    const tempCells = [
      ['package', 'cpu.temp_package', 'cpu.temp_package_hint'],
      ['max', 'cpu.temp_max', 'cpu.temp_max_hint'],
      ['avg', 'cpu.temp_avg', 'cpu.temp_avg_hint'],
    ].map(([id, lblKey, descKey]) => (
      '<div class="v25-temp-cell">'
      + `<span class="v25-lb" data-v25-cpu-lbl="${lblKey}">${esc(tr(tFn, lblKey, null, doc))}</span>`
      + `<span class="v25-temp-val" data-v25-cpu="temp-${id}">—</span>`
      + `<span class="v25-temp-desc" data-v25-cpu-lbl="${descKey}">${esc(tr(tFn, descKey, null, doc))}</span>`
      + '</div>'
    )).join('');

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-cpu-lbl="cpu.title">${esc(tr(tFn, 'cpu.title', null, doc))}</h1>`
      + '<span class="v25-page-sub" data-v25-cpu="model">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div class="v25-gl">'
      + `<div style="display: inline-flex; align-items: baseline; gap: 6px; flex-wrap: wrap"><h2 class="v25-ch" style="font-size: 13px" data-v25-cpu-lbl="cpu.grid_head">${esc(tr(tFn, 'cpu.grid_head', null, doc))}</h2><span aria-hidden="true">·</span><span data-v25-cpu="grid-summary">—</span></div>`
      + `<span data-v25-cpu-lbl="cpu.grid_scale">${esc(tr(tFn, 'cpu.grid_scale', null, doc))}</span>`
      + '</div>'
      + '<div class="v25-core-grid" data-v25-cpu="core-grid"></div>'
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-cpu-lbl="cpu.temp_card_title">${esc(tr(tFn, 'cpu.temp_card_title', null, doc))}</h2>`
      + `<div class="v25-temp-trio">${tempCells}</div>`
      + '</section>'
      + '<section class="v25-card">'
      + '<div data-v25-cpu-graph="pkg_temp"></div>'
      + '<div data-v25-cpu-graph="pkg_power"></div>'
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-cpu-lbl="cpu.stats_title">${esc(tr(tFn, 'cpu.stats_title', null, doc))}</h2>`
      + `<div class="v25-stat-grid">${statCells}</div>`
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-cpu-lbl="cpu.specs_title">${esc(tr(tFn, 'cpu.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createCpuPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById('page-cpu')) || null;
    if (!container) throw new TypeError('createCpuPage requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createCpuPage');
    const shellApi = opts.shell || (root && root.RogV25Shell) || FALLBACK_SHELL;
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let lastSnapshot = opts.snapshot || null;
    let lastGridSig = '';
    const coreBuffers = new Map();
    const coreCtrls = new Map();

    const histBuffers = {
      pkg_temp: graphApi.createRingBuffer(HIST_CAPACITY),
      pkg_power: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    container.innerHTML = renderPageSkeleton(translateFn, doc, shellApi);

    const refs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-cpu]')) {
        refs[el.getAttribute('data-v25-cpu')] = el;
      }
    }
    const rows = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-cpu-row]')) {
        rows[el.getAttribute('data-v25-cpu-row')] = el;
      }
    }

    const tempHost = container.querySelector('[data-v25-cpu-graph="pkg_temp"]');
    const powerHost = container.querySelector('[data-v25-cpu-graph="pkg_power"]');
    const tempCtrl = tempHost ? graphApi.createGraphController(tempHost, {
      document: doc,
      resource: 'tmp',
      height: 110,
      min: 0,
      max: 100,
      tl: tr(translateFn, 'cpu.graph_pkg_temp', null, doc),
      tr: '100 °C',
    }) : null;
    const powerCtrl = powerHost ? graphApi.createGraphController(powerHost, {
      document: doc,
      resource: 'cpu',
      height: 76,
      min: 0,
      max: POWER_FLOOR_W,
      tl: tr(translateFn, 'cpu.graph_pkg_power', null, doc),
      tr: `${POWER_FLOOR_W} W`,
    }) : null;

    function destroyCoreCtrls() {
      for (const ctrl of coreCtrls.values()) ctrl.destroy();
      coreCtrls.clear();
    }

    function syncCoreGrid(model, pushSamples) {
      const gridEl = refs['core-grid'];
      if (!gridEl) return;
      const noData = tr(translateFn, 'cpu.no_data', null, doc);
      const grid = model.coreGrid;
      if (!grid.length) {
        if (lastGridSig !== 'empty') {
          destroyCoreCtrls();
          lastGridSig = 'empty';
          gridEl.innerHTML = `<span class="v25-lb">${esc(noData)}</span>`;
        }
        return;
      }

      const sig = grid.map((c) => `${c.cpu}:${c.kind || ''}`).join(',');
      if (sig !== lastGridSig) {
        destroyCoreCtrls();
        lastGridSig = sig;
        gridEl.innerHTML = grid.map((c) => {
          const tagHtml = c.kind
            ? `<span class="v25-core-tag">${esc(tr(translateFn, c.kind === 'P' ? 'cpu.core_p' : 'cpu.core_e', null, doc))}</span>`
            : '';
          return `<div class="v25-core-cell" data-v25-core="${c.cpu}">`
            + '<div class="v25-core-head">'
            + `<span class="v25-core-id">${esc(tr(translateFn, 'cpu.core_label', { n: c.cpu }, doc))}${tagHtml ? ` ${tagHtml}` : ''}</span>`
            + '<span class="v25-core-pct" data-v25-core-pct>—</span>'
            + '</div>'
            + `<div class="v25-core-graph" data-v25-core-graph="${c.cpu}"></div>`
            + '<div class="v25-core-meta" data-v25-core-meta><span data-v25-core-ghz></span><span data-v25-core-temp></span></div>'
            + '</div>';
        }).join('');

        for (const c of grid) {
          if (!coreBuffers.has(c.cpu)) {
            coreBuffers.set(c.cpu, graphApi.createRingBuffer(CORE_CAPACITY));
          }
          const host = gridEl.querySelector(`[data-v25-core-graph="${c.cpu}"]`);
          if (host) {
            coreCtrls.set(c.cpu, graphApi.createGraphController(host, {
              document: doc,
              resource: 'cpu',
              height: 40,
              grid: true,
              cols: 6,
              rows: 3,
              mini: true,
              unit: '%',
              min: 0,
              max: 100,
            }));
          }
        }
      }

      for (const c of grid) {
        if (!coreBuffers.has(c.cpu)) {
          coreBuffers.set(c.cpu, graphApi.createRingBuffer(CORE_CAPACITY));
        }
        const buf = coreBuffers.get(c.cpu);
        if (pushSamples) buf.push(c.usage);
        const ctrl = coreCtrls.get(c.cpu);
        if (ctrl) ctrl.update(buf.slice(CORE_CAPACITY));

        const cell = gridEl.querySelector(`[data-v25-core="${c.cpu}"]`);
        if (!cell) continue;
        const pctEl = cell.querySelector('[data-v25-core-pct]');
        const ghzEl = cell.querySelector('[data-v25-core-ghz]');
        const tmpEl = cell.querySelector('[data-v25-core-temp]');
        const metaEl = cell.querySelector('[data-v25-core-meta]');
        if (pctEl) pctEl.textContent = isNum(c.usage) ? `${c.usage} %` : noData;
        const ghzTxt = isNum(c.ghz) ? `${c.ghz.toFixed(2)} GHz` : '';
        const tmpTxt = isNum(c.temp) ? `${Math.round(c.temp)} °C` : '';
        if (ghzEl) ghzEl.textContent = ghzTxt;
        if (tmpEl) tmpEl.textContent = tmpTxt;
        if (metaEl) metaEl.hidden = !ghzTxt && !tmpTxt;
      }
    }

    function renderModel(model) {
      const noData = tr(translateFn, 'cpu.no_data', null, doc);
      if (refs.model) refs.model.textContent = model.model || noData;

      if (refs['grid-summary']) {
        const threads = model.logicalCount;
        const cores = model.physicalCores;
        if (model.isHybrid && isNum(cores) && isNum(threads)) {
          refs['grid-summary'].textContent = tr(translateFn, 'cpu.grid_summary_hybrid', {
            cores,
            p: model.perfCores,
            e: model.effCores,
            threads,
          }, doc);
        } else if (isNum(cores) && isNum(threads)) {
          refs['grid-summary'].textContent = tr(translateFn, 'cpu.grid_summary_uniform', { cores, threads }, doc);
        } else if (isNum(threads)) {
          refs['grid-summary'].textContent = String(threads);
        } else {
          refs['grid-summary'].textContent = noData;
        }
      }

      if (refs['temp-package']) refs['temp-package'].textContent = isNum(model.temps.package) ? `${Math.round(model.temps.package)} °C` : noData;
      if (refs['temp-max']) refs['temp-max'].textContent = isNum(model.temps.max) ? `${Math.round(model.temps.max)} °C` : noData;
      if (refs['temp-avg']) refs['temp-avg'].textContent = isNum(model.temps.avg) ? `${Math.round(model.temps.avg)} °C` : noData;

      const s = model.stats;
      if (refs['stat-usage']) refs['stat-usage'].textContent = isNum(s.usage) ? `${Math.round(s.usage)} %` : noData;
      if (refs['stat-clock']) refs['stat-clock'].textContent = isNum(s.clockGhz) ? `${s.clockGhz.toFixed(2)} GHz` : noData;
      if (refs['stat-processes']) refs['stat-processes'].textContent = isNum(s.processes) ? group3(s.processes) : noData;
      if (refs['stat-threads']) refs['stat-threads'].textContent = isNum(s.threads) ? group3(s.threads) : noData;
      if (refs['stat-fds']) refs['stat-fds'].textContent = isNum(s.fds) ? group3(s.fds) : noData;
      if (refs['stat-uptime']) refs['stat-uptime'].textContent = fmtUptime(s.uptimeS, translateFn, doc) || noData;
      if (refs['stat-package']) refs['stat-package'].textContent = isNum(s.package) ? `${Math.round(s.package)} °C` : noData;
      if (refs['stat-power']) refs['stat-power'].textContent = isNum(s.power) ? `${s.power.toFixed(1)} W` : noData;

      const sp = model.specs;
      if (refs['spec-base']) refs['spec-base'].textContent = isNum(sp.baseGhz) ? `${sp.baseGhz.toFixed(2)} GHz` : noData;
      if (refs['spec-turbo']) refs['spec-turbo'].textContent = isNum(sp.maxGhz) ? `${sp.maxGhz.toFixed(2)} GHz` : noData;
      if (refs['spec-sockets']) refs['spec-sockets'].textContent = isNum(sp.sockets) ? String(sp.sockets) : noData;
      if (refs['spec-cores']) {
        refs['spec-cores'].textContent = isNum(sp.physicalCores)
          ? (model.isHybrid ? `${sp.physicalCores} (${model.perfCores} P + ${model.effCores} E)` : String(sp.physicalCores))
          : noData;
      }
      if (refs['spec-logical']) refs['spec-logical'].textContent = isNum(sp.logicalCpus) ? String(sp.logicalCpus) : noData;
      if (refs['spec-virt']) {
        refs['spec-virt'].textContent = sp.virtualization.raw
          || (sp.virtualization.key ? tr(translateFn, sp.virtualization.key, null, doc) : noData);
      }
      if (refs['spec-l1']) refs['spec-l1'].textContent = fmtKib(sp.l1Kib) || noData;
      if (refs['spec-l2']) refs['spec-l2'].textContent = fmtKib(sp.l2Kib) || noData;
      if (refs['spec-l3']) refs['spec-l3'].textContent = fmtKib(sp.l3Kib) || noData;
      if (refs['spec-power_limits']) {
        refs['spec-power_limits'].textContent = (isNum(sp.pl1) || isNum(sp.pl2))
          ? `${isNum(sp.pl1) ? `${Math.round(sp.pl1)} W` : noData} / ${isNum(sp.pl2) ? `${Math.round(sp.pl2)} W` : noData}`
          : noData;
      }
      if (refs['spec-thermal_ceiling']) refs['spec-thermal_ceiling'].textContent = isNum(sp.thermalCeiling) ? `${Math.round(sp.thermalCeiling)} °C` : noData;
      if (refs['spec-driver']) refs['spec-driver'].textContent = sp.driver || noData;
      if (refs['spec-governor']) refs['spec-governor'].textContent = sp.governor || noData;
      if (refs['spec-epp']) refs['spec-epp'].textContent = sp.epp || noData;
      if (refs['spec-throttling']) {
        if (isNum(sp.throttleCount)) {
          refs['spec-throttling'].textContent = isNum(sp.throttleMs)
            ? tr(translateFn, 'cpu.throttle_fmt', { count: group3(sp.throttleCount), ms: group3(sp.throttleMs) }, doc)
            : tr(translateFn, 'cpu.throttle_count_only', { count: group3(sp.throttleCount) }, doc);
        } else {
          refs['spec-throttling'].textContent = noData;
        }
      }
      if (refs['spec-load']) {
        refs['spec-load'].textContent = sp.load
          ? sp.load.map((n) => n.toFixed(2)).join(' · ')
          : noData;
      }
      if (refs['spec-boot_hours']) {
        // one line: only the hours show; the (i) button says where they come from
        const [hours, source] = (isNum(sp.bootHours)
          ? tr(translateFn, 'cpu.boot_hours_val', { h: group3(sp.bootHours) }, doc)
          : noData).split(' · ');
        refs['spec-boot_hours'].textContent = hours;
        if (source) {
          const hidden = doc.createElement('span');
          hidden.hidden = true;
          hidden.textContent = ` · ${source}`;
          refs['spec-boot_hours'].appendChild(hidden);
        }
        if (sp.bootHours === null && sp.bootDenied) {
          refs['spec-boot_hours'].textContent = tr(translateFn, 'cpu.log_denied', null, doc);
        }
      }

      const gone = {
        processes: s.processes === null,
        threads: s.threads === null,
        fds: s.fds === null,
        thermal_ceiling: sp.thermalCeiling === null,
        boot_hours: sp.bootHours === null && !sp.bootDenied && !sp.bootPending,
      };
      for (const [id, missing] of Object.entries(gone)) {
        if (rows[id]) rows[id].hidden = model.read && missing;
      }
    }

    function renderGraphs() {
      if (tempCtrl) {
        tempCtrl.update(histBuffers.pkg_temp.slice(HIST_CAPACITY));
      }
      if (powerCtrl) {
        const samples = histBuffers.pkg_power.slice(HIST_CAPACITY);
        const ceil = dynamicPowerMax(samples, POWER_FLOOR_W);
        powerCtrl.setLabels({ tr: `${ceil} W` });
        powerCtrl.update(samples, null, { max: ceil });
      }
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractCpuModel(lastSnapshot);
      const shouldPush = !updateOpts || updateOpts.push !== false;
      if (shouldPush) {
        histBuffers.pkg_temp.push(model.temps.package);
        histBuffers.pkg_power.push(model.stats.power);
      }
      syncCoreGrid(model, shouldPush);
      renderModel(model);
      renderGraphs();
      return model;
    }

    function refreshLabels() {
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-cpu-lbl]')) {
          const k = el.getAttribute('data-v25-cpu-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      if (refs['boot-tip']) {
        const bootTip = tr(translateFn, 'cpu.boot_hours_tip', null, doc);
        refs['boot-tip'].setAttribute('title', bootTip);
        refs['boot-tip'].setAttribute('aria-label', bootTip);
      }
      if (tempCtrl) tempCtrl.setLabels({ tl: tr(translateFn, 'cpu.graph_pkg_temp', null, doc) });
      if (powerCtrl) powerCtrl.setLabels({ tl: tr(translateFn, 'cpu.graph_pkg_power', null, doc) });
      lastGridSig = '';
      const model = extractCpuModel(lastSnapshot);
      syncCoreGrid(model, false);
      renderModel(model);
      renderGraphs();
    }

    if (opts.snapshot) {
      update(opts.snapshot, { push: true });
    } else {
      const emptyModel = extractCpuModel(null);
      syncCoreGrid(emptyModel, false);
      renderModel(emptyModel);
      renderGraphs();
    }

    return {
      buffers: histBuffers,
      coreBuffers,
      update,
      refreshLabels,
      destroy() {
        destroyCoreCtrls();
        if (tempCtrl) tempCtrl.destroy();
        if (powerCtrl) powerCtrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  function renderCpuPage(opts) {
    return createCpuPage(opts);
  }

  const api = {
    I18N_FALLBACKS,
    extractCpuModel,
    createCpuPage,
    renderCpuPage,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageCpu = api;
})(typeof window !== 'undefined' ? window : null);
