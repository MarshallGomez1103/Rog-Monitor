/*
 * v25 dynamic Fans page: supports arbitrary fan index (0, 1, 2, 3, ...),
 * vendor-derived risk zones with user override, measured calibration headroom
 * persisted in localStorage, 8-point curve editor with SVG preview, and
 * RPM/% history graphs via RogV25Graph.
 * Classic IIFE exposing window.RogV25PageFans and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const FALLBACK_GRAPH = typeof require === 'function' ? (() => {
    try { return require('./v25-graph.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_CURVE_MODEL = typeof require === 'function' ? (() => {
    try { return require('./fan-curve-model.js'); } catch (_) { return null; }
  })() : null;
  const FALLBACK_I18N = typeof require === 'function' ? (() => {
    try { return require('./v25-i18n.js'); } catch (_) { return null; }
  })() : null;

  const HIST_CAPACITY = 180;
  const RISK_MIN_C = 55;
  const RISK_MAX_C = 100;
  const DEFAULT_RISK_C = 85;
  const CALIBRATION_KEY = 'v25FanCalibration';
  const RISK_ZONE_PREFIX = 'v25RiskZone:';
  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const CURVE_TEMP_MIN = 20;
  const CURVE_TEMP_MAX = 105;
  const CURVE_POINTS_COUNT = 8;
  const DEFAULT_MAX_RPM = { cpu: 7000, gpu: 6900, mid: 7500 };
  const DEFAULT_CURVE_TEMPS = [30, 40, 50, 60, 70, 80, 90, 100];
  const DEFAULT_CURVE_PCTS = [0, 10, 20, 35, 50, 70, 85, 100];

  // Bumped on every curve write, so the other fan pages read the saved curves again.
  let savedWrites = 0;

  // One measurement at a time, across the fan pages and the old fan dialog.
  let measuring = false;
  function measureOnce(task) {
    if (measuring) return null;
    measuring = true;
    return task().finally(() => { measuring = false; });
  }

  const I18N_FALLBACKS = {
    'fans.title_cpu': { en: 'CPU Fan', es: 'Ventilador CPU' },
    'fans.title_gpu': { en: 'GPU Fan', es: 'Ventilador GPU' },
    'fans.title_mid': { en: 'Mid Fan', es: 'Ventilador medio' },
    'fans.title_n': { en: 'Fan {n}', es: 'Ventilador {n}' },
    'fans.sensor_cpu': { en: 'CPU package', es: 'Paquete CPU' },
    'fans.sensor_gpu': { en: 'GPU core', es: 'Núcleo GPU' },
    'fans.sensor_mid': { en: 'System peak', es: 'Pico del sistema' },
    'fans.sensor_label': { en: '{label}', es: '{label}' },
    'fans.bar_aria': { en: 'Fan speed versus limit', es: 'Velocidad del ventilador frente al límite' },
    'fans.going_at': { en: 'Going at {pct} % · your curve allows {lim} % at {temp} °C', es: 'Va en {pct} % · tu curva permite {lim} % a {temp} °C' },
    'fans.going_at_notemp': { en: 'Going at {pct} % · your curve allows {lim} %', es: 'Va en {pct} % · tu curva permite {lim} %' },
    'fans.reason_intel_cpu': { en: 'The risk zone starts at {risk} °C because Intel sets the {model} limit at {limit} °C: the processor slows itself down there. {risk} °C leaves a {margin} °C margin. You can change it.', es: 'La zona de riesgo empieza en {risk} °C porque Intel fija el límite del {model} en {limit} °C: ahí el procesador se frena solo. {risk} °C deja {margin} °C de margen. Puedes cambiarlo.' },
    'fans.reason_amd_cpu': { en: 'The risk zone starts at {risk} °C because AMD sets the {model} limit at {limit} °C: the processor slows itself down there. {risk} °C leaves a {margin} °C margin. You can change it.', es: 'La zona de riesgo empieza en {risk} °C porque AMD fija el límite del {model} en {limit} °C: ahí el procesador se frena solo. {risk} °C deja {margin} °C de margen. Puedes cambiarlo.' },
    'fans.reason_nvidia_gpu': { en: 'The risk zone starts at {risk} °C because the NVIDIA driver starts reducing {model} clock speed at {limit} °C (its maximum operating temperature). You can change it.', es: 'La zona de riesgo empieza en {risk} °C porque el controlador NVIDIA empieza a bajar la velocidad de {model} en {limit} °C (su temperatura máxima de operación). Puedes cambiarlo.' },
    'fans.reason_amd_gpu': { en: 'The risk zone starts at {risk} °C because AMD sets the {model} critical limit at {limit} °C. {risk} °C leaves a {margin} °C margin. You can change it.', es: 'La zona de riesgo empieza en {risk} °C porque AMD fija el límite crítico de {model} en {limit} °C. {risk} °C deja {margin} °C de margen. Puedes cambiarlo.' },
    'fans.reason_mid': { en: 'This fan tracks the hotter chip: the risk zone starts at {risk} °C, below both the CPU ({cpu_limit} °C) and GPU ({gpu_limit} °C) limits. You can change it.', es: 'Este ventilador sigue al chip más caliente: la zona de riesgo empieza en {risk} °C, por debajo de los límites de CPU ({cpu_limit} °C) y GPU ({gpu_limit} °C). Puedes cambiarlo.' },
    'fans.reason_default': { en: 'The risk zone starts at {risk} °C as a default safe margin because the chip did not expose its thermal limit. You can change it.', es: 'La zona de riesgo empieza en {risk} °C como margen seguro por defecto porque el chip no expuso su límite térmico. Puedes cambiarlo.' },
    'fans.reason_custom': { en: 'Risk zone set manually to {risk} °C (chip default: {derived} °C).', es: 'Zona de riesgo ajustada manualmente a {risk} °C (valor del chip: {derived} °C).' },
    'fans.risk_label': { en: 'Risk zone (°C)', es: 'Zona de riesgo (°C)' },
    'fans.risk_reset': { en: 'Reset', es: 'Restablecer' },
    'fans.risk_aria': { en: 'Risk zone threshold in Celsius', es: 'Umbral de zona de riesgo en Celsius' },
    'fans.curve_title': { en: 'Fan curve', es: 'Curva del ventilador' },
    'fans.curve_apply': { en: 'Apply curve', es: 'Aplicar curva' },
    'fans.curve_applying': { en: 'Applying…', es: 'Aplicando…' },
    'fans.curve_applied': { en: 'Curve applied.', es: 'Curva aplicada.' },
    'fans.curve_error': { en: 'Could not apply curve: {err}', es: 'No se pudo aplicar la curva: {err}' },
    'fans.curve_load_error': { en: 'Could not read the saved curve, so nothing can be applied: {err}', es: 'No se pudo leer la curva guardada, así que no se puede aplicar nada: {err}' },
    'fans.curve_changed': { en: 'This curve was saved somewhere else, so nothing was written. Your edit was dropped; this is the saved curve now.', es: 'Esta curva se guardó desde otro sitio, así que no se escribió nada. Tu cambio se descartó; esta es la curva guardada ahora.' },
    'fans.curve_point_aria': { en: 'Curve point {n}: {temp} °C, {pct} %', es: 'Punto {n} de la curva: {temp} °C, {pct} %' },
    'fans.curve_temp_col': { en: 'Temp (°C)', es: 'Temp (°C)' },
    'fans.curve_pct_col': { en: 'Speed (%)', es: 'Velocidad (%)' },
    'fans.curve_rpm_col': { en: 'Est. RPM', es: 'RPM est.' },
    'fans.calibrate_btn': { en: 'Measure', es: 'Medir' },
    'fans.max_estimated': { en: 'maximum estimated', es: 'máximo estimado' },
    'fans.measure_confirm': { en: 'Measure the maximum speed of the fans? They run at several speeds for 1-3 min and get loud. The system asks for your password.', es: '¿Medir la velocidad máxima de los ventiladores? Giran a varias velocidades durante 1-3 min y suenan fuerte. El sistema pide tu contraseña.' },
    'fans.calibrating': { en: 'Measuring… 1-3 min', es: 'Midiendo… 1-3 min' },
    'fans.calibrated_saved': { en: 'Calibrated limits saved.', es: 'Límites calibrados guardados.' },
    'fans.calibrate_error': { en: 'Calibration failed: {err}', es: 'Error de calibración: {err}' },
    'fans.calibrated_range': { en: '{min}–{max} rpm', es: '{min}–{max} rpm' },
    'fans.history_rpm': { en: 'Speed (RPM)', es: 'Velocidad (RPM)' },
    'fans.history_pct': { en: 'Duty (%)', es: 'Ciclo (%)' },
    'fans.specs_title': { en: 'Details', es: 'Detalles' },
    'fans.spec_sensor': { en: 'Sensor', es: 'Sensor' },
    'fans.spec_rpm': { en: 'Current RPM', es: 'RPM actuales' },
    'fans.spec_pct': { en: 'Duty', es: 'Ciclo' },
    'fans.spec_limit': { en: 'Limit', es: 'Límite' },
    'fans.spec_max_rpm': { en: 'Max RPM', es: 'RPM máx.' },
    'fans.spec_calibrated': { en: 'Measured range', es: 'Rango medido' },
    'fans.spec_noise': { en: 'Estimated noise', es: 'Ruido estimado' },
    'fans.dba_fmt': { en: '{v} dBA', es: '{v} dBA' },
    'fans.no_data': { en: '—', es: '—' },
  };

  function isNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function numOrNull(v) {
    return isNum(v) ? (v === 0 ? 0 : v) : null;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function clampPct(v) {
    return isNum(v) ? clamp(v, 0, 100) : 0;
  }

  function pctToPwm(pct) {
    return clamp(Math.round((clampPct(Number(pct)) * 255) / 100), 0, 255);
  }

  function pwmToPct(pwm) {
    return isNum(pwm) ? clamp(Math.round((pwm / 255) * 100), 0, 100) : 0;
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

  function unwrapSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return null;
    if (snapshot.data && typeof snapshot.data === 'object') return snapshot.data;
    return snapshot;
  }

  function getCurveModel() {
    return (root && root.RogFanCurveModel) || FALLBACK_CURVE_MODEL || null;
  }

  function pickCpu(snap) {
    if (!snap || typeof snap !== 'object') return null;
    return (snap.cpu && typeof snap.cpu === 'object') ? snap.cpu : null;
  }

  function isSafeKey(key) {
    return typeof key === 'string' && key.trim().length > 0 && !UNSAFE_KEYS.has(key.trim());
  }

  function pickGpu(snap) {
    if (!snap || typeof snap !== 'object') return null;
    if (snap.gpu && typeof snap.gpu === 'object' && snap.gpu.active && typeof snap.gpu.active === 'object') {
      return snap.gpu.active;
    }
    if (Array.isArray(snap.gpus) && snap.gpus.length) {
      const dgpu = snap.gpus.find((g) => g && (g.discrete || /nvidia|radeon/i.test(String(g.vendor || g.name || g.model || ''))));
      return dgpu || snap.gpus[0];
    }
    if (snap.gpu && typeof snap.gpu === 'object' && !('active' in snap.gpu)) {
      return snap.gpu;
    }
    return null;
  }

  function cpuVendorHint(cpu) {
    if (!cpu) return '';
    const txt = `${cpu.vendor || ''} ${cpu.model || ''} ${cpu.brand || ''} ${cpu.name || ''}`.toLowerCase();
    if (/\bamd\b|ryzen|epyc|threadripper/.test(txt)) return 'amd';
    if (/intel|core\s*(i[3579]|ultra)|xeon/.test(txt)) return 'intel';
    return '';
  }

  function gpuVendorHint(gpu) {
    if (!gpu) return '';
    const txt = `${gpu.vendor || ''} ${gpu.model || ''} ${gpu.name || ''}`.toLowerCase();
    if (/nvidia|geforce|\brtx\b|\bgtx\b|quadro/.test(txt)) return 'nvidia';
    if (/\bamd\b|radeon|\brx\b/.test(txt)) return 'amd';
    return '';
  }

  function deriveCpuRisk(snap) {
    const cpu = pickCpu(snap);
    if (!cpu) return null;
    const vendor = cpuVendorHint(cpu);
    const tjmax = numOrNull(cpu.tjmax);
    const tctlMax = numOrNull(cpu.tctl_max);

    const model = String(cpu.model || cpu.brand || cpu.name || 'CPU').trim();

    if (vendor === 'amd' || (vendor !== 'intel' && tctlMax !== null && tjmax === null)) {
      const limit = tjmax !== null ? tjmax : tctlMax;
      if (limit !== null && limit > 50) {
        return {
          tempC: Math.round(limit - 15),
          limitC: Math.round(limit),
          model,
          source: 'amd_cpu',
          reasonKey: 'fans.reason_amd_cpu',
        };
      }
      return null;
    }

    if (tjmax !== null && tjmax > 50) {
      return {
        tempC: Math.round(tjmax - 15),
        limitC: Math.round(tjmax),
        model,
        source: 'intel_cpu',
        reasonKey: 'fans.reason_intel_cpu',
      };
    }
    return null;
  }

  function deriveGpuRisk(snap) {
    const gpu = pickGpu(snap);
    if (!gpu) return null;
    const vendor = gpuVendorHint(gpu);
    const slowdown = numOrNull(gpu.slowdown_temp);
    const crit = numOrNull(gpu.crit_temp);
    const maxTemp = numOrNull(gpu.max_temp);
    const model = String(gpu.name || gpu.model || 'GPU').trim();

    if (vendor === 'nvidia' || (vendor !== 'amd' && slowdown !== null)) {
      const limit = slowdown !== null ? slowdown : maxTemp;
      if (limit !== null && limit > 60) {
        return {
          tempC: Math.round(limit - 2),
          limitC: Math.round(limit),
          model,
          source: 'nvidia_gpu',
          reasonKey: 'fans.reason_nvidia_gpu',
        };
      }
      return null;
    }

    if (vendor === 'amd' || crit !== null) {
      const limit = crit !== null ? crit : maxTemp;
      if (limit !== null && limit > 60) {
        return {
          tempC: clamp(Math.round(limit - 15), 65, 95),
          limitC: Math.round(limit),
          model,
          source: 'amd_gpu',
          reasonKey: 'fans.reason_amd_gpu',
        };
      }
      return null;
    }

    return null;
  }

  function deriveRiskZone(fanRole, snap, customOverrides) {
    const role = typeof fanRole === 'string' && fanRole.trim() ? fanRole.trim().toLowerCase() : 'mid';
    const unwrapped = unwrapSnapshot(snap);
    const cpuR = deriveCpuRisk(unwrapped);
    const gpuR = deriveGpuRisk(unwrapped);
    let derived;

    if (role === 'cpu') {
      derived = cpuR;
    } else if (role === 'gpu') {
      derived = gpuR;
    } else if (cpuR && gpuR) {
      derived = {
        tempC: Math.min(cpuR.tempC, gpuR.tempC),
        limitC: Math.min(cpuR.limitC, gpuR.limitC),
        model: 'CPU / GPU',
        source: 'mid',
        reasonKey: 'fans.reason_mid',
      };
    } else if (cpuR || gpuR) {
      const picked = cpuR || gpuR;
      derived = {
        tempC: picked.tempC,
        limitC: picked.limitC,
        model: picked.model,
        source: 'mid',
        reasonKey: 'fans.reason_mid',
      };
    } else {
      derived = null;
    }

    const cpuObj = pickCpu(unwrapped);
    const gpuObj = pickGpu(unwrapped);
    const fallbackModel = role === 'cpu'
      ? (cpuObj && String(cpuObj.model || cpuObj.brand || cpuObj.name || '').trim()) || 'CPU'
      : (role === 'gpu'
        ? (gpuObj && String(gpuObj.name || gpuObj.model || '').trim()) || 'GPU'
        : 'CPU / GPU');
    const derivedTempC = derived ? derived.tempC : DEFAULT_RISK_C;
    const baseSource = derived ? derived.source : 'default';
    const baseReasonKey = derived ? derived.reasonKey : 'fans.reason_default';
    const limitC = derived ? derived.limitC : null;
    const meta = {
      model: derived ? derived.model : fallbackModel,
      cpuLimitC: cpuR ? cpuR.limitC : null,
      gpuLimitC: gpuR ? gpuR.limitC : null,
    };

    const rawOverride = customOverrides && typeof customOverrides === 'object'
      ? customOverrides[role]
      : undefined;
    if (isNum(rawOverride)) {
      const clamped = clamp(Math.round(rawOverride), RISK_MIN_C, RISK_MAX_C);
      return Object.assign({
        role,
        riskTempC: clamped,
        derivedTempC,
        limitC,
        source: baseSource,
        reasonKey: 'fans.reason_custom',
        isCustom: true,
      }, meta);
    }

    return Object.assign({
      role,
      riskTempC: derivedTempC,
      derivedTempC,
      limitC,
      source: baseSource,
      reasonKey: baseReasonKey,
      isCustom: false,
    }, meta);
  }

  function loadCalibration(storage) {
    if (!storage || typeof storage.getItem !== 'function') return {};
    try {
      const raw = storage.getItem(CALIBRATION_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveCalibration(storage, fanKey, cal) {
    if (!storage || typeof storage.setItem !== 'function' || !isSafeKey(fanKey)) return false;
    try {
      const store = loadCalibration(storage);
      store[fanKey] = cal;
      storage.setItem(CALIBRATION_KEY, JSON.stringify(store));
      return true;
    } catch (_) {
      return false;
    }
  }

  function loadRiskOverride(storage, fanKey) {
    if (!storage || typeof storage.getItem !== 'function' || !isSafeKey(fanKey)) return null;
    try {
      const raw = storage.getItem(RISK_ZONE_PREFIX + fanKey);
      if (raw === null || raw === undefined) return null;
      const trimmed = String(raw).trim();
      if (!trimmed) return null;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) return null;
      return clamp(Math.round(parsed), RISK_MIN_C, RISK_MAX_C);
    } catch (_) {
      return null;
    }
  }

  function saveRiskOverride(storage, fanKey, tempC) {
    if (!storage || typeof storage.setItem !== 'function' || !isSafeKey(fanKey) || !isNum(tempC)) return false;
    try {
      const clamped = clamp(Math.round(tempC), RISK_MIN_C, RISK_MAX_C);
      storage.setItem(RISK_ZONE_PREFIX + fanKey, String(clamped));
      return true;
    } catch (_) {
      return false;
    }
  }

  function clearRiskOverride(storage, fanKey) {
    if (!storage || typeof storage.removeItem !== 'function' || !isSafeKey(fanKey)) return false;
    try {
      storage.removeItem(RISK_ZONE_PREFIX + fanKey);
      return true;
    } catch (_) {
      return false;
    }
  }

  function normalizeCalPoints(entry) {
    const raw = Array.isArray(entry)
      ? entry
      : (entry && Array.isArray(entry.points) ? entry.points
        : (entry && Array.isArray(entry.calibration) ? entry.calibration : []));
    return raw
      .filter((pt) => Array.isArray(pt) && pt.length >= 2 && isNum(pt[0]) && isNum(pt[1]) && pt[1] > 0)
      .map((pt) => [pt[0], pt[1]])
      .sort((a, b) => a[0] - b[0]);
  }

  function computeCalibrationHeadroom(fan, calibrationStore) {
    const f = fan && typeof fan === 'object' ? fan : {};
    const store = calibrationStore && typeof calibrationStore === 'object' ? calibrationStore : {};
    const fanKey = String(f.key || f.role || f.id || 'cpu');
    const configMax = numOrNull(f.max_rpm ?? f.maxRpm);
    let storeEntry = store[fanKey] || store[f.id] || store[f.label] || null;
    // saved before a newer measurement
    if (configMax > 0 && storeEntry && (storeEntry.maxRpm ?? storeEntry.max_rpm) !== configMax) storeEntry = null;
    const pts = normalizeCalPoints(storeEntry).length >= 2
      ? normalizeCalPoints(storeEntry)
      : normalizeCalPoints(f.calibration);

    const curveModel = getCurveModel();
    const maxFromPts = pts.length ? pts[pts.length - 1][1] : null;
    const minFromPts = pts.length ? pts[0][1] : null;
    const explicitMax = numOrNull(storeEntry && (storeEntry.maxRpm ?? storeEntry.max_rpm))
      ?? numOrNull(f.max_rpm ?? f.maxRpm);
    let maxCandidate = maxFromPts !== null && explicitMax !== null
      ? Math.max(maxFromPts, explicitMax)
      : (explicitMax !== null ? explicitMax : maxFromPts);
    if (configMax > 0) maxCandidate = configMax;

    const synCfg = {
      curves: f.curve ? { [fanKey]: f.curve } : {},
      max_rpm: maxCandidate ? { [fanKey]: maxCandidate } : {},
      calibration: pts.length ? { [fanKey]: pts } : {},
    };

    const maxRpm = maxCandidate
      || (curveModel ? curveModel.fanMaxRpm(synCfg, fanKey) : (DEFAULT_MAX_RPM[fanKey] || 6000));
    const minRpm = minFromPts !== null
      ? minFromPts
      : (numOrNull(storeEntry && (storeEntry.minRpm ?? storeEntry.min_rpm)) ?? numOrNull(f.min_rpm ?? f.minRpm));

    const calibrated = pts.length >= 2
      || Boolean(storeEntry && storeEntry.calibrated === true && isNum(maxCandidate));

    let curveLimitPct;
    const direct = numOrNull(f.curve_limit_percent ?? f.limit_percent ?? f.curve_limit);
    if (direct !== null) {
      curveLimitPct = clampPct(Math.round(direct));
    } else if (isNum(f.cap)) {
      if (f.cap <= 100) {
        curveLimitPct = clampPct(Math.round(f.cap));
      } else if (curveModel) {
        curveLimitPct = pwmToPct(curveModel.capToPwm(synCfg, f.cap, fanKey));
      } else {
        curveLimitPct = clampPct(Math.round((f.cap / Math.max(1, maxRpm)) * 100));
      }
    } else if (f.curve && Array.isArray(f.curve.pwms) && f.curve.pwms.length) {
      const peakPwm = Math.max(...f.curve.pwms.map((p) => (isNum(p) ? p : 0)));
      curveLimitPct = pwmToPct(peakPwm);
    } else if (isNum(f.percent ?? f.pct)) {
      curveLimitPct = clampPct(Math.round(f.percent ?? f.pct));
    } else {
      curveLimitPct = 100;
    }

    return { minRpm, maxRpm, calibrated, curveLimitPct, measured: maxCandidate > 0 ? maxCandidate : null, points: pts };
  }

  function resolveFanMeta(fanObj, index) {
    const idx = Number.isInteger(index) && index >= 0 ? index : 0;
    const rawLabel = fanObj && fanObj.label ? String(fanObj.label).toLowerCase() : '';
    const customId = fanObj && typeof fanObj.id === 'string' && fanObj.id.trim() ? fanObj.id.trim() : null;
    if (rawLabel.includes('cpu') || (idx === 0 && !rawLabel.includes('gpu') && !rawLabel.includes('mid') && !/^fan[2-9]/.test(rawLabel))) {
      return { id: customId || 'fan1', key: 'cpu', role: 'cpu' };
    }
    if (rawLabel.includes('gpu') || (idx === 1 && !rawLabel.includes('mid') && !/^fan[3-9]/.test(rawLabel))) {
      return { id: customId || 'fan2', key: 'gpu', role: 'gpu' };
    }
    if (rawLabel.includes('mid') || (idx === 2 && !/^fan[4-9]/.test(rawLabel))) {
      return { id: customId || 'fan3', key: 'mid', role: 'mid' };
    }
    const id = customId || `fan${idx + 1}`;
    return { id, key: id, role: id };
  }

  // 'power-saver' is the system's name for the profile the fan files call 'quiet'.
  function fanProfileName(name) {
    return name === 'power-saver' ? 'quiet' : (name || null);
  }

  // The saved curve of one fan, only when it is whole enough to be edited and written back.
  function savedCurve(cfg, key) {
    const curve = cfg && cfg.ok !== false && cfg.curves && cfg.curves[key];
    const whole = (list) => Array.isArray(list) && list.length === CURVE_POINTS_COUNT && list.every(isNum);
    return curve && whole(curve.temps) && whole(curve.pwms) ? curve : null;
  }

  function sameCurve(a, b) {
    return Boolean(a && b) && a.temps.join() === b.temps.join() && a.pwms.join() === b.pwms.join();
  }

  function normalizeCurvePoints(rawCurve) {
    if (Array.isArray(rawCurve) && rawCurve.length >= 2) {
      return rawCurve.slice(0, CURVE_POINTS_COUNT).map((pt, i) => {
        const temp = clamp(Math.round(isNum(pt && pt.temp) ? pt.temp : DEFAULT_CURVE_TEMPS[i] || 100), CURVE_TEMP_MIN, CURVE_TEMP_MAX);
        const pct = isNum(pt && pt.pct)
          ? clampPct(Math.round(pt.pct))
          : (isNum(pt && pt.pwm) ? pwmToPct(pt.pwm) : DEFAULT_CURVE_PCTS[i] || 100);
        return { temp, pct, pwm: isNum(pt && pt.pwm) ? clamp(Math.round(pt.pwm), 0, 255) : pctToPwm(pct) };
      });
    }
    if (rawCurve && Array.isArray(rawCurve.temps) && Array.isArray(rawCurve.pwms) && rawCurve.temps.length >= 2) {
      const len = Math.min(CURVE_POINTS_COUNT, rawCurve.temps.length, rawCurve.pwms.length);
      const pts = [];
      for (let i = 0; i < len; i += 1) {
        const temp = clamp(Math.round(isNum(rawCurve.temps[i]) ? rawCurve.temps[i] : DEFAULT_CURVE_TEMPS[i] || 100), CURVE_TEMP_MIN, CURVE_TEMP_MAX);
        const pwm = clamp(Math.round(isNum(rawCurve.pwms[i]) ? rawCurve.pwms[i] : 0), 0, 255);
        pts.push({ temp, pct: pwmToPct(pwm), pwm });
      }
      return pts;
    }
    return DEFAULT_CURVE_TEMPS.map((temp, i) => {
      const pct = DEFAULT_CURVE_PCTS[i];
      return { temp, pct, pwm: pctToPwm(pct) };
    });
  }

  function resolveSensorForRole(role, fanObj, snap) {
    const directTemp = fanObj ? numOrNull(fanObj.temp ?? fanObj.temp_c) : null;
    const cpu = pickCpu(snap);
    const gpu = pickGpu(snap);
    const cpuTemp = cpu ? numOrNull(cpu.package ?? cpu.package_temp ?? cpu.temp ?? cpu.max ?? cpu.avg) : null;
    const gpuTemp = gpu ? numOrNull(gpu.temp ?? gpu.edge_temp) : null;

    if (role === 'cpu') {
      return { tempC: directTemp !== null ? directTemp : cpuTemp, labelKey: 'fans.sensor_cpu' };
    }
    if (role === 'gpu') {
      return { tempC: directTemp !== null ? directTemp : gpuTemp, labelKey: 'fans.sensor_gpu' };
    }
    const peak = cpuTemp !== null && gpuTemp !== null
      ? Math.max(cpuTemp, gpuTemp)
      : (cpuTemp !== null ? cpuTemp : gpuTemp);
    return { tempC: directTemp !== null ? directTemp : peak, labelKey: 'fans.sensor_mid' };
  }

  function estimateNoiseDba(rpm, maxRpm, key, fanCfg) {
    if (!isNum(rpm) || rpm <= 0) return null;
    const curveModel = getCurveModel();
    if (curveModel && typeof curveModel.estimateFanDba === 'function') {
      const cfg = { max_rpm: Object.assign({}, fanCfg && fanCfg.max_rpm, { [key]: maxRpm }) };
      return Math.round(curveModel.estimateFanDba(cfg, key, rpm) * 10) / 10;
    }
    const ratio = clamp(rpm / Math.max(1, maxRpm), 0, 1);
    return Math.round((24 + 24 * Math.pow(ratio, 2.15)) * 10) / 10;
  }

  function extractFanModel(snapshot, index, opts) {
    const idx = Number.isInteger(index) && index >= 0 ? index : 0;
    const o = opts && typeof opts === 'object' ? opts : {};
    const snap = unwrapSnapshot(snapshot);
    const fansArr = snap && Array.isArray(snap.fans) ? snap.fans : [];
    const fanObj = (fansArr[idx] && typeof fansArr[idx] === 'object') ? fansArr[idx] : null;
    const meta = resolveFanMeta(fanObj, idx);
    const fanCfg = o.fanCfg && typeof o.fanCfg === 'object' ? o.fanCfg : null;
    const rawCurve = (fanCfg && fanCfg.curves && (fanCfg.curves[meta.key] || fanCfg.curves[meta.id] || (fanObj && fanCfg.curves[fanObj.label])))
      || (fanObj && fanObj.curve)
      || null;
    const curvePoints = normalizeCurvePoints(rawCurve);

    const calStore = o.calibrationStore && typeof o.calibrationStore === 'object' ? o.calibrationStore : {};
    const cfgCal = fanCfg && fanCfg.calibration && (fanCfg.calibration[meta.key] || fanCfg.calibration[meta.id]);
    const cfgMax = fanCfg && fanCfg.max_rpm && (fanCfg.max_rpm[meta.key] ?? fanCfg.max_rpm[meta.id]);
    const headroom = computeCalibrationHeadroom(
      Object.assign({}, fanObj || {}, {
        id: meta.id,
        key: meta.key,
        role: meta.role,
        curve: {
          temps: curvePoints.map((p) => p.temp),
          pwms: curvePoints.map((p) => p.pwm),
        },
        calibration: (fanObj && fanObj.calibration) || cfgCal,
        max_rpm: (fanObj && fanObj.max_rpm) ?? cfgMax,
      }),
      calStore
    );

    const rpm = fanObj ? numOrNull(fanObj.rpm) : null;
    const curveModel = getCurveModel();
    const scale = curveModel
      ? curveModel.fanScale(fanObj, headroom.measured)
      : { percent: fanObj ? numOrNull(fanObj.percent ?? fanObj.pct) : null, limit: null };
    const percent = scale.percent;
    const sensor = resolveSensorForRole(meta.role, fanObj, snap);
    const riskZone = deriveRiskZone(meta.role, snap, o.customOverrides);
    const dbaEst = estimateNoiseDba(rpm, headroom.maxRpm, meta.key, fanCfg);
    const label = fanObj && fanObj.label ? String(fanObj.label) : meta.id;

    return {
      id: meta.id,
      key: meta.key,
      label,
      rpm,
      percent,
      // `limitPct` is the line on the bar (null: none); `curveLimitPct` is what the sentence says
      limitPct: scale.limit,
      curveLimitPct: scale.limit ?? headroom.curveLimitPct,
      measured: Boolean(headroom.measured),
      calPoints: headroom.points,
      // an unmeasured fan under a cap: its percent and the curve's are on different scales
      mixedScales: !headroom.measured && fanObj?.cap > 100 && scale.limit === null,
      sensorTempC: sensor.tempC,
      sensorLabel: sensor.labelKey,
      riskZone,
      maxRpm: headroom.maxRpm,
      minRpm: headroom.minRpm,
      calibrated: headroom.calibrated,
      dbaEst,
      curvePoints,
      history: o.history || { rpm: [], pct: [] },
    };
  }

  function renderCurveSvg(curve, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const pts = normalizeCurvePoints(curve);
    const tFn = o.t || null;
    const doc = o.doc || null;
    const x0 = 42;
    const x1 = 528;
    const yTop = 22;
    const yBottom = 198;
    const plotW = x1 - x0;
    const plotH = yBottom - yTop;
    const tempSpan = CURVE_TEMP_MAX - CURVE_TEMP_MIN;

    const tx = (temp) => Math.round((x0 + (clamp(temp, CURVE_TEMP_MIN, CURVE_TEMP_MAX) - CURVE_TEMP_MIN) / tempSpan * plotW) * 10) / 10;
    const py = (pct) => Math.round((yBottom - (clampPct(pct) / 100) * plotH) * 10) / 10;

    const riskTempC = isNum(o.riskTempC) ? clamp(o.riskTempC, RISK_MIN_C, RISK_MAX_C) : DEFAULT_RISK_C;
    const riskX = tx(riskTempC);
    const riskW = Math.max(0, Math.round((x1 - riskX) * 10) / 10);

    const gridLines = [];
    for (const tick of [20, 40, 60, 80, 100]) {
      const gx = tx(tick);
      gridLines.push(`<line x1="${gx}" y1="${yTop}" x2="${gx}" y2="${yBottom}" style="stroke: var(--grid)" vector-effect="non-scaling-stroke"></line>`);
      gridLines.push(`<text x="${gx}" y="${yBottom + 16}" text-anchor="middle" class="v25-fan-axis">${tick}°</text>`);
    }
    for (const pTick of [0, 25, 50, 75, 100]) {
      const gy = py(pTick);
      gridLines.push(`<line x1="${x0}" y1="${gy}" x2="${x1}" y2="${gy}" style="stroke: var(--grid)" vector-effect="non-scaling-stroke"></line>`);
      gridLines.push(`<text x="${x0 - 8}" y="${gy + 4}" text-anchor="end" class="v25-fan-axis">${pTick}%</text>`);
    }

    const polyPoints = pts.map((pt) => `${tx(pt.temp)},${py(pt.pct)}`).join(' ');
    const circles = pts.map((pt, i) => {
      const aria = tr(tFn, 'fans.curve_point_aria', { n: i + 1, temp: pt.temp, pct: pt.pct }, doc);
      return `<circle class="v25-fan-curve-pt" data-pt-index="${i}" cx="${tx(pt.temp)}" cy="${py(pt.pct)}" r="5" `
        + `tabindex="0" role="slider" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pt.pct}" `
        + `aria-label="${esc(aria)}" style="fill: var(--fan); stroke: var(--view); stroke-width: 1.5"></circle>`;
    }).join('');

    const opTemp = numOrNull(o.sensorTempC);
    const opPct = numOrNull(o.percent);
    const opDot = (opTemp !== null && opPct !== null)
      ? `<circle class="v25-fan-op-dot" cx="${tx(opTemp)}" cy="${py(opPct)}" r="6" `
        + 'style="fill: var(--ink); stroke: var(--fan); stroke-width: 2"></circle>'
      : '';

    const riskLine = `<line class="v25-fan-risk-line" x1="${riskX}" y1="${yTop}" x2="${riskX}" y2="${yBottom}"></line>`;
    const riskRect = `<rect class="v25-fan-risk-zone" x="${riskX}" y="${yTop}" width="${riskW}" height="${plotH}"></rect>`;

    return '<svg class="v25-fan-curve-svg" viewBox="0 0 560 230" width="100%" height="230" '
      + `role="img" aria-label="${esc(o.ariaLabel || tr(tFn, 'fans.curve_title', null, doc))}">`
      + gridLines.join('')
      + riskRect
      + riskLine
      + `<polyline class="v25-fan-curve-line" points="${polyPoints}" `
      + 'style="fill: none; stroke: var(--fan); stroke-width: 2"></polyline>'
      + circles
      + opDot
      + '</svg>';
  }

  function titleForMeta(meta, idx, tFn, doc) {
    if (meta.role === 'cpu') return tr(tFn, 'fans.title_cpu', null, doc);
    if (meta.role === 'gpu') return tr(tFn, 'fans.title_gpu', null, doc);
    if (meta.role === 'mid') return tr(tFn, 'fans.title_mid', null, doc);
    return tr(tFn, 'fans.title_n', { n: idx + 1 }, doc);
  }

  function estimatePointRpm(pct, maxRpm, calPts) {
    const pwm = pctToPwm(pct);
    const curveModel = getCurveModel();
    if (curveModel && calPts && calPts.length >= 2) {
      return curveModel.pwmToRpm({ calibration: { x: calPts }, max_rpm: { x: maxRpm } }, pwm, 'x');
    }
    return Math.round((pwm / 255) * maxRpm);
  }

  function formatReason(riskZone, tFn, doc) {
    const limit = riskZone.limitC !== null ? riskZone.limitC : riskZone.riskTempC;
    const vars = {
      risk: riskZone.riskTempC,
      derived: riskZone.derivedTempC,
      limit,
      margin: Math.max(0, limit - riskZone.riskTempC),
      model: riskZone.model || 'CPU / GPU',
      cpu_limit: riskZone.cpuLimitC !== null && riskZone.cpuLimitC !== undefined ? riskZone.cpuLimitC : '—',
      gpu_limit: riskZone.gpuLimitC !== null && riskZone.gpuLimitC !== undefined ? riskZone.gpuLimitC : '—',
    };
    return tr(tFn, riskZone.reasonKey, vars, doc);
  }

  function setBarWidth(el, pct) {
    if (!el) return;
    const widthVal = `${clampPct(pct)}%`;
    if (el.style && typeof el.style === 'object') el.style.width = widthVal;
    else if (typeof el.setAttribute === 'function') el.setAttribute('style', `width: ${widthVal}`);
  }

  function renderCurveTableRows(pts, maxRpm, calPts) {
    return pts.map((pt, i) => {
      const estRpm = estimatePointRpm(pt.pct, maxRpm, calPts);
      return `<tr data-v25-fan-pt-row="${i}">`
        + `<td><input type="number" class="v25-fan-in v25-nowrap v25-tnum" data-v25-fan-temp="${i}" min="${CURVE_TEMP_MIN}" max="${CURVE_TEMP_MAX}" step="1" value="${pt.temp}" style="white-space: nowrap; font-variant-numeric: tabular-nums"></td>`
        + `<td><input type="number" class="v25-fan-in v25-nowrap v25-tnum" data-v25-fan-pct="${i}" min="0" max="100" step="1" value="${pt.pct}" style="white-space: nowrap; font-variant-numeric: tabular-nums"></td>`
        + `<td class="v25-nowrap v25-tnum" data-v25-fan-est-rpm="${i}" style="white-space: nowrap; font-variant-numeric: tabular-nums">${estRpm} rpm</td>`
        + '</tr>';
    }).join('');
  }

  function renderPageSkeleton(meta, idx, tFn, doc) {
    const title = titleForMeta(meta, idx, tFn, doc);
    const barAria = tr(tFn, 'fans.bar_aria', null, doc);
    const riskLbl = tr(tFn, 'fans.risk_label', null, doc);
    const riskAria = tr(tFn, 'fans.risk_aria', null, doc);
    const riskReset = tr(tFn, 'fans.risk_reset', null, doc);
    const calBtn = tr(tFn, 'fans.calibrate_btn', null, doc);
    const applyBtn = tr(tFn, 'fans.curve_apply', null, doc);

    const specRows = [
      ['sensor', 'fans.spec_sensor'],
      ['rpm', 'fans.spec_rpm'],
      ['pct', 'fans.spec_pct'],
      ['limit', 'fans.spec_limit'],
      ['max_rpm', 'fans.spec_max_rpm'],
      ['calibrated', 'fans.spec_calibrated'],
      ['noise', 'fans.spec_noise'],
    ].map(([id, key]) => (
      '<div class="v25-kv-row">'
      + `<dt class="v25-kv-key"><span data-v25-fan-lbl="${key}">${esc(tr(tFn, key, null, doc))}</span></dt>`
      + `<dd class="v25-kv-val v25-nowrap v25-tnum" data-v25-fan="spec-${id}" style="white-space: nowrap; font-variant-numeric: tabular-nums">—</dd>`
      + '</div>'
    )).join('');

    return '<header class="v25-page-head">'
      + `<h1 class="v25-page-title" data-v25-fan="title">${esc(title)}</h1>`
      + '<span class="v25-page-sub" data-v25-fan="subtitle">—</span>'
      + '</header>'
      + '<div class="v25-split">'
      + '<div class="v25-split-main">'
      + '<section class="v25-card">'
      + '<div class="v25-fan-hero">'
      + '<span class="v25-fan-hero-rpm v25-nowrap v25-tnum" data-v25-fan="hero-rpm" style="white-space: nowrap; font-variant-numeric: tabular-nums">—</span>'
      + '<span class="v25-fan-hero-pct v25-nowrap v25-tnum" data-v25-fan="hero-pct" style="white-space: nowrap; font-variant-numeric: tabular-nums">—</span>'
      + '<span class="v25-fan-hero-temp v25-nowrap v25-tnum" data-v25-fan="hero-temp" style="white-space: nowrap; font-variant-numeric: tabular-nums">—</span>'
      + '</div>'
      + `<div class="v25-fanbar" data-v25-fan="bar" role="img" aria-label="${esc(barAria)}">`
      + '<div class="v25-fanbar-fill" data-v25-fan="bar-fill" style="width: 0%; color: var(--fan)"></div>'
      + '<div class="v25-fanbar-limit" data-v25-fan="bar-limit" style="display: none"></div>'
      + '</div>'
      + '<div class="v25-lb" data-v25-fan="max-note" hidden></div>'
      + '<div class="v25-lb v25-nowrap" data-v25-fan="going-at" style="white-space: nowrap">—</div>'
      + '<div class="v25-lb" data-v25-fan="risk-reason">—</div>'
      + '</section>'
      + '<section class="v25-card">'
      + '<div class="v25-fan-curve-head">'
      + `<h2 class="v25-ch" data-v25-fan-lbl="fans.curve_title">${esc(tr(tFn, 'fans.curve_title', null, doc))}</h2>`
      + '<div class="v25-fan-actions">'
      + `<button type="button" class="v25-btn" data-v25-fan="calibrate-btn">${esc(calBtn)}</button>`
      + `<button type="button" class="v25-btn" data-v25-fan="apply-btn">${esc(applyBtn)}</button>`
      + '</div>'
      + '</div>'
      + '<div class="v25-lb" data-v25-fan="status-msg" hidden></div>'
      + '<div class="v25-fan-curve-host" data-v25-fan="curve-svg"></div>'
      + '<div class="v25-fan-risk-ctrl">'
      + `<label class="v25-lb" for="v25-fan-risk-${idx}" data-v25-fan-lbl="fans.risk_label">${esc(riskLbl)}</label>`
      + `<input id="v25-fan-risk-${idx}" type="number" class="v25-fan-in v25-nowrap v25-tnum" data-v25-fan="risk-input" min="${RISK_MIN_C}" max="${RISK_MAX_C}" step="1" aria-label="${esc(riskAria)}" style="white-space: nowrap; font-variant-numeric: tabular-nums">`
      + `<button type="button" class="v25-btn" data-v25-fan="risk-reset">${esc(riskReset)}</button>`
      + '</div>'
      + '<table class="v25-fan-curve-table">'
      + '<thead><tr>'
      + `<th data-v25-fan-lbl="fans.curve_temp_col">${esc(tr(tFn, 'fans.curve_temp_col', null, doc))}</th>`
      + `<th data-v25-fan-lbl="fans.curve_pct_col">${esc(tr(tFn, 'fans.curve_pct_col', null, doc))}</th>`
      + `<th data-v25-fan-lbl="fans.curve_rpm_col">${esc(tr(tFn, 'fans.curve_rpm_col', null, doc))}</th>`
      + '</tr></thead>'
      + '<tbody data-v25-fan="curve-tbody"></tbody>'
      + '</table>'
      + '</section>'
      + '<section class="v25-card">'
      + '<div data-v25-fan-graph="rpm"></div>'
      + '<div data-v25-fan-graph="pct"></div>'
      + '</section>'
      + '</div>'
      + '<aside class="v25-split-side">'
      + '<section class="v25-card">'
      + `<h2 class="v25-ch" data-v25-fan-lbl="fans.specs_title">${esc(tr(tFn, 'fans.specs_title', null, doc))}</h2>`
      + `<dl class="v25-kv-list">${specRows}</dl>`
      + '</section>'
      + '</aside>'
      + '</div>';
  }

  function createFanPage(opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const idx = Number.isInteger(o.index) && o.index >= 0 ? o.index : 0;
    const doc = o.document || (typeof document !== 'undefined' ? document : null);
    const win = o.window || (typeof window !== 'undefined' ? window : null);
    const container = o.container || (doc && doc.getElementById(`page-fan${idx + 1}`)) || null;
    if (!container) throw new TypeError('createFanPage requires a container element');

    const graphApi = o.graph || (root && root.RogV25Graph) || FALLBACK_GRAPH;
    if (!graphApi) throw new Error('RogV25Graph is required for createFanPage');
    const translateFn = o.t || (win && (win.t || (win.RogI18n && win.RogI18n.t))) || null;
    const rogApi = o.rog || (win && win.rog) || null;
    const storage = o.storage !== undefined
      ? o.storage
      : (win && win.localStorage ? win.localStorage : null);

    let lastSnapshot = o.snapshot || null;
    let lastFanCfg = o.fanCfg || null;
    let calibrationStore = loadCalibration(storage);
    const customOverrides = Object.assign({}, o.customOverrides || {});
    const seededRiskRoles = new Set(Object.keys(customOverrides));
    let curveDraft = null;
    let curveDirty = false;
    let applying = false;
    let calibrating = false;
    let statusMsg = '';
    let destroyed = false;
    // Apply writes only over `base`, the saved curves read for `profile` and `fanKey`.
    let base = null;
    let profile = null;
    let fanKey = null;
    let loading = null; // the read in flight
    let readSeq = 0; // only the latest read counts
    let loadError = '';
    let sentCurve = null; // what this page last sent for its fan
    let seenWrites = savedWrites;
    let snapshotNamesProfile = false;
    let shownRows = null; // what the curve table was last built from
    let redrawing = false;

    const buffers = {
      rpm: graphApi.createRingBuffer(HIST_CAPACITY),
      pct: graphApi.createRingBuffer(HIST_CAPACITY),
    };

    const initialFansArr = lastSnapshot && unwrapSnapshot(lastSnapshot) && Array.isArray(unwrapSnapshot(lastSnapshot).fans)
      ? unwrapSnapshot(lastSnapshot).fans
      : [];
    const initialMeta = resolveFanMeta(initialFansArr[idx] || null, idx);
    if (!seededRiskRoles.has(initialMeta.role)) {
      seededRiskRoles.add(initialMeta.role);
      const savedRisk = loadRiskOverride(storage, initialMeta.role);
      if (savedRisk !== null) customOverrides[initialMeta.role] = savedRisk;
    }
    container.innerHTML = renderPageSkeleton(initialMeta, idx, translateFn, doc);

    const refs = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const el of container.querySelectorAll('[data-v25-fan]')) {
        refs[el.getAttribute('data-v25-fan')] = el;
      }
    }

    const rpmHost = container.querySelector('[data-v25-fan-graph="rpm"]');
    const pctHost = container.querySelector('[data-v25-fan-graph="pct"]');
    const ctrls = {
      rpm: graphApi.createGraphController(rpmHost, {
        document: doc,
        resource: 'fan',
        height: 120,
        min: 0,
        max: DEFAULT_MAX_RPM[initialMeta.key] || 7000,
        tl: tr(translateFn, 'fans.history_rpm', null, doc),
        tr: `${DEFAULT_MAX_RPM[initialMeta.key] || 7000} rpm`,
      }),
      pct: graphApi.createGraphController(pctHost, {
        document: doc,
        resource: 'fan',
        height: 90,
        min: 0,
        max: 100,
        tl: tr(translateFn, 'fans.history_pct', null, doc),
        tr: '100 %',
      }),
    };

    function currentModel() {
      const snap = unwrapSnapshot(lastSnapshot);
      const fansArr = snap && Array.isArray(snap.fans) ? snap.fans : [];
      const meta = resolveFanMeta(fansArr[idx] || null, idx);
      if (!seededRiskRoles.has(meta.role)) {
        seededRiskRoles.add(meta.role);
        const savedRisk = loadRiskOverride(storage, meta.role);
        if (savedRisk !== null) customOverrides[meta.role] = savedRisk;
      }
      const m = extractFanModel(lastSnapshot, idx, {
        // Curves come only from `base`: the old dialog's copy may belong to another profile.
        fanCfg: base || (lastFanCfg ? Object.assign({}, lastFanCfg, { curves: null }) : null),
        calibrationStore,
        customOverrides,
        history: {
          rpm: buffers.rpm.slice(HIST_CAPACITY),
          pct: buffers.pct.slice(HIST_CAPACITY),
        },
      });
      if (!curveDraft) curveDraft = m.curvePoints.map((pt) => ({ temp: pt.temp, pct: pt.pct, pwm: pt.pwm }));
      m.curvePoints = curveDraft.map((pt) => ({ temp: pt.temp, pct: pt.pct, pwm: pt.pwm }));
      return m;
    }

    // The one place that says which profile's curve is shown and written.
    function activeProfile() {
      const snap = unwrapSnapshot(lastSnapshot);
      const named = snap && (snap.ppd_profile || snap.asus_profile);
      if (named) snapshotNamesProfile = true;
      // The old dialog's profile only counts when the snapshots never name one.
      return fanProfileName(named || (!snapshotNamesProfile && lastFanCfg && lastFanCfg.profile));
    }

    function showStatus() {
      if (!refs['status-msg']) return;
      // With nothing newer to say, say why Apply is off.
      const err = loadError || (lastSnapshot && !activeProfile() ? 'unknown profile' : '');
      const text = statusMsg || (err ? tr(translateFn, 'fans.curve_load_error', { err }, doc) : '');
      refs['status-msg'].textContent = text;
      refs['status-msg'].hidden = !text;
    }

    function setStatus(text) {
      statusMsg = text || '';
      showStatus();
    }

    function syncApplyButton() {
      const button = refs['apply-btn'];
      if (!button) return;
      // Only an edit over the loaded curve of the active profile can be written.
      button.disabled = applying || !base || !curveDirty || activeProfile() !== profile;
      button.textContent = tr(translateFn, applying ? 'fans.curve_applying' : 'fans.curve_apply', null, doc);
    }

    const hasReader = () => Boolean(rogApi && typeof rogApi.getFanConfig === 'function');
    const readSaved = (name) => Promise.resolve().then(() => rogApi.getFanConfig(name));
    const draftCurve = () => ({ temps: curveDraft.map((p) => p.temp), pwms: curveDraft.map((p) => p.pwm) });

    // Makes `cfg` the saved state and drops any edit.
    function adopt(cfg) {
      base = cfg;
      loadError = '';
      sentCurve = null;
      curveDraft = normalizeCurvePoints(savedCurve(cfg, fanKey));
      curveDirty = false;
    }

    function loadSaved() {
      readSeq += 1;
      if (!hasReader()) {
        // The only saved copy left is the old dialog's, and only for its own profile.
        if (lastFanCfg && fanProfileName(lastFanCfg.profile) === profile && savedCurve(lastFanCfg, fanKey)) adopt(lastFanCfg);
        else if (!base) loadError = 'getFanConfig unavailable';
        return;
      }
      const seq = readSeq;
      const settle = (cfg, err) => {
        if (destroyed || seq !== readSeq) return;
        loading = null;
        // A refresh never replaces the curve under an edit, and a failed one keeps the last good read.
        if (base && (curveDirty || applying)) return;
        if (savedCurve(cfg, fanKey)) adopt(cfg);
        else if (!base) loadError = err || (cfg && cfg.err) || 'missing curves';
        renderModel(currentModel());
      };
      // shortcut: a failed first read is retried only on a profile change or a new write, not every tick.
      loading = readSaved(profile).then((cfg) => settle(cfg), (err) => settle(null, String((err && err.message) || err)));
    }

    // Keeps the loaded curve in step with the active profile and with writes made elsewhere.
    function syncSaved(cfgChanged) {
      const name = activeProfile();
      if (!name) return; // nothing is forgotten, but Apply stays off until a profile is named
      const snap = unwrapSnapshot(lastSnapshot);
      const key = resolveFanMeta((snap && Array.isArray(snap.fans) && snap.fans[idx]) || null, idx).key;
      if (name !== profile || key !== fanKey) {
        profile = name;
        fanKey = key;
        base = null;
        sentCurve = null;
        loadError = '';
        curveDraft = null;
        curveDirty = false;
        if (!calibrating) statusMsg = '';
        loadSaved();
      } else if (!curveDirty && !applying && (cfgChanged || seenWrites !== savedWrites)) {
        loadSaved();
      }
      seenWrites = savedWrites;
    }

    function syncCurveEditorInputs(model) {
      syncApplyButton();
      showStatus();
      if (refs['curve-tbody']) {
        const rows = renderCurveTableRows(curveDraft, model.maxRpm, model.calPoints);
        // Rebuilt only when it differs: a live tick must not take the field being typed in.
        if (`${Boolean(base)}${rows}` !== shownRows) {
          shownRows = `${Boolean(base)}${rows}`;
          // A browser fires `change` on a half-typed field that a redraw removes: not an edit.
          redrawing = true;
          refs['curve-tbody'].innerHTML = rows;
          redrawing = false;
          bindCurveInputs();
        }
      }
      if (refs['curve-svg']) {
        refs['curve-svg'].innerHTML = renderCurveSvg(curveDraft, {
          riskTempC: model.riskZone.riskTempC,
          sensorTempC: model.sensorTempC,
          percent: model.percent,
          maxRpm: model.maxRpm,
          t: translateFn,
          doc,
        });
      }
    }

    function renderModel(model) {
      const noData = tr(translateFn, 'fans.no_data', null, doc);
      const meta = { role: model.key === 'cpu' || model.key === 'gpu' || model.key === 'mid' ? model.key : model.id };
      if (refs.title) refs.title.textContent = titleForMeta(meta, idx, translateFn, doc);
      const sensorName = tr(translateFn, model.sensorLabel, null, doc);
      if (refs.subtitle) refs.subtitle.textContent = tr(translateFn, 'fans.sensor_label', { label: sensorName }, doc);

      const rpmTxt = isNum(model.rpm) ? `${Math.round(model.rpm)} rpm` : noData;
      const pctTxt = isNum(model.percent) ? `${Math.round(model.percent)} %` : noData;
      const tempTxt = isNum(model.sensorTempC) ? `${Math.round(model.sensorTempC)} °C` : noData;

      if (refs['hero-rpm']) refs['hero-rpm'].textContent = rpmTxt;
      if (refs['hero-pct']) refs['hero-pct'].textContent = pctTxt;
      if (refs['hero-temp']) refs['hero-temp'].textContent = tempTxt;

      setBarWidth(refs['bar-fill'], isNum(model.percent) ? model.percent : 0);
      if (refs['bar-limit']) {
        const none = model.limitPct === null;
        const leftVal = `${clampPct(model.limitPct)}%`;
        if (refs['bar-limit'].style && typeof refs['bar-limit'].style === 'object') {
          refs['bar-limit'].style.display = none ? 'none' : '';
          refs['bar-limit'].style.left = leftVal;
        } else if (typeof refs['bar-limit'].setAttribute === 'function') {
          refs['bar-limit'].setAttribute('style', none ? 'display: none' : `left: ${leftVal}`);
        }
      }
      // nothing to say before the first reading
      const estimated = !model.measured && isNum(model.rpm);
      if (refs['max-note']) {
        refs['max-note'].textContent = estimated ? tr(translateFn, 'fans.max_estimated', null, doc) : '';
        refs['max-note'].hidden = !estimated;
      }

      if (refs['going-at']) {
        const lim = Math.round(model.curveLimitPct);
        if (model.mixedScales) {
          refs['going-at'].textContent = '';
        } else if (isNum(model.percent) && isNum(model.sensorTempC)) {
          refs['going-at'].textContent = tr(translateFn, 'fans.going_at', {
            pct: Math.round(model.percent),
            lim,
            temp: Math.round(model.sensorTempC),
          }, doc);
        } else if (isNum(model.percent)) {
          refs['going-at'].textContent = tr(translateFn, 'fans.going_at_notemp', {
            pct: Math.round(model.percent),
            lim,
          }, doc);
        } else {
          refs['going-at'].textContent = noData;
        }
      }

      if (refs['risk-reason']) refs['risk-reason'].textContent = formatReason(model.riskZone, translateFn, doc);
      if (refs['risk-input']) refs['risk-input'].value = String(model.riskZone.riskTempC);
      if (refs['risk-reset']) refs['risk-reset'].disabled = !model.riskZone.isCustom;

      if (refs['spec-sensor']) refs['spec-sensor'].textContent = sensorName;
      if (refs['spec-rpm']) refs['spec-rpm'].textContent = rpmTxt;
      if (refs['spec-pct']) refs['spec-pct'].textContent = pctTxt;
      if (refs['spec-limit']) refs['spec-limit'].textContent = model.limitPct === null ? noData : `${model.limitPct} %`;
      if (refs['spec-max_rpm']) refs['spec-max_rpm'].textContent = model.measured ? `${Math.round(model.maxRpm)} rpm` : noData;
      if (refs['spec-calibrated']) {
        refs['spec-calibrated'].textContent = model.calibrated && isNum(model.minRpm)
          ? tr(translateFn, 'fans.calibrated_range', { min: Math.round(model.minRpm), max: Math.round(model.maxRpm) }, doc)
          : (model.measured ? `${Math.round(model.maxRpm)} rpm` : noData);
      }
      if (refs['spec-noise']) {
        refs['spec-noise'].textContent = isNum(model.dbaEst)
          ? tr(translateFn, 'fans.dba_fmt', { v: model.dbaEst.toFixed(1) }, doc)
          : noData;
      }

      if (refs['calibrate-btn']) {
        // not `disabled`: it takes the focus back when its dialog closes
        refs['calibrate-btn'].setAttribute('aria-disabled', String(measuring));
        refs['calibrate-btn'].textContent = tr(translateFn, calibrating ? 'fans.calibrating' : 'fans.calibrate_btn', null, doc);
      }

      syncCurveEditorInputs(model);
    }

    function renderGraphs(model) {
      const rpmMax = Math.max(1000, Math.ceil((model.maxRpm || 7000) / 500) * 500);
      ctrls.rpm.setLabels({ tr: `${rpmMax} rpm` });
      ctrls.rpm.update(buffers.rpm.slice(HIST_CAPACITY), null, { max: rpmMax });
      ctrls.pct.update(buffers.pct.slice(HIST_CAPACITY));
    }

    // Number('') is 0: an emptied field must keep its value, not become 0 %.
    const parsePoint = (raw) => (String(raw).trim() === '' ? NaN : Math.round(Number(raw)));

    function onTempChange(ptIdx, rawVal) {
      if (redrawing) return;
      const prev = ptIdx > 0 ? curveDraft[ptIdx - 1].temp + 1 : CURVE_TEMP_MIN;
      const next = ptIdx < curveDraft.length - 1 ? curveDraft[ptIdx + 1].temp - 1 : CURVE_TEMP_MAX;
      const parsed = parsePoint(rawVal);
      const temp = Number.isFinite(parsed) ? clamp(parsed, prev, next) : curveDraft[ptIdx].temp;
      curveDraft[ptIdx].temp = temp;
      afterEdit();
    }

    function onPctChange(ptIdx, rawVal) {
      if (redrawing) return;
      const parsed = parsePoint(rawVal);
      const pct = Number.isFinite(parsed) ? clamp(parsed, 0, 100) : curveDraft[ptIdx].pct;
      // The same speed, or the saved one typed back, keeps its exact PWM value, which a trip through percent would lose.
      if (pct !== curveDraft[ptIdx].pct) {
        const saved = normalizeCurvePoints(savedCurve(base, fanKey))[ptIdx];
        curveDraft[ptIdx].pct = pct;
        curveDraft[ptIdx].pwm = pct === saved.pct ? saved.pwm : pctToPwm(pct);
      }
      afterEdit();
    }

    function afterEdit() {
      shownRows = null; // the field may still show a value that was clamped or refused
      const draft = draftCurve();
      // A save that reported a failure may have stored `sentCurve`: only a draft equal to both is clean.
      curveDirty = !sameCurve(draft, savedCurve(base, fanKey)) || Boolean(sentCurve && !sameCurve(draft, sentCurve));
      syncCurveEditorInputs(currentModel());
    }

    function bindCurveInputs() {
      if (!refs['curve-tbody'] || typeof refs['curve-tbody'].querySelectorAll !== 'function') return;
      for (const el of refs['curve-tbody'].querySelectorAll('[data-v25-fan-temp]')) {
        const i = Number(el.getAttribute('data-v25-fan-temp'));
        const handler = (ev) => onTempChange(i, (ev && ev.target ? ev.target.value : el.value));
        el.disabled = !base;
        if (typeof el.addEventListener === 'function') el.addEventListener('change', handler);
      }
      for (const el of refs['curve-tbody'].querySelectorAll('[data-v25-fan-pct]')) {
        const i = Number(el.getAttribute('data-v25-fan-pct'));
        const handler = (ev) => onPctChange(i, (ev && ev.target ? ev.target.value : el.value));
        el.disabled = !base;
        if (typeof el.addEventListener === 'function') el.addEventListener('change', handler);
      }
    }

    function handleRiskInput(rawVal) {
      const parsed = Number(rawVal);
      if (!Number.isFinite(parsed)) return;
      const clamped = clamp(Math.round(parsed), RISK_MIN_C, RISK_MAX_C);
      const m = currentModel();
      const role = m.riskZone.role;
      customOverrides[role] = clamped;
      saveRiskOverride(storage, role, clamped);
      const next = currentModel();
      renderModel(next);
      if (typeof o.onRiskChange === 'function') o.onRiskChange(role, next.riskZone.riskTempC, next.riskZone);
    }

    function handleRiskReset() {
      const m = currentModel();
      const role = m.riskZone.role;
      delete customOverrides[role];
      clearRiskOverride(storage, role);
      const next = currentModel();
      renderModel(next);
      if (typeof o.onRiskChange === 'function') o.onRiskChange(role, next.riskZone.riskTempC, next.riskZone);
    }

    function applyCurve() {
      if (destroyed || applying) return Promise.resolve({ ok: false, err: 'busy' });
      const setFn = rogApi && rogApi.setFanConfig;
      if (typeof setFn !== 'function') {
        const err = 'setFanConfig unavailable';
        setStatus(tr(translateFn, 'fans.curve_error', { err }, doc));
        return Promise.resolve({ ok: false, err });
      }
      const name = profile;
      const key = fanKey;
      const seq = readSeq;
      const writes = savedWrites;
      const firstRead = !base && loading;
      const finish = (text, result) => {
        applying = false;
        setStatus(text);
        renderModel(currentModel());
        return result;
      };
      const fail = (err) => finish(tr(translateFn, 'fans.curve_error', { err }, doc), { ok: false, err });
      if (!firstRead && (!base || activeProfile() !== name)) {
        return Promise.resolve(fail(loadError || (hasReader() ? 'unknown profile' : 'getFanConfig unavailable')));
      }

      applying = true;
      setStatus(tr(translateFn, 'fans.curve_applying', null, doc));
      renderModel(currentModel());

      // The first read in flight is fresh enough; otherwise read again just before writing.
      const read = firstRead
        ? loading.then(() => base)
        : (hasReader() ? readSaved(name) : Promise.resolve(base));

      return read
        .then((fresh) => {
          if (destroyed) return { ok: false, err: 'destroyed' };
          // Another profile or fan took over during the read, and the edit went with it.
          if (seq !== readSeq || activeProfile() !== name) return finish('', { ok: false, err: 'profile changed' });
          const saved = savedCurve(fresh, key);
          if (!saved) return fail((fresh && fresh.err) || loadError || 'missing curves');
          if (!sameCurve(saved, savedCurve(base, key)) && !sameCurve(saved, sentCurve)) {
            adopt(fresh);
            return finish(tr(translateFn, 'fans.curve_changed', null, doc), { ok: false, err: 'changed elsewhere' });
          }
          // Another fan page wrote during the read: writing now would undo its curve.
          if (writes !== savedWrites) return fail('busy');
          base = fresh;
          const curve = draftCurve();
          const curves = Object.assign({}, fresh.curves, { [key]: curve });
          const capByFan = Object.assign({}, fresh.cap || fresh.cap_rpm);
          sentCurve = curve;
          savedWrites += 1;
          seenWrites = savedWrites;
          return Promise.resolve(setFn({ profile: name, curves, capByFan })).then((res) => {
            if (destroyed) return res;
            if (!res || !res.ok) {
              return finish(tr(translateFn, 'fans.curve_error', { err: (res && res.err) || 'error' }, doc), res);
            }
            // The write may outlive the profile, and the editor may have moved on meanwhile.
            if (seq === readSeq) {
              base = Object.assign({}, fresh, { curves, cap: capByFan });
              curveDirty = !sameCurve(draftCurve(), curve);
            }
            // "Applied" is not said under a profile that took over during the write.
            return finish(seq === readSeq ? tr(translateFn, 'fans.curve_applied', null, doc) : '', res);
          });
        })
        .catch((err) => {
          if (destroyed) return { ok: false, err: 'destroyed' };
          return fail(String(err && err.message ? err.message : err));
        });
    }

    function runCalibration() {
      const run = destroyed ? null : measureOnce(measure);
      if (!run) return Promise.resolve({ ok: false, err: 'busy' });
      // drawn again once the lock is free, so Measure can be pressed at once
      return run.then((res) => {
        if (!destroyed) renderModel(currentModel());
        return res;
      });
    }

    // Asks first when the app has its dialog: it takes minutes and is loud.
    async function measure() {
      const benchFn = rogApi && rogApi.fanBenchmark;
      if (typeof benchFn !== 'function') {
        const err = 'fanBenchmark unavailable';
        setStatus(tr(translateFn, 'fans.calibrate_error', { err }, doc));
        return { ok: false, err };
      }
      const ask = win && win.rogConfirm;
      const label = tr(translateFn, 'fans.calibrate_btn', null, doc);
      if (ask) {
        const yes = await ask(tr(translateFn, 'fans.measure_confirm', null, doc), { title: label, okLabel: label });
        refs['calibrate-btn']?.focus?.(); // the dialog does not hand the keyboard back
        if (!yes) return { ok: false, err: 'cancelled' };
      }
      if (destroyed) return { ok: false, err: 'destroyed' };
      calibrating = true;
      setStatus(tr(translateFn, 'fans.calibrating', null, doc));
      renderModel(currentModel());

      return Promise.resolve()
        .then(() => benchFn())
        .then((res) => {
          if (destroyed) return res;
          calibrating = false;
          if (res && res.ok) {
            const m = currentModel();
            const calMap = (res.calibration && typeof res.calibration === 'object') ? res.calibration : {};
            const maxMap = (res.max && typeof res.max === 'object') ? res.max : {};
            const keys = new Set([m.key, ...Object.keys(calMap), ...Object.keys(maxMap)]);
            for (const k of keys) {
              const pts = normalizeCalPoints(calMap[k]);
              const maxVal = numOrNull(maxMap[k]) ?? (pts.length ? pts[pts.length - 1][1] : null);
              const minVal = pts.length ? pts[0][1] : null;
              if (pts.length || maxVal !== null) {
                const entry = { points: pts, maxRpm: maxVal, minRpm: minVal, calibrated: true };
                saveCalibration(storage, k, entry);
              }
            }
            calibrationStore = loadCalibration(storage);
            const saved = calibrationStore[m.key] || null;
            setStatus(tr(translateFn, 'fans.calibrated_saved', null, doc));
            renderModel(currentModel());
            if (typeof o.onCalibrationChange === 'function') o.onCalibrationChange(m.key, saved, calibrationStore);
          } else {
            const err = (res && res.err) || 'error';
            setStatus(tr(translateFn, 'fans.calibrate_error', { err }, doc));
            renderModel(currentModel());
          }
          return res;
        })
        .catch((err) => {
          if (destroyed) return { ok: false, err: 'destroyed' };
          calibrating = false;
          const msg = String(err && err.message ? err.message : err);
          setStatus(tr(translateFn, 'fans.calibrate_error', { err: msg }, doc));
          renderModel(currentModel());
          return { ok: false, err: msg };
        });
    }

    const onRiskInput = (ev) => handleRiskInput(ev && ev.target ? ev.target.value : (refs['risk-input'] && refs['risk-input'].value));
    const onRiskResetClick = () => handleRiskReset();
    const onApplyClick = () => applyCurve();
    const onCalibrateClick = () => runCalibration();

    if (refs['risk-input'] && typeof refs['risk-input'].addEventListener === 'function') {
      refs['risk-input'].addEventListener('change', onRiskInput);
    }
    if (refs['risk-reset'] && typeof refs['risk-reset'].addEventListener === 'function') {
      refs['risk-reset'].addEventListener('click', onRiskResetClick);
    }
    if (refs['apply-btn'] && typeof refs['apply-btn'].addEventListener === 'function') {
      refs['apply-btn'].addEventListener('click', onApplyClick);
    }
    if (refs['calibrate-btn'] && typeof refs['calibrate-btn'].addEventListener === 'function') {
      refs['calibrate-btn'].addEventListener('click', onCalibrateClick);
    }

    function update(snapshot, fanCfg) {
      if (snapshot !== undefined) lastSnapshot = snapshot || null;
      calibrationStore = loadCalibration(storage); // another page may have measured
      let cfgChanged = false;
      if (fanCfg !== undefined && fanCfg !== null) {
        cfgChanged = fanCfg !== lastFanCfg;
        lastFanCfg = fanCfg;
      }
      syncSaved(cfgChanged);
      const m = currentModel();
      buffers.rpm.push(m.rpm);
      buffers.pct.push(m.percent);
      renderModel(m);
      renderGraphs(m);
      return m;
    }

    function refreshLabels() {
      if (typeof container.querySelectorAll === 'function') {
        for (const el of container.querySelectorAll('[data-v25-fan-lbl]')) {
          const k = el.getAttribute('data-v25-fan-lbl');
          if (k) el.textContent = tr(translateFn, k, null, doc);
        }
      }
      if (refs['bar']) refs['bar'].setAttribute('aria-label', tr(translateFn, 'fans.bar_aria', null, doc));
      if (refs['risk-input']) refs['risk-input'].setAttribute('aria-label', tr(translateFn, 'fans.risk_aria', null, doc));
      ctrls.rpm.setLabels({ tl: tr(translateFn, 'fans.history_rpm', null, doc) });
      ctrls.pct.setLabels({ tl: tr(translateFn, 'fans.history_pct', null, doc) });
      const m = currentModel();
      renderModel(m);
      renderGraphs(m);
    }

    if (o.snapshot) update(o.snapshot, o.fanCfg);
    else {
      const m = currentModel();
      renderModel(m);
      renderGraphs(m);
    }

    return {
      update,
      refreshLabels,
      getState() {
        return {
          index: idx,
          model: currentModel(),
          customOverrides: Object.assign({}, customOverrides),
          calibrationStore: Object.assign({}, calibrationStore),
          curveDraft: curveDraft ? curveDraft.map((p) => ({ temp: p.temp, pct: p.pct, pwm: p.pwm })) : [],
          curveDirty,
          applying,
          calibrating,
          statusMsg,
        };
      },
      destroy() {
        destroyed = true;
        if (refs['risk-input'] && typeof refs['risk-input'].removeEventListener === 'function') {
          refs['risk-input'].removeEventListener('change', onRiskInput);
        }
        if (refs['risk-reset'] && typeof refs['risk-reset'].removeEventListener === 'function') {
          refs['risk-reset'].removeEventListener('click', onRiskResetClick);
        }
        if (refs['apply-btn'] && typeof refs['apply-btn'].removeEventListener === 'function') {
          refs['apply-btn'].removeEventListener('click', onApplyClick);
        }
        if (refs['calibrate-btn'] && typeof refs['calibrate-btn'].removeEventListener === 'function') {
          refs['calibrate-btn'].removeEventListener('click', onCalibrateClick);
        }
        for (const ctrl of Object.values(ctrls)) ctrl.destroy();
        if (typeof container.replaceChildren === 'function') container.replaceChildren();
        else if ('innerHTML' in container) container.innerHTML = '';
      },
    };
  }

  const api = {
    RISK_MIN_C,
    RISK_MAX_C,
    DEFAULT_RISK_C,
    CALIBRATION_KEY,
    RISK_ZONE_PREFIX,
    deriveRiskZone,
    computeCalibrationHeadroom,
    saveCalibration,
    loadCalibration,
    loadRiskOverride,
    saveRiskOverride,
    clearRiskOverride,
    extractFanModel,
    renderCurveSvg,
    createFanPage,
    measureOnce,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageFans = api;
})(typeof window !== 'undefined' ? window : null);
