/*
 * v25 Single-screen Summary view: 4 top telemetry cards (CPU, GPU, Memory, Power),
 * 3x2 live history graphs (1m / 3m / 15m), and bottom Fans / Disks / Network row.
 * Classic IIFE exposing window.RogV25Summary and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FALLBACK_GRAPH = typeof require === 'function' ? (() => {
    try { return require('./v25-graph.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_SHELL = typeof require === 'function' ? (() => {
    try { return require('./v25-shell.js'); } catch (_) { return null; }
  })() : null;

  const WIN_KEYS = ['1m', '3m', '15m'];
  const WIN_MINUTES = { '1m': 1, '3m': 3, '15m': 15 };
  const HISTORY_CAPACITY = 900;
  const NET_CAPACITY = 180;
  const NET_WINDOW = 90;
  // one colour per History chart, shared by its line and its number
  const HISTORY_COLORS = { cpu_temp: 'cpu', cpu_power: 'mem', cpu_usage: 'tmp', gpu_temp: 'disk', gpu_power: 'net', gpu_usage: 'fan' };

  const I18N_FALLBACKS = {
    'summary.cpu': { en: 'CPU', es: 'CPU' },
    'summary.gpu': { en: 'GPU', es: 'GPU' },
    'summary.memory': { en: 'Memory', es: 'Memoria' },
    'summary.power': { en: 'Power', es: 'Energía' },
    'summary.history': { en: 'History', es: 'Historial' },
    'summary.fans': { en: 'Fans', es: 'Ventiladores' },
    'summary.disks': { en: 'Disks', es: 'Discos' },
    'summary.network': { en: 'Network', es: 'Red' },
    'summary.ram': { en: 'RAM', es: 'RAM' },
    'summary.vram': { en: 'VRAM', es: 'VRAM' },
    'summary.swap_line': { en: 'Swap {used} / {total} GiB{zram}', es: 'Swap {used} / {total} GiB{zram}' },
    'summary.zram_tag': { en: ' · zram', es: ' · zram' },
    'summary.package': { en: 'Package', es: 'Paquete' },
    'summary.max': { en: 'Max', es: 'Máx.' },
    'summary.avg': { en: 'Avg', es: 'Prom.' },
    'summary.gpu_core': { en: 'Core', es: 'Núcleo' },
    'summary.hotspot': { en: 'Hotspot {temp} °C', es: 'Punto caliente {temp} °C' },
    'summary.avg_max': { en: 'Avg {avg} · Max {max}', es: 'Promedio {avg} · Máx. {max}' },
    'summary.temp_tip': {
      en: 'Package: sensor used by the CPU to throttle (100 °C limit). Max: hottest core. Avg: mean across cores.',
      es: 'Paquete: sensor que usa el procesador para limitar frecuencia (límite 100 °C). Máx.: núcleo más caliente. Promedio: media de los núcleos.',
    },
    'summary.gpu_temp_tip': {
      en: 'Core: primary GPU sensor. Hotspot: warmest spot on the die when reported.',
      es: 'Núcleo: sensor principal de la GPU. Punto caliente: zona más caliente del chip si está disponible.',
    },
    'summary.usage': { en: 'Usage', es: 'Uso' },
    'summary.watt': { en: 'Power', es: 'Potencia' },
    'summary.clock': { en: 'Clock', es: 'Reloj' },
    'summary.on_ac': { en: 'On AC', es: 'Con cargador' },
    'summary.on_battery': { en: 'On battery', es: 'En batería' },
    'summary.limit_fmt': { en: 'limit {pct} %', es: 'límite {pct} %' },
    'summary.health_epp': { en: 'Health {health} · EPP {epp}', es: 'Salud {health} · EPP {epp}' },
    'summary.fan_limit_title': { en: 'Limit {pct} %', es: 'Límite {pct} %' },
    'fans.max_estimated': { en: 'maximum estimated', es: 'máximo estimado' },
    'summary.recv': { en: 'Receive', es: 'Recibe' },
    'summary.send': { en: 'Send', es: 'Envía' },
    'summary.win_1m': { en: '1 min', es: '1 min' },
    'summary.win_3m': { en: '3 min', es: '3 min' },
    'summary.win_15m': { en: '15 min', es: '15 min' },
    'summary.ago_fmt': { en: '{m} min ago', es: 'hace {m} min' },
    'summary.now': { en: 'now', es: 'ahora' },
    'summary.cpu_temp': { en: 'CPU Temperature', es: 'Temperatura CPU' },
    'summary.cpu_power': { en: 'CPU Power', es: 'Potencia CPU' },
    'summary.cpu_usage': { en: 'CPU Usage', es: 'Uso CPU' },
    'summary.gpu_temp': { en: 'GPU Temperature', es: 'Temperatura GPU' },
    'summary.gpu_power': { en: 'GPU Power', es: 'Potencia GPU' },
    'summary.gpu_usage': { en: 'GPU Usage', es: 'Uso GPU' },
    'summary.rpm_fmt': { en: '{rpm} rpm', es: '{rpm} rpm' },
    'summary.no_data': { en: '—', es: '—' },
    'summary.fan_cpu': { en: 'CPU', es: 'CPU' },
    'summary.fan_gpu': { en: 'GPU', es: 'GPU' },
    'summary.fan_mid': { en: 'Mid', es: 'Medio' },
    'summary.disk_io': { en: '↓ {read} · ↑ {write} MB/s', es: '↓ {read} · ↑ {write} MB/s' },
    'summary.mem_pair': { en: '{used} / {total} GiB · {pct} %', es: '{used} de {total} GiB · {pct} %' },
    'summary.disk_pair': { en: '{used} / {total} GB', es: '{used} de {total} GB' },
    'profile.power_saver': { en: 'Silent', es: 'Silencioso' },
    'profile.balanced': { en: 'Balanced', es: 'Balanceado' },
    'profile.performance': { en: 'Performance', es: 'Rendimiento' },
  };

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function numOrNull(v) {
    return isNum(v) ? (v === 0 ? 0 : v) : null;
  }

  function clampPct(v) {
    if (!isNum(v)) return 0;
    return Math.max(0, Math.min(100, Math.round(v)));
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
    const lang = currentLang(doc);
    const entry = I18N_FALLBACKS[key];
    const fallback = typeof entry === 'string'
      ? entry
      : ((entry && (entry[lang] || entry.en)) || '');
    if (typeof translateFn === 'function') {
      const out = translateFn(key, vars && typeof vars === 'object' ? vars : undefined);
      if (typeof out === 'string' && out && out !== key) return formatVars(out, vars);
    }
    return fallback ? formatVars(fallback, vars) : key;
  }

  function iconSvg(shell, name, size) {
    if (shell && typeof shell.iconSvg === 'function') return shell.iconSvg(name, size);
    const paths = {
      bat: 'M2 5h10.5v6h-10.5zM12.5 7h1.5v2h-1.5zM3.5 6.5h4v3h-4z',
      info: 'M8 8m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M8 7v4.5M8 4.6h.01',
    };
    const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 16;
    const d = paths[name] || paths.info;
    return `<svg width="${px}" height="${px}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"></path></svg>`;
  }

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function resolveActiveGpu(snap) {
    if (!snap) return null;
    if (snap.gpu && snap.gpu.active && typeof snap.gpu.active === 'object') return snap.gpu.active;
    if (snap.gpu && snap.gpu.dgpu) return snap.gpu.dgpu; // asleep: a name, no readings
    // No dedicated card at all: the only chip is shown. A sleeping one lends no other numbers.
    const shell = (root && root.RogV25Shell)
      || (typeof require === 'function' ? require('./v25-shell.js') : null);
    const slots = shell && shell.gpuSlots ? shell.gpuSlots(snap) : null;
    if (slots && !slots[1]) return slots[0];
    if (Array.isArray(snap.gpus) && snap.gpus[0] && typeof snap.gpus[0] === 'object') return snap.gpus[0];
    if (snap.gpu && Array.isArray(snap.gpu.gpus) && snap.gpu.gpus[0]) return snap.gpu.gpus[0];
    if (snap.gpu && Array.isArray(snap.gpu.devices) && snap.gpu.devices[0]) return snap.gpu.devices[0];
    return null;
  }

  function resolveDisks(snap) {
    if (!snap) return [];
    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    if (Array.isArray(sys.disks) && sys.disks.length) return sys.disks;
    if (Array.isArray(snap.disks) && snap.disks.length) return snap.disks;
    if (Array.isArray(sys.disk_io) && sys.disk_io.length) return sys.disk_io;
    if (Array.isArray(snap.disk_io) && snap.disk_io.length) return snap.disk_io;
    return [];
  }

  function resolveFanMeta(rawFan, index) {
    const label = String((rawFan && rawFan.label) || '').toLowerCase();
    if (label.includes('cpu') || index === 0) return { id: 'fan1', key: 'cpu', nameKey: 'summary.fan_cpu' };
    if (label.includes('gpu') || index === 1) return { id: 'fan2', key: 'gpu', nameKey: 'summary.fan_gpu' };
    if (label.includes('mid') || index === 2) return { id: 'fan3', key: 'mid', nameKey: 'summary.fan_mid' };
    return { id: `fan${index + 1}`, key: `fan${index + 1}`, nameKey: null };
  }

  function resolveFanScale(fan, fanId, fanKey, opts) {
    const o = opts || {};
    const byKey = (map) => (map && typeof map === 'object' ? (map[fanKey] ?? map[fan.label] ?? map[fanId]) : null);
    const calEntry = byKey(o.calibration);
    // the measured maximum: the fan files' own wins over a value saved in this window
    const measured = [fan.max_rpm, calEntry && calEntry.maxRpm, byKey(o.maxRpm)].find((v) => isNum(v) && v > 0);
    const limits = o.curveLimits;
    let limit = limits && typeof limits === 'object' ? (limits[fanId] ?? limits[fan.label] ?? limits[fanKey]) : null;
    if (!isNum(limit)) {
      const curve = byKey(o.activeCurve);
      const pwms = curve && Array.isArray(curve.pwms) ? curve.pwms.filter(isNum) : [];
      limit = pwms.length ? (Math.max(...pwms) / 255) * 100 : null;
    }
    const model = (root && root.RogFanCurveModel)
      || (typeof require === 'function' ? require('./fan-curve-model.js') : null);
    if (!model) return { max: null, percent: numOrNull(fan.percent ?? fan.pct), limit, capRpm: null };
    return model.fanScale(limit === null ? fan : Object.assign({}, fan, { curve_limit_percent: limit }), measured);
  }

  function normalizeProfileKey(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const v = raw.trim().toLowerCase();
    if (v === 'power-saver' || v === 'quiet' || v === 'silent') return 'power-saver';
    if (v === 'balanced') return 'balanced';
    if (v === 'performance') return 'performance';
    return raw;
  }

  function extractSummaryModel(snapshot, opts) {
    const snap = unwrapSnapshot(snapshot);
    const o = opts || {};
    if (!snap) {
      return {
        cpu: { model: null, temp: null, tempKind: 'package', avg: null, max: null, usage: null, power: null, clockGhz: null },
        gpu: { present: false, name: null, temp: null, hotspot: null, usage: null, power: null, clockMhz: null, vramUsedGib: null, vramTotalGib: null, vramPct: 0 },
        memory: { ramUsedGib: null, ramTotalGib: null, ramPct: null, vramUsedGib: null, vramTotalGib: null, vramPct: null, swapUsedGib: null, swapTotalGib: null, zramActive: false },
        power: { profileRaw: null, profileKey: null, capacity: null, onAc: null, chargeLimit: null, healthPct: null, epp: null },
        fans: [],
        disks: [],
        network: { iface: null, rxMbps: null, txMbps: null },
      };
    }

    const cpuObj = snap.cpu && typeof snap.cpu === 'object' ? snap.cpu : {};
    const cpuPkg = numOrNull(cpuObj.package);
    const cpuMax = numOrNull(cpuObj.max);
    const cpuAvg = numOrNull(cpuObj.avg);
    const cpuTemp = cpuPkg !== null ? cpuPkg : (cpuMax !== null ? cpuMax : cpuAvg);
    const cpuTempKind = cpuPkg !== null ? 'package' : (cpuMax !== null ? 'max' : 'avg');
    const cpuWatts = snap.rapl_available === false ? null : numOrNull(snap.cpu_watts);

    const activeGpu = resolveActiveGpu(snap);
    const vramUsedMib = activeGpu ? numOrNull(activeGpu.vram_used) : null;
    const vramTotalMib = activeGpu ? numOrNull(activeGpu.vram_total) : null;
    const vramUsedGib = vramUsedMib !== null ? vramUsedMib / 1024 : null;
    const vramTotalGib = vramTotalMib !== null && vramTotalMib > 0 ? vramTotalMib / 1024 : null;
    const vramPct = vramUsedGib !== null && vramTotalGib !== null ? clampPct((vramUsedGib / vramTotalGib) * 100) : null;

    const sys = snap.sys && typeof snap.sys === 'object' ? snap.sys : {};
    const ramUsedGib = numOrNull(sys.ram_used_gb);
    const ramTotalGib = numOrNull(sys.ram_total_gb);
    const rawRamPct = numOrNull(sys.ram_percent);
    const ramPct = rawRamPct !== null ? clampPct(rawRamPct)
      : (ramUsedGib !== null && ramTotalGib !== null && ramTotalGib > 0 ? clampPct((ramUsedGib / ramTotalGib) * 100) : null);

    const bat = snap.battery && typeof snap.battery === 'object' ? snap.battery : null;
    const rawProfile = snap.ppd_profile || snap.asus_profile || (snap.platform_profile && snap.platform_profile.current) || null;
    const profileKey = normalizeProfileKey(rawProfile);

    const fans = (Array.isArray(snap.fans) ? snap.fans : []).map((f, idx) => {
      const fanObj = f && typeof f === 'object' ? f : {};
      const meta = resolveFanMeta(fanObj, idx);
      const rpm = numOrNull(fanObj.rpm);
      const scale = resolveFanScale(fanObj, meta.id, meta.key, o);
      return {
        id: meta.id,
        key: meta.key,
        nameKey: meta.nameKey,
        rawLabel: fanObj.label ? String(fanObj.label) : meta.id.toUpperCase(),
        rpm,
        percent: scale.percent,
        curveLimitPercent: scale.limit, // null: no line
        maxRpm: scale.max,
        capRpm: scale.capRpm,
      };
    });

    const disks = resolveDisks(snap).slice(0, 2).map((d, idx) => {
      const diskObj = d && typeof d === 'object' ? d : {};
      const dev = diskObj.block_dev || diskObj.dev || `disk${idx}`;
      const mount = diskObj.mount || diskObj.label || '';
      const name = diskObj.model || diskObj.label || '';
      const usedGb = numOrNull(diskObj.used_gb);
      const totalGb = numOrNull(diskObj.total_gb);
      const rawPct = numOrNull(diskObj.percent);
      const pct = rawPct !== null ? clampPct(rawPct)
        : (usedGb !== null && totalGb !== null && totalGb > 0 ? clampPct((usedGb / totalGb) * 100) : 0);
      return {
        id: idx === 0 ? 'd0' : 'd1',
        dev: String(dev),
        name: String(name),
        mount: String(mount),
        usedGb,
        totalGb,
        percent: pct,
        temp: numOrNull(diskObj.temp),
        readMbps: numOrNull(diskObj.read_mbps),
        writeMbps: numOrNull(diskObj.write_mbps),
      };
    });

    const gpuHotspot = activeGpu
      ? (numOrNull(activeGpu.hotspot) ?? numOrNull(activeGpu.temp_hotspot) ?? numOrNull(activeGpu.junction_temp))
      : null;

    return {
      cpu: {
        model: cpuObj.model ? String(cpuObj.model) : null,
        temp: cpuTemp,
        tempKind: cpuTempKind,
        avg: cpuAvg,
        max: cpuMax,
        usage: numOrNull(cpuObj.usage ?? cpuObj.util),
        power: cpuWatts,
        clockGhz: numOrNull(cpuObj.freq_ghz),
      },
      gpu: {
        present: Boolean(activeGpu),
        name: activeGpu && activeGpu.name ? String(activeGpu.name) : null,
        temp: activeGpu ? numOrNull(activeGpu.temp) : null,
        hotspot: gpuHotspot,
        usage: activeGpu ? numOrNull(activeGpu.util) : null,
        power: activeGpu ? numOrNull(activeGpu.power) : null,
        clockMhz: activeGpu ? numOrNull(activeGpu.clock_mhz) : null,
        vramUsedGib,
        vramTotalGib,
        vramPct: vramPct !== null ? vramPct : 0,
      },
      memory: {
        ramUsedGib,
        ramTotalGib,
        ramPct,
        vramUsedGib,
        vramTotalGib,
        vramPct,
        swapUsedGib: numOrNull(sys.swap_used_gb),
        swapTotalGib: numOrNull(sys.swap_total_gb),
        zramActive: Boolean(sys.zram_active || sys.zram),
      },
      power: {
        profileRaw: rawProfile ? String(rawProfile) : null,
        profileKey,
        capacity: bat ? numOrNull(bat.capacity) : null,
        onAc: bat && typeof bat.on_ac === 'boolean' ? bat.on_ac : null,
        chargeLimit: bat ? numOrNull(bat.charge_limit) : null,
        healthPct: bat ? numOrNull(bat.health_percent) : null,
        epp: cpuObj.epp ? String(cpuObj.epp) : null,
      },
      fans,
      disks,
      network: {
        iface: sys.net_iface || sys.iface || (snap.net && snap.net.iface) || null,
        rxMbps: numOrNull(sys.rx_mbps),
        txMbps: numOrNull(sys.tx_mbps),
      },
    };
  }

  function fmtInt(v, suffix, noData) {
    if (!isNum(v)) return noData;
    return `${Math.round(v)}${suffix}`;
  }

  function fmtFixed(v, digits, suffix, noData) {
    if (!isNum(v)) return noData;
    return `${v.toFixed(digits)}${suffix}`;
  }

  function fmtRate(mbps, noData) {
    if (!isNum(mbps)) return noData;
    if (mbps > 0 && mbps < 1) return `${Math.round(mbps * 1000)} kb/s`;
    return `${mbps.toFixed(1)} Mb/s`;
  }

  function buildDemoFixture() {
    const n = HISTORY_CAPACITY;
    const cpuTemp = new Array(n);
    const cpuPower = new Array(n);
    const cpuUsage = new Array(n);
    const gpuTemp = new Array(n);
    const gpuPower = new Array(n);
    const gpuUsage = new Array(n);
    const net = new Array(NET_CAPACITY);
    const netTx = new Array(NET_CAPACITY);

    for (let i = 0; i < n; i += 1) {
      const t = i / 14;
      const spike = (i % 73 === 0) ? 14 : ((i % 41 === 0) ? 7 : 0);
      cpuTemp[i] = Math.round((66 + 6 * Math.sin(t) + 3 * Math.cos(t * 2.3) + spike * 0.4) * 10) / 10;
      cpuPower[i] = Math.round((13.5 + 7.5 * Math.sin(t * 1.4) + spike * 0.9) * 10) / 10;
      cpuUsage[i] = Math.round(Math.max(2, Math.min(95, 16 + 11 * Math.sin(t * 1.2) + spike * 1.3)) * 10) / 10;
      gpuTemp[i] = Math.round((54 + 3.5 * Math.sin(t * 0.7) + 1.5 * Math.cos(t * 1.9)) * 10) / 10;
      gpuPower[i] = Math.round((5.2 + 3.1 * Math.sin(t * 1.1) + (i % 61 === 0 ? 11 : 0)) * 10) / 10;
      gpuUsage[i] = Math.round(Math.max(1, Math.min(90, 5 + 4 * Math.cos(t * 1.3) + (i % 61 === 0 ? 18 : 0))) * 10) / 10;
    }

    for (let i = 0; i < NET_CAPACITY; i += 1) {
      const t = i / 7;
      net[i] = Math.round((2.6 + 1.9 * Math.sin(t) + (i % 29 === 0 ? 3.8 : 0)) * 100) / 100;
      netTx[i] = Math.round(Math.max(0.05, 0.7 + 0.55 * Math.cos(i / 6) + (i % 37 === 0 ? 1.4 : 0)) * 100) / 100;
    }

    const last = n - 1;
    const snapshots = [0, 1, 2, 3, 4].map((step) => {
      const idx = last - (4 - step);
      const coreGrid = Array.from({ length: 20 }, (_, cIdx) => ({
        cpu: cIdx,
        usage: Math.round(Math.max(2, Math.min(96, 12 + ((cIdx * 7 + step * 5) % 28)))),
        usage_ok: true,
        ghz: Math.round((cIdx < 12 ? 2.4 + (cIdx % 3) * 0.45 : 1.9 + (cIdx % 4) * 0.25) * 100) / 100,
        temp: Math.round(64 + (cIdx % 6) * 2),
        core_id: cIdx < 12 ? Math.floor(cIdx / 2) : cIdx - 6,
      }));
        const igpu = {
          vendor: 'intel',
          kind: 'integrated',
          name: 'Intel UHD Graphics',
          temp: 62,
          util: 3 + step,
          power: 4.5,
          clock_mhz: 350 + step * 25,
          shared_memory: true,
          encode_util: 2,
          decode_util: 4 + step,
          driver: 'i915 · Mesa 25.2',
          vulkan: '1.4.303',
          opengl: '4.6',
          execution_units: 16,
          arch: 'Raptor Lake-S',
          pcie_bus: '0000:00:02.0',
        };
        const dgpu = {
          vendor: 'nvidia',
          kind: 'dedicated',
          name: 'NVIDIA GeForce RTX 4060 Laptop GPU',
          temp: gpuTemp[idx],
          hotspot: Math.round((gpuTemp[idx] + 8) * 10) / 10,
          util: gpuUsage[idx],
          power: gpuPower[idx],
          power_limit_w: 115,
          clock_mhz: 210 + step * 15,
          vram_used: 1280,
          vram_total: 8192,
          vram_clock_mhz: 405,
          encode_util: 4 + step,
          decode_util: 8 + step,
          fan_percent: 60,
          driver: 'nvidia 580',
          vulkan: '1.4.303',
          opengl: '4.6',
          cuda: '13.0',
          arch: 'Ada Lovelace',
          pcie_bus: '0000:01:00.0',
          pstate: 'P8',
        };
        return {
          schema: 1,
          version: '25.0.0',
          ts: 1760000000 + step,
          cpu: {
            model: 'Intel Core i7-13650HX',
            package: cpuTemp[idx],
            avg: Math.round((cpuTemp[idx] - 6) * 10) / 10,
            max: Math.round((cpuTemp[idx] - 2) * 10) / 10,
            usage: cpuUsage[idx],
            freq_ghz: 2.34 + step * 0.05,
            driver: 'intel_pstate',
            governor: 'powersave',
            epp: 'performance',
            throttled_now: false,
            throttle_count: 0,
            throttle_ms: 0,
            tjmax: 100,
            core_grid: coreGrid,
            info: {
              sockets: 1,
              physical_cores: 14,
              logical_cpus: 20,
              performance_cores: 6,
              efficiency_cores: 8,
              base_ghz: 2.6,
              max_ghz: 4.9,
              cache_totals_kib: { l1d: 512, l1i: 768, l2: 20480, l3: 24576 },
              virtualization: { supported: true, firmware_enabled: null, nested: true },
            },
          },
          cpu_watts: cpuPower[idx],
          rapl_available: true,
          ppd_profile: 'performance',
          asus_profile: 'performance',
          power_control: {
            controls: {
              pl1: { value: 35 },
              pl2: { value: 45 },
              nv_temp_target: { value: 75 },
            },
          },
          provenance: {
            fields: [
              { id: 'sys_vendor', group: 'machine', value: 'Example Computers', kind: 'text', source: '/sys/class/dmi/id/sys_vendor', confidence: 'hardware' },
              { id: 'product_name', group: 'machine', value: 'Example Strix 16', kind: 'text', source: '/sys/class/dmi/id/product_name', confidence: 'hardware' },
              { id: 'bios_version', group: 'machine', value: 'EX16.320', kind: 'text', source: '/sys/class/dmi/id/bios_version', confidence: 'hardware' },
              { id: 'bios_date', group: 'machine', value: '2026-08-12', kind: 'text', source: '/sys/class/dmi/id/bios_date', confidence: 'hardware', note: 'bios_changes' },
              { id: 'serial', group: 'machine', value: null, kind: 'text', source: '/sys/class/dmi/id/product_serial', confidence: 'not_exposed', note: 'needs_root' },
              { id: 'first_power_on', group: 'age', value: null, kind: 'date', source: '', confidence: 'not_exposed', note: 'use_hints' },
              { id: 'os_install_estimate', group: 'age', value: 1715342400, kind: 'date', source: 'stat -c %W /etc/machine-id', confidence: 'kernel', note: 'earliest' },
              { id: 'uptime', group: 'age', value: 93780, kind: 'seconds', source: '/proc/uptime', confidence: 'kernel' },
              { id: 'cpu_hours', group: 'usage', value: null, kind: 'hours', source: '', confidence: 'not_exposed', note: 'no_interface' },
              { id: 'disk_hours', group: 'usage', device: 'nvme0n1', value: 2140, kind: 'hours', source: 'smartctl -j -a /dev/nvme0n1', confidence: 'hardware', note: 'smart_cache', age_s: 518400, stale: true },
              { id: 'system_boot_hours', group: 'usage', value: 1312, kind: 'hours', source: 'journalctl --list-boots', confidence: 'kernel', note: 'journal_retained_includes_sleep' },
              { id: 'battery_cycles', group: 'battery', value: 212, kind: 'count', source: '/sys/class/power_supply/BAT0/cycle_count', confidence: 'hardware' },
              { id: 'battery_health', group: 'battery', value: 85.8, kind: 'percent', source: 'energy_full / energy_full_design', confidence: 'hardware' },
              { id: 'battery_manufacture_date', group: 'battery', value: null, kind: 'text', source: '', confidence: 'not_exposed' },
            ],
          },
          gpus: [igpu, dgpu],
          gpu: {
            mode: 'Hybrid',
            active: dgpu,
          },
          fans: [
            { label: 'cpu_fan', rpm: 3800, percent: 87, curve_limit_percent: 92, cap: 6700, max_rpm: 7000 },
            { label: 'gpu_fan', rpm: 2700, percent: 60, curve_limit_percent: 75, cap: 6700, max_rpm: 6800 },
            { label: 'mid_fan', rpm: 4000, percent: 91, curve_limit_percent: 92, cap: 6700, max_rpm: 7500 },
          ],
          battery: {
            capacity: 80,
            on_ac: true,
            charge_limit: 80,
            health_percent: 85.8,
            voltage_v: 16.4,
            cycle_count: 212,
            energy_now_wh: 61.8,
            energy_full_wh: 77.2,
            energy_full_design_wh: 90,
          },
          sensors: [
            { chip: 'iwlwifi_1', label: 'temp1', temp_c: 47, kind: 'wifi' },
            { chip: 'acpitz', label: 'temp1', temp_c: 41, kind: 'board' },
          ],
          sys: {
            ram_used_gb: 13.2,
            ram_total_gb: 46.7,
            ram_percent: 28,
            ram_available_gb: 33.5,
            ram_buffers_gb: 0.4,
            ram_cached_gb: 14.6,
            committed_gb: 19.6,
            commit_limit_gb: 54.7,
            swap_used_gb: 0.0,
            swap_total_gb: 8.0,
            swap_percent: 0,
            zram_active: true,
            zram_used_gb: 0.4,
            zram_ratio: 3.1,
            mem_speed_mts: 4800,
            mem_slots_used: 2,
            mem_slots_total: 2,
            mem_type: 'DDR5',
            mem_form_factor: 'SODIMM',
            hw_reserved_mb: 612,
            shared_gb: 1.1,
            uptime_s: 9000 + step,
            load: [5.61, 4.73, 3.57],
            processes: 412,
            threads: 2318,
            fds: 18904,
            net_iface: 'Wi-Fi',
            rx_mbps: 4.8,
            tx_mbps: 0.22,
            disks: [
              { block_dev: 'nvme0n1', model: 'Samsung SSD 990 PRO 1TB', label: 'home', mount: '/home', used_gb: 564, total_gb: 1021, percent: 55, temp: 51, read_mbps: 0.0, write_mbps: 0.3 },
              { block_dev: 'nvme1n1', model: 'WD_BLACK SN770 1TB', label: 'games', mount: '/mnt/games', used_gb: 680, total_gb: 983, percent: 69, temp: 56, read_mbps: 0.0, write_mbps: 0.0 },
            ],
          },
        };
    });

    return {
      snapshots,
      history: { cpuTemp, cpuPower, cpuUsage, gpuTemp, gpuPower, gpuUsage, net, netTx },
    };
  }

  function buildExtremeFixture() {
    const n = HISTORY_CAPACITY;
    const cpuTemp = new Array(n);
    const cpuPower = new Array(n);
    const cpuUsage = new Array(n);
    const gpuTemp = new Array(n);
    const gpuPower = new Array(n);
    const gpuUsage = new Array(n);
    const net = new Array(NET_CAPACITY);
    const netTx = new Array(NET_CAPACITY);

    for (let i = 0; i < n; i += 1) {
      cpuTemp[i] = Math.round((92 + 13 * ((i % 17) / 16)) * 10) / 10;
      cpuPower[i] = Math.round((140 + 35 * ((i % 13) / 12)) * 10) / 10;
      cpuUsage[i] = Math.round((88 + 12 * ((i % 11) / 10)) * 10) / 10;
      gpuTemp[i] = Math.round((88 + 12 * ((i % 15) / 14)) * 10) / 10;
      gpuPower[i] = Math.round((145 + 30 * ((i % 19) / 18)) * 10) / 10;
      gpuUsage[i] = Math.round((90 + 10 * ((i % 9) / 8)) * 10) / 10;
    }
    for (let i = 0; i < NET_CAPACITY; i += 1) {
      net[i] = Math.round((640 + 359.9 * Math.abs(Math.sin(i / 9))) * 10) / 10;
      netTx[i] = Math.round((420 + 579.9 * Math.abs(Math.cos(i / 7))) * 10) / 10;
    }

    const snapshots = [0, 1, 2, 3, 4].map((step) => {
      const igpu = {
        vendor: 'intel',
        kind: 'integrated',
        name: 'Intel UHD Graphics',
        temp: 84,
        util: 95,
        power: 15.0,
        clock_mhz: 1650,
        shared_memory: true,
        encode_util: 88,
        decode_util: 92,
        driver: 'i915 · Mesa 25.2',
        vulkan: '1.4.303',
        opengl: '4.6',
        execution_units: 32,
        arch: 'Raptor Lake-S',
        pcie_bus: '0000:00:02.0',
      };
      const dgpu = {
        vendor: 'nvidia',
        kind: 'dedicated',
        name: 'NVIDIA GeForce RTX 4090 Laptop GPU',
        temp: 100,
        hotspot: 108,
        util: 100,
        power: 175.0,
        power_limit_w: 175,
        clock_mhz: 2850,
        vram_used: 8192,
        vram_total: 8192,
        vram_clock_mhz: 9000,
        encode_util: 100,
        decode_util: 100,
        fan_percent: 100,
        driver: 'nvidia 580',
        vulkan: '1.4.303',
        opengl: '4.6',
        cuda: '13.0',
        arch: 'Ada Lovelace',
        pcie_bus: '0000:01:00.0',
        pstate: 'P0',
      };
      return {
        schema: 1,
        ts: 1760000100 + step,
        cpu: {
          model: 'Intel Core i9-14900HX',
          package: 105,
          avg: 98,
          max: 105,
          usage: 100,
          freq_ghz: 5.80,
          driver: 'intel_pstate',
          governor: 'powersave',
          epp: 'performance',
          throttle_count: 1420,
          throttle_ms: 98500,
          tjmax: 105,
          core_grid: Array.from({ length: 32 }, (_, cIdx) => ({
            cpu: cIdx,
            usage: 100,
            usage_ok: true,
            ghz: 5.80,
            temp: 105,
            core_id: cIdx < 16 ? Math.floor(cIdx / 2) : cIdx - 8,
          })),
          info: {
            sockets: 1,
            physical_cores: 24,
            logical_cpus: 32,
            performance_cores: 8,
            efficiency_cores: 16,
            base_ghz: 2.2,
            max_ghz: 5.8,
            cache_totals_kib: { l1d: 1024, l1i: 1536, l2: 32768, l3: 36864 },
            virtualization: { supported: true, firmware_enabled: null, nested: true },
          },
        },
        cpu_watts: 175.0,
        rapl_available: true,
        ppd_profile: 'performance',
        asus_profile: 'performance',
        power_control: {
          controls: {
            pl1: { value: 140 },
            pl2: { value: 175 },
            nv_temp_target: { value: 95 },
          },
        },
        provenance: {
          fields: [
            { id: 'system_boot_hours', group: 'usage', value: 12450, kind: 'hours', source: 'journalctl --list-boots', confidence: 'kernel', note: 'journal_retained_includes_sleep' },
          ],
        },
        gpus: [igpu, dgpu],
        gpu: {
          mode: 'Hybrid',
          active: dgpu,
        },
        fans: [
          { label: 'cpu_fan', rpm: 9999, percent: 100, curve_limit_percent: 100, cap: 9999 },
          { label: 'gpu_fan', rpm: 9999, percent: 100, curve_limit_percent: 100, cap: 9999 },
          { label: 'mid_fan', rpm: 9999, percent: 100, curve_limit_percent: 100, cap: 9999 },
        ],
        battery: {
          capacity: 100,
          on_ac: true,
          charge_limit: 100,
          health_percent: 100.0,
        },
        sys: {
          ram_used_gb: 64.0,
          ram_total_gb: 64.0,
          ram_percent: 100,
          ram_available_gb: 0.0,
          ram_buffers_gb: 0.0,
          ram_cached_gb: 0.0,
          committed_gb: 80.0,
          commit_limit_gb: 80.0,
          swap_used_gb: 16.0,
          swap_total_gb: 16.0,
          swap_percent: 100,
          zram_active: true,
          zram_used_gb: 16.0,
          zram_ratio: 4.0,
          mem_speed_mts: 5600,
          mem_slots_used: 2,
          mem_slots_total: 2,
          mem_type: 'DDR5',
          mem_form_factor: 'SODIMM',
          hw_reserved_mb: 1024,
          shared_gb: 4.0,
          uptime_s: 900000 + step,
          load: [32.45, 28.12, 24.09],
          processes: 9999,
          threads: 99999,
          fds: 999999,
          net_iface: 'enp4s0',
          rx_mbps: 999.9,
          tx_mbps: 999.9,
          disks: [
            { block_dev: 'nvme0n1', mount: '/home', used_gb: 9999, total_gb: 9999, percent: 100, temp: 100, read_mbps: 999.9, write_mbps: 999.9 },
            { block_dev: 'nvme1n1', mount: '/mnt/games', used_gb: 9999, total_gb: 9999, percent: 100, temp: 100, read_mbps: 999.9, write_mbps: 999.9 },
          ],
        },
      };
    });

    return {
      snapshots,
      history: { cpuTemp, cpuPower, cpuUsage, gpuTemp, gpuPower, gpuUsage, net, netTx },
    };
  }

  function hasFixtureParam(win, value) {
    try {
      const w = win || (typeof window !== 'undefined' ? window : null);
      const search = w && w.location && w.location.search;
      if (!search) return false;
      return new URLSearchParams(search).get('fixture') === value;
    } catch (_) {
      return false;
    }
  }

  function isDemoFixtureActive(win) {
    return hasFixtureParam(win, 'v25-demo');
  }

  function isExtremeFixtureActive(win) {
    return hasFixtureParam(win, 'v25-extreme');
  }

  // Under the bar: only that the maximum is a guess, while the fan was never measured.
  function fanNote(fan, tFn, doc) {
    return fan.maxRpm ? '' : tr(tFn, 'fans.max_estimated', null, doc);
  }

  function renderFanRowsHtml(fans, tFn, doc) {
    if (!fans.length) return `<div class="v25-lb">${esc(tr(tFn, 'summary.no_data', null, doc))}</div>`;
    return fans.map((f) => {
      const name = f.nameKey ? tr(tFn, f.nameKey, null, doc) : f.rawLabel;
      const noData = tr(tFn, 'summary.no_data', null, doc);
      const rpmText = isNum(f.rpm) ? tr(tFn, 'summary.rpm_fmt', { rpm: Math.round(f.rpm) }, doc) : noData;
      const pctText = isNum(f.percent) ? `${f.percent} %` : noData;
      const fillW = isNum(f.percent) ? f.percent : 0;
      const limitStyle = f.curveLimitPercent === null ? 'display: none' : `left: ${f.curveLimitPercent}%`;
      const limitTitle = tr(tFn, 'summary.fan_limit_title', { pct: f.curveLimitPercent }, doc);
      const note = fanNote(f, tFn, doc);
      return `<button type="button" class="v25-sum-row-btn v25-sum-fan-row" data-v25-go="${esc(f.id)}">`
        + `<span class="v25-sum-fan-name">${esc(name)}</span>`
        + `<span class="v25-sum-fan-rpm">${esc(rpmText)}</span>`
        + '<span class="v25-fanbar" aria-hidden="true">'
        + `<span class="v25-fanbar-fill" style="display: block; width: ${fillW}%"></span>`
        + `<span class="v25-fanbar-limit" title="${esc(limitTitle)}" style="${limitStyle}"></span>`
        + '</span>'
        + `<span class="v25-sum-fan-pct">${esc(pctText)}</span>`
        + `<span class="v25-sum-fan-note"${note ? '' : ' style="display: none"'}>${esc(note)}</span>`
        + '</button>';
    }).join('');
  }

  function renderDiskRowsHtml(disks, tFn, doc) {
    if (!disks.length) return `<div class="v25-lb">${esc(tr(tFn, 'summary.no_data', null, doc))}</div>`;
    return disks.map((d) => {
      const noData = tr(tFn, 'summary.no_data', null, doc);
      const title = [d.name, d.mount === d.name ? '' : d.mount].filter(Boolean).join(' · ') || noData;
      const pair = isNum(d.usedGb) && isNum(d.totalGb)
        ? tr(tFn, 'summary.disk_pair', { used: Math.round(d.usedGb), total: Math.round(d.totalGb) }, doc)
        : noData;
      const tempText = isNum(d.temp) ? `${Math.round(d.temp)} °C` : noData;
      const ioText = isNum(d.readMbps) && isNum(d.writeMbps)
        ? tr(tFn, 'summary.disk_io', { read: d.readMbps.toFixed(1), write: d.writeMbps.toFixed(1) }, doc)
        : noData;
      // A model plus a mount is wider than the card: the name wraps, so the mount is never cut off.
      return `<button type="button" class="v25-sum-row-btn v25-sum-disk-row" data-v25-go="${esc(d.id)}">`
        + `<span class="v25-sum-disk-top"><span style="white-space: normal; overflow-wrap: anywhere" class="v25-sum-disk-name">${esc(title)}</span>`
        + `<span class="v25-sum-disk-size">${esc(pair)}</span></span>`
        + `<span class="v25-bar" style="display: block; color: var(--disk)" aria-hidden="true"><span class="v25-bar-fill" style="display: block; width: ${d.percent}%"></span></span>`
        + `<span class="v25-lb v25-sum-disk-bot"><span>${esc(tempText)}</span><span>${esc(ioText)}</span></span>`
        + '</button>';
    }).join('');
  }

  function renderSummarySkeleton(tFn, doc, shell, activeWin) {
    const cpuTip = tr(tFn, 'summary.temp_tip', null, doc);
    const gpuTip = tr(tFn, 'summary.gpu_temp_tip', null, doc);
    const infoIcon = iconSvg(shell, 'info', 14);
    const batIcon = iconSvg(shell, 'bat', 24);
    const segsHtml = WIN_KEYS.map((w) => {
      const on = w === activeWin;
      const lbl = tr(tFn, `summary.win_${w}`, null, doc);
      return `<button type="button" class="v25-seg${on ? ' on' : ''}" data-v25-win="${w}" aria-pressed="${on ? 'true' : 'false'}">${esc(lbl)}</button>`;
    }).join('');

    const histSlots = [
      ['cpu_temp', 'summary.cpu_temp', HISTORY_COLORS.cpu_temp],
      ['cpu_power', 'summary.cpu_power', HISTORY_COLORS.cpu_power],
      ['cpu_usage', 'summary.cpu_usage', HISTORY_COLORS.cpu_usage],
      ['gpu_temp', 'summary.gpu_temp', HISTORY_COLORS.gpu_temp],
      ['gpu_power', 'summary.gpu_power', HISTORY_COLORS.gpu_power],
      ['gpu_usage', 'summary.gpu_usage', HISTORY_COLORS.gpu_usage],
    ].map(([id, key, res]) => '<div class="v25-sum-hcell">'
      + `<div class="v25-sum-hhead"><span class="v25-sum-hlbl" data-v25-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span>`
      + `<span class="v25-sum-hval" data-v25-sum="hist-${id}" style="color: var(--${res})">—</span></div>`
      + `<div class="v25-sum-hgraph" data-v25-graph="${id}"></div>`
      + '</div>').join('');

    const statTriad = (prefix) => '<div class="v25-sum-stats3">'
      + `<div class="v25-sum-stat"><span class="v25-lb" data-v25-lbl="summary.usage">${esc(tr(tFn, 'summary.usage', null, doc))}</span><span class="v25-sum-sval" data-v25-sum="${prefix}-usage">—</span></div>`
      + `<div class="v25-sum-stat"><span class="v25-lb" data-v25-lbl="summary.watt">${esc(tr(tFn, 'summary.watt', null, doc))}</span><span class="v25-sum-sval" data-v25-sum="${prefix}-power">—</span></div>`
      + `<div class="v25-sum-stat"><span class="v25-lb" data-v25-lbl="summary.clock">${esc(tr(tFn, 'summary.clock', null, doc))}</span><span class="v25-sum-sval" data-v25-sum="${prefix}-clock">—</span></div>`
      + '</div>';

    return '<div class="v25-sum-grid">'
      + '<div class="v25-sum-col-3"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.cpu">${esc(tr(tFn, 'summary.cpu', null, doc))}</h3><span class="v25-lb v25-sum-model" data-v25-sum="cpu-model">—</span></div>`
      + '<div class="v25-sum-temprow">'
      + '<span class="v25-sum-tempwrap" style="color: var(--tmp)"><span class="v25-num v25-sum-temp" data-v25-sum="cpu-temp">—</span><span class="v25-sum-unit" data-v25-sum="cpu-unit"></span></span>'
      + '<span class="v25-sum-tempmeta"><span class="v25-sum-templbl"><span data-v25-sum="cpu-kind">' + esc(tr(tFn, 'summary.package', null, doc)) + '</span> '
      + `<button type="button" class="v25-sum-info" data-v25-sum="cpu-tip" title="${esc(cpuTip)}" aria-label="${esc(cpuTip)}">${infoIcon}</button></span>`
      + '<span class="v25-lb" data-v25-sum="cpu-avgmax">—</span></span></div>'
      + statTriad('cpu')
      + '</section></div>'

      + '<div class="v25-sum-col-3"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.gpu">${esc(tr(tFn, 'summary.gpu', null, doc))}</h3><span class="v25-lb v25-sum-model" data-v25-sum="gpu-model">—</span></div>`
      + '<div class="v25-sum-temprow">'
      + '<span class="v25-sum-tempwrap" style="color: var(--gpu)"><span class="v25-num v25-sum-temp" data-v25-sum="gpu-temp">—</span><span class="v25-sum-unit" data-v25-sum="gpu-unit"></span></span>'
      + '<span class="v25-sum-tempmeta"><span class="v25-sum-templbl"><span data-v25-lbl="summary.gpu_core">' + esc(tr(tFn, 'summary.gpu_core', null, doc)) + '</span> '
      + `<button type="button" class="v25-sum-info" data-v25-sum="gpu-tip" title="${esc(gpuTip)}" aria-label="${esc(gpuTip)}">${infoIcon}</button></span>`
      + '<span class="v25-lb" data-v25-sum="gpu-hotspot"></span></span></div>'
      + statTriad('gpu')
      + '</section></div>'

      + '<div class="v25-sum-col-3"><section class="v25-card v25-sum-card">'
      + `<h3 class="v25-ch" data-v25-lbl="summary.memory">${esc(tr(tFn, 'summary.memory', null, doc))}</h3>`
      + `<div class="v25-sum-kv"><span data-v25-lbl="summary.ram">${esc(tr(tFn, 'summary.ram', null, doc))}</span><span class="v25-sum-tab" data-v25-sum="ram-text">—</span></div>`
      + '<div class="v25-bar" style="color: var(--mem)"><div class="v25-bar-fill" data-v25-sum="ram-bar" style="width: 0%"></div></div>'
      + `<div class="v25-sum-kv"><span data-v25-lbl="summary.vram">${esc(tr(tFn, 'summary.vram', null, doc))}</span><span class="v25-sum-tab" data-v25-sum="vram-text">—</span></div>`
      + '<div class="v25-bar" style="color: var(--gpu)"><div class="v25-bar-fill" data-v25-sum="vram-bar" style="width: 0%"></div></div>'
      + '<span class="v25-lb" data-v25-sum="swap-line">—</span>'
      + '</section></div>'

      + '<div class="v25-sum-col-3"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.power">${esc(tr(tFn, 'summary.power', null, doc))}</h3><span class="v25-lb" data-v25-sum="power-profile">—</span></div>`
      + `<div class="v25-sum-batrow"><span class="v25-sum-baticon" style="color: var(--bat)" aria-hidden="true">${batIcon}</span>`
      + '<span class="v25-sum-batpct" data-v25-sum="bat-pct">—</span>'
      + '<span class="v25-sum-batmeta"><span class="v25-sum-batsrc" data-v25-sum="bat-src">—</span>'
      + '<span class="v25-lb" data-v25-sum="bat-limit"></span></span></div>'
      + '<div class="v25-bar" style="color: var(--bat)"><div class="v25-bar-fill" data-v25-sum="bat-bar" style="width: 0%"></div></div>'
      + '<span class="v25-lb" data-v25-sum="bat-health">—</span>'
      + '</section></div>'

      + '<div class="v25-sum-col-12"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.history">${esc(tr(tFn, 'summary.history', null, doc))}</h3>`
      + `<div class="v25-segs" data-v25-sum="hist-segs" role="group" aria-label="${esc(tr(tFn, 'summary.history', null, doc))}">${segsHtml}</div></div>`
      + `<div class="v25-sum-hgrid">${histSlots}</div>`
      + `<div class="v25-gl"><span data-v25-sum="hist-ago">${esc(tr(tFn, 'summary.ago_fmt', { m: WIN_MINUTES[activeWin] }, doc))}</span>`
      + `<span data-v25-sum="hist-now" data-v25-lbl="summary.now">${esc(tr(tFn, 'summary.now', null, doc))}</span></div>`
      + '</section></div>'

      + '<div class="v25-sum-col-5"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.fans">${esc(tr(tFn, 'summary.fans', null, doc))}</h3></div>`
      + '<div class="v25-sum-rows" data-v25-sum="fans-list"></div>'
      + '</section></div>'

      + '<div class="v25-sum-col-4"><section class="v25-card v25-sum-card">'
      + `<h3 class="v25-ch" data-v25-lbl="summary.disks">${esc(tr(tFn, 'summary.disks', null, doc))}</h3>`
      + '<div class="v25-sum-rows" data-v25-sum="disks-list"></div>'
      + '</section></div>'

      + '<div class="v25-sum-col-3"><section class="v25-card v25-sum-card">'
      + `<div class="v25-sum-chead"><h3 class="v25-ch" data-v25-lbl="summary.network">${esc(tr(tFn, 'summary.network', null, doc))}</h3>`
      + '<span class="v25-lb" data-v25-sum="net-iface"></span></div>'
      + '<div class="v25-sum-stats2">'
      + `<div class="v25-sum-stat"><span class="v25-lb v25-sum-netkey"><svg width="14" height="6" viewBox="0 0 14 6" aria-hidden="true"><line x1="0" y1="3" x2="14" y2="3" style="stroke: var(--net); stroke-width: 2"></line></svg><span data-v25-lbl="summary.recv">${esc(tr(tFn, 'summary.recv', null, doc))}</span></span><span class="v25-sum-sval" data-v25-sum="net-rx">—</span></div>`
      + `<div class="v25-sum-stat"><span class="v25-lb v25-sum-netkey"><svg width="14" height="6" viewBox="0 0 14 6" aria-hidden="true"><line x1="0" y1="3" x2="14" y2="3" style="stroke: var(--mem); stroke-width: 2; stroke-dasharray: 3 2"></line></svg><span data-v25-lbl="summary.send">${esc(tr(tFn, 'summary.send', null, doc))}</span></span><span class="v25-sum-sval" data-v25-sum="net-tx">—</span></div>`
      + '</div>'
      + '<div class="v25-sum-netgraph" data-v25-graph="net"></div>'
      + '</section></div>'
      + '</div>';
  }

  function setStyleProp(el, prop, val) {
    if (!el) return;
    if (el.style && typeof el.style === 'object') {
      el.style[prop] = val;
    } else if (typeof el.setAttribute === 'function') {
      el.setAttribute('style', `${prop}: ${val}`);
    }
  }

  function createSummary(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const container = opts.container || (doc && doc.getElementById('page-sum')) || null;
    if (!container) throw new TypeError('createSummary requires a container element');

    const graphApi = opts.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createSummary');
    const shellApi = opts.shell || (root && root.RogV25Shell) || FALLBACK_SHELL;
    const translateFn = opts.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;

    let activeWindow = WIN_KEYS.includes(opts.initialWindow) ? opts.initialWindow : '3m';
    let lastSnapshot = opts.snapshot || null;
    let lastFanSig = '';
    let lastDiskSig = '';

    container.innerHTML = renderSummarySkeleton(translateFn, doc, shellApi, activeWindow);

    const refs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-sum]')) {
        refs[el.getAttribute('data-v25-sum')] = el;
      }
    }

    const buffers = {
      cpu_temp: graphApi.createRingBuffer(HISTORY_CAPACITY),
      cpu_power: graphApi.createRingBuffer(HISTORY_CAPACITY),
      cpu_usage: graphApi.createRingBuffer(HISTORY_CAPACITY),
      gpu_temp: graphApi.createRingBuffer(HISTORY_CAPACITY),
      gpu_power: graphApi.createRingBuffer(HISTORY_CAPACITY),
      gpu_usage: graphApi.createRingBuffer(HISTORY_CAPACITY),
      net: graphApi.createRingBuffer(NET_CAPACITY),
      net_tx: graphApi.createRingBuffer(NET_CAPACITY),
    };

    const graphSpecs = [
      { id: 'cpu_temp', unit: '°C', zoom: true },
      { id: 'cpu_power', unit: 'W', zoom: true, floor: 0 },
      { id: 'cpu_usage', unit: '%' },
      { id: 'gpu_temp', unit: '°C', zoom: true },
      { id: 'gpu_power', unit: 'W', zoom: true, floor: 0 },
      { id: 'gpu_usage', unit: '%' },
    ];

    const ctrls = {};
    for (const spec of graphSpecs) {
      const host = container.querySelector(`[data-v25-graph="${spec.id}"]`);
      if (host) {
        ctrls[spec.id] = graphApi.createGraphController(host, {
          document: doc,
          resource: HISTORY_COLORS[spec.id],
          height: 92,
          cols: 1,
          rows: 4,
          axis: true,
          unit: spec.unit,
          min: 0,
          max: 100,
        });
      }
    }
    const netHost = container.querySelector('[data-v25-graph="net"]');
    if (netHost) {
      ctrls.net = graphApi.createGraphController(netHost, {
        document: doc,
        resource: 'net',
        secondaryResource: 'mem',
        height: 48,
        grid: false,
        mini: true,
        min: 0,
        max: 10,
        format: (v) => fmtRate(v, ''),
      });
    }

    function renderGraphs() {
      const n = graphApi.WINDOWS[activeWindow] || 180;
      for (const spec of graphSpecs) {
        const ctrl = ctrls[spec.id];
        if (!ctrl) continue;
        const samples = buffers[spec.id].slice(n);
        ctrl.update(samples, null, spec.zoom ? graphApi.zoomRange(samples, spec.floor) : null);
      }
      if (ctrls.net) {
        const rxSamples = buffers.net.slice(NET_WINDOW);
        const txSamples = buffers.net_tx.slice(NET_WINDOW);
        let peak = 5;
        for (const arr of [rxSamples, txSamples]) {
          for (let i = 0; i < arr.length; i += 1) {
            if (isNum(arr[i]) && arr[i] > peak) peak = arr[i];
          }
        }
        ctrls.net.update(rxSamples, txSamples, { max: Math.ceil(peak) });
      }
    }

    function renderCards(model) {
      const noData = tr(translateFn, 'summary.no_data', null, doc);

      if (refs['cpu-model']) refs['cpu-model'].textContent = model.cpu.model || noData;
      if (refs['cpu-temp']) refs['cpu-temp'].textContent = isNum(model.cpu.temp) ? String(Math.round(model.cpu.temp)) : noData;
      if (refs['cpu-unit']) refs['cpu-unit'].textContent = isNum(model.cpu.temp) ? '°C' : '';
      if (refs['cpu-kind']) refs['cpu-kind'].textContent = tr(translateFn, `summary.${model.cpu.tempKind}`, null, doc);
      if (refs['cpu-avgmax']) {
        refs['cpu-avgmax'].textContent = (isNum(model.cpu.avg) || isNum(model.cpu.max))
          ? tr(translateFn, 'summary.avg_max', {
            avg: isNum(model.cpu.avg) ? Math.round(model.cpu.avg) : noData,
            max: isNum(model.cpu.max) ? Math.round(model.cpu.max) : noData,
          }, doc)
          : noData;
      }
      if (refs['cpu-usage']) refs['cpu-usage'].textContent = fmtInt(model.cpu.usage, ' %', noData);
      if (refs['cpu-power']) refs['cpu-power'].textContent = fmtFixed(model.cpu.power, 1, ' W', noData);
      if (refs['cpu-clock']) refs['cpu-clock'].textContent = fmtFixed(model.cpu.clockGhz, 2, ' GHz', noData);

      if (refs['gpu-model']) {
        refs['gpu-model'].textContent = (model.gpu.name || noData).replace(/ Laptop GPU$/, '');
        refs['gpu-model'].title = model.gpu.name || '';
      }
      if (refs['gpu-temp']) refs['gpu-temp'].textContent = isNum(model.gpu.temp) ? String(Math.round(model.gpu.temp)) : noData;
      if (refs['gpu-unit']) refs['gpu-unit'].textContent = isNum(model.gpu.temp) ? '°C' : '';
      if (refs['gpu-hotspot']) {
        refs['gpu-hotspot'].textContent = isNum(model.gpu.hotspot)
          ? tr(translateFn, 'summary.hotspot', { temp: Math.round(model.gpu.hotspot) }, doc)
          : '';
      }
      if (refs['gpu-usage']) refs['gpu-usage'].textContent = fmtInt(model.gpu.usage, ' %', noData);
      if (refs['gpu-power']) refs['gpu-power'].textContent = fmtFixed(model.gpu.power, 1, ' W', noData);
      if (refs['gpu-clock']) refs['gpu-clock'].textContent = fmtInt(model.gpu.clockMhz, ' MHz', noData);

      if (refs['ram-text']) {
        refs['ram-text'].textContent = isNum(model.memory.ramUsedGib) && isNum(model.memory.ramTotalGib)
          ? tr(translateFn, 'summary.mem_pair', {
            used: model.memory.ramUsedGib.toFixed(1),
            total: Math.round(model.memory.ramTotalGib),
            pct: model.memory.ramPct !== null ? model.memory.ramPct : 0,
          }, doc)
          : noData;
      }
      setStyleProp(refs['ram-bar'], 'width', `${model.memory.ramPct !== null ? model.memory.ramPct : 0}%`);

      if (refs['vram-text']) {
        refs['vram-text'].textContent = isNum(model.memory.vramUsedGib) && isNum(model.memory.vramTotalGib)
          ? tr(translateFn, 'summary.mem_pair', {
            used: model.memory.vramUsedGib.toFixed(1),
            total: model.memory.vramTotalGib >= 1 ? model.memory.vramTotalGib.toFixed(1).replace(/\.0$/, '') : model.memory.vramTotalGib.toFixed(1),
            pct: model.memory.vramPct !== null ? model.memory.vramPct : 0,
          }, doc)
          : noData;
      }
      setStyleProp(refs['vram-bar'], 'width', `${model.memory.vramPct !== null ? model.memory.vramPct : 0}%`);

      if (refs['swap-line']) {
        refs['swap-line'].textContent = isNum(model.memory.swapUsedGib) && isNum(model.memory.swapTotalGib)
          ? tr(translateFn, 'summary.swap_line', {
            used: model.memory.swapUsedGib.toFixed(model.memory.swapUsedGib === 0 ? 0 : 1),
            total: Math.round(model.memory.swapTotalGib),
            zram: model.memory.zramActive ? tr(translateFn, 'summary.zram_tag', null, doc) : '',
          }, doc)
          : noData;
      }

      if (refs['power-profile']) {
        const pk = model.power.profileKey;
        const pKey = pk === 'power-saver' ? 'profile.power_saver'
          : (pk === 'balanced' ? 'profile.balanced' : (pk === 'performance' ? 'profile.performance' : null));
        refs['power-profile'].textContent = pKey ? tr(translateFn, pKey, null, doc) : (model.power.profileRaw || noData);
      }
      if (refs['bat-pct']) refs['bat-pct'].textContent = fmtInt(model.power.capacity, ' %', noData);
      if (refs['bat-src']) {
        refs['bat-src'].textContent = model.power.onAc === true
          ? tr(translateFn, 'summary.on_ac', null, doc)
          : (model.power.onAc === false ? tr(translateFn, 'summary.on_battery', null, doc) : noData);
      }
      if (refs['bat-limit']) {
        refs['bat-limit'].textContent = isNum(model.power.chargeLimit)
          ? tr(translateFn, 'summary.limit_fmt', { pct: Math.round(model.power.chargeLimit) }, doc)
          : '';
      }
      setStyleProp(refs['bat-bar'], 'width', `${isNum(model.power.capacity) ? clampPct(model.power.capacity) : 0}%`);
      if (refs['bat-health']) {
        const hStr = isNum(model.power.healthPct) ? `${model.power.healthPct.toFixed(1)} %` : noData;
        const eStr = model.power.epp || noData;
        refs['bat-health'].textContent = tr(translateFn, 'summary.health_epp', { health: hStr, epp: eStr }, doc);
      }

      if (refs['hist-cpu_temp']) refs['hist-cpu_temp'].textContent = fmtInt(model.cpu.temp, ' °C', noData);
      if (refs['hist-cpu_power']) refs['hist-cpu_power'].textContent = fmtFixed(model.cpu.power, 1, ' W', noData);
      if (refs['hist-cpu_usage']) refs['hist-cpu_usage'].textContent = fmtInt(model.cpu.usage, ' %', noData);
      if (refs['hist-gpu_temp']) refs['hist-gpu_temp'].textContent = fmtInt(model.gpu.temp, ' °C', noData);
      if (refs['hist-gpu_power']) refs['hist-gpu_power'].textContent = fmtFixed(model.gpu.power, 1, ' W', noData);
      if (refs['hist-gpu_usage']) refs['hist-gpu_usage'].textContent = fmtInt(model.gpu.usage, ' %', noData);

      if (refs['fans-list']) {
        const fanSig = model.fans.map((f) => f.id).join(',');
        if (fanSig !== lastFanSig || !refs['fans-list'].children.length) {
          lastFanSig = fanSig;
          refs['fans-list'].innerHTML = renderFanRowsHtml(model.fans, translateFn, doc);
        } else {
          const rows = refs['fans-list'].querySelectorAll('.v25-sum-fan-row');
          for (let i = 0; i < model.fans.length && i < rows.length; i += 1) {
            const f = model.fans[i];
            const row = rows[i];
            const rpmEl = row.querySelector('.v25-sum-fan-rpm');
            const fillEl = row.querySelector('.v25-fanbar-fill');
            const limEl = row.querySelector('.v25-fanbar-limit');
            const pctEl = row.querySelector('.v25-sum-fan-pct');
            if (rpmEl) rpmEl.textContent = isNum(f.rpm) ? tr(translateFn, 'summary.rpm_fmt', { rpm: Math.round(f.rpm) }, doc) : noData;
            if (fillEl) setStyleProp(fillEl, 'width', `${isNum(f.percent) ? f.percent : 0}%`);
            const noteEl = row.querySelector('.v25-sum-fan-note');
            if (limEl) {
              setStyleProp(limEl, 'display', f.curveLimitPercent === null ? 'none' : '');
              if (f.curveLimitPercent !== null) setStyleProp(limEl, 'left', `${f.curveLimitPercent}%`);
              limEl.setAttribute('title', tr(translateFn, 'summary.fan_limit_title', { pct: f.curveLimitPercent }, doc));
            }
            if (noteEl) {
              const note = fanNote(f, translateFn, doc);
              noteEl.textContent = note;
              setStyleProp(noteEl, 'display', note ? '' : 'none');
            }
            if (pctEl) pctEl.textContent = isNum(f.percent) ? `${f.percent} %` : noData;
          }
        }
      }

      if (refs['disks-list']) {
        const diskSig = model.disks.map((d) => `${d.id}:${d.name}:${d.mount}`).join(',');
        if (diskSig !== lastDiskSig || !refs['disks-list'].children.length) {
          lastDiskSig = diskSig;
          refs['disks-list'].innerHTML = renderDiskRowsHtml(model.disks, translateFn, doc);
        } else {
          const rows = refs['disks-list'].querySelectorAll('.v25-sum-disk-row');
          for (let i = 0; i < model.disks.length && i < rows.length; i += 1) {
            const d = model.disks[i];
            const row = rows[i];
            const sizeEl = row.querySelector('.v25-sum-disk-size');
            const fillEl = row.querySelector('.v25-bar-fill');
            const botEl = row.querySelector('.v25-sum-disk-bot');
            if (sizeEl) {
              sizeEl.textContent = isNum(d.usedGb) && isNum(d.totalGb)
                ? tr(translateFn, 'summary.disk_pair', { used: Math.round(d.usedGb), total: Math.round(d.totalGb) }, doc)
                : noData;
            }
            if (fillEl) setStyleProp(fillEl, 'width', `${d.percent}%`);
            if (botEl && botEl.children && botEl.children.length >= 2) {
              botEl.children[0].textContent = isNum(d.temp) ? `${Math.round(d.temp)} °C` : noData;
              botEl.children[1].textContent = isNum(d.readMbps) && isNum(d.writeMbps)
                ? tr(translateFn, 'summary.disk_io', { read: d.readMbps.toFixed(1), write: d.writeMbps.toFixed(1) }, doc)
                : noData;
            }
          }
        }
      }

      if (refs['net-iface']) refs['net-iface'].textContent = model.network.iface || '';
      if (refs['net-rx']) refs['net-rx'].textContent = fmtRate(model.network.rxMbps, noData);
      if (refs['net-tx']) refs['net-tx'].textContent = fmtRate(model.network.txMbps, noData);
    }

    function seedHistory(history) {
      if (!history || typeof history !== 'object') return;
      if (Array.isArray(history.cpuTemp)) buffers.cpu_temp.fill(history.cpuTemp);
      if (Array.isArray(history.cpuPower)) buffers.cpu_power.fill(history.cpuPower);
      if (Array.isArray(history.cpuUsage)) buffers.cpu_usage.fill(history.cpuUsage);
      if (Array.isArray(history.gpuTemp)) buffers.gpu_temp.fill(history.gpuTemp);
      if (Array.isArray(history.gpuPower)) buffers.gpu_power.fill(history.gpuPower);
      if (Array.isArray(history.gpuUsage)) buffers.gpu_usage.fill(history.gpuUsage);
      if (Array.isArray(history.net)) buffers.net.fill(history.net);
      if (Array.isArray(history.netTx)) buffers.net_tx.fill(history.netTx);
    }

    function withCalibration(extraOpts) {
      const mergedOpts = Object.assign({}, opts, extraOpts);
      if (!mergedOpts.calibration && root && root.RogV25PageFans && typeof root.RogV25PageFans.loadCalibration === 'function') {
        try {
          mergedOpts.calibration = root.RogV25PageFans.loadCalibration(
            (opts && opts.storage) || (root.localStorage)
          );
        } catch (_) { /* ignore */ }
      }
      return mergedOpts;
    }

    function update(snapshot, updateOpts) {
      lastSnapshot = snapshot || null;
      const model = extractSummaryModel(lastSnapshot, withCalibration(updateOpts));
      if (!updateOpts || updateOpts.push !== false) {
        buffers.cpu_temp.push(model.cpu.temp);
        buffers.cpu_power.push(model.cpu.power);
        buffers.cpu_usage.push(model.cpu.usage);
        buffers.gpu_temp.push(model.gpu.temp);
        buffers.gpu_power.push(model.gpu.power);
        buffers.gpu_usage.push(model.gpu.usage);
        buffers.net.push(model.network.rxMbps);
        buffers.net_tx.push(model.network.txMbps);
      }
      renderCards(model);
      renderGraphs();
      return model;
    }

    function setWindow(winKey) {
      if (!WIN_KEYS.includes(winKey)) return activeWindow;
      activeWindow = winKey;
      if (typeof container.querySelectorAll === 'function') {
        for (const btn of container.querySelectorAll('[data-v25-win]')) {
          const on = btn.getAttribute('data-v25-win') === activeWindow;
          btn.setAttribute('aria-pressed', on ? 'true' : 'false');
          if (btn.classList) {
            if (on) btn.classList.add('on');
            else btn.classList.remove('on');
          }
        }
      }
      if (refs['hist-ago']) {
        refs['hist-ago'].textContent = tr(translateFn, 'summary.ago_fmt', { m: WIN_MINUTES[activeWindow] }, doc);
      }
      renderGraphs();
      return activeWindow;
    }

    function refreshLabels() {
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-lbl]')) {
          const k = el.getAttribute('data-v25-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
        for (const btn of container.querySelectorAll('[data-v25-win]')) {
          const w = btn.getAttribute('data-v25-win');
          btn.textContent = tr(translateFn, `summary.win_${w}`, null, doc);
        }
      }
      const cpuTip = tr(translateFn, 'summary.temp_tip', null, doc);
      if (refs['cpu-tip']) {
        refs['cpu-tip'].setAttribute('title', cpuTip);
        refs['cpu-tip'].setAttribute('aria-label', cpuTip);
      }
      const gpuTip = tr(translateFn, 'summary.gpu_temp_tip', null, doc);
      if (refs['gpu-tip']) {
        refs['gpu-tip'].setAttribute('title', gpuTip);
        refs['gpu-tip'].setAttribute('aria-label', gpuTip);
      }
      if (refs['hist-segs']) {
        refs['hist-segs'].setAttribute('aria-label', tr(translateFn, 'summary.history', null, doc));
      }
      if (refs['hist-ago']) {
        refs['hist-ago'].textContent = tr(translateFn, 'summary.ago_fmt', { m: WIN_MINUTES[activeWindow] }, doc);
      }
      lastFanSig = '';
      lastDiskSig = '';
      renderCards(extractSummaryModel(lastSnapshot, withCalibration()));
      renderGraphs();
    }

    const onClick = (e) => {
      const target = e && e.target;
      if (!target || typeof target.closest !== 'function') return;
      const winBtn = target.closest('[data-v25-win]');
      if (winBtn) {
        setWindow(winBtn.getAttribute('data-v25-win'));
        return;
      }
      const goBtn = target.closest('[data-v25-go]');
      if (goBtn && typeof opts.onNavigate === 'function') {
        opts.onNavigate(goBtn.getAttribute('data-v25-go'));
      }
    };

    if (typeof container.addEventListener === 'function') {
      container.addEventListener('click', onClick);
    }

    if (opts.history) seedHistory(opts.history);
    if (opts.snapshot) {
      update(opts.snapshot, { push: !opts.history });
    } else if (opts.extreme === true || (opts.autoDemo !== false && isExtremeFixtureActive(win))) {
      const fx = buildExtremeFixture();
      seedHistory(fx.history);
      update(fx.snapshots[fx.snapshots.length - 1], { push: false });
    } else if (opts.demo === true || (opts.autoDemo !== false && isDemoFixtureActive(win))) {
      const fx = buildDemoFixture();
      seedHistory(fx.history);
      update(fx.snapshots[fx.snapshots.length - 1], { push: false });
    } else {
      renderCards(extractSummaryModel(null, opts));
      renderGraphs();
    }

    return {
      get windowKey() { return activeWindow; },
      buffers,
      update,
      seedHistory,
      setWindow,
      refreshLabels,
      destroy() {
        if (typeof container.removeEventListener === 'function') {
          container.removeEventListener('click', onClick);
        }
        for (const ctrl of Object.values(ctrls)) ctrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  const api = {
    WIN_KEYS,
    I18N_FALLBACKS,
    extractSummaryModel,
    buildDemoFixture,
    buildExtremeFixture,
    isDemoFixtureActive,
    isExtremeFixtureActive,
    createSummary,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Summary = api;
})(typeof window !== 'undefined' ? window : null);
