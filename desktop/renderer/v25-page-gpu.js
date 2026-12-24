/*
 * v25 GPU page: supports both GPU 0 (integrated) and GPU 1 (dedicated)
 * with 2x2 telemetry charts + wide power chart, vendor-aware specs,
 * safe iGPU/dGPU attribution, and clean suspended/asleep handling.
 * Classic IIFE exposing window.RogV25PageGpu and CommonJS module.exports.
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
  const SLEEP_STATES = new Set(['suspended', 'dgpu_asleep', 'asleep']);

  const I18N_FALLBACKS = {
    'gpu.title_n': { en: 'GPU {n}', es: 'GPU {n}' },
    'gpu.kind_integrated': { en: 'Integrated', es: 'Integrada' },
    'gpu.kind_dedicated': { en: 'Dedicated', es: 'Dedicada' },
    'gpu.state_suspended': { en: 'Suspended / asleep', es: 'Suspendida / en reposo' },
    'gpu.graph_util': { en: 'Overall utilization', es: 'Uso general' },
    'gpu.graph_vram': { en: 'Video memory', es: 'Memoria de video' },
    'gpu.graph_codec': { en: 'Video encode & decode', es: 'Codificar y decodificar video' },
    'gpu.codec_legend': { en: 'Encode (solid) · Decode (dashed)', es: 'Codificar (sólida) · Decodificar (discontinua)' },
    'gpu.graph_temp': { en: 'Temperature', es: 'Temperatura' },
    'gpu.graph_power': { en: 'Power', es: 'Potencia' },
    'gpu.stats_title': { en: 'Live stats', es: 'Métricas actuales' },
    'gpu.specs_title': { en: 'Specifications', es: 'Especificaciones' },
    'gpu.stat_usage': { en: 'Usage', es: 'Uso' },
    'gpu.stat_awake': { en: 'Active time', es: 'Tiempo activo' },
    'gpu.stat_clock': { en: 'Core clock', es: 'Reloj del núcleo' },
    'gpu.stat_vram': { en: 'VRAM', es: 'VRAM' },
    'gpu.stat_vram_clock': { en: 'VRAM clock', es: 'Reloj VRAM' },
    'gpu.stat_temp': { en: 'Temperature', es: 'Temperatura' },
    'gpu.stat_power': { en: 'Power', es: 'Potencia' },
    'gpu.stat_fan': { en: 'Fan', es: 'Ventilador' },
    'gpu.shared_mem': { en: 'Shared', es: 'Compartida' },
    'gpu.hotspot_fmt': { en: '{core} °C · hotspot {hot} °C', es: '{core} °C · punto caliente {hot} °C' },
    'gpu.spec_driver': { en: 'Driver', es: 'Driver' },
    'gpu.spec_vulkan': { en: 'Vulkan', es: 'Vulkan' },
    'gpu.spec_opengl': { en: 'OpenGL', es: 'OpenGL' },
    'gpu.spec_cuda': { en: 'CUDA', es: 'CUDA' },
    'gpu.spec_cu': { en: 'Compute units', es: 'Unidades de cómputo' },
    'gpu.spec_eu': { en: 'Execution units', es: 'Unidades de ejecución' },
    'gpu.spec_arch': { en: 'Architecture', es: 'Arquitectura' },
    'gpu.spec_pci': { en: 'PCI bus / slot', es: 'Bus / ranura PCI' },
    'gpu.spec_mode': { en: 'Power mode', es: 'Modo de energía' },
    'gpu.spec_pstate': { en: 'Power state', es: 'Estado de energía' },
    'gpu.spec_slowdown': { en: 'Thermal slowdown limit', es: 'Límite de reducción térmica' },
    'gpu.spec_boot_hours': { en: 'Power-on hours', es: 'Horas encendida' },
    'gpu.boot_hours_val': { en: '{h} h · journalctl --list-boots', es: '{h} h · journalctl --list-boots' },
    'gpu.boot_hours_tip': {
      en: 'Summed from retained OS boot logs (journalctl --list-boots), including suspend/sleep. GPUs do not expose a lifetime hour counter.',
      es: 'Suma de arranques conservados en el diario del SO (journalctl --list-boots), incluida la suspensión. Las GPU no exponen un contador de horas de vida.',
    },
    'gpu.spec_gpu_hours': { en: 'GPU hours under load', es: 'Horas de GPU bajo carga' },
    'gpu.gpu_hours_val': { en: '{h} h · Rog-Monitor', es: '{h} h · Rog-Monitor' },
    'gpu.no_data': { en: '—', es: '—' },
  };

  // one row per text: en, es, fr, it, pt, zh, ja, ko
  const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    stat_shared: ['Shared memory in use', 'Memoria compartida en uso', 'Mémoire partagée utilisée', 'Memoria condivisa in uso', 'Memória partilhada em uso', '已用共享内存', '使用中の共有メモリ', '사용 중인 공유 메모리'],
    temp_package: ['CPU package temperature', 'Temperatura del procesador', 'Température du processeur', 'Temperatura del processore', 'Temperatura do processador', 'CPU 封装温度', 'CPU パッケージ温度', 'CPU 패키지 온도'],
    engine_3d: ['3D engine', 'Motor 3D', 'Moteur 3D', 'Motore 3D', 'Motor 3D', '3D 引擎', '3D エンジン', '3D 엔진'],
    engine_video: ['Video engine', 'Motor de video', 'Moteur vidéo', 'Motore video', 'Motor de vídeo', '视频引擎', '映像エンジン', '비디오 엔진'],
    own_note: ['Shared memory and engines count only your own programs.', 'La memoria compartida y los motores cuentan solo tus programas.', 'La mémoire partagée et les moteurs ne comptent que vos programmes.', 'Memoria condivisa e motori contano solo i tuoi programmi.', 'A memória partilhada e os motores contam apenas os seus programas.', '共享内存和引擎仅统计您自己的程序。', '共有メモリとエンジンは自分のプログラムのみを数えます。', '공유 메모리와 엔진은 내 프로그램만 집계합니다.'],
    spec_vbios: ['Video BIOS', 'BIOS de video', 'BIOS vidéo', 'BIOS video', 'BIOS de vídeo', '显卡 BIOS', 'ビデオ BIOS', '비디오 BIOS'],
    spec_link: ['PCI Express link', 'Enlace PCI Express', 'Liaison PCI Express', 'Collegamento PCI Express', 'Ligação PCI Express', 'PCI Express 链路', 'PCI Express リンク', 'PCI Express 링크'],
    spec_max_clock: ['Maximum clock', 'Reloj máximo', 'Fréquence maximale', 'Frequenza massima', 'Relógio máximo', '最高频率', '最大クロック', '최대 클럭'],
    spec_max_power: ['Maximum power', 'Potencia máxima', 'Puissance maximale', 'Potenza massima', 'Potência máxima', '最大功率', '最大電力', '최대 전력'],
    clock_mem: ['{core} · memory {mem}', '{core} · memoria {mem}', '{core} · mémoire {mem}', '{core} · memoria {mem}', '{core} · memória {mem}', '{core} · 显存 {mem}', '{core} · メモリ {mem}', '{core} · 메모리 {mem}'],
    mode_auto: ['Sleeps when idle', 'Duerme en reposo', 'Veille si inactive', 'Si sospende a riposo', 'Suspende em repouso', '空闲时休眠', 'アイドル時にスリープ', '유휴 시 절전'],
    mode_on: ['Always on', 'Siempre encendida', 'Toujours active', 'Sempre attiva', 'Sempre ativa', '始终开启', '常時オン', '항상 켜짐'],
    awake: ['Awake · {state}', 'Despierta · {state}', 'Éveillée · {state}', 'Attiva · {state}', 'Ativa · {state}', '已唤醒 · {state}', '稼働中 · {state}', '활성 · {state}'],
    asleep: ['Asleep · {state}', 'Dormida · {state}', 'En veille · {state}', 'In sospensione · {state}', 'Em repouso · {state}', '休眠 · {state}', 'スリープ中 · {state}', '절전 · {state}'],
    ver_asleep: ['Read when the card wakes', 'Se lee cuando despierte', 'Lu au réveil de la carte', 'Si legge al risveglio', 'Lido quando acordar', '显卡唤醒后读取', 'カード起動時に読み取り', '카드가 깨면 읽음'],
    ver_asleep_other: ['Read when the dedicated card wakes', 'Se lee cuando despierte la dedicada', 'Lu au réveil de la carte dédiée', 'Si legge al risveglio della dedicata', 'Lido quando a dedicada acordar', '独立显卡唤醒后读取', '専用カード起動時に読み取り', '외장 카드가 깨면 읽음'],
    ver_no_tool: ['{tool} is not installed', 'Falta instalar {tool}', '{tool} n’est pas installé', '{tool} non è installato', '{tool} não está instalado', '未安装 {tool}', '{tool} がありません', '{tool} 미설치'],
    ver_failed: ['Could not be read', 'No se pudo leer', 'Lecture impossible', 'Lettura non riuscita', 'Não foi possível ler', '无法读取', '読み取れません', '읽을 수 없음'],
    hours: ['{h} h in the last {d} days', '{h} h en los últimos {d} días', '{h} h sur les {d} derniers jours', '{h} h negli ultimi {d} giorni', '{h} h nos últimos {d} dias', '最近 {d} 天内 {h} 小时', '過去 {d} 日間で {h} 時間', '최근 {d}일 중 {h}시간'],
  };
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) => (
    [`gpupage.${key}`, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))])));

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

  function inferVendor(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const v = strOrNull(entry.vendor);
    if (v) {
      const low = v.toLowerCase();
      if (low.includes('nvidia')) return 'nvidia';
      if (low.includes('amd') || low.includes('radeon')) return 'amd';
      if (low.includes('intel')) return 'intel';
    }
    const n = (strOrNull(entry.name) || '').toLowerCase();
    if (n.includes('nvidia') || n.includes('geforce') || n.includes('rtx') || n.includes('gtx')) return 'nvidia';
    if (n.includes('amd') || n.includes('radeon')) return 'amd';
    if (n.includes('intel') || n.includes('uhd') || n.includes('iris') || n.includes('arc')) return 'intel';
    return null;
  }

  function explicitKind(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const k = strOrNull(entry.kind || entry.type);
    if (!k) return null;
    const low = k.toLowerCase();
    if (low === 'integrated' || low === 'igpu') return 'integrated';
    if (low === 'dedicated' || low === 'discrete' || low === 'dgpu') return 'dedicated';
    return null;
  }

  function inferKind(entry, fallbackIndex) {
    return explicitKind(entry) || (fallbackIndex === 0 ? 'integrated' : 'dedicated');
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

  function resolveGpuEntry(snapshot, index = 0) {
    const idx = index === 1 ? 1 : 0;
    const snap = unwrapSnapshot(snapshot);
    const defaultKind = idx === 0 ? 'integrated' : 'dedicated';
    if (!snap || typeof snap !== 'object') {
      return { gpu: null, kind: defaultKind, sleeping: false };
    }

    const gpuWrap = snap.gpu && typeof snap.gpu === 'object' ? snap.gpu : {};
    const list = Array.isArray(snap.gpus) ? snap.gpus
      : (Array.isArray(gpuWrap.gpus) ? gpuWrap.gpus
        : (Array.isArray(gpuWrap.devices) ? gpuWrap.devices : null));

    let entry = null;
    if (list && list.length) {
      const wantKind = defaultKind;
      const byKind = list.find((g) => explicitKind(g) === wantKind);
      if (byKind) {
        entry = byKind;
      } else {
        const atIdx = list[idx];
        if (atIdx && typeof atIdx === 'object') {
          const atKind = explicitKind(atIdx);
          if (!atKind || atKind === wantKind) entry = atIdx;
        }
      }
    }

    // The same slots as the sidebar; {} there is a chip without readings.
    const shell = (root && root.RogV25Shell) || FALLBACK_SHELL;
    const slots = !list && shell && shell.gpuSlots ? shell.gpuSlots(snap) : null;
    if (slots) {
      entry = slots[idx] && Object.keys(slots[idx]).length ? slots[idx] : null;
    } else if (!entry) {
      if (idx === 0) {
        if (gpuWrap.igpu && typeof gpuWrap.igpu === 'object') {
          entry = gpuWrap.igpu;
        } else if (gpuWrap.active && typeof gpuWrap.active === 'object') {
          const activeKind = explicitKind(gpuWrap.active);
          const v = inferVendor(gpuWrap.active);
          if (activeKind === 'integrated' || (!activeKind && v !== 'nvidia' && gpuWrap.mode === 'Integrated')) {
            entry = gpuWrap.active;
          }
        }
      } else if (gpuWrap.dgpu && typeof gpuWrap.dgpu === 'object') {
        entry = gpuWrap.dgpu;
      } else if (gpuWrap.active && typeof gpuWrap.active === 'object') {
        const activeKind = explicitKind(gpuWrap.active);
        const v = inferVendor(gpuWrap.active);
        if (activeKind === 'dedicated' || (!activeKind && (v === 'nvidia' || gpuWrap.mode === 'Hybrid' || gpuWrap.mode === 'AsusMuxDgpu'))) {
          entry = gpuWrap.active;
        }
      }
    }

    const gpuInfo = (gpuWrap.info && typeof gpuWrap.info === 'object' ? gpuWrap.info : null)
      || (snap.gpu_info && typeof snap.gpu_info === 'object' ? snap.gpu_info : null);
    const rawState = strOrNull((entry && entry.state) || gpuWrap.state || (gpuInfo && readInfoVal(gpuInfo.state)));
    const reasonCode = strOrNull(gpuInfo && readInfoVal(gpuInfo.reason_code));
    const disabled = gpuWrap.mode === 'Integrated' || reasonCode === 'no_nvidia' || reasonCode === 'gpu_disabled';
    // A card that says it sleeps does, on either slot: the reason code only speaks for NVIDIA.
    const sleeping = Boolean(entry && SLEEP_STATES.has(String(entry.state || '').toLowerCase())) || (idx === 1 && !disabled
      && entry === null && (gpuWrap.active === null || SLEEP_STATES.has(String(rawState || '').toLowerCase()) || reasonCode === 'dgpu_asleep'));
    let kind = inferKind(entry, idx);
    if (entry && !explicitKind(entry)) {
      // `dgpu` is a dedicated card by definition; a lone AMD card does not say which sort it is
      if (entry === gpuWrap.dgpu) kind = 'dedicated';
      else if (idx === 0 && entry === gpuWrap.active && gpuWrap.mode !== 'Integrated') kind = null;
    }

    return {
      gpu: entry,
      kind,
      sleeping,
    };
  }

  function readInfoVal(field) {
    if (field === null || field === undefined) return null;
    if (typeof field !== 'object' || Array.isArray(field)) return field;
    if (field.supported === false || field.stale === true) return null;
    return Object.prototype.hasOwnProperty.call(field, 'value') ? field.value : null;
  }

  function matchVulkanDevice(list, kind) {
    if (!list.length) return null;
    if (kind === 'integrated' || kind === 'dedicated') {
      const matched = list.find((d) => {
        const dt = String((d && (d.device_type || d.type || d.kind)) || '').toLowerCase();
        if (!dt) return false;
        return kind === 'integrated'
          ? (dt.includes('integrat') || dt === 'igpu')
          : (dt.includes('discret') || dt.includes('dedicat') || dt === 'dgpu');
      });
      if (matched) return matched;
      const neutral = list.find((d) => !(d && (d.device_type || d.type || d.kind)));
      return neutral || null;
    }
    return list[0];
  }

  function extractApiVersion(apiObj, fallbackVal, kind) {
    if (strOrNull(fallbackVal)) return strOrNull(fallbackVal);
    if (!apiObj) return null;
    if (typeof apiObj === 'string') return strOrNull(apiObj);
    if (typeof apiObj !== 'object') return null;
    if (apiObj.supported === false || apiObj.stale === true) return null;
    const raw = Object.prototype.hasOwnProperty.call(apiObj, 'value') ? apiObj.value : apiObj;
    if (typeof raw === 'string') return strOrNull(raw);
    if (Array.isArray(raw)) {
      const pick = matchVulkanDevice(raw, kind);
      return pick && typeof pick === 'object'
        ? strOrNull(pick.api_version || pick.version || pick.value)
        : strOrNull(pick);
    }
    if (raw && typeof raw === 'object') {
      return strOrNull(raw.api_version || raw.version || raw.value);
    }
    return null;
  }

  function extractGpuModel(snapshot, index = 0, facts = null) {
    const idx = index === 1 ? 1 : 0;
    const snap = unwrapSnapshot(snapshot);
    const resolved = resolveGpuEntry(snap, idx);
    const g = resolved.gpu || {};
    const gpuWrap = snap && snap.gpu && typeof snap.gpu === 'object' ? snap.gpu : {};
    const gpuInfo = (gpuWrap.info && typeof gpuWrap.info === 'object' ? gpuWrap.info : null)
      || (snap && snap.gpu_info && typeof snap.gpu_info === 'object' ? snap.gpu_info : null)
      || {};
    const controls = snap && snap.power_control && snap.power_control.controls;
    const provFields = snap && snap.provenance && Array.isArray(snap.provenance.fields)
      ? snap.provenance.fields
      : [];

    const sleeping = resolved.sleeping;
    const kind = resolved.kind;
    const vendor = inferVendor(g);
    const useGpuInfo = idx === 1 || (vendor === 'nvidia' && kind === 'dedicated');

    const infoNum = (key) => (useGpuInfo ? numOrNull(readInfoVal(gpuInfo[key])) : null);
    const infoStr = (key) => (useGpuInfo ? strOrNull(readInfoVal(gpuInfo[key])) : null);
    const infoPci = (useGpuInfo && gpuInfo.pci) || {};
    const slot = strOrNull(g.pcie_bus || g.pci_slot || infoPci.pci_slot);
    const card = (facts && facts.cards && facts.cards[slot]) || {};
    const ownTemp = !sleeping ? numOrNull(g.temp) : null;
    // an integrated chip without a sensor of its own sits in the processor package
    const packageTemp = !sleeping && resolved.gpu && kind === 'integrated' && ownTemp === null && snap && snap.cpu
      ? numOrNull(snap.cpu.package) : null;
    // the history keeps the use of the dedicated card only
    const load = kind !== 'integrated' && (resolved.gpu || slot) && facts && facts.load;

    const vramUsedMib = !sleeping ? numOrNull(g.vram_used) : null;
    const vramTotalMib = numOrNull(g.vram_total);
    const sharedMemory = Boolean(g.shared_memory) || (kind === 'integrated' && (vramTotalMib === null || vramTotalMib <= 0));
    const vramUsedGib = vramUsedMib !== null ? vramUsedMib / 1024 : null;
    const vramTotalGib = !sharedMemory && vramTotalMib !== null && vramTotalMib > 0 ? vramTotalMib / 1024 : null;

    const apis = useGpuInfo && gpuInfo.apis && typeof gpuInfo.apis === 'object' ? gpuInfo.apis : {};
    const bootField = provFields.find((f) => f && f.id === 'system_boot_hours');
    const isDedicatedNvidia = kind === 'dedicated' && vendor === 'nvidia';
    const slowdownLimit = isDedicatedNvidia
      ? readControlVal(controls, ['nv_temp_target', 'thermal_target'])
      : null;

    return {
      index: idx,
      kind,
      vendor,
      sleeping,
      name: strOrNull(g.name),
      sharedMemory,
      isDedicatedNvidia,
      util: !sleeping ? numOrNull(g.util) : null,
      utilIsAwake: g.util_source === 'awake',
      temp: ownTemp ?? packageTemp,
      tempIsPackage: packageTemp !== null,
      present: Boolean(resolved.gpu),
      cardAsleep: sleeping || strOrNull(readInfoVal(gpuInfo.reason_code)) === 'dgpu_asleep',
      sharedUsedMib: !sleeping && sharedMemory ? numOrNull(g.shared_used_mib) : null,
      engine3d: !sleeping ? numOrNull(g.engine_3d) : null,
      engineVideo: !sleeping ? numOrNull(g.engine_video) : null,
      hotspot: !sleeping ? numOrNull(g.hotspot ?? g.temp_hotspot ?? g.junction_temp) : null,
      power: !sleeping ? numOrNull(g.power) : null,
      powerLimitW: numOrNull(g.power_limit_w) ?? (useGpuInfo ? numOrNull(readInfoVal(gpuInfo.power_limit_w)) : null),
      clockMhz: !sleeping ? numOrNull(g.clock_mhz) : null,
      vramUsedMib,
      vramTotalMib: !sharedMemory ? vramTotalMib : null,
      vramUsedGib,
      vramTotalGib,
      vramClockMhz: !sleeping ? numOrNull(g.vram_clock_mhz) : null,
      encodeUtil: !sleeping
        ? (numOrNull(g.encode_util ?? g.encoder_util) ?? (useGpuInfo ? numOrNull(readInfoVal(gpuInfo.encoder)) : null))
        : null,
      decodeUtil: !sleeping
        ? (numOrNull(g.decode_util ?? g.decoder_util) ?? (useGpuInfo ? numOrNull(readInfoVal(gpuInfo.decoder)) : null))
        : null,
      fanPercent: !sleeping ? (numOrNull(g.fan_percent) ?? infoNum('fan_percent')) : null,
      fanRpm: !sleeping ? numOrNull(g.fan_rpm) : null,
      specs: {
        driver: strOrNull(g.driver) || (useGpuInfo ? strOrNull(readInfoVal(gpuInfo.driver)) : null),
        vulkan: strOrNull(card.vulkan) || extractApiVersion(apis.vulkan, g.vulkan, kind),
        opengl: strOrNull(card.opengl) || extractApiVersion(apis.opengl, g.opengl, kind),
        vulkanReason: card.vulkan_reason || null,
        openglReason: card.opengl_reason || null,
        vbios: infoStr('vbios'),
        linkGen: infoNum('pcie_gen_max'),
        linkWidth: infoNum('pcie_width_max'),
        maxClockMhz: numOrNull(g.max_clock_mhz) ?? infoNum('clock_max_mhz'),
        maxVramClockMhz: infoNum('vram_clock_max_mhz'),
        maxPowerW: infoNum('power_max_w'),
        runtimeControl: strOrNull(g.runtime_control || infoPci.runtime_control),
        powerState: strOrNull(g.power_state || infoPci.power_state),
        loadMinutes: load ? numOrNull(load.minutes) : null,
        loadDays: load ? numOrNull(load.days) : null,
        cuda: vendor === 'nvidia' ? (strOrNull(g.cuda) || (useGpuInfo ? strOrNull(readInfoVal(gpuInfo.cuda)) : null)) : null,
        computeUnits: vendor === 'amd' ? numOrNull(g.compute_units ?? g.cu) : null,
        executionUnits: vendor === 'intel' ? numOrNull(g.execution_units ?? g.eu) : null,
        arch: strOrNull(g.arch) || infoStr('arch') || strOrNull(card.arch),
        pci: slot,
        mode: strOrNull(gpuWrap.mode),
        pstate: !sleeping ? (strOrNull(g.pstate) || infoStr('pstate')) : null,
        slowdownLimit,
        bootHours: bootField && isNum(bootField.value) ? bootField.value : null,
        gpuHours: numOrNull(g.gpu_hours),
      },
    };
  }

  function dynamicPowerMax(samples, floor) {
    let peak = floor;
    for (let i = 0; i < samples.length; i += 1) {
      if (isNum(samples[i]) && samples[i] > peak) peak = samples[i];
    }
    return Math.max(floor, Math.ceil(peak / 10) * 10);
  }

  function fmtClock(mhz) {
    if (!isNum(mhz) || mhz < 0) return null;
    if (mhz >= 1000) return `${(mhz / 1000).toFixed(2)} GHz`;
    return `${Math.round(mhz)} MHz`;
  }

  function fmtMib(mib) {
    if (!isNum(mib)) return null;
    return mib >= 1024 ? `${(mib / 1024).toFixed(1)} GiB` : `${group3(mib)} MiB`;
  }

  function fmtMibPair(usedMib, totalMib) {
    if (!isNum(usedMib) || !isNum(totalMib) || totalMib <= 0) return null;
    if (totalMib >= 1024) {
      const u = (usedMib / 1024).toFixed(1);
      const t = (totalMib / 1024).toFixed(1).replace(/\.0$/, '');
      return `${u} / ${t} GiB`;
    }
    return `${group3(usedMib)} / ${group3(totalMib)} MiB`;
  }

  const STAT_KEYS = [
    ['usage', 'gpu.stat_usage'],
    ['clock', 'gpu.stat_clock'],
    ['vram', 'gpu.stat_vram'],
    ['vram_clock', 'gpu.stat_vram_clock'],
    ['temp', 'gpu.stat_temp'],
    ['power', 'gpu.stat_power'],
    ['fan', 'gpu.stat_fan'],
    ['engine_3d', 'gpupage.engine_3d'],
    ['engine_video', 'gpupage.engine_video'],
  ];

  const SPEC_KEYS = [
    ['driver', 'gpu.spec_driver'],
    ['vulkan', 'gpu.spec_vulkan'],
    ['opengl', 'gpu.spec_opengl'],
    ['compute', 'gpu.spec_cuda'],
    ['arch', 'gpu.spec_arch'],
    ['pci', 'gpu.spec_pci'],
    ['mode', 'gpu.spec_mode'],
    ['pstate', 'gpu.spec_pstate'],
    ['max_clock', 'gpupage.spec_max_clock'],
    ['max_power', 'gpupage.spec_max_power'],
    ['link', 'gpupage.spec_link'],
    ['vbios', 'gpupage.spec_vbios'],
    ['slowdown', 'gpu.spec_slowdown'],
    ['boot_hours', 'gpu.spec_boot_hours'],
    ['gpu_hours', 'gpu.spec_gpu_hours'],
  ];

  function renderPageSkeleton(idx, tFn, doc, shellApi) {
    const statCells = STAT_KEYS.map(([id, key]) => (
      `<div class="v25-stat-cell" data-v25-gpu-cell="${id}">`
      + `<span class="v25-lb" data-v25-gpu-lbl="${key}" data-v25-gpu="lbl-${id}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-stat-val" data-v25-gpu="stat-${id}">—</span>`
      + '</div>'
    )).join('');

    const bootTip = tr(tFn, 'gpu.boot_hours_tip', null, doc);
    const infoBtn = `<button type="button" class="v25-sum-info" data-v25-gpu="boot-tip" title="${esc(bootTip)}" aria-label="${esc(bootTip)}">${iconSvg(shellApi, 'info', 14)}</button>`;

    const specRows = SPEC_KEYS.map(([id, key]) => {
      const tipHtml = id === 'boot_hours' ? ` ${infoBtn}` : '';
      return `<div class="v25-kv-row" data-v25-gpu-row="${id}">`
        + `<dt class="v25-kv-key"><span data-v25-gpu-lbl="${key}" data-v25-gpu="lbl-${id}">${esc(tr(tFn, key, null, doc))}</span>${tipHtml}</dt>`
        + `<dd class="v25-kv-val" data-v25-gpu="spec-${id}">—</dd>`
        + '</div>';
    }).join('');

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-gpu="title">${esc(tr(tFn, 'gpu.title_n', { n: idx }, doc))}</h1>`
      + '<span class="v25-page-sub" data-v25-gpu="subtitle">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div class="v25-gpu-grid">'
      + '<div data-v25-gpu-graph="util"></div>'
      + '<div data-v25-gpu-graph="vram"></div>'
      + '<div>'
      + '<div data-v25-gpu-graph="codec"></div>'
      + `<div class="v25-gpu-legend" data-v25-gpu="codec-legend" data-v25-gpu-lbl="gpu.codec_legend">${esc(tr(tFn, 'gpu.codec_legend', null, doc))}</div>`
      + '</div>'
      + '<div data-v25-gpu-graph="temp"></div>'
      + '<div class="v25-gpu-wide" data-v25-gpu-graph="power"></div>'
      + '</div>'
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-gpu-lbl="gpu.stats_title">${esc(tr(tFn, 'gpu.stats_title', null, doc))}</h2>`
      + `<div class="v25-stat-grid">${statCells}</div>`
      + `<p class="v25-gpu-legend" data-v25-gpu="own-note" data-v25-gpu-lbl="gpupage.own_note" hidden>${esc(tr(tFn, 'gpupage.own_note', null, doc))}</p>`
      + '</section>'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-gpu-lbl="gpu.specs_title">${esc(tr(tFn, 'gpu.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createGpuPage(opts = {}) {
    const idx = opts.index === 1 ? 1 : 0;
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById(`page-g${idx}`)) || null;
    if (!container) throw new TypeError('createGpuPage requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createGpuPage');
    const shellApi = opts.shell || (root && root.RogV25Shell) || FALLBACK_SHELL;
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let lastSnapshot = opts.snapshot || null;
    const rog = opts.rog || (win && win.rog) || null;
    let facts = null; // versions and history hours, asked while the page is on screen
    let asked = null; // the card state they were asked in
    let failed = false;
    let fanSeen = false;
    let destroyed = false;
    const powerFloor = idx === 0 ? 30 : 115;

    const buffers = {
      util: graphApi.createRingBuffer(HIST_CAPACITY),
      vram: graphApi.createRingBuffer(HIST_CAPACITY),
      encode: graphApi.createRingBuffer(HIST_CAPACITY),
      decode: graphApi.createRingBuffer(HIST_CAPACITY),
      temp: graphApi.createRingBuffer(HIST_CAPACITY),
      power: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    container.innerHTML = renderPageSkeleton(idx, translateFn, doc, shellApi);
    const users = root && root.RogV25MemoryUsers ? root.RogV25MemoryUsers.create({
      container: container.querySelector('.v25-split-main'),
      target: idx === 0 ? 'integrated' : 'dedicated',
      document: doc,
      window: win,
      t: translateFn,
    }) : null;

    const refs = {};
    const rowRefs = {};
    const cellRefs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-gpu]')) {
        refs[el.getAttribute('data-v25-gpu')] = el;
      }
      for (const el of container.querySelectorAll('[data-v25-gpu-row]')) {
        rowRefs[el.getAttribute('data-v25-gpu-row')] = el;
      }
      for (const el of container.querySelectorAll('[data-v25-gpu-cell]')) {
        cellRefs[el.getAttribute('data-v25-gpu-cell')] = el;
      }
    }

    const ctrls = {
      util: graphApi.createGraphController(container.querySelector('[data-v25-gpu-graph="util"]'), {
        document: doc,
        resource: 'gpu',
        height: 120,
        min: 0,
        max: 100,
        tl: tr(translateFn, 'gpu.graph_util', null, doc),
        tr: '100 %',
      }),
      vram: graphApi.createGraphController(container.querySelector('[data-v25-gpu-graph="vram"]'), {
        document: doc,
        resource: 'mem',
        height: 120,
        min: 0,
        max: 8,
        tl: tr(translateFn, 'gpu.graph_vram', null, doc),
        tr: '—',
      }),
      codec: graphApi.createGraphController(container.querySelector('[data-v25-gpu-graph="codec"]'), {
        document: doc,
        resource: 'disk',
        secondaryResource: 'cpu',
        height: 120,
        min: 0,
        max: 100,
        tl: tr(translateFn, 'gpu.graph_codec', null, doc),
        tr: '100 %',
      }),
      temp: graphApi.createGraphController(container.querySelector('[data-v25-gpu-graph="temp"]'), {
        document: doc,
        resource: 'tmp',
        height: 120,
        min: 0,
        max: 100,
        tl: tr(translateFn, 'gpu.graph_temp', null, doc),
        tr: '100 °C',
      }),
      power: graphApi.createGraphController(container.querySelector('[data-v25-gpu-graph="power"]'), {
        document: doc,
        resource: 'bat',
        height: 92,
        min: 0,
        max: powerFloor,
        tl: tr(translateFn, 'gpu.graph_power', null, doc),
        tr: `${powerFloor} W`,
      }),
    };

    function setLabel(ref, key) {
      if (!ref) return;
      ref.setAttribute('data-v25-gpu-lbl', key);
      ref.textContent = tr(translateFn, key, null, doc);
    }

    function hideCell(id, hidden) {
      if (cellRefs[id]) cellRefs[id].hidden = hidden;
    }

    // a fact this card does not have leaves the list; one that could not be read says why
    function spec(id, text) {
      if (rowRefs[id]) rowRefs[id].hidden = !text;
      if (refs[`spec-${id}`]) refs[`spec-${id}`].textContent = text || tr(translateFn, 'gpu.no_data', null, doc);
    }

    function missingVersion(model, reason, tool) {
      if (model.sleeping) return tr(translateFn, 'gpupage.ver_asleep', null, doc);
      if (reason === 'asleep') return tr(translateFn, 'gpupage.ver_asleep_other', null, doc);
      if (reason === 'no_tool') return tr(translateFn, 'gpupage.ver_no_tool', { tool }, doc);
      return reason || failed ? tr(translateFn, 'gpupage.ver_failed', null, doc) : null;
    }

    function renderModel(model) {
      const noData = tr(translateFn, 'gpu.no_data', null, doc);
      if (refs.title) refs.title.textContent = tr(translateFn, 'gpu.title_n', { n: idx }, doc);

      if (refs.subtitle) {
        const kindLabel = tr(
          translateFn,
          model.kind === 'integrated' ? 'gpu.kind_integrated' : 'gpu.kind_dedicated',
          null,
          doc
        );
        const parts = [];
        if (model.name) parts.push(model.name);
        if (model.kind) parts.push(kindLabel);
        if (model.sleeping) parts.push(tr(translateFn, 'gpu.state_suspended', null, doc));
        refs.subtitle.textContent = parts.join(' · ');
      }

      const usageKey = model.utilIsAwake ? 'gpu.stat_awake' : 'gpu.stat_usage';
      if (refs['lbl-usage']) {
        refs['lbl-usage'].setAttribute('data-v25-gpu-lbl', usageKey);
        refs['lbl-usage'].textContent = tr(translateFn, usageKey, null, doc);
      }
      ctrls.util.setLabels({ tl: tr(translateFn, model.utilIsAwake ? usageKey : 'gpu.graph_util', null, doc) });
      if (refs['stat-usage']) refs['stat-usage'].textContent = isNum(model.util) ? `${Math.round(model.util)} %` : noData;
      if (refs['stat-clock']) refs['stat-clock'].textContent = fmtClock(model.clockMhz) || noData;
      const shared = fmtMib(model.sharedUsedMib);
      setLabel(refs['lbl-vram'], shared ? 'gpupage.stat_shared' : 'gpu.stat_vram');
      setLabel(refs['lbl-temp'], model.tempIsPackage ? 'gpupage.temp_package' : 'gpu.stat_temp');
      if (refs['stat-vram']) {
        if (model.sharedMemory) {
          refs['stat-vram'].textContent = shared || tr(translateFn, 'gpu.shared_mem', null, doc);
        } else {
          refs['stat-vram'].textContent = fmtMibPair(model.vramUsedMib, model.vramTotalMib) || noData;
        }
      }
      if (refs['stat-vram_clock']) refs['stat-vram_clock'].textContent = fmtClock(model.vramClockMhz) || noData;
      if (refs['stat-temp']) {
        const hot = isNum(model.temp) && isNum(model.hotspot);
        // with a hotspot the text is long: it takes the whole row instead of two lines
        const cell = refs['stat-temp'].parentNode;
        if (cell && cell.style) cell.style.gridColumn = hot ? '1 / -1' : '';
        if (hot) {
          refs['stat-temp'].textContent = tr(translateFn, 'gpu.hotspot_fmt', {
            core: Math.round(model.temp),
            hot: Math.round(model.hotspot),
          }, doc);
        } else {
          refs['stat-temp'].textContent = isNum(model.temp) ? `${Math.round(model.temp)} °C` : noData;
        }
      }
      if (refs['stat-power']) {
        if (isNum(model.power)) {
          refs['stat-power'].textContent = isNum(model.powerLimitW)
            ? `${model.power.toFixed(1)} / ${Math.round(model.powerLimitW)} W`
            : `${model.power.toFixed(1)} W`;
        } else {
          refs['stat-power'].textContent = noData;
        }
      }
      const fan = isNum(model.fanPercent) ? `${Math.round(model.fanPercent)} %`
        : (isNum(model.fanRpm) ? `${group3(model.fanRpm)} RPM` : null);
      fanSeen = fanSeen || Boolean(fan);
      if (refs['stat-fan']) refs['stat-fan'].textContent = fan || noData;
      // with no card read yet every reading keeps its place; a card that lacks one drops it
      hideCell('fan', model.sleeping ? !fanSeen : model.present && !fan);
      hideCell('vram_clock', (model.sharedMemory || (model.present && !model.sleeping)) && !isNum(model.vramClockMhz));
      for (const [id, value] of [['engine_3d', model.engine3d], ['engine_video', model.engineVideo]]) {
        hideCell(id, !isNum(value));
        if (refs[`stat-${id}`]) refs[`stat-${id}`].textContent = isNum(value) ? `${Math.round(value)} %` : noData;
      }
      if (refs['own-note']) {
        refs['own-note'].hidden = !shared && !isNum(model.engine3d) && !isNum(model.engineVideo);
      }

      const sp = model.specs;
      spec('driver', sp.driver || (model.sleeping ? tr(translateFn, 'gpupage.ver_asleep', null, doc) : noData));
      spec('vulkan', sp.vulkan || missingVersion(model, sp.vulkanReason, 'vulkaninfo') || noData);
      spec('opengl', sp.opengl || missingVersion(model, sp.openglReason, 'eglinfo') || noData);

      const computeKey = model.vendor === 'amd'
        ? 'gpu.spec_cu'
        : (model.vendor === 'intel' ? 'gpu.spec_eu' : 'gpu.spec_cuda');
      setLabel(refs['lbl-compute'], computeKey);
      const units = model.vendor === 'amd' ? sp.computeUnits : sp.executionUnits;
      spec('compute', model.vendor === 'nvidia' ? sp.cuda : (isNum(units) ? String(units) : null));

      spec('arch', sp.arch);
      spec('pci', sp.pci);
      const control = { auto: 'gpupage.mode_auto', on: 'gpupage.mode_on' }[sp.runtimeControl];
      spec('mode', sp.mode || (control ? tr(translateFn, control, null, doc) : null));
      const state = sp.powerState && tr(translateFn, model.sleeping ? 'gpupage.asleep' : 'gpupage.awake',
        { state: sp.powerState }, doc);
      spec('pstate', sp.pstate ? [sp.pstate, sp.powerState].filter(Boolean).join(' · ') : state);

      const core = fmtClock(sp.maxClockMhz);
      const mem = fmtClock(sp.maxVramClockMhz);
      spec('max_clock', core && mem ? tr(translateFn, 'gpupage.clock_mem', { core, mem }, doc) : core);
      spec('max_power', isNum(sp.maxPowerW) ? `${Math.round(sp.maxPowerW)} W` : null);
      spec('link', sp.linkGen && sp.linkWidth ? `PCIe ${sp.linkGen}.0 ×${sp.linkWidth}` : null);
      spec('vbios', sp.vbios);

      spec('slowdown', model.isDedicatedNvidia && isNum(sp.slowdownLimit) ? `${Math.round(sp.slowdownLimit)} °C` : null);

      if (refs['spec-boot_hours']) {
        // one line: only the hours show; the (i) button says where they come from
        const [hours, source] = (isNum(sp.bootHours)
          ? tr(translateFn, 'gpu.boot_hours_val', { h: group3(sp.bootHours) }, doc)
          : noData).split(' · ');
        refs['spec-boot_hours'].textContent = hours;
        if (rowRefs.boot_hours) rowRefs.boot_hours.hidden = !isNum(sp.bootHours);
        if (source) {
          const hidden = doc.createElement('span');
          hidden.hidden = true;
          hidden.textContent = ` · ${source}`;
          refs['spec-boot_hours'].appendChild(hidden);
        }
      }
      if (isNum(sp.gpuHours)) {
        const hTxt = Number.isInteger(sp.gpuHours) ? group3(sp.gpuHours) : sp.gpuHours.toFixed(1);
        spec('gpu_hours', tr(translateFn, 'gpu.gpu_hours_val', { h: hTxt }, doc));
      } else {
        spec('gpu_hours', isNum(sp.loadMinutes) && isNum(sp.loadDays)
          ? tr(translateFn, 'gpupage.hours', { h: (sp.loadMinutes / 60).toFixed(1), d: sp.loadDays }, doc)
          : null);
      }
    }

    function renderGraphs(model) {
      const noData = tr(translateFn, 'gpu.no_data', null, doc);
      ctrls.util.update(buffers.util.slice(HIST_CAPACITY));

      const shared = model.sharedMemory && isNum(model.sharedUsedMib);
      ctrls.vram.setLabels({ tl: tr(translateFn, shared ? 'gpupage.stat_shared' : 'gpu.graph_vram', null, doc) });
      if (shared) {
        const samples = buffers.vram.slice(HIST_CAPACITY);
        const top = Math.max(1, Math.ceil(Math.max(0, ...samples.filter(isNum))));
        ctrls.vram.setLabels({ tr: `${top} GiB` });
        ctrls.vram.update(samples, null, { max: top });
      } else if (model.sharedMemory || !isNum(model.vramTotalGib)) {
        ctrls.vram.setLabels({ tr: model.sharedMemory ? tr(translateFn, 'gpu.shared_mem', null, doc) : noData });
        ctrls.vram.update(buffers.vram.slice(HIST_CAPACITY), null, { max: 1 });
      } else {
        const totLbl = `${model.vramTotalGib >= 1 ? model.vramTotalGib.toFixed(1).replace(/\.0$/, '') : model.vramTotalGib.toFixed(2)} GiB`;
        ctrls.vram.setLabels({ tr: totLbl });
        ctrls.vram.update(buffers.vram.slice(HIST_CAPACITY), null, { max: model.vramTotalGib });
      }

      const videoEngine = model.sharedMemory && isNum(model.engineVideo);
      ctrls.codec.setLabels({ tl: tr(translateFn, videoEngine ? 'gpupage.engine_video' : 'gpu.graph_codec', null, doc) });
      if (refs['codec-legend']) refs['codec-legend'].hidden = videoEngine;
      ctrls.codec.update(buffers.encode.slice(HIST_CAPACITY), buffers.decode.slice(HIST_CAPACITY));
      ctrls.temp.setLabels({ tl: tr(translateFn, model.tempIsPackage ? 'gpupage.temp_package' : 'gpu.graph_temp', null, doc) });
      ctrls.temp.update(buffers.temp.slice(HIST_CAPACITY));

      const pSamples = buffers.power.slice(HIST_CAPACITY);
      const floor = isNum(model.powerLimitW) && model.powerLimitW > 0 ? model.powerLimitW : powerFloor;
      const pCeil = dynamicPowerMax(pSamples, floor);
      ctrls.power.setLabels({ tr: `${Math.round(pCeil)} W` });
      ctrls.power.update(pSamples, null, { max: pCeil });
    }

    function redraw() {
      const model = extractGpuModel(lastSnapshot, idx, facts);
      renderModel(model);
      renderGraphs(model);
    }

    // Once on screen, and once more if a card was asleep then and is awake now.
    function askFacts(model) {
      if (container.hidden) {
        if (failed) { failed = false; asked = null; }
        return;
      }
      if (!rog || typeof rog.getGpuApis !== 'function' || !(model.present || model.sleeping)) return;
      const state = model.cardAsleep ? 'asleep' : 'awake';
      if (asked === 'awake' || asked === state) return;
      asked = state;
      Promise.resolve(rog.getGpuApis()).then((reply) => {
        if (!reply || reply.ok === false || !reply.cards) throw new Error('unreadable');
        facts = reply;
        failed = false;
      }).catch(() => {
        failed = true;
      }).then(() => {
        if (!destroyed) redraw();
      });
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractGpuModel(lastSnapshot, idx, facts);
      const shouldPush = !updateOpts || updateOpts.push !== false;
      if (shouldPush) {
        buffers.util.push(model.util);
        const sharedGib = isNum(model.sharedUsedMib) ? model.sharedUsedMib / 1024 : null;
        buffers.vram.push(model.sharedMemory ? sharedGib : model.vramUsedGib);
        buffers.encode.push(model.sharedMemory ? (model.engineVideo ?? model.encodeUtil) : model.encodeUtil);
        buffers.decode.push(model.decodeUtil);
        buffers.temp.push(model.temp);
        buffers.power.push(model.power);
      }
      renderModel(model);
      renderGraphs(model);
      askFacts(model);
      return model;
    }

    function refreshLabels() {
      if (users) users.refreshLabels();
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-gpu-lbl]')) {
          const k = el.getAttribute('data-v25-gpu-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      if (refs['boot-tip']) {
        const bootTip = tr(translateFn, 'gpu.boot_hours_tip', null, doc);
        refs['boot-tip'].setAttribute('title', bootTip);
        refs['boot-tip'].setAttribute('aria-label', bootTip);
      }
      ctrls.util.setLabels({ tl: tr(translateFn, 'gpu.graph_util', null, doc) });
      ctrls.vram.setLabels({ tl: tr(translateFn, 'gpu.graph_vram', null, doc) });
      ctrls.codec.setLabels({ tl: tr(translateFn, 'gpu.graph_codec', null, doc) });
      ctrls.temp.setLabels({ tl: tr(translateFn, 'gpu.graph_temp', null, doc) });
      ctrls.power.setLabels({ tl: tr(translateFn, 'gpu.graph_power', null, doc) });
      redraw();
    }

    if (opts.snapshot) {
      update(opts.snapshot, { push: true });
    } else {
      const emptyModel = extractGpuModel(null, idx);
      renderModel(emptyModel);
      renderGraphs(emptyModel);
    }

    return {
      buffers,
      update,
      refreshLabels,
      destroy() {
        if (users) users.destroy();
        destroyed = true;
        for (const ctrl of Object.values(ctrls)) ctrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  function renderGpuPage(opts) {
    return createGpuPage(opts);
  }

  const api = {
    I18N_FALLBACKS,
    TEXT,
    resolveGpuEntry,
    extractGpuModel,
    createGpuPage,
    renderGpuPage,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageGpu = api;
})(typeof window !== 'undefined' ? window : null);
