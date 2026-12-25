// Pure logic of the ROG Monitor plasmoid (no QML or Plasma).
// main.qml and configGeneral.qml import it (`import "logic.js" as Logic`) and the test
// desktop/test/plasma-widget.test.js evaluates it in a Node vm. Only `var`/`function`
// declarations (no module.exports or `.pragma`) so it works in both places.
// Texts: the app's 8 languages; the profiles copy desktop/renderer/i18n.js (profile.*).

var LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

var STRINGS = {
  cpu: { es: 'CPU', en: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
  gpu: { es: 'GPU', en: 'GPU', fr: 'GPU', it: 'GPU', pt: 'GPU', zh: 'GPU', ja: 'GPU', ko: 'GPU' },
  temp: { es: 'Temperatura', en: 'Temperature', fr: 'Température', it: 'Temperatura', pt: 'Temperatura', zh: '温度', ja: '温度', ko: '온도' },
  usage: { es: 'Uso', en: 'Usage', fr: 'Utilisation', it: 'Utilizzo', pt: 'Uso', zh: '使用率', ja: '使用率', ko: '사용률' },
  profile: { es: 'Perfil', en: 'Profile', fr: 'Profil', it: 'Profilo', pt: 'Perfil', zh: '电源模式', ja: '電源プロファイル', ko: '전원 프로필' },
  profile_power_saver: { es: 'Silencioso', en: 'Silent', fr: 'Silencieux', it: 'Silenzioso', pt: 'Silencioso', zh: '静音', ja: '静音', ko: '저소음' },
  profile_balanced: { es: 'Balanceado', en: 'Balanced', fr: 'Équilibré', it: 'Bilanciato', pt: 'Equilibrado', zh: '均衡', ja: 'バランス', ko: '균형' },
  profile_performance: { es: 'Rendimiento', en: 'Performance', fr: 'Performance', it: 'Prestazioni', pt: 'Desempenho', zh: '性能', ja: 'パフォーマンス', ko: '고성능' },
  level_hot: { es: 'caliente', en: 'hot', fr: 'chaud', it: 'caldo', pt: 'quente', zh: '偏热', ja: '高温', ko: '뜨거움' },
  level_crit: { es: 'crítico', en: 'critical', fr: 'critique', it: 'critico', pt: 'crítico', zh: '危险', ja: '危険', ko: '위험' },
  no_data: { es: 'Sin datos', en: 'No data', fr: 'Pas de données', it: 'Nessun dato', pt: 'Sem dados', zh: '无数据', ja: 'データなし', ko: '데이터 없음' },
  backend_error: {
    es: 'No se pudo leer ROG Monitor. Revisa el comando en la configuración del widget.',
    en: 'Could not read ROG Monitor. Check the command in the widget settings.',
    fr: 'Impossible de lire ROG Monitor. Vérifiez la commande dans les réglages du widget.',
    it: 'Impossibile leggere ROG Monitor. Controlla il comando nelle impostazioni del widget.',
    pt: 'Não foi possível ler o ROG Monitor. Verifique o comando nas definições do widget.',
    zh: '无法读取 ROG Monitor。请检查小部件设置中的命令。',
    ja: 'ROG Monitor を読み取れません。ウィジェット設定のコマンドを確認してください。',
    ko: 'ROG Monitor를 읽을 수 없습니다. 위젯 설정의 명령을 확인하세요.',
  },
  stale: {
    es: 'Datos de hace {s} s', en: 'Data from {s} s ago', fr: 'Données d’il y a {s} s', it: 'Dati di {s} s fa',
    pt: 'Dados de há {s} s', zh: '{s} 秒前的数据', ja: '{s} 秒前のデータ', ko: '{s}초 전 데이터',
  },
  settings_general: { es: 'General', en: 'General', fr: 'Général', it: 'Generale', pt: 'Geral', zh: '常规', ja: '一般', ko: '일반' },
  settings_command: { es: 'Comando', en: 'Command', fr: 'Commande', it: 'Comando', pt: 'Comando', zh: '命令', ja: 'コマンド', ko: '명령' },
  settings_interval: { es: 'Intervalo (s)', en: 'Interval (s)', fr: 'Intervalle (s)', it: 'Intervallo (s)', pt: 'Intervalo (s)', zh: '间隔（秒）', ja: '間隔（秒）', ko: '간격(초)' },
  settings_hint: {
    es: 'Debe imprimir el JSON de «monitor --json-summary». Usa la ruta absoluta si ~/.local/bin no está en el PATH de Plasma.',
    en: 'Must print the JSON of “monitor --json-summary”. Use an absolute path if ~/.local/bin is not in Plasma’s PATH.',
    fr: 'Doit afficher le JSON de « monitor --json-summary ». Utilisez un chemin absolu si ~/.local/bin n’est pas dans le PATH de Plasma.',
    it: 'Deve stampare il JSON di «monitor --json-summary». Usa un percorso assoluto se ~/.local/bin non è nel PATH di Plasma.',
    pt: 'Deve imprimir o JSON de «monitor --json-summary». Use um caminho absoluto se ~/.local/bin não estiver no PATH do Plasma.',
    zh: '必须输出“monitor --json-summary”的 JSON。如果 ~/.local/bin 不在 Plasma 的 PATH 中，请使用绝对路径。',
    ja: '「monitor --json-summary」の JSON を出力する必要があります。~/.local/bin が Plasma の PATH にない場合は絶対パスを使ってください。',
    ko: '“monitor --json-summary”의 JSON을 출력해야 합니다. ~/.local/bin이 Plasma의 PATH에 없으면 절대 경로를 사용하세요.',
  },
};

// "es_CO" / "pt-BR" / "zh_CN.UTF-8" -> language from the list; anything else -> en.
function langOf(localeName) {
  var l = String(localeName || '').split(/[_.@-]/)[0].toLowerCase();
  return LANGS.indexOf(l) >= 0 ? l : 'en';
}

function tr(key, lang, vars) {
  var m = STRINGS[key];
  var s = m ? (m[lang] || m.en) : key;
  if (vars) {
    for (var k in vars) s = s.split('{' + k + '}').join(String(vars[k]));
  }
  return s;
}

function _num(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}

// stdout of `--json-summary` -> object, or null if it is not a schema 1 summary.
function parseSummary(stdout) {
  var d;
  try { d = JSON.parse(String(stdout || '').trim()); } catch (e) { return null; }
  if (!d || typeof d !== 'object' || d.schema !== 1) return null;
  if (!d.cpu || typeof d.cpu !== 'object') d.cpu = {};
  if (!d.gpu || typeof d.gpu !== 'object') d.gpu = {};
  return d;
}

// No data -> '—' (never a fake 0, same as the app).
function fmtTemp(v) {
  var n = _num(v);
  return n === null ? '—' : Math.round(n) + '°';
}

function fmtPct(v) {
  var n = _num(v);
  return n === null ? '—' : Math.round(Math.max(0, Math.min(100, n))) + '%';
}

// Backend level -> Kirigami.Theme color role. Neutral unless at a threshold:
// hot -> neutralTextColor (amber), crit -> negativeTextColor (red).
function levelRole(level) {
  if (level === 'crit') return 'negative';
  if (level === 'hot') return 'neutral';
  return 'normal';
}

// Text that goes with the color (state is never shown by color alone).
function levelText(level, lang) {
  if (level === 'crit') return tr('level_crit', lang);
  if (level === 'hot') return tr('level_hot', lang);
  return '';
}

var _RANK = { na: 0, ok: 1, hot: 2, crit: 3 };
function worstLevel(a, b) {
  return (_RANK[b] || 0) > (_RANK[a] || 0) ? b : (a || 'na');
}

function profileLabel(profile, lang) {
  if (!profile) return '—';
  var key = 'profile_' + String(profile).replace(/-/g, '_');
  return STRINGS[key] ? tr(key, lang) : String(profile);
}

// Stale data: more than 3 intervals without a good read.
function isStale(lastOkMs, nowMs, intervalSec) {
  return lastOkMs > 0 && nowMs - lastOkMs > Math.max(2, intervalSec) * 3000;
}

// One line for the compact view: "62° 51°" (CPU, GPU); GPU is left out if there is none.
function compactLine(summary) {
  if (!summary) return '—';
  var cpu = fmtTemp(summary.cpu.temp);
  return summary.gpu.temp == null ? cpu : cpu + ' ' + fmtTemp(summary.gpu.temp);
}

// Tooltip: "CPU 62° · 3% | GPU 51° · 2% | Profile PERFORMANCE".
function tooltipText(summary, lang) {
  if (!summary) return tr('no_data', lang);
  function part(key, x) {
    var extra = levelText(x.level, lang);
    return tr(key, lang) + ' ' + fmtTemp(x.temp) + ' · ' + fmtPct(x.usage) + (extra ? ' (' + extra + ')' : '');
  }
  var parts = [part('cpu', summary.cpu)];
  if (summary.gpu.temp != null || summary.gpu.usage != null) parts.push(part('gpu', summary.gpu));
  parts.push(tr('profile', lang) + ' ' + profileLabel(summary.profile, lang));
  return parts.join('\n');
}
