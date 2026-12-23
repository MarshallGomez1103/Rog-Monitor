/* "Servers" page: the SSH fleet in the desktop app (read-only).
 * The data comes from `rog_monitor --fleet-json` (fleet-stream.js / fleet.rs), which runs only
 * while the page is on screen. Every value shown here was already checked on the Python side;
 * text still goes through escapeHtml. Adding is done from the page (v25-page-servers.js);
 * checking a new host key stays in the terminal (`monitor --fleet`, then `a`). */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    'summary': ["{n} servidores · {on} en línea", "{n} servers · {on} online", "{n} serveurs · {on} en ligne", "{n} server · {on} online", "{n} servidores · {on} online", "{n} 台服务器 · {on} 台在线", "{n} 台のサーバー · {on} 台オンライン", "서버 {n}대 · 온라인 {on}대"],
    'empty': ["Aún no hay servidores. Usa «Añadir servidor» para agregar el primero.", "No servers yet. Use “Add server” to add the first one.", "Aucun serveur pour l’instant. Utilisez « Ajouter un serveur » pour ajouter le premier.", "Ancora nessun server. Usa «Aggiungi server» per aggiungere il primo.", "Ainda não há servidores. Use «Adicionar servidor» para adicionar o primeiro.", "还没有服务器。请用“添加服务器”添加第一台。", "まだサーバーがありません。「サーバーを追加」で最初の 1 台を追加してください。", "아직 서버가 없습니다. “서버 추가”로 첫 서버를 추가하세요."],
    'starting': ["Conectando con los servidores…", "Connecting to the servers…", "Connexion aux serveurs…", "Connessione ai server…", "A ligar aos servidores…", "正在连接服务器…", "サーバーに接続中…", "서버에 연결하는 중…"],
    'err_start': ["No se pudieron iniciar las conexiones. No hay ningún servidor conectado. Inténtalo de nuevo en unos segundos.", "The connections could not be started. No server is connected. Try again in a few seconds.", "Impossible de démarrer les connexions. Aucun serveur n’est connecté. Réessayez dans quelques secondes.", "Impossibile avviare le connessioni. Nessun server è connesso. Riprova tra qualche secondo.", "Não foi possível iniciar as ligações. Nenhum servidor está ligado. Tente novamente daqui a alguns segundos.", "无法建立连接。当前没有已连接的服务器。请几秒后重试。", "接続を開始できませんでした。どのサーバーにも接続していません。数秒後にもう一度お試しください。", "연결을 시작하지 못했습니다. 연결된 서버가 없습니다. 잠시 후 다시 시도하세요."],
    'err_silent': ["No ha llegado ninguna respuesta en 10 segundos. Todavía no hay datos de los servidores. Inténtalo de nuevo.", "No answer after 10 seconds. There is no server data yet. Try again.", "Aucune réponse après 10 secondes. Pas encore de données des serveurs. Réessayez.", "Nessuna risposta dopo 10 secondi. Ancora nessun dato dai server. Riprova.", "Sem resposta ao fim de 10 segundos. Ainda não há dados dos servidores. Tente novamente.", "10 秒内没有收到回应。暂时没有服务器数据。请重试。", "10 秒経っても応答がありません。サーバーのデータはまだありません。もう一度お試しください。", "10초 동안 응답이 없습니다. 아직 서버 데이터가 없습니다. 다시 시도하세요."],
    'err_stopped': ["Las conexiones se detuvieron. Ahora no hay ningún servidor conectado. Inténtalo de nuevo.", "The connections stopped. No server is connected now. Try again.", "Les connexions se sont arrêtées. Aucun serveur n’est connecté pour le moment. Réessayez.", "Le connessioni si sono interrotte. Ora nessun server è connesso. Riprova.", "As ligações pararam. Neste momento nenhum servidor está ligado. Tente novamente.", "连接已停止。当前没有已连接的服务器。请重试。", "接続が停止しました。現在どのサーバーにも接続していません。もう一度お試しください。", "연결이 중지되었습니다. 지금은 연결된 서버가 없습니다. 다시 시도하세요."],
    'err_command': ["La orden no llegó al servidor. No ha cambiado nada. Inténtalo de nuevo.", "The request did not reach the server. Nothing changed. Try again.", "La demande n’a pas atteint le serveur. Rien n’a changé. Réessayez.", "La richiesta non ha raggiunto il server. Non è cambiato nulla. Riprova.", "O pedido não chegou ao servidor. Nada mudou. Tente novamente.", "请求没有送达服务器。未做任何更改。请重试。", "要求はサーバーに届きませんでした。何も変わっていません。もう一度お試しください。", "요청이 서버에 전달되지 않았습니다. 바뀐 것은 없습니다. 다시 시도하세요."],
    'again': ["Reintentar", "Try again", "Réessayer", "Riprova", "Tentar novamente", "重试", "再試行", "다시 시도"],
    'unavailable': ["Esta versión de la app no puede abrir la vista de servidores. Actualiza la app para usarla.", "This version of the app cannot open the servers view. Update the app to use it.", "Cette version de l’app ne peut pas ouvrir la vue des serveurs. Mettez l’app à jour pour l’utiliser.", "Questa versione dell’app non può aprire la vista dei server. Aggiorna l’app per usarla.", "Esta versão da app não pode abrir a vista de servidores. Atualize a app para usar.", "此版本的应用无法打开服务器视图。请更新应用后使用。", "このバージョンのアプリではサーバー表示を開けません。アプリを更新してご利用ください。", "이 버전의 앱에서는 서버 보기를 열 수 없습니다. 사용하려면 앱을 업데이트하세요."],
    's_idle': ["En espera", "Waiting", "En attente", "In attesa", "Em espera", "等待中", "待機中", "대기 중"],
    's_preparing': ["Preparando", "Preparing", "Préparation", "Preparazione", "A preparar", "准备中", "準備中", "준비 중"],
    's_connecting': ["Conectando", "Connecting", "Connexion", "Connessione", "A ligar", "连接中", "接続中", "연결 중"],
    's_online': ["En línea", "Online", "En ligne", "Online", "Online", "在线", "オンライン", "온라인"],
    's_unreachable': ["Sin conexión", "Unreachable", "Injoignable", "Non raggiungibile", "Inacessível", "无法连接", "到達不能", "연결 불가"],
    's_host_key_unknown': ["Huella sin revisar", "Fingerprint not checked", "Empreinte non vérifiée", "Impronta non verificata", "Impressão não verificada", "指纹未核对", "フィンガープリント未確認", "지문 미확인"],
    's_host_key_changed': ["¡Identidad cambiada!", "Identity changed!", "Identité changée !", "Identità cambiata!", "Identidade alterada!", "身份已更改！", "識別情報が変更されました！", "신원이 바뀌었습니다!"],
    's_auth_failed': ["Llave rechazada", "Key refused", "Clé refusée", "Chiave rifiutata", "Chave recusada", "密钥被拒绝", "鍵が拒否されました", "키 거부됨"],
    's_no_python': ["No se pudo leer", "Could not read it", "Lecture impossible", "Impossibile leggerlo", "Não foi possível ler", "无法读取", "読み取れません", "읽을 수 없음"],
    's_error': ["Error", "Error", "Erreur", "Errore", "Erro", "错误", "エラー", "오류"],
    'hint_key': ["Primera conexión: en la terminal abre «monitor --fleet», elige este servidor y pulsa «a» para comparar su huella.", "First connection: in the terminal run “monitor --fleet”, pick this server and press “a” to compare its fingerprint.", "Première connexion : dans le terminal lancez « monitor --fleet », choisissez ce serveur et appuyez sur « a » pour comparer son empreinte.", "Prima connessione: nel terminale avvia «monitor --fleet», scegli questo server e premi «a» per confrontare l’impronta.", "Primeira ligação: no terminal execute «monitor --fleet», escolha este servidor e prima «a» para comparar a impressão.", "首次连接：在终端运行“monitor --fleet”，选中此服务器并按“a”核对指纹。", "初回接続：端末で「monitor --fleet」を実行し、このサーバーを選んで「a」を押してフィンガープリントを照合してください。", "첫 연결: 터미널에서 “monitor --fleet”를 실행하고 이 서버를 골라 “a”를 눌러 지문을 비교하세요."],
    'hint_changed': ["La identidad del servidor cambió. No se conecta hasta que lo revises: puede ser una reinstalación o alguien en medio.", "The server’s identity changed. It will not connect until you check it: it may be a reinstall or someone in the middle.", "L’identité du serveur a changé. Pas de connexion tant que vous n’avez pas vérifié : réinstallation ou quelqu’un au milieu.", "L’identità del server è cambiata. Non si connette finché non controlli: reinstallazione o qualcuno nel mezzo.", "A identidade do servidor mudou. Não liga até verificar: pode ser uma reinstalação ou alguém no meio.", "服务器身份已更改。在你核实之前不会连接：可能是重装，也可能有人在中间拦截。", "サーバーの識別情報が変わりました。確認するまで接続しません：再インストールか中間者の可能性があります。", "서버 신원이 바뀌었습니다. 확인할 때까지 연결하지 않습니다: 재설치이거나 중간에 누군가 있을 수 있습니다."],
    'hint_auth': ["Solo llaves SSH: copia tu llave pública al servidor (ssh-copy-id).", "SSH keys only: copy your public key to the server (ssh-copy-id).", "Clés SSH uniquement : copiez votre clé publique sur le serveur (ssh-copy-id).", "Solo chiavi SSH: copia la tua chiave pubblica sul server (ssh-copy-id).", "Só chaves SSH: copie a sua chave pública para o servidor (ssh-copy-id).", "仅支持 SSH 密钥：把公钥复制到服务器（ssh-copy-id）。", "SSH 鍵のみ：公開鍵をサーバーにコピーしてください（ssh-copy-id）。", "SSH 키만 사용: 공개 키를 서버에 복사하세요(ssh-copy-id)."],
    'basic': ["modo básico (sin Python)", "basic mode (no Python)", "mode simple (sans Python)", "modalità base (senza Python)", "modo básico (sem Python)", "基础模式（无 Python）", "基本モード（Python なし）", "기본 모드 (Python 없음)"],
    's_alert': ["Alerta", "Alert", "Alerte", "Allarme", "Alerta", "告警", "警告", "경고"],
    'add': ["Añadir servidor", "Add server", "Ajouter un serveur", "Aggiungi server", "Adicionar servidor", "添加服务器", "サーバーを追加", "서버 추가"],
    'f_alias': ["Nombre", "Name", "Nom", "Nome", "Nome", "名称", "名前", "이름"],
    'f_target': ["Usuario@equipo", "User@computer", "Utilisateur@ordinateur", "Utente@computer", "Utilizador@computador", "用户@计算机", "ユーザー@コンピューター", "사용자@컴퓨터"],
    'f_port': ["Puerto", "Port", "Port", "Porta", "Porta", "端口", "ポート", "포트"],
    'f_identity': ["Archivo de llave (opcional)", "Key file (optional)", "Fichier de clé (facultatif)", "File della chiave (facoltativo)", "Ficheiro da chave (opcional)", "密钥文件（可选）", "鍵ファイル（任意）", "키 파일(선택)"],
    'cancel': ["Cancelar", "Cancel", "Annuler", "Annulla", "Cancelar", "取消", "キャンセル", "취소"],
    'confirm': ["Añadir", "Add", "Ajouter", "Aggiungi", "Adicionar", "添加", "追加", "추가"],
    'adding': ["Añadiendo…", "Adding…", "Ajout…", "Aggiunta…", "A adicionar…", "正在添加…", "追加中…", "추가하는 중…"],
    'add_need': ["Escribe un nombre y el usuario@equipo.", "Write a name and the user@computer.", "Indiquez un nom et l’utilisateur@ordinateur.", "Scrivi un nome e l’utente@computer.", "Escreva um nome e o utilizador@computador.", "请填写名称和“用户@计算机”。", "名前と「ユーザー@コンピューター」を入力してください。", "이름과 사용자@컴퓨터를 입력하세요."],
    'add_err': ["El servidor no se añadió y no ha cambiado nada. Revisa que el nombre no esté en uso y que usuario@equipo, el puerto y el archivo de llave estén bien escritos. Si todo está bien, el archivo con tu lista de servidores puede estar dañado.", "The server was not added and nothing changed. Check that the name is not already used, and that user@computer, the port and the key file are written correctly. If all of that is right, the file with your server list may be damaged.", "Le serveur n’a pas été ajouté et rien n’a changé. Vérifiez que le nom n’est pas déjà pris et que utilisateur@ordinateur, le port et le fichier de clé sont bien écrits. Si tout est correct, le fichier de votre liste de serveurs est peut-être endommagé.", "Il server non è stato aggiunto e non è cambiato nulla. Controlla che il nome non sia già usato e che utente@computer, la porta e il file della chiave siano scritti bene. Se è tutto giusto, il file con l’elenco dei server potrebbe essere danneggiato.", "O servidor não foi adicionado e nada mudou. Verifique se o nome não está em uso e se utilizador@computador, a porta e o ficheiro da chave estão corretos. Se estiver tudo certo, o ficheiro com a sua lista de servidores pode estar danificado.", "未添加服务器，未做任何更改。请确认名称未被使用，并检查“用户@计算机”、端口和密钥文件是否填写正确。如果这些都正确，则保存服务器列表的文件可能已损坏。", "サーバーは追加されず、何も変わっていません。名前が使用済みでないこと、「ユーザー@コンピューター」、ポート、鍵ファイルが正しいことを確認してください。すべて正しい場合は、サーバー一覧のファイルが壊れている可能性があります。", "서버가 추가되지 않았고 바뀐 것은 없습니다. 이름이 이미 사용 중인지, 사용자@컴퓨터, 포트, 키 파일이 올바른지 확인하세요. 모두 올바르다면 서버 목록 파일이 손상되었을 수 있습니다."],
    'added': ["Se añadió {name}. Siguiente paso: comparar su huella. En la terminal abre «monitor --fleet», elige este servidor y pulsa «a».", "{name} was added. Next step: check its fingerprint. In the terminal run “monitor --fleet”, pick this server and press “a”.", "{name} a été ajouté. Étape suivante : vérifier son empreinte. Dans le terminal lancez « monitor --fleet », choisissez ce serveur et appuyez sur « a ».", "{name} è stato aggiunto. Prossimo passo: controllare l’impronta. Nel terminale avvia «monitor --fleet», scegli questo server e premi «a».", "{name} foi adicionado. Passo seguinte: comparar a impressão. No terminal execute «monitor --fleet», escolha este servidor e prima «a».", "已添加 {name}。下一步：核对指纹。在终端运行“monitor --fleet”，选中此服务器并按“a”。", "{name} を追加しました。次に、フィンガープリントを照合してください。端末で「monitor --fleet」を実行し、このサーバーを選んで「a」を押します。", "{name}을(를) 추가했습니다. 다음 단계: 지문을 확인하세요. 터미널에서 “monitor --fleet”를 실행하고 이 서버를 골라 “a”를 누르세요."],
    'alarms': ["Alarmas", "Alarms", "Alarmes", "Allarmi", "Alarmes", "警报", "アラーム", "알람"],
    'silenced': ["silenciado hasta las {t}", "silenced until {t}", "silencieux jusqu’à {t}", "silenziato fino alle {t}", "silenciado até às {t}", "静音至 {t}", "{t} まで消音", "{t}까지 무음"],
    'silence': ["Silenciar", "Silence", "Silence", "Silenzia", "Silenciar", "静音", "消音", "무음"],
    'disks': ["Discos", "Disks", "Disques", "Dischi", "Discos", "磁盘", "ディスク", "디스크"],
    'procs': ["Procesos", "Processes", "Processus", "Processi", "Processos", "进程", "プロセス", "프로세스"],
    'temp': ["Temp", "Temp", "Temp", "Temp", "Temp", "温度", "温度", "온도"],
    'load': ["Carga", "Load", "Charge", "Carico", "Carga", "负载", "負荷", "부하"],
    'disk': ["Disco", "Disk", "Disque", "Disco", "Disco", "磁盘", "ディスク", "디스크"],
    'uptime': ["encendido {h} h", "up {h} h", "allumé {h} h", "acceso da {h} h", "ligado {h} h", "已运行 {h} 小时", "稼働 {h} 時間", "가동 {h}시간"],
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
        return { key, label, value: v === null ? '—' : v.toFixed(digits) + unit,
          pct: ['cpu', 'ram', 'disk'].includes(key) && v !== null ? Math.max(0, Math.min(100, v)) : null,
          level: level(v, limits[key]) };
      };
      const hint = state === 'host_key_unknown' ? 'fleet.hint_key'
        : state === 'host_key_changed' ? 'fleet.hint_changed' : state === 'auth_failed' ? 'fleet.hint_auth' : null;
      const alarms = Array.isArray(s.alarms) ? s.alarms.filter((a) => typeof a === 'string') : [];
      const until = num(s.silenced_until);
      return {
        alias: s.alias, host: str(s.host), state,
        stateText: text(state === 'online' && alarms.length ? 'fleet.s_alert' : 'fleet.s_' + state, translate),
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
      return `<div class="v25-card"><p class="fleet-empty">${esc(text('fleet.empty', translate))}</p></div>`;
    }
    const bar = (m, kind) => `<span class="fleet-bar ${kind}">${m.pct === null ? '' : `<span class="lvl-${m.level}" style="width:${m.pct}%"></span>`}</span>`;
    // CPU and RAM are on every card; a server that is not online has no reading to show
    const load = (c, m) => {
      const read = c.online && m.pct !== null ? m : { pct: null };
      return `<span class="fleet-load">${m.label} ${read.pct === null ? '—' : Math.round(read.pct) + ' %'}</span>${bar(read, m.key)}`;
    };
    let html = '<div class="fleet-grid">';
    for (const c of view.cards) {
      const open = c.alias === selected;
      html += `<article class="v25-card fleet-card state-${esc(c.state)}${c.alarms.length ? ' has-alarm' : ''}${open ? ' open' : ''}" data-alias="${esc(c.alias)}" tabindex="0" role="button" aria-expanded="${open}">` +
        `<header><strong class="v25-ch">${esc(c.alias)}</strong><span class="fleet-state">${esc(c.stateText)}</span></header>` +
        load(c, c.metrics[0]) + load(c, c.metrics[1]);
      // everything else waits for the card to be opened
      if (!open) { html += '</article>'; continue; }
      html += `<small class="fleet-host">${esc(c.host)}${c.model ? ' · ' + esc(c.model) : ''}</small>`;
      if (c.online) {
        html += '<dl class="fleet-metrics">' + c.metrics.slice(2).map((m) =>
          `<div class="lvl-${m.level}"><dt>${esc(m.label)}</dt><dd>${esc(m.value.replace(/(?<=\d)(?=[%°])/, ' '))}${m.pct === null ? '' : bar(m, m.key)}</dd></div>`).join('') + '</dl>';
        if (c.uptime || c.basic) html += `<small class="fleet-meta">${esc([c.uptime, c.basic ? text('fleet.basic', translate) : ''].filter(Boolean).join(' · '))}</small>`;
      }
      if (c.hint) html += `<p class="fleet-hint">${esc(c.hint).replace('monitor --fleet', '<code>monitor --fleet</code>')}</p>`;
      if (c.alarms.length) html += `<p class="fleet-alarm">⚠ ${esc(text('fleet.alarms', translate))}: ${esc(c.alarms.join(' · '))}</p>`;
      if (c.silenced) html += `<small class="fleet-meta">${esc(c.silenced)}</small>`;
      html += '<div class="fleet-actions">' +
        (c.canRetry ? `<button class="v25-btn" type="button" data-cmd="retry" data-alias="${esc(c.alias)}">${esc(text('fleet.again', translate))}</button>` : '') +
        `<button class="v25-btn" type="button" data-cmd="silence" data-alias="${esc(c.alias)}">${esc(text('fleet.silence', translate))}</button></div>`;
      // a heading with an empty table says nothing: no rows, no heading
      if (c.online && c.disks.length) {
        html += `<h3>${esc(text('fleet.disks', translate))}</h3><table class="fleet-table"><tbody>` +
          c.disks.map((d) => `<tr><td>${esc(d.mount)}</td><td class="num lvl-${level(d.percent, 90)}">${d.percent === null ? '—' : d.percent.toFixed(0) + ' %'}</td>` +
            `<td class="num">${d.used === null || d.total === null ? '' : `${d.used.toFixed(0)}/${d.total.toFixed(0)} GB`}</td>` +
            `<td class="num">${d.temp === null ? '' : d.temp.toFixed(0) + ' °C'}</td></tr>`).join('') + '</tbody></table>';
      }
      if (c.online && c.procs.length) {
        html += `<h3>${esc(text('fleet.procs', translate))}</h3><table class="fleet-table"><tbody>` +
          c.procs.map((p) => `<tr><td class="num">${p.pid === null ? '' : p.pid}</td><td>${esc(p.name)}</td>` +
            `<td class="num">${p.cpu === null ? '' : p.cpu.toFixed(1) + ' %'}</td><td class="num">${p.mem === null ? '' : p.mem.toFixed(0) + ' MB'}</td></tr>`).join('') +
          '</tbody></table>';
      }
      html += '</article>';
    }
    return html + '</div>';
  }

  const SILENCE_MS = 10000;
  let view = null, active = false, latest = null, selected = null, failure = null, commandFailed = false;
  let newcomer = null; // the name just added: its fingerprint still has to be checked
  let attempt = 0, deadline = null, subs = null, html = '', initialized = false;

  const quiet = (call) => { try { Promise.resolve(call()).catch(() => {}); } catch (_) { /* already gone */ } };
  const stop = () => { if (typeof root.rog?.fleetStop === 'function') quiet(() => root.rog.fleetStop()); };

  function paint() {
    if (!active) return;
    const at = view.host.contains(view.doc.activeElement) ? view.doc.activeElement : null;
    draw();
    // what had the focus may be gone or hidden now: it stays on the page
    if (!at || (at.isConnected && !(view.message.hidden && view.message.contains(at)))
      || view.body.contains(view.doc.activeElement)) return;
    const next = view.again.hidden ? view.body.querySelector('.fleet-card') || view.body : view.again;
    next.focus({ preventScroll: true });
  }
  function draw() {
    const model = latest ? viewModel(latest, root.t) : null;
    if (model?.cards.some((c) => c.alias === newcomer && c.online)) newcomer = null;
    const message = failure === 'unavailable' ? 'fleet.unavailable' : failure ? 'fleet.err_' + failure
      : commandFailed ? 'fleet.err_command' : !latest ? 'fleet.starting' : newcomer ? 'fleet.added' : null;
    view.status.textContent = message ? text(message, root.t).replace('{name}', () => newcomer) : '';
    view.again.textContent = text('fleet.again', root.t);
    view.again.hidden = !failure || failure === 'unavailable';
    view.message.hidden = !message;
    const next = latest ? render(latest, root.t, selected) : '';
    if (next === html) return;
    html = next;
    // every frame replaces the cards: the keyboard focus stays on the same card or button
    const at = view.body.contains(view.doc.activeElement) ? view.doc.activeElement : null;
    const alias = at?.dataset.alias, cmd = at?.dataset.cmd;
    view.body.innerHTML = next;
    if (alias !== undefined) {
      Array.from(view.body.querySelectorAll('[data-alias]'))
        .filter((n) => n.dataset.alias === alias)
        // "Try again" goes away once the server is connecting: then its card has the focus
        .sort((a, b) => (b.dataset.cmd === cmd) - (a.dataset.cmd === cmd))[0]?.focus({ preventScroll: true });
    }
  }
  function fail(kind) {
    root.clearTimeout(deadline);
    failure = kind; latest = null; commandFailed = false; // old values are never left looking live
    paint();
  }
  function onFrame(frame) {
    if (!active) return;
    root.clearTimeout(deadline);
    // a frame comes every 2 s: without one the values on screen are no longer live
    deadline = root.setTimeout(() => { if (active) fail('stopped'); }, 3 * SILENCE_MS);
    latest = frame; failure = null; commandFailed = false;
    paint();
    view.body.querySelectorAll('[data-cmd][aria-disabled]').forEach((b) => b.removeAttribute('aria-disabled'));
  }
  /** True when the process ended on its own, not as the answer to our own stop. One backend
   *  reports that answer late, as "stopped" with exit code 0 or none. */
  const endedByItself = (state) => Boolean(state) && state.running === false
    && !(state.reason === 'stopped' && !state.code);
  function onState(state) {
    if (active && endedByItself(state)) fail('stopped');
  }
  function connect() {
    const mine = ++attempt;
    const failed = () => { if (mine === attempt && active) fail('start'); };
    latest = null; failure = null; commandFailed = false;
    paint();
    root.clearTimeout(deadline);
    deadline = root.setTimeout(() => { if (mine === attempt && active && !latest) fail('silent'); }, SILENCE_MS);
    try {
      Promise.resolve(root.rog.fleetStart()).then((r) => { if (r && r.ok === false) failed(); }, failed);
    } catch (_) { failed(); }
  }
  function retry() {
    stop(); // a process that is alive but silent would answer "already running"
    connect();
    view.status.focus();
  }
  function send(button) {
    if (button.getAttribute('aria-disabled') || typeof root.rog?.fleetCommand !== 'function') return;
    button.setAttribute('aria-disabled', 'true');
    const failed = () => { button.removeAttribute('aria-disabled'); commandFailed = true; paint(); };
    try {
      Promise.resolve(root.rog.fleetCommand(button.dataset.cmd, button.dataset.alias))
        .then((r) => { if (r && r.ok === false) failed(); }, failed);
    } catch (_) { failed(); }
  }
  function onBodyClick(event) {
    const button = event.target?.closest?.('[data-cmd]');
    if (button) { event.stopPropagation(); send(button); return; }
    const card = event.target?.closest?.('.fleet-card');
    if (!card) return;
    selected = selected === card.dataset.alias ? null : card.dataset.alias;
    paint();
  }
  function build(host) {
    if (view && view.host === host) return;
    const doc = host.ownerDocument;
    const make = (tag, attrs) => {
      const node = doc.createElement(tag);
      for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
      return node;
    };
    view = {
      host, doc,
      message: make('div', { class: 'v25-card fleet-message' }),
      status: make('p', { id: 'fleet-status', role: 'status', tabindex: '-1' }),
      again: make('button', { id: 'fleet-again', type: 'button', class: 'v25-btn sug' }),
      body: make('div', { id: 'fleet-body', tabindex: '-1' }),
    };
    view.message.append(view.status, view.again);
    host.append(view.message, view.body);
    html = '';
    view.again.addEventListener('click', retry);
    view.body.addEventListener('click', onBodyClick);
    view.body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      // app.js turns the key into a click on the nearest role="button": for these it would be the card
      if (e.target?.closest?.('[data-cmd]')) { e.stopPropagation(); return; }
      if (e.target?.classList?.contains('fleet-card')) { e.preventDefault(); onBodyClick(e); }
    });
  }
  function init() {
    if (initialized) return;
    initialized = true;
    if (typeof root.i18n?.onChange === 'function') root.i18n.onChange(paint);
    root.addEventListener?.('pagehide', leave);
  }

  /** The page is on screen: draw inside it and connect. */
  function enter(host) {
    init(); build(host);
    active = true;
    const rog = root.rog;
    if (typeof rog?.fleetStart !== 'function') { fail('unavailable'); return; }
    if (!subs) subs = [rog.onFleetUpdate?.(onFrame), rog.onFleetState?.(onState)];
    connect();
  }
  /** Another page, or the app is closing: close every connection. */
  function leave() {
    if (!active) return;
    active = false;
    attempt += 1;
    root.clearTimeout(deadline);
    latest = null; failure = null; commandFailed = false; newcomer = null; html = '';
    view.body.innerHTML = '';
    stop();
    // a bridge that returns no way to unsubscribe stays subscribed, once
    if (subs && subs.every((off) => typeof off === 'function')) { subs.forEach((off) => off()); subs = null; }
  }
  /** A server was added: the running fleet reads the list only when it starts. */
  function added(name) {
    if (!active) return; // connections are never opened for a page that is not on screen
    newcomer = name;
    stop();
    connect();
  }
  /** The Servers button: go to the page. */
  function open() { root.document.querySelector('#v25-sidebar [data-v25-page="srv"]')?.click(); }

  if (root && typeof root.i18n?.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, level, endedByItself, open, enter, leave, added, TEXT, STATES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogFleet = api;
})(typeof window !== 'undefined' ? window : null);
