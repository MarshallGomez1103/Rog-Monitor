/* Profundidad de discos (presentación pura): temperatura de todos los discos, TRIM y la
 * última autoprueba SMART. Los datos vienen del backend (sys.disk_io[].temp_info, sys.trim,
 * smart_cached.self_test) o de una lectura SMART fresca (rog_self_test). Lanzar una
 * autoprueba exige root y la app NO lo hace (solo se muestra el comando para hacerlo a mano).
 * Textos: misma tabla que src/rog_monitor/provenance_view.py (disk.*). */
(function (root) {
  'use strict';

  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  /* WORDS:BEGIN */
  const WORDS = {
    "disk.temps": ["Temperaturas", "Temperatures", "Températures", "Temperature", "Temperaturas", "温度", "温度", "온도"],
    "disk.src_smart": ["caché SMART", "SMART cache", "cache SMART", "cache SMART", "cache SMART", "SMART 缓存", "SMART キャッシュ", "SMART 캐시"],
    "disk.temp_none": ["sin sensor", "no sensor", "pas de capteur", "nessun sensore", "sem sensor", "无传感器", "センサーなし", "센서 없음"],
    "disk.trim": ["TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM", "TRIM"],
    "disk.trim_timer": ["periódico (fstrim.timer)", "periodic (fstrim.timer)", "périodique (fstrim.timer)", "periodico (fstrim.timer)", "periódico (fstrim.timer)", "定期（fstrim.timer）", "定期（fstrim.timer）", "주기적(fstrim.timer)"],
    "disk.trim_last": ["último {d}", "last {d}", "dernier {d}", "ultimo {d}", "último {d}", "上次 {d}", "前回 {d}", "마지막 {d}"],
    "disk.trim_next": ["próximo {d}", "next {d}", "prochain {d}", "prossimo {d}", "próximo {d}", "下次 {d}", "次回 {d}", "다음 {d}"],
    "disk.trim_never": ["nunca", "never", "jamais", "mai", "nunca", "从未", "未実行", "없음"],
    "disk.trim_inactive": ["temporizador inactivo", "timer inactive", "minuteur inactif", "timer inattivo", "temporizador inativo", "定时器未启用", "タイマー無効", "타이머 비활성"],
    "disk.trim_not_found": ["fstrim.timer no instalado", "fstrim.timer not installed", "fstrim.timer non installé", "fstrim.timer non installato", "fstrim.timer não instalado", "未安装 fstrim.timer", "fstrim.timer 未インストール", "fstrim.timer 미설치"],
    "disk.trim_no_systemd": ["sin systemd: no se puede leer el temporizador", "no systemd: the timer cannot be read", "pas de systemd : minuteur illisible", "senza systemd: timer non leggibile", "sem systemd: não é possível ler o temporizador", "无 systemd：无法读取定时器", "systemd なし：タイマーを読めません", "systemd 없음: 타이머를 읽을 수 없음"],
    "disk.trim_error": ["no se pudo leer fstrim.timer", "could not read fstrim.timer", "impossible de lire fstrim.timer", "impossibile leggere fstrim.timer", "não foi possível ler fstrim.timer", "无法读取 fstrim.timer", "fstrim.timer を読めませんでした", "fstrim.timer를 읽을 수 없음"],
    "disk.trim_continuous": ["continuo (discard): {m}", "continuous (discard): {m}", "continu (discard) : {m}", "continuo (discard): {m}", "contínuo (discard): {m}", "连续（discard）：{m}", "連続（discard）：{m}", "연속(discard): {m}"],
    "disk.selftest": ["Última autoprueba", "Last self-test", "Dernier autotest", "Ultimo autotest", "Último autoteste", "上次自检", "前回のセルフテスト", "마지막 자체 검사"],
    "disk.selftest_none": ["ninguna registrada", "none logged", "aucun enregistré", "nessuno registrato", "nenhum registado", "无记录", "記録なし", "기록 없음"],
    "disk.selftest_unknown": ["no está en los datos SMART guardados (actualiza SMART)", "not in the saved SMART data (refresh SMART)", "absent des données SMART enregistrées (actualisez SMART)", "non presente nei dati SMART salvati (aggiorna SMART)", "não está nos dados SMART guardados (atualize SMART)", "已保存的 SMART 数据中没有（请刷新 SMART）", "保存済み SMART データにありません（SMART を更新）", "저장된 SMART 데이터에 없음(SMART 새로고침)"],
    "disk.selftest_running": ["en curso ({p}% restante)", "in progress ({p}% left)", "en cours ({p} % restant)", "in corso ({p}% rimanente)", "em curso ({p}% restante)", "进行中（剩余 {p}%）", "実行中（残り {p}%）", "진행 중({p}% 남음)"],
    "disk.selftest_at": ["en la hora {h} de uso (hace {ago} h encendido)", "at power-on hour {h} ({ago} powered-on h ago)", "à l’heure {h} d’utilisation (il y a {ago} h sous tension)", "all’ora {h} di utilizzo ({ago} h di accensione fa)", "na hora {h} de uso (há {ago} h ligado)", "通电第 {h} 小时（{ago} 通电小时前）", "通電 {h} 時間時点（通電 {ago} 時間前）", "사용 {h}시간 시점({ago} 사용 시간 전)"],
    "disk.selftest_at_only": ["en la hora {h} de uso", "at power-on hour {h}", "à l’heure {h} d’utilisation", "all’ora {h} di utilizzo", "na hora {h} de uso", "通电第 {h} 小时", "通電 {h} 時間時点", "사용 {h}시간 시점"],
    "disk.selftest_hint": ["Iniciar una autoprueba requiere root (la app no lo hace): sudo smartctl -t short {dev}", "Starting a self-test needs root (the app does not do it): sudo smartctl -t short {dev}", "Lancer un autotest nécessite root (l’app ne le fait pas) : sudo smartctl -t short {dev}", "Avviare un autotest richiede root (l’app non lo fa): sudo smartctl -t short {dev}", "Iniciar um autoteste requer root (a app não o faz): sudo smartctl -t short {dev}", "启动自检需要 root（应用不会执行）：sudo smartctl -t short {dev}", "セルフテストの開始には root が必要です（アプリは実行しません）：sudo smartctl -t short {dev}", "자체 검사 시작에는 root가 필요합니다(앱은 실행하지 않음): sudo smartctl -t short {dev}"]
  };
  /* WORDS:END */
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    [key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));

  function text(key, translate, vars) {
    const value = typeof translate === 'function' ? translate(key, vars) : null;
    return (value && value !== key ? value : TEXT[key].en)
      .replace(/\{(\w+)\}/g, (match, name) => (vars && vars[name] != null ? vars[name] : match));
  }

  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const pad = (n) => String(n).padStart(2, '0');
  function isoDate(epoch) {
    const d = new Date(epoch * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function age(seconds, translate) {
    const s = Math.max(0, finite(seconds) ? seconds : 0);
    if (s < 3600) return text('prov.age_min', translate, { n: Math.max(1, Math.floor(s / 60)) });
    if (s < 86400) return text('prov.age_h', translate, { n: Math.floor(s / 3600) });
    return text('prov.age_d', translate, { n: Math.floor(s / 86400) });
  }
  // prov.age_* vive en sysinfo-view.js; si no está registrado, se usa un respaldo neutro.
  const AGE_FALLBACK = { 'prov.age_min': '{n} min', 'prov.age_h': '{n} h', 'prov.age_d': '{n} d', 'prov.ago': '{x}' };
  for (const [key, en] of Object.entries(AGE_FALLBACK)) if (!TEXT[key]) TEXT[key] = { en };

  /* Temperatura de cada disco completo (montado o no) con su fuente. */
  function temps(sys, translate) {
    const list = Array.isArray(sys && sys.disk_io) ? sys.disk_io : [];
    return list.filter((d) => d && typeof d === 'object' && d.temp_info && typeof d.temp_info === 'object')
      .map((d) => {
        const info = d.temp_info;
        const dev = String(d.dev || '?');
        if (!finite(info.c)) return { dev, c: null, source: null, text: `${dev} ${text('disk.temp_none', translate)}` };
        let label = `${dev} ${Math.round(info.c)}°C`;
        if (info.source === 'drivetemp') label += ' drivetemp';
        else if (info.source === 'smart_cache') {
          label += ` ${text('disk.src_smart', translate)} ${text('prov.ago', translate, { x: age(info.age_s, translate) })}`;
        }
        return { dev, c: info.c, source: info.source || null, path: info.path || null, text: label };
      });
  }

  // Los discos sin sensor van agrupados al final («no sensor: vda, vdb»), como en la TUI.
  function tempLine(sys, translate) {
    const items = temps(sys, translate);
    if (!items.length) return '';
    const parts = items.filter((i) => i.c != null).map((i) => i.text);
    const missing = items.filter((i) => i.c == null).map((i) => i.dev);
    if (missing.length) {
      parts.push(`${text('disk.temp_none', translate)}: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ' …' : ''}`);
    }
    return `${text('disk.temps', translate)}: ${parts.join(' · ')}`;
  }

  /* TRIM periódico (fstrim.timer) + continuo (opción discard). '' sin datos. */
  function trimLine(trim, translate) {
    if (!trim || typeof trim !== 'object') return '';
    const timer = trim.timer && typeof trim.timer === 'object' ? trim.timer : {};
    const parts = [];
    if (timer.available) {
      if (timer.active_state !== 'active') parts.push(text('disk.trim_inactive', translate));
      else {
        const last = finite(timer.last_epoch) ? isoDate(timer.last_epoch) : (timer.last_raw || text('disk.trim_never', translate));
        let s = `${text('disk.trim_timer', translate)} · ${text('disk.trim_last', translate, { d: last })}`;
        const next = finite(timer.next_epoch) ? isoDate(timer.next_epoch) : timer.next_raw;
        if (next) s += ` · ${text('disk.trim_next', translate, { d: next })}`;
        parts.push(s);
      }
    } else {
      const key = { no_systemd: 'disk.trim_no_systemd', not_found: 'disk.trim_not_found' }[timer.reason] || 'disk.trim_error';
      parts.push(text(key, translate));
    }
    const mounts = (Array.isArray(trim.continuous) ? trim.continuous : [])
      .map((c) => c && c.mount).filter((m) => typeof m === 'string' && m);
    if (mounts.length) parts.push(text('disk.trim_continuous', translate, { m: mounts.slice(0, 4).join(', ') }));
    return `${text('disk.trim', translate)}: ${parts.join(' · ')}`;
  }

  /* Última autoprueba: {text, passed}. currentHours = horas de uso de la misma lectura
   * (para «hace N h encendido» cuando la entrada no trae hours_ago). */
  function selfTest(st, translate, currentHours) {
    if (!st || typeof st !== 'object') return { text: text('disk.selftest_unknown', translate), passed: null };
    if (st.in_progress) {
      const p = finite(st.remaining_percent) ? Math.round(st.remaining_percent) : '?';
      return { text: text('disk.selftest_running', translate, { p }), passed: null };
    }
    const last = st.last && typeof st.last === 'object' ? st.last : null;
    if (!last) return { text: text('disk.selftest_none', translate), passed: null };
    const passed = typeof last.passed === 'boolean' ? last.passed : null;
    const mark = passed === true ? '✓' : passed === false ? '✗' : '?';
    let s = [mark, last.type, last.result ? `· ${last.result}` : ''].filter(Boolean).join(' ');
    const h = last.power_on_hours;
    let ago = last.hours_ago;
    if (!finite(ago) && finite(h) && finite(currentHours) && currentHours >= h) ago = currentHours - h;
    if (finite(h) && finite(ago)) s += ' · ' + text('disk.selftest_at', translate, { h: Math.round(h), ago: Math.round(ago) });
    else if (finite(h)) s += ' · ' + text('disk.selftest_at_only', translate, { h: Math.round(h) });
    return { text: s, passed };
  }

  function selfTestHint(device, translate) {
    const dev = String(device || '').startsWith('/dev/') ? device : `/dev/${device || '<disk>'}`;
    return text('disk.selftest_hint', translate, { dev });
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') {
    root.i18n.register(Object.fromEntries(Object.entries(TEXT).filter(([key]) => key.startsWith('disk.'))));
  }
  const api = { temps, tempLine, trimLine, selfTest, selfTestHint, isoDate, text };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogDiskDepth = api;
})(typeof window !== 'undefined' ? window : null);
