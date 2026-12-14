/* ROG Monitor — modelo del overlay v2 (S11b): estilo MangoHud, tamaños S/M/L/XL, métricas elegibles.
 * Lógica pura compartida por la ventana del overlay (overlay.js), el editor (overlay-prefs.js /
 * overlay-editor.js) y main (overlay-window.js valida, mangohud-block.js traduce a MangoHud.conf).
 * Solo usa campos que ya existen en el contrato (F2-01); sin dato -> "—", nunca 0 falso (S03).
 * Script clásico: expone window.RogOverlayMetrics y, bajo Node, module.exports. */
(function (root) {
  'use strict';

  // Near-black background (85 %), pure white values, light units; colour levels are only
  // for thresholds (temperature with the dashboard thresholds, low battery while discharging).
  const PALETTE = {
    bg: '#000000', bgAlpha: 0.85, value: '#ffffff', unit: '#d0d0d0', profile: '#ffab5c',
    levels: { warn: '#f1c21b', hot: '#ff832b', crit: '#ff6b6b' },
  };

  // One row per component, one metric per cell. Fixed label colours per row, readable
  // on black (see contrast in the test). Rows added later (disk, battery) bring no
  // new tone: they use the neutral grey of the units. The row order can be chosen (`order`).
  const ROWS = [
    { id: 'cpu', label: 'CPU', color: '#4fb3ff', metrics: ['cpu_usage', 'cpu_temp', 'cpu_power', 'cpu_freq'] },
    { id: 'gpu', label: 'GPU', color: '#42d77d', metrics: ['gpu_usage', 'gpu_temp', 'gpu_power', 'gpu_freq'] },
    { id: 'ram', label: 'RAM', color: '#ff85c0', metrics: ['ram'] },
    { id: 'vram', label: 'VRAM', color: '#c4a1ff', metrics: ['vram'] },
    { id: 'fps', label: 'FPS', color: '#ffd84d', metrics: ['fps', 'fps_low1'] },
    { id: 'fan', label: 'FAN', color: '#4fe3e8', metrics: ['fan'] },
    { id: 'disk', label: 'DISK', color: PALETTE.unit, metrics: ['disk_read', 'disk_write'] },
    { id: 'bat', label: 'BAT', color: PALETTE.unit, metrics: ['bat_pct', 'bat_power'] },
  ];
  const ROW_IDS = ROWS.map((r) => r.id);
  const ROW_BY_ID = Object.fromEntries(ROWS.map((r) => [r.id, r]));
  const DEFAULT_ORDER = ROW_IDS.slice();
  const METRICS = ROWS.flatMap((r) => r.metrics);
  // 1% low (fps_low1) is not on by default: it needs ≥ 100 rows of the MangoHud log (≈ 50 s with the
  // 500 ms logging the app configures), so at the start it would only paint "—"; it is enabled in the editor.
  const DEFAULT_METRICS = ['cpu_usage', 'cpu_temp', 'cpu_power', 'gpu_usage', 'gpu_temp', 'gpu_power', 'fps', 'fan'];
  const SCALES = { S: 1, M: 1.25, L: 1.5, XL: 2 };
  const SCALE_IDS = Object.keys(SCALES);
  const DEFAULT_SCALE = 'M';
  const DEFAULT_LIMITS = { cpu: [70, 85, 92], gpu: [60, 75, 83] };
  // Battery discharging: yellow from 20 %, red from 10 %.
  const BATTERY_LOW = { warn: 20, crit: 10 };

  // Skins: they only change layout, background and size (styles/overlay-card.css). Same text
  // colours, square corners and monospaced numbers in all of them. `plain` has no panel: each glyph
  // has a 1 px black outline, so its contrast is measured against that outline (the scene
  // behind is unknown); the others are measured against the panel composited over a white scene.
  const SKINS = {
    mango: { bg: PALETTE.bg, bgAlpha: PALETTE.bgAlpha, outline: null, layout: 'column' },
    plain: { bg: null, bgAlpha: 0, outline: '#000000', layout: 'column' },
    compact: { bg: PALETTE.bg, bgAlpha: PALETTE.bgAlpha, outline: null, layout: 'row' },
  };
  const SKIN_IDS = Object.keys(SKINS);
  const DEFAULT_SKIN = 'mango';

  // MangoHud: equivalent key of each metric (it has no ASUS fan RPM). 1% low: its
  // `fps_metrics` only exists in recent MangoHud versions, so it is not emitted. Disk: MangoHud's
  // io_read/io_write belong to the game process, not the disk. Battery: not emitted so as
  // not to switch off (with `=0`) what the user has in their own MangoHud.conf.
  const MANGO_KEYS = {
    cpu_usage: 'cpu_stats', cpu_temp: 'cpu_temp', cpu_power: 'cpu_power', cpu_freq: 'cpu_mhz',
    gpu_usage: 'gpu_stats', gpu_temp: 'gpu_temp', gpu_power: 'gpu_power', gpu_freq: 'gpu_core_clock',
    ram: 'ram', vram: 'vram', fps: 'fps', fps_low1: null, fan: null,
    disk_read: null, disk_write: null, bat_pct: null, bat_power: null,
  };

  function normalizeMetrics(list) {
    if (!Array.isArray(list)) return DEFAULT_METRICS.slice();
    return METRICS.filter((m) => list.includes(m));
  }

  // Prefs anteriores a S11b guardaban filas enteras (show.cpu/gpu/fans/fps): se parte de los defaults
  // y se quitan las filas que el usuario había apagado.
  function migrateShow(show) {
    const s = show && typeof show === 'object' ? show : {};
    const off = { cpu: s.cpu === false, gpu: s.gpu === false, fan: s.fans === false, fps: s.fps === false };
    return DEFAULT_METRICS.filter((m) => !off[m.split('_')[0]]);
  }

  function normalizeScale(s) {
    return typeof s === 'string' && SCALE_IDS.includes(s) ? s : DEFAULT_SCALE;
  }

  function scaleFactor(s) {
    return SCALES[normalizeScale(s)];
  }

  // Editor: casilla de una métrica suelta.
  function toggleMetric(list, m, on) {
    const rest = normalizeMetrics(list).filter((x) => x !== m);
    return normalizeMetrics(on ? rest.concat(m) : rest);
  }

  // ---- row order (editor: up/down) ----
  // Known ids without repeats in the saved order and, after them, the missing ones in catalogue order:
  // a new row (e.g. after an update) appears at the end without losing the user's order.
  function normalizeOrder(list) {
    const seen = [];
    if (Array.isArray(list)) {
      for (const id of list) if (ROW_IDS.includes(id) && !seen.includes(id)) seen.push(id);
    }
    return seen.concat(ROW_IDS.filter((id) => !seen.includes(id)));
  }

  // Moves row `id` by `delta` places (−1 up, +1 down); at the edge nothing changes.
  function moveRow(order, id, delta) {
    const o = normalizeOrder(order);
    const i = o.indexOf(id);
    const j = i + Math.sign(Number(delta) || 0);
    if (i < 0 || j < 0 || j >= o.length || j === i) return o;
    o.splice(i, 1);
    o.splice(j, 0, id);
    return o;
  }

  // ---- skins ----
  function normalizeSkin(id) {
    return typeof id === 'string' && SKIN_IDS.includes(id) ? id : DEFAULT_SKIN;
  }

  function skinClass(id) {
    return `skin-${normalizeSkin(id)}`;
  }

  function scaleOptions() {
    return SCALE_IDS.map((id) => ({ id, pct: Math.round(SCALES[id] * 100) }));
  }

  function fmt(v, d) {
    if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '—';
    return Number(v).toFixed(d || 0);
  }

  function tempLevel(v, stops) {
    if (v == null || !Number.isFinite(Number(v))) return null;
    const [g, y, o] = stops;
    return v < g ? 'ok' : v < y ? 'warn' : v < o ? 'hot' : 'crit';
  }

  const pos = (v) => (Number(v) > 0 ? v : null); // schema 1 manda 0 cuando no hay dato de RAM

  // Sum of the activity of the whole disks (sys.disk_io already excludes partitions and virtual ones).
  // No list or no numeric value -> null ("—"), never a false 0.
  function diskSum(s, key) {
    const list = Array.isArray((s.sys || {}).disk_io) ? s.sys.disk_io : [];
    const vals = list.map((d) => (d ? d[key] : null)).filter((v) => typeof v === 'number' && Number.isFinite(v));
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  }

  // Low battery only counts while discharging (plugged in at 15 % is not an alert).
  function batteryLevel(pct, battery) {
    const b = battery || {};
    if (pct == null || !Number.isFinite(Number(pct))) return null;
    const discharging = b.on_ac === false || String(b.status || '').toLowerCase() === 'discharging';
    if (!discharging) return 'ok';
    return pct <= BATTERY_LOW.crit ? 'crit' : pct <= BATTERY_LOW.warn ? 'warn' : 'ok';
  }

  // Valor de cada métrica (sin formatear) + unidad y decimales.
  function reading(m, s) {
    const cpu = s.cpu || {};
    const g = (s.gpu && s.gpu.active) || {};
    switch (m) {
      case 'cpu_usage': return [cpu.usage, '%', 0];
      case 'cpu_temp': return [cpu.avg != null ? cpu.avg : cpu.package, '°C', 0];
      case 'cpu_power': return [s.rapl_available ? s.cpu_watts : null, 'W', 0];
      case 'cpu_freq': return [cpu.freq_ghz, 'GHz', 1];
      case 'gpu_usage': return [g.util, '%', 0];
      case 'gpu_temp': return [g.temp, '°C', 0];
      case 'gpu_power': return [g.power, 'W', 0];
      case 'gpu_freq': return [g.clock_mhz, 'MHz', 0];
      case 'ram': return [pos((s.sys || {}).ram_used_gb), 'GB', 1];
      case 'vram': return [g.vram_used != null ? g.vram_used / 1024 : null, 'GB', 1]; // MiB -> GB (GiB)
      case 'disk_read': return [diskSum(s, 'read_mbps'), 'MB/s', 1];
      case 'disk_write': return [diskSum(s, 'write_mbps'), 'MB/s', 1];
      case 'bat_pct': return [(s.battery || {}).capacity, '%', 0];
      case 'bat_power': return [(s.battery || {}).watts, 'W', 1];
      case 'fps_low1': return [s.fps_low1, '', 0]; // 1% low (backend: fps.py, None without enough log)
      default: return [s.fps, '', 0]; // fps
    }
  }

  // Short key before the value when a row has several cells of the same type.
  const CELL_KEYS = { disk_read: 'RD', disk_write: 'WR', fps_low1: '1% LOW' };

  // Rows to paint in the chosen order: only those with some active metric; one cell per
  // metric (inside the row the order is the catalogue's).
  function rows(stats, metrics, limits, order) {
    const s = stats || {};
    const lim = limits || DEFAULT_LIMITS;
    const on = normalizeMetrics(metrics);
    const out = [];
    for (const r of normalizeOrder(order).map((id) => ROW_BY_ID[id])) {
      const cells = [];
      for (const m of r.metrics.filter((x) => on.includes(x))) {
        if (m === 'fan') {
          const fans = Array.isArray(s.fans) ? s.fans : [];
          if (!fans.length) cells.push({ metric: m, text: '—', unit: 'RPM', level: null, key: '' });
          for (const f of fans) {
            cells.push({ metric: m, text: fmt(f.rpm), unit: 'RPM', level: null,
              key: String(f.label || '').replace('_fan', '').toUpperCase().slice(0, 3) });
          }
          continue;
        }
        const [v, unit, d] = reading(m, s);
        let level = null;
        if (m.endsWith('_temp')) level = tempLevel(v, lim[r.id] || DEFAULT_LIMITS[r.id]);
        else if (m === 'bat_pct') level = batteryLevel(v, s.battery);
        const cell = { metric: m, text: fmt(v, d), unit, level };
        if (CELL_KEYS[m]) cell.key = CELL_KEYS[m];
        cells.push(cell);
      }
      if (cells.length) out.push({ id: r.id, label: r.label, color: r.color, cells });
    }
    return out;
  }

  // ---- contraste WCAG 2.x ----
  function rgb(hex) {
    const h = String(hex).replace('#', '');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  // Color resultante de `fg` con opacidad `alpha` sobre `under` (el fondo del overlay sobre el juego).
  function composite(fg, alpha, under) {
    const f = rgb(fg);
    const u = rgb(under);
    return '#' + f.map((c, i) => Math.round(c * alpha + u[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
  }

  // Text/background pairs of a skin for the test and scripts/contrast-check.mjs: values, units,
  // profile, levels and each row's label against the worst background (panel at 85 % over a white scene)
  // or, without a panel, against each glyph's black outline.
  function skinContrast(id) {
    const sk = SKINS[normalizeSkin(id)];
    const under = sk.bg ? composite(sk.bg, sk.bgAlpha, '#ffffff') : sk.outline;
    const fgs = { value: PALETTE.value, unit: PALETTE.unit, profile: PALETTE.profile, ...PALETTE.levels };
    for (const r of ROWS) fgs[`label ${r.id}`] = r.color;
    return Object.entries(fgs).map(([name, fg]) => ({ name, fg, bg: under, ratio: contrast(fg, under) }));
  }

  // Sample data for the editor preview when there are no backend samples yet
  // (plausible, fixed values; the preview says they are sample data).
  const SAMPLE_STATS = {
    asus_profile: 'performance',
    cpu: { usage: 42, avg: 68, freq_ghz: 4.6 }, rapl_available: true, cpu_watts: 45,
    gpu: { active: { util: 97, temp: 74, power: 115, clock_mhz: 2280, vram_used: 6656 } },
    sys: { ram_used_gb: 14.2, disk_io: [{ read_mbps: 38.5, write_mbps: 4.1 }] },
    battery: { capacity: 86, watts: 0, status: 'Full', on_ac: true },
    fps: 144, fps_low1: 98,
    fans: [{ label: 'cpu_fan', rpm: 4300 }, { label: 'gpu_fan', rpm: 4600 }],
  };

  function metricKey(m) {
    if (m.startsWith('disk_') || m.startsWith('bat_')) return `overlay.m_${m}`;
    const kind = m.includes('_') ? m.split('_')[1] : m;
    return `overlay.m_${kind}`;
  }

  const STRINGS = {
    'overlay.m_usage': { es: 'Uso %', en: 'Usage %', fr: 'Utilisation %', it: 'Utilizzo %', pt: 'Uso %', zh: '占用率 %', ja: '使用率 %', ko: '사용률 %' },
    'overlay.m_temp': { es: 'Temperatura', en: 'Temperature', fr: 'Température', it: 'Temperatura', pt: 'Temperatura', zh: '温度', ja: '温度', ko: '온도' },
    'overlay.m_power': { es: 'Vatios (W)', en: 'Watts (W)', fr: 'Watts (W)', it: 'Watt (W)', pt: 'Watts (W)', zh: '功耗 (W)', ja: '消費電力 (W)', ko: '전력 (W)' },
    'overlay.m_freq': { es: 'Frecuencia', en: 'Clock', fr: 'Fréquence', it: 'Frequenza', pt: 'Frequência', zh: '频率', ja: 'クロック', ko: '클럭' },
    'overlay.m_ram': { es: 'RAM usada (GB)', en: 'RAM used (GB)', fr: 'RAM utilisée (Go)', it: 'RAM usata (GB)', pt: 'RAM usada (GB)', zh: '已用内存 (GB)', ja: '使用中の RAM (GB)', ko: '사용 중인 RAM (GB)' },
    'overlay.m_vram': { es: 'VRAM usada (GB)', en: 'VRAM used (GB)', fr: 'VRAM utilisée (Go)', it: 'VRAM usata (GB)', pt: 'VRAM usada (GB)', zh: '已用显存 (GB)', ja: '使用中の VRAM (GB)', ko: '사용 중인 VRAM (GB)' },
    'overlay.m_fps': { es: 'FPS del juego (MangoHud)', en: 'Game FPS (MangoHud)', fr: 'FPS du jeu (MangoHud)', it: 'FPS del gioco (MangoHud)', pt: 'FPS do jogo (MangoHud)', zh: '游戏 FPS（MangoHud）', ja: 'ゲームの FPS（MangoHud）', ko: '게임 FPS (MangoHud)' },
    'overlay.m_low1': { es: '1% low (FPS mínimos, MangoHud)', en: '1% low (MangoHud)', fr: '1 % low (FPS minimum, MangoHud)', it: '1% low (FPS minimi, MangoHud)', pt: '1% low (FPS mínimos, MangoHud)', zh: '1% low（最低帧率，MangoHud）', ja: '1% low（最低 FPS、MangoHud）', ko: '1% low (최저 FPS, MangoHud)' },
    'overlay.m_fan': { es: 'Ventiladores (RPM)', en: 'Fans (RPM)', fr: 'Ventilateurs (tr/min)', it: 'Ventole (RPM)', pt: 'Ventoinhas (RPM)', zh: '风扇（转速）', ja: 'ファン（回転数）', ko: '팬 (RPM)' },
    'overlay.m_disk_read': { es: 'Lectura de disco (MB/s)', en: 'Disk read (MB/s)', fr: 'Lecture disque (Mo/s)', it: 'Lettura disco (MB/s)', pt: 'Leitura de disco (MB/s)', zh: '磁盘读取 (MB/s)', ja: 'ディスク読み込み (MB/s)', ko: '디스크 읽기 (MB/s)' },
    'overlay.m_disk_write': { es: 'Escritura de disco (MB/s)', en: 'Disk write (MB/s)', fr: 'Écriture disque (Mo/s)', it: 'Scrittura disco (MB/s)', pt: 'Escrita de disco (MB/s)', zh: '磁盘写入 (MB/s)', ja: 'ディスク書き込み (MB/s)', ko: '디스크 쓰기 (MB/s)' },
    'overlay.m_bat_pct': { es: 'Batería %', en: 'Battery %', fr: 'Batterie %', it: 'Batteria %', pt: 'Bateria %', zh: '电池 %', ja: 'バッテリー %', ko: '배터리 %' },
    'overlay.m_bat_power': { es: 'Batería (W)', en: 'Battery (W)', fr: 'Batterie (W)', it: 'Batteria (W)', pt: 'Bateria (W)', zh: '电池功率 (W)', ja: 'バッテリー電力 (W)', ko: '배터리 전력 (W)' },
    'overlay.skin': { es: 'Aspecto', en: 'Look', fr: 'Apparence', it: 'Aspetto', pt: 'Aspeto', zh: '外观', ja: '外観', ko: '모양' },
    'overlay.skin_mango': { es: 'Clásico', en: 'Classic', fr: 'Classique', it: 'Classico', pt: 'Clássico', zh: '经典', ja: 'クラシック', ko: '클래식' },
    'overlay.skin_plain': { es: 'Sin fondo', en: 'Plain', fr: 'Sans fond', it: 'Senza sfondo', pt: 'Sem fundo', zh: '无背景', ja: '背景なし', ko: '배경 없음' },
    'overlay.skin_compact': { es: 'Fila compacta', en: 'Compact row', fr: 'Ligne compacte', it: 'Riga compatta', pt: 'Linha compacta', zh: '紧凑单行', ja: 'コンパクト（1 行）', ko: '한 줄 압축' },
    'overlay.skin_hint': { es: 'Clásico: panel negro, una fila por componente. Sin fondo: solo texto con contorno negro. Fila compacta: todo en una línea, números más pequeños.', en: 'Classic: black panel, one row per component. Plain: text only, with a black outline. Compact row: everything on one line, smaller numbers.', fr: 'Classique : panneau noir, une ligne par composant. Sans fond : texte seul avec contour noir. Ligne compacte : tout sur une ligne, chiffres plus petits.', it: 'Classico: pannello nero, una riga per componente. Senza sfondo: solo testo con contorno nero. Riga compatta: tutto su una linea, numeri più piccoli.', pt: 'Clássico: painel preto, uma linha por componente. Sem fundo: só texto com contorno preto. Linha compacta: tudo numa linha, números mais pequenos.', zh: '经典：黑色面板，每个部件一行。无背景：只有带黑色描边的文字。紧凑单行：全部放在一行，数字更小。', ja: 'クラシック：黒いパネルに部品ごとに 1 行。背景なし：黒い縁取りの文字だけ。コンパクト：すべて 1 行で数字は小さめ。', ko: '클래식: 검은 패널, 부품마다 한 줄. 배경 없음: 검은 테두리를 두른 글자만. 한 줄 압축: 모두 한 줄에, 숫자는 더 작게.' },
    'overlay.order_up': { es: 'Subir {row}', en: 'Move {row} up', fr: 'Monter {row}', it: 'Sposta su {row}', pt: 'Subir {row}', zh: '上移 {row}', ja: '{row} を上へ', ko: '{row} 위로' },
    'overlay.order_down': { es: 'Bajar {row}', en: 'Move {row} down', fr: 'Descendre {row}', it: 'Sposta giù {row}', pt: 'Descer {row}', zh: '下移 {row}', ja: '{row} を下へ', ko: '{row} 아래로' },
    'overlay.order_hint': { es: 'Los botones ↑ ↓ cambian el orden de las filas en el overlay (y en la vista previa).', en: 'The ↑ ↓ buttons change the order of the rows in the overlay (and in the preview).', fr: "Les boutons ↑ ↓ changent l'ordre des lignes dans l'overlay (et dans l'aperçu).", it: "I pulsanti ↑ ↓ cambiano l'ordine delle righe nell'overlay (e nell'anteprima).", pt: 'Os botões ↑ ↓ mudam a ordem das linhas no overlay (e na pré-visualização).', zh: '↑ ↓ 按钮可调整悬浮窗（及预览）中各行的顺序。', ja: '↑ ↓ ボタンでオーバーレイ（とプレビュー）の行の順番を変えられます。', ko: '↑ ↓ 버튼으로 오버레이(와 미리 보기)의 줄 순서를 바꿉니다.' },
    'overlay.preview': { es: 'Vista previa', en: 'Preview', fr: 'Aperçu', it: 'Anteprima', pt: 'Pré-visualização', zh: '预览', ja: 'プレビュー', ko: '미리 보기' },
    'overlay.preview_live': { es: 'datos en vivo', en: 'live data', fr: 'données en direct', it: 'dati in tempo reale', pt: 'dados em direto', zh: '实时数据', ja: 'ライブデータ', ko: '실시간 데이터' },
    'overlay.preview_sample': { es: 'datos de ejemplo (aún no llegan muestras)', en: 'sample data (no samples yet)', fr: "données d'exemple (pas encore d'échantillons)", it: 'dati di esempio (nessun campione ancora)', pt: 'dados de exemplo (ainda sem amostras)', zh: '示例数据（尚无采样）', ja: 'サンプルデータ（まだ計測値がありません）', ko: '예시 데이터 (아직 측정값 없음)' },
    'overlay.size': { es: 'Tamaño', en: 'Size', fr: 'Taille', it: 'Dimensione', pt: 'Tamanho', zh: '大小', ja: 'サイズ', ko: '크기' },
    'overlay.size_tip': { es: 'Tamaño {pct} %', en: 'Size {pct}%', fr: 'Taille {pct} %', it: 'Dimensione {pct}%', pt: 'Tamanho {pct}%', zh: '大小 {pct}%', ja: 'サイズ {pct}%', ko: '크기 {pct}%' },
    'overlay.metrics_hint': { es: 'Activa cada dato por separado. Una fila sin datos activos no se muestra; si un dato no está disponible se ve «—».', en: 'Turn each reading on or off on its own. A row with nothing turned on is hidden; a reading that is not available shows "—".', fr: "Activez chaque mesure séparément. Une ligne sans mesure active n'est pas affichée ; une mesure indisponible affiche « — ».", it: 'Attiva ogni dato separatamente. Una riga senza dati attivi non viene mostrata; un dato non disponibile mostra «—».', pt: 'Ativa cada dado em separado. Uma linha sem dados ativos não aparece; um dado indisponível mostra «—».', zh: '每项数据可单独开关。没有开启任何数据的行不显示；无法获取的数据显示“—”。', ja: '各項目を個別にオン/オフできます。オンの項目がない行は表示されません。取得できない値は「—」と表示されます。', ko: '각 항목을 따로 켜고 끌 수 있습니다. 켜진 항목이 없는 줄은 표시되지 않으며, 값을 얻을 수 없으면 "—"로 표시됩니다.' },
    'overlay.fps_logging': { es: 'Registrar FPS con MangoHud (necesario para ver los FPS)', en: 'Log FPS with MangoHud (needed to see FPS)', fr: 'Enregistrer les FPS avec MangoHud (nécessaire pour voir les FPS)', it: 'Registra gli FPS con MangoHud (necessario per vedere gli FPS)', pt: 'Registar FPS com o MangoHud (necessário para ver os FPS)', zh: '用 MangoHud 记录 FPS（显示 FPS 所必需）', ja: 'MangoHud で FPS を記録（FPS の表示に必要）', ko: 'MangoHud로 FPS 기록 (FPS 표시에 필요)' },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(STRINGS);

  const api = {
    ROWS, ROW_IDS, METRICS, DEFAULT_METRICS, DEFAULT_ORDER, SCALES, SCALE_IDS, DEFAULT_SCALE, PALETTE, DEFAULT_LIMITS,
    BATTERY_LOW, SKINS, SKIN_IDS, DEFAULT_SKIN, MANGO_KEYS, SAMPLE_STATS, STRINGS,
    normalizeMetrics, migrateShow, normalizeScale, toggleMetric, scaleOptions, scaleFactor, fmt, tempLevel, rows, luminance, contrast, composite, metricKey,
    normalizeOrder, moveRow, normalizeSkin, skinClass, skinContrast, batteryLevel, diskSum,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogOverlayMetrics = api;
})(typeof window !== 'undefined' ? window : null);
