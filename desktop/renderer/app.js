/* ROG Monitor desktop renderer. Receives one stats object per second. */

const $ = (id) => document.getElementById(id);

function recordLocalError(kind, payload = {}) {
  try {
    if (window.rog && typeof window.rog.recordError === 'function') {
      window.rog.recordError({
        kind,
        url: location.href,
        ...payload,
      });
    }
  } catch (_) { /* logging must never break UI */ }
}

window.addEventListener('error', (event) => {
  recordLocalError('window-error', {
    message: event.message,
    source: event.filename,
    line: event.lineno,
    column: event.colno,
    stack: event.error && event.error.stack,
  });
});

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  recordLocalError('unhandled-rejection', {
    message: reason && reason.message ? reason.message : String(reason),
    stack: reason && reason.stack,
  });
});

/* --------------------------------------------------------------------------
 * i18n long-tail (v16 Fase A): claves para confirmaciones, toasts y estados
 * que v15 dejó en español duro. Registradas aquí (el motor i18n.js ya cargó).
 * Helper confirmT(): traduce y muestra el modal custom de confirmación.
 * -------------------------------------------------------------------------- */
function dialogText(key, fallback, vars) {
  const value = t(key, vars);
  return value === key ? fallback : value;
}

let activeConfirmResolve = null;

// A read that has not answered after 10 s counts as failed.
function within10s(promise) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 10000); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// The "Try again" button of a dialog, made on first use and put right before `next`.
function dialogRetry(id, next, onClick) {
  let button = $(id);
  if (!button) {
    button = document.createElement('button');
    button.id = id;
    button.type = 'button';
    button.className = 'ghost hidden';
    button.dataset.i18n = 'config.retry';
    button.textContent = t('config.retry');
    button.addEventListener('click', onClick);
    next.before(button);
  }
  return button;
}

function rogChoiceDialog({
  title,
  message,
  okLabel,
  cancelLabel,
  altLabel,
  alt2Label,
  rememberLabel,
  danger,
} = {}) {
  if (activeConfirmResolve) {
    return Promise.resolve({ choice: 'cancel', remember: false });
  }
  return new Promise((resolve) => {
    const modal = $('confirm-modal');
    const titleEl = $('confirm-title');
    const messageEl = $('confirm-message');
    const okBtn = $('confirm-ok');
    const cancelBtn = $('confirm-cancel');
    const altBtn = $('confirm-alt');
    const alt2Btn = $('confirm-alt2');
    const rememberRow = $('confirm-remember-row');
    const remember = $('confirm-remember');
    const rememberText = $('confirm-remember-label');

    activeConfirmResolve = resolve;
    titleEl.textContent = title || dialogText('confirm.title', 'Confirmar');
    messageEl.textContent = message || '';
    okBtn.textContent = okLabel || dialogText('common.ok', 'Aceptar');
    okBtn.classList.toggle('danger', Boolean(danger)); // shared button: set on every question
    cancelBtn.textContent = cancelLabel || t('common.cancel');
    if (altLabel) {
      altBtn.textContent = altLabel;
      altBtn.classList.remove('hidden');
    } else {
      altBtn.classList.add('hidden');
    }
    alt2Btn.textContent = alt2Label || '';
    alt2Btn.classList.toggle('hidden', !alt2Label);
    // Four buttons would leave one alone on a second row of the three columns: two by two.
    const actions = okBtn.parentNode;
    if (actions) actions.style.gridTemplateColumns = alt2Label ? 'repeat(2, minmax(0, 1fr))' : '';
    if (rememberLabel) {
      remember.checked = false;
      rememberText.textContent = rememberLabel;
      rememberRow.classList.remove('hidden');
    } else {
      remember.checked = false;
      rememberRow.classList.add('hidden');
    }

    const cleanup = (choice) => {
      modal.classList.add('hidden');
      modal.classList.remove('modal-top'); // restore normal stacking
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      altBtn.removeEventListener('click', onAlt);
      alt2Btn.removeEventListener('click', onAlt2);
      modal.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      const out = { choice, remember: remember.checked };
      const done = activeConfirmResolve;
      activeConfirmResolve = null;
      done(out);
    };
    const onOk = () => cleanup('ok');
    const onCancel = () => cleanup('cancel');
    const onAlt = () => cleanup('alt');
    const onAlt2 = () => cleanup('alt2');
    const onBackdrop = (event) => { if (event.target === modal) cleanup('cancel'); };
    const onKey = (event) => {
      // A key still held from the press that opened the question must not answer it.
      if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return; }
      if (event.key === 'Escape') cleanup('cancel');
      // Enter on one of the buttons presses that button, so it answers for itself.
      if (event.key === 'Enter' && ![okBtn, cancelBtn, altBtn, alt2Btn].includes(event.target)
        && !event.target?.classList?.contains('modal-close')) cleanup('ok');
    };

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    altBtn.addEventListener('click', onAlt);
    alt2Btn.addEventListener('click', onAlt2);
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    // If another modal is already visible, float this one above it (z-index 60 > 30)
    const anyOpen = document.querySelector('.modal:not(#confirm-modal):not(.hidden)');
    if (anyOpen) modal.classList.add('modal-top');
    modal.classList.remove('hidden');
    okBtn.focus();
  });
}

async function rogConfirm(message, options = {}) {
  const res = await rogChoiceDialog({ message, ...options });
  return res.choice === 'ok';
}

async function confirmT(key, vars, options = {}) {
  return rogConfirm(t(key, vars), options);
}

window.rogConfirm = rogConfirm;
window.rogChoiceDialog = rogChoiceDialog;

if (window.rog?.onCloseRequest) {
  window.rog.onCloseRequest(async () => {
    const res = await rogChoiceDialog({
      title: dialogText('close.title', 'Cerrar ROG Monitor'),
      message: dialogText('close.message',
        '¿Qué quieres hacer con ROG Monitor?\n\nSalir detiene el monitor. Minimizar lo deja en la barra de tareas. Minimizar a bandeja oculta la ventana; si no hay bandeja, queda minimizada.'),
      okLabel: dialogText('close.quit', 'Salir / Quit'),
      altLabel: dialogText('close.tray', 'Minimizar a bandeja'),
      alt2Label: dialogText('close.minimize', 'Minimizar'),
      cancelLabel: t('common.cancel'),
      rememberLabel: dialogText('close.remember', 'Recordar mi elección'),
    });
    const choice = { ok: 'quit', alt: 'tray', alt2: 'minimize' }[res.choice] || 'cancel';
    await window.rog.closeChoice({ choice, remember: res.remember });
  });
}

if (window.i18n && window.i18n.register) {
  window.i18n.register({
    /* ---- confirms nativos ---- */
    'confirm.bench_clear_all': { es: '¿Borrar todos los benchmarks anteriores? Esta acción no se puede deshacer.', en: 'Delete all previous benchmarks? This cannot be undone.', fr: 'Supprimer tous les benchmarks précédents ? Action irréversible.', it: 'Eliminare TUTTI i benchmark precedenti? Operazione irreversibile.', pt: 'Apagar TODOS os benchmarks anteriores? Esta ação não pode ser desfeita.', zh: '删除所有以前的基准测试？此操作无法撤销。', ja: '以前のベンチマークをすべて削除しますか？この操作は元に戻せません。', ko: '이전 벤치마크를 모두 삭제하시겠습니까? 이 작업은 되돌릴 수 없습니다.' },
    'confirm.uninstall_purge': { es: '¿Desinstalar ROG Monitor Y BORRAR tus configuraciones? No se puede deshacer.', en: 'Uninstall ROG Monitor AND DELETE your settings? This cannot be undone.', fr: 'Désinstaller ROG Monitor ET SUPPRIMER vos réglages ? Irréversible.', it: 'Disinstallare ROG Monitor ED ELIMINARE le tue impostazioni? Irreversibile.', pt: 'Desinstalar o ROG Monitor E APAGAR as tuas configurações? Não pode ser desfeito.', zh: '卸载 ROG Monitor 并删除您的配置？此操作无法撤销。', ja: 'ROG Monitor をアンインストールし、設定も削除しますか？元に戻せません。', ko: 'ROG Monitor를 제거하고 설정도 삭제하시겠습니까? 되돌릴 수 없습니다.' },
    'confirm.uninstall_keep': { es: '¿Desinstalar ROG Monitor? (se conservan tus configuraciones)', en: 'Uninstall ROG Monitor? (your settings are kept)', fr: 'Désinstaller ROG Monitor ? (vos réglages sont conservés)', it: 'Disinstallare ROG Monitor? (le impostazioni vengono mantenute)', pt: 'Desinstalar o ROG Monitor? (as tuas configurações são mantidas)', zh: '卸载 ROG Monitor？（保留您的配置）', ja: 'ROG Monitor をアンインストールしますか？（設定は保持されます）', ko: 'ROG Monitor를 제거하시겠습니까? (설정은 유지됩니다)' },
    'confirm.uninstall_pw_note': { es: '\n\nSe pedirá tu contraseña para quitar las integraciones de sistema.', en: '\n\nYour password will be requested to remove system integrations.', fr: '\n\nVotre mot de passe sera demandé pour retirer les intégrations système.', it: '\n\nVerrà richiesta la password per rimuovere le integrazioni di sistema.', pt: '\n\nA tua senha será pedida para remover as integrações do sistema.', zh: '\n\n移除系统集成时将要求输入密码。', ja: '\n\nシステム統合を削除するためにパスワードが要求されます。', ko: '\n\n시스템 통합을 제거하기 위해 비밀번호를 요청합니다.' },
    'confirm.delete_profile': { es: '¿Borrar el perfil "{name}"? Esta acción no se puede deshacer.', en: 'Delete profile "{name}"? This cannot be undone.', fr: 'Supprimer le profil « {name} » ? Action irréversible.', it: 'Eliminare il profilo "{name}"? Operazione irreversibile.', pt: 'Apagar o perfil "{name}"? Esta ação não pode ser desfeita.', zh: '删除配置“{name}”？此操作无法撤销。', ja: 'プロファイル「{name}」を削除しますか？この操作は元に戻せません。', ko: '프로파일 "{name}"을(를) 삭제하시겠습니까? 되돌릴 수 없습니다.' },
    'confirm.fan_calibrate': { es: 'Calibrar ventiladores (medir máximos reales):\n\nLos ventiladores pasarán por 7 velocidades (1-3 min: espera a que\nestabilicen en cada una, va a sonar fuerte) midiendo sus RPM reales.\nCon esa tabla el tope de RPM cae exacto. Al terminar se restaura solo.\nPedirá tu contraseña.\n\n¿Continuar?', en: 'Calibrate fans (measure real maxima):\n\nThe fans will run through 7 speeds (1-3 min: wait for them to\nsettle at each one, it will get loud) measuring their real RPM.\nWith that table the RPM cap lands exact. It restores itself when done.\nIt will ask for your password.\n\nContinue?', fr: 'Calibrer les ventilateurs (mesurer les maxima réels) :\n\nLes ventilateurs passeront par 7 vitesses (1-3 min : attendez qu\'ils\nse stabilisent à chacune, ce sera bruyant) en mesurant leurs RPM réels.\nAvec cette table, la limite RPM est exacte. Tout se restaure à la fin.\nVotre mot de passe sera demandé.\n\nContinuer ?', it: 'Calibrare le ventole (misurare i massimi reali):\n\nLe ventole passeranno per 7 velocità (1-3 min: attendi che\nsi stabilizzino su ciascuna, sarà rumoroso) misurando gli RPM reali.\nCon quella tabella il limite RPM è esatto. Al termine si ripristina da solo.\nVerrà richiesta la password.\n\nContinuare?', pt: 'Calibrar ventoinhas (medir máximos reais):\n\nAs ventoinhas passarão por 7 velocidades (1-3 min: espera que\nestabilizem em cada uma, vai ficar barulhento) medindo as RPM reais.\nCom essa tabela o cap de RPM fica exato. No fim restaura-se sozinho.\nPedirá a tua senha.\n\nContinuar?', zh: '校准风扇（测量真实最大值）：\n\n风扇将经过 7 个速度（1-3 分钟：请等待每个速度\n稳定，声音会很大）测量其真实 RPM。\n有了该表格，RPM 上限将非常精确。完成后会自动恢复。\n将要求输入密码。\n\n是否继续？', ja: 'ファンを校正（実際の最大値を測定）：\n\nファンが 7 段階の速度を通過し（1〜3 分：各段階で安定するまで\n待ってください、大きな音がします）、実際の RPM を測定します。\nその表で RPM 上限が正確になります。終了時に自動で元に戻ります。\nパスワードが要求されます。\n\n続行しますか？', ko: '팬 보정 (실제 최대값 측정):\n\n팬이 7가지 속도를 거치며 (1-3분: 각 속도에서 안정될 때까지\n기다리세요, 소리가 커집니다) 실제 RPM을 측정합니다.\n그 표로 RPM 상한이 정확해집니다. 완료되면 자동으로 복원됩니다.\n비밀번호를 요청합니다.\n\n계속하시겠습니까?' },
    'confirm.fan_risk': { es: 'ADVERTENCIA: dejaste los ventiladores por debajo del 60% en los puntos más calientes en: {labels}.\n\nEsto puede sobrecalentar y dañar tu equipo bajo carga.\n\n¿Entiendes el riesgo y quieres continuar?', en: 'WARNING: you left the fans below 60% at the hottest points in: {labels}.\n\nThis can overheat and damage your machine under load.\n\nDo you understand the risk and want to continue?', fr: 'AVERTISSEMENT : vous avez laissé les ventilateurs sous 60 % aux points les plus chauds dans : {labels}.\n\nCela peut surchauffer et endommager votre machine sous charge.\n\nComprenez-vous le risque et voulez-vous continuer ?', it: 'ATTENZIONE: hai lasciato le ventole sotto il 60% nei punti più caldi in: {labels}.\n\nQuesto può surriscaldare e danneggiare il tuo computer sotto carico.\n\nCapisci il rischio e vuoi continuare?', pt: 'AVISO: deixaste as ventoinhas abaixo de 60% nos pontos mais quentes em: {labels}.\n\nIsto pode sobreaquecer e danificar o teu equipamento sob carga.\n\nCompreendes o risco e queres continuar?', zh: '警告：您在以下配置的最热点将风扇设置低于 60%：{labels}。\n\n这可能在高负载下导致过热并损坏您的设备。\n\n您是否了解风险并希望继续？', ja: '警告：最も高温になる箇所でファンを 60% 未満にしました：{labels}。\n\n高負荷時に過熱し、機器を損傷する可能性があります。\n\nリスクを理解した上で続行しますか？', ko: '경고: 가장 뜨거운 지점에서 팬을 60% 미만으로 설정했습니다: {labels}.\n\n부하 시 과열되어 장비가 손상될 수 있습니다.\n\n위험을 이해하고 계속하시겠습니까?' },
    'confirm.import_config': { es: 'Importar una configuración reemplaza tus curvas, cap, calibración, perfiles Aura y umbrales actuales (se guarda un respaldo .pre-import).\n\n¿Continuar?', en: 'Importing a configuration replaces your current curves, cap, calibration, Aura profiles and thresholds (a .pre-import backup is saved).\n\nContinue?', fr: 'Importer une configuration remplace vos courbes, limite, calibration, profils Aura et seuils actuels (une sauvegarde .pre-import est créée).\n\nContinuer ?', it: 'Importare una configurazione sostituisce le tue curve, cap, calibrazione, profili Aura e soglie attuali (viene salvato un backup .pre-import).\n\nContinuare?', pt: 'Importar uma configuração substitui as tuas curvas, cap, calibração, perfis Aura e limiares atuais (é guardado um backup .pre-import).\n\nContinuar?', zh: '导入配置将替换您当前的曲线、上限、校准、Aura 配置和阈值（会保存 .pre-import 备份）。\n\n是否继续？', ja: '設定をインポートすると、現在のカーブ、上限、校正、Aura プロファイル、しきい値が置き換わります（.pre-import バックアップが保存されます）。\n\n続行しますか？', ko: '구성을 가져오면 현재 커브, 상한, 보정, Aura 프로파일 및 임계값이 대체됩니다 (.pre-import 백업이 저장됩니다).\n\n계속하시겠습니까?' },
    'confirm.bench_cpu': { es: 'La CPU se irá al 100% durante 45 segundos y luego hasta ~30 s más en sub-pruebas (entero, coma flotante, bulk; por núcleos P/E si los hay). Puede subir bastante la temperatura. ¿Continuar?', en: 'The CPU will hit 100% for 45 seconds, then up to ~30 s more of sub-tests (integer, floating point, bulk; per P/E cores if present). The temperature may rise quite a bit. Continue?', fr: 'Le CPU passera à 100 % pendant 45 secondes, puis jusqu\'à ~30 s de plus de sous-tests (entier, virgule flottante, bulk ; par cœurs P/E s\'il y en a). La température peut beaucoup monter. Continuer ?', it: 'La CPU andrà al 100% per 45 secondi, poi fino a ~30 s in più di sotto-test (intero, virgola mobile, bulk; per core P/E se presenti). La temperatura può salire parecchio. Continuare?', pt: 'A CPU irá a 100% durante 45 segundos e depois até ~30 s a mais de subtestes (inteiro, ponto flutuante, bulk; por núcleos P/E se houver). A temperatura pode subir bastante. Continuar?', zh: 'CPU 将在 45 秒内达到 100%，随后还有最多约 30 秒的子测试（整数、浮点、批量；如有则按 P/E 核）。温度可能会大幅上升。是否继续？', ja: 'CPU が 45 秒間 100% になり、その後最大約 30 秒のサブテスト（整数・浮動小数点・バルク、P/E コアがあればコア別）を行います。温度がかなり上昇する可能性があります。続行しますか？', ko: 'CPU가 45초 동안 100%로 작동한 뒤 최대 약 30초 동안 하위 테스트(정수, 부동소수점, 벌크; P/E 코어가 있으면 코어별)를 진행합니다. 온도가 상당히 오를 수 있습니다. 계속하시겠습니까?' },
    'confirm.bench_gpu': { es: 'La GPU se pondrá al máximo durante 45 segundos (se abrirán varias ventanas de carga que se cierran al terminar). Va a subir la temperatura. ¿Continuar?', en: 'The GPU will run at maximum for 45 seconds (several load windows will open and close when done). The temperature will rise. Continue?', fr: 'Le GPU tournera au maximum pendant 45 secondes (plusieurs fenêtres de charge s\'ouvriront et se fermeront à la fin). La température va monter. Continuer ?', it: 'La GPU andrà al massimo per 45 secondi (si apriranno varie finestre di carico che si chiudono alla fine). La temperatura salirà. Continuare?', pt: 'A GPU irá ao máximo durante 45 segundos (abrir-se-ão várias janelas de carga que fecham no fim). A temperatura vai subir. Continuar?', zh: 'GPU 将在 45 秒内全力运行（会打开多个负载窗口，结束时关闭）。温度将会上升。是否继续？', ja: 'GPU が 45 秒間最大で動作します（複数の負荷ウィンドウが開き、終了時に閉じます）。温度が上昇します。続行しますか？', ko: 'GPU가 45초 동안 최대로 작동합니다 (여러 부하 창이 열렸다가 완료 시 닫힙니다). 온도가 오릅니다. 계속하시겠습니까?' },

    /* ---- gpuSwitchWarning (texto del confirm de cambio de GPU) ---- */
    'gpu.warn_dgpu_name': { es: 'la {name}', en: 'the {name}', fr: 'la {name}', it: 'la {name}', pt: 'a {name}', zh: '{name}', ja: '{name}', ko: '{name}' },
    'gpu.warn_dgpu_generic': { es: 'la GPU dedicada', en: 'the dedicated GPU', fr: 'le GPU dédié', it: 'la GPU dedicata', pt: 'a GPU dedicada', zh: '独立 GPU', ja: '専用 GPU', ko: '전용 GPU' },
    'gpu.warn_mux': { es: 'Modo dGPU (MUX): {gpu} maneja TODO, incluida la pantalla.\n\n✓ Más FPS en juegos\n✗ Mucho más consumo de batería\n✗ Requiere REINICIAR el equipo\n\nGuarda tu trabajo antes de continuar. ¿Solicitar el cambio?', en: 'dGPU mode (MUX): {gpu} drives EVERYTHING, including the display.\n\n✓ More FPS in games\n✗ Much higher battery drain\n✗ Requires a REBOOT\n\nSave your work before continuing. Request the change?', fr: 'Mode dGPU (MUX) : {gpu} gère TOUT, y compris l\'écran.\n\n✓ Plus de FPS en jeu\n✗ Bien plus de consommation de batterie\n✗ Nécessite un REDÉMARRAGE\n\nEnregistrez votre travail avant de continuer. Demander le changement ?', it: 'Modalità dGPU (MUX): {gpu} gestisce TUTTO, incluso lo schermo.\n\n✓ Più FPS nei giochi\n✗ Consumo di batteria molto più alto\n✗ Richiede il RIAVVIO\n\nSalva il tuo lavoro prima di continuare. Richiedere il cambio?', pt: 'Modo dGPU (MUX): {gpu} controla TUDO, incluindo o ecrã.\n\n✓ Mais FPS em jogos\n✗ Muito mais consumo de bateria\n✗ Requer REINICIAR o equipamento\n\nGuarda o teu trabalho antes de continuar. Solicitar a mudança?', zh: 'dGPU 模式（MUX）：{gpu} 处理一切，包括显示。\n\n✓ 游戏中更高的 FPS\n✗ 电池消耗大得多\n✗ 需要重启设备\n\n继续前请保存工作。请求更改？', ja: 'dGPU モード（MUX）：{gpu} がディスプレイを含むすべてを処理します。\n\n✓ ゲームでの FPS 向上\n✗ バッテリー消費が大幅に増加\n✗ 再起動が必要\n\n続行前に作業を保存してください。変更を要求しますか？', ko: 'dGPU 모드(MUX): {gpu}이(가) 디스플레이를 포함한 모든 것을 처리합니다.\n\n✓ 게임에서 더 높은 FPS\n✗ 훨씬 높은 배터리 소모\n✗ 재부팅 필요\n\n계속하기 전에 작업을 저장하세요. 변경을 요청하시겠습니까?' },
    'gpu.warn_igpu': { es: 'Modo iGPU: se apaga {gpu} para ahorrar batería.\n\nEsto puede cerrar tu sesión gráfica o dejar un cambio pendiente hasta cerrar sesión.\nGuarda tu trabajo antes de continuar. ¿Solicitar el cambio?', en: 'iGPU mode: {gpu} is turned off to save battery.\n\nThis may close your graphical session or leave a change pending until log-out.\nSave your work before continuing. Request the change?', fr: 'Mode iGPU : {gpu} est éteint pour économiser la batterie.\n\nCela peut fermer votre session graphique ou laisser un changement en attente jusqu\'à la déconnexion.\nEnregistrez votre travail avant de continuer. Demander le changement ?', it: 'Modalità iGPU: {gpu} viene spenta per risparmiare batteria.\n\nQuesto può chiudere la sessione grafica o lasciare un cambiamento in sospeso fino al logout.\nSalva il tuo lavoro prima di continuare. Richiedere il cambio?', pt: 'Modo iGPU: {gpu} é desligada para poupar bateria.\n\nIsto pode fechar a tua sessão gráfica ou deixar uma mudança pendente até saíres da sessão.\nGuarda o teu trabalho antes de continuar. Solicitar a mudança?', zh: 'iGPU 模式：关闭 {gpu} 以节省电池。\n\n这可能会关闭您的图形会话，或在注销前保留待定更改。\n继续前请保存工作。请求更改？', ja: 'iGPU モード：バッテリー節約のため {gpu} をオフにします。\n\nグラフィカルセッションが閉じる、またはログアウトまで変更が保留される場合があります。\n続行前に作業を保存してください。変更を要求しますか？', ko: 'iGPU 모드: 배터리 절약을 위해 {gpu}을(를) 끕니다.\n\n그래픽 세션이 종료되거나 로그아웃할 때까지 변경이 보류될 수 있습니다.\n계속하기 전에 작업을 저장하세요. 변경을 요청하시겠습니까?' },
    'gpu.warn_hybrid': { es: 'Modo Hybrid: escritorio en iGPU + {gpu} para juegos.\n\nEsto puede cerrar tu sesión gráfica o dejar un cambio pendiente hasta cerrar sesión.\nGuarda tu trabajo antes de continuar. ¿Solicitar el cambio?', en: 'Hybrid mode: desktop on iGPU + {gpu} for games.\n\nThis may close your graphical session or leave a change pending until log-out.\nSave your work before continuing. Request the change?', fr: 'Mode Hybrid : bureau sur iGPU + {gpu} pour les jeux.\n\nCela peut fermer votre session graphique ou laisser un changement en attente jusqu\'à la déconnexion.\nEnregistrez votre travail avant de continuer. Demander le changement ?', it: 'Modalità Hybrid: desktop su iGPU + {gpu} per i giochi.\n\nQuesto può chiudere la sessione grafica o lasciare un cambiamento in sospeso fino al logout.\nSalva il tuo lavoro prima di continuare. Richiedere il cambio?', pt: 'Modo Hybrid: ambiente de trabalho na iGPU + {gpu} para jogos.\n\nIsto pode fechar a tua sessão gráfica ou deixar uma mudança pendente até saíres da sessão.\nGuarda o teu trabalho antes de continuar. Solicitar a mudança?', zh: 'Hybrid 模式：桌面使用 iGPU + 游戏使用 {gpu}。\n\n这可能会关闭您的图形会话，或在注销前保留待定更改。\n继续前请保存工作。请求更改？', ja: 'Hybrid モード：デスクトップは iGPU、ゲームは {gpu}。\n\nグラフィカルセッションが閉じる、またはログアウトまで変更が保留される場合があります。\n続行前に作業を保存してください。変更を要求しますか？', ko: 'Hybrid 모드: 데스크톱은 iGPU + 게임은 {gpu}.\n\n그래픽 세션이 종료되거나 로그아웃할 때까지 변경이 보류될 수 있습니다.\n계속하기 전에 작업을 저장하세요. 변경을 요청하시겠습니까?' },

    /* ---- estados de Aura (setAuraStatus / nota / efecto fallback) ---- */
    'aura.status_music': { es: 'Modo música activo: la iluminación está siendo controlada por el audio.', en: 'Music mode on: the lighting is being driven by the audio.', fr: 'Mode musique activé : l\'éclairage est piloté par l\'audio.', it: 'Modalità musica attiva: l\'illuminazione è guidata dall\'audio.', pt: 'Modo música ativo: a iluminação está a ser controlada pelo áudio.', zh: '音乐模式开启：灯光由音频控制。', ja: 'ミュージックモード：照明が音声によって制御されています。', ko: '음악 모드 켜짐: 조명이 오디오에 의해 제어됩니다.' },
    'aura.status_dirty': { es: 'Tienes cambios sin aplicar.', en: 'You have unapplied changes.', fr: 'Vous avez des modifications non appliquées.', it: 'Hai modifiche non applicate.', pt: 'Tens alterações por aplicar.', zh: '您有未应用的更改。', ja: '未適用の変更があります。', ko: '적용되지 않은 변경 사항이 있습니다.' },
    'aura.status_ready': { es: 'Iluminación aplicada y lista.', en: 'Lighting applied and ready.', fr: 'Éclairage appliqué et prêt.', it: 'Illuminazione applicata e pronta.', pt: 'Iluminação aplicada e pronta.', zh: '灯光已应用并就绪。', ja: '照明が適用され、準備完了です。', ko: '조명이 적용되어 준비되었습니다.' },
    'aura.effect_fallback': { es: 'efecto', en: 'effect', fr: 'effet', it: 'effetto', pt: 'efeito', zh: '效果', ja: 'エフェクト', ko: '효과' },
    'aura.applied_ok': { es: 'Aura aplicada ✓', en: 'Aura applied ✓', fr: 'Aura appliqué ✓', it: 'Aura applicata ✓', pt: 'Aura aplicada ✓', zh: 'Aura 已应用 ✓', ja: 'Aura を適用しました ✓', ko: 'Aura가 적용되었습니다 ✓' },
    'aura.no_modes': { es: 'sin modos detectados', en: 'no modes detected', fr: 'aucun mode détecté', it: 'nessuna modalità rilevata', pt: 'sem modos detectados', zh: '未检测到模式', ja: 'モードが検出されません', ko: '감지된 모드 없음' },
    'aura.no_rgb': { es: 'No encontré controladores RGB disponibles. Instala asusctl/asusd para Aura.', en: 'No RGB controllers found. Install asusctl/asusd for Aura.', fr: 'Aucun contrôleur RGB trouvé. Installez asusctl/asusd pour Aura.', it: 'Nessun controller RGB trovato. Installa asusctl/asusd per Aura.', pt: 'Nenhum controlador RGB encontrado. Instala asusctl/asusd para Aura.', zh: '未找到 RGB 控制器。请为 Aura 安装 asusctl/asusd。', ja: 'RGB コントローラーが見つかりません。Aura 用に asusctl/asusd をインストールしてください。', ko: 'RGB 컨트롤러를 찾을 수 없습니다. Aura용 asusctl/asusd를 설치하세요.' },
    'aura.no_effects': { es: 'Sin efectos detectados', en: 'No effects detected', fr: 'Aucun effet détecté', it: 'Nessun effetto rilevato', pt: 'Sem efeitos detectados', zh: '未检测到效果', ja: 'エフェクトが検出されません', ko: '감지된 효과 없음' },
    'aura.saved_profiles': { es: 'perfiles guardados…', en: 'saved profiles…', fr: 'profils enregistrés…', it: 'profili salvati…', pt: 'perfis guardados…', zh: '已保存配置…', ja: '保存済みプロファイル…', ko: '저장된 프로파일…' },
    'aura.asusctl_install': { es: 'Instala asusctl/asusd para controlar Aura.', en: 'Install asusctl/asusd to control Aura.', fr: 'Installez asusctl/asusd pour contrôler Aura.', it: 'Installa asusctl/asusd per controllare Aura.', pt: 'Instala o asusctl/asusd para controlar o Aura.', zh: '安装 asusctl/asusd 以控制 Aura。', ja: 'Aura を操作するには asusctl/asusd をインストールしてください。', ko: 'Aura를 제어하려면 asusctl/asusd를 설치하세요.' },
    'aura.openrgb_missing': { es: 'OpenRGB no está instalado. Con Flatpak: flatpak install flathub org.openrgb.OpenRGB', en: 'OpenRGB is not installed. With Flatpak: flatpak install flathub org.openrgb.OpenRGB', fr: 'OpenRGB n’est pas installé. Avec Flatpak : flatpak install flathub org.openrgb.OpenRGB', it: 'OpenRGB non è installato. Con Flatpak: flatpak install flathub org.openrgb.OpenRGB', pt: 'O OpenRGB não está instalado. Com Flatpak: flatpak install flathub org.openrgb.OpenRGB', zh: '未安装 OpenRGB。使用 Flatpak：flatpak install flathub org.openrgb.OpenRGB', ja: 'OpenRGB がインストールされていません。Flatpak の場合：flatpak install flathub org.openrgb.OpenRGB', ko: 'OpenRGB가 설치되어 있지 않습니다. Flatpak: flatpak install flathub org.openrgb.OpenRGB' },
    'aura.openrgb_ready': { es: 'OpenRGB detectado con SDK local activo.', en: 'OpenRGB detected with the local SDK active.', fr: 'OpenRGB détecté avec le SDK local actif.', it: 'OpenRGB rilevato con SDK locale attivo.', pt: 'OpenRGB detectado com o SDK local ativo.', zh: '检测到 OpenRGB，本地 SDK 已启用。', ja: 'OpenRGB を検出し、ローカル SDK が有効です。', ko: 'OpenRGB가 감지되었고 로컬 SDK가 활성화되었습니다.' },
    'aura.openrgb_no_sdk': { es: 'OpenRGB detectado, pero su SDK local no responde aún.', en: 'OpenRGB detected, but its local SDK is not responding yet.', fr: 'OpenRGB détecté, mais son SDK local ne répond pas encore.', it: 'OpenRGB rilevato, ma il suo SDK locale non risponde ancora.', pt: 'OpenRGB detectado, mas o SDK local ainda não responde.', zh: '检测到 OpenRGB，但其本地 SDK 尚未响应。', ja: 'OpenRGB を検出しましたが、ローカル SDK はまだ応答していません。', ko: 'OpenRGB가 감지되었지만 로컬 SDK가 아직 응답하지 않습니다.' },
    'aura.profile_startup_tip': { es: 'Se aplica al abrir la app', en: 'Applied when the app opens', fr: 'Appliqué à l\'ouverture de l\'app', it: 'Applicato all\'apertura dell\'app', pt: 'Aplicado ao abrir a app', zh: '打开应用时应用', ja: 'アプリ起動時に適用', ko: '앱을 열 때 적용' },
    'aura.profile_apply_tip': { es: 'Cargar y aplicar ya', en: 'Load and apply now', fr: 'Charger et appliquer', it: 'Carica e applica ora', pt: 'Carregar e aplicar já', zh: '立即加载并应用', ja: '読み込んで今すぐ適用', ko: '불러와서 바로 적용' },
    'aura.profile_delete_tip': { es: 'Borrar este perfil', en: 'Delete this profile', fr: 'Supprimer ce profil', it: 'Elimina questo profilo', pt: 'Apagar este perfil', zh: '删除此配置', ja: 'このプロファイルを削除', ko: '이 프로필 삭제' },
    'gpu.already_in': { es: 'Ya estás en modo {mode}', en: 'Already in {mode} mode', fr: 'Déjà en mode {mode}', it: 'Già in modalità {mode}', pt: 'Já está no modo {mode}', zh: '已处于 {mode} 模式', ja: 'すでに {mode} モードです', ko: '이미 {mode} 모드입니다' },
    'gpu.requesting': { es: 'Solicitando modo {mode}… (puede tardar)', en: 'Requesting {mode} mode… (may take a while)', fr: 'Demande du mode {mode}… (peut prendre du temps)', it: 'Richiesta modalità {mode}… (può richiedere tempo)', pt: 'A pedir o modo {mode}… (pode demorar)', zh: '正在请求 {mode} 模式…（可能需要一些时间）', ja: '{mode} モードを要求中…（時間がかかる場合があります）', ko: '{mode} 모드 요청 중… (시간이 걸릴 수 있음)' },
    'gpu.tip_integrated': { es: 'Solo gráficos integrados: máxima batería, {gpu} queda apagada', en: 'Integrated graphics only: longest battery life, {gpu} stays off', fr: 'Graphiques intégrés seulement : autonomie maximale, {gpu} reste éteint', it: 'Solo grafica integrata: massima batteria, {gpu} resta spenta', pt: 'Só gráficos integrados: máxima bateria, {gpu} fica desligada', zh: '仅集成显卡：续航最长，{gpu}保持关闭', ja: '内蔵グラフィックのみ：バッテリー最長、{gpu}はオフのまま', ko: '내장 그래픽만: 배터리 최대, {gpu}는 꺼진 상태' },
    'gpu.tip_hybrid': { es: 'Integrados para el escritorio + {gpu} para juegos (recomendado)', en: 'Integrated for the desktop + {gpu} for games (recommended)', fr: 'Intégré pour le bureau + {gpu} pour les jeux (recommandé)', it: 'Integrata per il desktop + {gpu} per i giochi (consigliato)', pt: 'Integrados para o ambiente de trabalho + {gpu} para jogos (recomendado)', zh: '桌面用集成显卡 + 游戏用{gpu}（推荐）', ja: 'デスクトップは内蔵 + ゲームは{gpu}（推奨）', ko: '데스크톱은 내장 + 게임은 {gpu} (권장)' },
    'gpu.tip_mux': { es: 'MUX: solo {gpu} para todo. Más FPS pero gasta más batería. Requiere REINICIAR', en: 'MUX: {gpu} only, for everything. More FPS but more battery drain. Needs a RESTART', fr: 'MUX : {gpu} seul, pour tout. Plus de FPS mais plus de batterie consommée. Nécessite un REDÉMARRAGE', it: 'MUX: solo {gpu} per tutto. Più FPS ma più consumo di batteria. Richiede il RIAVVIO', pt: 'MUX: só {gpu} para tudo. Mais FPS mas gasta mais bateria. Requer REINICIAR', zh: 'MUX：全部只用{gpu}。帧率更高但更耗电。需要重启', ja: 'MUX：すべて{gpu}のみ。FPS は上がるがバッテリー消費も増える。再起動が必要', ko: 'MUX: 모든 작업에 {gpu}만 사용. FPS는 높지만 배터리 소모가 큼. 재시작 필요' },
    'gpu.pending_reboot': { es: 'reinicia el equipo para aplicar', en: 'restart the computer to apply', fr: 'redémarrez l’ordinateur pour appliquer', it: 'riavvia il computer per applicare', pt: 'reinicia o computador para aplicar', zh: '重启电脑以应用', ja: '適用するには PC を再起動', ko: '적용하려면 컴퓨터를 다시 시작하세요' },
    'gpu.pending_logout': { es: 'cierra sesión y vuelve a iniciar para aplicar', en: 'log out and back in to apply', fr: 'déconnectez-vous puis reconnectez-vous pour appliquer', it: 'esci e rientra per applicare', pt: 'termina a sessão e volta a entrar para aplicar', zh: '注销并重新登录以应用', ja: '適用するにはログアウトして再ログイン', ko: '적용하려면 로그아웃 후 다시 로그인하세요' },
    'gpu.requested_pending': { es: 'Modo {mode} solicitado: {action}', en: '{mode} mode requested: {action}', fr: 'Mode {mode} demandé : {action}', it: 'Modalità {mode} richiesta: {action}', pt: 'Modo {mode} solicitado: {action}', zh: '已请求 {mode} 模式：{action}', ja: '{mode} モードを要求しました：{action}', ko: '{mode} 모드 요청됨: {action}' },
    'gpu.mode_active': { es: 'Modo {mode} activo', en: '{mode} mode active', fr: 'Mode {mode} actif', it: 'Modalità {mode} attiva', pt: 'Modo {mode} ativo', zh: '{mode} 模式已启用', ja: '{mode} モード有効', ko: '{mode} 모드 활성' },
    'gpu.mode_requested': { es: 'Modo {mode} solicitado', en: '{mode} mode requested', fr: 'Mode {mode} demandé', it: 'Modalità {mode} richiesta', pt: 'Modo {mode} solicitado', zh: '已请求 {mode} 模式', ja: '{mode} モードを要求しました', ko: '{mode} 모드 요청됨' },
    'settings.save_failed': { es: 'Ajustes: {err}', en: 'Settings: {err}', fr: 'Réglages : {err}', it: 'Impostazioni: {err}', pt: 'Definições: {err}', zh: '设置：{err}', ja: '設定：{err}', ko: '설정: {err}' },
    'gpu.request_failed': { es: 'No se pudo: {err}', en: 'Could not do it: {err}', fr: 'Échec : {err}', it: 'Non riuscito: {err}', pt: 'Não foi possível: {err}', zh: '无法完成：{err}', ja: '実行できませんでした：{err}', ko: '실패: {err}' },
    'report.opening': { es: 'Abriendo GitHub… registro completo guardado en: {path}', en: 'Opening GitHub… full log saved to: {path}', fr: 'Ouverture de GitHub… journal complet enregistré dans : {path}', it: 'Apertura di GitHub… log completo salvato in: {path}', pt: 'A abrir o GitHub… registo completo guardado em: {path}', zh: '正在打开 GitHub… 完整日志已保存到：{path}', ja: 'GitHub を開いています… 完全なログの保存先：{path}', ko: 'GitHub 여는 중… 전체 로그 저장 위치: {path}' },
    'report.failed': { es: 'No se pudo abrir: {err}', en: 'Could not open: {err}', fr: 'Impossible d\'ouvrir : {err}', it: 'Impossibile aprire: {err}', pt: 'Não foi possível abrir: {err}', zh: '无法打开：{err}', ja: '開けませんでした：{err}', ko: '열 수 없음: {err}' },
    'aura.profile_saved': { es: 'Perfil "{name}" guardado ✓', en: 'Profile "{name}" saved ✓', fr: 'Profil « {name} » enregistré ✓', it: 'Profilo "{name}" salvato ✓', pt: 'Perfil "{name}" guardado ✓', zh: '配置“{name}”已保存 ✓', ja: 'プロファイル「{name}」を保存しました ✓', ko: '프로파일 "{name}" 저장됨 ✓' },
    'aura.profile_deleted': { es: 'Perfil "{name}" borrado', en: 'Profile "{name}" deleted', fr: 'Profil « {name} » supprimé', it: 'Profilo "{name}" eliminato', pt: 'Perfil "{name}" apagado', zh: '配置“{name}”已删除', ja: 'プロファイル「{name}」を削除しました', ko: '프로파일 "{name}" 삭제됨' },
    'aura.profile_applied': { es: 'Perfil "{name}" aplicado ✓', en: 'Profile "{name}" applied ✓', fr: 'Profil « {name} » appliqué ✓', it: 'Profilo "{name}" applicato ✓', pt: 'Perfil "{name}" aplicado ✓', zh: '配置“{name}”已应用 ✓', ja: 'プロファイル「{name}」を適用しました ✓', ko: '프로파일 "{name}" 적용됨 ✓' },
    'aura.profile_loaded_form': { es: 'Perfil "{name}" cargado en el formulario', en: 'Profile "{name}" loaded into the form', fr: 'Profil « {name} » chargé dans le formulaire', it: 'Profilo "{name}" caricato nel modulo', pt: 'Perfil "{name}" carregado no formulário', zh: '配置“{name}”已加载到表单', ja: 'プロファイル「{name}」をフォームに読み込みました', ko: '프로파일 "{name}" 양식에 불러옴' },
    'aura.startup_enabled': { es: 'Perfil {name} marcado para inicio', en: 'Profile {name} marked for startup', fr: 'Profil {name} marqué pour le démarrage', it: 'Profilo {name} segnato per l\'avvio', pt: 'Perfil {name} marcado para arranque', zh: '配置 {name} 已标记为启动时应用', ja: 'プロファイル {name} を起動時用に設定しました', ko: '프로파일 {name} 시작 시 적용으로 표시됨' },
    'aura.startup_disabled': { es: 'Inicio automático de Aura desactivado', en: 'Aura startup disabled', fr: 'Démarrage Aura désactivé', it: 'Avvio Aura disattivato', pt: 'Arranque automático do Aura desativado', zh: 'Aura 启动应用已禁用', ja: 'Aura の起動時適用を無効化しました', ko: 'Aura 시작 적용 꺼짐' },

    /* ---- estados de alertas (setAlertsStatus) ---- */
    'alerts.status_saving': { es: 'Guardando y reiniciando el monitor…', en: 'Saving and restarting the monitor…', fr: 'Enregistrement et redémarrage du moniteur…', it: 'Salvataggio e riavvio del monitor…', pt: 'A guardar e reiniciar o monitor…', zh: '正在保存并重启监视器…', ja: '保存してモニターを再起動中…', ko: '저장하고 모니터를 다시 시작하는 중…' },
    'alerts.status_save_failed': { es: 'No se pudo guardar.', en: 'Could not save.', fr: 'Impossible d\'enregistrer.', it: 'Impossibile salvare.', pt: 'Não foi possível guardar.', zh: '无法保存。', ja: '保存できませんでした。', ko: '저장할 수 없습니다.' },
    'alerts.status_saved': { es: 'Guardado y aplicado ✓', en: 'Saved and applied ✓', fr: 'Enregistré et appliqué ✓', it: 'Salvato e applicato ✓', pt: 'Guardado e aplicado ✓', zh: '已保存并应用 ✓', ja: '保存して適用しました ✓', ko: '저장 및 적용되었습니다 ✓' },

    /* ---- benchmark: resumen, estado inline, estados del modal ---- */
    'bench.summary_none': { es: 'sin resultados', en: 'no results', fr: 'aucun résultat', it: 'nessun risultato', pt: 'sem resultados', zh: '无结果', ja: '結果なし', ko: '결과 없음' },
    'bench.failed': { es: 'benchmark falló', en: 'benchmark failed', fr: 'le benchmark a échoué', it: 'benchmark fallito', pt: 'o benchmark falhou', zh: '基准测试失败', ja: 'ベンチマークに失敗しました', ko: '벤치마크 실패' },
    'bench.no_fan_data': { es: 'sin datos de ventiladores', en: 'no fan data', fr: 'pas de données de ventilateurs', it: 'nessun dato ventole', pt: 'sem dados de ventoinhas', zh: '无风扇数据', ja: 'ファンデータなし', ko: '팬 데이터 없음' },
    'bench.summary_cpu_max': { es: 'CPU máx: {temp}°C · paquete {pkg}°C · {watts} W', en: 'CPU max: {temp}°C · package {pkg}°C · {watts} W', fr: 'CPU max : {temp}°C · package {pkg}°C · {watts} W', it: 'CPU max: {temp}°C · package {pkg}°C · {watts} W', pt: 'CPU máx: {temp}°C · package {pkg}°C · {watts} W', zh: 'CPU 最高：{temp}°C · 封装 {pkg}°C · {watts} W', ja: 'CPU 最大：{temp}°C · パッケージ {pkg}°C · {watts} W', ko: 'CPU 최대: {temp}°C · 패키지 {pkg}°C · {watts} W' },
    'bench.summary_gpu_max': { es: 'GPU máx: {temp}°C · {watts} W · uso {util}%', en: 'GPU max: {temp}°C · {watts} W · usage {util}%', fr: 'GPU max : {temp}°C · {watts} W · utilisation {util}%', it: 'GPU max: {temp}°C · {watts} W · utilizzo {util}%', pt: 'GPU máx: {temp}°C · {watts} W · uso {util}%', zh: 'GPU 最高：{temp}°C · {watts} W · 使用率 {util}%', ja: 'GPU 最大：{temp}°C · {watts} W · 使用率 {util}%', ko: 'GPU 최대: {temp}°C · {watts} W · 사용률 {util}%' },
    'bench.summary_throttle': { es: 'Throttling: {events} eventos · {ms} ms', en: 'Throttling: {events} events · {ms} ms', fr: 'Throttling : {events} événements · {ms} ms', it: 'Throttling: {events} eventi · {ms} ms', pt: 'Throttling: {events} eventos · {ms} ms', zh: '降频：{events} 次事件 · {ms} ms', ja: 'スロットリング：{events} 回 · {ms} ms', ko: '스로틀링: {events}회 · {ms} ms' },
    'bench.summary_fans': { es: 'Ventiladores: {fans}', en: 'Fans: {fans}', fr: 'Ventilateurs : {fans}', it: 'Ventole: {fans}', pt: 'Ventoinhas: {fans}', zh: '风扇：{fans}', ja: 'ファン：{fans}', ko: '팬: {fans}' },
    'bench.card.max': { es: 'máx', en: 'max', fr: 'max', it: 'max', pt: 'máx', zh: '最高', ja: '最大', ko: '최대' },
    'bench.card.util': { es: '% uso', en: '% use', fr: '% util.', it: '% uso', pt: '% uso', zh: '% 占用', ja: '% 使用率', ko: '% 사용률' },
    'bench.card.no_curve': { es: 'sin curva registrada', en: 'no curve recorded', fr: 'aucune courbe enregistrée', it: 'nessuna curva registrata', pt: 'sem curva registada', zh: '未记录曲线', ja: '曲線の記録なし', ko: '기록된 곡선 없음' },
    'bench.card.cap': { es: 'Tope: {caps}', en: 'Cap: {caps}', fr: 'Limite : {caps}', it: 'Limite: {caps}', pt: 'Limite: {caps}', zh: '上限：{caps}', ja: '上限：{caps}', ko: '상한: {caps}' },
    'bench.summary_cap': { es: 'Tope RPM: {caps} → {result}', en: 'RPM cap: {caps} → {result}', fr: 'Limite RPM : {caps} → {result}', it: 'Limite RPM: {caps} → {result}', pt: 'Cap RPM: {caps} → {result}', zh: 'RPM 上限：{caps} → {result}', ja: 'RPM 上限：{caps} → {result}', ko: 'RPM 상한: {caps} → {result}' },
    'bench.cap_respected': { es: 'respetado ✓', en: 'respected ✓', fr: 'respecté ✓', it: 'rispettato ✓', pt: 'respeitado ✓', zh: '已遵守 ✓', ja: '遵守 ✓', ko: '준수됨 ✓' },
    'bench.cap_exceeded': { es: 'excedido ✗', en: 'exceeded ✗', fr: 'dépassé ✗', it: 'superato ✗', pt: 'excedido ✗', zh: '已超出 ✗', ja: '超過 ✗', ko: '초과됨 ✗' },
    'bench.inline_empty': { es: 'Sin benchmarks en esta sesión.', en: 'No benchmarks in this session.', fr: 'Aucun benchmark dans cette session.', it: 'Nessun benchmark in questa sessione.', pt: 'Sem benchmarks nesta sessão.', zh: '本次会话没有基准测试。', ja: 'このセッションにベンチマークはありません。', ko: '이 세션에 벤치마크가 없습니다.' },
    'bench.inline_cpu': { es: 'CPU {temp}°C · {watts} W · throttle {events} — {when}', en: 'CPU {temp}°C · {watts} W · throttle {events} — {when}', fr: 'CPU {temp}°C · {watts} W · throttle {events} — {when}', it: 'CPU {temp}°C · {watts} W · throttle {events} — {when}', pt: 'CPU {temp}°C · {watts} W · throttle {events} — {when}', zh: 'CPU {temp}°C · {watts} W · 降频 {events} — {when}', ja: 'CPU {temp}°C · {watts} W · スロットル {events} — {when}', ko: 'CPU {temp}°C · {watts} W · 스로틀 {events} — {when}' },
    'bench.inline_gpu': { es: 'GPU {temp}°C · {watts} W — {when}', en: 'GPU {temp}°C · {watts} W — {when}', fr: 'GPU {temp}°C · {watts} W — {when}', it: 'GPU {temp}°C · {watts} W — {when}', pt: 'GPU {temp}°C · {watts} W — {when}', zh: 'GPU {temp}°C · {watts} W — {when}', ja: 'GPU {temp}°C · {watts} W — {when}', ko: 'GPU {temp}°C · {watts} W — {when}' },
    'bench.running': { es: 'Corriendo benchmark {kind}…', en: 'Running {kind} benchmark…', fr: 'Benchmark {kind} en cours…', it: 'Benchmark {kind} in corso…', pt: 'A correr benchmark {kind}…', zh: '正在运行 {kind} 基准测试…', ja: '{kind} ベンチマークを実行中…', ko: '{kind} 벤치마크 실행 중…' },
    'bench.sampling': { es: 'Tomando muestras térmicas…', en: 'Taking thermal samples…', fr: 'Prise d\'échantillons thermiques…', it: 'Acquisizione campioni termici…', pt: 'A recolher amostras térmicas…', zh: '正在采集热样本…', ja: '熱サンプルを取得中…', ko: '열 샘플 수집 중…' },
    'bench.done_kind': { es: '{kind} terminado.', en: '{kind} finished.', fr: '{kind} terminé.', it: '{kind} terminato.', pt: '{kind} terminado.', zh: '{kind} 已完成。', ja: '{kind} が完了しました。', ko: '{kind} 완료.' },
    'bench.unavailable_kind': { es: 'Benchmark {kind} no disponible.', en: 'Benchmark {kind} not available.', fr: 'Benchmark {kind} non disponible.', it: 'Benchmark {kind} non disponibile.', pt: 'Benchmark {kind} não disponível.', zh: '{kind} 基准测试不可用。', ja: '{kind} ベンチマークは利用できません。', ko: '{kind} 벤치마크를 사용할 수 없습니다.' },
    'bench.done_toast': { es: 'Benchmark {kind} terminado ✓', en: 'Benchmark {kind} finished ✓', fr: 'Benchmark {kind} terminé ✓', it: 'Benchmark {kind} terminato ✓', pt: 'Benchmark {kind} terminado ✓', zh: '{kind} 基准测试已完成 ✓', ja: '{kind} ベンチマークが完了しました ✓', ko: '{kind} 벤치마크 완료 ✓' },
    'bench.failed_toast': { es: 'Benchmark {kind} falló', en: 'Benchmark {kind} failed', fr: 'Le benchmark {kind} a échoué', it: 'Benchmark {kind} fallito', pt: 'O benchmark {kind} falhou', zh: '{kind} 基准测试失败', ja: '{kind} ベンチマークに失敗しました', ko: '{kind} 벤치마크 실패' },
    'bench.exported': { es: 'Benchmark guardado en {path}', en: 'Benchmark saved to {path}', fr: 'Benchmark enregistré dans {path}', it: 'Benchmark salvato in {path}', pt: 'Benchmark guardado em {path}', zh: '基准测试已保存到 {path}', ja: 'ベンチマークを {path} に保存しました', ko: '벤치마크를 {path}에 저장했습니다' },
    'bench.export_failed': { es: 'No se exportó: {err}', en: 'Not exported: {err}', fr: 'Non exporté : {err}', it: 'Non esportato: {err}', pt: 'Não exportado: {err}', zh: '未导出：{err}', ja: 'エクスポートされませんでした：{err}', ko: '내보내지 않음: {err}' },

    /* ---- fan: calibración y guardado ---- */
    'fan.calib_done': { es: 'Calibración lista ✓ Máximos reales: {max} RPM', en: 'Calibration ready ✓ Real maxima: {max} RPM', fr: 'Calibration prête ✓ Maxima réels : {max} RPM', it: 'Calibrazione pronta ✓ Massimi reali: {max} RPM', pt: 'Calibração pronta ✓ Máximos reais: {max} RPM', zh: '校准完成 ✓ 真实最大值：{max} RPM', ja: 'キャリブレーション完了 ✓ 実測最大値：{max} RPM', ko: '캘리브레이션 완료 ✓ 실측 최대값: {max} RPM' },
    'fan.saved_ok': { es: 'Guardado ✓ {labels} — cada perfil con su propio tope (persiste al reiniciar).', en: 'Saved ✓ {labels} — each profile with its own cap (persists across reboots).', fr: 'Enregistré ✓ {labels} — chaque profil avec sa propre limite (persiste au redémarrage).', it: 'Salvato ✓ {labels} — ogni profilo con il proprio limite (persiste al riavvio).', pt: 'Guardado ✓ {labels} — cada perfil com o seu próprio cap (persiste ao reiniciar).', zh: '已保存 ✓ {labels} — 每个配置都有自己的上限（重启后保留）。', ja: '保存しました ✓ {labels} — 各プロファイルに独自の上限（再起動後も保持）。', ko: '저장됨 ✓ {labels} — 각 프로파일마다 고유한 상한 (재부팅 후에도 유지).' },
    'fan.max_note': { es: 'Curvas {source} (perfil {profile}). Máximos {state}: {max} RPM · {count} ventiladores detectados.', en: '{source} curves ({profile} profile). Maxima {state}: {max} RPM · {count} fans detected.', fr: 'Courbes {source} (profil {profile}). Maxima {state} : {max} RPM · {count} ventilateurs détectés.', it: 'Curve {source} (profilo {profile}). Massimi {state}: {max} RPM · {count} ventole rilevate.', pt: 'Curvas {source} (perfil {profile}). Máximos {state}: {max} RPM · {count} ventoinhas detectadas.', zh: '{source} 曲线（{profile} 配置）。最大值{state}：{max} RPM · 检测到 {count} 个风扇。', ja: '{source} カーブ（{profile} プロファイル）。最大値 {state}: {max} RPM · {count} 個のファンを検出。', ko: '{source} 커브({profile} 프로파일). 최대값 {state}: {max} RPM · 팬 {count}개 감지.' },
    'fan.max_measured': { es: 'medidos ✓', en: 'measured ✓', fr: 'mesurés ✓', it: 'misurati ✓', pt: 'medidos ✓', zh: '已测量 ✓', ja: '測定済み ✓', ko: '측정됨 ✓' },
    'fan.max_estimated': { es: 'ESTIMADOS (sin medir)', en: 'ESTIMATED (not measured)', fr: 'ESTIMÉS (non mesurés)', it: 'STIMATI (non misurati)', pt: 'ESTIMADOS (não medidos)', zh: '估算值（未测量）', ja: '推定値（未測定）', ko: '추정됨(미측정)' },
    'fan.name.cpu': { es: 'CPU', en: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
    'fan.name.gpu': { es: 'GPU', en: 'GPU', fr: 'GPU', it: 'GPU', pt: 'GPU', zh: 'GPU', ja: 'GPU', ko: 'GPU' },
    'fan.name.mid': { es: 'MID (central)', en: 'MID (center)', fr: 'MID (central)', it: 'MID (centrale)', pt: 'MID (central)', zh: 'MID（中部）', ja: 'MID（中央）', ko: 'MID (중앙)' },
    'thermal.stale': { es: 'SIN DATOS · {v} s', en: 'NO DATA · {v} s', fr: 'PAS DE DONNÉES · {v} s', it: 'NESSUN DATO · {v} s', pt: 'SEM DADOS · {v} s', zh: '无数据 · {v} 秒', ja: 'データなし · {v} 秒', ko: '데이터 없음 · {v}초' },
    'fan.dba_est': { es: '{v} dBA est.', en: '{v} dBA est.', fr: '{v} dBA estimés', it: '{v} dBA stim.', pt: '{v} dBA est.', zh: '估算 {v} dBA', ja: '推定 {v} dBA', ko: '예상 {v} dBA' },
    'fan.temp_hint': { es: 'A esta temperatura…', en: 'At this temperature…', fr: 'À cette température…', it: 'A questa temperatura…', pt: 'A esta temperatura…', zh: '在此温度…', ja: 'この温度で…', ko: '이 온도에서…' },
    'fan.speed_hint': { es: '…el ventilador gira a este porcentaje de su máximo', en: '…the fan spins at this percentage of its maximum', fr: '…le ventilateur tourne à ce pourcentage de son maximum', it: '…la ventola gira a questa percentuale del massimo', pt: '…a ventoinha gira a esta percentagem do máximo', zh: '…风扇以其最大值的这个百分比旋转', ja: '…ファンは最大値に対するこの割合で回転します', ko: '…팬이 최대값의 이 비율로 회전합니다' },
    'fan.speed_short': { es: '% vel', en: '% speed', fr: '% vitesse', it: '% vel.', pt: '% vel.', zh: '% 转速', ja: '% 速度', ko: '% 속도' },
    'fan.curve_aria': { es: 'Curva de ventilador {fan}', en: 'Fan curve for {fan}', fr: 'Courbe du ventilateur {fan}', it: 'Curva ventola {fan}', pt: 'Curva da ventoinha {fan}', zh: '{fan} 风扇曲线', ja: '{fan} のファンカーブ', ko: '{fan} 팬 커브' },
    'fan.acoustic_unavailable': { es: 'Acústica: sin estimación disponible.', en: 'Acoustics: no estimate available.', fr: 'Acoustique : aucune estimation disponible.', it: 'Acustica: nessuna stima disponibile.', pt: 'Acústica: sem estimativa disponível.', zh: '声学：无可用估算。', ja: '音響: 推定値はありません。', ko: '소음: 사용 가능한 추정치 없음.' },
    'fan.acoustic_estimated': { es: 'Acústica estimada del perfil editado: {dba} dBA. Si el firmware expone un sensor real de ruido, esta lectura puede reemplazar la estimación.', en: 'Estimated acoustics for the edited profile: {dba} dBA. If firmware exposes a real noise sensor, that reading can replace the estimate.', fr: 'Acoustique estimée du profil modifié : {dba} dBA. Si le firmware expose un vrai capteur de bruit, cette mesure peut remplacer l’estimation.', it: 'Acustica stimata del profilo modificato: {dba} dBA. Se il firmware espone un sensore reale di rumore, quella lettura può sostituire la stima.', pt: 'Acústica estimada do perfil editado: {dba} dBA. Se o firmware expuser um sensor real de ruído, essa leitura pode substituir a estimativa.', zh: '已编辑配置的估算噪声：{dba} dBA。如果固件提供真实噪声传感器，该读数可替代估算值。', ja: '編集中プロファイルの推定音響: {dba} dBA。ファームウェアが実ノイズセンサーを公開している場合、その値で推定を置き換えられます。', ko: '편집 중인 프로파일의 예상 소음: {dba} dBA. 펌웨어가 실제 소음 센서를 제공하면 해당 값으로 추정치를 대체할 수 있습니다.' },
    'chart.no_sample': { es: 'sin dato', en: 'no data', fr: 'pas de donnée', it: 'nessun dato', pt: 'sem dado', zh: '无数据', ja: 'データなし', ko: '데이터 없음' },
    'chart.now': { es: 'ahora', en: 'now', fr: 'maintenant', it: 'ora', pt: 'agora', zh: '现在', ja: '現在', ko: '지금' },
    'chart.ago_lt_min': { es: 'hace <1 min', en: '<1 min ago', fr: 'il y a <1 min', it: '<1 min fa', pt: 'há <1 min', zh: '<1 分钟前', ja: '<1分前', ko: '<1분 전' },
    'chart.ago_seconds': { es: 'hace {s} s', en: '{s} s ago', fr: 'il y a {s} s', it: '{s} s fa', pt: 'há {s} s', zh: '{s} 秒前', ja: '{s}秒前', ko: '{s}초 전' },
    'chart.ago_minutes': { es: 'hace {m} min', en: '{m} min ago', fr: 'il y a {m} min', it: '{m} min fa', pt: 'há {m} min', zh: '{m} 分钟前', ja: '{m}分前', ko: '{m}분 전' },
    'chart.ago_minutes_seconds': { es: 'hace {m} min {s} s', en: '{m} min {s} s ago', fr: 'il y a {m} min {s} s', it: '{m} min {s} s fa', pt: 'há {m} min {s} s', zh: '{m} 分 {s} 秒前', ja: '{m}分{s}秒前', ko: '{m}분 {s}초 전' },

    /* ---- config export / import (toasts) ---- */
    'config.exported': { es: 'Configuración exportada a {path}\n({items})', en: 'Configuration exported to {path}\n({items})', fr: 'Configuration exportée vers {path}\n({items})', it: 'Configurazione esportata in {path}\n({items})', pt: 'Configuração exportada para {path}\n({items})', zh: '配置已导出到 {path}\n（{items}）', ja: '設定を {path} にエクスポートしました\n（{items}）', ko: '구성을 {path}에 내보냈습니다\n({items})' },
    'config.export_cancelled': { es: 'Exportación cancelada', en: 'Export cancelled', fr: 'Exportation annulée', it: 'Esportazione annullata', pt: 'Exportação cancelada', zh: '导出已取消', ja: 'エクスポートをキャンセルしました', ko: '내보내기 취소됨' },
    'config.export_failed': { es: 'No se exportó: {err}', en: 'Not exported: {err}', fr: 'Non exporté : {err}', it: 'Non esportato: {err}', pt: 'Não exportado: {err}', zh: '未导出：{err}', ja: 'エクスポートされませんでした：{err}', ko: '내보내지 않음: {err}' },
    'config.import_cancelled': { es: 'Importación cancelada', en: 'Import cancelled', fr: 'Importation annulée', it: 'Importazione annullata', pt: 'Importação cancelada', zh: '导入已取消', ja: 'インポートをキャンセルしました', ko: '가져오기 취소됨' },
    'config.import_failed': { es: 'No se importó: {err}', en: 'Not imported: {err}', fr: 'Non importé : {err}', it: 'Non importato: {err}', pt: 'Não importado: {err}', zh: '未导入：{err}', ja: 'インポートされませんでした：{err}', ko: '가져오지 않음: {err}' },
    'config.imported': { es: 'Importado: {items} ✓\nAbre VENTILADORES → GUARDAR Y APLICAR para mandar las curvas al sistema.', en: 'Imported: {items} ✓\nOpen FANS → SAVE & APPLY to push the curves to the system.', fr: 'Importé : {items} ✓\nOuvrez VENTILATEURS → ENREGISTRER & APPLIQUER pour envoyer les courbes au système.', it: 'Importato: {items} ✓\nApri VENTOLE → SALVA E APPLICA per inviare le curve al sistema.', pt: 'Importado: {items} ✓\nAbre VENTOINHAS → GUARDAR E APLICAR para enviar as curvas ao sistema.', zh: '已导入：{items} ✓\n打开“风扇”→“保存并应用”将曲线发送到系统。', ja: 'インポートしました：{items} ✓\n「ファン」→「保存して適用」を開いてカーブをシステムに送信してください。', ko: '가져옴: {items} ✓\n"팬" → "저장 및 적용"을 열어 커브를 시스템에 전송하세요.' },
    'config.current_lang': { es: 'Idioma: {lang}', en: 'Language: {lang}', fr: 'Langue : {lang}', it: 'Lingua: {lang}', pt: 'Idioma: {lang}', zh: '语言：{lang}', ja: '言語：{lang}', ko: '언어: {lang}' },
    'config.notifications_failed': { es: 'No pude guardar notificaciones: {err}', en: 'Could not save notifications: {err}', fr: 'Impossible d\'enregistrer les notifications : {err}', it: 'Impossibile salvare le notifiche: {err}', pt: 'Não foi possível guardar notificações: {err}', zh: '无法保存通知：{err}', ja: '通知を保存できませんでした: {err}', ko: '알림을 저장할 수 없습니다: {err}' },
    'close.minimize': { es: 'Minimizar', en: 'Minimize', fr: 'Réduire', it: 'Riduci', pt: 'Minimizar', zh: '最小化', ja: '最小化', ko: '최소화' },
    'close.message': { es: '¿Qué quieres hacer con ROG Monitor?\n\nSalir detiene el monitor. Minimizar lo deja en la barra de tareas. Minimizar a bandeja oculta la ventana; si no hay bandeja, queda minimizada.', en: 'What do you want to do with ROG Monitor?\n\nQuit stops the monitor. Minimize keeps it in the taskbar. Minimize to tray hides the window; without a tray it stays minimized.', fr: 'Que voulez-vous faire avec ROG Monitor ?\n\nQuitter arrête le moniteur. Réduire le garde dans la barre des tâches. Réduire dans la zone de notification masque la fenêtre ; sans zone de notification, elle reste réduite.', it: 'Cosa vuoi fare con ROG Monitor?\n\nEsci ferma il monitor. Riduci lo lascia nella barra delle applicazioni. Riduci nella tray nasconde la finestra; senza tray resta ridotta a icona.', pt: 'O que queres fazer com o ROG Monitor?\n\nSair para o monitor. Minimizar mantém-no na barra de tarefas. Minimizar para a bandeja esconde a janela; sem bandeja, fica minimizada.', zh: '您想对 ROG Monitor 做什么？\n\n退出会停止监控。最小化会把它留在任务栏。最小化到托盘会隐藏窗口；没有托盘时窗口保持最小化。', ja: 'ROG Monitor をどうしますか？\n\n終了するとモニターを停止します。最小化するとタスクバーに残ります。トレイに最小化するとウィンドウを隠します。トレイがない場合は最小化のままになります。', ko: 'ROG Monitor를 어떻게 하시겠습니까?\n\n종료하면 모니터가 중지됩니다. 최소화하면 작업 표시줄에 남습니다. 트레이로 최소화하면 창이 숨겨지며, 트레이가 없으면 최소화 상태로 남습니다.' },
    'config.close_failed': { es: 'No se pudo cambiar, así que la ventana se cierra como antes. Inténtalo de nuevo.', en: 'That did not work, so closing the window behaves as before. Try again.', fr: 'Ça n’a pas marché, la fermeture reste comme avant. Réessayez.', it: 'Non ha funzionato, quindi la chiusura resta com’era. Riprova.', pt: 'Não deu para mudar, por isso fechar a janela funciona como antes. Tente de novo.', zh: '没改成，关闭窗口时仍和以前一样。请再试一次。', ja: '変更できなかったので、閉じたときの動作は元のままです。もう一度お試しください。', ko: '바꾸지 못해서 창 닫기는 전과 같아요. 다시 해 보세요.' },
    'config.close_saved_quit': { es: 'Listo: al cerrar la ventana, la app se cierra del todo.', en: 'Done. Closing the window now quits the app.', fr: 'C’est fait : fermer la fenêtre quitte maintenant l’application.', it: 'Fatto: ora chiudendo la finestra l’app si chiude del tutto.', pt: 'Pronto: agora, ao fechar a janela, a app fecha por completo.', zh: '好了：现在关闭窗口就会退出应用。', ja: '設定しました。ウィンドウを閉じるとアプリが終了します。', ko: '됐어요. 이제 창을 닫으면 앱이 완전히 꺼져요.' },
    'config.close_saved_minimize': { es: 'Listo: al cerrar la ventana, solo se minimiza.', en: 'Done. Closing the window now only minimizes it.', fr: 'C’est fait : fermer la fenêtre la réduit seulement.', it: 'Fatto: ora chiudendo la finestra si riduce solo a icona.', pt: 'Pronto: agora, ao fechar a janela, ela só fica minimizada.', zh: '好了：现在关闭窗口只会最小化。', ja: '設定しました。ウィンドウを閉じても最小化するだけになります。', ko: '됐어요. 이제 창을 닫으면 최소화만 돼요.' },
    'config.close_saved_tray': { es: 'Listo: al cerrar la ventana, se queda en la bandeja.', en: 'Done. Closing the window now leaves it in the tray.', fr: 'C’est fait : en fermant la fenêtre, l’application reste dans la zone de notification.', it: 'Fatto: chiudendo la finestra, l’app resta nella tray.', pt: 'Pronto: ao fechar a janela, a app fica na bandeja.', zh: '好了：现在关闭窗口后会留在托盘里。', ja: '設定しました。ウィンドウを閉じるとトレイに残ります。', ko: '됐어요. 이제 창을 닫으면 트레이에 남아요.' },
    'config.close_saved_ask': { es: 'Listo: cuando cierres la ventana, te preguntará qué hacer.', en: 'Done. It will ask you what to do when you close the window.', fr: 'C’est fait : à la fermeture de la fenêtre, on vous demandera quoi faire.', it: 'Fatto: quando chiudi la finestra, ti chiederà cosa fare.', pt: 'Pronto: quando fechar a janela, vai perguntar o que fazer.', zh: '好了：关闭窗口时会问你要怎么做。', ja: '設定しました。ウィンドウを閉じるときに、どうするか確認します。', ko: '됐어요. 창을 닫을 때 어떻게 할지 물어볼게요.' },
    'maint.status_checking': { es: 'Buscando actualización…', en: 'Checking for updates…', fr: 'Recherche de mises à jour…', it: 'Ricerca aggiornamenti…', pt: 'A procurar atualização…', zh: '正在检查更新…', ja: '更新を確認中…', ko: '업데이트 확인 중…' },
    'maint.status_check_failed': { es: 'No se pudo verificar: {err}', en: 'Could not check for updates: {err}', fr: 'Impossible de vérifier les mises à jour : {err}', it: 'Impossibile verificare aggiornamenti: {err}', pt: 'Não foi possível verificar atualizações: {err}', zh: '无法检查更新：{err}', ja: '更新を確認できませんでした: {err}', ko: '업데이트를 확인할 수 없습니다: {err}' },
    'maint.status_installing': { es: 'Hay {n} cambio(s). Instalando…', en: '{n} change(s) available. Installing…', fr: '{n} changement(s) disponible(s). Installation…', it: '{n} modifica/modifiche disponibili. Installazione…', pt: 'Há {n} alteração(ões). A instalar…', zh: '有 {n} 个更改。正在安装…', ja: '{n} 件の変更があります。インストール中…', ko: '변경 {n}개 있음. 설치 중…' },
    'maint.status_updated': { es: 'Actualizado y backend reiniciado ✓', en: 'Updated and backend restarted ✓', fr: 'Mis à jour et backend redémarré ✓', it: 'Aggiornato e backend riavviato ✓', pt: 'Atualizado e backend reiniciado ✓', zh: '已更新并重启后端 ✓', ja: '更新し、バックエンドを再起動しました ✓', ko: '업데이트 및 백엔드 재시작 완료 ✓' },
    'maint.status_updated_restart': { es: 'Actualizado. Cierra y vuelve a abrir la app para usar la versión nueva de Electron ✓', en: 'Updated. Close and reopen the app to use the new Electron version ✓', fr: 'Mis à jour. Fermez et rouvrez l’application pour utiliser la nouvelle version d’Electron ✓', it: 'Aggiornato. Chiudi e riapri l’app per usare la nuova versione di Electron ✓', pt: 'Atualizado. Feche e abra o app de novo para usar a nova versão do Electron ✓', zh: '已更新。关闭并重新打开应用以使用新版 Electron ✓', ja: '更新しました。新しい Electron を使うにはアプリを閉じて開き直してください ✓', ko: '업데이트 완료. 새 Electron 버전을 쓰려면 앱을 닫았다가 다시 여세요 ✓' },
    'maint.status_updated_npm_failed': { es: 'Actualizado, pero no se pudieron instalar las dependencias de la app. Ejecuta: npm --prefix desktop ci', en: 'Updated, but the app dependencies could not be installed. Run: npm --prefix desktop ci', fr: 'Mis à jour, mais les dépendances de l’application n’ont pas pu être installées. Exécutez : npm --prefix desktop ci', it: 'Aggiornato, ma non è stato possibile installare le dipendenze dell’app. Esegui: npm --prefix desktop ci', pt: 'Atualizado, mas não foi possível instalar as dependências do app. Execute: npm --prefix desktop ci', zh: '已更新，但无法安装应用依赖。请运行：npm --prefix desktop ci', ja: '更新しましたが、アプリの依存関係をインストールできませんでした。次を実行してください: npm --prefix desktop ci', ko: '업데이트했지만 앱 의존성을 설치하지 못했습니다. 실행: npm --prefix desktop ci' },
    'maint.status_current': { es: 'Ya estás al día ✓', en: 'Already up to date ✓', fr: 'Déjà à jour ✓', it: 'Già aggiornato ✓', pt: 'Já está atualizado ✓', zh: '已是最新 ✓', ja: 'すでに最新です ✓', ko: '이미 최신 상태 ✓' },
    'maint.status_reinstalling': { es: 'Reinstalando dependencias…', en: 'Reinstalling dependencies…', fr: 'Réinstallation des dépendances…', it: 'Reinstallazione dipendenze…', pt: 'A reinstalar dependências…', zh: '正在重新安装依赖…', ja: '依存関係を再インストール中…', ko: '종속성 재설치 중…' },
    'maint.status_reinstalled': { es: 'Reinstalado y backend reiniciado ✓', en: 'Reinstalled and backend restarted ✓', fr: 'Réinstallé et backend redémarré ✓', it: 'Reinstallato e backend riavviato ✓', pt: 'Reinstalado e backend reiniciado ✓', zh: '已重新安装并重启后端 ✓', ja: '再インストールし、バックエンドを再起動しました ✓', ko: '재설치 및 백엔드 재시작 완료 ✓' },
    'maint.status_uninstalling': { es: 'Desinstalando… (puede pedir contraseña)', en: 'Uninstalling… (may ask for your password)', fr: 'Désinstallation… (peut demander votre mot de passe)', it: 'Disinstallazione… (può chiedere la password)', pt: 'A desinstalar… (pode pedir senha)', zh: '正在卸载…（可能要求输入密码）', ja: 'アンインストール中…（パスワードを求められる場合があります）', ko: '제거 중… (비밀번호를 요청할 수 있음)' },
    'maint.status_uninstalled': { es: 'Desinstalado. La app se cerrará…', en: 'Uninstalled. The app will close…', fr: 'Désinstallé. L\'app va se fermer…', it: 'Disinstallato. L\'app si chiuderà…', pt: 'Desinstalado. A app vai fechar…', zh: '已卸载。应用将关闭…', ja: 'アンインストールしました。アプリを閉じます…', ko: '제거 완료. 앱이 닫힙니다…' },
    'maint.status_error': { es: 'Error: {err}', en: 'Error: {err}', fr: 'Erreur : {err}', it: 'Errore: {err}', pt: 'Erro: {err}', zh: '错误：{err}', ja: 'エラー: {err}', ko: '오류: {err}' },

    /* ---- theme picker ---- */
    'theme.neon.name': { es: 'Neón', en: 'Neon', fr: 'Néon', it: 'Neon', pt: 'Neon', zh: '霓虹', ja: 'ネオン', ko: '네온' },
    'theme.neon.desc': { es: 'Neón sobre negro puro (predeterminado)', en: 'Pure-black neon (default)', fr: 'Néon sur noir pur (par défaut)', it: 'Neon su nero puro (predefinito)', pt: 'Neon sobre preto puro (padrão)', zh: '纯黑霓虹（默认）', ja: 'ピュアブラックネオン（既定）', ko: '퓨어 블랙 네온(기본)' },
    'theme.dark.name': { es: 'Oscuro', en: 'Dark', fr: 'Sombre', it: 'Scuro', pt: 'Escuro', zh: '深色', ja: 'ダーク', ko: '어둡게' },
    'theme.dark.desc': { es: 'Gris pizarra neutro', en: 'Neutral dark slate', fr: 'Ardoise sombre neutre', it: 'Ardesia scura neutra', pt: 'Ardósia escura neutra', zh: '中性深灰', ja: 'ニュートラルダーク', ko: '뉴트럴 다크' },
    'theme.light.name': { es: 'Claro', en: 'Light', fr: 'Clair', it: 'Chiaro', pt: 'Claro', zh: '浅色', ja: 'ライト', ko: '밝게' },
    'theme.light.desc': { es: 'Superficie clara nítida', en: 'Crisp light surface', fr: 'Surface claire nette', it: 'Superficie chiara nitida', pt: 'Superfície clara nítida', zh: '清晰浅色', ja: 'クリアライト', ko: '선명한 라이트' },

    /* ---- kill process (toasts) ---- */
    'proc.kill_failed': { es: 'No se pudo: {err}', en: 'Could not: {err}', fr: 'Impossible : {err}', it: 'Impossibile: {err}', pt: 'Não foi possível: {err}', zh: '无法执行：{err}', ja: '実行できませんでした：{err}', ko: '실행할 수 없습니다: {err}' },

    /* ---- export events (toasts) ---- */
    'events.exported': { es: 'Eventos guardados en {path}', en: 'Events saved to {path}', fr: 'Événements enregistrés dans {path}', it: 'Eventi salvati in {path}', pt: 'Eventos guardados em {path}', zh: '事件已保存到 {path}', ja: 'イベントを {path} に保存しました', ko: '이벤트를 {path}에 저장했습니다' },
    'events.export_failed': { es: 'No se exportó: {err}', en: 'Not exported: {err}', fr: 'Non exporté : {err}', it: 'Non esportato: {err}', pt: 'Não exportado: {err}', zh: '未导出：{err}', ja: 'エクスポートされませんでした：{err}', ko: '내보내지 않음: {err}' },
  });
}

let lastStats = null;
let gpuBusy = false;
// Power profile marked after a click, over the 1 Hz stream. It always expires: 20 s while the
// switch is in flight, then 5 s over the reply (the stream value is cached for 3 s).
let pendingProfile = null;   // { profile, until }; profile '' = active one unknown, mark none
let profileClick = 0;        // only the reply to the newest click counts
const PROFILE_IN_FLIGHT_MS = 20000;
const PROFILE_REPLY_MS = 5000;
function holdProfile(profile, ms) {
  pendingProfile = { profile, until: Date.now() + ms };
  showProfile(lastStats?.ppd_profile);
}
function showProfile(streamProfile) {
  if (pendingProfile && Date.now() >= pendingProfile.until) pendingProfile = null;
  const shown = pendingProfile ? pendingProfile.profile : normalizeProfile(streamProfile);
  document.querySelectorAll('#profile-seg button').forEach((b) =>
    setSegActive(b, b.dataset.profile === shown));
  if (typeof v25Shell !== 'undefined' && v25Shell) v25Shell.setProfile(shown, true);
}
// PowerProfilesDaemon usa power-saver/balanced/performance; algunos equipos
// reportan el perfil ASUS "quiet". Normalizamos para comparar contra los botones.
function normalizeProfile(p) {
  return p === 'quiet' ? 'power-saver' : p;
}
// a11y: the selected item of a segment is not shown by colour alone: .active + aria-pressed.
// Touches the DOM only when it changes (update() runs every second).
function setSegActive(btn, on) {
  btn.classList.toggle('active', on);
  const v = on ? 'true' : 'false';
  if (btn.getAttribute('aria-pressed') !== v) btn.setAttribute('aria-pressed', v);
}
let auraState = null;
let auraBootstrapped = false;
let auraProfileSelection = '';
// Efecto elegido: fuente de verdad en JS. Antes dependía del <select> oculto
// y si el valor no existía como <option> caía en silencio a 'static'.
let auraSelectedEffect = '';
// Firma del último render: el bloque Aura solo se reconstruye cuando cambia
// algo real. Reconstruirlo cada segundo destruía los chips entre el mousedown
// y el mouseup y se comía los clics.
let lastAuraSig = '';
let musicModeActive = false;
let auraDirty = false;
let auraFocused = false;
let auraApplying = false;
let auraReadSeq = 0;
let auraMusicPicked = false; // the Music segment is the chosen mode
let musicWanted = false; // the last choice was Music: another one made while it starts wins
let musicStarting = null; // the start that is out
let auraLitBrightness = 'high'; // what a mode lights the keyboard with after Off
let auraRefused = null; // { mode, detail } of the apply the keyboard did not take
let benchmarkResult = null; // the last result that worked: it stays exportable after a failed run
let benchBusy = false;
let benchRun = { state: 'idle', kind: '', started: 0, total: 0, gpuTools: false };

// v10: historial completo por corrida (V2). Migra el viejo formato simple.
function _loadBenchmarkHistory() {
  const v2 = localStorage.getItem('benchmarkHistoryV2');
  if (v2) { try { return JSON.parse(v2); } catch (e) { /* fallback */ } }
  // migrar el viejo texto plano → structs mínimos sin samples
  const old = localStorage.getItem('benchmarkHistory');
  if (old) {
    try {
      const arr = JSON.parse(old);
      return arr.map((item) => ({
        id: `legacy-${item.when || Date.now()}`,
        kind: item.kind || 'cpu',
        label: item.label || 'CPU',
        started_at: null,
        when: item.when || '',
        seconds: null,
        tool: null,
        summary: null,
        _legacyText: item.summary || '',
      }));
    } catch (e) { /* ignore */ }
  }
  return [];
}

let benchmarkHistory = _loadBenchmarkHistory();
const AURA_PRIMARY_EFFECTS = ['static', 'breathe', 'rainbow-cycle', 'rainbow-wave', 'stars'];

/* ---------- themes ---------- */

const THEMES = [
  ['neon',  'Neon',  'Pure-black neon (default)', ['#000000', '#ff2fd6']],
  ['dark',  'Dark',  'Neutral dark slate',        ['#222226', '#78aeed']],
  ['light', 'Light', 'Crisp light surface',       ['#fafafb', '#1c71d8']],
];

const prefersDark = window.matchMedia('(prefers-color-scheme: dark)');

// Migrate legacy v24 theme identifiers cleanly to the 3 v25 themes (neon, dark, light).
function knownTheme(id, modeHint) {
  if (THEMES.some(([t]) => t === id)) return id;
  if (modeHint === 'light') return 'light';
  return 'neon';
}

function appearance() {
  const mode = localStorage.getItem('mode') || 'dark';
  const theme = knownTheme(localStorage.getItem('theme'), mode);
  return { theme, mode };
}

function applyAppearance() {
  const { theme, mode } = appearance();
  const realTheme = mode === 'system'
    ? (prefersDark.matches ? (theme === 'light' ? 'neon' : theme) : 'light')
    : mode === 'light'
      ? 'light'
      : (theme === 'light' ? 'neon' : theme);
  document.documentElement.dataset.theme = realTheme;
  delete document.documentElement.dataset.mode;
  document.querySelectorAll('#mode-seg button').forEach((b) =>
    setSegActive(b, b.dataset.mode === mode));
  document.querySelectorAll('.theme-card').forEach((c) => {
    setSegActive(c, c.dataset.theme ? c.dataset.theme === realTheme : mode === 'system');
    const def = THEMES.find(([id]) => id === c.dataset.theme);
    if (def) {
      const [bg, accent] = def[3];
      const swatch = c.querySelector('.swatch');
      swatch.style.background = bg;
      swatch.querySelectorAll('i').forEach((i, idx) => {
        i.style.background = idx === 0 ? accent : accent + '55';
      });
    }
  });
  if (typeof window.RogV25Shell?.onThemeChanged === 'function') {
    window.RogV25Shell.onThemeChanged(realTheme);
  }
  if (lastStats) update(lastStats);
}

let persistedSettings = null;
let settingsLangHydrating = false;

function lsGet(key) {
  return window.RogUiUtils.lsGet(key);
}

function lsSet(key, value) {
  return window.RogUiUtils.lsSet(key, value);
}

function lsJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
}

function mergeSettingsPatch(base, patch) {
  const next = { ...(base || {}) };
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === 'appearance' && value && typeof value === 'object') {
      next.appearance = { ...(next.appearance || {}), ...value };
    } else {
      next[key] = value;
    }
  }
  return next;
}

function currentAppearanceForSettings(extra = {}) {
  const savedZoom = parseFloat(lsGet('zoomLevel') || '0');
  return {
    ...appearance(),
    zoom_level: Number.isFinite(savedZoom) ? savedZoom : 0,
    ...extra,
  };
}

async function saveUiSettings(patch) {
  persistedSettings = mergeSettingsPatch(persistedSettings, patch);
  if (!window.rog?.saveSettings) return { ok: false, err: 'settings IPC unavailable' };
  const res = await window.rog.saveSettings(patch);
  if (res && res.ok) persistedSettings = mergeSettingsPatch(persistedSettings, res);
  return res;
}

function collectLocalPrefsMigration(settings) {
  const patch = { ui_prefs_migrated: true };
  const theme = lsGet('theme');
  const mode = lsGet('mode');
  const zoomRaw = lsGet('zoomLevel');
  const appearancePatch = {};
  if (theme) appearancePatch.theme = theme;
  if (mode) appearancePatch.mode = mode;
  if (zoomRaw !== null) {
    const zoom = parseFloat(zoomRaw);
    if (Number.isFinite(zoom)) appearancePatch.zoom_level = zoom;
  }
  if (Object.keys(appearancePatch).length) {
    patch.appearance = { ...(settings?.appearance || {}), ...appearancePatch };
  }

  const layout = lsJson('dashboardLayout');
  if (layout && Array.isArray(layout.order) && Array.isArray(layout.hidden)) {
    patch.dashboard_layout = layout;
  }
  const editModeRaw = lsGet('dashboardEditMode');
  if (editModeRaw !== null) patch.dashboard_edit_mode = editModeRaw === '1';

  const auraDraft = lsJson('auraDraft');
  if (auraDraft && typeof auraDraft === 'object') patch.aura_draft = auraDraft;
  return patch;
}

function applyPersistedSettings(settings) {
  if (!settings || typeof settings !== 'object') return;
  const app = settings.appearance || {};
  if (app.theme) lsSet('theme', app.theme);
  if (app.mode) lsSet('mode', app.mode);
  if (Number.isFinite(Number(app.zoom_level))) {
    const level = Number(app.zoom_level);
    lsSet('zoomLevel', String(level));
    if (window.rog?.zoomTo) window.rog.zoomTo(level);
  }
  if (settings.lang && window.i18n?.LANGS?.includes(settings.lang) && window.i18n.get() !== settings.lang) {
    settingsLangHydrating = true;
    window.i18n.set(settings.lang);
    setTimeout(() => { settingsLangHydrating = false; }, 0);
  }
  applyAppearance();
}

/* The CPU watts cell is highlighted at the user's own alert threshold (Alerts /
   Thresholds), not at a number that only fits one laptop. */
function cpuPowerWarnW() {
  const v = Number(persistedSettings?.alerts?.cpu_power_warn);
  return Number.isFinite(v) && v > 0 ? v : 140;
}

const rogSettingsReady = (async () => {
  if (!window.rog?.getSettings) return null;
  try {
    const res = await window.rog.getSettings();
    if (!res || !res.ok) return null;
    persistedSettings = res;
    if (!res.ui_prefs_migrated) {
      const patch = collectLocalPrefsMigration(res);
      const saved = await saveUiSettings(patch);
      persistedSettings = saved && saved.ok
        ? mergeSettingsPatch(persistedSettings, saved)
        : mergeSettingsPatch(persistedSettings, patch);
    }
    applyPersistedSettings(persistedSettings);
    return persistedSettings;
  } catch (err) {
    recordLocalError('settings-load-failed', { message: err && err.message ? err.message : String(err) });
    return null;
  }
})();

window.rogPrefs = {
  ready: rogSettingsReady,
  get: () => persistedSettings,
  save: saveUiSettings,
};

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/* ---------- helpers ---------- */

// Formatos puros en widget-status-view.js (null/'' /NaN => '--', nunca un 0 falso)
const SV = window.RogStatusView;
const { fmtNum: fmt, fmtUptime, clampPct } = SV;

function fmtGbFromMb(value, digits = 1) {
  return value === null || value === undefined || Number.isNaN(value)
    ? '--'
    : `${fmt(Number(value) / 1024, digits)} GiB`;
}

function fmtGbPairFromMb(used, total, digits = 1) {
  return total === null || total === undefined || Number.isNaN(total)
    ? '--'
    : `${used == null ? '--' : fmt(Number(used) / 1024, digits)}/${fmt(Number(total) / 1024, 0)} GiB`;
}

function fmtMb(value) {
  return value === null || value === undefined || Number.isNaN(value)
    ? '--'
    : `${Math.round(Number(value))} MiB`;
}

// Contrato con CSS (Agente A2): #cpu-temp/#gpu-temp SIEMPRE deben llevar
// exactamente una de estas 4 clases — el color lo decide el CSS por nivel,
// nunca lo forzamos por JS (ver update()).
//   t-cold      temp < lo
//   t-normal    lo <= temp < mid
//   t-hot       mid <= temp < hi
//   t-critical  temp >= hi
function tempClass(temp, limits) {
  return window.RogUiUtils.tempClass(temp, limits);
}

let toastTimer = null;
// kind: 'ok' (default) | 'warn' | 'err'. action opcional {label, onClick}: botón
// (p. ej. Deshacer) y el toast dura 6 s en vez de 5.
function toast(message, kind, action) {
  const el = $('toast');
  const k = kind || 'ok';
  // rebuild inner HTML for icon + message slots
  el.innerHTML = '<span class="toast-icon"></span><span class="toast-msg"></span>';
  el.querySelector('.toast-msg').textContent = message;
  el.classList.remove('hidden', 'toast-ok', 'toast-warn', 'toast-err');
  el.classList.add('toast-' + k);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.addEventListener('click', () => { clearTimeout(toastTimer); el.classList.add('hidden'); action.onClick(); });
    el.appendChild(b);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), action ? 6000 : 5000);
}

/* ---------- charts ---------- */

// Estado por canvas para el hover: la serie dibujada y su mapeo x/y, para
// poder redibujar con crosshair y saber qué valor hay bajo el cursor.
const chartState = new Map();

/* Historial configurable (F4-04..06): catálogo de gráficas y lista elegida por el
   usuario (cuáles y en qué orden), guardada en localStorage 'histCharts'. Cada entrada:
   key de la serie del snapshot -> [color CSS, opts de drawChart, clave i18n].
   Catálogo y helpers puros: charts-catalog.js (con tests). */
const { CHART_CATALOG, HIST_PRESETS, chartTail, chartRange, chartRuns, chartIndexAt, agoText } = window.RogChartsCatalog;

const CE = window.RogChartEditor;   // lista/orden/toggle/presets: chart-editor-model.js (puro, con tests)
const CHART_KEYS = Object.keys(CHART_CATALOG);

/* Lista válida guardada: solo claves PROPIAS del catálogo, sin repetidas, ≥1; corrupta → temperatura. */
function histCharts(saved) { return CE.normalizeChartList(saved, CHART_KEYS, HIST_PRESETS.temp); }

let histList = histCharts(lsGet('histCharts') || (lsGet('histMode') === 'usage' ? HIST_PRESETS.usage : null));

/* Dibuja la serie `key` en `canvas` (tarjeta del historial). */
function drawHistChart(canvas, key, series, sys) {
  const [color, opts] = CHART_CATALOG[key];
  drawChart(canvas, series[key], cssVar(color), opts.maxKey ? { ...opts, max: sys[opts.maxKey] } : opts);
}

function setHistCharts(list) {
  histList = histCharts(list);
  lsSet('histCharts', JSON.stringify(histList));
  const row = document.querySelector('#history-block .chart-row');
  row.innerHTML = histList.map((k) =>
    `<div class="chart"><label data-i18n="${CHART_CATALOG[k][2]}">${escapeHtml(t(CHART_CATALOG[k][2]))}</label><canvas id="chart-${k}"></canvas></div>`).join('');
  histList.forEach((k) => wireChartHover(`chart-${k}`, CHART_CATALOG[k][1].unit));
  // el botón rápido alterna entre los dos conjuntos predefinidos
  const btn = $('hist-mode');
  btn.dataset.i18n = CE.presetOf(histList, HIST_PRESETS) === 'usage' ? 'chart.mode_temp' : 'chart.mode_usage';
  btn.textContent = t(btn.dataset.i18n);
  window.RogChartEditorUI?.sync();   // repinta el editor (chart-editor-ui.js)
  if (lastStats) update(lastStats);
}

function drawChart(canvas, values, color, opts = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  // Contrato C2: usa --chart-grid si A-VISUAL lo define; cae a --hair como fallback.
  ctx.strokeStyle = cssVar('--chart-grid') || cssVar('--hair');
  ctx.lineWidth = 1;
  for (let i = 1; i <= 3; i++) {
    ctx.beginPath();
    ctx.moveTo(0, (h / 4) * i);
    ctx.lineTo(w, (h / 4) * i);
    ctx.stroke();
  }

  if (!values || values.length < 2) { chartState.delete(canvas.id); return; }
  // opts.keepAll: serie ya submuestreada (historial a largo plazo, ≤300 cubos): no recortar
  const data = opts.keepAll ? chartTail(values, values.length) : chartTail(values, Math.max(60, Math.floor(w / 4)));
  const range = chartRange(data, opts.fromZero, opts.max);
  if (!range) { chartState.delete(canvas.id); return; }  // solo huecos (dGPU dormida)
  const { lo, hi } = range;
  const pad = 8;
  const x = (i) => (i / (data.length - 1)) * w;
  const y = (v) => (h - 12) - pad - ((v - lo) / (hi - lo)) * ((h - 12) - pad * 2);
  chartState.set(canvas.id, { data, color, opts, w, h, lo, hi });

  const runs = chartRuns(data);
  ctx.fillStyle = window.RogUiUtils.areaFill(ctx, 0, h, color, '55');
  for (const [a, b] of runs) {
    if (b === a) continue;
    ctx.beginPath();
    ctx.moveTo(x(a), h - 12);
    for (let i = a; i <= b; i++) ctx.lineTo(x(i), y(data[i]));
    ctx.lineTo(x(b), h - 12);
    ctx.closePath();
    ctx.fill();
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  for (const [a, b] of runs) {
    if (b === a) {                      // muestra aislada entre huecos: punto
      ctx.fillStyle = color;
      ctx.beginPath();
      window.RogUiUtils.dot(ctx, x(a), y(data[a]), 1.6);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    for (let i = a; i <= b; i++) (i === a ? ctx.moveTo(x(i), y(data[i])) : ctx.lineTo(x(i), y(data[i])));
    ctx.stroke();
  }

  ctx.fillStyle = cssVar('--dim');
  ctx.font = '11px monospace';
  ctx.textAlign = 'right';
  ctx.fillText(hi.toFixed(0), 22, 11);
  ctx.fillText(lo.toFixed(0), 22, h - 14);
  // time axis: one sample per second (opts.axisLeft sets it for buckets of another length)
  const mins = Math.round(data.length / 60);
  ctx.textAlign = 'left';
  ctx.fillText(opts.axisLeft || (mins >= 1 ? t('chart.ago_minutes', { m: mins }) : t('chart.ago_lt_min')), 2, h - 2);
  ctx.textAlign = 'right';
  ctx.fillText(t('chart.now'), w - 2, h - 2);
  // último valor: si la muestra más reciente es un hueco, "--" en gris (no un dato viejo)
  const last = data[data.length - 1];
  ctx.fillStyle = Number.isFinite(last) ? color : cssVar('--dim');
  ctx.font = 'bold 13px monospace';
  ctx.fillText(Number.isFinite(last) ? last.toFixed(1) : '--', w - 6, 14);
  ctx.textAlign = 'left';

  if (chartHover.canvasId === canvas.id) drawChartCrosshair(canvas);
}

/* hover sobre las gráficas: crosshair + valor y hace cuántos segundos */

const chartHover = { canvasId: null, px: 0 };

function drawChartCrosshair(canvas) {
  const state = chartState.get(canvas.id);
  if (!state) return;
  const { data, color, w, h, lo, hi } = state;
  const i = chartIndexAt(state, chartHover.px);
  const pad = 8;
  const cx = (i / (data.length - 1)) * w;
  const hasVal = Number.isFinite(data[i]);
  const cy = hasVal ? (h - 12) - pad - ((data[i] - lo) / (hi - lo)) * ((h - 12) - pad * 2) : 0;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.strokeStyle = cssVar('--dim');
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, 2);
  ctx.lineTo(cx, h - 12);
  ctx.stroke();
  ctx.setLineDash([]);
  if (!hasVal) { ctx.restore(); return; }
  ctx.fillStyle = color;
  ctx.beginPath();
  window.RogUiUtils.dot(ctx, cx, cy, 3.5);
  ctx.fill();
  ctx.strokeStyle = cssVar('--bg');
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}

function wireChartHover(canvasId, unit) {
  const canvas = $(canvasId);
  const tip = $('chart-tip');
  canvas.addEventListener('mousemove', (e) => {
    const state = chartState.get(canvasId);
    if (!state) return;
    const rect = canvas.getBoundingClientRect();
    chartHover.canvasId = canvasId;
    chartHover.px = e.clientX - rect.left;
    const i = chartIndexAt(state, chartHover.px);
    // una muestra por segundo: la distancia al final ES la antigüedad
    const v = state.data[i];
    const back = state.data.length - 1 - i;
    tip.textContent = `${Number.isFinite(v) ? `${v.toFixed(1)} ${state.opts.unit || unit}` : t('chart.no_sample')} · ${state.opts.agoFn ? state.opts.agoFn(back) : agoText(back)}`;
    tip.classList.remove('hidden');
    const tw = tip.offsetWidth;
    const left = Math.min(Math.max(e.clientX - tw / 2, 6), window.innerWidth - tw - 6);
    tip.style.left = `${left}px`;
    tip.style.top = `${rect.top - 30}px`;
    drawChart(canvas, state.data, state.color, state.opts);
  });
  canvas.addEventListener('mouseleave', () => {
    chartHover.canvasId = null;
    tip.classList.add('hidden');
    const state = chartState.get(canvasId);
    if (state) drawChart(canvas, state.data, state.color, state.opts);
  });
}

/* ---------- fans ---------- */

/* Aspas en su propio <svg> (.fan-blades) girado por CSS transform: el compositor lo
   anima sin repintar. Antes giraba un <g> interno y cada fotograma repintaba el SVG:
   ~22 % de CPU con la ventana visible (medido en F0-09/D-02). Aro y buje, estáticos encima. */
/* Animación de ventiladores: fluida (por defecto) o ahorro (a saltos, ~40 puntos menos de CPU). */
function fanEco() { return lsGet('fanAnimEco') === '1'; }
function applyFanAnim() { document.documentElement.classList.toggle('fan-eco', fanEco()); }
document.addEventListener('DOMContentLoaded', () => {
  applyFanAnim();
  const box = document.getElementById('set-fan-eco');
  if (!box) return;
  box.checked = fanEco();
  box.addEventListener('change', (e) => { lsSet('fanAnimEco', e.target.checked ? '1' : '0'); applyFanAnim(); });
});

const FAN_SVG = `
<div class="fan-icon">
  <svg class="fan-blades" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M32 32 L32 7 A25 25 0 0 1 49 16 Z" fill="var(--dim)"/>
    <path d="M32 32 L53 22 A25 25 0 0 1 51 46 Z" fill="var(--dim)"/>
    <path d="M32 32 L44 53 A25 25 0 0 1 20 53 Z" fill="var(--dim)"/>
    <path d="M32 32 L13 47 A25 25 0 0 1 11 23 Z" fill="var(--dim)"/>
    <path d="M32 32 L15 13 A25 25 0 0 1 32 7 Z" fill="var(--hair)"/>
  </svg>
  <svg class="fan-frame" viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="29" fill="none" stroke="var(--hair)" stroke-width="2"/>
    <circle cx="32" cy="32" r="6" fill="var(--accent)"/>
  </svg>
</div>`;

/* v17-D: grab-to-pause — track which fan widgets are being dragged */
const _fanGrabbed = new Set();
let _fanResumeWired = false;

function renderFans(fans) {
  const host = $('fans');
  if (host.childElementCount !== fans.length) {
    host.innerHTML = fans.map((f, i) => `
      <div class="fan" id="fan-${i}">
        ${FAN_SVG}
        <div class="rpm">--</div>
        <label></label>
        <div class="pct"></div>
      </div>`).join('');

    // v17-D: wire grab-to-pause on every fan widget
    fans.forEach((_f, i) => {
      const el = $(`fan-${i}`);
      el.addEventListener('mousedown', () => {
        _fanGrabbed.add(i);
        const g = el.querySelector('.fan-blades');
        if (g) g.style.animationPlayState = 'paused';
      });
    });
    if (!_fanResumeWired) {   // una sola vez: antes se sumaba un listener cada vez que cambiaba nº de ventiladores
      _fanResumeWired = true;
      document.addEventListener('mouseup', () => {
        _fanGrabbed.forEach((i) => {
          const el = $(`fan-${i}`);
          if (!el) return;
          const g = el.querySelector('.fan-blades');
          // Only resume if fan is actually spinning (rpm > 0)
          if (g && el.dataset.fanRpm > 0) g.style.animationPlayState = 'running';
        });
        _fanGrabbed.clear();
      }, { passive: true });
    }
  }
  fans.forEach((fan, i) => {
    const el = $(`fan-${i}`);
    const fv = SV.fanView(fan);   // rpm null = sin lectura (no PARADO); rpm 0 = parado
    el.dataset.fanRpm = fan.rpm ?? '';  // v17-D: store rpm for resume logic
    el.classList.toggle('fan-no-reading', fv.state === 'nodata');
    el.querySelector('.rpm').textContent = fv.rpm;
    el.querySelector('label').textContent = String(fan.label || '').replace('_fan', '').toUpperCase();
    el.querySelector('.pct').textContent = fv.pct;
    const g = el.querySelector('.fan-blades');
    // Don't override animationPlayState if the user is currently grabbing this fan
    if (!_fanGrabbed.has(i)) {
      if (fv.state === 'spinning') {
        g.style.animationDuration = Math.max(fanEco() ? 0.8 : 0.15, 60 / (fan.rpm / 25)).toFixed(2) + 's';
        g.style.animationPlayState = 'running';
      } else {
        g.style.animationPlayState = 'paused';
      }
    }
  });
}

/* ---------- aura / rgb ---------- */

function normalizeHex(value, fallback = 'ff5500') {
  const clean = String(value || fallback).replace('#', '').trim().toLowerCase();
  return /^[0-9a-f]{6}$/.test(clean) ? clean : fallback;
}

function auraDraftStorageKey() {
  return 'auraDraft';
}

function saveAuraDraft(state) {
  try { localStorage.setItem(auraDraftStorageKey(), JSON.stringify(state)); } catch (_) {}
  scheduleAuraDraftSave(state);
}

function loadAuraDraft() {
  const cfgDraft = window.rogPrefs?.get()?.aura_draft;
  if (cfgDraft && Object.keys(cfgDraft).length) return cfgDraft;
  try { return JSON.parse(localStorage.getItem(auraDraftStorageKey()) || 'null'); } catch (_) { return null; }
}

let auraDraftSaveTimer = null;
function scheduleAuraDraftSave(state) {
  if (!window.rogPrefs?.save) return;
  clearTimeout(auraDraftSaveTimer);
  auraDraftSaveTimer = setTimeout(() => {
    window.rogPrefs.save({ aura_draft: state }).catch(() => {});
  }, 500);
}

function fillSelect(el, items, selectedValue, placeholder = '') {
  const current = items.some((item) => item.value === selectedValue) ? selectedValue : (items[0]?.value || '');
  el.innerHTML = '';
  if (!items.length && placeholder) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = placeholder;
    el.appendChild(option);
    el.disabled = true;
    return;
  }
  el.disabled = false;
  items.forEach((item) => {
    const option = document.createElement('option');
    option.value = item.value;
    option.textContent = item.label;
    el.appendChild(option);
  });
  el.value = current;
}

function auraEffects() {
  return auraState?.asus?.effects || [];
}


// The segment that is chosen: Off and Music are not effects of the keyboard.
function auraChosenMode(effect) {
  if ($('aura-brightness').value === 'off') return 'off';
  return auraMusicPicked ? 'music' : effect;
}

// One segment per mode this keyboard has, then Off.
function renderModeGrid(selectedValue) {
  const host = $('aura-mode-grid');
  const tiles = (auraState?.mode_grid || []).filter((tile) => tile.supported && tile.kind !== 'future');
  if (!tiles.length) {
    host.innerHTML = `<span class="dim">${escapeHtml(t('aura.no_modes'))}</span>`;
    return;
  }
  if (auraState.asus?.brightness_levels?.includes('off') !== false) tiles.push({ id: 'off', kind: 'off', supported: true });
  // the segments are rebuilt on every choice; the keyboard stays on the one it was on
  const focused = host.contains?.(document.activeElement) ? document.activeElement.dataset.mode : null;
  const chosen = auraChosenMode(selectedValue);
  host.innerHTML = tiles.map((tile) => {
    const isActive = tile.id === chosen && tile.supported;
    const stateClass = isActive ? 'mode-active' : 'mode-idle';
    // a11y: the active mode also via aria-pressed (not only the .mode-active colour).
    return `<button type="button" class="mode-tile ${stateClass}" data-mode="${escapeHtml(tile.id)}" data-kind="${escapeHtml(tile.kind)}" aria-pressed="${isActive}">${escapeHtml(modeLabel(tile.id, tile.label))}</button>`;
  }).join('');
  if (focused) host.querySelector(`[data-mode="${focused}"]`)?.focus();
}

function modeLabel(id, fallback) {
  const key = `lights.mode.${id}`;
  const text = t(key);
  return text === key ? fallback : text;
}

function renderAuraEffectControls(selectedValue) {
  const selected = selectedValue || auraSelectedEffect || $('aura-effect').value || 'static';
  renderModeGrid(selected);
  // La cuadrícula de 9 modos (#aura-mode-grid) es el ÚNICO selector de efectos.
  // La sección "Mas efectos ASUS" (#aura-extra-wrap) fue eliminada en v10 (A2).
}

function currentAuraFormState() {
  return {
    driver: 'asus',
    effect: auraSelectedEffect || $('aura-effect').value || 'static',
    colour: normalizeHex($('aura-colour').value),
    colour2: normalizeHex($('aura-colour2').value, '000000'),
    speed: $('aura-speed').value || 'med',
    direction: $('aura-direction').value || 'right',
    brightness: $('aura-brightness').value || 'high',
    // Music-mode options (Python ignores them when applying; they travel in the draft).
    music_zones: $('aura-music-zones').checked,
    music_rainbow: $('aura-music-rainbow').checked,
    music_sensitivity: Number($('aura-music-sens').value) || 100,
    music_band: $('aura-music-band').value || 'auto',
    music_external: $('aura-music-external').checked,
  };
}

// Lower edge of each position of the band slider; the band reaches 8/3 above it (60 to 160 Hz).
const BAND_STEPS = [40, 60, 80, 110, 150, 200, 280, 380, 520, 700, 950, 1300, 1800, 2500, 3400, 4100];
const BAND_STEP_KEY = 'auraBandStep';
let auraBandStep = 1;
let auraAxis = null; // the range of the live bars, as the engine reports it

function bandAt(step) {
  return { low_hz: BAND_STEPS[step], high_hz: Math.round(BAND_STEPS[step] * 8 / 3) };
}

// A band chosen on the slider is kept here; the saved draft only knows the presets.
function storedBandStep() {
  try {
    const raw = localStorage.getItem(BAND_STEP_KEY);
    return raw !== null && BAND_STEPS[Number(raw)] ? Number(raw) : null;
  } catch (_) { return null; }
}
function storeBandStep(step) {
  try {
    if (step === null) localStorage.removeItem(BAND_STEP_KEY);
    else localStorage.setItem(BAND_STEP_KEY, String(step));
  } catch (_) {}
}

function currentMusicOptions() {
  return window.RogAuraZones.normalizeMusicOptions({
    ...($('aura-music-band').value === 'custom' ? bandAt(auraBandStep) : {}),
    zones: $('aura-music-zones').checked,
    rainbow: $('aura-music-rainbow').checked,
    sensitivity: Number($('aura-music-sens').value) || 100,
    band: $('aura-music-band').value || 'auto',
  });
}

// Readout under the music options: which band leads and the tempo.
let lastMusicStatus = null;
function renderMusicBeat() {
  const el = $('aura-music-beat');
  const band = $('aura-music-band').value;
  if (!musicModeActive || band === 'peak' || band === 'custom') {
    el.textContent = '';
    el.classList.add('hidden');
    return;
  }
  const s = lastMusicStatus;
  let text;
  if (!s) text = t('aura.beat_listening');
  else if (s.choice === 'auto' && !s.clear && s.band === 'bass') text = t('aura.beat_no_pulse');
  else if (s.clear && s.bpm > 0) text = t('aura.beat_status', { band: t(`aura.band_${s.band}`), bpm: s.bpm });
  else text = t('aura.beat_listening');
  el.textContent = text;
  el.classList.remove('hidden');
}

// Which external devices follow the music (OpenRGB), or why none does.
let lastExternalStatus = null;
const EXTERNAL_REASONS = {
  openrgb_not_running: 'aura.external_no_openrgb',
  no_devices: 'aura.external_none',
};
function externalText(status, on, active) {
  if (!active || !on || !status) return '';
  if (status.ok) return t('aura.external_on', { devices: (status.devices || []).join(', ') });
  return t(EXTERNAL_REASONS[status.reason] || 'aura.external_failed');
}
function renderMusicExternal() {
  const el = $('aura-music-external-note');
  const text = externalText(lastExternalStatus, $('aura-music-external').checked, musicModeActive);
  el.textContent = text;
  el.classList.toggle('hidden', !text);
}

// The strip: what the keyboard is showing. These are the effect's colours, not the app chrome's.
function renderAuraStrip() {
  const host = $('aura-zone-preview');
  const effect = auraSelectedEffect || $('aura-effect').value;
  const off = $('aura-brightness').value === 'off';
  const rainbow = auraMusicPicked ? $('aura-music-rainbow').checked : /^rainbow/.test(effect);
  const cells = Array.from({ length: 15 }, (_, i) => {
    if (off) return '000000';
    return rainbow ? window.RogAuraZones.hsvToHex(i * 24, 0.88, 0.98) : normalizeHex($('aura-colour').value);
  });
  if (host.dataset.cells === cells.join()) return;
  host.dataset.cells = cells.join();
  host.innerHTML = cells.map((c) => `<span class="zone-cell" style="background:#${escapeHtml(c)}"></span>`).join('');
}

// Sliders and swatches say what the hidden fields hold; they are what is sent.
function setSlider(id, index, max, text) {
  const slider = $(id);
  if (!slider) return;
  slider.setAttribute('max', String(max));
  slider.value = String(Math.max(0, index));
  slider.style.setProperty('--fill', String(max > 0 ? Math.max(0, index) / max : 0));
  slider.setAttribute('aria-valuetext', text);
}

function selectValues(id) {
  return Array.from($(id).options || [], (o) => o.value).filter(Boolean);
}

function hzText(lo, hi) {
  const kilo = lo >= 1000;
  const f = (v) => (kilo ? v / 1000 : Math.round(v)).toLocaleString(window.i18n?.get?.() || 'en', { maximumFractionDigits: 1 });
  return t('lights.range', { lo: f(lo), hi: f(hi), unit: kilo ? 'kHz' : 'Hz' });
}

// The band that moves the lights: its name, the slider and the bars inside it.
function renderMusicBand() {
  const Zm = window.RogAuraZones;
  const value = $('aura-music-band').value || 'auto';
  const presets = window.RogAuraBeat?.BANDS || {};
  let ranges = [];
  let text = '';
  let name = '';
  if (value === 'custom') {
    const band = bandAt(auraBandStep);
    ranges = [[band.low_hz, band.high_hz]];
    text = hzText(band.low_hz, band.high_hz);
    const centre = Math.sqrt(band.low_hz * band.high_hz);
    name = t([[130, 'aura.band_kick'], [300, 'aura.band_bass'], [2500, 'aura.band_vocals'], [Infinity, 'lights.treble']]
      .find(([top]) => centre < top)[1]);
  } else if (value === 'peak') {
    text = t('lights.band_peak');
  } else if (value === 'auto') {
    const heard = musicModeActive ? lastMusicStatus?.band : null;
    ranges = presets[heard || 'kick']?.ranges || []; // the automatic mode starts on the kick drum
    text = t('lights.band_auto');
    name = heard ? t(`aura.band_${heard}`) : '';
  } else {
    ranges = presets[value]?.ranges || [];
    name = t(`aura.band_${value}`);
    text = ranges.map(([lo, hi]) => hzText(lo, hi)).join(' + ');
  }
  const label = $('light-band-value');
  if (label) {
    label.textContent = text;
    $('light-band-name').textContent = name ? `(${name})` : '';
  }
  const step = value === 'custom' || !ranges.length ? auraBandStep
    : BAND_STEPS.reduce((best, hz, i) => (Math.abs(hz - ranges[0][0]) < Math.abs(BAND_STEPS[best] - ranges[0][0]) ? i : best), 0);
  setSlider('light-band', step, BAND_STEPS.length - 1, `${text} ${name}`.trim());
  $('light-bars')?.querySelectorAll('[data-bar]').forEach((bar, i) => {
    const centre = Math.sqrt(Zm.barHz(i) * Zm.barHz(i + 1));
    bar.classList.toggle('on', ranges.some(([lo, hi]) => centre >= lo && centre <= hi));
  });
  const axis = $('light-axis');
  if (!axis) return;
  const { lo, hi } = auraAxis || { lo: Zm.LEVEL_LO_HZ, hi: Zm.LEVEL_HI_HZ };
  [...axis.children].forEach((node, i) => {
    const hz = lo * Math.pow(hi / lo, i / (axis.children.length - 1));
    node.textContent = hz >= 1000
      ? `${(hz / 1000).toLocaleString(window.i18n?.get?.() || 'en', { maximumFractionDigits: 1 })} kHz`
      : `${Math.round(hz / 10) * 10} Hz`;
  });
}

function renderMusicOptions() {
  const view = window.RogAuraZones.zoneView(auraState?.music?.zones);
  $('aura-music-zones').disabled = !view.supported;
  renderAuraStrip();
  $('aura-zone-note').textContent = view.supported
    ? `${t('aura.zones_count', { n: view.count })} · ${t('aura.music_zones_hint')}`
    : `${t('aura.zones_unsupported')} ${t(view.reasonKey)}`;
  const colour = `#${normalizeHex($('aura-colour').value)}`;
  $('aura-block').querySelectorAll('.light-swatch').forEach((node) => {
    node.setAttribute('aria-pressed', String(node.dataset.colour === colour));
  });
  const levels = selectValues('aura-brightness');
  const level = $('aura-brightness').value;
  setSlider('light-brightness', levels.indexOf(level), levels.length - 1, auraLevelText(level));
  const levelText = $('light-brightness-text');
  if (levelText) levelText.textContent = t('lights.brightness', { b: auraLevelText(level) });
  const sens = selectValues('aura-music-sens');
  const percent = `${$('aura-music-sens').value} %`;
  setSlider('light-sens', sens.indexOf($('aura-music-sens').value), sens.length - 1, percent);
  const sensText = $('light-sens-value');
  if (sensText) sensText.textContent = percent;
  renderMusicBand();
  if (auraRefused) showAuraRefused(auraRefused);
}

// Changes the running music mode; the audio is not restarted.
let musicOptionsTimer = null;
function pushMusicOptions() {
  clearTimeout(musicOptionsTimer);
  musicOptionsTimer = null;
  if (!musicModeActive) return;
  auraReply(window.rog.setMusicOptions?.({
    sensitivity: Number($('aura-music-sens').value) || 100,
    rainbow: $('aura-music-rainbow').checked,
    zones: $('aura-music-zones').checked,
    colour: normalizeHex($('aura-colour').value),
    ...($('aura-music-band').value === 'custom' ? bandAt(auraBandStep) : {}),
  }));
}
// a dragged slider sends at most one change every 100 ms
function pushMusicOptionsSoon() {
  if (!musicOptionsTimer) musicOptionsTimer = setTimeout(pushMusicOptions, 100);
}

function drawMusicLevels(levels) {
  $('light-bars')?.querySelectorAll('[data-bar]').forEach((bar, i) => {
    bar.style.height = `${Math.max(3, Math.round((levels[i] || 0) * 100))}%`;
  });
}

// A refused apply: the mode by name and, under Details, the tool's own line. It names the mode,
// so it has no data-i18n: a change of language repaints it through renderMusicOptions.
function showAuraRefused(refused) {
  auraRefused = refused;
  const box = $('aura-error');
  box?.classList.toggle('hidden', !refused?.detail);
  if (!refused) { box?.removeAttribute('open'); return; }
  if (box && refused.detail) $('aura-error-text').textContent = refused.detail;
  const el = $('aura-status');
  el.removeAttribute('data-i18n');
  el.textContent = t('lights.apply_failed', { mode: modeLabel(refused.mode, refused.mode) });
  el.className = 'note status-dirty';
}

// The line under the keyboard controls. It keeps its key, so a change of language repaints it.
function setAuraStatus(key, kind = '') {
  if (auraRefused) showAuraRefused(null);
  const el = $('aura-status');
  if (!key) {
    el.removeAttribute('data-i18n');
    el.textContent = '';
    el.className = 'note hidden';
    return;
  }
  el.setAttribute('data-i18n', key);
  el.textContent = t(key);
  el.className = `note ${kind}`.trim();
}

// The last lighting applied is on the keyboard only while Aura can be used.
function auraReady() {
  return !!(auraState?.current && auraState.available && auraState.asus?.available && !auraState.setup?.needsSetup);
}

function markAuraDirty(dirty) {
  auraDirty = dirty;
  if (dirty) setAuraStatus('aura.status_dirty', 'status-dirty');
  else if (musicModeActive) setAuraStatus('aura.status_music', 'status-music');
  else if (auraReady()) setAuraStatus('aura.status_ready', 'status-ok');
  else setAuraStatus('');
  showAuraApply();
}

// Apply has nothing to do while the chosen music mode is what is on the keyboard.
function showAuraApply() {
  const button = $('aura-apply');
  button.classList.toggle('hidden', !(auraState?.available && auraState.asus?.available));
  if (auraApplying) return;
  if (musicModeActive && auraChosenMode() === 'music' && !auraDirty) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

// The music button says what a click does now.
function setMusicButton() {
  const key = musicModeActive ? 'lights.music_stop' : 'lights.music_start';
  $('aura-music').setAttribute('data-i18n', key);
  $('aura-music').textContent = t(key);
}

function setAuraForm(state) {
  if (!state) return;
  if (state.effect) {
    auraSelectedEffect = state.effect;
    $('aura-effect').value = state.effect;
  }
  $('aura-colour').value = '#' + normalizeHex(state.colour);
  $('aura-colour2').value = '#' + normalizeHex(state.colour2, '000000');
  if (state.speed) $('aura-speed').value = state.speed;
  if (state.direction) $('aura-direction').value = state.direction;
  if (state.brightness) $('aura-brightness').value = state.brightness;
  if (typeof state.music_zones === 'boolean') $('aura-music-zones').checked = state.music_zones;
  if (typeof state.music_rainbow === 'boolean') $('aura-music-rainbow').checked = state.music_rainbow;
  if (typeof state.music_external === 'boolean') $('aura-music-external').checked = state.music_external;
  if (typeof state.music_band === 'string' && window.RogAuraZones.MUSIC_BANDS.includes(state.music_band)) {
    $('aura-music-band').value = state.music_band;
  }
  const step = storedBandStep();
  if (step !== null) {
    auraBandStep = step;
    $('aura-music-band').value = 'custom';
  }
  if (state.music_sensitivity) {
    const sens = String(Math.round(window.RogAuraZones.normalizeSensitivity(state.music_sensitivity) * 100));
    if ([...$('aura-music-sens').options].some((o) => o.value === sens)) $('aura-music-sens').value = sens;
  }
  renderAuraEffectControls($('aura-effect').value);
  saveAuraDraft(currentAuraFormState());
  syncAuraFields();
}

function selectedAuraMeta() {
  const id = auraSelectedEffect || $('aura-effect').value;
  return auraState?.asus?.effects?.find((fx) => fx.id === id) || null;
}

function syncAuraFields() {
  const meta = auraMusicPicked ? null : selectedAuraMeta();
  $('aura-colour2-wrap').classList.toggle('hidden', !(meta?.colours >= 2));
  $('aura-speed-wrap').classList.toggle('hidden', !meta?.speed);
  $('aura-direction-wrap').classList.toggle('hidden', !meta?.direction);
  renderMusicOptions();
}

function auraSignature(aura) {
  return JSON.stringify({
    lang: window.i18n?.get?.(),
    available: aura?.available,
    asus: aura?.asus?.available,
    fx: (aura?.asus?.effects || []).map((f) => f.id),
    basic: (aura?.asus?.basic_effects || []).map((f) => f.id),
    extra: (aura?.asus?.extra_effects || []).map((f) => f.id),
    levels: aura?.asus?.brightness_levels,
    brightness: aura?.asus?.current_brightness,
    profiles: (aura?.profiles || []).map((p) => [p.name, p.state?.effect, p.state?.colour]),
    startup: [aura?.apply_on_startup, aura?.startup_profile],
    setup: aura?.setup?.needsSetup,
    openrgb: [aura?.openrgb?.available, aura?.openrgb?.sdk_reachable],
    music: aura?.music?.available,
    zones: [aura?.music?.zones?.supported, (aura?.music?.zones?.ids || []).join(','), aura?.music?.zones?.reason_code],
    periph: (aura?.peripherals || []).map((p) => [p.name, p.link, p.status, p.openrgb_name]),
    grid: (aura?.mode_grid || []).map((t) => [t.id, t.supported]),
  });
}

// External RGB keyboards and mice, detected generically by the backend
// (bus, vendor family and HID interfaces; no model list). Read only.
const PERIPH_STATUS = ['openrgb_active', 'openrgb_likely', 'careful', 'lamparray', 'detected'];
function renderPeripherals(peripherals) {
  const host = $('peripherals');
  $('light-no-devices')?.classList.toggle('hidden', !!peripherals?.length);
  if (!peripherals?.length) { host.classList.add('hidden'); host.innerHTML = ''; return; }
  host.classList.remove('hidden');
  const rows = peripherals.map((p) => {
    const status = PERIPH_STATUS.includes(p.status) ? p.status : 'detected';
    const kind = t(p.kind === 'mouse' ? 'lights.external_mouse' : 'lights.external_keyboard');
    const link = p.link === 'bluetooth' ? 'Bluetooth' : 'USB';
    const note = t(`periph.${status}`, { name: p.openrgb_name || '', family: p.family || '' });
    return `
    <div class="periph${p.supported ? '' : ' pending'}${status === 'careful' ? ' careful' : ''}">
      <span class="periph-kind">${escapeHtml(kind)}</span>
      <span class="periph-name">${escapeHtml(p.name)}</span>
      <span class="periph-link">${escapeHtml(link)} · ${escapeHtml(p.vid_pid)}</span>
      <span class="periph-note">${escapeHtml(note)}</span>
    </div>`;
  }).join('');
  const hasKeyboard = peripherals.some((p) => p.kind !== 'mouse');
  host.innerHTML = rows
    + (hasKeyboard ? `<p class="note periph-hint">${escapeHtml(t('periph.firmware_hint'))}</p>` : '');
}

// Which parts of the page are worth showing: only the message until there is lighting to show.
function renderAuraAccess(failed) {
  const show = (id, on) => $(id)?.classList.toggle('hidden', !on);
  const asus = !!(auraState?.available && auraState.asus?.available);
  const audio = !!auraState?.music?.available;
  show('light-kb', asus);
  showAuraApply();
  show('light-colour', asus);
  show('light-tune', !!auraState);
  show('light-tune-body', asus && audio);
  $('aura-music-rainbow').closest?.('label')?.classList.toggle('hidden', !(asus && audio));
  const laptop = $('light-laptop');
  if (laptop) {
    const zones = window.RogAuraZones.zoneView(auraState?.music?.zones);
    laptop.textContent = !asus ? t('lights.unavailable')
      : (zones.supported ? `Aura · ${t('lights.zones_n', { n: zones.count })}` : 'Aura');
  }
  const why = $('light-music-why');
  if (why) {
    const key = asus ? 'lights.no_audio' : 'lights.music_needs_aura';
    why.setAttribute('data-i18n', key);
    why.textContent = t(key);
    show('light-music-why', !(asus && audio));
  }
  show('light-profiles', !!auraState && (asus || !!auraState.profiles?.length));
  show('light-save-row', asus);
  show('light-devices', !!auraState);
  const retry = $('aura-retry');
  if (!retry) return;
  const focused = document.activeElement === retry;
  // a retry in progress keeps the focused button, so the keyboard is not dropped
  const keep = !auraState && (failed || focused);
  retry.classList.toggle('hidden', !keep);
  if (keep && !failed) retry.setAttribute('aria-disabled', 'true');
  else retry.removeAttribute('aria-disabled');
  if (focused && !keep) (asus ? $('aura-mode-grid').querySelector('[data-mode]') : $('aura-block'))?.focus();
}

// Nothing to show yet: still reading, or the read failed.
function showAuraRead(failed) {
  const key = failed ? 'lights.read_failed' : 'lights.reading';
  const note = $('aura-note');
  note.setAttribute('data-i18n', key);
  note.textContent = t(key);
  note.classList.remove('hidden');
  setAuraStatus('');
  $('aura-apply').disabled = true;
  $('aura-music').disabled = true;
  renderAuraAccess(failed);
}

function auraLevelText(level) {
  const key = `lights.level_${level}`;
  const text = t(key);
  return text === key ? level : text;
}

function renderAuraNote(aura, asus) {
  const parts = [];
  if (!asus) parts.push(t('lights.no_aura'), aura.asus?.hint ? t('lights.install_aura') : '');
  else if (aura.setup?.needsSetup) parts.push(t('lights.setup_needed'));
  const note = $('aura-note');
  note.removeAttribute('data-i18n');
  note.textContent = parts.filter(Boolean).join(' ');
  note.classList.toggle('hidden', !note.textContent);
}

function renderAura(aura, resetForm = false) {
  // the telemetry snapshot has no setup block: the one of the last read stays
  if (!aura.setup && auraState?.setup) aura = { ...aura, setup: auraState.setup };
  // nor does a reading with no record of it forget what was applied
  if (!aura.current && auraState?.current) aura = { ...aura, current: auraState.current };
  // Solo reconstruir el DOM cuando cambió algo real: el stream manda un
  // snapshot por segundo y rehacer los chips destruía el botón a mitad de
  // clic (por eso "elegía Rainbow y quedaba Static").
  const sig = auraSignature(aura);
  auraState = aura;
  if (!resetForm && sig === lastAuraSig) return;
  lastAuraSig = sig;
  const effectSel = $('aura-effect');
  const profileSel = $('aura-profile-select');
  const openrgb = $('openrgb-note');
  const asus = !!(aura.available && aura.asus?.available);

  fillSelect(
    effectSel,
    auraEffects().map((fx) => ({ value: fx.id, label: fx.label })),
    auraSelectedEffect || effectSel.value || aura.current?.effect || 'static',
    t('aura.no_effects'),
  );
  auraSelectedEffect = effectSel.value || auraSelectedEffect;
  fillSelect(
    $('aura-brightness'),
    (aura.asus?.brightness_levels || ['off', 'low', 'med', 'high'])
      .map((level) => ({ value: level, label: auraLevelText(level) })),
    $('aura-brightness').value || aura.current?.brightness || 'high',
  );
  renderAuraEffectControls(auraSelectedEffect);

  const profiles = aura.profiles || [];
  const selected = profiles.some((p) => p.name === auraProfileSelection)
    ? auraProfileSelection
    : (aura.startup_profile || profiles[0]?.name || '');
  auraProfileSelection = selected;
  profileSel.innerHTML = [`<option value="">${escapeHtml(t('aura.saved_profiles'))}</option>`]
    .concat(profiles.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`))
    .join('');
  profileSel.value = selected;
  if (document.activeElement !== $('aura-profile-name')) {
    $('aura-profile-name').value = selected || '';
  }
  renderAuraProfileList(profiles, selected, aura.startup_profile);
  $('aura-startup').checked = !!(aura.apply_on_startup && selected && selected === aura.startup_profile);

  // the first fill happens even with the focus inside: it was on Try again, the form was hidden
  if ((!auraBootstrapped || (resetForm && !auraFocused)) && !auraDirty && !musicModeActive) {
    const draft = loadAuraDraft();
    setAuraForm(draft || aura.current || profiles.find((p) => p.name === selected)?.state || {
      effect: 'static', colour: 'ff5500', colour2: '000000', brightness: 'high', speed: 'med', direction: 'right',
    });
    auraBootstrapped = true;
  }

  renderAuraNote(aura, asus);
  // the service is also missing where there is no Aura: nothing to turn on there
  $('aura-setup').classList.toggle('hidden', !(asus && aura.setup?.needsSetup));
  openrgb.textContent = aura.openrgb?.available
    ? (aura.openrgb.sdk_reachable ? t('aura.openrgb_ready') : t('aura.openrgb_no_sdk'))
    : (aura.openrgb?.hint ? t('aura.openrgb_missing') : '');
  openrgb.classList.toggle('hidden', !openrgb.textContent);
  renderPeripherals(aura.peripherals);

  $('aura-apply').disabled = !asus;
  $('aura-music').disabled = !(asus && aura.music?.available);
  renderMusicBeat();
  renderMusicExternal();
  syncAuraFields();
  if (!musicModeActive && !auraDirty && !auraApplying) {
    markAuraDirty(false);
  }
  renderAuraAccess(false);
}

// A call the bridge refuses, or answers with nothing, is a failed one. The raw error is never shown.
async function auraReply(call) {
  try { return (await call) || { ok: false }; } catch (_) { return { ok: false }; }
}

async function refreshAuraState(resetForm = false) {
  const seq = ++auraReadSeq;
  const hadState = !!auraState;
  if (!hadState) showAuraRead(false);
  // a read that never answers must stop looking like loading
  const limit = window.setTimeout(() => { if (!auraState && seq === auraReadSeq) showAuraRead(true); }, 10000);
  const res = await auraReply(window.rog.getAuraState());
  window.clearTimeout(limit);
  if (seq !== auraReadSeq) return;
  if (res.ok && res.aura) renderAura(res.aura, resetForm);
  else if (!auraState) showAuraRead(true);
  else if (hadState) toast(t('lights.reread_failed'), 'warn');
}

function selectedAuraProfile() {
  const name = $('aura-profile-select').value;
  return auraState?.profiles?.find((p) => p.name === name) || null;
}

function effectLabel(id) {
  const known = auraState?.asus?.effects?.find((fx) => fx.id === id)?.label;
  return modeLabel(id, known || id || t('aura.effect_fallback'));
}

function renderAuraProfileList(profiles, selected, startupProfile) {
  const list = $('aura-profile-list');
  const empty = $('aura-profile-empty');
  empty.classList.toggle('hidden', profiles.length > 0);
  const off = auraState?.asus?.available ? '' : ' disabled';
  // the rows are drawn again after an apply; the keyboard stays on the button it was on
  const held = list.contains?.(document.activeElement) ? document.activeElement : null;
  const heldName = held?.closest('.profile-item')?.dataset.name;
  list.innerHTML = profiles.map((p) => {
    const colour = '#' + normalizeHex(p.state?.colour);
    const isStartup = p.name === startupProfile;
    const active = p.name === selected;
    return `
      <li class="profile-item${active ? ' active' : ''}" data-name="${escapeHtml(p.name)}">
        <span class="pswatch" style="background:${colour}"></span>
        <button type="button" class="v25-btn pname" data-act="load" title="${escapeHtml(t('lights.load_tip'))}">${escapeHtml(p.name)}</button>
        ${isStartup ? `<span class="pstar" role="img" aria-label="${escapeHtml(t('aura.profile_startup_tip'))}" title="${escapeHtml(t('aura.profile_startup_tip'))}">★</span>` : ''}
        <span class="ptag">${escapeHtml(effectLabel(p.state?.effect))}</span>
        <button type="button" class="v25-btn papply" data-act="apply" title="${escapeHtml(t('aura.profile_apply_tip'))}"${off}>${escapeHtml(t('lights.apply'))}</button>
        <button type="button" class="v25-btn dang pdelete" data-act="delete" title="${escapeHtml(t('aura.profile_delete_tip'))}" aria-label="${escapeHtml(t('aura.profile_delete_tip'))}">&#10005;</button>
      </li>`;
  }).join('');
  if (held) {
    [...list.querySelectorAll('.profile-item')].find((li) => li.dataset.name === heldName)
      ?.querySelector(`[data-act="${held.dataset.act}"]`)?.focus();
  }
}

/* Global compartido (disks.js también lo usa en runtime): escapa todo valor
   que viene del sistema antes de interpolarlo en innerHTML / atributos. */
function escapeHtml(s) {
  return window.RogUiUtils.escapeHtml(s);
}

// Apply stays focusable while one is out; a second one is not sent.
function setAuraApplying(on) {
  auraApplying = on;
  const button = $('aura-apply');
  if (on) {
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
    setAuraStatus('lights.applying', 'status-live');
  } else {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-busy');
  }
}

async function applyAuraState(state, successMessage) {
  if (successMessage === undefined) successMessage = t('aura.applied_ok');
  if (auraApplying) return null;
  if (auraState?.setup?.needsSetup) {
    setAuraStatus('lights.setup_needed', 'status-dirty');
    toast(t('lights.setup_needed'), 'warn');
    return null;
  }
  setAuraApplying(true);
  musicWanted = false;
  if (musicStarting) {
    await musicStarting; // it ends itself, and that puts back the lighting from before
    setAuraApplying(true); // and it wrote its own status line
  }
  let res = { ok: true };
  if (musicModeActive) {
    res = await auraReply(window.rog.setMusicMode({ enabled: false, state }));
    if (res.ok) musicStopped();
  }
  if (res.ok) res = await auraReply(window.rog.applyAura(state));
  setAuraApplying(false);
  if (!res.ok) {
    auraDirty = true; // what is on screen is not on the keyboard
    const mode = state.brightness === 'off' ? 'off' : state.effect;
    showAuraRefused({ mode, detail: res.detail });
    toast(t('lights.apply_failed', { mode: modeLabel(mode, mode) }), 'err');
    return null;
  }
  // reflect EXACTLY what was applied; never let a stale snapshot undo it
  auraMusicPicked = false;
  auraState = { ...auraState, current: res.state || state }; // on the keyboard now, before the reread
  setAuraForm(res.state || state); // saves the draft with the music options, which the reply does not carry
  markAuraDirty(false);
  toast(successMessage);
  await refreshAuraState(true);
  return res;
}

function benchmarkSummaryText(result) {
  if (!result) return t('bench.summary_none');
  if (!result.ok) return t('bench.failed');
  const s = result.summary || {};
  const fanText = Object.entries(s.fan_rpm_max || {})
    .map(([k, v]) => `${k.replace('_fan', '').toUpperCase()} ${v} RPM`).join(' · ') || t('bench.no_fan_data');
  const lines = [
    `${result.kind.toUpperCase()} · ${result.kind === 'gpu' ? t('bench.tool_gpu') : t('bench.tool_cpu')} · ${result.seconds}s`,
    t('bench.summary_cpu_max', { temp: fmt(s.cpu_temp_max, 1), pkg: fmt(s.cpu_package_max, 1), watts: fmt(s.cpu_watts_max, 1) }),
    t('bench.summary_gpu_max', { temp: fmt(s.gpu_temp_max, 1), watts: fmt(s.gpu_watts_max, 1), util: fmt(s.gpu_util_max, 0) }),
    t('bench.summary_throttle', { events: s.throttle_events ?? 0, ms: s.throttle_ms ?? 0 }),
    t('bench.summary_fans', { fans: fanText }),
  ];
  const agg = result.stats?.aggregate || {};
  const pk = result.kind === 'gpu' ? 'gpu_temp' : 'cpu_temp';
  if (agg[pk]) lines.push(`${pk === 'gpu_temp' ? 'GPU' : 'CPU'} °C · p50 ${fmt(agg[pk].p50, 1)} · p95 ${fmt(agg[pk].p95, 1)} · p99 ${fmt(agg[pk].p99, 1)}`);
  if (result.throughput) {
    const unit = result.throughput.unit || 'iter/s';
    lines.push(window.RogBenchDetail
      ? window.RogBenchDetail.fmtRate(result.throughput.score_ips, unit)
      : `${Math.round(result.throughput.score_ips).toLocaleString()} ${unit}`);
  }
  if (result.pathtrace && window.RogBenchDetail) {
    const ptLine = window.RogBenchDetail.pathtraceText(result.pathtrace);
    if (ptLine) lines.push(ptLine);
  }
  (result.warnings || []).forEach((w) => lines.push(t('bench.detail.warn_start_hot', { rep: w.rep, temp: fmt(w.cpu_temp, 1), limit: fmt(w.limit, 0) })));
  if (s.fan_cap) {
    const capText = Object.entries(s.fan_cap).map(([k, c]) =>
      `${k.replace('_fan', '').toUpperCase()} ${c.max ?? '--'}/${c.cap}`).join(' · ');
    lines.push(t('bench.summary_cap', { caps: capText, result: s.cap_respected ? t('bench.cap_respected') : t('bench.cap_exceeded') }));
  }
  return lines.join('\n').replace(/--/g, '—'); // a missing reading is a dash, as on every page
}


/* Dibuja una mini-gráfica de sparkline de temperatures en un canvas */
function _unitForKey(key) {
  const k = (key || '').toLowerCase();
  if (k.includes('temp')) return '°C';
  if (k.includes('watt') || k.includes('power')) return ' W';
  if (k.includes('util') || k.includes('usage') || k.includes('percent')) return '%';
  if (k.includes('rpm') || k.includes('fan')) return '';
  return '';
}

function _drawSparkline(canvas, samples, key, color) {
  if (!samples || !samples.length) return;
  const vals = samples.map((s) => s[key]).filter((v) => v != null);
  if (!vals.length) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.offsetWidth || canvas.width;
  const h = canvas.offsetHeight || canvas.height;
  canvas.width = w;
  canvas.height = h;
  // Márgenes para ejes: izquierda (valores), abajo (segundos)
  const padL = 34, padB = 14, padT = 6, padR = 4;
  const gw = w - padL - padR;
  const gh = h - padT - padB;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const xStep = gw / Math.max(vals.length - 1, 1);
  const col = color || '#f25c3d';
  const ink = cssVar('--dim') || '#888';
  ctx.clearRect(0, 0, w, h);

  // rejilla + etiquetas Y (máx arriba, mín abajo) y X (0s … Ns)
  const unit = _unitForKey(key);
  ctx.font = '9px system-ui, sans-serif';
  ctx.fillStyle = ink;
  ctx.strokeStyle = (cssVar('--hair') || '#333');
  ctx.lineWidth = 1;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  [max, (max + min) / 2, min].forEach((val, i) => {
    const y = padT + (gh * i) / 2;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.globalAlpha = 0.25; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillText(Math.round(val) + unit, padL - 4, y);
  });
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('0s', padL, h - padB + 3);
  ctx.textAlign = 'right';
  ctx.fillText(Math.max(vals.length - 1, 0) + 's', w - padR, h - padB + 3);

  // línea de datos
  ctx.beginPath();
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  vals.forEach((v, i) => {
    const x = padL + i * xStep;
    const y = padT + gh - ((v - min) / range) * gh;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  // área bajo la curva
  ctx.lineTo(padL + (vals.length - 1) * xStep, padT + gh);
  ctx.lineTo(padL, padT + gh);
  ctx.closePath();
  ctx.fillStyle = window.RogUiUtils.areaFill(ctx, padT, padT + gh, col, '44');
  ctx.fill();
}

/* Clase de color por severidad de temperatura (reusa los umbrales de los badges) */
function _tempLvl(v) {
  if (v == null) return '';
  return v >= 95 ? 'lvl-crit' : v >= 85 ? 'lvl-hot' : v >= 70 ? 'lvl-warn' : 'lvl-ok';
}

/* Construye la línea de resumen legible de una bench-card.
 * GPU:  71.0°C máx · 33.8 W · uso 99% · 0 throttle · 45 s
 * CPU:  89.0°C máx · pkg 82°C · 65 W · 12 throttle · 45 s */
function _benchStatLine(item, s, isCpu, label) {
  // Todos los valores comparten el mismo tratamiento neón (.bench-stat-val);
  // la temperatura máx es la principal (más grande + color por severidad).
  const val = (v, unit, cls) =>
    `<b class="bench-stat-val${cls ? ' ' + cls : ''}">${v}</b><span class="bench-stat-unit">${unit}</span>`;
  const parts = [];
  const tMax = isCpu ? s.cpu_temp_max : s.gpu_temp_max;
  if (tMax != null) {
    parts.push(`<b class="bench-stat-main ${_tempLvl(tMax)}">${fmt(tMax, 1)}°C</b><span class="bench-stat-unit">${escapeHtml(t('bench.card.max'))}</span>`);
  }
  if (isCpu && s.cpu_package_max != null) parts.push(val(fmt(s.cpu_package_max, 1), `°C ${escapeHtml(t('benchpage.package'))}`));
  if (!isCpu && s.gpu_util_max != null) parts.push(val(fmt(s.gpu_util_max, 0), t('bench.card.util')));
  const w = isCpu ? s.cpu_watts_max : s.gpu_watts_max;
  if (w != null) parts.push(val(fmt(w, 1), 'W'));
  const thr = s.throttle_events;
  if (thr != null) {
    const cls = thr > 10 ? 'lvl-hot' : thr > 0 ? 'lvl-warn' : 'lvl-ok';
    parts.push(val(thr, escapeHtml(t('benchpage.throttle')), cls));
  }
  if (item.seconds != null) parts.push(val(item.seconds, 's'));
  if (!parts.length) parts.push(`<span>${escapeHtml(item._legacyText || label)}</span>`);
  return parts.join('<i class="bench-stat-dot">·</i>');
}

/* Genera el HTML interior de una bench-card */
function _benchCardHtml(item) {
  const s = item.summary || {};
  const kind = (item.kind || 'cpu').toUpperCase();
  const label = item.label || kind;
  const isCpu = item.kind === 'cpu';

  // Línea de resumen LEGIBLE y SIEMPRE visible (sin clic): la métrica principal
  // grande y con color por severidad, las secundarias en gris. Reemplaza los
  // chips diminutos que no se leían.
  const statLine = _benchStatLine(item, s, isCpu, label);

  // detalle de texto: grid de valores
  let detailGrid = '';
  if (item.summary) {
    const cells = [
      { l: dialogText('bench.detail.stat_cpu_temp_max', 'CPU max'), v: s.cpu_temp_max != null ? `${fmt(s.cpu_temp_max, 1)} °C` : '--', accent: s.cpu_temp_max >= 90 },
      { l: dialogText('bench.detail.stat_cpu_package', 'CPU package'), v: s.cpu_package_max != null ? `${fmt(s.cpu_package_max, 1)} °C` : '—' },
      { l: dialogText('bench.detail.stat_cpu_watts_max', 'CPU W max'), v: s.cpu_watts_max != null ? `${fmt(s.cpu_watts_max, 1)} W` : '—' },
      { l: dialogText('bench.detail.stat_gpu_temp_max', 'GPU max'), v: s.gpu_temp_max != null ? `${fmt(s.gpu_temp_max, 1)} °C` : '--', accent: s.gpu_temp_max >= 85 },
      { l: dialogText('bench.detail.stat_gpu_watts_max', 'GPU W max'), v: s.gpu_watts_max != null ? `${fmt(s.gpu_watts_max, 1)} W` : '—' },
      { l: dialogText('bench.detail.stat_gpu_util_max', 'GPU usage max'), v: s.gpu_util_max != null ? `${fmt(s.gpu_util_max, 0)} %` : '—' },
      { l: dialogText('bench.detail.stat_throttle', 'Throttle'), v: `${s.throttle_events ?? 0} ev · ${s.throttle_ms ?? 0} ms`, accent: (s.throttle_events ?? 0) > 10 },
      { l: dialogText('bench.detail.stat_duration', 'Duration'), v: item.seconds != null ? `${item.seconds} s` : '—' },
    ];
    detailGrid = `<div class="bench-detail-grid">${cells.map((c) =>
      `<div class="bench-detail-cell">
         <label>${escapeHtml(c.l)}</label>
         <b${c.accent ? ' class="accent"' : ''}>${escapeHtml(c.v)}</b>
       </div>`).join('')}</div>`;

    // fan rpms
    const fanEntries = Object.entries(s.fan_rpm_max || {});
    if (fanEntries.length) {
      // translated frame around the fan list; both parts are escaped, the list carries <b>
      const [pre, post = ''] = t('bench.summary_fans', { fans: '\u0001' }).split('\u0001');
      const fanList = fanEntries.map(([k, v]) => `<b>${escapeHtml(k)}: ${v} RPM</b>`).join(' · ');
      detailGrid += `<div class="bench-detail-fans">${escapeHtml(pre)}${fanList}${escapeHtml(post)}</div>`;
    }
    // cap verdict
    if (s.fan_cap) {
      const capText = Object.entries(s.fan_cap).map(([k, c]) =>
        `${k.replace('_fan', '').toUpperCase()} ${c.max ?? '—'}/${c.cap}`).join(' · ');
      detailGrid += `<div class="bench-detail-fans">${escapeHtml(t('bench.card.cap', { caps: capText }))}</div>`;
    }
  } else if (item._legacyText) {
    detailGrid = `<div class="bench-detail-fans">${escapeHtml(item._legacyText)}</div>`;
  }

  // sparkline placeholder (se rellena en JS después de insertar al DOM)
  const hasSparkline = Array.isArray(item.samples) && item.samples.length > 1;
  const sparklineId = `spark-${item.id}`;
  const sparkHtml = hasSparkline
    ? `<canvas class="bench-sparkline" id="${sparklineId}" width="280" height="96"></canvas>`
    : '';

  // mini-sparkline SIEMPRE visible en el cuerpo de la tarjeta: la curva térmica
  // de un vistazo, sin tener que abrir el detalle. Si no hay samples, se muestra
  // una franja informativa para que la tarjeta nunca quede vacía.
  const miniSparkId = `mspark-${item.id}`;
  const miniBody = hasSparkline
    ? `<canvas class="bench-mini-spark" id="${miniSparkId}" height="56"></canvas>`
    : `<div class="bench-mini-empty">${escapeHtml(item._legacyText || t('bench.card.no_curve'))}</div>`;

  // tool info
  const toolHtml = item.tool
    ? `<div class="bench-detail-tool">${escapeHtml(t('bench.detail.tool_label'))}: ${escapeHtml(item.kind === 'gpu' ? t('bench.tool_gpu') : t('bench.tool_cpu'))}</div>`
    : '';

  const who = { kind, when: item.when || '' };   // para los aria-label (distintos por tarjeta)
  return `
    <div class="bench-card-header">
      <span class="bench-card-kind kind-${escapeHtml((item.kind || 'cpu'))}">${escapeHtml(kind)}</span>
      <span class="bench-card-when">${escapeHtml(item.when || '')}</span>
      <button type="button" class="bench-card-expand v25-btn" aria-label="${escapeHtml(t('benchpage.open_aria', who))}">${escapeHtml(t('benchpage.details'))}</button>
      <button type="button" class="bench-card-delete v25-btn dang" data-bid-del="${escapeHtml(item.id || '')}" title="${escapeHtml(t('bench.delete_one'))}" aria-label="${escapeHtml(t('bench.delete_aria', who))}">&#10005;</button>
    </div>
    <div class="bench-card-statline">${statLine}</div>
    <div class="bench-card-body">
      ${miniBody}
    </div>
    <div class="bench-card-detail">
      ${sparkHtml}
      ${detailGrid}
      ${toolHtml}
    </div>`;
}

/* Mini-sparkline limpia (sin ejes) para el cuerpo siempre-visible de la tarjeta.
 * Línea neón + relleno degradado + punto final marcado. */
function _drawMiniSparkline(canvas, samples, key, color) {
  if (!samples || !samples.length) return;
  const vals = samples.map((s) => s[key]).filter((v) => v != null);
  if (!vals.length) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.offsetWidth || canvas.parentElement?.offsetWidth || 240;
  const h = canvas.offsetHeight || 56;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);
  const padT = 5, padB = 5, padX = 2;
  const gh = h - padT - padB;
  const gw = w - padX * 2;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const xStep = gw / Math.max(vals.length - 1, 1);
  const col = color || '#f25c3d';
  ctx.clearRect(0, 0, w, h);
  const pt = (i, v) => [padX + i * xStep, padT + gh - ((v - min) / range) * gh];
  // relleno degradado
  ctx.beginPath();
  vals.forEach((v, i) => { const [x, y] = pt(i, v); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
  ctx.lineTo(padX + (vals.length - 1) * xStep, padT + gh);
  ctx.lineTo(padX, padT + gh);
  ctx.closePath();
  ctx.fillStyle = window.RogUiUtils.areaFill(ctx, padT, padT + gh, col, '55');
  ctx.fill();
  // línea neón con glow
  ctx.beginPath();
  vals.forEach((v, i) => { const [x, y] = pt(i, v); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.8;
  ctx.lineJoin = 'round';
  ctx.shadowColor = col;
  ctx.shadowBlur = window.RogUiUtils.lineGlow(6);
  ctx.stroke();
  ctx.shadowBlur = 0;
  // punto final
  const [ex, ey] = pt(vals.length - 1, vals[vals.length - 1]);
  ctx.beginPath();
  window.RogUiUtils.dot(ctx, ex, ey, 2.6);
  ctx.fillStyle = col;
  ctx.fill();
}

function renderBenchmarkHistory() {
  const host = $('bench-history');
  if (!benchmarkHistory.length) {
    host.innerHTML = `<li class="bench-empty">${escapeHtml(t('benchpage.empty'))}</li>`;
    $('bench-inline-status').textContent = t('bench.inline_empty');
    updateBenchClearAllVisibility();
    return;
  }

  const items = benchmarkHistory.slice(0, 8);
  host.innerHTML = items.map((item) =>
    `<li class="bench-card" data-bid="${escapeHtml(item.id || '')}">${_benchCardHtml(item)}</li>`
  ).join('');

  // dibujar sparklines después de que los elementos estén en el DOM
  items.forEach((item) => {
    if (!Array.isArray(item.samples) || item.samples.length < 2) return;
    const key = item.kind === 'gpu' ? 'gpu_temp' : 'cpu_temp';
    const color = cssVar(item.kind === 'gpu' ? '--gpu' : '--cpu'); // the colour that part has everywhere
    // sparkline del detalle (al expandir/fallback)
    const canvas = document.getElementById(`spark-${item.id}`);
    if (canvas) _drawSparkline(canvas, item.samples, key, color);
    // mini-sparkline SIEMPRE visible en el cuerpo de la tarjeta
    const mini = document.getElementById(`mspark-${item.id}`);
    if (mini) _drawMiniSparkline(mini, item.samples, key, color);
  });

  // borrar un benchmark individual
  host.querySelectorAll('.bench-card-delete').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteBenchmarkItem(btn.dataset.bidDel, e.detail === 0);   // detail 0 = teclado
    });
  });

  updateBenchClearAllVisibility();

  // click en la tarjeta → abrir el modal de detalle dedicado (gráficas grandes,
  // eventos, antes→después). Fallback al viejo expandir-en-línea si el modal
  // no estuviera disponible por algún motivo.
  host.querySelectorAll('.bench-card').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.bench-card-delete')) return; // borrar no abre
      const bid = card.dataset.bid;
      const item = benchmarkHistory.find((i) => i.id === bid);
      if (item && window.RogBenchDetail && typeof window.RogBenchDetail.open === 'function') {
        window.RogBenchDetail.open(item);
        return;
      }
      // fallback: comportamiento previo de expandir en línea
      if (e.target.closest('.bench-card-detail')) return;
      card.classList.toggle('open');
      if (card.classList.contains('open') && item?.samples?.length > 1) {
        const canvas = card.querySelector('.bench-sparkline');
        if (canvas) {
          const key = item.kind === 'gpu' ? 'gpu_temp' : 'cpu_temp';
          _drawSparkline(canvas, item.samples, key, cssVar('--accent'));
        }
      }
    });
  });

  // inline status: texto del último item
  const first = items[0];
  const s = first.summary || {};
  const statusText = first.kind === 'cpu'
    ? t('bench.inline_cpu', { temp: fmt(s.cpu_temp_max, 1), watts: fmt(s.cpu_watts_max, 1), events: s.throttle_events ?? 0, when: first.when })
    : first._legacyText
      ? first._legacyText
      : t('bench.inline_gpu', { temp: fmt(s.gpu_temp_max, 1), watts: fmt(s.gpu_watts_max, 1), when: first.when });
  $('bench-inline-status').textContent = statusText;
}

function pushBenchmarkHistory(result) {
  if (!result?.ok) return;
  const s = result.summary || {};
  const label = result.kind === 'cpu' ? 'CPU' : 'GPU LOCAL';
  const now = new Date();
  const record = {
    id: `bench-${result.kind}-${now.getTime()}`,
    kind: result.kind,
    label,
    started_at: result.started_at || null,
    when: now.toLocaleString(),
    seconds: result.seconds || null,
    tool: result.tool || null,
    summary: s,
    samples: result.samples || null,
    // v2 (CP-7.05..7.07): condiciones, warm-up/repeticiones, stats y rendimiento
    schema: result.schema || null,
    warmup_seconds: result.warmup_seconds ?? null,
    repetitions: result.repetitions ?? null,
    conditions: result.conditions || null,
    stats: result.stats || null,
    runs: result.runs || null,
    throughput: result.throughput || null,
    pathtrace: result.pathtrace || null,
    warnings: result.warnings || null,
  };
  benchmarkHistory = [record, ...benchmarkHistory].slice(0, 20);
  try { localStorage.setItem('benchmarkHistoryV2', JSON.stringify(benchmarkHistory)); } catch (_) { /* lleno o bloqueado */ }
  renderBenchmarkHistory();
}

/* ---- borrar historial de benchmarks (persistencia legible en localStorage) ---- */
function _saveBenchmarkHistory() {
  try { localStorage.setItem('benchmarkHistoryV2', JSON.stringify(benchmarkHistory)); } catch (_) { /* lleno o bloqueado */ }
}

/* Borrar un resultado no es inmediato-definitivo: toast con Deshacer (6 s) que lo
   devuelve a su posición. Por teclado el foco pasa al botón Deshacer. */
function deleteBenchmarkItem(id, byKeyboard) {
  const idx = id ? benchmarkHistory.findIndex((i) => i.id === id) : -1;
  if (idx < 0) return;
  const [item] = benchmarkHistory.splice(idx, 1);
  _saveBenchmarkHistory();
  renderBenchmarkHistory();
  toast(t('toast.bench_cleared'), 'ok', { label: t('toast.undo'), onClick: () => {
    if (benchmarkHistory.some((i) => i.id === id)) return;
    benchmarkHistory.splice(Math.min(idx, benchmarkHistory.length), 0, item);
    _saveBenchmarkHistory();
    renderBenchmarkHistory();
  } });
  if (byKeyboard) $('toast').querySelector('.toast-action')?.focus();
}

async function clearAllBenchmarkHistory() {
  if (!benchmarkHistory.length) return;
  const opener = document.activeElement;
  if (!(await confirmT('confirm.bench_clear_all'))) { opener?.focus?.(); return; }
  benchmarkHistory = [];
  _saveBenchmarkHistory();
  renderBenchmarkHistory();
  $('bench-cpu')?.focus?.(); // the button that opened the question is gone with the history
  toast(t('toast.bench_hist_cleared'));
}

/* Creates the "Clear history" button once; it sits in the heading of the history. */
function _ensureBenchClearAllButton() {
  const actions = $('bench-history-head') || document.querySelector('#bench-block .bench-actions');
  if (actions && !document.getElementById('bench-clear-all-btn')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'v25-btn dang';
    btn.id = 'bench-clear-all-btn';
    btn.setAttribute('data-i18n', 'benchpage.clear_all');
    btn.textContent = t('benchpage.clear_all');
    btn.addEventListener('click', clearAllBenchmarkHistory);
    actions.appendChild(btn);
  }
}

function updateBenchClearAllVisibility() {
  _ensureBenchClearAllButton();
  const btn = document.getElementById('bench-clear-all-btn');
  if (btn) btn.classList.toggle('hidden', !benchmarkHistory.length);
}

/* ---------- main update ---------- */

const LAMP_STATES = [
  ['cold', 'thermal.cold', 'thermal.cold_title'],
  ['normal', 'thermal.normal', 'thermal.normal_title'],
  ['hot', 'thermal.hot', 'thermal.hot_title'],
  ['critical', 'thermal.critical', 'thermal.critical_title'],
];

// Nombre corto de la dGPU detectada (p. ej. "RTX 4060"); se recuerda para que
// los tooltips sigan diciendo el modelo real aun en modo Integrated (dGPU off).
let dgpuName = localStorage.getItem('dgpuName') || '';

function shortGpuName(full) {
  return String(full || '')
    .replace(/NVIDIA |GeForce |AMD |Radeon\(TM\) | Laptop GPU| Graphics/g, '')
    .trim();
}

function refreshGpuTooltips(active) {
  const detected = active?.vendor !== 'intel' ? shortGpuName(active?.name) : '';
  if (detected && detected !== dgpuName) {
    dgpuName = detected;
    localStorage.setItem('dgpuName', dgpuName);
  }
  const gpu = dgpuName ? t('gpu.warn_dgpu_name', { name: dgpuName }) : t('gpu.warn_dgpu_generic');
  const seg = $('gpu-seg');
  const tipKey = `${dgpuName}|${window.i18n?.get?.() || ''}`;
  if (seg.dataset.tipFor === tipKey) return;
  seg.dataset.tipFor = tipKey;
  seg.querySelector('[data-gpu="Integrated"]').title = t('gpu.tip_integrated', { gpu });
  seg.querySelector('[data-gpu="Hybrid"]').title = t('gpu.tip_hybrid', { gpu });
  seg.querySelector('[data-gpu="AsusMuxDgpu"]').title = t('gpu.tip_mux', { gpu });
}

function gpuPendingActionText(action, mode) {
  const raw = String(action || '').toLowerCase();
  if (mode === 'AsusMuxDgpu' || raw.includes('reboot') || raw.includes('restart')) {
    return t('gpu.pending_reboot');
  }
  return t('gpu.pending_logout');
}

function gpuSwitchWarning(mode) {
  const gpu = dgpuName ? t('gpu.warn_dgpu_name', { name: dgpuName }) : t('gpu.warn_dgpu_generic');
  if (mode === 'AsusMuxDgpu') return t('gpu.warn_mux', { gpu });
  if (mode === 'Integrated') return t('gpu.warn_igpu', { gpu });
  return t('gpu.warn_hybrid', { gpu });
}

function gpuRequestToast(mode, res) {
  const action = gpuPendingActionText(res.pending_action, res.pending || mode);
  if (res.pending) return t('gpu.requested_pending', { mode, action });
  if (res.mode === mode) return t('gpu.mode_active', { mode });
  return t('gpu.mode_requested', { mode });
}

/* Mapa clave-de-orden → clase de la celda que se resalta en neón (compartido
   por la tabla #procs y el modal #allprocs). El atributo data-sort-col del
   <table> lleva esta clase y el CSS resalta SOLO esa columna. */
const EPP_SHORT = {
  performance: 'perf', balance_performance: 'bal-perf', balance_power: 'bal-power',
  power: 'power', default: 'default',
};

/* Núcleos ocupados por el proceso (cpu_core es estilo top: 100 = 1 núcleo, 235 = 2.35).
   Mostrarlo como "235%" confundía (parecía pasar de 100 %); ahora es "2.35". */
function procCoresHtml(p) {
  if (p.cpu_core == null) return '<span class="dim">—</span>';
  const cores = p.cpu_core / 100;
  return `<span class="procs-core" title="${escapeHtml(t('tip.proc_cores', { n: cores.toFixed(2) }))}">${cores.toFixed(cores < 10 ? 2 : 1)}</span>`;
}

/* Dashboard Processes card: 10 rows and "Show 10 more" (RogPagedList, paged-list.js), like the
   event list and "All processes". The limit survives the live refresh and goes back to 10 when
   the sort changes. Without paged-list.js every row is shown. */
const procsPaged = window.RogPagedList || {
  createPager: () => null, reset: (p) => p, more: (p) => p,
  visible: (_p, items) => items, syncButton: () => {},
};
let procsPager = procsPaged.createPager();

/* Orden de las 3 tablas de procesos (#procs, #ram-procs, #allprocs): el modelo
   (estado, orden, aria-sort, formato) vive en procs-table.js; aquí solo se pinta. */
const { createSortState, toggleSort, sortRows, colClass, headerState, formatMem, padRowsHtml } = window.RogProcsTable;
/* Rows the dashboard card always takes (one page): with fewer live processes the rest are
   empty ruled rows, so the card height (and the dashboard layout) does not depend on them. */
const PROCS_RESERVED_ROWS = procsPager ? procsPager.step : 10;
if ($('procs-body')) $('procs-body').innerHTML = padRowsHtml(0, PROCS_RESERVED_ROWS);

/* th.sortable de `table`: clase sort-active, data-dir y aria-sort según el estado */
function applySortIndicators(table, state) {
  table.querySelectorAll('th.sortable').forEach((th) => {
    const h = headerState(state, th.dataset.sort);
    th.classList.toggle('sort-active', h.active);
    th.dataset.dir = h.dir;
    th.setAttribute('aria-sort', h.ariaSort);
  });
}

let procsSort = createSortState('cpu', 'desc');   // #procs (dashboard card)
let ramSort = createSortState('mem_mb', 'desc');  // #ram-procs (modal RAM)

function renderRamProcs(procs) {
  const sorted = sortRows(procs, ramSort);
  $('ram-procs-body').innerHTML = sorted.map((p) => `
    <tr data-pid="${escapeHtml(p.pid)}" data-name="${escapeHtml(p.name)}" title="${escapeHtml(t('procs.kill', { name: p.name }))}">
      <td class="pid">${escapeHtml(p.pid)}</td><td class="pname">${escapeHtml(p.name)}</td>
      <td class="mem r">${formatMem(p.mem_mb, 'GiB')}</td></tr>`).join('');
  $('ram-procs').dataset.sortCol = colClass(ramSort.key);
  applySortIndicators($('ram-procs'), ramSort);
}

/* Firmas baratas de lo último pintado en bloques grandes: si la firma no cambia
   (o la ventana está oculta) no se reconstruye el innerHTML. */
let lastEventsSig = null;
let lastProcsSig = null;

// F2-08: sin muestras en STALE_MS (backend colgado o reiniciando) → lámpara gris
// "SIN DATOS · N s" y paneles atenuados: nunca mostrar números viejos como en vivo.
// Oculta, el backend está pausado a propósito: no cuenta. Umbral ÚNICO: RogWidgetStates.STALE_MS.
let lastStatsAt = Date.now();
let lastResumeAt = 0;
let backendDown = false;
let backendReconnecting = false;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { lastStatsAt = Date.now(); lastResumeAt = lastStatsAt; }
});

/* Cabecera de estado de sensores desde el modelo de estados (lógica y textos en widget-status-view.js; vacía si todo va bien). */
const headerView = SV.createHeaderView({ $, t, ws: () => window.RogWidgetStates });
function renderHeader(stats) {
  headerView(stats, { now: Date.now(), lastRxAt: lastStatsAt, resumedAt: lastResumeAt, backendDown, backendReconnecting, hidden: document.hidden });
}

const V25_LIVE_PAGES = {
  thermal: 'Thermal', bat: 'Battery', energy: 'Energy', procs: 'Procs', svc: 'Services', info: 'Info',
  ev: 'Events', light: 'Lights', bench: 'Bench', srv: 'Servers', map: 'DiskUsage',
};
const v25LivePages = new Map();
let v25PageSnap; // undefined before the first snapshot, null once the readings are lost
let v25SeenStats = null; // the last tick: a repaint passes the same object and must add no graph sample

// Thermal, Battery and Power keep a session graph, so they are fed while hidden too; the others only on screen.
function feedV25Pages(snapshot, push) {
  v25PageSnap = snapshot;
  for (const [id, page] of v25LivePages) {
    if (['thermal', 'bat', 'energy'].includes(id) || !$(`page-${id}`).hidden) page.update(snapshot, { push });
  }
}

// Called once the page is on screen, so its first read starts with the visit.
let v25OpenPage = null;
function showV25Page(id) {
  const page = v25LivePages.get(id);
  if (v25OpenPage !== page) {
    if (v25OpenPage && v25OpenPage.leave) v25OpenPage.leave();
    v25OpenPage = page;
    if (page && page.enter) page.enter();
  }
  if (!page) return;
  if (v25PageSnap !== undefined) page.update(v25PageSnap, { push: false });
  // no snapshot yet: these three still start their reads; a graph page would call it lost data
  else if (id === 'procs' || id === 'svc' || id === 'info') page.update();
}

function staleTick() {
  const age = Date.now() - lastStatsAt;
  const stale = !document.hidden && age > (window.RogWidgetStates?.STALE_MS ?? 6000);
  document.body.classList.toggle('stale', stale);
  if (stale) {
    $('thermal-lamp').className = 'lamp';
    const label = $('thermal-label');
    label.className = 'lamp-label';
    label.textContent = t('thermal.stale', { v: Math.round(age / 1000) });
    if (lastStats && v25PageSnap) feedV25Pages(null, false);
  }
  renderHeader(lastStats);
}
setInterval(staleTick, 1000);

/* Measured fan maxima (rpm) and their calibration points from the fan files. Reading them can block for seconds, so it happens
 * once per profile and after a measurement, never per tick. */
let fanMax = {};
let fanPoints = {};
let fanMaxProfile = null; // the profile already asked for; null asks again
let fanMaxSeq = 0; // only the latest read counts

function readFanMax(profile) {
  fanMaxProfile = profile;
  const seq = ++fanMaxSeq;
  const settle = (cfg) => {
    if (seq !== fanMaxSeq) return;
    // A failed read keeps what was known; a value saved by this window fills the gaps.
    const read = cfg && cfg.ok !== false ? cfg.max_rpm || {} : fanMax;
    const saved = window.RogV25PageFans?.loadCalibration(window.localStorage) || {};
    const known = Object.entries(saved).map(([key, cal]) => [key, cal?.maxRpm]);
    fanMax = Object.fromEntries([...known, ...Object.entries(read)].filter(([, rpm]) => rpm > 0));
    fanPoints = (cfg && cfg.calibration) || fanPoints;
  };
  Promise.resolve().then(() => window.rog.getFanConfig(profile)).then(settle, () => settle(null));
}

// Puts each fan's measured maximum on the snapshot: Summary, sidebar and fan pages scale by it.
function addFanMax(stats) {
  const name = stats.ppd_profile || stats.asus_profile;
  if (name && normalizeFanProfile(name) !== fanMaxProfile) readFanMax(normalizeFanProfile(name));
  for (const fan of stats.fans || []) {
    const key = String(fan.label).replace(/_fan$/, '');
    if (fanMax[key] > 0) fan.max_rpm = fanMax[key];
    if (fanPoints[key]) fan.calibration = fanPoints[key];
  }
}

// Every measurement goes through here, so the new maxima are read even if its page is gone.
async function benchmarkFans() {
  const res = await window.rog.fanBenchmark();
  if (res && res.ok) {
    // The result stands even if the read after it fails; a read still on its way is older.
    fanMaxSeq += 1;
    fanMax = res.max || fanMax;
    fanPoints = res.calibration || fanPoints;
    fanMaxProfile = null;
  }
  return res;
}

function update(stats) {
  addFanMax(stats);
  lastStats = stats;
  lastStatsAt = Date.now();
  backendDown = backendReconnecting = false;
  document.body.classList.remove('stale');
  const cpu = stats.cpu || {};
  const sys = stats.sys || {};
  const limits = stats.limits || {};

  /* lamp — usa nombres "bare" propios (cold/normal/hot/critical) que ya
   * existen en el CSS de la lámpara; very-hot de tempClass() mapea a critical
   * aquí para no romper ese contrato previo (la lámpara no es #cpu-temp/#gpu-temp). */
  const lamp = $('thermal-lamp');
  const rawCls = tempClass(cpu.avg, limits.cpu).replace('t-', '') || '';
  const cls = rawCls === 'very-hot' ? 'critical' : rawCls;
  lamp.className = 'lamp ' + cls;
  const lampIdx = { cold: 0, normal: 1, hot: 2, critical: 3 }[cls];
  const lampState = lampIdx != null ? LAMP_STATES[lampIdx] : null;
  const label = $('thermal-label');
  label.textContent = lampState ? t(lampState[1]) : '—';
  label.title = lampState ? t(lampState[2], { temp: fmt(cpu.avg, 1) }) : t('thermal.unknown_title');
  label.setAttribute('aria-label', label.title);
  label.className = 'lamp-label ' + cls;

  /* cpu */
  $('cpu-model').textContent = cpu.model || '';
  const cpuTemp = $('cpu-temp');
  cpuTemp.textContent = fmt(cpu.avg, 1);
  cpuTemp.className = tempClass(cpu.avg, limits.cpu);
  // Uso total (None en la 1ª muestra → '--', nunca un 0 falso)
  $('cpu-util').textContent = SV.fmtPct(cpu.usage);
  const cpuMax = $('cpu-max');
  cpuMax.textContent = SV.fmtDeg(cpu.max);
  cpuMax.title = `${t('common.min')} ${SV.fmtDeg(cpu.min)}`;
  $('cpu-pkg').textContent = SV.fmtDeg(cpu.package);
  $('cpu-hot').textContent = cpu.hot90 ?? '--';
  $('cpu-freq').textContent = fmt(cpu.freq_ghz, 2);
  const cpuWatts = $('cpu-watts');
  // without RAPL access the value is unknown like any other: '--' (the note under the grid says why)
  cpuWatts.textContent = stats.rapl_available ? fmt(stats.cpu_watts, 1) : '--';
  // only flag power that is actually abnormal, not just "is a number"
  cpuWatts.className = (stats.cpu_watts ?? 0) >= cpuPowerWarnW() ? 'accent' : '';
  $('cpu-throttle').textContent = cpu.throttle_count ?? '--';
  // EPP corto: "balance_performance" no cabía en la celda y pisaba a Uptime.
  const epp = $('cpu-epp');
  epp.textContent = EPP_SHORT[cpu.epp] || cpu.epp || '--';
  epp.title = cpu.epp ? `EPP (energy_performance_preference): ${cpu.epp}` : '';
  $('cpu-uptime').textContent = fmtUptime(SV.uptimeSeconds(sys));

  /* gpu */
  const gpu = stats.gpu || {};
  const active = gpu.active;
  refreshGpuTooltips(active);
  // Sin supergfxd no hay modo que mostrar: la celda se oculta en vez de enseñar '--'.
  $('gpu-mode').textContent = (gpu.mode || '--') + (gpu.pending ? ` → ${gpu.pending}` : '');
  $('gpu-mode-stat').classList.toggle('hidden', !gpu.mode);
  if (active) {
    $('gpu-off-note').classList.add('hidden');
    $('gpu-name').textContent = active.name || '';
    const gt = $('gpu-temp');
    gt.textContent = fmt(active.temp, 0);
    gt.className = tempClass(active.temp, limits.gpu);
    $('gpu-util').textContent = SV.fmtPct(active.util);
    $('gpu-watts').textContent = fmt(active.power, 1);
    $('gpu-clock').textContent = fmt(active.clock_mhz, 0);
    $('gpu-vram-clock').textContent = fmt(active.vram_clock_mhz, 0);
    $('gpu-vram').textContent = active.vram_total
      ? fmtGbPairFromMb(active.vram_used, active.vram_total) : '--';
  } else {
    $('gpu-off-note').classList.remove('hidden');
    $('gpu-temp').textContent = '--';
    $('gpu-util').textContent = $('gpu-watts').textContent = $('gpu-vram').textContent = '--';
    $('gpu-clock').textContent = $('gpu-vram-clock').textContent = '--';
  }

  /* pending banner */
  const banner = $('pending-banner');
  if (gpu.pending) {
    $('pending-mode').textContent = `${gpu.mode || '?'} → ${gpu.pending}`;
    $('pending-action').textContent = gpuPendingActionText(gpu.pending_action, gpu.pending);
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  /* segmented controls */
  showProfile(stats.ppd_profile);
  if (typeof v25Shell !== 'undefined' && v25Shell) {
    v25LastSnapshot = stats;
    v25Shell.updateSnapshot(stats);
    updateV25Thumbnails(stats);
    syncV25DynamicPages(stats);
  }
  const freshStats = stats !== v25SeenStats;
  v25SeenStats = stats;
  // a repaint of old readings does not bring lost ones back
  feedV25Pages(freshStats ? stats : v25PageSnap, freshStats);
  if (typeof v25Summary !== 'undefined' && v25Summary) {
    v25Summary.update(stats);
  }
  if (typeof v25PageCpu !== 'undefined' && v25PageCpu) {
    v25PageCpu.update(stats);
  }
  if (typeof v25PageMem !== 'undefined' && v25PageMem) {
    v25PageMem.update(stats);
  }
  if (typeof v25PageGpu0 !== 'undefined' && v25PageGpu0) {
    v25PageGpu0.update(stats);
  }
  if (typeof v25PageGpu1 !== 'undefined' && v25PageGpu1) {
    v25PageGpu1.update(stats);
  }
  for (const p of v25DiskPages.values()) p.update(stats);
  for (const p of v25NetPages.values()) p.update(stats);
  for (const p of v25FanPages.values()) p.update(stats, fanCfg);
  document.querySelectorAll('#gpu-seg button').forEach((b) => {
    setSegActive(b, b.dataset.gpu === gpu.mode);
    b.classList.toggle('busy', gpuBusy);
  });

  /* fans */
  renderFans(stats.fans || []);
  // aura null = el lector falló (no es «falta asusctl»): no cambia nada de lo que hay en pantalla
  if (stats.aura && (!auraState || (!musicModeActive && !auraDirty && !auraFocused && !auraApplying))) {
    renderAura(stats.aura);
  }

  /* charts — con la ventana oculta/minimizada no se pinta (visibilitychange repinta al volver) */
  const visible = !document.hidden;
  if (visible) {
    const series = stats.series || {};
    histList.forEach((key) => {
      const id = `chart-${key}`;
      if (!$(id)) return;
      drawHistChart($(id), key, series, sys);
      if (key === 'swap_gb') {           // sin swap: decirlo, no dibujar un 0 falso
        const lbl = $(id).parentElement.querySelector('label');
        const k = sys.swap_total_gb > 0 ? 'chart.swap_gib' : 'chart.no_swap';
        if (lbl.dataset.i18n !== k) { lbl.dataset.i18n = k; lbl.textContent = t(k); }
      }
    });
  }

  $('rapl-note').classList.toggle('hidden', !!stats.rapl_available);

  /* system */
  $('ram-label').textContent = SV.fmtRam(sys);
  $('ram-bar').style.width = clampPct(sys.ram_percent) + '%';
  const vramTotal = active?.vram_total;
  const vramUsed = active?.vram_used;
  const vramPercent = vramTotal && vramUsed != null ? Math.round(clampPct(vramUsed * 100 / vramTotal)) : 0;
  $('vram-label').textContent = vramTotal ? fmtGbPairFromMb(vramUsed, vramTotal) : '--';
  $('vram-bar').style.width = `${vramPercent}%`;
  $('vram-meter').classList.toggle('disabled', !vramTotal);

  // Disk panel (dedicated "Discos" block — disks.js renders into #disks-live)
  if (window.disksModule) {
    window.disksModule.render(sys.disks || [], sys.nvme_temps || [], sys);
  }
  // the space-usage window offers the same disks as one-click scans
  if (window.RogDiskUsage && typeof window.RogDiskUsage.setDisks === 'function') {
    window.RogDiskUsage.setDisks(sys.disks || []);
  }

  $('net').textContent = SV.fmtNet(sys);
  $('load').textContent = SV.fmtLoad(sys.load);
  const bat = stats.battery;
  $('battery').textContent = bat && bat.capacity != null
    ? `${bat.capacity}%${bat.charge_limit ? ' (' + t('battery.charge_limit_inline', { pct: bat.charge_limit }) + ')' : ''}`
    : '--';
  if (window.RogBattery) window.RogBattery.render(bat);
  // Profile: "ASUS profile" with asus-wmi; on other vendors, generic platform_profile + options
  // (read-only: changing it needs root and the privileged helper, which does not exist yet).
  const pv = window.RogDrivers ? window.RogDrivers.profileView(stats) : { value: stats.asus_profile || '--', labelKey: 'common.asus_profile', choices: '', title: '' };
  $('asus-profile').textContent = pv.value;
  const profileLabel = $('asus-profile-label');
  if (profileLabel && profileLabel.dataset.i18n !== pv.labelKey) {
    profileLabel.dataset.i18n = pv.labelKey;
    profileLabel.textContent = t(pv.labelKey);
  }
  const choicesEl = $('platform-profile-choices');
  if (choicesEl) {
    choicesEl.textContent = pv.choices;
    choicesEl.classList.toggle('hidden', !pv.choices);
  }
  $('asus-profile-cell')?.setAttribute('title', pv.title);

  /* power source */
  const src = $('power-source');
  const ps = SV.powerSource(bat);   // on_ac null (sin adaptador legible) NO es «batería»
  if (bat && ps.kind !== 'unknown') {
    const pct = ps.pct;
    const onAc = ps.kind === 'ac';
    src.textContent = onAc ? t('topbar.ac') : t('topbar.battery');
    src.title = onAc
      ? t('topbar.power_source_ac_title', { pct })
      : t('topbar.power_source_battery_title', { pct });
    src.setAttribute('aria-label', src.title);
    src.className = 'power-source ' + (onAc ? 'ac' : 'bat');
  } else {
    src.textContent = '—';
    src.title = t('topbar.power_source_unknown_title');
    src.setAttribute('aria-label', src.title);
    src.className = 'power-source';
  }

  /* events — [hora, nivel, msg, categoría, ctx]; 4º y 5º opcionales (aditivos) */
  // Every event the backend keeps (up to 60), newest first; the list
  // shows 10 and "Show 10 more" (event-detail.js + paged-list.js).
  const events = (stats.events || []).slice(-60).reverse();
  const eventsSig = (window.i18n ? window.i18n.get() : '') + '\n' + events.map((e) => `${e[0]}|${e[1]}|${e[2]}`).join('\n');
  if (eventsSig === lastEventsSig) { /* sin cambios: no tocar el DOM */ }
  else if (window.RogEventDetail) { lastEventsSig = eventsSig; window.RogEventDetail.renderList(events); }
  else {
    lastEventsSig = eventsSig;
    $('events').innerHTML = events.length
      ? events.map((e) => {
          const [ts, level, msg, key] = e;
          const k = key || 'info';
          return `<li class="${level}" data-key="${k}"><time>${ts}</time>${msg}</li>`;
        }).join('')
      : `<li class="dim">${t('events.none')}</li>`;
  }

  /* processes — DOS columnas separadas: % CPU total (todos los núcleos) y
     % NÚCLEO (uso de un solo núcleo, estilo `top`). Antes iban pegados. */
  const procsTable = $('procs');
  const procRows = stats.procs || [];
  const procsSig = `${procsSort.key}|${procsSort.dir}|${procsPager ? procsPager.limit : ''}|${window.i18n ? window.i18n.get() : ''}|`
    + procRows.map((p) => `${p.pid}:${p.name}:${p.cpu}:${p.cpu_core}:${p.mem_mb}`).join(',');
  if (visible && procsSig !== lastProcsSig) {
  lastProcsSig = procsSig;
  if (procsTable) procsTable.dataset.sortCol = colClass(procsSort.key);
  const sortedProcs = sortRows(procRows, procsSort);
  const shownProcs = procsPaged.visible(procsPager, sortedProcs);
  $('procs-body').innerHTML = shownProcs.map((p) => {
    const core = procCoresHtml(p);
    return `<tr data-pid="${escapeHtml(p.pid)}" data-name="${escapeHtml(p.name)}" title="${escapeHtml(t('procs.kill', { name: p.name }))}">
        <td class="pid">${escapeHtml(p.pid)}</td><td class="pname">${escapeHtml(p.name)}</td>
        <td class="cpu r">${p.cpu.toFixed(1)}%</td>
        <td class="cpu-core r">${core}</td>
        <td class="mem r">${formatMem(p.mem_mb, 'MiB')}</td></tr>`;
  }).join('') + padRowsHtml(shownProcs.length, PROCS_RESERVED_ROWS);
  applySortIndicators(procsTable, procsSort);
  procsPaged.syncButton($('procs-more'), procsPager, sortedProcs.length, t);
  }

  renderHeader(stats);
  if (!$('vram-modal').classList.contains('hidden')) fillVramModal();   // «reintenta solo»: el modal se refresca

  /* v18: diagnóstico hub — actualizar cards si el modal está abierto */
  try { if (typeof window.diagUpdateInfo === 'function') window.diagUpdateInfo(stats); } catch (_) {}
}

/* ---------- actions ---------- */

function closeControlMenus(except = '') {
  document.querySelectorAll('[data-menu-panel]').forEach((panel) => {
    const name = panel.dataset.menuPanel;
    panel.classList.toggle('hidden', name !== except);
  });
  document.querySelectorAll('[data-menu-toggle]').forEach((btn) => {
    const open = btn.dataset.menuToggle === except;
    btn.classList.toggle('active', open);
    btn.setAttribute('aria-expanded', String(open));
  });
}

document.querySelectorAll('[data-menu-toggle]').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const name = btn.dataset.menuToggle;
    const panel = document.querySelector(`[data-menu-panel="${name}"]`);
    closeControlMenus(panel && panel.classList.contains('hidden') ? name : '');
  });
});
document.querySelectorAll('[data-menu-panel]').forEach((panel) => {
  panel.addEventListener('click', (e) => {
    if (e.target.closest('button')) closeControlMenus();
  });
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.control-menu')) closeControlMenus();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeControlMenus();
});

/* Elementos [role="button"][tabindex] que no son <button>: Enter/Espacio = clic (teclado). */
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const el = e.target.closest && e.target.closest('[role="button"][tabindex]');
  if (!el) return;
  e.preventDefault();
  el.click();
});

/* ---------- nav collapse / expand ---------- */
(function initNavCollapse() {
  const btn = $('nav-collapse-btn');
  const controls = document.querySelector('#topbar .controls');
  if (!btn || !controls) return;
  const COLLAPSED = 'nav-collapsed';
  function applyCollapse(collapsed) {
    controls.classList.toggle(COLLAPSED, collapsed);
    btn.classList.toggle(COLLAPSED, collapsed);
    btn.setAttribute('aria-expanded', String(!collapsed));
  }
  applyCollapse(localStorage.getItem('navCollapsed') === '1');
  btn.addEventListener('click', () => {
    const next = !controls.classList.contains(COLLAPSED);
    localStorage.setItem('navCollapsed', next ? '1' : '0');
    applyCollapse(next);
  });
}());

const PROFILE_KEY = {
  'power-saver': 'profile.power_saver',
  'balanced':    'profile.balanced',
  'performance': 'profile.performance',
};
document.querySelectorAll('#profile-seg button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const profile = btn.dataset.profile;
    const click = ++profileClick;
    holdProfile(profile, PROFILE_IN_FLIGHT_MS);
    const label = t(PROFILE_KEY[profile] || 'profile.balanced');
    const res = await window.rog.setProfile(profile);
    if (click !== profileClick || res.code === 'superseded') return;
    if (res.ok) {
      holdProfile(profile, PROFILE_REPLY_MS);
      toast(t('profile.changed', { p: label }));
      return;
    }
    const real = normalizeProfile(res.profile) || '';
    holdProfile(real, PROFILE_REPLY_MS);
    if (!real) toast(t('profile.unconfirmed', { p: label }), 'err');
    else if (real === profile) toast(t('profile.not_sure', { p: label }), 'err');
    else toast(t('profile.not_switched', { p: label, a: t(PROFILE_KEY[real] || real) }), 'err');
  });
});

document.querySelectorAll('#gpu-seg button').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (gpuBusy) return;
    const mode = btn.dataset.gpu;
    if (lastStats?.gpu?.mode === mode && !lastStats?.gpu?.pending) {
      toast(t('gpu.already_in', { mode }));
      return;
    }
    if (!(await rogConfirm(gpuSwitchWarning(mode), { title: t('topbar.gpu_seg') }))) return;
    gpuBusy = true;
    toast(t('gpu.requesting', { mode }));
    const res = await window.rog.setGpuMode(mode);
    gpuBusy = false;
    toast(res.ok ? gpuRequestToast(mode, res) : t('gpu.request_failed', { err: res.err || res.out }));
  });
});

// El botón ACTUALIZAR del menú SISTEMA se removió (vive en MANTENIMIENTO). El
// handler se conserva guardado por si vuelve a existir.
$('update-btn')?.addEventListener('click', async () => {
  const label = $('update-label');
  const btn = $('update-btn');
  if (btn.dataset.ready === '1') {
    label.textContent = 'ACTUALIZANDO…';
    const res = await window.rog.doUpdate();
    btn.dataset.ready = '';
    btn.classList.remove('attention');
    label.textContent = 'ACTUALIZAR';
    toast(res.ok ? t(updateDoneKey(res)) : t('maint.status_error', { err: res.err }));
    return;
  }
  label.textContent = 'BUSCANDO…';
  const res = await window.rog.checkUpdate();
  if (!res.ok) {
    label.textContent = 'ACTUALIZAR';
    toast(`No se pudo verificar: ${res.err}`);
  } else if (res.behind > 0) {
    btn.dataset.ready = '1';
    btn.classList.add('attention');
    label.textContent = `INSTALAR ${res.behind} CAMBIO${res.behind > 1 ? 'S' : ''}`;
    toast(`Actualizaciones disponibles:\n${res.log}`);
  } else {
    label.textContent = 'AL DÍA ✓';
    setTimeout(() => { label.textContent = 'ACTUALIZAR'; }, 4000);
  }
});

// Message after do-update: npm 'updated' needs an app restart (new Electron), 'failed' or
// 'missing' leaves the command to run by hand.
function updateDoneKey(res) {
  if (res.npm === 'failed' || res.npm === 'missing') return 'maint.status_updated_npm_failed';
  return res.restart ? 'maint.status_updated_restart' : 'maint.status_updated';
}

if (window.i18n && window.i18n.register) {
  window.i18n.register({
    'dlg.save_apply': { es: 'Guardar y aplicar', en: 'Save and apply', fr: 'Enregistrer et appliquer', it: 'Salva e applica', pt: 'Guardar e aplicar', zh: '保存并应用', ja: '保存して適用', ko: '저장 및 적용' },
    'dlg.maint_update': { es: 'Buscar actualización', en: 'Check for update', fr: 'Rechercher une mise à jour', it: 'Cerca aggiornamento', pt: 'Verificar atualização', zh: '检查更新', ja: '更新を確認', ko: '업데이트 확인' },
    'dlg.maint_reinstall': { es: 'Reinstalar o reparar', en: 'Reinstall or repair', fr: 'Réinstaller ou réparer', it: 'Reinstalla o ripara', pt: 'Reinstalar ou reparar', zh: '重新安装或修复', ja: '再インストールまたは修復', ko: '재설치 또는 수리' },
    'dlg.maint_uninstall': { es: 'Desinstalar', en: 'Uninstall', fr: 'Désinstaller', it: 'Disinstalla', pt: 'Desinstalar', zh: '卸载', ja: 'アンインストール', ko: '제거' },
    'dlg.maint_sub': { es: 'Actualiza, reinstala o desinstala ROG Monitor. Tus ajustes se conservan.', en: 'Update, reinstall or uninstall ROG Monitor. Your settings are kept.', fr: 'Mettez à jour, réinstallez ou désinstallez ROG Monitor. Vos réglages sont conservés.', it: 'Aggiorna, reinstalla o disinstalla ROG Monitor. Le impostazioni vengono conservate.', pt: 'Atualize, reinstale ou desinstale o ROG Monitor. As definições são mantidas.', zh: '更新、重新安装或卸载 ROG Monitor。您的设置会保留。', ja: 'ROG Monitor の更新、再インストール、アンインストールを行います。設定は保持されます。', ko: 'ROG Monitor를 업데이트, 재설치 또는 제거합니다. 설정은 유지됩니다.' },
    'dlg.alerts_sub': { es: 'Elige cuándo avisa el monitor y a qué temperaturas cambian los colores.', en: 'Set when the monitor warns you and at which temperatures the colors change.', fr: 'Choisissez quand le moniteur vous avertit et à quelles températures les couleurs changent.', it: 'Scegli quando il monitor ti avvisa e a quali temperature cambiano i colori.', pt: 'Escolha quando o monitor avisa e a que temperaturas as cores mudam.', zh: '设置监视器何时提醒您，以及颜色在什么温度变化。', ja: 'モニターが警告するタイミングと、色が変わる温度を設定します。', ko: '모니터가 경고하는 시점과 색이 바뀌는 온도를 설정합니다.' },
    'dlg.maint_check_failed': { es: 'No se pudo buscar actualizaciones. Revisa la conexión y vuelve a intentarlo.', en: 'Updates could not be checked. Check your connection and try again.', fr: 'Impossible de rechercher des mises à jour. Vérifiez la connexion et réessayez.', it: 'Impossibile cercare aggiornamenti. Controlla la connessione e riprova.', pt: 'Não foi possível procurar atualizações. Verifique a ligação e tente novamente.', zh: '无法检查更新。请检查网络连接后重试。', ja: '更新を確認できませんでした。接続を確認して、もう一度お試しください。', ko: '업데이트를 확인할 수 없습니다. 연결을 확인하고 다시 시도하세요.' },
    'dlg.maint_failed': { es: 'No terminó. ROG Monitor puede haber quedado a medias: vuelve a intentarlo.', en: 'It did not finish. ROG Monitor may be only partly changed: try again.', fr: 'L’opération n’est pas terminée. ROG Monitor n’est peut-être modifié qu’en partie : réessayez.', it: 'L’operazione non è terminata. ROG Monitor potrebbe essere modificato solo in parte: riprova.', pt: 'A operação não terminou. O ROG Monitor pode ter ficado alterado só em parte: tente novamente.', zh: '操作未完成。ROG Monitor 可能只完成了部分更改，请重试。', ja: '完了しませんでした。ROG Monitor の変更が一部だけの可能性があります。もう一度お試しください。', ko: '완료되지 않았습니다. ROG Monitor가 일부만 변경되었을 수 있으니 다시 시도하세요.' },
    'dlg.maint_update_failed': { es: 'La actualización no terminó. Revisa la conexión y que esta copia de ROG Monitor no tenga cambios propios, y vuelve a intentarlo.', en: 'The update did not finish. Check your connection and that this copy of ROG Monitor has no changes of its own, then try again.', fr: 'La mise à jour n’est pas terminée. Vérifiez la connexion et que cette copie de ROG Monitor n’a pas ses propres changements, puis réessayez.', it: 'L’aggiornamento non è terminato. Controlla la connessione e che questa copia di ROG Monitor non abbia modifiche proprie, poi riprova.', pt: 'A atualização não terminou. Verifique a ligação e se esta cópia do ROG Monitor não tem alterações próprias, e tente novamente.', zh: '更新未完成。请检查网络连接，并确认此 ROG Monitor 副本没有自己的更改，然后重试。', ja: '更新が完了しませんでした。接続と、この ROG Monitor に独自の変更がないことを確認して、もう一度お試しください。', ko: '업데이트가 완료되지 않았습니다. 연결 상태와 이 ROG Monitor 사본에 자체 변경 사항이 없는지 확인한 후 다시 시도하세요.' },
    'dlg.maint_local_changes': { es: 'No se actualizó nada: esta copia de ROG Monitor tiene archivos modificados. Guarda o deshaz esos cambios y vuelve a intentarlo.', en: 'Nothing was updated: this copy of ROG Monitor has modified files. Save or undo those changes and try again.', fr: 'Rien n’a été mis à jour : cette copie de ROG Monitor contient des fichiers modifiés. Enregistrez ou annulez ces changements, puis réessayez.', it: 'Nessun aggiornamento: questa copia di ROG Monitor contiene file modificati. Salva o annulla le modifiche e riprova.', pt: 'Nada foi atualizado: esta cópia do ROG Monitor tem ficheiros modificados. Guarde ou desfaça essas alterações e tente novamente.', zh: '未进行任何更新：此 ROG Monitor 副本中有已修改的文件。请保存或撤销这些更改，然后重试。', ja: '何も更新されていません。この ROG Monitor には変更されたファイルがあります。変更を保存するか元に戻してから、もう一度お試しください。', ko: '업데이트된 것이 없습니다. 이 ROG Monitor 사본에 수정된 파일이 있습니다. 변경 사항을 저장하거나 되돌린 후 다시 시도하세요.' },
    'dlg.maint_diverged': { es: 'No se actualizó nada: esta copia de ROG Monitor tiene cambios propios que no están en la versión publicada. Publícalos o apártalos y vuelve a intentarlo.', en: 'Nothing was updated: this copy of ROG Monitor has its own changes that are not in the published version. Publish them or set them aside, then try again.', fr: 'Rien n’a été mis à jour : cette copie de ROG Monitor a ses propres changements, absents de la version publiée. Publiez-les ou mettez-les de côté, puis réessayez.', it: 'Nessun aggiornamento: questa copia di ROG Monitor ha modifiche proprie che non sono nella versione pubblicata. Pubblicale o mettile da parte e riprova.', pt: 'Nada foi atualizado: esta cópia do ROG Monitor tem alterações próprias que não estão na versão publicada. Publique-as ou ponha-as de parte e tente novamente.', zh: '未进行任何更新：此 ROG Monitor 副本包含已发布版本中没有的更改。请发布或另行保存这些更改，然后重试。', ja: '何も更新されていません。この ROG Monitor には公開版にない独自の変更があります。公開するか別に保管してから、もう一度お試しください。', ko: '업데이트된 것이 없습니다. 이 ROG Monitor 사본에 게시된 버전에 없는 자체 변경 사항이 있습니다. 게시하거나 따로 보관한 후 다시 시도하세요.' },
    'dlg.alerts_save_failed': { es: 'No se guardó y nada cambió. Revisa que el verde sea menor que el amarillo y el amarillo menor que el naranja, sin casillas vacías, y vuelve a intentarlo.', en: 'Not saved, and nothing changed. Check that green is below yellow and yellow is below orange, with no empty box, then try again.', fr: 'Rien n’a été enregistré ni modifié. Vérifiez que le vert est inférieur au jaune et le jaune à l’orange, sans case vide, puis réessayez.', it: 'Non salvato, nulla è cambiato. Controlla che il verde sia inferiore al giallo e il giallo all’arancione, senza caselle vuote, poi riprova.', pt: 'Não foi guardado e nada mudou. Verifique se o verde é menor que o amarelo e o amarelo menor que o laranja, sem caixas vazias, e tente novamente.', zh: '未保存，也未做任何更改。请确认绿色低于黄色、黄色低于橙色，且没有空白框，然后重试。', ja: '保存されず、何も変更されていません。緑は黄より低く、黄はオレンジより低く、空欄がないことを確認して、もう一度お試しください。', ko: '저장되지 않았으며 변경된 내용도 없습니다. 초록이 노랑보다 낮고 노랑이 주황보다 낮은지, 빈 칸이 없는지 확인한 후 다시 시도하세요.' },
    'dlg.about_failed': { es: 'No se pudo leer la versión. Vuelve a intentarlo.', en: 'The version could not be read. Try again.', fr: 'Impossible de lire la version. Réessayez.', it: 'Impossibile leggere la versione. Riprova.', pt: 'Não foi possível ler a versão. Tente novamente.', zh: '无法读取版本。请重试。', ja: 'バージョンを読み取れませんでした。もう一度お試しください。', ko: '버전을 읽을 수 없습니다. 다시 시도하세요.' },
  });
  for (const [selector, key] of [['#alerts-save', 'dlg.save_apply'], ['#maint-update', 'dlg.maint_update'],
    ['#maint-reinstall', 'dlg.maint_reinstall'], ['#maint-uninstall', 'dlg.maint_uninstall'],
    ['#maintenance-modal .sub[data-i18n="maint.sub"]', 'dlg.maint_sub'],
    ['#alerts-modal .sub[data-i18n="alerts.sub"]', 'dlg.alerts_sub']]) {
    const el = document.querySelector(selector);
    if (el?.dataset) el.dataset.i18n = key;
  }
  window.i18n.apply();
}

/* ---------- mantenimiento (actualizar / reinstalar / desinstalar) ---------- */
function maintStatus(msg) {
  const el = $('maint-status');
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hidden', !msg);
}
$('maintenance-btn')?.addEventListener('click', () => {
  maintStatus('');
  $('maintenance-modal').classList.remove('hidden');
});
$('maint-close')?.addEventListener('click', () => $('maintenance-modal').classList.add('hidden'));
$('maintenance-modal')?.addEventListener('click', (e) => {
  if (e.target === $('maintenance-modal')) $('maintenance-modal').classList.add('hidden');
});
$('maint-update')?.addEventListener('click', async () => {
  maintStatus(t('maint.status_checking'));
  let res = null;
  try { res = await within10s(window.rog.checkUpdate()); } catch (_) { /* reported below */ }
  if (!res || !res.ok) { maintStatus(t('dlg.maint_check_failed')); return; }
  if (res.behind > 0) {
    maintStatus(t('maint.status_installing', { n: res.behind }));
    let up = null;
    try { up = await window.rog.doUpdate(); } catch (_) { /* reported below */ }
    // These two stop before anything is changed, and trying again alone does not help.
    const stopped = { local_changes: 'dlg.maint_local_changes', diverged: 'dlg.maint_diverged' }[up?.code];
    const failed = stopped || (up ? 'dlg.maint_update_failed' : 'dlg.maint_failed');
    maintStatus(up && up.ok ? t(updateDoneKey(up)) : t(failed));
  } else {
    maintStatus(t('maint.status_current'));
  }
});
$('maint-reinstall')?.addEventListener('click', async () => {
  maintStatus(t('maint.status_reinstalling'));
  let res = null;
  try { res = await window.rog.reinstallApp(); } catch (_) { /* reported below */ }
  maintStatus(res && res.ok ? t('maint.status_reinstalled') : t('dlg.maint_failed'));
});
$('maint-uninstall')?.addEventListener('click', async () => {
  const purge = $('maint-purge').checked;
  const msg = purge
    ? t('confirm.uninstall_purge')
    : t('confirm.uninstall_keep');
  const options = { title: t('maint.uninstall_title'), okLabel: t('dlg.maint_uninstall'), danger: true };
  if (!(await rogConfirm(msg + t('confirm.uninstall_pw_note'), options))) return;
  maintStatus(t('maint.status_uninstalling'));
  let res = null;
  try { res = await window.rog.uninstallApp({ purge }); } catch (_) { /* reported below */ }
  maintStatus(res && res.ok ? t('maint.status_uninstalled') : t('dlg.maint_failed'));
});

/* ---------- wiring ---------- */

$('hist-mode').addEventListener('click', () => setHistCharts(CE.nextPresetList(histList, HIST_PRESETS)));
setHistCharts(histList);

window.rog.onStats(update);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && lastStats) update(lastStats);
});
window.rog.onBackendDown(onBackendDown);
function onBackendDown() {
  backendDown = true;
  renderHeader(lastStats);
  recordLocalError('backend-down', { message: 'backend down — restarting' });
}
// Watchdog / exit handler emits this before auto-recover fires so the pill
// shows feedback immediately instead of freezing silently.
if (window.rog.onBackendReconnecting) {
  window.rog.onBackendReconnecting(() => {
    backendReconnecting = true;
    renderHeader(lastStats);
  });
}
window.rog.onMusicStatus((status) => {
  lastMusicStatus = status && typeof status === 'object' ? status : null;
  renderMusicBeat();
  renderMusicBand();
});
window.rog.onMusicLevels?.((message) => {
  if (!musicModeActive || !Array.isArray(message?.levels)) return;
  if (auraAxis?.lo !== message.lo_hz || auraAxis?.hi !== message.hi_hz) {
    auraAxis = { lo: message.lo_hz, hi: message.hi_hz };
    renderMusicBand();
  }
  drawMusicLevels(message.levels);
});
if (window.rog.onMusicExternal) {
  window.rog.onMusicExternal((status) => {
    lastExternalStatus = status && typeof status === 'object' ? status : null;
    renderMusicExternal();
  });
}
window.rog.onMusicStopped(() => {
  musicStopped();
  markAuraDirty(false);
  refreshAuraState();
});
/* Ayuda > Acerca de: la versión solo se muestra aquí (V22-D10). */
let aboutInfo = null;
let aboutFailed = false;
function renderAbout() {
  $('about-version').textContent = aboutInfo
    ? t('about.version', { app: aboutInfo.appVersion, core: aboutInfo.coreVersion })
    : (aboutFailed ? t('dlg.about_failed') : '—');
  $('about-folder').textContent = aboutInfo ? t('about.folder', { repo: aboutInfo.repo || '—' }) : '';
  $('about-retry')?.classList.toggle('hidden', !aboutFailed);
}
async function loadAbout() {
  aboutFailed = false;
  renderAbout();
  let info = null;
  try { info = await within10s(window.rog.appInfo()); } catch (_) { /* reported below */ }
  if (info && info.appVersion) aboutInfo = info;
  aboutFailed = !aboutInfo;
  if (aboutFailed) {
    dialogRetry('about-retry', $('about-folder'), () => {
      $('about-modal').focus(); // the button is about to hide: keep the keyboard inside the dialog
      loadAbout();
    });
  }
  renderAbout();
}
loadAbout();
$('about-btn').addEventListener('click', () => {
  closeControlMenus();
  $('about-modal').classList.remove('hidden');
  if (aboutInfo) renderAbout(); else loadAbout();
});
$('about-close').addEventListener('click', () => $('about-modal').classList.add('hidden'));
$('about-modal').addEventListener('click', (e) => { if (e.target === $('about-modal')) $('about-modal').classList.add('hidden'); });
window.addEventListener('resize', () => lastStats && update(lastStats));

/* ---------- zoom (ctrl+wheel, ctrl +/-/0) ---------- */
let zoomSaveTimer = null;
function persistCurrentZoom() {
  if (typeof syncSizeSeg === 'function') syncSizeSeg();
  clearTimeout(zoomSaveTimer);
  zoomSaveTimer = setTimeout(() => {
    const level = parseFloat(lsGet('zoomLevel') || '0');
    saveUiSettings({
      appearance: currentAppearanceForSettings({ zoom_level: Number.isFinite(level) ? level : 0 }),
    }).catch(() => {});
  }, 300);
}

window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  window.rog.zoom(e.deltaY < 0 ? 0.5 : -0.5);
  persistCurrentZoom();
}, { passive: false });
window.addEventListener('keydown', (e) => {
  if (!e.ctrlKey) return;
  if (e.key === '+' || e.key === '=') { e.preventDefault(); window.rog.zoom(0.5); persistCurrentZoom(); }
  if (e.key === '-') { e.preventDefault(); window.rog.zoom(-0.5); persistCurrentZoom(); }
  if (e.key === '0') { e.preventDefault(); window.rog.zoom(null); persistCurrentZoom(); }
});

/* ---------- i18n / idioma ---------- */

// Idiomas con nombres nativos (en sincronía con i18n.js)
// Sin banderas/emojis: el selector usa LANG_META (i18n.js) con nombre nativo
// y una insignia con el código de idioma. Fallback local por si i18n no cargó.
const LANG_FALLBACK = [
  { code: 'es', native: 'Español'  },
  { code: 'en', native: 'English'  },
  { code: 'fr', native: 'Français' },
  { code: 'it', native: 'Italiano' },
  { code: 'pt', native: 'Português' },
  { code: 'zh', native: '中文'      },
  { code: 'ja', native: '日本語'    },
  { code: 'ko', native: '한국어'    },
];

function buildLangGrid() {
  const grid = $('lang-grid');
  if (!grid) return;
  const active = window.i18n ? window.i18n.get() : 'es';
  const langs = (window.i18n && window.i18n.LANG_META) || LANG_FALLBACK;
  const focused = grid.contains?.(document.activeElement) ? document.activeElement.dataset.lang : '';
  grid.innerHTML = langs.map((l) => `
    <button class="lang-option${l.code === active ? ' active' : ''}" data-lang="${l.code}" type="button" aria-pressed="${l.code === active}">
      <span class="lang-flag">${l.code.toUpperCase()}</span>
      <span class="lang-name">${l.native || l.label}</span>
    </button>`).join('');
  grid.querySelectorAll('.lang-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (window.i18n) window.i18n.set(btn.dataset.lang);
      // Actualizar estado activo en el grid sin reconstruir
      grid.querySelectorAll('.lang-option').forEach((b) =>
        setSegActive(b, b.dataset.lang === btn.dataset.lang));
    });
  });
  if (focused) grid.querySelector(`[data-lang="${focused}"]`)?.focus();
}

$('lang-btn').addEventListener('click', () => {
  buildLangGrid();
  $('lang-modal').classList.remove('hidden');
});

if ($('lang-close')) {
  $('lang-close').addEventListener('click', () => $('lang-modal').classList.add('hidden'));
}
$('lang-modal').addEventListener('click', (e) => {
  if (e.target === $('lang-modal')) $('lang-modal').classList.add('hidden');
});

// Cuando cambia el idioma: re-aplica data-i18n al DOM, regenera el grid y
// persiste el idioma en el backend (reinicia el monitor para que los eventos
// NUEVOS salgan en el idioma elegido; el historial viejo se queda como está).
if (window.i18n) {
  let langSaveTimer = null;
  window.i18n.onChange((lang) => {
    window.i18n.apply();
    renderAbout();
    buildLangGrid();
    renderThemeGrid();
    // Re-pintar contenido dinámico ya visible (estados que no son data-i18n).
    // Cada llamada va protegida: un elemento/estado ausente nunca debe lanzar.
    try { if (typeof auraState !== 'undefined' && auraState) renderAura(auraState); } catch (_) {}
    try { renderMusicOptions(); } catch (_) {} // zones note: renderAura may not repaint
    try { if (typeof renderBenchmarkHistory === 'function') renderBenchmarkHistory(); } catch (_) {}
    try { renderBenchRun(); } catch (_) {}
    try { if (typeof lastStats !== 'undefined' && lastStats) update(lastStats); } catch (_) {}
    try { if (typeof refreshFanLanguage === 'function') refreshFanLanguage(); } catch (_) {}
    if (window.rog?.saveSettings && !settingsLangHydrating) {
      clearTimeout(langSaveTimer); // ponytail: debounce — reinicia el backend una sola vez
      langSaveTimer = setTimeout(() => saveUiSettings({ lang }), 400);
    }
  });
}

/* ---------- theme picker ---------- */

function themeText(id, part, fallback) {
  const key = `theme.${id}.${part}`;
  const value = t(key);
  return value === key ? fallback : value;
}

function renderThemeGrid() {
  const grid = $('theme-grid');
  if (!grid) return;
  // Following the system is the fourth choice; the colour mode row only offered Light and Dark again.
  $('mode-seg')?.classList.add('hidden');
  const system = t('theme.system').replace(/^[^\p{L}]+/u, '');
  grid.innerHTML = THEMES.map(([id, name]) => `
    <button class="theme-card" type="button" data-theme="${id}">
      <span class="swatch"><i class="a"></i><i></i><i></i></span>
      <span class="name">${escapeHtml(themeText(id, 'name', name))}</span>
    </button>`).join('') + `
    <button class="theme-card theme-system" type="button">
      <span class="swatch"><i class="a"></i><i></i><i></i></span>
      <span class="name">${escapeHtml(system)}</span>
    </button>`;
  grid.querySelector('.theme-system')?.addEventListener('click', () => {
    document.querySelector('#mode-seg button[data-mode="system"]')?.click();
  });
  grid.querySelectorAll('.theme-card[data-theme]').forEach((card) => {
    card.addEventListener('click', () => {
      const nextTheme = card.dataset.theme;
      const nextMode = nextTheme === 'light' ? 'light' : 'dark';
      localStorage.setItem('theme', nextTheme);
      localStorage.setItem('mode', nextMode);
      applyAppearance();
      saveUiSettings({ appearance: currentAppearanceForSettings({ theme: nextTheme, mode: nextMode }) }).catch(() => {});
    });
  });
  applyAppearance();
}

renderThemeGrid();

document.querySelectorAll('#mode-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.mode;
    const curTheme = knownTheme(localStorage.getItem('theme'), nextMode);
    const nextTheme = nextMode === 'light'
      ? 'light'
      : nextMode === 'dark'
        ? (curTheme === 'light' ? 'neon' : curTheme)
        : curTheme;
    localStorage.setItem('mode', nextMode);
    localStorage.setItem('theme', nextTheme);
    applyAppearance();
    saveUiSettings({ appearance: currentAppearanceForSettings({ theme: nextTheme, mode: nextMode }) }).catch(() => {});
  });
});
prefersDark.addEventListener('change', applyAppearance);

/* v16: el tema/modo/tamaño viven ahora dentro de #config-modal (ver región
   v16 Agente4 más abajo). El antiguo #theme-modal / #theme-btn ya no existen. */

/* ---------- alert thresholds / colors ---------- */

function setAlertsStatus(message, kind = '') {
  const el = $('alerts-status');
  if (!message) { el.textContent = ''; el.className = 'note hidden'; return; }
  el.textContent = message;
  el.className = `note ${kind}`.trim();
}

function fillAlertsForm(s) {
  const a = s.alerts || {};
  const c = s.temp_colors || {};
  $('set-cpu-temp-warn').value = a.cpu_temp_warn ?? '';
  $('set-gpu-temp-warn').value = a.gpu_temp_warn ?? '';
  $('set-cpu-power-warn').value = a.cpu_power_warn ?? '';
  $('set-fan-stopped').value = a.fan_stopped_cpu_temp ?? '';
  $('set-cooldown').value = a.cooldown_seconds ?? '';
  $('set-throttle-ms').value = a.throttle_min_ms ?? '';
  const cpu = c.cpu || [];
  const gpu = c.gpu || [];
  $('set-cpu-c0').value = cpu[0] ?? '';
  $('set-cpu-c1').value = cpu[1] ?? '';
  $('set-cpu-c2').value = cpu[2] ?? '';
  $('set-gpu-c0').value = gpu[0] ?? '';
  $('set-gpu-c1').value = gpu[1] ?? '';
  $('set-gpu-c2').value = gpu[2] ?? '';
  $('set-notifications').checked = s.notifications !== false;
}

const numOrNull = (id) => {
  const v = $(id).value.trim();
  return v === '' ? null : Number(v);
};

const ALERT_FIELDS = ['set-cpu-temp-warn', 'set-gpu-temp-warn', 'set-cpu-power-warn', 'set-fan-stopped',
  'set-cooldown', 'set-throttle-ms', 'set-cpu-c0', 'set-cpu-c1', 'set-cpu-c2', 'set-gpu-c0', 'set-gpu-c1', 'set-gpu-c2'];
let alertsLoad = 0; // replies to an older load are dropped

function lockAlerts(locked) {
  for (const id of [...ALERT_FIELDS, 'alerts-save']) $(id).disabled = locked;
}

async function loadAlerts() {
  const load = ++alertsLoad;
  const retry = dialogRetry('alerts-retry', $('alerts-save'), () => {
    $('alerts-modal').focus(); // the button is about to hide: keep the keyboard inside the dialog
    loadAlerts();
  });
  // The message sits next to the buttons, so it is on screen however far the dialog is scrolled.
  retry.before($('alerts-status'));
  retry.classList.add('hidden');
  setAlertsStatus('');
  lockAlerts(true);
  for (const id of ALERT_FIELDS) $(id).value = ''; // never an old value while reading
  let res = null;
  try { res = await within10s(window.rog.getSettings()); } catch (_) { /* reported below */ }
  if (load !== alertsLoad) return;
  if (!res || !res.ok) {
    setAlertsStatus(t('config.load_failed'), 'status-dirty');
    retry.classList.remove('hidden');
    return;
  }
  fillAlertsForm(res);
  lockAlerts(false);
}

function openAlertsModal() {
  $('alerts-modal').classList.remove('hidden');
  loadAlerts();
}

$('alerts-btn').addEventListener('click', openAlertsModal);
// Diagnóstico: se cablea aquí (camino probado, igual que alerts/overlay) porque el
// init propio de diagnostics.js no surtía efecto en vivo. openDiag se publica en
// window al cargar diagnostics.js (después de app.js); el callback lo resuelve tarde.
$('diag-btn').addEventListener('click', () => { closeControlMenus(); if (window.openDiag) window.openDiag(); });
$('commands-btn').addEventListener('click', () => { closeControlMenus(); if (window.openCommands) window.openCommands(); });
$('drivers-btn')?.addEventListener('click', (event) => { closeControlMenus(); if (window.RogDrivers) window.RogDrivers.open(event.currentTarget); });
$('servers-btn')?.addEventListener('click', (event) => { closeControlMenus(); if (window.RogFleet) window.RogFleet.open(event.currentTarget); });
$('alerts-close').addEventListener('click', () => $('alerts-modal').classList.add('hidden'));
$('alerts-modal').addEventListener('click', (e) => {
  if (e.target === $('alerts-modal')) $('alerts-modal').classList.add('hidden');
});
$('alerts-save').addEventListener('click', async () => {
  const payload = {
    alerts: {
      cpu_temp_warn: numOrNull('set-cpu-temp-warn'),
      gpu_temp_warn: numOrNull('set-gpu-temp-warn'),
      cpu_power_warn: numOrNull('set-cpu-power-warn'),
      fan_stopped_cpu_temp: numOrNull('set-fan-stopped'),
      cooldown_seconds: numOrNull('set-cooldown'),
      throttle_min_ms: numOrNull('set-throttle-ms'),
    },
    temp_colors: {
      cpu: [numOrNull('set-cpu-c0'), numOrNull('set-cpu-c1'), numOrNull('set-cpu-c2')],
      gpu: [numOrNull('set-gpu-c0'), numOrNull('set-gpu-c1'), numOrNull('set-gpu-c2')],
    },
    // v16: notificaciones se gestionan ahora en #config-modal (merge en backend).
  };
  setAlertsStatus(t('alerts.status_saving'), 'status-live');
  let res = null;
  try { res = await window.rog.saveSettings(payload); } catch (_) { /* reported below */ }
  if (!res || !res.ok) {
    setAlertsStatus(t('dlg.alerts_save_failed'), 'status-dirty');
    return;
  }
  fillAlertsForm(res);
  if (res.alerts) persistedSettings = mergeSettingsPatch(persistedSettings, { alerts: res.alerts });
  setAlertsStatus(t('alerts.status_saved'), 'status-ok');
  toast(t('toast.thresholds_saved'));
});

/* ===== v16 Agente4: config/salir/layout handlers (no tocar otras regiones) ===== */
(function v16ConfigSalir() {
  /* --- i18n: claves nuevas en los 8 idiomas --- */
  if (window.i18n && window.i18n.register) {
    window.i18n.register({
      'topbar.alerts_title':  { es:'Alertas / Umbrales: avisos y colores por temperatura y potencia', en:'Alerts / Thresholds: warnings and colors by temperature and power', fr:'Alertes / Seuils : avertissements et couleurs par température et puissance', it:'Avvisi / Soglie: avvisi e colori per temperatura e potenza', pt:'Alertas / Limiares: avisos e cores por temperatura e potência', zh:'警报/阈值：按温度和功率的提醒与颜色', ja:'アラート / しきい値：温度と電力による警告と色', ko:'경고 / 임계값: 온도 및 전력별 알림과 색상' },
      'topbar.config':        { es:'Configuración', en:'Settings', fr:'Configuration', it:'Configurazione', pt:'Configuração', zh:'配置', ja:'設定', ko:'구성' },
      'topbar.config_title':  { es:'Configuración: idioma, apariencia, autoarranque y notificaciones', en:'Configuration: language, appearance, autostart and notifications', fr:'Configuration : langue, apparence, démarrage automatique et notifications', it:'Configurazione: lingua, aspetto, avvio automatico e notifiche', pt:'Configuração: idioma, aparência, início automático e notificações', zh:'配置：语言、外观、开机启动和通知', ja:'設定：言語、外観、自動起動、通知', ko:'구성: 언어, 모양, 자동 시작 및 알림' },
      'topbar.quit':          { es:'Salir', en:'Quit', fr:'Quitter', it:'Esci', pt:'Sair', zh:'退出', ja:'終了', ko:'종료' },
      'topbar.quit_title':    { es:'Cerrar ROG Monitor por completo (sale de la bandeja y detiene el monitor)', en:'Quit ROG Monitor completely (leaves the tray and stops the monitor)', fr:'Quitter complètement ROG Monitor (quitte la zone de notification et arrête le moniteur)', it:'Chiudi completamente ROG Monitor (esce dalla tray e ferma il monitor)', pt:'Fechar o ROG Monitor por completo (sai da bandeja e para o monitor)', zh:'完全退出 ROG Monitor（离开托盘并停止监控）', ja:'ROG Monitor を完全に終了（トレイから抜けてモニターを停止）', ko:'ROG Monitor 완전히 종료 (트레이에서 나가고 모니터 중지)' },
      'config.title':         { es:'Configuración', en:'Settings', fr:'Configuration', it:'Configurazione', pt:'Configuração', zh:'配置', ja:'設定', ko:'구성' },
      'config.sub':           { es:'Inicio con el equipo, cierre de la ventana, notificaciones y apariencia. Los cambios se guardan al momento. El idioma está en el menú.', en:'Startup, closing the window, notifications and appearance. Changes are saved as you make them. The language is in the menu.', fr:'Démarrage, fermeture de la fenêtre, notifications et apparence. Les changements sont enregistrés aussitôt. La langue se trouve dans le menu.', it:'Avvio, chiusura della finestra, notifiche e aspetto. Le modifiche vengono salvate subito. La lingua è nel menu.', pt:'Início, fecho da janela, notificações e aparência. As alterações são guardadas na hora. O idioma está no menu.', zh:'开机启动、关闭窗口、通知和外观。更改会立即保存。语言在菜单中切换。', ja:'起動、ウィンドウを閉じる動作、通知、外観。変更はすぐに保存されます。言語はメニューで変更できます。', ko:'시작, 창 닫기, 알림 및 모양. 변경 사항은 바로 저장됩니다. 언어는 메뉴에서 바꿉니다.' },
      'config.lang_title':    { es:'Idioma', en:'Language', fr:'Langue', it:'Lingua', pt:'Idioma', zh:'语言', ja:'言語', ko:'언어' },
      'config.system_title':  { es:'Sistema', en:'System', fr:'Système', it:'Sistema', pt:'Sistema', zh:'系统', ja:'システム', ko:'시스템' },
      'config.fan_eco':       { es:'Animación de ventiladores en modo ahorro (menos CPU)', en:'Fan animation in saver mode (less CPU)', fr:'Animation des ventilateurs en mode économie (moins de CPU)', it:'Animazione ventole in modalità risparmio (meno CPU)', pt:'Animação das ventoinhas no modo economia (menos CPU)', zh:'风扇动画节能模式（更少 CPU）', ja:'ファンのアニメーションを省電力モードに（CPU 削減）', ko:'팬 애니메이션 절약 모드(CPU 절감)' },
      'config.fan_eco_title': { es:'Los ventiladores giran a saltos en vez de fluido: la app con la ventana abierta gasta mucha menos CPU (en Wayland cada fotograma redibuja toda la ventana).', en:'Fans turn in steps instead of smoothly: the open app uses much less CPU (on Wayland every frame redraws the whole window).', fr:'Les ventilateurs tournent par paliers au lieu d\u2019être fluides : l\u2019app ouverte consomme beaucoup moins de CPU (sous Wayland chaque image redessine toute la fenêtre).', it:'Le ventole girano a scatti invece che in modo fluido: l\u2019app aperta usa molta meno CPU (su Wayland ogni fotogramma ridisegna tutta la finestra).', pt:'As ventoinhas giram em passos em vez de suave: o app aberto gasta muito menos CPU (no Wayland cada quadro redesenha a janela inteira).', zh:'风扇分步转动而非平滑：打开的应用 CPU 占用大幅降低（在 Wayland 上每一帧都会重绘整个窗口）。', ja:'ファンが滑らかではなく段階的に回転：開いたアプリの CPU 使用が大幅に減ります（Wayland では毎フレームでウィンドウ全体を再描画）。', ko:'팬이 부드럽게 대신 단계적으로 회전: 열린 앱의 CPU 사용이 크게 줄어듭니다(Wayland에서는 매 프레임마다 창 전체를 다시 그림).' },
      'config.close_action':  { es:'Al cerrar la ventana', en:'When closing the window', fr:'À la fermeture de la fenêtre', it:'Alla chiusura della finestra', pt:'Ao fechar a janela', zh:'关闭窗口时', ja:'ウィンドウを閉じるとき', ko:'창을 닫을 때' },
      'config.close_quit':    { es:'Salir completo', en:'Quit completely', fr:'Quitter complètement', it:'Esci completamente', pt:'Sair por completo', zh:'完全退出', ja:'完全に終了', ko:'완전히 종료' },
      'config.close_minimize': { es:'Minimizar', en:'Minimize', fr:'Réduire', it:'Riduci', pt:'Minimizar', zh:'最小化', ja:'最小化', ko:'최소화' },
      'config.close_tray':    { es:'Minimizar a bandeja', en:'Minimize to tray', fr:'Réduire dans la zone de notification', it:'Riduci nella tray', pt:'Minimizar para a bandeja', zh:'最小化到托盘', ja:'トレイに最小化', ko:'트레이로 최소화' },
      'config.close_ask':     { es:'Preguntar cada vez', en:'Ask every time', fr:'Demander à chaque fois', it:'Chiedi ogni volta', pt:'Perguntar sempre', zh:'每次询问', ja:'毎回確認', ko:'매번 묻기' },
    });
    window.i18n.apply();
  }

  /* --- abrir/cerrar #config-modal y cargar estados --- */
  /* El selector de idioma vive en #lang-modal (fuente única); el botón 🌐 lo abre. */
  /* The dialog opens at once. A control stays disabled until its own value has arrived; a failed
     read is reported inside the dialog with a retry. Loading never writes. */
  let configLoad = 0; // replies to an older load are dropped
  function showConfigError(failed) {
    const status = $('config-status');
    status.textContent = failed ? t('config.load_failed') : '';
    status.classList.toggle('hidden', !failed);
    $('config-retry').classList.toggle('hidden', !failed);
  }
  function loadConfigValues() {
    const load = ++configLoad;
    showConfigError(false);
    for (const id of ['set-autostart', 'set-close-action', 'set-notifications']) $(id).disabled = true;
    const read = async (method, show) => {
      let res = null;
      try { res = await within10s(window.rog[method]()); } catch (_) { /* reported below */ }
      if (load !== configLoad) return;
      if (res && res.ok) show(res);
      else showConfigError(true);
    };
    read('getAutostart', (a) => {
      $('set-autostart').value = a.mode;
      $('set-autostart').dataset.previous = a.mode;
      $('set-autostart').disabled = false;
    });
    read('getSettings', (s) => {
      $('set-notifications').checked = s.notifications !== false;
      $('set-notifications').disabled = false;
      $('set-close-action').value = s.close_action || 'quit';
      $('set-close-action').dataset.previous = $('set-close-action').value;
      $('set-close-action').disabled = false;
    });
  }
  function openConfigModal() {
    $('config-modal').classList.remove('hidden');
    $('config-modal').querySelector('.modal-card').scrollTop = 0; // only works once shown
    loadConfigValues();
  }
  $('config-retry').addEventListener('click', () => {
    $('config-modal').focus(); // the button is about to hide: keep the keyboard inside the dialog
    loadConfigValues();
  });
  if ($('config-btn')) $('config-btn').addEventListener('click', () => {
    closeControlMenus(); // cierra dropdowns abiertos antes de abrir el modal
    openConfigModal();
  });
  if ($('config-close')) $('config-close').addEventListener('click', () =>
    $('config-modal').classList.add('hidden'));
  $('config-modal').addEventListener('click', (e) => {
    if (e.target === $('config-modal')) $('config-modal').classList.add('hidden');
  });

  /* --- autoarranque: estado independiente (.desktop en autostart) --- */
  $('set-autostart').addEventListener('change', async (e) => {
    const previous = e.target.dataset.previous || 'off';
    const mode = e.target.value;
    const res = await window.rog.setAutostart(mode);
    if (!res || res.ok === false) {
      toast(t('config.startup_failed'), 'err');
      e.target.value = previous;
      return;
    }
    e.target.dataset.previous = mode;
    toast(t(`config.startup_saved_${mode}`));
  });

  /* --- notificaciones: merge en settings.json (no reinicia perfiles) --- */
  $('set-notifications').addEventListener('change', async (e) => {
    const res = await window.rog.saveSettings({ notifications: e.target.checked });
    if (!res || res.ok === false) {
      toast(t('config.notifications_failed', { err: (res && res.err) || '?' }));
      e.target.checked = !e.target.checked;
    }
  });

  if ($('set-close-action')) $('set-close-action').addEventListener('change', async (e) => {
    const previous = e.target.dataset.previous || 'quit';
    const res = await window.rog.saveSettings({ close_action: e.target.value });
    if (!res || res.ok === false) {
      toast(t('config.close_failed', { err: (res && res.err) || '?' }));
      e.target.value = previous;
      return;
    }
    e.target.dataset.previous = e.target.value;
    toast(t(`config.close_saved_${e.target.value}`));
  });

  /* --- SALIR (tipo Steam): cierra de verdad la app --- */
  if ($('quit-btn')) $('quit-btn').addEventListener('click', () => {
    if (window.rog && window.rog.appQuit) window.rog.appQuit();
  });
}());
/* ===== /v16 Agente4 ===== */

applyAppearance();
rogSettingsReady.finally(() => refreshAuraState(true));
renderBenchmarkHistory();

$('aura-effect').addEventListener('change', syncAuraFields);

$('aura-mode-grid').addEventListener('click', async (e) => {
  const btn = e.target.closest('.mode-tile');
  if (!btn) return;
  const modeId = btn.dataset.mode;
  const level = $('aura-brightness');
  musicWanted = modeId === 'music';
  if (modeId !== 'off' && level.value === 'off') level.value = auraLitBrightness;

  if (modeId === 'music') {
    // The Music segment starts the music mode; while it runs it only chooses it back.
    if (!musicModeActive) { await startMusicFromForm(); return; }
    const dirty = auraMusicPicked && auraDirty;
    auraMusicPicked = true;
    renderAuraEffectControls();
    syncAuraFields();
    markAuraDirty(dirty);
    return;
  }

  if (modeId === 'off') {
    if (level.value !== 'off') auraLitBrightness = level.value;
    level.value = 'off';
  } else {
    auraSelectedEffect = modeId;
    $('aura-effect').value = modeId;
  }
  auraMusicPicked = false;
  renderAuraEffectControls();
  syncAuraFields();
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
  if (musicModeActive) await stopMusic(); // another mode ends the music at once
});
function auraColourChosen() {
  // While the music plays, or is starting, the colour goes to the keyboard at once; the rainbow would hide it.
  if (musicModeActive || (musicStarting && musicWanted)) $('aura-music-rainbow').checked = false;
  saveAuraDraft(currentAuraFormState());
  renderMusicOptions();
  pushMusicOptionsSoon();
  markAuraDirty(musicModeActive && auraChosenMode() === 'music' ? auraDirty : true);
}
$('aura-block').addEventListener('click', (e) => {
  const swatch = e.target.closest('.light-swatch');
  if (!swatch) return;
  $('aura-colour').value = swatch.dataset.colour;
  auraColourChosen();
});
$('aura-block').addEventListener('input', (e) => {
  const index = Number(e.target.value);
  if (e.target.id === 'light-brightness') {
    const select = $('aura-brightness');
    const level = selectValues('aura-brightness')[index];
    if (!level || level === select.value) return;
    if (level === 'off') auraLitBrightness = select.value;
    select.value = level;
    renderAuraEffectControls();
    syncAuraFields();
    saveAuraDraft(currentAuraFormState());
    markAuraDirty(true);
  } else if (e.target.id === 'light-band' && BAND_STEPS[index]) {
    auraBandStep = index;
    $('aura-music-band').value = 'custom';
    storeBandStep(index);
    saveAuraDraft(currentAuraFormState());
    renderMusicOptions();
    renderMusicBeat();
    pushMusicOptionsSoon();
  } else if (e.target.id === 'light-sens' && selectValues('aura-music-sens')[index]) {
    $('aura-music-sens').value = selectValues('aura-music-sens')[index];
    saveAuraDraft(currentAuraFormState());
    renderMusicOptions();
    pushMusicOptionsSoon();
  }
});
// Try again is made by the Lighting page, after these handlers are bound
$('aura-block').addEventListener('click', (e) => {
  const retry = e.target.closest('#aura-retry');
  if (retry && retry.getAttribute('aria-disabled') !== 'true') refreshAuraState(true);
});
$('aura-block').addEventListener('focusin', () => { auraFocused = true; });
$('aura-block').addEventListener('focusout', () => {
  setTimeout(() => {
    auraFocused = $('aura-block').contains(document.activeElement);
  }, 0);
});
$('aura-effect').addEventListener('change', () => {
  auraSelectedEffect = $('aura-effect').value;
  renderAuraEffectControls(auraSelectedEffect);
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
});
// Nota: el listener de #aura-extra-effect fue eliminado en v10 (A2).
// La cuadrícula #aura-mode-grid es el único selector de efectos.
$('aura-colour').addEventListener('input', auraColourChosen);
$('aura-colour2').addEventListener('input', () => {
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
});
$('aura-speed').addEventListener('change', () => {
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
});
$('aura-direction').addEventListener('change', () => {
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
});
$('aura-brightness').addEventListener('change', () => {
  saveAuraDraft(currentAuraFormState());
  markAuraDirty(true);
});
$('aura-profile-select').addEventListener('change', () => {
  auraProfileSelection = $('aura-profile-select').value;
  $('aura-profile-name').value = auraProfileSelection;
  $('aura-startup').checked = !!(auraState?.apply_on_startup && auraProfileSelection === auraState?.startup_profile);
});

$('aura-setup').addEventListener('click', async () => {
  if (!(await confirmT('lights.confirm_setup'))) return;
  setAuraStatus('lights.enabling', 'status-live');
  const res = await auraReply(window.rog.enableAuraService());
  if (!res.ok) {
    setAuraStatus('lights.enable_failed', 'status-dirty');
    toast(t('lights.enable_failed'), 'err');
    return;
  }
  toast(t('lights.setup_done'));
  markAuraDirty(auraDirty); // the "turning on" line ends here, also with a choice not applied yet
  await refreshAuraState(true);
  const setup = $('aura-setup');
  // the button that had the focus is gone; what comes next is Apply
  if (document.activeElement === setup && setup.classList.contains('hidden')) $('aura-apply').focus();
});

$('aura-apply').addEventListener('click', async () => {
  // the music is still the chosen mode: it starts again with the new colour
  if (musicModeActive && auraChosenMode() === 'music') { if (auraDirty) await startMusicFromForm(); return; }
  if (musicStarting && musicWanted && $('aura-brightness').value !== 'off') return; // it is on its way
  await applyAuraState(currentAuraFormState(), t('aura.applied_ok'));
});

$('aura-save-profile').addEventListener('click', async () => {
  const name = $('aura-profile-name').value.trim() || auraProfileSelection;
  if (!name) { toast(t('toast.write_profile_name')); return; }
  const res = await auraReply(window.rog.saveAuraProfile({ name, state: currentAuraFormState() }));
  if (!res.ok) { toast(t('lights.save_failed'), 'err'); return; }
  auraProfileSelection = name;
  $('aura-profile-name').value = name;
  toast(t('aura.profile_saved', { name }));
  await refreshAuraState();
});

function selectAuraProfileByName(name) {
  const profile = auraState?.profiles?.find((p) => p.name === name);
  if (!profile) return null;
  auraProfileSelection = profile.name;
  $('aura-profile-select').value = profile.name;
  $('aura-profile-name').value = profile.name;
  document.querySelectorAll('#aura-profile-list .profile-item').forEach((li) =>
    li.classList.toggle('active', li.dataset.name === name));
  return profile;
}

$('aura-profile-list').addEventListener('click', async (e) => {
  const row = e.target.closest('.profile-item');
  if (!row) return;
  const name = row.dataset.name;
  const action = e.target.closest('[data-act]')?.dataset.act;

  if (action === 'delete') {
    if (!(await confirmT('confirm.delete_profile', { name }))) return;
    const res = await auraReply(window.rog.deleteAuraProfile(name));
    if (!res.ok) { toast(t('lights.delete_failed'), 'err'); return; }
    if (auraProfileSelection === name) auraProfileSelection = '';
    toast(t('aura.profile_deleted', { name }));
    await refreshAuraState(true);
    $('aura-profile-name').focus(); // the row that had the focus is gone
    return;
  }

  const profile = selectAuraProfileByName(name);
  if (!profile) { toast(t('toast.profile_gone')); return; }

  if (action === 'apply') {
    if (auraApplying) return;
    auraMusicPicked = false;
    setAuraForm(profile.state);
    markAuraDirty(true);
    await applyAuraState(profile.state, t('aura.profile_applied', { name }));
  } else {
    // click on the row body: load into the form (no apply yet)
    musicWanted = false;
    auraMusicPicked = false;
    setAuraForm(profile.state);
    markAuraDirty(true);
    toast(t('aura.profile_loaded_form', { name }));
  }
});

$('aura-startup').addEventListener('change', async (e) => {
  const name = $('aura-profile-select').value;
  if (e.target.checked && !name) {
    e.target.checked = false;
    toast(t('toast.save_select_first'));
    return;
  }
  const res = await auraReply(window.rog.setAuraStartup({ name, enabled: e.target.checked }));
  if (!res.ok) {
    e.target.checked = !e.target.checked;
    toast(t('lights.startup_failed'), 'err');
    return;
  }
  toast(res.apply_on_startup ? t('aura.startup_enabled', { name }) : t('aura.startup_disabled'));
  await refreshAuraState();
});

// Only one start is out at a time; the engine can take seconds to answer.
function startMusicFromForm() {
  musicWanted = true;
  musicStarting ||= startMusic().finally(() => { musicStarting = null; });
  return musicStarting;
}

async function startMusic() {
  lastExternalStatus = null;
  const formOptions = () => ({ ...currentMusicOptions(), external: $('aura-music-external').checked });
  const state = currentAuraFormState();
  const options = formOptions();
  const res = await auraReply(window.rog.setMusicMode({ enabled: true, state, options }));
  if (!res.ok) { toast(t('lights.music_start_failed'), 'err'); return false; }
  musicModeActive = true;
  if (!musicWanted) { await stopMusic(); return false; }
  // the engine did not hear an option that moved meanwhile
  if (JSON.stringify(options) !== JSON.stringify(formOptions())) return startMusic();
  auraMusicPicked = true;
  lastMusicStatus = null;
  setMusicButton();
  renderAuraEffectControls();
  syncAuraFields();
  // a colour chosen while it started goes to the running engine, without a restart
  const { colour } = currentAuraFormState();
  if (colour !== state.colour) { state.colour = colour; pushMusicOptions(); }
  markAuraDirty(JSON.stringify(state) !== JSON.stringify(currentAuraFormState()));
  renderMusicBeat();
  renderMusicExternal();
  toast(res.zones >= 2 ? t('aura.music_on_zones', { n: res.zones }) : t('toast.music_on'));
  return true;
}

// The music mode is no longer on the keyboard.
function musicStopped() {
  musicModeActive = false;
  auraMusicPicked = false;
  lastMusicStatus = null;
  lastExternalStatus = null;
  setMusicButton();
  renderAuraEffectControls();
  syncAuraFields();
  renderMusicBeat();
  renderMusicExternal();
  drawMusicLevels([]);
}

async function stopMusic() {
  const res = await auraReply(window.rog.setMusicMode({ enabled: false, state: currentAuraFormState() }));
  if (!res.ok) { toast(t('lights.music_stop_failed'), 'err'); return false; }
  musicStopped();
  markAuraDirty(auraDirty);
  return true;
}

$('aura-music').addEventListener('click', async () => {
  if (!musicModeActive) { await startMusicFromForm(); return; }
  if (!(await stopMusic())) return;
  markAuraDirty(false);
  toast(t('toast.music_off'));
  await refreshAuraState();
});

// Zones, rainbow and sensitivity change the running music mode; the preset and the
// external devices restart it.
['aura-music-zones', 'aura-music-rainbow', 'aura-music-sens'].forEach((id) => {
  $(id).addEventListener('change', () => {
    saveAuraDraft(currentAuraFormState());
    renderMusicOptions();
    pushMusicOptions();
  });
});
['aura-music-band', 'aura-music-external'].forEach((id) => {
  $(id).addEventListener('change', async () => {
    if (id === 'aura-music-band') storeBandStep($(id).value === 'custom' ? auraBandStep : null);
    saveAuraDraft(currentAuraFormState());
    renderMusicOptions();
    if (musicModeActive) await startMusicFromForm();
  });
});

/* ---------- kill process ---------- */

$('procs-body').addEventListener('click', async (e) => {
  const row = e.target.closest('tr[data-pid]');
  if (!row) return;
  const { pid, name } = row.dataset;
  const res = await window.RogProcessActionView.request(pid, name);
});

/* ---------- fan control center — con selector de perfil (Task 1 / C3) ---------- */

// fanCfgByProfile: caché de los 3 perfiles cargados (carga bajo demanda)
let fanCfg = null;          // perfil actualmente en el formulario
let fanActiveProfile = '';  // perfil de energia activo (ppd_profile -> quiet/balanced/performance)
let fanEditingProfile = '';  // perfil que se está editando en el modal
let fanCapDraft = {};       // cap_rpm por ventilador para el perfil en edición
const fanCfgByProfile = {}; // { quiet: res, balanced: res, performance: res }
const fanDirtyProfiles = new Set(); // perfiles con cambios sin guardar (edición multi-perfil)

const FAN_PROFILE_RECOMMENDED_CAP = {
  quiet: 4500,
  balanced: 5500,
  performance: 6500,
};
localStorage.removeItem('fanMax'); // legado: vivía aquí y nunca era real

function fanName(fan) {
  const key = FAN_NAMES[fan];
  if (!key) return fan.toUpperCase();
  const label = t(key);
  return label === key ? fan.toUpperCase() : label;
}

function normalizeFanProfile(profile) {
  const p = normalizeProfile(profile || '');
  if (p === 'power-saver') return 'quiet';
  if (['quiet', 'balanced', 'performance'].includes(p)) return p;
  return 'quiet';
}

function fanProfileLabel(profile) {
  const p = normalizeFanProfile(profile);
  const key = p === 'quiet' ? 'power-saver' : p;
  return t(PROFILE_KEY[key] || 'profile.power_saver');
}

const FM = window.RogFanCurveModel;   // matemática pura del editor de curvas (fan-curve-model.js, con tests)
const { FAN_NAMES, FAN_GRAPH, combinedDba, tempToGraphX, pwmToGraphY, graphXToTemp, graphYToPercent } = FM;
const fanKeys = (cfg = fanCfg) => FM.fanKeys(cfg);
const fanCalibrated = (fan) => FM.fanCalibrated(fanCfg, fan);
const fanMaxRpm = (fan) => FM.fanMaxRpm(fanCfg, fan);
const capToPwm = (cap, fan) => FM.capToPwm(fanCfg, cap, fan);
const pwmToRpm = (pwm, fan) => FM.pwmToRpm(fanCfg, pwm, fan);
// Real rpm of a curve % on this laptop ("~" interpolated, "<2700" under the floor, "" uncalibrated).
const pctRpmLabel = (pct, fan) => FM.pctRpmLabel(fanCfg, fan, pct);
const estimateFanDba = (fan, rpm) => FM.estimateFanDba(fanCfg, fan, rpm);
const capMapFromSource = (caps, keys = fanKeys()) => FM.capMapFromSource(caps, keys);
const capValues = (caps = fanCapDraft) => FM.capValues(caps);
const fanCapDisplay = (caps = fanCapDraft) => FM.fanCapDisplay(caps, fanName, t('fan.no_cap'));

function syncFanCapInput() {
  const input = $('fan-cap');
  if (!input) return;
  const values = capValues();
  const unique = [...new Set(values)];
  input.value = unique.length === 1 ? unique[0] : '';
  input.placeholder = unique.length > 1
    ? t('fan.cap_mixed')
    : t('fan.recommended', { n: FAN_PROFILE_RECOMMENDED_CAP[fanEditingProfile] || 5500 });
}

function updateFanCapPanelText() {
  const label = fanProfileLabel(fanEditingProfile);
  const title = $('fan-cap-title');
  const state = $('fan-cap-state');
  if (title) title.textContent = label;
  if (state) state.textContent = fanCapDisplay();
  if ($('fan-cap-label')) $('fan-cap-label').textContent = label;
}

function renderFanCapEditor() {
  const host = $('fan-cap-per-fan');
  if (!host || !fanCfg) return;
  host.innerHTML = fanKeys().map((fan) => `
    <label>
      <span>${fanName(fan)}</span>
      <input type="number" min="2000" max="8000" step="100" data-fan-cap="${fan}"
        value="${capForFan(fan) || ''}" placeholder="${t('fan.no_cap')}">
    </label>`).join('');
  host.querySelectorAll('[data-fan-cap]').forEach((input) => {
    // Commit en change/blur (no en cada tecla): syncFanCapInput() reescribe el
    // input maestro y un re-render en pleno tecleo borraría parciales. Validamos
    // y clamplamos al confirmar, dejando teclear libremente mientras tanto.
    input.addEventListener('change', () => {
      const fan = input.dataset.fanCap;
      const next = currentCapMap();
      const value = Math.round(+input.value);
      if (Number.isFinite(value) && value >= 2000) next[fan] = value;
      else delete next[fan];
      fanCapDraft = next;
      syncFanCapInput();
      updateFanCapPanelText();
      updateCapPreview({ skipEditor: true });
      markFanDirty();
    });
  });
}

function setFanCapAll(cap) {
  const value = Math.round(+cap);
  fanCapDraft = {};
  if (Number.isFinite(value) && value >= 2000) {
    for (const fan of fanKeys()) fanCapDraft[fan] = value;
  }
  syncFanCapInput();
}

function setFanCapDraft(caps) {
  fanCapDraft = capMapFromSource(caps || {});
  syncFanCapInput();
}

function currentCapMap() {
  return capMapFromSource(fanCapDraft || {});
}

function capForFan(fan) {
  const cap = Math.round(+fanCapDraft?.[fan]);
  return Number.isFinite(cap) && cap >= 2000 ? cap : null;
}

function currentCap() {
  const values = capValues();
  if (!values.length) return null;
  return values[0];
}

// La curva guardada queda PRISTINA: el cap se aplica al escribir al hardware.
function updateCapPreview(options = {}) {
  const note = $('fan-cap-preview');
  const caps = currentCapMap();
  const hasCap = Object.keys(caps).length > 0;
  if (!fanCfg) return;
  updateFanCapPanelText();
  if (!options.skipEditor && !$('fan-cap-editor')?.classList.contains('hidden')) {
    renderFanCapEditor();
  }
  if (!hasCap) {
    note.textContent = t('fan.cap_none_note');
    updateFanAcousticNote();
    document.querySelectorAll('.curve-fan').forEach(updateFanCurveCard);
    return;
  }
  const parts = Object.keys(fanCfg.curves).map((fan) => {
    const cap = caps[fan];
    if (!cap) return t('fan.fan_no_cap', { fan: fanName(fan) });
    const pct = Math.round(capToPwm(cap, fan) / 255 * 100);
    return `${fanName(fan)} ${cap} RPM ≤${pct}%`;
  });
  note.textContent =
    t('fan.caps_active_pre') +
    parts.join(' · ') + (Object.keys(fanCfg.curves).some(fanCalibrated)
      ? t('fan.with_calib') : t('fan.estimated_suffix'));
  updateFanAcousticNote();
  document.querySelectorAll('.curve-fan').forEach(updateFanCurveCard);
}

function renderCurves() {
  $('fan-curves').innerHTML = Object.entries(fanCfg.curves).map(([fan, c]) => {
    const maxPwm = Math.max(...c.pwms);
    const maxRpm = pwmToRpm(maxPwm, fan);
    const dba = estimateFanDba(fan, maxRpm);
    return `
      <div class="curve-fan" data-fan="${fan}">
        <div class="fan-curve-head">
          <div>
            <h4>${fanName(fan)}</h4>
            <span>${fanCalibrated(fan) ? t('fan.max_measured') : t('fan.max_estimated')} ${fanMaxRpm(fan)} RPM</span>
          </div>
          <div class="fan-curve-metrics">
            <b class="fan-curve-rpm">${maxRpm} RPM</b>
            <b class="fan-curve-dba">${escapeHtml(t('fan.dba_est', { v: dba.toFixed(1) }))}</b>
          </div>
        </div>
        <div class="fan-curve-graph">${renderFanCurveSvg(fan, c)}</div>
        <div class="curve-table">
          <span title="${escapeHtml(t('fan.temp_hint'))}">°C</span>
          ${c.temps.map((v, i) => `<input type="number" min="0" max="105" data-kind="temps" data-i="${i}" value="${Math.min(105, v)}">`).join('')}
          <span title="${escapeHtml(t('fan.speed_hint'))}">${escapeHtml(t('fan.speed_short'))}</span>
          ${c.pwms.map((v, i) => `<input type="number" min="0" max="100" data-kind="pwms" data-i="${i}" value="${Math.round(v / 255 * 100)}">`).join('')}
          <span>≈RPM</span>
          ${c.pwms.map((v, i) => `<span class="fan-rpm-cell" data-i="${i}">${pctRpmLabel(Math.round(v / 255 * 100), fan)}</span>`).join('')}
        </div>
      </div>`;
  }).join('');
  document.querySelectorAll('.curve-fan input').forEach((input) => {
    input.addEventListener('input', () => {
      updateFanCurveCard(input.closest('.curve-fan'));
      markFanDirty();
    });
  });
  document.querySelectorAll('.curve-fan').forEach(attachFanGraphDrag);
}

function renderFanCurveSvg(fan, curve) {
  const temps = curve.temps || [];
  const pwms = curve.pwms || [];
  const points = temps.map((temp, i) => {
    const x = tempToGraphX(temp);
    const y = pwmToGraphY(pwms[i] || 0);
    return [x, y];
  });
  const poly = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const cap = capForFan(fan);
  const capPct = cap ? Math.min(100, capToPwm(cap, fan) / 255 * 100) : null;
  const capY = capPct === null ? null : FAN_GRAPH.yBottom - capPct / 100 * (FAN_GRAPH.yBottom - FAN_GRAPH.yTop);
  const pointEls = points.map(([x, y], i) =>
    `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" data-i="${i}"></circle>`).join('');
  const tempTicks = FAN_GRAPH.ticks.map((t) => {
    const x = tempToGraphX(t);
    return `<text x="${x}" y="232">${t}</text>`;
  }).join('');
  const speedTicks = [0, 25, 50, 75, 100].map((s) => {
    const y = FAN_GRAPH.yBottom - s / 100 * (FAN_GRAPH.yBottom - FAN_GRAPH.yTop);
    return `<text x="8" y="${y + 4}">${s}</text>`;
  }).join('');
  return `
    <svg viewBox="0 0 560 245" role="img" aria-label="${escapeHtml(t('fan.curve_aria', { fan: fanName(fan) }))}">
      <g class="fan-grid">
        ${[0, 25, 50, 75, 100].map((s) => {
          const y = FAN_GRAPH.yBottom - s / 100 * (FAN_GRAPH.yBottom - FAN_GRAPH.yTop);
          return `<line x1="${FAN_GRAPH.x0}" y1="${y}" x2="${FAN_GRAPH.x1}" y2="${y}"></line>`;
        }).join('')}
        ${FAN_GRAPH.ticks.map((t) => {
          const x = tempToGraphX(t);
          return `<line x1="${x}" y1="${FAN_GRAPH.yTop}" x2="${x}" y2="${FAN_GRAPH.yBottom}"></line>`;
        }).join('')}
      </g>
      ${capY === null ? '' : `<line class="fan-cap-line" x1="${FAN_GRAPH.x0}" y1="${capY.toFixed(1)}" x2="${FAN_GRAPH.x1}" y2="${capY.toFixed(1)}"></line>`}
      <polyline class="fan-curve-line" points="${poly}"></polyline>
      <g class="fan-curve-points">${pointEls}</g>
      <g class="fan-axis">${tempTicks}${speedTicks}<text x="533" y="232">°C</text><text x="8" y="25">%</text></g>
    </svg>`;
}

// Tooltip singleton para los puntos de las curvas (mismo gesto que el resto de
// la app: pasas el mouse y ves el valor). Muestra "°C / %vel" sobre el punto.
let fanPointTip = null;
function fanTooltipEl() {
  if (!fanPointTip) {
    fanPointTip = document.createElement('div');
    fanPointTip.className = 'fan-curve-tooltip hidden';
    document.body.appendChild(fanPointTip);
  }
  return fanPointTip;
}
function showFanPointTip(clientX, clientY, temp, pct, fan) {
  const el = fanTooltipEl();
  const rpm = pctRpmLabel(pct, fan);
  el.textContent = `${temp}°C · ${pct}%` + (rpm ? ` · ${rpm} rpm` : '');
  el.style.left = `${clientX}px`;
  el.style.top = `${clientY - 34}px`;
  el.classList.remove('hidden');
}
function hideFanPointTip() {
  if (fanPointTip) fanPointTip.classList.add('hidden');
}

function attachFanGraphDrag(box) {
  const graph = box.querySelector('.fan-curve-graph');
  if (!graph) return;

  // Hover: al pasar el mouse por un punto (sin arrastrar) se ve su valor.
  graph.addEventListener('pointermove', (event) => {
    if (box.classList.contains('dragging')) return;
    const point = event.target.closest('circle[data-i]');
    if (!point) { hideFanPointTip(); return; }
    const i = Number(point.dataset.i);
    const temps = [...box.querySelectorAll('input[data-kind="temps"]')];
    const pwms = [...box.querySelectorAll('input[data-kind="pwms"]')];
    showFanPointTip(event.clientX, event.clientY,
      Math.round(+temps[i].value), Math.round(+pwms[i].value), box.dataset.fan);
  });
  graph.addEventListener('pointerleave', hideFanPointTip);

  graph.addEventListener('pointerdown', (event) => {
    const point = event.target.closest('circle[data-i]');
    if (!point) return;
    event.preventDefault();
    const pointIndex = Number(point.dataset.i);
    const tempInputs = [...box.querySelectorAll('input[data-kind="temps"]')];
    const pwmInputs = [...box.querySelectorAll('input[data-kind="pwms"]')];
    box.classList.add('dragging');

    const move = (moveEvent) => {
      const svg = graph.querySelector('svg');
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const x = ((moveEvent.clientX - rect.left) / Math.max(1, rect.width)) * 560;
      const y = ((moveEvent.clientY - rect.top) / Math.max(1, rect.height)) * 245;
      tempInputs[pointIndex].value = graphXToTemp(x, pointIndex, tempInputs);
      pwmInputs[pointIndex].value = graphYToPercent(y);
      updateFanCurveCard(box);
      // Tooltip vivo mientras arrastras: ves el °C/% exacto del punto.
      showFanPointTip(moveEvent.clientX, moveEvent.clientY,
        Math.round(+tempInputs[pointIndex].value),
        Math.round(+pwmInputs[pointIndex].value), box.dataset.fan);
      markFanDirty();
    };
    const up = () => {
      box.classList.remove('dragging');
      hideFanPointTip();
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    move(event);
  });
}

// Marca el PERFIL ACTUAL como "con cambios sin aplicar". El aviso sticky lleva
// al botón GUARDAR Y APLICAR, que persiste TODOS los perfiles editados a la vez.
function markFanDirty() {
  if (fanEditingProfile) fanDirtyProfiles.add(fanEditingProfile);
  refreshFanDirtyBanner();
}
function refreshFanDirtyBanner() {
  $('fan-dirty-banner')?.classList.toggle('hidden', fanDirtyProfiles.size === 0);
}
function clearFanDirty() {
  fanDirtyProfiles.clear();
  $('fan-dirty-banner')?.classList.add('hidden');
}

// Guarda en la caché lo que hay AHORA en el formulario (curvas + cap) para el
// perfil en edición, de modo que cambiar de pestaña no pierda lo editado.
function stageCurrentFan() {
  const cached = fanCfgByProfile[fanEditingProfile];
  if (!cached) return;
  cached.curves = readCurvesFromForm();
  cached.cap = currentCapMap();
}

function singleCurveFromBox(box) {
  const curve = { temps: Array(8).fill(0), pwms: Array(8).fill(0) };
  box.querySelectorAll('input').forEach((inp) => {
    const raw = Math.round(+inp.value);
    curve[inp.dataset.kind][+inp.dataset.i] =
      inp.dataset.kind === 'pwms'
        ? Math.round(Math.max(0, Math.min(100, raw)) * 255 / 100)
        : Math.max(0, Math.min(105, raw));
  });
  return curve;
}

function updateFanCurveCard(box) {
  if (!box) return;
  const fan = box.dataset.fan;
  const curve = singleCurveFromBox(box);
  const maxPwm = Math.max(...curve.pwms);
  const maxRpm = pwmToRpm(maxPwm, fan);
  const dba = estimateFanDba(fan, maxRpm);
  const graph = box.querySelector('.fan-curve-graph');
  if (graph) graph.innerHTML = renderFanCurveSvg(fan, curve);
  const rpm = box.querySelector('.fan-curve-rpm');
  const noise = box.querySelector('.fan-curve-dba');
  if (rpm) rpm.textContent = `${maxRpm} RPM`;
  box.querySelectorAll('.fan-rpm-cell').forEach((el, i) => {
    el.textContent = pctRpmLabel(Math.round(curve.pwms[i] / 255 * 100), fan);
  });
  if (noise) noise.textContent = t('fan.dba_est', { v: dba.toFixed(1) });
  updateFanAcousticNote();
}

function updateFanAcousticNote() {
  const note = $('fan-acoustic-note');
  if (!note || !fanCfg) return;
  const hasForm = document.querySelectorAll('.curve-fan').length > 0;
  const curves = hasForm ? readCurvesFromForm() : fanCfg.curves;
  const dbas = Object.entries(curves).map(([fan, curve]) => {
    const maxCurvePwm = Math.max(...curve.pwms);
    const cap = capForFan(fan);
    const effectivePwm = cap ? Math.min(maxCurvePwm, capToPwm(cap, fan)) : maxCurvePwm;
    return estimateFanDba(fan, pwmToRpm(effectivePwm, fan));
  });
  const total = combinedDba(dbas);
  note.textContent = total === null
    ? t('fan.acoustic_unavailable')
    : t('fan.acoustic_estimated', { dba: total.toFixed(1) });
}

function readCurvesFromForm() {
  const curves = {};
  document.querySelectorAll('.curve-fan').forEach((box) => {
    const fan = box.dataset.fan;
    curves[fan] = { temps: Array(8).fill(0), pwms: Array(8).fill(0) };
    box.querySelectorAll('input').forEach((inp) => {
      const raw = Math.round(+inp.value);
      curves[fan][inp.dataset.kind][+inp.dataset.i] =
        inp.dataset.kind === 'pwms'
          ? Math.round(Math.max(0, Math.min(100, raw)) * 255 / 100)
          : Math.max(0, Math.min(105, raw));
    });
  });
  return curves;
}

function fanMaxSummary() {
  if (!fanCfg) return '';
  return Object.keys(fanCfg.curves)
    .map((fan) => `${fanName(fan)} ${fanMaxRpm(fan)}`).join(' · ');
}

function refreshFanNotes() {
  const calibrated = Object.keys(fanCfg.curves).some(fanCalibrated);
  const editLabel = fanProfileLabel(fanEditingProfile);
  $('fan-max-note').textContent = t('fan.max_note', {
    source: fanCfg.source,
    profile: editLabel,
    state: calibrated ? t('fan.max_measured') : t('fan.max_estimated'),
    max: fanMaxSummary(),
    count: Object.keys(fanCfg.curves).length,
  });
  $('fan-calib-banner').classList.toggle('hidden', calibrated);
  $('fan-benchmark').classList.toggle('attention', !calibrated);
  updateCapPreview();
}

function refreshFanLanguage() {
  const modal = $('fan-modal');
  if (!modal || modal.classList.contains('hidden') || !fanCfg) return;
  stageCurrentFan();
  const activeLabel = fanProfileLabel(fanActiveProfile);
  const editLabel = fanProfileLabel(fanEditingProfile);
  if ($('fan-profile')) $('fan-profile').textContent = activeLabel;
  if ($('fan-editing-label')) $('fan-editing-label').textContent = editLabel;
  if ($('fan-cap-label')) $('fan-cap-label').textContent = editLabel;
  syncFanCapInput();
  updateFanCapPanelText();
  renderCurves();
  refreshFanNotes();
}

/* Carga fanCfg para el perfil dado y actualiza el formulario */
async function loadFanProfile(profile) {
  profile = normalizeFanProfile(profile);
  // Usar caché si ya se cargó y no cambió calibración
  let res = fanCfgByProfile[profile];
  if (!res) {
    res = await window.rog.getFanConfig(profile);
    if (!res.ok) { toast(res.err); return false; }
    fanCfgByProfile[profile] = res;
  }
  fanCfg = res;
  fanEditingProfile = profile;
  // Sincronizar etiquetas
  const editLabel = fanProfileLabel(profile);
  $('fan-editing-label').textContent = editLabel;
  if ($('fan-cap-label')) $('fan-cap-label').textContent = editLabel;
  // Indicador si es el perfil activo del sistema
  const isActive = profile === fanActiveProfile;
  const indicator = $('fan-active-indicator');
  if (indicator) indicator.classList.toggle('hidden', !isActive);
  setFanCapDraft(res.cap || {});
  // Resaltar tab activa
  document.querySelectorAll('.fan-ptab').forEach((t) => {
    const tabProfile = t.dataset.pfan;
    t.classList.toggle('active', tabProfile === profile);
  });
  renderCurves();
  refreshFanNotes();
  refreshFanDirtyBanner();   // mantiene el aviso si OTRO perfil sigue con cambios
  return true;
}

/* Abrir el modal de ventiladores: siempre carga los 3 perfiles en caché */
$('fans-block').addEventListener('click', async () => {
  const sysProfile = lastStats?.ppd_profile || lastStats?.asus_profile;
  if (!sysProfile) { toast(t('toast.profile_unknown')); return; }
  fanActiveProfile = normalizeFanProfile(sysProfile);
  $('fan-profile').textContent = fanProfileLabel(fanActiveProfile);
  // Elegir qué perfil mostrar primero: el perfil de energía real, no platform_profile.
  const startProfile = fanActiveProfile;
  // Invalidar caché para asegurar datos frescos al abrir el modal
  Object.keys(fanCfgByProfile).forEach((k) => delete fanCfgByProfile[k]);
  const ok = await loadFanProfile(startProfile);
  if (!ok) return;
  // Mostrar la ruta con ~ en vez del home absoluto (privacidad + repo público).
  if (fanCfg?.path) {
    $('fan-script-path').textContent = String(fanCfg.path)
      .replace(/^\/home\/[^/]+\//, '~/')
      .replace(/^\/root\//, '~/');
  }
  $('fan-modal').classList.remove('hidden');
});

/* Selector de perfil: tabs AHORRO / BALANCED / PERFORMANCE */
$('fan-profile-tabs').addEventListener('click', async (e) => {
  const tab = e.target.closest('.fan-ptab');
  if (!tab) return;
  const profile = tab.dataset.pfan;
  if (profile === fanEditingProfile) return; // ya estamos aquí
  stageCurrentFan();   // no perder lo editado en este perfil al cambiar de pestaña
  await loadFanProfile(profile);
});

$('fan-cap-adjust').addEventListener('click', () => {
  const editor = $('fan-cap-editor');
  const opening = editor.classList.contains('hidden');
  editor.classList.toggle('hidden', !opening);
  if (opening) {
    renderFanCapEditor();
    $('fan-cap')?.focus();
  }
});

$('fan-close').addEventListener('click', () => $('fan-modal').classList.add('hidden'));
$('fan-modal').addEventListener('click', (e) => {
  if (e.target === $('fan-modal')) $('fan-modal').classList.add('hidden');
});

// Aplicamos el cap al CONFIRMAR (change/blur), no en cada tecla: si lo
// aplicáramos en 'input', syncFanCapInput() reescribiría el .value en cada
// pulsación y borraría números parciales (<2000) → imposible teclear "4500".
$('fan-cap').addEventListener('change', () => {
  setFanCapAll($('fan-cap').value);
  updateCapPreview();
  markFanDirty();
});
$('fan-clear-cap').addEventListener('click', () => {
  setFanCapDraft({});
  updateCapPreview();
  markFanDirty();
  toast(t('toast.cap_removed'));
});

// "Ir a guardar": lleva el foco/scroll al botón GUARDAR Y APLICAR (abajo).
$('fan-dirty-jump').addEventListener('click', () => {
  $('fan-save')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('fan-save')?.classList.add('pulse');
  setTimeout(() => $('fan-save')?.classList.remove('pulse'), 1200);
});

async function calibrateFromDialog() {
  if (!(await confirmT('confirm.fan_calibrate'))) return;
  toast(t('toast.calibrating'));
  const res = await benchmarkFans();
  if (!res.ok) { toast(`No se pudo: ${res.err}`); return; }
  fanCfg.max_rpm = res.max;
  fanCfg.calibration = res.calibration;
  // Propagar calibración a todos los perfiles en caché
  Object.values(fanCfgByProfile).forEach((c) => {
    c.max_rpm = res.max;
    c.calibration = res.calibration;
  });
  renderCurves();
  refreshFanNotes();
  toast(t('fan.calib_done', { max: fanMaxSummary() }));
}

// The fan pages measure too: only one measurement runs at a time.
$('fan-benchmark').addEventListener('click', () => {
  const pages = window.RogV25PageFans;
  if (!pages) calibrateFromDialog();
  else if (!pages.measureOnce(calibrateFromDialog)) toast(t('toast.calibrating'));
});

$('fan-save').addEventListener('click', async () => {
  stageCurrentFan();   // volcar lo que hay en el formulario a la caché del perfil
  // Perfiles a guardar: todos los editados; si no hubo cambios, al menos el actual.
  const profiles = fanDirtyProfiles.size
    ? [...fanDirtyProfiles]
    : [fanEditingProfile];

  // Consentimiento: ventiladores muy lentos en los puntos calientes son peligrosos.
  // Se revisa CADA perfil que se va a guardar (no solo el visible).
  const riskyLabels = [];
  for (const p of profiles) {
    const curves = fanCfgByProfile[p]?.curves || {};
    const caps = fanCfgByProfile[p]?.cap || {};
    const risky = Object.entries(curves).some(([fan, c]) => {
      const limit = caps[fan] ? capToPwm(caps[fan], fan) : 255;
      return Math.min(c.pwms[6], limit) < 150 || Math.min(c.pwms[7], limit) < 150;
    });
    if (risky) riskyLabels.push(fanProfileLabel(p));
  }
  if (riskyLabels.length && !(await confirmT('confirm.fan_risk', { labels: riskyLabels.join(', ') }))) return;

  // Un solo guardado (un solo pkexec) con todos los perfiles editados, cada
  // uno con su propio tope independiente.
  const payload = profiles.map((p) => ({
    profile: p,
    curves: fanCfgByProfile[p]?.curves || {},
    capByFan: fanCfgByProfile[p]?.cap || {},
  }));
  const res = await window.rog.setFanConfigMulti({ profiles: payload });
  if (!res.ok) { toast(`Error: ${res.err}`); return; }

  $('fan-modal').classList.add('hidden');
  clearFanDirty();
  const labels = profiles.map(fanProfileLabel).join(', ');
  toast(res.warn ? res.warn : t('fan.saved_ok', { labels }));
});

/* ---------- config export / import ---------- */

$('config-export').addEventListener('click', async () => {
  const res = await window.rog.exportConfig();
  toast(res.ok
    ? t('config.exported', { path: res.path, items: res.items.join(', ') })
    : (res.err === 'cancelado' ? t('config.export_cancelled') : t('config.export_failed', { err: res.err })));
});

$('config-import').addEventListener('click', async () => {
  if (!(await confirmT('confirm.import_config'))) return;
  const res = await window.rog.importConfig();
  if (!res.ok) {
    toast(res.err === 'cancelado' ? t('config.import_cancelled') : t('config.import_failed', { err: res.err }));
    return;
  }
  toast(t('config.imported', { items: res.items.join(', ') }));
  $('fan-modal').classList.add('hidden');
  await refreshAuraState(true);
});

/* ---------- overlay para juegos: cableado en overlay-editor.js (S11) ---------- */

// game session (v11): game-session.js loads after app.js, so init on DOMContentLoaded
window.addEventListener('DOMContentLoaded', () => {
  window.RogGameSession && window.RogGameSession.init();
});

/* ---------- report issue ---------- */

$('report-btn').addEventListener('click', async () => {
  const s = lastStats || {};
  const body = [
    '## Description',
    '',
    '_Describe what happened and the steps to reproduce it._',
    '',
    '## Expected behavior',
    '',
    '_What did you expect to happen?_',
    '',
    '## System info (auto-generated)',
    '',
    `- **ROG Monitor:** v${s.version || '?'}`,
    `- **CPU:** ${s.cpu?.model || '?'}`,
    `- **GPU:** ${s.gpu?.active?.name || 'N/A'} (mode: ${s.gpu?.mode || '?'})`,
    `- **Power profile:** ${s.asus_profile || '?'} / ${s.ppd_profile || '?'}`,
  ].join('\n');
  const res = await window.rog.reportIssue(body);
  toast(res.ok
    ? t('report.opening', { path: res.logPath || '—' })
    : t('report.failed', { err: res.err }));
});

/* ---------- RAM detail ---------- */

$('ram-meter').addEventListener('click', () => {
  renderRamProcs(lastStats?.procs_mem || []);
  $('ram-modal').classList.remove('hidden');
});
$('ram-close').addEventListener('click', () => $('ram-modal').classList.add('hidden'));
$('ram-modal').addEventListener('click', (e) => {
  if (e.target === $('ram-modal')) $('ram-modal').classList.add('hidden');
});
$('ram-procs-body').addEventListener('click', async (e) => {
  const row = e.target.closest('tr[data-pid]');
  if (!row) return;
  const { pid, name } = row.dataset;
  const res = await window.RogProcessActionView.request(pid, name);
});

/* ---------- VRAM detail ---------- */

// procs_vram.reason_code -> texto traducido (el `reason` en español del backend es solo respaldo)
function fillVramModal() {
  const info = lastStats?.procs_vram || {};
  const procs = info.procs || [];
  const v = SV.vramView(info);
  const why = v.key ? t(v.key) : (v.fallback || t('modal.vram_none'));
  const hint = v.hintKey ? t(v.hintKey) : why;
  const note = $('vram-procs-note');
  note.textContent = v.state === 'ok' ? t('modal.vram_sub') : why;
  $('vram-retry').classList.toggle('hidden', v.action !== 'retry');
  $('vram-procs-body').innerHTML = procs.length
    ? procs.map((p) => `
      <tr data-pid="${escapeHtml(p.pid)}" data-name="${escapeHtml(p.name)}" title="${escapeHtml(t('procs.kill', { name: p.name }))}">
        <td class="pid">${escapeHtml(p.pid)}</td><td>${escapeHtml(p.name)}</td>
        <td class="mem r">${fmtMb(p.vram_mb)}</td>
        <td class="r">${escapeHtml(p.type || '—')}</td></tr>`).join('')
    : `<tr><td colspan="4" class="dim">${escapeHtml(v.state === 'ok' ? t('modal.vram_none') : hint)}</td></tr>`;
}

function openVramModal() {
  fillVramModal();
  $('vram-modal').classList.remove('hidden');
}
$('vram-retry').addEventListener('click', fillVramModal);   // acción «reintentar»: relee la última muestra

$('vram-meter')?.addEventListener('click', openVramModal);
$('gpu-vram-stat')?.addEventListener('click', openVramModal);
$('vram-close').addEventListener('click', () => $('vram-modal').classList.add('hidden'));
$('vram-modal').addEventListener('click', (e) => {
  if (e.target === $('vram-modal')) $('vram-modal').classList.add('hidden');
});
$('vram-procs-body').addEventListener('click', async (e) => {
  const row = e.target.closest('tr[data-pid]');
  if (!row) return;
  const { pid, name } = row.dataset;
  const res = await window.RogProcessActionView.request(pid, name);
});

/* ---------- disk health ----------
 * Reemplazado en v18 por el botón "Salud SMART" por disco del bloque Discos
 * (disks.js → window.rog.readSmart). El botón global y su handler se retiraron. */

/* ---------- draggable modals ---------- */

// Arrastra la tarjeta del modal desde su título — útil para correr la
// ventana del benchmark y ver los sensores debajo mientras trabaja.
function makeDraggable(modalId) {
  const modal = $(modalId);
  const card = modal.querySelector('.modal-card');
  const handle = card.querySelector('h3');
  handle.classList.add('drag-handle');
  let startX = 0, startY = 0, baseLeft = 0, baseTop = 0;
  const onMove = (e) => {
    card.style.left = `${baseLeft + e.clientX - startX}px`;
    card.style.top = `${baseTop + e.clientY - startY}px`;
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  };
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const rect = card.getBoundingClientRect();
    card.classList.add('dragged');
    card.style.left = `${rect.left}px`;
    card.style.top = `${rect.top}px`;
    baseLeft = rect.left; baseTop = rect.top;
    startX = e.clientX; startY = e.clientY;
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    e.preventDefault();
  });
  // al cerrar/reabrir vuelve centrado
  const observer = new MutationObserver(() => {
    if (modal.classList.contains('hidden')) {
      card.classList.remove('dragged');
      card.style.left = card.style.top = '';
    }
  });
  observer.observe(modal, { attributes: true, attributeFilter: ['class'] });
}

['fan-modal', 'alerts-modal', 'overlay-modal'].forEach(makeDraggable);

/* ---------- thermal benchmarks ---------- */

/* Paints the running or last test on the Benchmarks page. */
function renderBenchRun() {
  const { state, kind, started, total, gpuTools } = benchRun;
  const running = state === 'running';
  for (const id of ['bench-cpu', 'bench-gpu']) $(id)?.setAttribute('aria-disabled', String(running));
  for (const id of ['bench-warmup', 'bench-reps']) if ($(id)) $(id).disabled = running;
  const status = $('bench-status');
  if (status) {
    const key = { running: 'benchpage.running', done: 'bench.done_kind', failed: gpuTools ? 'benchpage.failed_gpu' : 'benchpage.failed' }[state];
    const text = key ? t(key, { kind: kind.toUpperCase() }) : '';
    if (status.textContent !== text) status.textContent = text; // announced only when it changes
    status.classList.toggle('hidden', !key);
  }
  $('bench-progress')?.classList.toggle('hidden', !running);
  if (running) {
    const elapsed = Math.round((Date.now() - started) / 1000);
    const percent = Math.min(99, Math.round((elapsed / total) * 100));
    $('bench-bar')?.setAttribute('aria-valuenow', String(percent));
    if ($('bench-bar-fill')) $('bench-bar-fill').style.width = `${percent}%`;
    if ($('bench-elapsed')) $('bench-elapsed').textContent = t(elapsed <= total ? 'benchpage.elapsed' : 'benchpage.finishing', { elapsed, total });
  }
  $('bench-result')?.classList.toggle('hidden', !benchmarkResult);
  if (benchmarkResult && $('bench-output')) $('bench-output').textContent = benchmarkSummaryText(benchmarkResult);
}

async function runBenchmark(kind) {
  if (benchBusy) return;
  const opener = document.activeElement;
  const yes = await confirmT(kind === 'cpu' ? 'confirm.bench_cpu' : 'confirm.bench_gpu');
  opener?.focus?.(); // the confirmation leaves the focus on the body
  if (!yes || benchBusy) return;
  benchBusy = true;
  // calentamiento y repeticiones (opcionales; por defecto 5 s y 1: igual de rápido que antes)
  const opts = {
    warmup: Math.max(0, Math.min(60, parseInt($('bench-warmup')?.value, 10) || 0)),
    reps: Math.max(1, Math.min(5, parseInt($('bench-reps')?.value, 10) || 1)),
  };
  // Nothing arrives until the test ends, so the progress is an estimate: warm-up and test per repetition,
  // 10 s of cool-down between them and about 30 s of CPU sub-tests. The buttons wait for the reply.
  const total = opts.reps * (opts.warmup + 45) + 10 * (opts.reps - 1) + (kind === 'cpu' ? 30 : 0);
  benchRun = { state: 'running', kind, started: Date.now(), total, gpuTools: false };
  renderBenchRun();
  const clock = setInterval(renderBenchRun, 1000);
  let res = null;
  try {
    res = kind === 'cpu'
      ? await window.rog.cpuBenchmark(45, opts)
      : await window.rog.gpuBenchmark(45, opts);
  } catch (_) { /* shown as a failed test */ }
  clearInterval(clock);
  benchBusy = false;
  const ok = Boolean(res && res.ok);
  benchRun = { ...benchRun, state: ok ? 'done' : 'failed', gpuTools: !ok && kind === 'gpu' && Boolean(res) };
  if (ok) benchmarkResult = res;
  renderBenchRun();
  if (ok) pushBenchmarkHistory(res);
  toast(t(ok ? 'bench.done_toast' : 'bench.failed_toast', { kind: kind.toUpperCase() }), ok ? 'ok' : 'err');
}

$('bench-cpu').addEventListener('click', () => runBenchmark('cpu'));
$('bench-gpu').addEventListener('click', () => runBenchmark('gpu'));
$('bench-export').addEventListener('click', async () => {
  if (!benchmarkResult) { toast(t('toast.no_bench_export')); return; }
  // JSON + CSV con esquema, versión de la app y condiciones (bench-detail.js)
  if (window.RogBenchDetail?.exportItem) { await window.RogBenchDetail.exportItem(benchmarkResult); return; }
  const text = JSON.stringify(benchmarkResult, null, 2);
  const res = await window.rog.exportBenchmark({ kind: benchmarkResult.kind, text });
  toast(res?.ok ? t('bench.exported', { path: res.path }) : t('bench.export_failed', { err: t('benchpage.export_hint') }));
});

/* ---------- size / zoom persistence ---------- */

const savedZoom = parseFloat(localStorage.getItem('zoomLevel') || '0');
if (savedZoom) window.rog.zoomTo(savedZoom);
// The size segment marks the current zoom (none when Ctrl+wheel left it between two steps).
function syncSizeSeg() {
  const level = parseFloat(lsGet('zoomLevel') || '0') || 0;
  document.querySelectorAll('#size-seg button').forEach((b) =>
    setSegActive(b, Math.abs(parseFloat(b.dataset.zoom) - level) < 0.01));
}
document.querySelectorAll('#size-seg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const level = parseFloat(btn.dataset.zoom);
    window.rog.zoomTo(level);
    syncSizeSeg();
    saveUiSettings({
      appearance: currentAppearanceForSettings({ zoom_level: Number.isFinite(level) ? level : 0 }),
    }).catch(() => {});
    toast(t('toast.size_applied'));
  });
});
syncSizeSeg();

/* ---------- sesión de juego integrada en bench-block (Task 4) ---------- */
// game-session.js añade su botón a la topbar (#game-session-btn). Ocultamos ese
// botón sobrante via CSS (extras.css) y re-exponemos la función desde el bloque
// de Benchmarks (#bench-game-session-btn, en index.html).
(function wireBenchGameSessionBtn() {
  function tryWire() {
    const btn = document.getElementById('bench-game-session-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
      // Delegar al botón original de game-session.js (display:none pero funcional).
      // Esto asegura que la lógica interna de game-session.js (crear modal, render,
      // estado de la sesión) se ejecuta correctamente.
      const topBtn = document.getElementById('game-session-btn');
      if (topBtn) {
        topBtn.click();
      } else {
        // Si el botón aún no fue inyectado, abrir el modal directamente
        const gsModal = document.getElementById('game-session-modal');
        if (gsModal) gsModal.classList.remove('hidden');
      }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryWire);
  } else {
    tryWire();
  }
})();

/* ---------- enlace NÚCLEOS dentro del panel de procesos ---------- */
// El botón #procs-cores-btn (en el h2 del bloque procs) abre el modal de núcleos.
// Esto evita tener un botón suelto extra en la topbar: la conciencia por núcleo
// vive dentro del contexto de Procesos, que es donde tiene sentido (Task 3+4).
(function wireProcsCoreBtns() {
  function tryWire() {
    const btn = document.getElementById('procs-cores-btn');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      // cores.js expone window.RogCores.open() cuando está listo
      if (window.RogCores && typeof window.RogCores.open === 'function') {
        window.RogCores.open();
      }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', tryWire);
  } else {
    tryWire();
  }
})();

/* ---------- sort #procs (dashboard) and #ram-procs on a click on their header ---------- */
document.querySelectorAll('#procs th.sortable').forEach((th) => th.addEventListener('click', () => {
  procsSort = toggleSort(procsSort, th.dataset.sort);
  procsPager = procsPaged.reset(procsPager);   // another order: the first 10 of that order
  if (lastStats) update(lastStats);
}));
if ($('procs-more')) $('procs-more').addEventListener('click', (e) => {
  e.stopPropagation();
  procsPager = procsPaged.more(procsPager);
  if (lastStats) update(lastStats);
});
document.querySelectorAll('#ram-procs th.sortable').forEach((th) => th.addEventListener('click', () => {
  ramSort = toggleSort(ramSort, th.dataset.sort);
  renderRamProcs(lastStats?.procs_mem || []);
}));

/* ---------- VER TODOS los procesos (modal ampliado) ---------- */
(function wireAllProcs() {
  const modal = $('allprocs-modal');
  if (!modal) return;
  const body = $('allprocs-body');
  const filterEl = $('allprocs-filter');
  const countEl = $('allprocs-count');
  let allRows = [];
  let timer = null;
  let sort = createSortState('cpu', 'desc');   // por defecto: mayor uso de CPU primero
  // 10 rows and "Show 10 more"; the limit is kept across the 3 s refresh.
  // Without paged-list.js (or without the button) every row is shown, as before.
  const paged = window.RogPagedList || {
    createPager: () => null, reset: (p) => p, more: (p) => p,
    visible: (_p, items) => items, syncButton: () => {},
  };
  const moreBtn = $('allprocs-more');
  let pager = paged.createPager();

  function rowHtml(p) {
    const core = procCoresHtml(p);
    return `<tr data-pid="${p.pid}" data-name="${escapeHtml(p.name)}" title="${escapeHtml(t('procs.kill', { name: p.name }))}">
        <td class="pid">${escapeHtml(p.pid)}</td><td class="pname">${escapeHtml(p.name)}</td>
        <td class="cpu r">${p.cpu.toFixed(1)}%</td>
        <td class="cpu-core r">${core}</td>
        <td class="mem r">${formatMem(p.mem_mb, 'MiB')}</td></tr>`;
  }

  function render() {
    const q = (filterEl.value || '').trim().toLowerCase();
    let rows = q
      ? allRows.filter((p) => p.name.toLowerCase().includes(q) || String(p.pid).includes(q))
      : allRows;
    rows = sortRows(rows, sort);
    const table = $('allprocs');
    if (table) table.dataset.sortCol = colClass(sort.key);
    body.innerHTML = rows.length
      ? paged.visible(pager, rows).map(rowHtml).join('')
      : `<tr><td colspan="5" class="dim">${t('procs.all_none')}</td></tr>`;
    paged.syncButton(moreBtn, pager, rows.length, t);
    countEl.textContent = t('procs.all_count', { shown: rows.length, total: allRows.length });
    if (table) applySortIndicators(table, sort);
  }

  async function refresh() {
    const res = await window.rog.listAllProcs();
    if (res && res.ok !== false && Array.isArray(res.procs)) {
      allRows = res.procs;
      render();
    } else if (!allRows.length) {
      body.innerHTML = `<tr><td colspan="5" class="dim">${escapeHtml((res && res.err) || 'sin datos')}</td></tr>`;
    }
  }

  function open() {
    pager = paged.reset(pager);
    modal.classList.remove('hidden');
    body.innerHTML = `<tr><td colspan="5" class="dim">${t('procs.all_loading')}</td></tr>`;
    countEl.textContent = '';
    refresh();
    // refresco en vivo mientras el modal está abierto (cada 3 s)
    clearInterval(timer);
    timer = setInterval(() => {
      if (!modal.classList.contains('hidden') && !document.hidden) refresh();
    }, 3000);
  }

  function close() {
    modal.classList.add('hidden');
    clearInterval(timer);
    timer = null;
  }

  const btn = $('procs-all-btn');
  if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); open(); });
  $('allprocs-close').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
  });
  filterEl.addEventListener('input', () => { pager = paged.reset(pager); render(); });
  if (moreBtn) moreBtn.addEventListener('click', () => { pager = paged.more(pager); render(); });

  // Ordenar al hacer clic en la cabecera (1er clic mayor→menor, texto A→Z; 2º invierte)
  modal.querySelectorAll('#allprocs th.sortable').forEach((th) => th.addEventListener('click', () => {
    sort = toggleSort(sort, th.dataset.sort);
    pager = paged.reset(pager);   // another order: the first 10 of that order
    render();
  }));

  body.addEventListener('click', async (e) => {
    const row = e.target.closest('tr[data-pid]');
    if (!row) return;
    const { pid, name } = row.dataset;
    const res = await window.RogProcessActionView.request(pid, name);
    if (res.ok) { allRows = allRows.filter((p) => String(p.pid) !== String(pid)); render(); }
  });
})();

/* ---------- event-detail init hook (event-detail.js loaded after app.js) ---------- */
document.addEventListener('DOMContentLoaded', () => {
  if (window.RogEventDetail) window.RogEventDetail.init();
});

/* ---------- export events ---------- */

$('export-events').addEventListener('click', async (e) => {
  e.stopPropagation();
  const events = lastStats?.events || [];
  if (!events.length) { toast(t('toast.no_events_export')); return; }
  const today = new Date().toLocaleDateString();
  const text = t('bench.detail.header', { date: today }) + '\n\n'
    + events.map((e) => { const [ts, level, msg, key, ctx] = e; return `${ts}  [${level.toUpperCase()}]  [${key || 'info'}]${ctx && ctx.source ? `  [${ctx.source}/${ctx.type}]` : ''}  ${msg}`; }).join('\n') + '\n';
  const res = await window.rog.exportEvents(text);
  if (res.err === 'cancelado') return;
  toast(res.ok ? t('events.exported', { path: res.path }) : t('events.export_failed', { err: res.err }));
});

/* La tarjeta comparte el detalle CPU existente. */
$('cpu-block').setAttribute('tabindex', '0');
$('cpu-block').addEventListener('click', (event) => {
  if (!event.target.closest('button,a,input')) window.RogCores.open();
});
$('cpu-block').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault(); window.RogCores.open(event.currentTarget);
  }
});

$('gpu-block').setAttribute('tabindex', '0');
$('gpu-block').addEventListener('click', (event) => {
  if (!event.target.closest('button,a,input,[role="button"]')) window.RogGpuInfo.open(event.currentTarget);
});
$('gpu-block').addEventListener('keydown', (event) => {
  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault(); window.RogGpuInfo.open(event.currentTarget);
  }
});

/* ---------- v25 shell & live sidebar thumbnails ---------- */
const v25ThumbSeries = {};
const v25ThumbCtrls = {};
const v25DiskPages = new Map();
const v25NetPages = new Map();
const v25FanPages = new Map();
let v25LastSnapshot = null;
let v25Shell = null;
let v25Summary = null;
let v25PageCpu = null;
let v25PageMem = null;
let v25PageGpu0 = null;
let v25PageGpu1 = null;

function mountV25Thumbnails() {
  if (!v25Shell || !window.RogV25Graph || !window.RogV25Shell) return;
  const pages = window.RogV25Shell.visiblePages(v25LastSnapshot);
  const activeIds = new Set(pages.filter((p) => p.resource).map((p) => p.id));
  for (const [id, ctrl] of Object.entries(v25ThumbCtrls)) {
    if (!activeIds.has(id)) {
      ctrl.destroy();
      delete v25ThumbCtrls[id];
      delete v25ThumbSeries[id];
    }
  }
  for (const page of pages) {
    if (!page.resource) continue;
    // destroy() empties the slot, so the old graph goes before the new one is drawn
    if (v25ThumbCtrls[page.id]) {
      v25ThumbCtrls[page.id].destroy();
      delete v25ThumbCtrls[page.id];
    }
    const slot = v25Shell.getThumbSlot(page.id);
    if (!slot) continue;
    if (!v25ThumbSeries[page.id]) v25ThumbSeries[page.id] = window.RogV25Graph.createRingBuffer(40);
    const ctrl = window.RogV25Graph.createGraphController(slot, {
      resource: page.resource,
      thumb: true,
      max: 100,
    });
    v25ThumbCtrls[page.id] = ctrl;
    ctrl.update(v25ThumbSeries[page.id].slice(40));
  }
}

function syncV25DynamicPages(snapshot) {
  if (!v25Shell || !window.RogV25Shell) return;
  const pages = window.RogV25Shell.visiblePages(snapshot);
  const activeDiskIds = new Set();
  const activeNetIds = new Set();
  const activeFanIds = new Set();

  for (const page of pages) {
    const fanMatch = /^fan([1-9]\d*)$/.exec(page.id);
    if (fanMatch) {
      activeFanIds.add(page.id);
      if (!v25FanPages.has(page.id) && window.RogV25PageFans) {
        const host = v25Shell.ensurePageHost(page.id) || $(`page-${page.id}`);
        if (host) {
          v25FanPages.set(page.id, window.RogV25PageFans.createFanPage({
            index: Number(fanMatch[1]) - 1,
            container: host,
            t,
            rog: { ...window.rog, fanBenchmark: benchmarkFans },
            storage: window.localStorage,
            onCalibrationChange() {
              if (v25Summary && v25LastSnapshot) v25Summary.update(v25LastSnapshot, { push: false });
            },
          }));
        }
      }
      continue;
    }
    const diskMatch = /^d(\d+)$/.exec(page.id);
    if (diskMatch) {
      activeDiskIds.add(page.id);
      if (!v25DiskPages.has(page.id) && window.RogV25PageDisk) {
        const host = v25Shell.ensurePageHost(page.id) || $(`page-${page.id}`);
        if (host) {
          v25DiskPages.set(page.id, window.RogV25PageDisk.createDiskPage({
            index: Number(diskMatch[1]),
            container: host,
            t,
          }));
        }
      }
      continue;
    }
    if (page.id === 'wifi' || page.id === 'eth' || page.id === 'ts' || page.id === 'wg' || page.id.startsWith('vpn-')) {
      activeNetIds.add(page.id);
      if (!v25NetPages.has(page.id) && window.RogV25PageNet) {
        const host = v25Shell.ensurePageHost(page.id) || $(`page-${page.id}`);
        if (host) {
          v25NetPages.set(page.id, window.RogV25PageNet.createNetPage({
            pageId: page.id,
            iface: page.iface,
            vpnKind: page.vpnKind,
            container: host,
            t,
          }));
        }
      }
    }
  }

  for (const [id, ctrl] of v25DiskPages.entries()) {
    if (!activeDiskIds.has(id)) {
      ctrl.destroy();
      v25DiskPages.delete(id);
    }
  }
  for (const [id, ctrl] of v25NetPages.entries()) {
    if (!activeNetIds.has(id)) {
      ctrl.destroy();
      v25NetPages.delete(id);
    }
  }
  for (const [id, ctrl] of v25FanPages.entries()) {
    if (!activeFanIds.has(id)) {
      ctrl.destroy();
      v25FanPages.delete(id);
    }
  }
}

function updateV25Thumbnails(stats) {
  if (!stats || !window.RogV25Graph || !window.RogV25Shell) return;
  const mapVal = window.RogV25Shell.extractThumbValues(stats);
  for (const [id, ctrl] of Object.entries(v25ThumbCtrls)) {
    const buf = v25ThumbSeries[id];
    if (!buf) continue;
    if (id in mapVal) buf.push(mapVal[id]);
    ctrl.update(buf.slice(40));
  }
}

(function initV25Shell() {
  const rootEl = $('v25-shell-root');
  if (!rootEl || !window.RogV25Shell) return;
  const legacyMain = document.querySelector('body > main');
  const legacyBanner = $('pending-banner');
  const menuItems = [
    { id: 'settings', labelKey: 'topbar.config', fallback: { en: 'Settings', es: 'Configuración' } },
    { id: 'overlay', labelKey: 'topbar.overlay', fallback: { en: 'Overlay', es: 'Overlay' } },
    { id: 'power', labelKey: 'topbar.power', fallback: { en: 'Power', es: 'Energía' } },
    { id: 'alerts', labelKey: 'topbar.alerts', fallback: { en: 'Alerts', es: 'Alertas' } },
    { id: 'longterm', labelKey: 'lt.title', fallback: { en: 'Long-term history', es: 'Historial a largo plazo' } },
    { id: 'diag', labelKey: 'v25.menu.diag', fallback: { en: 'Diagnostics', es: 'Diagnóstico' } },
    { id: 'lang', labelKey: 'topbar.lang', fallback: { en: 'Language', es: 'Idioma' } },
    { id: 'commands', labelKey: 'v25.menu.commands', fallback: { en: 'System commands', es: 'Comandos del sistema' } },
    { id: 'maintenance', labelKey: 'topbar.maintenance', fallback: { en: 'Maintenance', es: 'Mantenimiento' } },
    { id: 'report', labelKey: 'topbar.report', fallback: { en: 'Report a problem', es: 'Reportar un error' } },
    { id: 'about', labelKey: 'topbar.about', fallback: { en: 'About', es: 'Acerca de' } },
    { id: 'cred', labelKey: 'v25.page.cred', fallback: { en: 'Credits', es: 'Créditos' } },
    { id: 'quit', labelKey: 'topbar.quit', fallback: { en: 'Quit', es: 'Salir' } },
  ];
  v25Shell = window.RogV25Shell.createShell({
    container: rootEl,
    t,
    theme: appearance().theme,
    menuItems,
    onThemeCycle(nextTheme) {
      const nextMode = nextTheme === 'light' ? 'light' : 'dark';
      lsSet('theme', nextTheme);
      lsSet('mode', nextMode);
      applyAppearance();
      saveUiSettings({ appearance: currentAppearanceForSettings({ theme: nextTheme, mode: nextMode }) }).catch(() => {});
    },
    onProfileChange(prof) {
      const btn = document.querySelector(`#profile-seg button[data-profile="${prof}"]`);
      if (btn) btn.click();
    },
    onMenuAction(actionId) {
      const triggerMap = {
        settings: 'config-btn', overlay: 'overlay-btn', power: 'power-btn',
        diag: 'diag-btn', lang: 'lang-btn', commands: 'commands-btn',
        about: 'about-btn', quit: 'quit-btn', alerts: 'alerts-btn', longterm: 'hist-longterm',
        maintenance: 'maintenance-btn', report: 'report-btn',
      };
      const targetId = triggerMap[actionId];
      if (targetId && $(targetId)) $(targetId).click();
    },
    onNavigate: showV25Page,
    onSidebarRebuild() {
      mountV25Thumbnails();
    },
  });
  const host = $('legacy-workspace');
  const legacyFooter = $('statusbar');
  if (host) {
    if (legacyBanner) host.appendChild(legacyBanner);
    if (legacyMain) {
      legacyMain.setAttribute('role', 'presentation');
      host.appendChild(legacyMain);
    }
    if (legacyFooter) host.appendChild(legacyFooter);
  }
  mountV25Thumbnails();
  let initialTheme = document.documentElement.dataset.theme || 'neon';
  let demoMode = false;
  let extremeMode = false;
  try {
    const params = new URLSearchParams(window.location.search || '');
    const qTheme = params.get('theme');
    if (qTheme && ['neon', 'dark', 'light'].includes(qTheme)) {
      initialTheme = qTheme;
      document.documentElement.dataset.theme = qTheme;
      delete document.documentElement.dataset.mode;
    }
    demoMode = params.get('fixture') === 'v25-demo';
    extremeMode = params.get('fixture') === 'v25-extreme';
  } catch (_) { /* ignore */ }
  v25Shell.onThemeChanged(initialTheme);

  const cpuHost = $('page-cpu');
  if (cpuHost && window.RogV25PageCpu) {
    v25PageCpu = window.RogV25PageCpu.createCpuPage({
      container: cpuHost,
      t,
    });
  }
  const memHost = $('page-mem');
  if (memHost && window.RogV25PageMem) {
    v25PageMem = window.RogV25PageMem.createMemPage({
      container: memHost,
      t,
    });
  }
  const g0Host = $('page-g0');
  if (g0Host && window.RogV25PageGpu) {
    v25PageGpu0 = window.RogV25PageGpu.createGpuPage({
      index: 0,
      container: g0Host,
      t,
    });
  }
  const g1Host = $('page-g1');
  if (g1Host && window.RogV25PageGpu) {
    v25PageGpu1 = window.RogV25PageGpu.createGpuPage({
      index: 1,
      container: g1Host,
      t,
    });
  }
  syncV25DynamicPages(null);
  for (const [id, name] of Object.entries(V25_LIVE_PAGES)) {
    const host = v25Shell.ensurePageHost(id);
    const api = window[`RogV25Page${name}`];
    if (host && api) v25LivePages.set(id, api[`create${name}Page`]({ container: host, t }));
  }
  // the first page may already be one of these
  showV25Page(v25Shell.activePage);
  window.addEventListener('pagehide', () => {
    if (v25OpenPage && v25OpenPage.leave) v25OpenPage.leave();
    for (const page of v25LivePages.values()) page.destroy();
    v25LivePages.clear();
  });

  const sumHost = $('page-sum');
  if (sumHost && window.RogV25Summary) {
    v25Summary = window.RogV25Summary.createSummary({
      container: sumHost,
      t,
      onNavigate(pageId) {
        if (v25Shell) v25Shell.navigate(pageId);
      },
    });
    if (extremeMode || demoMode) {
      const fx = extremeMode
        ? window.RogV25Summary.buildExtremeFixture()
        : window.RogV25Summary.buildDemoFixture();
      if (fx && Array.isArray(fx.snapshots) && fx.snapshots.length) {
        const lastSnap = fx.snapshots[fx.snapshots.length - 1];
        v25LastSnapshot = lastSnap;
        v25Shell.updateSnapshot(lastSnap);
        syncV25DynamicPages(lastSnap);
        if (lastSnap.ppd_profile) v25Shell.setProfile(lastSnap.ppd_profile, true);
        for (const s of fx.snapshots) {
          updateV25Thumbnails(s);
          if (v25PageCpu) v25PageCpu.update(s);
          if (v25PageMem) v25PageMem.update(s);
          if (v25PageGpu0) v25PageGpu0.update(s);
          if (v25PageGpu1) v25PageGpu1.update(s);
          for (const p of v25DiskPages.values()) p.update(s);
          for (const p of v25NetPages.values()) p.update(s);
          for (const p of v25FanPages.values()) p.update(s, fanCfg);
          feedV25Pages(s, true);
        }
      }
    }
  }

  const credHost = $('page-cred');
  let v25Credits = null;
  if (credHost && window.RogV25Credits) {
    v25Credits = window.RogV25Credits.mountCredits(credHost, t);
  }

  if (window.i18n && typeof window.i18n.onChange === 'function') {
    window.i18n.onChange(() => {
      if (v25Shell) v25Shell.refreshLabels();
      if (v25Summary) v25Summary.refreshLabels();
      if (v25PageCpu) v25PageCpu.refreshLabels();
      if (v25PageMem) v25PageMem.refreshLabels();
      if (v25PageGpu0) v25PageGpu0.refreshLabels();
      if (v25PageGpu1) v25PageGpu1.refreshLabels();
      for (const p of v25DiskPages.values()) p.refreshLabels();
      for (const p of v25NetPages.values()) p.refreshLabels();
      for (const p of v25FanPages.values()) p.refreshLabels();
      for (const p of v25LivePages.values()) p.refreshLabels();
      if (v25Credits) v25Credits.refresh(t);
    });
  }
  document.addEventListener('DOMContentLoaded', () => {
    if (v25Shell) v25Shell.refreshLabels();
    if (v25Summary) v25Summary.refreshLabels();
    if (v25PageCpu) v25PageCpu.refreshLabels();
    if (v25PageMem) v25PageMem.refreshLabels();
    if (v25PageGpu0) v25PageGpu0.refreshLabels();
    if (v25PageGpu1) v25PageGpu1.refreshLabels();
    for (const p of v25DiskPages.values()) p.refreshLabels();
    for (const p of v25NetPages.values()) p.refreshLabels();
    for (const p of v25FanPages.values()) p.refreshLabels();
    for (const p of v25LivePages.values()) p.refreshLabels();
    if (v25Credits) v25Credits.refresh(t);
  });
}());
