/* Read-only driver inventory (modal) and the label of the generic platform profile.
 * The app never installs anything: each driver comes with the command the user can copy and run
 * with their package manager. The data comes from `python -m rog_monitor.drivers --json`
 * on demand (get-drivers channel), not from the 1 Hz stream. */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    'title': ["Drivers", "Drivers", "Pilotes", "Driver", "Drivers", "驱动程序", "ドライバー", "드라이버"],
    'loading': ["Leyendo el inventario de drivers…", "Reading the driver inventory…", "Lecture de l’inventaire des pilotes…", "Lettura dell’inventario dei driver…", "A ler o inventário de drivers…", "正在读取驱动清单…", "ドライバー一覧を読み込み中…", "드라이버 목록을 읽는 중…"],
    'distro': ["Distribución", "Distribution", "Distribution", "Distribuzione", "Distribuição", "发行版", "ディストリビューション", "배포판"],
    'kernel': ["Kernel", "Kernel", "Noyau", "Kernel", "Kernel", "内核", "カーネル", "커널"],
    'update': ["Actualizar (copiar y ejecutar tú)", "Update (copy and run it yourself)", "Mettre à jour (copiez et lancez-le vous-même)", "Aggiorna (copia ed eseguilo tu)", "Atualizar (copie e execute você)", "更新（复制后自行运行）", "更新（コピーして自分で実行）", "업데이트(복사해서 직접 실행)"],
    'no_command': ["Usa el actualizador de tu distribución", "Use your distribution’s updater", "Utilisez l’outil de mise à jour de votre distribution", "Usa lo strumento di aggiornamento della tua distribuzione", "Use o atualizador da sua distribuição", "请使用发行版自带的更新工具", "ディストリビューションの更新ツールを使ってください", "배포판의 업데이트 도구를 사용하세요"],
    'asus': ["Piezas ASUS", "ASUS pieces", "Éléments ASUS", "Componenti ASUS", "Peças ASUS", "ASUS 组件", "ASUS の構成要素", "ASUS 구성 요소"],
    'mesa': ["Mesa (paquete)", "Mesa (package)", "Mesa (paquet)", "Mesa (pacchetto)", "Mesa (pacote)", "Mesa（软件包）", "Mesa（パッケージ）", "Mesa(패키지)"],
    'firmware': ["firmware", "firmware", "micrologiciel", "firmware", "firmware", "固件", "ファームウェア", "펌웨어"],
    'userspace': ["espacio de usuario", "user space", "espace utilisateur", "spazio utente", "espaço do utilizador", "用户空间", "ユーザー空間", "사용자 공간"],
    'no_driver_bound': ["sin driver", "no driver", "aucun pilote", "nessun driver", "sem driver", "无驱动", "ドライバーなし", "드라이버 없음"],
    'unknown': ["desconocido", "unknown", "inconnu", "sconosciuto", "desconhecido", "未知", "不明", "알 수 없음"],
    'installed': ["instalado", "installed", "installé", "installato", "instalado", "已安装", "インストール済み", "설치됨"],
    'not_installed': ["no instalado", "not installed", "non installé", "non installato", "não instalado", "未安装", "未インストール", "설치 안 됨"],
    'loaded': ["cargado", "loaded", "chargé", "caricato", "carregado", "已加载", "読み込み済み", "로드됨"],
    'not_loaded': ["no cargado", "not loaded", "non chargé", "non caricato", "não carregado", "未加载", "未読み込み", "로드 안 됨"],
    'status_consistent': ["coherente", "consistent", "cohérent", "coerente", "coerente", "一致", "整合", "일치"],
    'status_outdated': ["desactualizado", "outdated", "obsolète", "obsoleto", "desatualizado", "已过时", "古い", "오래됨"],
    'status_unchecked': ["sin comprobar (requiere red)", "not checked (needs network)", "non vérifié (réseau requis)", "non verificato (serve la rete)", "não verificado (requer rede)", "未检查（需要联网）", "未確認（ネットワークが必要）", "확인 안 됨(네트워크 필요)"],
    'status_no_driver': ["sin driver enlazado", "no driver bound", "aucun pilote lié", "nessun driver associato", "sem driver associado", "未绑定驱动", "ドライバー未割り当て", "연결된 드라이버 없음"],
    'reason_nvidia_mismatch': ["el módulo del kernel y la librería NVIDIA no coinciden: reinicia tras actualizar", "NVIDIA kernel module and library differ: reboot after the update", "le module noyau et la bibliothèque NVIDIA diffèrent : redémarrez après la mise à jour", "modulo kernel e libreria NVIDIA diversi: riavvia dopo l’aggiornamento", "o módulo do kernel e a biblioteca NVIDIA diferem: reinicie após atualizar", "NVIDIA 内核模块与用户库版本不一致：更新后请重启", "NVIDIA のカーネルモジュールとライブラリが不一致：更新後に再起動してください", "NVIDIA 커널 모듈과 라이브러리가 다릅니다: 업데이트 후 재부팅하세요"],
    'reason_kernel_modules_missing': ["faltan los módulos del kernel en uso: se actualizó, reinicia", "modules of the running kernel are gone: it was updated, reboot", "les modules du noyau actif ont disparu : il a été mis à jour, redémarrez", "mancano i moduli del kernel in uso: è stato aggiornato, riavvia", "faltam os módulos do kernel em uso: foi atualizado, reinicie", "当前内核的模块已不存在：内核已更新，请重启", "実行中カーネルのモジュールがありません：更新済みのため再起動してください", "실행 중인 커널의 모듈이 없습니다: 업데이트되었으니 재부팅하세요"],
    'note': ["Solo lectura: la app no instala nada. Los avisos de firmware faltante requieren root y no se leen.", "Read-only: the app installs nothing. Missing-firmware messages need root and are not read.", "Lecture seule : l’application n’installe rien. Les messages de micrologiciel manquant exigent root et ne sont pas lus.", "Sola lettura: l’app non installa nulla. I messaggi di firmware mancante richiedono root e non vengono letti.", "Só leitura: a app não instala nada. As mensagens de firmware em falta exigem root e não são lidas.", "只读：本应用不会安装任何东西。缺失固件的提示需要 root 权限，因此不读取。", "読み取り専用：アプリは何もインストールしません。ファームウェア欠落のメッセージは root が必要なため読みません。", "읽기 전용: 앱은 아무것도 설치하지 않습니다. 펌웨어 누락 메시지는 root가 필요해 읽지 않습니다."],
    'cat_gpu': ["GPU", "GPU", "GPU", "GPU", "GPU", "GPU", "GPU", "GPU"],
    'cat_wifi': ["Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi", "Wi-Fi"],
    'cat_bluetooth': ["Bluetooth", "Bluetooth", "Bluetooth", "Bluetooth", "Bluetooth", "蓝牙", "Bluetooth", "블루투스"],
    'cat_ethernet': ["Ethernet", "Ethernet", "Ethernet", "Ethernet", "Ethernet", "以太网", "イーサネット", "이더넷"],
    'cat_audio': ["Audio", "Audio", "Audio", "Audio", "Áudio", "音频", "オーディオ", "오디오"],
    'cat_storage': ["Almacenamiento", "Storage", "Stockage", "Archiviazione", "Armazenamento", "存储", "ストレージ", "저장 장치"],
    'cat_usb': ["USB", "USB", "USB", "USB", "USB", "USB", "USB", "USB"],
    'cat_bridge': ["Chipset / puente", "Chipset / bridge", "Chipset / pont", "Chipset / bridge", "Chipset / ponte", "芯片组 / 桥接", "チップセット / ブリッジ", "칩셋 / 브리지"],
    'cat_smbus': ["SMBus", "SMBus", "SMBus", "SMBus", "SMBus", "SMBus", "SMBus", "SMBus"],
    'cat_wireless': ["Inalámbrico", "Wireless", "Sans fil", "Wireless", "Sem fios", "无线", "ワイヤレス", "무선"],
    'cat_other': ["Otro", "Other", "Autre", "Altro", "Outro", "其他", "その他", "기타"],
    'profile_choices': ["opciones", "choices", "choix", "opzioni", "opções", "可选", "選択肢", "선택지"],
    'profile_ro': ["solo lectura: cambiarlo requiere root y el helper privilegiado (aún no existe)", "read-only: changing it needs root and the privileged helper (not available yet)", "lecture seule : le changer exige root et l’assistant privilégié (pas encore disponible)", "sola lettura: cambiarlo richiede root e l’helper privilegiato (non ancora disponibile)", "só leitura: mudá-lo exige root e o helper privilegiado (ainda não disponível)", "只读：更改需要 root 和特权助手（尚未提供）", "読み取り専用：変更には root と特権ヘルパーが必要（未提供）", "읽기 전용: 변경하려면 root와 권한 도우미가 필요합니다(아직 없음)"],
    'copy': ["Copiar", "Copy", "Copier", "Copia", "Copiar", "复制", "コピー", "복사"],
    'copied': ["Orden copiada. Pégala en tu terminal.", "Command copied. Paste it in your terminal.", "Commande copiée. Collez-la dans votre terminal.", "Comando copiato. Incollalo nel terminale.", "Comando copiado. Cole-o no seu terminal.", "命令已复制，请粘贴到终端。", "コマンドをコピーしました。端末に貼り付けてください。", "명령을 복사했습니다. 터미널에 붙여 넣으세요."],
    'copy_failed': ["No se pudo copiar; selecciona el texto a mano.", "Could not copy; select the text by hand.", "Copie impossible ; sélectionnez le texte à la main.", "Impossibile copiare; seleziona il testo a mano.", "Não foi possível copiar; selecione o texto à mão.", "无法复制，请手动选择文本。", "コピーできませんでした。テキストを手動で選択してください。", "복사할 수 없습니다. 텍스트를 직접 선택하세요."],
    'error': ["No se pudo leer el inventario de drivers.", "The driver inventory could not be read.", "Impossible de lire l’inventaire des pilotes.", "Impossibile leggere l’inventario dei driver.", "Não foi possível ler o inventário de drivers.", "无法读取驱动清单。", "ドライバー一覧を読み込めませんでした。", "드라이버 목록을 읽을 수 없습니다."],
    'refresh': ["Volver a leer", "Read again", "Relire", "Rileggi", "Ler de novo", "重新读取", "再読み込み", "다시 읽기"],
    'more': ["Mostrar 10 más", "Show 10 more", "Afficher 10 de plus", "Mostra altri 10", "Mostrar mais 10", "再显示 10 项", "さらに 10 件表示", "10개 더 보기"],
    'close': ["Cerrar", "Close", "Fermer", "Chiudi", "Fechar", "关闭", "閉じる", "닫기"],
    'tip': ["Inventario de drivers de solo lectura y la orden para actualizarlos con tu gestor de paquetes", "Read-only driver inventory and the command to update them with your package manager", "Inventaire des pilotes en lecture seule et la commande pour les mettre à jour avec votre gestionnaire de paquets", "Inventario dei driver in sola lettura e il comando per aggiornarli con il gestore pacchetti", "Inventário de drivers só de leitura e o comando para os atualizar com o seu gestor de pacotes", "只读驱动清单，以及用包管理器更新它们的命令", "読み取り専用のドライバー一覧と、パッケージマネージャーで更新するコマンド", "읽기 전용 드라이버 목록과 패키지 관리자로 업데이트하는 명령"],
  };
  const OTHER = {
    'topbar.drivers': ["DRIVERS", "DRIVERS", "PILOTES", "DRIVER", "DRIVERS", "驱动", "ドライバー", "드라이버"],
    'common.platform_profile': ["Perfil de plataforma", "Platform profile", "Profil de plateforme", "Profilo piattaforma", "Perfil da plataforma", "平台配置文件", "プラットフォームプロファイル", "플랫폼 프로필"],
  };
  const TEXT = Object.fromEntries([
    ...Object.entries(WORDS).map(([key, values]) => ['drivers.' + key, values]),
    ...Object.entries(OTHER),
  ].map(([key, values]) => [key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));
  const CATEGORIES = ['gpu', 'wifi', 'bluetooth', 'ethernet', 'audio', 'storage', 'usb', 'bridge', 'smbus', 'wireless', 'other'];
  const STATUSES = ['consistent', 'outdated', 'unchecked', 'no_driver'];
  const REASONS = ['nvidia_mismatch', 'kernel_modules_missing'];
  const WITH_COMMAND = ['gpu', 'wifi', 'bluetooth', 'ethernet'];
  const PAGE = 10;
  const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

  function text(key, translate, vars) {
    const value = typeof translate === 'function' ? translate(key, vars) : null;
    return (value && value !== key ? value : (TEXT[key] ? TEXT[key].en : key))
      .replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
  }
  const nonempty = (value) => typeof value === 'string' && value.trim() ? value.trim() : null;

  function statusText(entry, translate) {
    const status = STATUSES.includes(entry?.status) ? entry.status : 'unchecked';
    const reason = REASONS.includes(entry?.reason_code) ? text('drivers.reason_' + entry.reason_code, translate) : '';
    return { status, text: text('drivers.status_' + status, translate), reason };
  }

  /** Inventory -> rows ready to paint (no HTML). */
  function viewModel(inv, translate = root && root.t) {
    const data = inv && typeof inv === 'object' && !Array.isArray(inv) ? inv : {};
    const unknown = text('drivers.unknown', translate);
    const distro = data.distro || {};
    const kernel = data.kernel || {};
    const kStatus = statusText(kernel, translate);
    const rows = (Array.isArray(data.drivers) ? data.drivers : []).filter((d) => d && typeof d === 'object').map((d, i) => {
      const category = CATEGORIES.includes(d.category) ? d.category : 'other';
      const driver = nonempty(d.driver);
      const st = statusText(d, translate);
      return {
        key: 'drv' + i, category, label: text('drivers.cat_' + category, translate) + ' · ' + (nonempty(d.device) || unknown),
        driver, value: driver ? `${driver} ${nonempty(d.version) || unknown}` : text('drivers.no_driver_bound', translate),
        userspace: nonempty(d.userspace), firmware: nonempty(d.firmware), slot: nonempty(d.slot) || '',
        // Without a driver the value already says it: it is not repeated as a status.
        status: driver ? st.status : 'no_driver', statusText: driver ? st.text : '',
        reason: driver ? st.reason : '',
        command: driver && WITH_COMMAND.includes(category) ? (nonempty(d.update) || null) : null,
        showCommand: Boolean(driver && WITH_COMMAND.includes(category)),
      };
    });
    const asus = data.asus || {};
    const asusd = nonempty(asus.asusd) || text(asus.asusd_installed ? 'drivers.installed' : 'drivers.not_installed', translate);
    return {
      distro: [nonempty(distro.name) || nonempty(distro.id) || unknown, nonempty(distro.package_manager)].filter(Boolean).join(' · '),
      kernel: { release: nonempty(kernel.release) || unknown, status: kStatus.status, statusText: kStatus.text,
        reason: kStatus.reason, command: nonempty(kernel.update) },
      mesa: nonempty(data.mesa?.version) || unknown,
      rows,
      asus: {
        text: [`asus-nb-wmi ${text(asus.asus_nb_wmi ? 'drivers.loaded' : 'drivers.not_loaded', translate)}`,
          `asus_wmi ${text(asus.asus_wmi ? 'drivers.loaded' : 'drivers.not_loaded', translate)}`,
          `asusd ${asusd}`].join(' · '),
        command: nonempty(asus.update),
      },
      noCommand: text('drivers.no_command', translate),
    };
  }

  function commandHtml(command, id, esc, translate, noCommand) {
    if (!command) return `<small class="drivers-cmd-none">${esc(noCommand)}</small>`;
    return `<div class="drivers-cmd"><code>${esc(command)}</code>` +
      `<button class="ghost drivers-copy" type="button" data-copy="${esc(id)}">${esc(text('drivers.copy', translate))}</button></div>`;
  }

  /** HTML of the body; `limit` = visible driver rows (critical ones first). */
  function render(inv, translate = root && root.t, limit = PAGE) {
    const esc = (root ? root.RogUiUtils : require('./ui-utils.js')).escapeHtml;
    const view = viewModel(inv, translate);
    const flag = (status) => status === 'outdated' ? ' drivers-outdated' : '';
    const row = (key, label, value, extra) =>
      `<div class="drivers-row${extra.cls || ''}" data-driver="${esc(key)}"><dt>${esc(label)}</dt><dd>${esc(value)}${extra.html || ''}</dd></div>`;
    const lines = (...items) => items.filter(Boolean).map((item) => `<small>${esc(item)}</small>`).join('');
    const status = (label, reason) => label || reason
      ? `<small class="drivers-status">${esc([label, reason].filter(Boolean).join(' — '))}</small>` : '';
    let html = '<dl class="drivers-list">';
    // The distribution goes in the modal subtitle (#drivers-sub), it is not repeated here.
    html += row('kernel', text('drivers.kernel', translate), view.kernel.release, { cls: flag(view.kernel.status),
      html: status(view.kernel.statusText, view.kernel.reason) + commandHtml(view.kernel.command, 'kernel', esc, translate, view.noCommand) });
    html += row('mesa', text('drivers.mesa', translate), view.mesa, {});
    for (const r of view.rows.slice(0, Math.max(0, limit))) {
      html += row(r.key, r.label, r.value, { cls: flag(r.status), html:
        lines(r.userspace && `${text('drivers.userspace', translate)} ${r.userspace}`,
          r.firmware && `${text('drivers.firmware', translate)} ${r.firmware}`) +
        status(r.statusText, r.reason) + lines(r.slot) +
        (r.showCommand ? commandHtml(r.command, r.key, esc, translate, view.noCommand) : '') });
    }
    html += row('asus', text('drivers.asus', translate), view.asus.text,
      { html: view.asus.command ? commandHtml(view.asus.command, 'asus', esc, translate, view.noCommand) : '' });
    return html + `</dl><p class="drivers-note">${esc(text('drivers.note', translate))}</p>`;
  }

  /** Command to copy by button id (kernel, asus, drvN); null if there is none. */
  function commandFor(inv, id) {
    const view = viewModel(inv, null);
    if (id === 'kernel') return view.kernel.command;
    if (id === 'asus') return view.asus.command;
    return view.rows.find((r) => r.key === id)?.command || null;
  }

  /** Profile label: "ASUS profile" with asus-wmi (or no data); generic + options otherwise. */
  function profileView(stats, translate = root && root.t) {
    const info = stats?.platform_profile;
    const current = nonempty(stats?.asus_profile);
    const generic = Boolean(info && info.asus_wmi === false && current);
    const choices = generic && Array.isArray(info.choices) ? info.choices.filter((c) => typeof c === 'string' && PROFILE_NAME.test(c)) : [];
    return {
      generic, labelKey: generic ? 'common.platform_profile' : 'common.asus_profile',
      value: current || '--',
      choices: choices.length ? `${text('drivers.profile_choices', translate)}: ${choices.join(' / ')}` : '',
      title: generic ? text('drivers.profile_ro', translate) : '',
    };
  }

  async function copyText(value, doc = typeof document !== 'undefined' ? document : null, nav = root && root.navigator) {
    if (!value) return false;
    try {
      if (nav?.clipboard?.writeText) { await nav.clipboard.writeText(value); return true; }
    } catch (_) { /* fallback below */ }
    if (!doc?.createElement) return false;
    const area = doc.createElement('textarea');
    area.value = value; area.setAttribute('readonly', '');
    area.style.position = 'fixed'; area.style.opacity = '0';
    doc.body.appendChild(area); area.select();
    let ok = false;
    try { ok = doc.execCommand('copy') === true; } catch (_) { ok = false; }
    area.remove();
    return ok;
  }

  let modal = null, latest = null, fetchedAt = 0, loading = false, limit = PAGE, returnFocus = null, initialized = false;
  const CACHE_MS = 300000;
  function refresh() {
    if (!modal) return;
    modal.querySelector('#drivers-title').textContent = text('drivers.title', root.t);
    modal.querySelector('#drivers-close').textContent = text('drivers.close', root.t);
    modal.querySelector('#drivers-refresh').textContent = text('drivers.refresh', root.t);
    modal.querySelector('#drivers-refresh').disabled = loading;
    const body = modal.querySelector('#drivers-body');
    const more = modal.querySelector('#drivers-more');
    more.textContent = text('drivers.more', root.t);
    if (!latest) {
      body.innerHTML = '';
      more.classList.add('hidden');
      return;
    }
    body.innerHTML = render(latest, root.t, limit);
    const total = viewModel(latest, null).rows.length;
    more.classList.toggle('hidden', total <= limit);
    modal.querySelector('#drivers-sub').textContent = viewModel(latest, root.t).distro;
  }
  async function load(force = false) {
    if (loading || !modal) return;
    const age = Date.now() - fetchedAt;
    if (!force && latest && age >= 0 && age < CACHE_MS) { refresh(); return; }
    const status = modal.querySelector('#drivers-status');
    if (typeof root.rog?.getDrivers !== 'function') { status.textContent = text('drivers.error', root.t); return; }
    loading = true; status.textContent = text('drivers.loading', root.t); refresh();
    try {
      const result = await root.rog.getDrivers();
      if (!result || result.ok === false || !Array.isArray(result.drivers)) throw new Error('drivers_unavailable');
      latest = result; fetchedAt = Date.now(); limit = PAGE; status.textContent = '';
    } catch (_) {
      status.textContent = text('drivers.error', root.t);
    } finally { loading = false; refresh(); }
  }
  async function onBodyClick(event) {
    const button = event.target?.closest?.('[data-copy]');
    if (!button) return;
    const ok = await copyText(commandFor(latest, button.getAttribute('data-copy')));
    modal.querySelector('#drivers-status').textContent = text(ok ? 'drivers.copied' : 'drivers.copy_failed', root.t);
  }
  function build() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'drivers-modal'; modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'drivers-title');
    modal.innerHTML = '<div class="modal-card drivers-card"><h3 id="drivers-title"></h3><p class="sub" id="drivers-sub"></p>' +
      '<div id="drivers-body"></div><div class="drivers-actions"><button class="ghost hidden" type="button" id="drivers-more"></button>' +
      '<button class="ghost" type="button" id="drivers-refresh"></button></div>' +
      '<p id="drivers-status" role="status" aria-live="polite"></p>' +
      '<button class="ghost modal-close" type="button" id="drivers-close"></button></div>';
    document.body.appendChild(modal);
    modal.querySelector('#drivers-close').addEventListener('click', close);
    modal.querySelector('#drivers-refresh').addEventListener('click', () => load(true));
    modal.querySelector('#drivers-more').addEventListener('click', () => { limit += PAGE; refresh(); });
    modal.querySelector('#drivers-body').addEventListener('click', onBodyClick);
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
    modal.classList.remove('hidden'); refresh(); modal.querySelector('#drivers-close').focus();
    return load(false);
  }
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (returnFocus?.isConnected) returnFocus.focus();
  }

  if (root && typeof root.i18n?.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, commandFor, profileView, copyText, init, open, close, TEXT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogDrivers = api;
})(typeof window !== 'undefined' ? window : null);
