/* "Servers" view: the SSH fleet in the desktop app (read-only).
 * The data comes from `rog_monitor --fleet-json` (fleet-stream.js / fleet.rs), which runs only
 * while this view is open. Every value shown here was already checked on the Python side;
 * text still goes through escapeHtml. Adding servers and checking host keys stay in the
 * terminal (`monitor --fleet-add`, then `monitor --fleet` and `a`). */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    'title': ["Servidores", "Servers", "Serveurs", "Server", "Servidores", "服务器", "サーバー", "서버"],
    'summary': ["{n} servidores · {on} en línea", "{n} servers · {on} online", "{n} serveurs · {on} en ligne", "{n} server · {on} online", "{n} servidores · {on} online", "{n} 台服务器 · {on} 台在线", "{n} 台のサーバー · {on} 台オンライン", "서버 {n}대 · 온라인 {on}대"],
    'empty': ["Aún no hay servidores. Agrega uno en la terminal:", "No servers yet. Add one in the terminal:", "Aucun serveur pour l’instant. Ajoutez-en un dans le terminal :", "Ancora nessun server. Aggiungine uno nel terminale:", "Ainda não há servidores. Adicione um no terminal:", "还没有服务器。请在终端中添加：", "まだサーバーがありません。端末で追加してください：", "아직 서버가 없습니다. 터미널에서 추가하세요:"],
    'starting': ["Conectando con los servidores…", "Connecting to the servers…", "Connexion aux serveurs…", "Connessione ai server…", "A ligar aos servidores…", "正在连接服务器…", "サーバーに接続中…", "서버에 연결하는 중…"],
    'stopped': ["Las conexiones están detenidas.", "The connections are stopped.", "Les connexions sont arrêtées.", "Le connessioni sono ferme.", "As ligações estão paradas.", "连接已停止。", "接続は停止しています。", "연결이 중지되었습니다."],
    'unavailable': ["Esta versión de la app no puede abrir la vista de servidores.", "This version of the app cannot open the servers view.", "Cette version de l’app ne peut pas ouvrir la vue des serveurs.", "Questa versione dell’app non può aprire la vista dei server.", "Esta versão da app não pode abrir a vista de servidores.", "此版本的应用无法打开服务器视图。", "このバージョンのアプリではサーバー表示を開けません。", "이 버전의 앱에서는 서버 보기를 열 수 없습니다."],
    's_idle': ["en espera", "waiting", "en attente", "in attesa", "em espera", "等待中", "待機中", "대기 중"],
    's_preparing': ["preparando", "preparing", "préparation", "preparazione", "a preparar", "准备中", "準備中", "준비 중"],
    's_connecting': ["conectando", "connecting", "connexion", "connessione", "a ligar", "连接中", "接続中", "연결 중"],
    's_online': ["en línea", "online", "en ligne", "online", "online", "在线", "オンライン", "온라인"],
    's_unreachable': ["sin conexión", "unreachable", "injoignable", "non raggiungibile", "inacessível", "无法连接", "到達不能", "연결 불가"],
    's_host_key_unknown': ["huella sin revisar", "fingerprint not checked", "empreinte non vérifiée", "impronta non verificata", "impressão não verificada", "指纹未核对", "フィンガープリント未確認", "지문 미확인"],
    's_host_key_changed': ["¡IDENTIDAD CAMBIADA!", "IDENTITY CHANGED!", "IDENTITÉ CHANGÉE !", "IDENTITÀ CAMBIATA!", "IDENTIDADE ALTERADA!", "身份已更改！", "識別情報が変更されました！", "신원이 바뀌었습니다!"],
    's_auth_failed': ["llave rechazada", "key refused", "clé refusée", "chiave rifiutata", "chave recusada", "密钥被拒绝", "鍵が拒否されました", "키 거부됨"],
    's_no_python': ["no se pudo leer", "could not read it", "lecture impossible", "impossibile leggerlo", "não foi possível ler", "无法读取", "読み取れません", "읽을 수 없음"],
    's_error': ["error", "error", "erreur", "errore", "erro", "错误", "エラー", "오류"],
    'hint_key': ["Primera conexión: en la terminal abre «monitor --fleet», elige este servidor y pulsa «a» para comparar su huella.", "First connection: in the terminal run “monitor --fleet”, pick this server and press “a” to compare its fingerprint.", "Première connexion : dans le terminal lancez « monitor --fleet », choisissez ce serveur et appuyez sur « a » pour comparer son empreinte.", "Prima connessione: nel terminale avvia «monitor --fleet», scegli questo server e premi «a» per confrontare l’impronta.", "Primeira ligação: no terminal execute «monitor --fleet», escolha este servidor e prima «a» para comparar a impressão.", "首次连接：在终端运行“monitor --fleet”，选中此服务器并按“a”核对指纹。", "初回接続：端末で「monitor --fleet」を実行し、このサーバーを選んで「a」を押してフィンガープリントを照合してください。", "첫 연결: 터미널에서 “monitor --fleet”를 실행하고 이 서버를 골라 “a”를 눌러 지문을 비교하세요."],
    'hint_changed': ["La identidad del servidor cambió. No se conecta hasta que lo revises: puede ser una reinstalación o alguien en medio.", "The server’s identity changed. It will not connect until you check it: it may be a reinstall or someone in the middle.", "L’identité du serveur a changé. Pas de connexion tant que vous n’avez pas vérifié : réinstallation ou quelqu’un au milieu.", "L’identità del server è cambiata. Non si connette finché non controlli: reinstallazione o qualcuno nel mezzo.", "A identidade do servidor mudou. Não liga até verificar: pode ser uma reinstalação ou alguém no meio.", "服务器身份已更改。在你核实之前不会连接：可能是重装，也可能有人在中间拦截。", "サーバーの識別情報が変わりました。確認するまで接続しません：再インストールか中間者の可能性があります。", "서버 신원이 바뀌었습니다. 확인할 때까지 연결하지 않습니다: 재설치이거나 중간에 누군가 있을 수 있습니다."],
    'hint_auth': ["Solo llaves SSH: copia tu llave pública al servidor (ssh-copy-id).", "SSH keys only: copy your public key to the server (ssh-copy-id).", "Clés SSH uniquement : copiez votre clé publique sur le serveur (ssh-copy-id).", "Solo chiavi SSH: copia la tua chiave pubblica sul server (ssh-copy-id).", "Só chaves SSH: copie a sua chave pública para o servidor (ssh-copy-id).", "仅支持 SSH 密钥：把公钥复制到服务器（ssh-copy-id）。", "SSH 鍵のみ：公開鍵をサーバーにコピーしてください（ssh-copy-id）。", "SSH 키만 사용: 공개 키를 서버에 복사하세요(ssh-copy-id)."],
    'basic': ["modo básico (sin Python)", "basic mode (no Python)", "mode simple (sans Python)", "modalità base (senza Python)", "modo básico (sem Python)", "基础模式（无 Python）", "基本モード（Python なし）", "기본 모드 (Python 없음)"],
    'alarms': ["Alarmas", "Alarms", "Alarmes", "Allarmi", "Alarmes", "警报", "アラーム", "알람"],
    'silenced': ["silenciado hasta las {t}", "silenced until {t}", "silencieux jusqu’à {t}", "silenziato fino alle {t}", "silenciado até às {t}", "静音至 {t}", "{t} まで消音", "{t}까지 무음"],
    'retry': ["Reintentar", "Retry", "Réessayer", "Riprova", "Tentar de novo", "重试", "再試行", "다시 시도"],
    'silence': ["Silenciar", "Silence", "Silence", "Silenzia", "Silenciar", "静音", "消音", "무음"],
    'disks': ["Discos", "Disks", "Disques", "Dischi", "Discos", "磁盘", "ディスク", "디스크"],
    'procs': ["Procesos", "Processes", "Processus", "Processi", "Processos", "进程", "プロセス", "프로세스"],
    'temp': ["Temp", "Temp", "Temp", "Temp", "Temp", "温度", "温度", "온도"],
    'load': ["Carga", "Load", "Charge", "Carico", "Carga", "负载", "負荷", "부하"],
    'disk': ["Disco", "Disk", "Disque", "Disco", "Disco", "磁盘", "ディスク", "디스크"],
    'uptime': ["encendido {h} h", "up {h} h", "allumé {h} h", "acceso da {h} h", "ligado {h} h", "已运行 {h} 小时", "稼働 {h} 時間", "가동 {h}시간"],
    'note': ["Solo lectura y solo llaves SSH. Las conexiones se cierran al cerrar esta ventana.", "Read-only, SSH keys only. The connections close when you close this window.", "Lecture seule, clés SSH uniquement. Les connexions se ferment avec cette fenêtre.", "Sola lettura, solo chiavi SSH. Le connessioni si chiudono con questa finestra.", "Só leitura, só chaves SSH. As ligações fecham ao fechar esta janela.", "只读，仅 SSH 密钥。关闭此窗口即断开连接。", "読み取り専用、SSH 鍵のみ。このウィンドウを閉じると接続も閉じます。", "읽기 전용, SSH 키만 사용. 이 창을 닫으면 연결도 닫힙니다."],
    'close': ["Cerrar", "Close", "Fermer", "Chiudi", "Fechar", "关闭", "閉じる", "닫기"],
    'tip': ["Vigila tus servidores por SSH: CPU, RAM, discos, temperatura, procesos y alarmas", "Watch your servers over SSH: CPU, RAM, disks, temperature, processes and alarms", "Surveillez vos serveurs par SSH : CPU, RAM, disques, température, processus et alarmes", "Controlla i tuoi server via SSH: CPU, RAM, dischi, temperatura, processi e allarmi", "Vigie os seus servidores por SSH: CPU, RAM, discos, temperatura, processos e alarmes", "通过 SSH 监控服务器：CPU、内存、磁盘、温度、进程和警报", "SSH でサーバーを監視：CPU、RAM、ディスク、温度、プロセス、アラーム", "SSH로 서버 모니터링: CPU, RAM, 디스크, 온도, 프로세스, 알람"],
  };
  const OTHER = {
    'topbar.servers': ["SERVIDORES", "SERVERS", "SERVEURS", "SERVER", "SERVIDORES", "服务器", "サーバー", "서버"],
  };
  const TEXT = Object.fromEntries([
    ...Object.entries(WORDS).map(([key, values]) => ['fleet.' + key, values]),
    ...Object.entries(OTHER),
  ].map(([key, values]) => [key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));
  const STATES = ['idle', 'preparing', 'connecting', 'online', 'unreachable', 'host_key_unknown',
    'host_key_changed', 'auth_failed', 'no_python', 'error'];
  const RETRYABLE = new Set(['unreachable', 'auth_failed', 'no_python', 'error', 'host_key_unknown']);

  function text(key, translate, vars) {
    const value = typeof translate === 'function' ? translate(key, vars) : null;
    return (value && value !== key ? value : (TEXT[key] ? TEXT[key].en : key))
      .replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
  }
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v) => (typeof v === 'string' ? v : '');

  /** Level of a value against its alarm threshold (null = off). */
  function level(value, limit) {
    if (value === null) return 'none';
    if (typeof limit !== 'number') return 'ok';
    if (value >= limit) return 'crit';
    if (value >= limit - 10) return 'hot';
    return 'ok';
  }

  function clock(epoch) {
    const d = new Date(epoch * 1000);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  /** One frame -> cards ready to paint (no HTML). */
  function viewModel(frame, translate = root && root.t) {
    const servers = Array.isArray(frame?.servers) ? frame.servers : [];
    const cards = servers.filter((s) => s && typeof s === 'object' && typeof s.alias === 'string').map((s) => {
      const state = STATES.includes(s.state) ? s.state : 'error';
      const card = s.card && typeof s.card === 'object' ? s.card : {};
      const limits = s.limits && typeof s.limits === 'object' ? s.limits : {};
      const metric = (key, label, unit, digits = 0) => {
        const v = num(card[key]);
        return { key, label, value: v === null ? '--' : v.toFixed(digits) + unit,
          pct: ['cpu', 'ram', 'disk'].includes(key) && v !== null ? Math.max(0, Math.min(100, v)) : null,
          level: level(v, limits[key]) };
      };
      const hint = state === 'host_key_unknown' ? 'fleet.hint_key'
        : state === 'host_key_changed' ? 'fleet.hint_changed' : state === 'auth_failed' ? 'fleet.hint_auth' : null;
      const alarms = Array.isArray(s.alarms) ? s.alarms.filter((a) => typeof a === 'string') : [];
      const until = num(s.silenced_until);
      return {
        alias: s.alias, host: str(s.host), state, stateText: text('fleet.s_' + state, translate),
        online: state === 'online', basic: s.mode === 'basic',
        model: str(card.model),
        metrics: [metric('cpu', 'CPU', '%', 1), metric('ram', 'RAM', '%', 1), metric('disk', text('fleet.disk', translate), '%'),
          metric('temp', text('fleet.temp', translate), '°C'), metric('load', text('fleet.load', translate), '', 2)],
        uptime: num(card.uptime_h) === null ? '' : text('fleet.uptime', translate, { h: num(card.uptime_h).toFixed(1) }),
        alarms, silenced: until ? text('fleet.silenced', translate, { t: clock(until) }) : '',
        hint: hint ? text(hint, translate) : '', canRetry: RETRYABLE.has(state),
        disks: (Array.isArray(s.disks) ? s.disks : []).filter((d) => d && typeof d === 'object').map((d) => ({
          mount: str(d.mount) || '?', percent: num(d.percent), used: num(d.used_gb), total: num(d.total_gb), temp: num(d.temp) })),
        procs: (Array.isArray(s.procs) ? s.procs : []).filter((p) => p && typeof p === 'object').map((p) => ({
          pid: num(p.pid), name: str(p.name) || '?', cpu: num(p.cpu), mem: num(p.mem_mb) })),
      };
    });
    const on = cards.filter((c) => c.online).length;
    return { cards, summary: text('fleet.summary', translate, { n: cards.length, on }), alarmCount: cards.reduce((n, c) => n + c.alarms.length, 0) };
  }

  /** HTML of the grid; `selected` opens that server's disks and processes. */
  function render(frame, translate = root && root.t, selected = null) {
    const esc = (root && root.RogUiUtils ? root.RogUiUtils : require('./ui-utils.js')).escapeHtml;
    const view = viewModel(frame, translate);
    if (!view.cards.length) {
      return `<p class="fleet-empty">${esc(text('fleet.empty', translate))}</p>` +
        '<pre class="fleet-cmd"><code>monitor --fleet-add NAME user@host\nmonitor --fleet</code></pre>';
    }
    const bar = (m) => m.pct === null ? '' : `<span class="fleet-bar"><span class="lvl-${m.level}" style="width:${m.pct}%"></span></span>`;
    let html = '<div class="fleet-grid">';
    for (const c of view.cards) {
      const open = c.alias === selected;
      html += `<article class="fleet-card state-${esc(c.state)}${c.alarms.length ? ' has-alarm' : ''}${open ? ' open' : ''}" data-alias="${esc(c.alias)}" tabindex="0" role="button" aria-expanded="${open}">` +
        `<header><strong>${esc(c.alias)}</strong><span class="fleet-state">${esc(c.stateText)}</span></header>` +
        `<small class="fleet-host">${esc(c.host)}${c.model ? ' · ' + esc(c.model) : ''}</small>`;
      if (c.online) {
        html += '<dl class="fleet-metrics">' + c.metrics.map((m) =>
          `<div class="lvl-${m.level}"><dt>${esc(m.label)}</dt><dd>${esc(m.value)}${bar(m)}</dd></div>`).join('') + '</dl>';
        if (c.uptime || c.basic) html += `<small class="fleet-meta">${esc([c.uptime, c.basic ? text('fleet.basic', translate) : ''].filter(Boolean).join(' · '))}</small>`;
      }
      if (c.hint) html += `<p class="fleet-hint">${esc(c.hint)}</p>`;
      if (c.alarms.length) html += `<p class="fleet-alarm">⚠ ${esc(text('fleet.alarms', translate))}: ${esc(c.alarms.join(' · '))}</p>`;
      if (c.silenced) html += `<small class="fleet-meta">${esc(c.silenced)}</small>`;
      html += '<div class="fleet-actions">' +
        (c.canRetry ? `<button class="ghost" type="button" data-cmd="retry" data-alias="${esc(c.alias)}">${esc(text('fleet.retry', translate))}</button>` : '') +
        `<button class="ghost" type="button" data-cmd="silence" data-alias="${esc(c.alias)}">${esc(text('fleet.silence', translate))}</button></div>`;
      if (open && c.online) {
        html += `<h4>${esc(text('fleet.disks', translate))}</h4><table class="fleet-table"><tbody>` +
          c.disks.map((d) => `<tr><td>${esc(d.mount)}</td><td class="num lvl-${level(d.percent, 90)}">${d.percent === null ? '--' : d.percent.toFixed(0) + '%'}</td>` +
            `<td class="num">${d.used === null || d.total === null ? '' : `${d.used.toFixed(0)}/${d.total.toFixed(0)} GB`}</td>` +
            `<td class="num">${d.temp === null ? '' : d.temp.toFixed(0) + '°C'}</td></tr>`).join('') + '</tbody></table>' +
          `<h4>${esc(text('fleet.procs', translate))}</h4><table class="fleet-table"><tbody>` +
          c.procs.map((p) => `<tr><td class="num">${p.pid === null ? '' : p.pid}</td><td>${esc(p.name)}</td>` +
            `<td class="num">${p.cpu === null ? '' : p.cpu.toFixed(1) + '%'}</td><td class="num">${p.mem === null ? '' : p.mem.toFixed(0) + ' MB'}</td></tr>`).join('') +
          '</tbody></table>';
      }
      html += '</article>';
    }
    return html + '</div>';
  }

  let modal = null, latest = null, selected = null, returnFocus = null, initialized = false, offUpdate = null, offState = null;
  function status(key) { if (modal) modal.querySelector('#fleet-status').textContent = key ? text(key, root.t) : ''; }
  function refresh() {
    if (!modal) return;
    modal.querySelector('#fleet-title').textContent = text('fleet.title', root.t);
    modal.querySelector('#fleet-close').textContent = text('fleet.close', root.t);
    modal.querySelector('#fleet-note').textContent = text('fleet.note', root.t);
    modal.querySelector('#fleet-sub').textContent = latest ? viewModel(latest, root.t).summary : '';
    modal.querySelector('#fleet-body').innerHTML = latest ? render(latest, root.t, selected) : '';
  }
  function onBodyClick(event) {
    const button = event.target?.closest?.('[data-cmd]');
    if (button) {
      event.stopPropagation();
      if (typeof root.rog?.fleetCommand === 'function') root.rog.fleetCommand(button.dataset.cmd, button.dataset.alias);
      return;
    }
    const card = event.target?.closest?.('.fleet-card');
    if (!card) return;
    selected = selected === card.dataset.alias ? null : card.dataset.alias;
    refresh();
  }
  function build() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'fleet-modal'; modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'fleet-title');
    modal.innerHTML = '<div class="modal-card fleet-modal-card"><h3 id="fleet-title"></h3><p class="sub" id="fleet-sub"></p>' +
      '<p id="fleet-status" role="status" aria-live="polite"></p><div id="fleet-body"></div>' +
      '<p class="fleet-note" id="fleet-note"></p><button class="ghost modal-close" type="button" id="fleet-close"></button></div>';
    document.body.appendChild(modal);
    modal.querySelector('#fleet-close').addEventListener('click', close);
    modal.querySelector('#fleet-body').addEventListener('click', onBodyClick);
    modal.querySelector('#fleet-body').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target?.classList?.contains('fleet-card')) { e.preventDefault(); onBodyClick(e); }
    });
    modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  }
  function init() {
    if (initialized || !root || typeof document === 'undefined') return;
    initialized = true;
    if (typeof root.i18n?.onChange === 'function') root.i18n.onChange(refresh);
    document.addEventListener('keydown', (event) => {
      if (modal && !modal.classList.contains('hidden') && event.key === 'Escape') close();
    });
  }
  function open(trigger) {
    init(); build();
    if (modal.classList.contains('hidden')) returnFocus = trigger || document.activeElement;
    modal.classList.remove('hidden'); refresh(); modal.querySelector('#fleet-close').focus();
    const rog = root.rog;
    if (typeof rog?.fleetStart !== 'function') { status('fleet.unavailable'); return Promise.resolve(); }
    if (!offUpdate) offUpdate = rog.onFleetUpdate((frame) => { latest = frame; status(null); refresh(); });
    if (!offState) offState = rog.onFleetState((s) => { if (s && s.running === false && modal && !modal.classList.contains('hidden')) status('fleet.stopped'); });
    if (!latest) status('fleet.starting');
    return rog.fleetStart().catch(() => status('fleet.stopped'));
  }
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (typeof root.rog?.fleetStop === 'function') root.rog.fleetStop().catch(() => {});
    if (typeof offUpdate === 'function') offUpdate();
    offUpdate = null;
    if (typeof offState === 'function') offState();
    offState = null;
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  if (root && typeof root.i18n?.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, level, init, open, close, TEXT, STATES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogFleet = api;
})(typeof window !== 'undefined' ? window : null);
