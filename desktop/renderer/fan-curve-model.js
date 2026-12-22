/* ROG Monitor — Matemática pura del editor de curvas de ventiladores (F3-02).
 * Conversión cap RPM <-> PWM <-> RPM con la calibración medida, estimación de
 * ruido y geometría de la gráfica SVG (°C/PWM <-> x/y). Solo presentación de la
 * UI: NO valida ni aplica curvas (eso es priv.js y el servicio root). Sin DOM
 * ni estado: las funciones que leen el perfil reciben `cfg` (resultado de
 * fan-config: { curves, max_rpm, calibration }) como primer argumento. Script
 * clásico: expone window.RogFanCurveModel y, bajo Node, module.exports. */
(function (root) {
  'use strict';

  const FAN_NAMES = { cpu: 'fan.name.cpu', gpu: 'fan.name.gpu', mid: 'fan.name.mid' };
  const FAN_MAX_DEFAULT = { cpu: 7000, gpu: 6900, mid: 7500 };
  const FAN_GRAPH = {
    tempMin: 40,
    tempMax: 105,
    x0: 42,
    x1: 520,
    yTop: 36,
    yBottom: 204,
    ticks: [40, 50, 60, 70, 80, 90, 100],
  };

  const fanKeys = (cfg) => Object.keys(cfg?.curves || FAN_NAMES);

  const fanCalibrated = (cfg, fan) => (cfg?.calibration?.[fan] || []).length >= 2;

  const fanMaxRpm = (cfg, fan) => cfg?.max_rpm?.[fan] || FAN_MAX_DEFAULT[fan] || 6000;

  /* puntos [pwm, rpm] medidos, sin rpm 0, ordenados por pwm */
  const calPoints = (cfg, fan) => (cfg?.calibration?.[fan] || [])
    .filter(([, r]) => r > 0).sort((a, b) => a[0] - b[0]);

  // PWM límite para un cap en RPM: interpola la calibración medida (igual que
  // el servicio root); sin calibración, regla de tres con el máximo estimado.
  function capToPwm(cfg, cap, fan) {
    const target = cap * 0.985;
    const pts = calPoints(cfg, fan);
    if (pts.length >= 2) {
      if (target >= pts[pts.length - 1][1]) return 255;
      let prev = [0, 0];
      for (const [p, r] of pts) {
        if (r >= target) {
          if (r === prev[1]) return p;
          return Math.round(prev[0] + ((target - prev[1]) / (r - prev[1])) * (p - prev[0]));
        }
        prev = [p, r];
      }
    }
    return Math.min(255, Math.round(target * 255 / fanMaxRpm(cfg, fan)));
  }

  function pwmToRpm(cfg, pwm, fan) {
    const pts = calPoints(cfg, fan);
    if (pts.length >= 2) {
      if (pwm <= pts[0][0]) return Math.round(pts[0][1] * (pwm / Math.max(1, pts[0][0])));
      let prev = pts[0];
      for (const point of pts.slice(1)) {
        const [p, r] = point;
        if (pwm <= p) {
          const frac = (pwm - prev[0]) / Math.max(1, p - prev[0]);
          return Math.round(prev[1] + frac * (r - prev[1]));
        }
        prev = point;
      }
      return pts[pts.length - 1][1];
    }
    return Math.round((pwm / 255) * fanMaxRpm(cfg, fan));
  }

  // Hardware measurement (1 Dec 2026, flat curve on fan 1: 2,500-2,700 rpm): the slowest speed the
  // fans hold. Between it and the lowest calibration point the rpm is interpolated, not measured.
  const FLOOR_PWM = 40;
  const FLOOR_RPM = 2700;

  /* Real rpm (rounded to 100) of a curve %, only with a measured calibration; below the
     measured floor (pwm 40) or uncalibrated -> null. */
  function pctToRpm(cfg, fan, pct) {
    const pwm = Number(pct) / 100 * 255;
    const pts = calPoints(cfg, fan);
    if (!Number.isFinite(pwm) || pts.length < 2 || pwm < FLOOR_PWM) return null;
    const anchored = pts[0][0] > FLOOR_PWM && pts[0][1] > FLOOR_RPM ? [[FLOOR_PWM, FLOOR_RPM], ...pts] : pts;
    const rpm = Math.min(pwmToRpm({ calibration: { [fan]: anchored } }, Math.min(255, pwm), fan), fanMaxRpm(cfg, fan));
    return Math.max(FLOOR_RPM, Math.round(rpm / 100) * 100);
  }

  /* Editor label: "4400" measured range, "~3400" interpolated toward the floor,
     "<2700" under the slowest measured speed, "" when the fan is not calibrated. */
  function pctRpmLabel(cfg, fan, pct) {
    if (!fanCalibrated(cfg, fan) || calPoints(cfg, fan).length < 2 || !Number.isFinite(Number(pct))) return '';
    const rpm = pctToRpm(cfg, fan, pct);
    if (rpm === null) return `<${FLOOR_RPM}`;
    return Number(pct) / 100 * 255 < calPoints(cfg, fan)[0][0] ? `~${rpm}` : `${rpm}`;
  }

  function estimateFanDba(cfg, fan, rpm) {
    const max = Math.max(1, fanMaxRpm(cfg, fan));
    const ratio = Math.max(0, Math.min(1, rpm / max));
    return 24 + 24 * Math.pow(ratio, 2.15);
  }

  function combinedDba(values) {
    const valid = values.filter((v) => Number.isFinite(v) && v > 0);
    if (!valid.length) return null;
    const power = valid.reduce((sum, db) => sum + Math.pow(10, db / 10), 0);
    return 10 * Math.log10(power);
  }

  function capMapFromSource(caps, keys) {
    const out = {};
    for (const fan of keys) {
      const raw = caps?.[fan];
      const cap = Math.round(+raw);
      if (Number.isFinite(cap) && cap >= 2000) out[fan] = cap;
    }
    return out;
  }

  function capValues(caps) {
    return Object.values(caps || {}).filter((v) => Number.isFinite(+v) && +v >= 2000).map((v) => Math.round(+v));
  }

  /* Texto del tope: `noCapText` si no hay; «N RPM» si es común; «CPU n · GPU n» si difiere.
     `nameOf(fan)` da el nombre visible (i18n lo pone app.js). */
  function fanCapDisplay(caps, nameOf, noCapText) {
    const values = capValues(caps);
    if (!values.length) return noCapText;
    const unique = [...new Set(values)];
    if (unique.length === 1) return `${unique[0]} RPM`;
    return Object.entries(caps)
      .filter(([, v]) => Number.isFinite(+v) && +v >= 2000)
      .map(([fan, v]) => `${nameOf(fan)} ${Math.round(+v)}`)
      .join(' · ');
  }

  /* What every fan bar shows. With a measured maximum the bar is rpm over it and the line is the
     cap in force over it. Without one the backend percent stays and there is no line. An explicit
     limit percent draws the line either way. `capRpm` is set only when the line is that cap. */
  function fanScale(fan, measuredMax) {
    const max = measuredMax > 0 ? measuredMax : null;
    const pct = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null);
    const speed = max && Number.isFinite(fan?.rpm) ? (fan.rpm / max) * 100 : (fan?.percent ?? fan?.pct);
    const explicit = fan?.curve_limit_percent ?? fan?.limit_percent ?? fan?.curve_limit;
    const cap = Number.isFinite(fan?.cap) && fan.cap > 0 ? fan.cap : null;
    // a cap of 100 or less is already a percent
    let line = null;
    if (Number.isFinite(explicit)) line = explicit;
    else if (cap && cap <= 100) line = cap;
    else if (cap && max) line = (cap / max) * 100;
    return {
      max,
      percent: pct(speed),
      limit: pct(line),
      capRpm: max && cap > 100 && !Number.isFinite(explicit) ? Math.round(cap) : null,
    };
  }

  function tempToGraphX(temp) {
    const t = Math.max(FAN_GRAPH.tempMin, Math.min(FAN_GRAPH.tempMax, Number(temp) || FAN_GRAPH.tempMin));
    return FAN_GRAPH.x0 + ((t - FAN_GRAPH.tempMin) / (FAN_GRAPH.tempMax - FAN_GRAPH.tempMin)) * (FAN_GRAPH.x1 - FAN_GRAPH.x0);
  }

  function pwmToGraphY(pwm) {
    const p = Math.max(0, Math.min(255, Number(pwm) || 0));
    return FAN_GRAPH.yBottom - (p / 255) * (FAN_GRAPH.yBottom - FAN_GRAPH.yTop);
  }

  /* x del SVG -> °C entero, entre los vecinos (`tempInputs[i].value`) para mantener el orden estricto */
  function graphXToTemp(x, pointIndex, tempInputs) {
    const ratio = (x - FAN_GRAPH.x0) / (FAN_GRAPH.x1 - FAN_GRAPH.x0);
    const temp = Math.round(FAN_GRAPH.tempMin + ratio * (FAN_GRAPH.tempMax - FAN_GRAPH.tempMin));
    const prev = pointIndex > 0 ? Math.round(+tempInputs[pointIndex - 1].value) + 1 : FAN_GRAPH.tempMin;
    const next = pointIndex < tempInputs.length - 1 ? Math.round(+tempInputs[pointIndex + 1].value) - 1 : FAN_GRAPH.tempMax;
    return Math.max(prev, Math.min(next, temp));
  }

  function graphYToPercent(y) {
    const ratio = (FAN_GRAPH.yBottom - y) / (FAN_GRAPH.yBottom - FAN_GRAPH.yTop);
    return Math.max(0, Math.min(100, Math.round(ratio * 100)));
  }

  const api = {
    FAN_NAMES, FAN_GRAPH, fanKeys, fanCalibrated, fanMaxRpm, capToPwm, pwmToRpm, pctToRpm, pctRpmLabel,
    estimateFanDba, combinedDba, capMapFromSource, capValues, fanCapDisplay, fanScale,
    tempToGraphX, pwmToGraphY, graphXToTemp, graphYToPercent,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogFanCurveModel = api;
})(typeof window !== 'undefined' ? window : null);
