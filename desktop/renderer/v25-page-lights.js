/*
 * v25 Lighting page: Aura, music mode, saved profiles and external devices.
 * It rearranges the existing lighting block, ids and handlers included; app.js fills it.
 * Classic IIFE exposing window.RogV25PageLights and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const TEXT = {
    'lights.card_keyboard': { en: 'Keyboard', es: 'Teclado', fr: 'Clavier', it: 'Tastiera', pt: 'Teclado', zh: '键盘', ja: 'キーボード', ko: '키보드' },
    'lights.card_music': {
      en: 'Music mode', es: 'Modo música', fr: 'Mode musique', it: 'Modalità musica', pt: 'Modo música',
      zh: '音乐模式', ja: 'ミュージックモード', ko: '뮤직 모드',
    },
    'lights.card_profiles': {
      en: 'Saved profiles', es: 'Perfiles guardados', fr: 'Profils enregistrés', it: 'Profili salvati',
      pt: 'Perfis guardados', zh: '已保存的配置', ja: '保存済みプロファイル', ko: '저장된 프로필',
    },
    'lights.card_devices': {
      en: 'External devices', es: 'Dispositivos externos', fr: 'Appareils externes', it: 'Dispositivi esterni',
      pt: 'Dispositivos externos', zh: '外接设备', ja: '外付けデバイス', ko: '외부 장치',
    },
    'lights.apply': { en: 'Apply', es: 'Aplicar', fr: 'Appliquer', it: 'Applica', pt: 'Aplicar', zh: '应用', ja: '適用', ko: '적용' },
    'lights.save': { en: 'Save', es: 'Guardar', fr: 'Enregistrer', it: 'Salva', pt: 'Guardar', zh: '保存', ja: '保存', ko: '저장' },
    'lights.enable': {
      en: 'Enable Aura', es: 'Activar Aura', fr: 'Activer Aura', it: 'Attiva Aura', pt: 'Ativar Aura',
      zh: '启用 Aura', ja: 'Aura を有効にする', ko: 'Aura 켜기',
    },
    'lights.music_start': {
      en: 'Start music mode', es: 'Iniciar modo música', fr: 'Lancer le mode musique', it: 'Avvia modalità musica',
      pt: 'Iniciar modo música', zh: '开启音乐模式', ja: 'ミュージックモードを開始', ko: '뮤직 모드 시작',
    },
    'lights.music_stop': {
      en: 'Stop music mode', es: 'Parar modo música', fr: 'Arrêter le mode musique', it: 'Ferma modalità musica',
      pt: 'Parar modo música', zh: '停止音乐模式', ja: 'ミュージックモードを停止', ko: '뮤직 모드 정지',
    },
    'lights.retry': { en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova', pt: 'Tentar novamente', zh: '重试', ja: '再試行', ko: '다시 시도' },
    'lights.reading': {
      en: 'Detecting Aura…', es: 'Detectando Aura…', fr: 'Détection d’Aura…', it: 'Rilevamento di Aura…',
      pt: 'A detetar o Aura…', zh: '正在检测 Aura…', ja: 'Aura を検出中…', ko: 'Aura 감지 중…',
    },
    'lights.read_failed': {
      en: 'The lighting could not be read, so nothing can be applied. Try again in a few seconds.',
      es: 'No se pudo leer la iluminación, así que no se puede aplicar nada. Vuelve a intentarlo en unos segundos.',
      fr: 'Impossible de lire l’éclairage : rien ne peut être appliqué. Réessayez dans quelques secondes.',
      it: 'Impossibile leggere l’illuminazione, quindi non si può applicare nulla. Riprova tra qualche secondo.',
      pt: 'Não foi possível ler a iluminação, por isso nada pode ser aplicado. Tente novamente daqui a alguns segundos.',
      zh: '无法读取灯光状态，因此无法应用任何设置。请几秒后重试。',
      ja: '照明を読み込めないため、何も適用できません。数秒後にもう一度お試しください。',
      ko: '조명을 읽지 못해 아무것도 적용할 수 없습니다. 잠시 후 다시 시도하세요.',
    },
    'lights.reread_failed': {
      en: 'The lighting could not be read again. What you see may be out of date.',
      es: 'No se pudo volver a leer la iluminación. Lo que ves puede estar desactualizado.',
      fr: 'Impossible de relire l’éclairage. Les valeurs affichées peuvent être périmées.',
      it: 'Impossibile rileggere l’illuminazione. Quello che vedi potrebbe non essere aggiornato.',
      pt: 'Não foi possível voltar a ler a iluminação. O que vê pode estar desatualizado.',
      zh: '无法重新读取灯光状态。当前显示的内容可能已过时。',
      ja: '照明を再読み込みできませんでした。表示内容が古い可能性があります。',
      ko: '조명을 다시 읽지 못했습니다. 표시된 내용이 최신이 아닐 수 있습니다.',
    },
    'lights.no_aura': {
      en: 'Aura is not available on this computer, so keyboard lighting and music mode are off. External devices are still listed.',
      es: 'Aura no está disponible en este equipo, así que la iluminación del teclado y el modo música están apagados. Los dispositivos externos se siguen mostrando.',
      fr: 'Aura n’est pas disponible sur cet ordinateur : l’éclairage du clavier et le mode musique sont désactivés. Les appareils externes restent affichés.',
      it: 'Aura non è disponibile su questo computer, quindi l’illuminazione della tastiera e la modalità musica sono disattivate. I dispositivi esterni restano elencati.',
      pt: 'O Aura não está disponível neste computador, por isso a iluminação do teclado e o modo música estão desligados. Os dispositivos externos continuam listados.',
      zh: '此电脑无法使用 Aura，因此键盘灯光和音乐模式已关闭。外接设备仍会列出。',
      ja: 'このパソコンでは Aura を利用できないため、キーボード照明とミュージックモードはオフです。外付けデバイスは引き続き表示されます。',
      ko: '이 컴퓨터에서는 Aura를 사용할 수 없어 키보드 조명과 뮤직 모드가 꺼져 있습니다. 외부 장치는 계속 표시됩니다.',
    },
    'lights.install_aura': {
      en: 'On an ASUS laptop, install asusctl to control Aura.',
      es: 'En un portátil ASUS, instala asusctl para controlar Aura.',
      fr: 'Sur un portable ASUS, installez asusctl pour contrôler Aura.',
      it: 'Su un portatile ASUS, installa asusctl per controllare Aura.',
      pt: 'Num portátil ASUS, instale o asusctl para controlar o Aura.',
      zh: '如果是 ASUS 笔记本，请安装 asusctl 以控制 Aura。',
      ja: 'ASUS ノートパソコンでは、asusctl をインストールすると Aura を操作できます。',
      ko: 'ASUS 노트북이라면 asusctl을 설치해 Aura를 제어하세요.',
    },
    'lights.brightness_now': {
      en: 'Current brightness: {b}', es: 'Brillo actual: {b}', fr: 'Luminosité actuelle : {b}', it: 'Luminosità attuale: {b}',
      pt: 'Brilho atual: {b}', zh: '当前亮度：{b}', ja: '現在の明るさ：{b}', ko: '현재 밝기: {b}',
    },
    'lights.setup_needed': {
      en: 'Aura has to be turned on once before anything can be applied. Use “Enable Aura”; it asks for your password.',
      es: 'Hay que activar Aura una vez antes de poder aplicar. Usa «Activar Aura»; pedirá tu contraseña.',
      fr: 'Aura doit être activé une fois avant de pouvoir appliquer. Utilisez « Activer Aura » ; votre mot de passe sera demandé.',
      it: 'Prima di applicare bisogna attivare Aura una volta. Usa «Attiva Aura»; verrà chiesta la password.',
      pt: 'É preciso ativar o Aura uma vez antes de aplicar. Use «Ativar Aura»; será pedida a sua palavra-passe.',
      zh: '应用前需要先启用一次 Aura。请点击“启用 Aura”，系统会要求输入密码。',
      ja: '適用する前に Aura を一度有効にする必要があります。「Aura を有効にする」を押すとパスワードを求められます。',
      ko: '적용하려면 먼저 Aura를 한 번 켜야 합니다. “Aura 켜기”를 누르면 비밀번호를 묻습니다.',
    },
    'lights.confirm_setup': {
      en: 'This turns on the service that controls Aura. Your power profiles keep working. It asks for your password. Continue?',
      es: 'Esto activa el servicio que controla Aura. Tus perfiles de energía siguen funcionando. Pedirá tu contraseña. ¿Continuar?',
      fr: 'Le service qui contrôle Aura va être activé. Vos profils d’alimentation continuent de fonctionner. Votre mot de passe sera demandé. Continuer ?',
      it: 'Viene attivato il servizio che controlla Aura. I profili di alimentazione continuano a funzionare. Verrà chiesta la password. Continuare?',
      pt: 'Vai ser ativado o serviço que controla o Aura. Os seus perfis de energia continuam a funcionar. Será pedida a sua palavra-passe. Continuar?',
      zh: '将启用控制 Aura 的服务。电源配置不受影响。系统会要求输入密码。是否继续？',
      ja: 'Aura を制御するサービスを有効にします。電源プロファイルはそのまま使えます。パスワードを求められます。続行しますか？',
      ko: 'Aura를 제어하는 서비스를 켭니다. 전원 프로필은 그대로 작동합니다. 비밀번호를 묻습니다. 계속할까요?',
    },
    'lights.enabling': {
      en: 'Turning Aura on…', es: 'Activando Aura…', fr: 'Activation d’Aura…', it: 'Attivazione di Aura…',
      pt: 'A ativar o Aura…', zh: '正在启用 Aura…', ja: 'Aura を有効にしています…', ko: 'Aura 켜는 중…',
    },
    'lights.enable_failed': {
      en: 'Aura could not be turned on. Nothing changed. Try again.',
      es: 'No se pudo activar Aura. No cambió nada. Vuelve a intentarlo.',
      fr: 'Impossible d’activer Aura. Rien n’a changé. Réessayez.',
      it: 'Impossibile attivare Aura. Non è cambiato nulla. Riprova.',
      pt: 'Não foi possível ativar o Aura. Nada mudou. Tente novamente.',
      zh: '无法启用 Aura。未做任何更改。请重试。',
      ja: 'Aura を有効にできませんでした。何も変更されていません。もう一度お試しください。',
      ko: 'Aura를 켜지 못했습니다. 변경된 것은 없습니다. 다시 시도하세요.',
    },
    'lights.setup_done': { en: 'Aura is on', es: 'Aura está activado', fr: 'Aura est activé', it: 'Aura è attivo', pt: 'O Aura está ativo', zh: 'Aura 已启用', ja: 'Aura が有効になりました', ko: 'Aura가 켜졌습니다' },
    'lights.applying': { en: 'Applying…', es: 'Aplicando…', fr: 'Application…', it: 'Applicazione…', pt: 'A aplicar…', zh: '正在应用…', ja: '適用中…', ko: '적용 중…' },
    'lights.apply_failed': {
      en: 'The lighting could not be applied. Check the keyboard and try again.',
      es: 'No se pudo aplicar la iluminación. Revisa el teclado y vuelve a intentarlo.',
      fr: 'Impossible d’appliquer l’éclairage. Vérifiez le clavier et réessayez.',
      it: 'Impossibile applicare l’illuminazione. Controlla la tastiera e riprova.',
      pt: 'Não foi possível aplicar a iluminação. Verifique o teclado e tente novamente.',
      zh: '无法应用灯光设置。请检查键盘后重试。',
      ja: '照明を適用できませんでした。キーボードを確認して、もう一度お試しください。',
      ko: '조명을 적용하지 못했습니다. 키보드를 확인한 뒤 다시 시도하세요.',
    },
    'lights.music_start_failed': {
      en: 'Music mode could not be started. The lighting is as it was. Try again.',
      es: 'No se pudo iniciar el modo música. La iluminación sigue como estaba. Vuelve a intentarlo.',
      fr: 'Impossible de lancer le mode musique. L’éclairage n’a pas changé. Réessayez.',
      it: 'Impossibile avviare la modalità musica. L’illuminazione è rimasta com’era. Riprova.',
      pt: 'Não foi possível iniciar o modo música. A iluminação ficou como estava. Tente novamente.',
      zh: '无法开启音乐模式。灯光保持原样。请重试。',
      ja: 'ミュージックモードを開始できませんでした。照明は変わっていません。もう一度お試しください。',
      ko: '뮤직 모드를 시작하지 못했습니다. 조명은 그대로입니다. 다시 시도하세요.',
    },
    'lights.music_stop_failed': {
      en: 'Music mode could not be stopped. It is still running. Try again.',
      es: 'No se pudo parar el modo música. Sigue en marcha. Vuelve a intentarlo.',
      fr: 'Impossible d’arrêter le mode musique. Il est toujours actif. Réessayez.',
      it: 'Impossibile fermare la modalità musica. È ancora attiva. Riprova.',
      pt: 'Não foi possível parar o modo música. Continua ativo. Tente novamente.',
      zh: '无法停止音乐模式。它仍在运行。请重试。',
      ja: 'ミュージックモードを停止できませんでした。まだ動作しています。もう一度お試しください。',
      ko: '뮤직 모드를 정지하지 못했습니다. 아직 실행 중입니다. 다시 시도하세요.',
    },
    'lights.save_failed': {
      en: 'The profile could not be saved. Try again.', es: 'No se pudo guardar el perfil. Vuelve a intentarlo.',
      fr: 'Impossible d’enregistrer le profil. Réessayez.', it: 'Impossibile salvare il profilo. Riprova.',
      pt: 'Não foi possível guardar o perfil. Tente novamente.', zh: '无法保存配置。请重试。',
      ja: 'プロファイルを保存できませんでした。もう一度お試しください。', ko: '프로필을 저장하지 못했습니다. 다시 시도하세요.',
    },
    'lights.delete_failed': {
      en: 'The profile could not be deleted. It is still in the list. Try again.',
      es: 'No se pudo borrar el perfil. Sigue en la lista. Vuelve a intentarlo.',
      fr: 'Impossible de supprimer le profil. Il est toujours dans la liste. Réessayez.',
      it: 'Impossibile eliminare il profilo. È ancora nell’elenco. Riprova.',
      pt: 'Não foi possível apagar o perfil. Continua na lista. Tente novamente.',
      zh: '无法删除配置。它仍在列表中。请重试。',
      ja: 'プロファイルを削除できませんでした。一覧に残っています。もう一度お試しください。',
      ko: '프로필을 삭제하지 못했습니다. 목록에 그대로 있습니다. 다시 시도하세요.',
    },
    'lights.startup_failed': {
      en: 'The start-up profile could not be changed. Try again.',
      es: 'No se pudo cambiar el perfil de inicio. Vuelve a intentarlo.',
      fr: 'Impossible de modifier le profil de démarrage. Réessayez.',
      it: 'Impossibile cambiare il profilo di avvio. Riprova.',
      pt: 'Não foi possível alterar o perfil de arranque. Tente novamente.',
      zh: '无法更改启动配置。请重试。',
      ja: '起動時のプロファイルを変更できませんでした。もう一度お試しください。',
      ko: '시작 프로필을 변경하지 못했습니다. 다시 시도하세요.',
    },
    'lights.music_needs_aura': {
      en: 'Music mode needs Aura keyboard lighting.', es: 'El modo música necesita la iluminación Aura del teclado.',
      fr: 'Le mode musique nécessite l’éclairage Aura du clavier.', it: 'La modalità musica richiede l’illuminazione Aura della tastiera.',
      pt: 'O modo música precisa da iluminação Aura do teclado.', zh: '音乐模式需要 Aura 键盘灯光。',
      ja: 'ミュージックモードには Aura 対応のキーボード照明が必要です。', ko: '뮤직 모드에는 Aura 키보드 조명이 필요합니다.',
    },
    'lights.no_audio': {
      en: 'No sound capture was found, so music mode is off.',
      es: 'No se encontró captura de sonido, así que el modo música está apagado.',
      fr: 'Aucune capture audio trouvée : le mode musique est désactivé.',
      it: 'Nessuna acquisizione audio trovata, quindi la modalità musica è disattivata.',
      pt: 'Não foi encontrada captura de som, por isso o modo música está desligado.',
      zh: '未找到音频采集，因此音乐模式已关闭。',
      ja: '音声キャプチャが見つからないため、ミュージックモードはオフです。',
      ko: '오디오 캡처를 찾을 수 없어 뮤직 모드가 꺼져 있습니다.',
    },
    'lights.no_devices': {
      en: 'No external RGB keyboard or mouse is connected.', es: 'No hay ningún teclado o mouse RGB externo conectado.',
      fr: 'Aucun clavier ni souris RGB externe n’est connecté.', it: 'Nessuna tastiera o mouse RGB esterno collegato.',
      pt: 'Não há nenhum teclado ou rato RGB externo ligado.', zh: '未连接外接 RGB 键盘或鼠标。',
      ja: '外付けの RGB キーボードやマウスは接続されていません。', ko: '연결된 외부 RGB 키보드나 마우스가 없습니다.',
    },
    'lights.no_profiles': {
      en: 'No saved profiles yet. Choose the lighting you want and press Save.',
      es: 'Aún no has guardado perfiles. Elige la iluminación y pulsa Guardar.',
      fr: 'Aucun profil enregistré. Choisissez l’éclairage voulu et appuyez sur Enregistrer.',
      it: 'Ancora nessun profilo salvato. Scegli l’illuminazione e premi Salva.',
      pt: 'Ainda não há perfis guardados. Escolha a iluminação e prima Guardar.',
      zh: '还没有保存的配置。选好灯光后点击“保存”。',
      ja: '保存済みのプロファイルはまだありません。照明を選んで「保存」を押してください。',
      ko: '저장된 프로필이 없습니다. 원하는 조명을 고른 뒤 저장을 누르세요.',
    },
    'lights.load_tip': {
      en: 'Load into the form without applying', es: 'Cargar en el formulario sin aplicar',
      fr: 'Charger dans le formulaire sans appliquer', it: 'Carica nel modulo senza applicare',
      pt: 'Carregar no formulário sem aplicar', zh: '载入表单但不应用', ja: '適用せずにフォームへ読み込む', ko: '적용하지 않고 양식에 불러오기',
    },
    'lights.not_on_keyboard': {
      en: 'Not on this keyboard', es: 'No en este teclado', fr: 'Pas sur ce clavier', it: 'Non su questa tastiera',
      pt: 'Não neste teclado', zh: '此键盘不支持', ja: 'このキーボードは非対応', ko: '이 키보드에서 지원 안 함',
    },
    'lights.later': { en: 'Coming later', es: 'Próximamente', fr: 'Bientôt', it: 'In arrivo', pt: 'Em breve', zh: '即将推出', ja: '今後対応予定', ko: '추후 지원' },
    'lights.unavailable': { en: 'Not available', es: 'No disponible', fr: 'Indisponible', it: 'Non disponibile', pt: 'Indisponível', zh: '不可用', ja: '利用できません', ko: '사용할 수 없음' },
    'lights.mode.static': { en: 'Static', es: 'Fijo', fr: 'Fixe', it: 'Fisso', pt: 'Fixo', zh: '常亮', ja: '常時点灯', ko: '고정' },
    'lights.mode.breathe': { en: 'Breathing', es: 'Respiración', fr: 'Respiration', it: 'Respiro', pt: 'Respiração', zh: '呼吸', ja: 'ブリージング', ko: '숨쉬기' },
    'lights.mode.pulse': { en: 'Strobing', es: 'Estroboscopio', fr: 'Stroboscope', it: 'Stroboscopio', pt: 'Estroboscópio', zh: '频闪', ja: 'ストロボ', ko: '점멸' },
    'lights.mode.rainbow-cycle': { en: 'Color Cycle', es: 'Ciclo de color', fr: 'Cycle de couleurs', it: 'Ciclo colori', pt: 'Ciclo de cores', zh: '颜色循环', ja: 'カラーサイクル', ko: '색상 순환' },
    'lights.mode.rainbow-wave': { en: 'Rainbow', es: 'Arcoíris', fr: 'Arc-en-ciel', it: 'Arcobaleno', pt: 'Arco-íris', zh: '彩虹', ja: 'レインボー', ko: '무지개' },
    'lights.mode.music': { en: 'Music', es: 'Música', fr: 'Musique', it: 'Musica', pt: 'Música', zh: '音乐', ja: 'ミュージック', ko: '음악' },
    'lights.mode.stars': { en: 'Starry Night', es: 'Noche estrellada', fr: 'Nuit étoilée', it: 'Notte stellata', pt: 'Noite estrelada', zh: '星空', ja: '星空', ko: '별이 빛나는 밤' },
    'lights.mode.smart': { en: 'Smart', es: 'Inteligente', fr: 'Intelligent', it: 'Intelligente', pt: 'Inteligente', zh: '智能', ja: 'スマート', ko: '스마트' },
    'lights.mode.adaptive': { en: 'Adaptive', es: 'Adaptativo', fr: 'Adaptatif', it: 'Adattivo', pt: 'Adaptativo', zh: '自适应', ja: 'アダプティブ', ko: '적응형' },
    'lights.level_off': { en: 'Off', es: 'Apagado', fr: 'Éteint', it: 'Spento', pt: 'Desligado', zh: '关闭', ja: 'オフ', ko: '끔' },
    'lights.level_low': { en: 'Low', es: 'Bajo', fr: 'Faible', it: 'Bassa', pt: 'Baixo', zh: '低', ja: '低', ko: '낮음' },
    'lights.level_med': { en: 'Medium', es: 'Medio', fr: 'Moyenne', it: 'Media', pt: 'Médio', zh: '中', ja: '中', ko: '보통' },
    'lights.level_high': { en: 'High', es: 'Alto', fr: 'Élevée', it: 'Alta', pt: 'Alto', zh: '高', ja: '高', ko: '높음' },
    'lights.speed_low': { en: 'Slow', es: 'Lenta', fr: 'Lente', it: 'Lenta', pt: 'Lenta', zh: '慢', ja: '遅い', ko: '느림' },
    'lights.speed_med': { en: 'Medium', es: 'Media', fr: 'Moyenne', it: 'Media', pt: 'Média', zh: '中', ja: '普通', ko: '보통' },
    'lights.speed_high': { en: 'Fast', es: 'Rápida', fr: 'Rapide', it: 'Veloce', pt: 'Rápida', zh: '快', ja: '速い', ko: '빠름' },
    'lights.dir_left': { en: 'Left', es: 'Izquierda', fr: 'Gauche', it: 'Sinistra', pt: 'Esquerda', zh: '向左', ja: '左', ko: '왼쪽' },
    'lights.dir_right': { en: 'Right', es: 'Derecha', fr: 'Droite', it: 'Destra', pt: 'Direita', zh: '向右', ja: '右', ko: '오른쪽' },
    'lights.dir_up': { en: 'Up', es: 'Arriba', fr: 'Haut', it: 'Su', pt: 'Cima', zh: '向上', ja: '上', ko: '위' },
    'lights.dir_down': { en: 'Down', es: 'Abajo', fr: 'Bas', it: 'Giù', pt: 'Baixo', zh: '向下', ja: '下', ko: '아래' },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // Four cards around the existing controls. Until app.js has lighting to show, only the message is on screen.
  function layout(doc, block, t) {
    const byId = (id) => doc.getElementById(id);
    const el = (tag, className, ...children) => {
      const node = doc.createElement(tag);
      node.className = className;
      node.append(...children);
      return node;
    };
    const label = (node, key) => {
      node.setAttribute('data-i18n', key);
      node.textContent = t(key);
      return node;
    };
    const part = (id, className, ...children) => {
      const node = el('div', className, ...children);
      node.id = id;
      return node;
    };
    const card = (id, key, ...children) => {
      const node = el('section', 'v25-card', label(el('h2', 'v25-ch'), key), ...children);
      node.id = id;
      return node;
    };
    const button = (id, key, extra) => {
      const node = byId(id);
      node.classList.remove('ghost', 'aura-primary');
      node.classList.add('v25-btn', ...(extra ? [extra] : []));
      node.setAttribute('type', 'button');
      return label(node, key);
    };
    const field = (id) => byId(id).closest('label');
    const check = (id) => {
      const node = field(id);
      node.classList.remove('check-row');
      node.classList.add('light-check');
      return node;
    };

    for (const [id, prefix] of [['aura-speed', 'lights.speed_'], ['aura-direction', 'lights.dir_']]) {
      for (const option of byId(id).querySelectorAll('option')) label(option, prefix + option.value);
    }
    for (const id of ['aura-music-sens', 'aura-music-band']) field(id).classList.remove('aura-music-sens');

    const note = label(byId('aura-note'), 'lights.reading');
    note.setAttribute('role', 'status');
    byId('aura-status').setAttribute('role', 'status');
    label(byId('aura-profile-empty'), 'lights.no_profiles');
    const retry = label(el('button', 'v25-btn hidden'), 'lights.retry');
    retry.id = 'aura-retry';
    retry.setAttribute('type', 'button');

    const why = el('p', 'v25-lb hidden');
    why.id = 'light-music-why';
    const noDevices = label(el('p', 'v25-lb hidden'), 'lights.no_devices');
    noDevices.id = 'light-no-devices';

    const keyboard = card('light-keyboard', 'lights.card_keyboard',
      el('div', 'light-row', note, retry),
      part('light-kb', 'light-stack hidden',
        byId('aura-mode-grid'), byId('aura-effect'),
        el('div', 'light-fields',
          field('aura-colour'), byId('aura-colour2-wrap'), byId('aura-speed-wrap'),
          byId('aura-direction-wrap'), field('aura-brightness'))),
      el('div', 'light-row', button('aura-apply', 'lights.apply', 'sug'), button('aura-setup', 'lights.enable')),
      byId('aura-status'));
    const music = card('light-music', 'lights.card_music', why,
      part('light-music-body', 'light-stack',
        el('div', 'light-row', check('aura-music-zones'), check('aura-music-rainbow')),
        el('div', 'light-fields', field('aura-music-sens'), field('aura-music-band')),
        check('aura-music-external'),
        byId('aura-music-beat'), byId('aura-music-external-note'),
        byId('aura-zone-preview'), byId('aura-zone-note'),
        el('div', 'light-row', button('aura-music', 'lights.music_start'))));
    const profiles = card('light-profiles', 'lights.card_profiles',
      part('light-save-row', 'light-row', byId('aura-profile-name'), button('aura-save-profile', 'lights.save')),
      byId('aura-profile-select'), byId('aura-profile-list'), byId('aura-profile-empty'),
      check('aura-startup'));
    const devices = card('light-devices', 'lights.card_devices',
      byId('peripherals'), noDevices, byId('openrgb-note'));
    for (const node of [music, profiles, devices]) node.classList.add('hidden');

    block.removeAttribute('data-block'); // dashboard.js puts every [data-block] back in the old columns
    block.className = 'light-grid';
    block.setAttribute('tabindex', '-1');
    block.replaceChildren(el('div', 'light-col', keyboard, music), el('div', 'light-col', profiles, devices));
  }

  function createLightsPage({ container, t }) {
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.light', blocks: [] });
    const block = container.ownerDocument.getElementById('aura-block');
    if (block) {
      layout(container.ownerDocument, block, t);
      container.appendChild(block);
    }
    return page;
  }

  const api = { createLightsPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageLights = api;
})(typeof window !== 'undefined' ? window : null);
