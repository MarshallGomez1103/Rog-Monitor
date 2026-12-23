/*
 * v25 Lighting page: Aura, music mode, saved profiles and external devices.
 * It rearranges the existing lighting block, ids and handlers included; app.js fills it.
 * Classic IIFE exposing window.RogV25PageLights and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const TEXT = {
    'lights.card_mode': { en: 'Mode', es: 'Modo', fr: 'Mode', it: 'Modalità', pt: 'Modo', zh: '模式', ja: 'モード', ko: '모드' },
    'lights.card_colour': { en: 'Color', es: 'Color', fr: 'Couleur', it: 'Colore', pt: 'Cor', zh: '颜色', ja: '色', ko: '색상' },
    'lights.card_tune': {
      en: 'Tune to the song that is playing', es: 'Calibrar con la canción que suena', fr: 'Régler sur le morceau en cours',
      it: 'Regola sul brano in riproduzione', pt: 'Afinar pela música que está a tocar', zh: '按正在播放的歌曲调节',
      ja: '再生中の曲に合わせて調整', ko: '재생 중인 곡에 맞춰 조정',
    },
    'lights.card_profiles': {
      en: 'Saved profiles', es: 'Perfiles guardados', fr: 'Profils enregistrés', it: 'Profili salvati',
      pt: 'Perfis guardados', zh: '已保存的配置', ja: '保存済みプロファイル', ko: '저장된 프로필',
    },
    'lights.card_devices': { en: 'Devices', es: 'Dispositivos', fr: 'Appareils', it: 'Dispositivi', pt: 'Dispositivos', zh: '设备', ja: 'デバイス', ko: '장치' },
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
      en: 'The keyboard did not accept {mode}.',
      es: 'El teclado no aceptó {mode}.',
      fr: 'Le clavier n’a pas accepté {mode}.',
      it: 'La tastiera non ha accettato {mode}.',
      pt: 'O teclado não aceitou {mode}.',
      zh: '键盘未接受“{mode}”。',
      ja: 'キーボードは「{mode}」を受け付けませんでした。',
      ko: '키보드가 {mode} 모드를 받아들이지 않았습니다.',
    },
    'lights.details': { en: 'Details', es: 'Detalles', fr: 'Détails', it: 'Dettagli', pt: 'Detalhes', zh: '详情', ja: '詳細', ko: '세부 정보' },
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
    'lights.mode.off': { en: 'Off', es: 'Apagado', fr: 'Éteint', it: 'Spento', pt: 'Desligado', zh: '关闭', ja: 'オフ', ko: '끄기' },
    'lights.rainbow_switch': {
      en: 'Rainbow that follows the music', es: 'Arcoíris que sigue el ritmo de la música', fr: 'Arc-en-ciel qui suit la musique',
      it: 'Arcobaleno che segue la musica', pt: 'Arco-íris que segue a música', zh: '跟随音乐节奏的彩虹',
      ja: '音楽のリズムに合わせる虹色', ko: '음악을 따라가는 무지개',
    },
    'lights.custom_colour': {
      en: 'Custom color', es: 'Color personalizado', fr: 'Couleur personnalisée', it: 'Colore personalizzato',
      pt: 'Cor personalizada', zh: '自定义颜色', ja: 'カスタムカラー', ko: '사용자 지정 색상',
    },
    'lights.colour.magenta': { en: 'Magenta', es: 'Magenta', fr: 'Magenta', it: 'Magenta', pt: 'Magenta', zh: '洋红', ja: 'マゼンタ', ko: '자홍색' },
    'lights.colour.cyan': { en: 'Cyan', es: 'Cian', fr: 'Cyan', it: 'Ciano', pt: 'Ciano', zh: '青色', ja: 'シアン', ko: '청록색' },
    'lights.colour.green': { en: 'Green', es: 'Verde', fr: 'Vert', it: 'Verde', pt: 'Verde', zh: '绿色', ja: '緑', ko: '초록색' },
    'lights.colour.yellow': { en: 'Yellow', es: 'Amarillo', fr: 'Jaune', it: 'Giallo', pt: 'Amarelo', zh: '黄色', ja: '黄色', ko: '노란색' },
    'lights.colour.orange': { en: 'Orange', es: 'Naranja', fr: 'Orange', it: 'Arancione', pt: 'Laranja', zh: '橙色', ja: 'オレンジ', ko: '주황색' },
    'lights.colour.white': { en: 'White', es: 'Blanco', fr: 'Blanc', it: 'Bianco', pt: 'Branco', zh: '白色', ja: '白', ko: '흰색' },
    'lights.brightness': {
      en: 'Brightness: {b}', es: 'Brillo: {b}', fr: 'Luminosité : {b}', it: 'Luminosità: {b}', pt: 'Brilho: {b}',
      zh: '亮度：{b}', ja: '明るさ：{b}', ko: '밝기: {b}',
    },
    'lights.laptop_keyboard': {
      en: 'Laptop keyboard', es: 'Teclado del portátil', fr: 'Clavier du portable', it: 'Tastiera del portatile',
      pt: 'Teclado do portátil', zh: '笔记本键盘', ja: 'ノートPCのキーボード', ko: '노트북 키보드',
    },
    'lights.external_keyboard': {
      en: 'External keyboard', es: 'Teclado externo', fr: 'Clavier externe', it: 'Tastiera esterna',
      pt: 'Teclado externo', zh: '外接键盘', ja: '外付けキーボード', ko: '외장 키보드',
    },
    'lights.external_mouse': {
      en: 'External mouse', es: 'Mouse externo', fr: 'Souris externe', it: 'Mouse esterno',
      pt: 'Rato externo', zh: '外接鼠标', ja: '外付けマウス', ko: '외장 마우스',
    },
    'lights.zones_n': { en: '{n} zones', es: '{n} zonas', fr: '{n} zones', it: '{n} zone', pt: '{n} zonas', zh: '{n} 个分区', ja: '{n} ゾーン', ko: '{n}개 영역' },
    'lights.bars_label': {
      en: 'Live levels by frequency', es: 'Niveles en vivo por frecuencia', fr: 'Niveaux en direct par fréquence',
      it: 'Livelli in tempo reale per frequenza', pt: 'Níveis em direto por frequência', zh: '各频率的实时电平',
      ja: '周波数ごとのライブレベル', ko: '주파수별 실시간 레벨',
    },
    'lights.band_label': {
      en: 'Frequency that moves the lights:', es: 'Frecuencia que mueve las luces:', fr: 'Fréquence qui anime les lumières :',
      it: 'Frequenza che muove le luci:', pt: 'Frequência que move as luzes:', zh: '带动灯光的频率：',
      ja: '照明を動かす周波数：', ko: '조명을 움직이는 주파수:',
    },
    'lights.range': {
      en: '{lo} to {hi} {unit}', es: '{lo} a {hi} {unit}', fr: '{lo} à {hi} {unit}', it: 'da {lo} a {hi} {unit}',
      pt: '{lo} a {hi} {unit}', zh: '{lo}–{hi} {unit}', ja: '{lo}～{hi} {unit}', ko: '{lo}~{hi} {unit}',
    },
    'lights.band_auto': { en: 'Automatic', es: 'Automática', fr: 'Automatique', it: 'Automatica', pt: 'Automática', zh: '自动', ja: '自動', ko: '자동' },
    'lights.band_peak': {
      en: 'The whole volume', es: 'Todo el volumen', fr: 'Tout le volume', it: 'Tutto il volume', pt: 'Todo o volume',
      zh: '整体音量', ja: '全体の音量', ko: '전체 음량',
    },
    'lights.band_custom': {
      en: 'Chosen on the slider', es: 'Elegida en el control', fr: 'Choisie avec le curseur', it: 'Scelta con il cursore',
      pt: 'Escolhida no controlo', zh: '滑块指定', ja: 'スライダーで指定', ko: '슬라이더로 선택',
    },
    'lights.treble': { en: 'Treble', es: 'Agudos', fr: 'Aigus', it: 'Acuti', pt: 'Agudos', zh: '高音', ja: '高音', ko: '고음' },
    'lights.sensitivity': {
      en: 'Sensitivity:', es: 'Sensibilidad:', fr: 'Sensibilité :', it: 'Sensibilità:', pt: 'Sensibilidade:',
      zh: '灵敏度：', ja: '感度：', ko: '감도:',
    },
    'lights.preset': { en: 'Preset', es: 'Ajuste', fr: 'Préréglage', it: 'Preimpostazione', pt: 'Predefinição', zh: '预设', ja: 'プリセット', ko: '프리셋' },
    'lights.tune_hint': {
      en: 'Choose Music and play a song to see it here. Move the band; the lights change at once.',
      es: 'Elige Música y pon una canción para verla aquí. Mueve la banda; las luces cambian al instante.',
      fr: 'Choisissez Musique et lancez un morceau pour le voir ici. Déplacez la bande : les lumières changent aussitôt.',
      it: 'Scegli Musica e avvia un brano per vederlo qui. Sposta la banda: le luci cambiano subito.',
      pt: 'Escolha Música e ponha uma música a tocar para a ver aqui. Mova a banda; as luzes mudam na hora.',
      zh: '选择“音乐”并播放歌曲，即可在此看到电平。移动频段，灯光会立即变化。',
      ja: '「ミュージック」を選んで曲を再生すると、ここに表示されます。帯域を動かすと、照明がすぐに変わります。',
      ko: '음악 모드를 선택하고 곡을 재생하면 여기에 표시됩니다. 대역을 옮기면 조명이 바로 바뀝니다.',
    },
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

  // Ready-made colours; anything else goes through the custom one.
  const SWATCHES = [['magenta', '#ff2fd6'], ['cyan', '#00e5ff'], ['green', '#39ff14'],
    ['yellow', '#ffe600'], ['orange', '#ff5c33'], ['white', '#ffffff']];
  const BARS = 20;

  // The designed cards around the existing controls. Until app.js has lighting to show, only the message is on screen.
  function layout(doc, block, t) {
    const byId = (id) => doc.getElementById(id);
    const el = (tag, className, ...children) => {
      const node = doc.createElement(tag);
      node.className = className;
      node.append(...children);
      return node;
    };
    const withId = (node, id) => {
      node.id = id;
      return node;
    };
    const label = (node, key) => {
      node.setAttribute('data-i18n', key);
      node.textContent = t(key);
      return node;
    };
    const named = (node, key) => {
      node.setAttribute('data-i18n-attr', `aria-label:${key},title:${key}`);
      node.setAttribute('aria-label', t(key));
      node.setAttribute('title', t(key));
      return node;
    };
    const part = (id, className, ...children) => withId(el('div', className, ...children), id);
    const card = (id, head, ...children) => withId(el('section', 'v25-card', head, ...children), id);
    const heading = (key) => label(el('h2', 'v25-ch'), key);
    const button = (id, key, extra) => {
      const node = byId(id);
      node.classList.remove('ghost', 'aura-primary');
      node.classList.add('v25-btn', ...(extra ? [extra] : []));
      node.setAttribute('type', 'button');
      return label(node, key);
    };
    const wrapper = (id, was, now) => {
      const node = byId(id).closest('label');
      node.classList.remove(was);
      node.classList.add(now);
      return node;
    };
    const slider = (id, max, ...text) => {
      const input = withId(el('input', 'light-slider'), id);
      for (const [name, value] of [['type', 'range'], ['min', 0], ['max', max], ['step', 1]]) input.setAttribute(name, value);
      return el('label', 'light-range', el('span', 'light-range-text', ...text), input);
    };

    for (const [id, prefix] of [['aura-speed', 'lights.speed_'], ['aura-direction', 'lights.dir_']]) {
      for (const option of byId(id).querySelectorAll('option')) label(option, prefix + option.value);
    }

    const note = label(byId('aura-note'), 'lights.reading');
    note.setAttribute('role', 'status');
    byId('aura-status').setAttribute('role', 'status');
    label(byId('aura-profile-empty'), 'lights.no_profiles');
    const retry = withId(label(el('button', 'v25-btn hidden'), 'lights.retry'), 'aura-retry');
    retry.setAttribute('type', 'button');
    const musicButton = button('aura-music', 'lights.music_start');
    musicButton.classList.add('hidden'); // the Music segment starts it, another segment stops it

    // Mode: the segments, what the keyboard shows and the music rainbow.
    byId('aura-music-rainbow').setAttribute('role', 'switch');
    const rainbowRow = wrapper('aura-music-rainbow', 'check-row', 'light-switch');
    label(rainbowRow.querySelector('span'), 'lights.rainbow_switch');
    const modeGrid = byId('aura-mode-grid');
    modeGrid.classList.add('v25-segs');
    const actions = el('div', 'light-actions', byId('aura-status'),
      button('aura-setup', 'lights.enable'), button('aura-apply', 'lights.apply', 'sug'));
    const failure = withId(el('details', 'hidden', label(el('summary', 'v25-lb'), 'lights.details'),
      withId(el('p', 'v25-lb'), 'aura-error-text')), 'aura-error');
    const mode = card('light-mode', el('div', 'light-head', heading('lights.card_mode'), actions), failure,
      el('div', 'light-row', note, retry),
      part('light-kb', 'light-stack hidden', modeGrid, byId('aura-zone-preview'), rainbowRow,
        el('div', 'light-fields', byId('aura-colour2-wrap'), byId('aura-speed-wrap'), byId('aura-direction-wrap')),
        byId('aura-effect')),
      musicButton);

    // Color: swatches, a custom one and the brightness.
    const swatches = SWATCHES.map(([name, hex]) => {
      const node = named(el('button', 'light-swatch'), `lights.colour.${name}`);
      node.setAttribute('type', 'button');
      node.setAttribute('data-colour', hex);
      node.setAttribute('aria-pressed', 'false');
      node.style.background = hex;
      return node;
    });
    const custom = named(byId('aura-colour'), 'lights.custom_colour');
    custom.classList.add('light-custom');
    const brightness = byId('aura-brightness'); // still what is sent; the slider drives it
    brightness.classList.add('hidden');
    const colour = card('light-colour', heading('lights.card_colour'),
      el('div', 'light-swatches', ...swatches, custom),
      slider('light-brightness', 3, withId(el('span', 'v25-lb'), 'light-brightness-text')), brightness);

    // Devices: the laptop keyboard and whatever is plugged in.
    const noDevices = withId(label(el('p', 'v25-lb hidden'), 'lights.no_devices'), 'light-no-devices');
    const devices = card('light-devices', heading('lights.card_devices'),
      el('div', 'light-dev', label(el('span', 'light-dev-key'), 'lights.laptop_keyboard'),
        withId(el('span', 'light-dev-value'), 'light-laptop')),
      byId('peripherals'), noDevices, byId('openrgb-note'));

    // Tune: the live bars, the band and the sensitivity.
    const bars = part('light-bars', 'light-bars', ...Array.from({ length: BARS }, () => {
      const bar = el('span', 'light-bar');
      bar.setAttribute('data-bar', '');
      bar.style.height = '3%';
      return bar;
    }));
    bars.setAttribute('role', 'img');
    bars.setAttribute('data-i18n-attr', 'aria-label:lights.bars_label');
    bars.setAttribute('aria-label', t('lights.bars_label'));
    const axis = part('light-axis', 'v25-gl', ...Array.from({ length: 4 }, () => el('span', '')));
    const customBand = label(el('option', ''), 'lights.band_custom');
    customBand.setAttribute('value', 'custom');
    byId('aura-music-band').appendChild(customBand);
    const preset = wrapper('aura-music-band', 'aura-music-sens', 'light-preset');
    label(preset.querySelector('span'), 'lights.preset');
    const sens = byId('aura-music-sens'); // still what is sent; the slider drives it
    sens.classList.add('hidden');
    const tune = card('light-tune', heading('lights.card_tune'),
      withId(el('p', 'v25-lb hidden'), 'light-music-why'),
      part('light-tune-body', 'light-stack',
        bars, axis,
        slider('light-band', 15, label(el('span', ''), 'lights.band_label'), ' ',
          withId(el('b', ''), 'light-band-value'), ' ', withId(el('span', ''), 'light-band-name')),
        slider('light-sens', 7, label(el('span', ''), 'lights.sensitivity'), ' ', withId(el('b', ''), 'light-sens-value')),
        label(el('p', 'v25-lb'), 'lights.tune_hint'),
        byId('aura-music-beat'),
        el('div', 'light-row', preset, wrapper('aura-music-zones', 'check-row', 'light-check'), byId('aura-zone-note')),
        el('div', 'light-row', wrapper('aura-music-external', 'check-row', 'light-check'), byId('aura-music-external-note')),
        sens));

    const profiles = card('light-profiles', heading('lights.card_profiles'),
      part('light-save-row', 'light-row', byId('aura-profile-name'), button('aura-save-profile', 'lights.save')),
      byId('aura-profile-select'), byId('aura-profile-list'), byId('aura-profile-empty'),
      wrapper('aura-startup', 'check-row', 'light-check'));
    for (const node of [colour, devices, tune, profiles]) node.classList.add('hidden');

    block.removeAttribute('data-block'); // dashboard.js puts every [data-block] back in the old columns
    block.className = 'light-grid';
    block.setAttribute('tabindex', '-1');
    block.replaceChildren(mode, el('div', 'light-pair', colour, devices), tune, profiles);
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
