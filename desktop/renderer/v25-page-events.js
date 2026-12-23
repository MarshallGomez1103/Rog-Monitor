/*
 * v25 Events page: tabs, one list of events and closes (programs that died, forced power-offs, minutes
 * kept by hand), the chosen close with its last five minutes, and the saved closes.
 * event-detail.js draws the list (it reads `view` from here); this file reads the closes through
 * window.rog and draws everything else.
 * Classic IIFE exposing window.RogV25PageEvents and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const WAIT_MS = 10000;
  const REREAD_MS = 60000; // the backend looks for new closes once a minute

  const TEXT = {
    'evpage.loading': {
      en: 'Waiting for the first reading…', es: 'Esperando la primera lectura…', fr: 'En attente de la première mesure…',
      it: 'In attesa della prima lettura…', pt: 'A aguardar a primeira leitura…', zh: '正在等待第一次读数…',
      ja: '最初の読み取りを待っています…', ko: '첫 번째 측정값을 기다리는 중…',
    },
    'evpage.nothing': {
      en: 'Nothing has been read from the computer yet, so this list is still blank. Try again.',
      es: 'Todavía no se ha leído nada del equipo, así que la lista sigue en blanco. Vuelve a intentarlo.',
      fr: 'Rien n’a encore été lu sur l’ordinateur, la liste reste donc vide. Réessayez.',
      it: 'Non è stato ancora letto nulla dal computer, quindi l’elenco è ancora vuoto. Riprova.',
      pt: 'Ainda não foi lido nada do computador, por isso a lista continua em branco. Tente novamente.',
      zh: '尚未从电脑读取到任何数据，因此列表仍为空白。请重试。',
      ja: 'パソコンからまだ何も読み取れていないため、一覧は空白のままです。もう一度お試しください。',
      ko: '아직 컴퓨터에서 읽은 값이 없어 목록이 비어 있습니다. 다시 시도하세요.',
    },
    'evpage.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova', pt: 'Tentar novamente', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'evpage.none_title': {
      en: 'No events yet', es: 'Aún no hay eventos', fr: 'Aucun événement pour le moment', it: 'Ancora nessun evento',
      pt: 'Ainda não há eventos', zh: '暂无事件', ja: 'イベントはまだありません', ko: '아직 이벤트가 없습니다',
    },
    'evpage.none_hint': {
      en: 'Warnings about temperature, fans, power, memory and disks will appear here.',
      es: 'Aquí aparecerán los avisos de temperatura, ventiladores, potencia, memoria y discos.',
      fr: 'Les alertes de température, de ventilateurs, de puissance, de mémoire et de disques s’afficheront ici.',
      it: 'Qui compariranno gli avvisi su temperatura, ventole, potenza, memoria e dischi.',
      pt: 'Os avisos de temperatura, ventoinhas, potência, memória e discos aparecem aqui.',
      zh: '温度、风扇、功耗、内存和磁盘的警告会显示在这里。',
      ja: '温度、ファン、電力、メモリ、ディスクの警告がここに表示されます。',
      ko: '온도, 팬, 전력, 메모리, 디스크 경고가 여기에 표시됩니다.',
    },
    'evpage.no_match': {
      en: 'Nothing of this kind. Choose All to see the rest.',
      es: 'No hay nada de este tipo. Elige Todo para ver lo demás.',
      fr: 'Rien de ce type. Choisissez Tout pour voir le reste.',
      it: 'Niente di questo tipo. Scegli Tutto per vedere il resto.',
      pt: 'Nada deste tipo. Escolha Tudo para ver o resto.',
      zh: '没有此类内容。选择“全部”查看其他内容。',
      ja: 'この種類の項目はありません。「すべて」を選ぶと他の項目が表示されます。',
      ko: '이 종류의 항목이 없습니다. 전체를 선택하면 나머지를 볼 수 있습니다.',
    },
    'evpage.stale': {
      en: 'Readings stopped. This list is not being updated.',
      es: 'Las lecturas se detuvieron. Esta lista no se está actualizando.',
      fr: 'Les mesures se sont arrêtées. Cette liste n’est plus actualisée.',
      it: 'Le letture si sono interrotte. Questo elenco non si sta aggiornando.',
      pt: 'As leituras pararam. Esta lista não está a ser atualizada.',
      zh: '读数已停止。此列表未在更新。',
      ja: '読み取りが停止しました。この一覧は更新されていません。',
      ko: '측정이 중단되었습니다. 이 목록은 업데이트되지 않고 있습니다.',
    },
    'evpage.export_list': {
      en: 'Export list (.txt)',
      es: 'Exportar la lista (.txt)',
      fr: 'Exporter la liste (.txt)',
      it: 'Esporta elenco (.txt)',
      pt: 'Exportar a lista (.txt)',
      zh: '导出列表 (.txt)',
      ja: '一覧を書き出す (.txt)',
      ko: '목록 내보내기 (.txt)',
    },
    'evpage.tab_all': {
      en: 'All',
      es: 'Todo',
      fr: 'Tout',
      it: 'Tutto',
      pt: 'Tudo',
      zh: '全部',
      ja: 'すべて',
      ko: '전체',
    },
    'evpage.tab_shutdown': {
      en: 'Shutdowns',
      es: 'Apagados',
      fr: 'Extinctions',
      it: 'Spegnimenti',
      pt: 'Desligamentos',
      zh: '关机',
      ja: 'シャットダウン',
      ko: '종료',
    },
    'evpage.tab_crash': {
      en: 'Game closes',
      es: 'Cierres de juegos',
      fr: 'Fermetures de jeux',
      it: 'Chiusure di giochi',
      pt: 'Fechos de jogos',
      zh: '游戏闪退',
      ja: 'ゲームの終了',
      ko: '게임 종료',
    },
    'evpage.tab_thermal': {
      en: 'Thermal',
      es: 'Térmico',
      fr: 'Thermique',
      it: 'Termico',
      pt: 'Térmico',
      zh: '温度',
      ja: '温度と冷却',
      ko: '발열',
    },
    'evpage.tab_system': {
      en: 'System',
      es: 'Sistema',
      fr: 'Système',
      it: 'Sistema',
      pt: 'Sistema',
      zh: '系统',
      ja: 'システム',
      ko: '시스템',
    },
    'evpage.collect': {
      en: 'Collect last 5 min',
      es: 'Recopilar últimos 5 min',
      fr: 'Recueillir les 5 dernières min',
      it: 'Raccogli gli ultimi 5 min',
      pt: 'Recolher os últimos 5 min',
      zh: '收集最近 5 分钟',
      ja: '直近 5 分を収集',
      ko: '최근 5분 수집',
    },
    'evpage.collecting': {
      en: 'Collecting…',
      es: 'Recopilando…',
      fr: 'Collecte en cours…',
      it: 'Raccolta in corso…',
      pt: 'A recolher…',
      zh: '正在收集…',
      ja: '収集中…',
      ko: '수집 중…',
    },
    'evpage.collect_ok': {
      en: 'The last 5 minutes were kept.',
      es: 'Se guardaron los últimos 5 minutos.',
      fr: 'Les 5 dernières minutes ont été conservées.',
      it: 'Gli ultimi 5 minuti sono stati salvati.',
      pt: 'Os últimos 5 minutos foram guardados.',
      zh: '已保留最近 5 分钟。',
      ja: '直近 5 分を保存しました。',
      ko: '최근 5분을 저장했습니다.',
    },
    'evpage.collect_fail': {
      en: 'Nothing was kept. Try again in a few seconds.',
      es: 'No se guardó nada. Vuelve a intentarlo en unos segundos.',
      fr: 'Rien n’a été conservé. Réessayez dans quelques secondes.',
      it: 'Non è stato salvato nulla. Riprova tra qualche secondo.',
      pt: 'Nada foi guardado. Tente novamente daqui a alguns segundos.',
      zh: '未保留任何内容。请几秒后重试。',
      ja: '何も保存されませんでした。数秒後にもう一度お試しください。',
      ko: '저장된 내용이 없습니다. 몇 초 후 다시 시도하세요.',
    },
    'evpage.closes_reading': {
      en: 'Reading saved closes…',
      es: 'Leyendo los cierres guardados…',
      fr: 'Lecture des fermetures enregistrées…',
      it: 'Lettura delle chiusure salvate…',
      pt: 'A ler os fechos guardados…',
      zh: '正在读取已保存的关闭记录…',
      ja: '保存された終了記録を読み込んでいます…',
      ko: '저장된 종료 기록을 읽는 중…',
    },
    'evpage.closes_fail': {
      en: 'The programs that closed could not be read. Today’s events are still listed.',
      es: 'No se pudieron leer los programas que se cerraron. Los eventos de hoy siguen en la lista.',
      fr: 'Impossible de lire les programmes qui se sont fermés. Les événements du jour restent affichés.',
      it: 'Non è stato possibile leggere i programmi chiusi. Gli eventi di oggi restano nell’elenco.',
      pt: 'Não foi possível ler os programas que fecharam. Os eventos de hoje continuam na lista.',
      zh: '无法读取已关闭的程序。今天的事件仍在列表中。',
      ja: '終了したプログラムを読み込めませんでした。今日のイベントは一覧に残っています。',
      ko: '종료된 프로그램을 읽지 못했습니다. 오늘 이벤트는 목록에 남아 있습니다.',
    },
    'evpage.closes_absent': {
      en: 'This version cannot list programs that closed, so only today’s events are shown.',
      es: 'Esta versión no puede listar los programas que se cerraron; solo se muestran los eventos de hoy.',
      fr: 'Cette version ne peut pas lister les programmes fermés : seuls les événements du jour sont affichés.',
      it: 'Questa versione non può elencare i programmi chiusi: sono mostrati solo gli eventi di oggi.',
      pt: 'Esta versão não consegue listar os programas que fecharam; só aparecem os eventos de hoje.',
      zh: '此版本无法列出已关闭的程序，因此只显示今天的事件。',
      ja: 'このバージョンでは終了したプログラムを一覧表示できないため、今日のイベントのみ表示しています。',
      ko: '이 버전은 종료된 프로그램을 나열할 수 없어 오늘 이벤트만 표시합니다.',
    },
    'evpage.closes_partial': {
      en: 'Some closes could not be read, so this list may be missing entries.',
      es: 'Algunos cierres no se pudieron leer, así que a la lista le pueden faltar entradas.',
      fr: 'Certaines fermetures n’ont pas pu être lues : la liste est peut-être incomplète.',
      it: 'Alcune chiusure non sono state lette, quindi nell’elenco potrebbero mancare voci.',
      pt: 'Alguns fechos não puderam ser lidos, por isso podem faltar entradas na lista.',
      zh: '部分关闭记录无法读取，列表可能不完整。',
      ja: '一部の終了記録を読み込めなかったため、一覧に抜けがある可能性があります。',
      ko: '일부 종료 기록을 읽지 못해 목록에서 빠진 항목이 있을 수 있습니다.',
    },
    'evpage.row_crash': {
      en: 'Closed suddenly · {program}',
      es: 'Cerrado de golpe · {program}',
      fr: 'Fermé brutalement · {program}',
      it: 'Chiuso di colpo · {program}',
      pt: 'Fechou de repente · {program}',
      zh: '突然关闭 · {program}',
      ja: '突然終了 · {program}',
      ko: '갑자기 종료됨 · {program}',
    },
    'evpage.signal': {
      en: 'signal {name}',
      es: 'señal {name}',
      fr: 'signal {name}',
      it: 'segnale {name}',
      pt: 'sinal {name}',
      zh: '信号 {name}',
      ja: 'シグナル {name}',
      ko: '신호 {name}',
    },
    'evpage.row_off': {
      en: 'Turned off by force · {cause}',
      es: 'Apagado a la fuerza · {cause}',
      fr: 'Éteint de force · {cause}',
      it: 'Spento forzatamente · {cause}',
      pt: 'Desligado à força · {cause}',
      zh: '强制关机 · {cause}',
      ja: '強制的に電源オフ · {cause}',
      ko: '강제로 꺼짐 · {cause}',
    },
    'evpage.row_kept': {
      en: 'Last 5 minutes kept by hand',
      es: 'Últimos 5 minutos guardados a mano',
      fr: '5 dernières minutes conservées à la main',
      it: 'Ultimi 5 minuti salvati a mano',
      pt: 'Últimos 5 minutos guardados à mão',
      zh: '手动保留的最近 5 分钟',
      ja: '手動で保存した直近 5 分',
      ko: '직접 저장한 최근 5분',
    },
    'evpage.a_program': {
      en: 'A program',
      es: 'Un programa',
      fr: 'Un programme',
      it: 'Un programma',
      pt: 'Um programa',
      zh: '某个程序',
      ja: 'プログラム',
      ko: '프로그램',
    },
    'evpage.head_crash': {
      en: '{program} closed at {time}',
      es: '{program} se cerró a las {time}',
      fr: '{program} s’est fermé à {time}',
      it: '{program} si è chiuso alle {time}',
      pt: '{program} fechou às {time}',
      zh: '{program} 于 {time} 关闭',
      ja: '{program} が {time} に終了しました',
      ko: '{program} 이(가) {time}에 종료됨',
    },
    'evpage.head_off': {
      en: 'Turned off by force at {time}',
      es: 'Apagado a la fuerza a las {time}',
      fr: 'Éteint de force à {time}',
      it: 'Spento forzatamente alle {time}',
      pt: 'Desligado à força às {time}',
      zh: '{time} 被强制关机',
      ja: '{time} に強制的に電源が切れました',
      ko: '{time}에 강제로 꺼짐',
    },
    'evpage.head_kept': {
      en: 'Minutes kept at {time}',
      es: 'Minutos guardados a las {time}',
      fr: 'Minutes conservées à {time}',
      it: 'Minuti salvati alle {time}',
      pt: 'Minutos guardados às {time}',
      zh: '{time} 保留的记录',
      ja: '{time} に保存した記録',
      ko: '{time}에 저장한 기록',
    },
    'evpage.sub_crash': {
      en: '{span} before it closed. The red line marks the moment.',
      es: '{span} antes del cierre. La raya roja marca el momento.',
      fr: '{span} avant la fermeture. Le trait rouge marque l’instant.',
      it: '{span} prima della chiusura. La linea rossa segna il momento.',
      pt: '{span} antes do fecho. A linha vermelha marca o momento.',
      zh: '关闭前{span}。红线标记该时刻。',
      ja: '終了前の{span}。赤い線がその瞬間です。',
      ko: '종료 전 {span}. 빨간 선이 그 순간입니다.',
    },
    'evpage.sub_off': {
      en: '{span} before it stopped. The red line marks the moment.',
      es: '{span} antes del apagado. La raya roja marca el momento.',
      fr: '{span} avant l’arrêt. Le trait rouge marque l’instant.',
      it: '{span} prima dell’arresto. La linea rossa segna il momento.',
      pt: '{span} antes de parar. A linha vermelha marca o momento.',
      zh: '停止前{span}。红线标记该时刻。',
      ja: '停止前の{span}。赤い線がその瞬間です。',
      ko: '멈추기 전 {span}. 빨간 선이 그 순간입니다.',
    },
    'evpage.sub_kept': {
      en: '{span} before you pressed the button. The red line marks that moment.',
      es: '{span} antes de que pulsaras el botón. La raya roja marca ese momento.',
      fr: '{span} avant que vous appuyiez sur le bouton. Le trait rouge marque cet instant.',
      it: '{span} prima di premere il pulsante. La linea rossa segna quel momento.',
      pt: '{span} antes de carregar no botão. A linha vermelha marca esse momento.',
      zh: '按下按钮前{span}。红线标记该时刻。',
      ja: 'ボタンを押す前の{span}。赤い線がその瞬間です。',
      ko: '버튼을 누르기 전 {span}. 빨간 선이 그 순간입니다.',
    },
    'evpage.span_full': {
      en: '5 minutes',
      es: '5 minutos',
      fr: '5 minutes',
      it: '5 minuti',
      pt: '5 minutos',
      zh: '5 分钟',
      ja: '5 分間',
      ko: '5분',
    },
    'evpage.span_min': {
      en: '{n} min',
      es: '{n} min',
      fr: '{n} min',
      it: '{n} min',
      pt: '{n} min',
      zh: '{n} 分钟',
      ja: '{n} 分間',
      ko: '{n}분',
    },
    'evpage.span_s': {
      en: '{n} s',
      es: '{n} s',
      fr: '{n} s',
      it: '{n} s',
      pt: '{n} s',
      zh: '{n} 秒',
      ja: '{n} 秒間',
      ko: '{n}초',
    },
    'evpage.no_samples': {
      en: 'No readings were kept from those minutes.',
      es: 'No se guardaron lecturas de esos minutos.',
      fr: 'Aucune mesure n’a été conservée pour ces minutes.',
      it: 'Non sono state salvate letture di quei minuti.',
      pt: 'Não ficaram guardadas leituras desses minutos.',
      zh: '这几分钟没有保留任何读数。',
      ja: 'その時間帯の測定値は保存されていません。',
      ko: '해당 시간의 측정값이 저장되지 않았습니다.',
    },
    'evpage.g_cpu': {
      en: 'CPU temperature',
      es: 'Temperatura CPU',
      fr: 'Température CPU',
      it: 'Temperatura CPU',
      pt: 'Temperatura da CPU',
      zh: 'CPU 温度',
      ja: 'CPU 温度',
      ko: 'CPU 온도',
    },
    'evpage.g_gpu': {
      en: 'GPU temperature',
      es: 'Temperatura GPU',
      fr: 'Température GPU',
      it: 'Temperatura GPU',
      pt: 'Temperatura da GPU',
      zh: 'GPU 温度',
      ja: 'GPU 温度',
      ko: 'GPU 온도',
    },
    'evpage.g_power': {
      en: 'GPU power',
      es: 'Potencia GPU',
      fr: 'Puissance GPU',
      it: 'Potenza GPU',
      pt: 'Potência da GPU',
      zh: 'GPU 功耗',
      ja: 'GPU の消費電力',
      ko: 'GPU 전력',
    },
    'evpage.g_mem': {
      en: 'RAM and VRAM (dashed)',
      es: 'RAM y VRAM (a trazos)',
      fr: 'RAM et VRAM (en tirets)',
      it: 'RAM e VRAM (tratteggiata)',
      pt: 'RAM e VRAM (tracejada)',
      zh: '内存与显存（虚线）',
      ja: 'RAM と VRAM（破線）',
      ko: 'RAM 및 VRAM(점선)',
    },
    'evpage.g_ram': {
      en: 'Memory in use',
      es: 'Memoria usada',
      fr: 'Mémoire utilisée',
      it: 'Memoria in uso',
      pt: 'Memória em uso',
      zh: '内存占用',
      ja: 'メモリ使用率',
      ko: '메모리 사용량',
    },
    'evpage.g_none': {
      en: 'No reading',
      es: 'Sin lectura',
      fr: 'Aucune mesure',
      it: 'Nessuna lettura',
      pt: 'Sem leitura',
      zh: '无读数',
      ja: '測定値なし',
      ko: '측정값 없음',
    },
    'evpage.g_range': {
      en: '{title}: from {min} to {max}',
      es: '{title}: de {min} a {max}',
      fr: '{title} : de {min} à {max}',
      it: '{title}: da {min} a {max}',
      pt: '{title}: de {min} a {max}',
      zh: '{title}：从 {min} 到 {max}',
      ja: '{title}：{min} から {max}',
      ko: '{title}: {min}에서 {max}',
    },
    'evpage.view_log': {
      en: 'View log',
      es: 'Ver registro',
      fr: 'Voir le journal',
      it: 'Vedi registro',
      pt: 'Ver registo',
      zh: '查看日志',
      ja: 'ログを表示',
      ko: '로그 보기',
    },
    'evpage.export_zip': {
      en: 'Export to analyse (.zip)',
      es: 'Exportar para analizar (.zip)',
      fr: 'Exporter pour analyse (.zip)',
      it: 'Esporta per l’analisi (.zip)',
      pt: 'Exportar para analisar (.zip)',
      zh: '导出用于分析 (.zip)',
      ja: '分析用に書き出す (.zip)',
      ko: '분석용 내보내기 (.zip)',
    },
    'evpage.zip_note': {
      en: 'The .zip holds the readings and the log of those minutes, without your user name, folders or program arguments. You see its files before it is written.',
      es: 'El .zip lleva las lecturas y el registro de esos minutos, sin tu nombre de usuario, carpetas ni argumentos de programas. Antes de escribirlo ves sus archivos.',
      fr: 'Le .zip contient les mesures et le journal de ces minutes, sans votre nom d’utilisateur, dossiers ni arguments de programmes. Vous voyez ses fichiers avant l’écriture.',
      it: 'Lo .zip contiene le letture e il registro di quei minuti, senza nome utente, cartelle o argomenti dei programmi. Vedi i file prima che venga scritto.',
      pt: 'O .zip leva as leituras e o registo desses minutos, sem o seu nome de utilizador, pastas ou argumentos de programas. Vê os ficheiros antes de ser escrito.',
      zh: '.zip 包含这几分钟的读数和日志，不含您的用户名、文件夹或程序参数。写入前可查看其中的文件。',
      ja: '.zip にはその数分間の測定値とログが入り、ユーザー名、フォルダー、プログラムの引数は含まれません。書き出す前に中のファイルを確認できます。',
      ko: '.zip에는 해당 시간의 측정값과 로그가 들어 있으며 사용자 이름, 폴더, 프로그램 인수는 빠집니다. 저장하기 전에 파일 목록을 볼 수 있습니다.',
    },
    'evpage.log_title': {
      en: 'Log',
      es: 'Registro',
      fr: 'Journal',
      it: 'Registro',
      pt: 'Registo',
      zh: '日志',
      ja: 'ログ',
      ko: '로그',
    },
    'evpage.log_reading': {
      en: 'Reading the log…',
      es: 'Leyendo el registro…',
      fr: 'Lecture du journal…',
      it: 'Lettura del registro…',
      pt: 'A ler o registo…',
      zh: '正在读取日志…',
      ja: 'ログを読み込んでいます…',
      ko: '로그를 읽는 중…',
    },
    'evpage.log_fail': {
      en: 'The log could not be read. Try again.',
      es: 'No se pudo leer el registro. Vuelve a intentarlo.',
      fr: 'Impossible de lire le journal. Réessayez.',
      it: 'Non è stato possibile leggere il registro. Riprova.',
      pt: 'Não foi possível ler o registo. Tente novamente.',
      zh: '无法读取日志。请重试。',
      ja: 'ログを読み込めませんでした。もう一度お試しください。',
      ko: '로그를 읽지 못했습니다. 다시 시도하세요.',
    },
    'evpage.log_empty': {
      en: 'The log has nothing about this moment.',
      es: 'El registro no tiene nada de ese momento.',
      fr: 'Le journal ne contient rien sur cet instant.',
      it: 'Il registro non contiene nulla su quel momento.',
      pt: 'O registo não tem nada sobre esse momento.',
      zh: '日志中没有该时刻的内容。',
      ja: 'その時点のログはありません。',
      ko: '해당 시점의 로그가 없습니다.',
    },
    'evpage.close': {
      en: 'Close',
      es: 'Cerrar',
      fr: 'Fermer',
      it: 'Chiudi',
      pt: 'Fechar',
      zh: '关闭',
      ja: '閉じる',
      ko: '닫기',
    },
    'evpage.preview_title': {
      en: 'What the .zip will hold',
      es: 'Qué llevará el .zip',
      fr: 'Contenu du .zip',
      it: 'Contenuto dello .zip',
      pt: 'O que o .zip vai levar',
      zh: '.zip 将包含的内容',
      ja: '.zip の内容',
      ko: '.zip에 담길 내용',
    },
    'evpage.preview_reading': {
      en: 'Preparing the list of files…',
      es: 'Preparando la lista de archivos…',
      fr: 'Préparation de la liste des fichiers…',
      it: 'Preparazione dell’elenco dei file…',
      pt: 'A preparar a lista de ficheiros…',
      zh: '正在准备文件列表…',
      ja: 'ファイル一覧を準備しています…',
      ko: '파일 목록을 준비하는 중…',
    },
    'evpage.preview_fail': {
      en: 'The file could not be prepared. Try again.',
      es: 'No se pudo preparar el archivo. Vuelve a intentarlo.',
      fr: 'Impossible de préparer le fichier. Réessayez.',
      it: 'Non è stato possibile preparare il file. Riprova.',
      pt: 'Não foi possível preparar o ficheiro. Tente novamente.',
      zh: '无法准备文件。请重试。',
      ja: 'ファイルを準備できませんでした。もう一度お試しください。',
      ko: '파일을 준비하지 못했습니다. 다시 시도하세요.',
    },
    'evpage.save': {
      en: 'Export',
      es: 'Exportar',
      fr: 'Exporter',
      it: 'Esporta',
      pt: 'Exportar',
      zh: '导出',
      ja: '書き出す',
      ko: '내보내기',
    },
    'evpage.cancel': {
      en: 'Cancel',
      es: 'Cancelar',
      fr: 'Annuler',
      it: 'Annulla',
      pt: 'Cancelar',
      zh: '取消',
      ja: 'キャンセル',
      ko: '취소',
    },
    'evpage.writing': {
      en: 'Writing…',
      es: 'Escribiendo…',
      fr: 'Écriture…',
      it: 'Scrittura…',
      pt: 'A escrever…',
      zh: '正在写入…',
      ja: '書き込み中…',
      ko: '저장 중…',
    },
    'evpage.export_ok': {
      en: 'Saved as {name}',
      es: 'Guardado como {name}',
      fr: 'Enregistré sous {name}',
      it: 'Salvato come {name}',
      pt: 'Guardado como {name}',
      zh: '已保存为 {name}',
      ja: '{name} として保存しました',
      ko: '{name}(으)로 저장됨',
    },
    'evpage.export_fail': {
      en: 'The file was not written. Try again and choose another place.',
      es: 'No se escribió el archivo. Vuelve a intentarlo y elige otro lugar.',
      fr: 'Le fichier n’a pas été écrit. Réessayez en choisissant un autre emplacement.',
      it: 'Il file non è stato scritto. Riprova scegliendo un’altra posizione.',
      pt: 'O ficheiro não foi escrito. Tente novamente e escolha outro local.',
      zh: '文件未写入。请重试并选择其他位置。',
      ja: 'ファイルは書き込まれませんでした。別の場所を選んでもう一度お試しください。',
      ko: '파일이 저장되지 않았습니다. 다른 위치를 선택해 다시 시도하세요.',
    },
    'evpage.saved_title': {
      en: 'Saved closes',
      es: 'Cierres guardados',
      fr: 'Fermetures enregistrées',
      it: 'Chiusure salvate',
      pt: 'Fechos guardados',
      zh: '已保存的关闭记录',
      ja: '保存された終了記録',
      ko: '저장된 종료 기록',
    },
    'evpage.col_program': {
      en: 'Program',
      es: 'Programa',
      fr: 'Programme',
      it: 'Programma',
      pt: 'Programa',
      zh: '程序',
      ja: 'プログラム',
      ko: '프로그램',
    },
    'evpage.col_when': {
      en: 'When',
      es: 'Cuándo',
      fr: 'Quand',
      it: 'Quando',
      pt: 'Quando',
      zh: '时间',
      ja: '日時',
      ko: '시각',
    },
    'evpage.col_reason': {
      en: 'Reason',
      es: 'Motivo',
      fr: 'Motif',
      it: 'Motivo',
      pt: 'Motivo',
      zh: '原因',
      ja: '理由',
      ko: '원인',
    },
    'evpage.col_package': {
      en: 'Package',
      es: 'Paquete',
      fr: 'Paquet',
      it: 'Pacchetto',
      pt: 'Pacote',
      zh: '数据包',
      ja: 'パッケージ',
      ko: '패키지',
    },
    'evpage.pkg_saved': {
      en: 'Saved',
      es: 'Guardado',
      fr: 'Enregistré',
      it: 'Salvato',
      pt: 'Guardado',
      zh: '已保存',
      ja: '保存済み',
      ko: '저장됨',
    },
    'evpage.pkg_none': {
      en: 'Not saved',
      es: 'Sin guardar',
      fr: 'Non enregistré',
      it: 'Non salvato',
      pt: 'Não guardado',
      zh: '未保存',
      ja: '未保存',
      ko: '저장 안 됨',
    },
    'evpage.saved_none': {
      en: 'No closes saved yet. Programs that close on their own will be listed here.',
      es: 'Aún no hay cierres guardados. Aquí aparecerán los programas que se cierren solos.',
      fr: 'Aucune fermeture enregistrée. Les programmes qui se ferment seuls apparaîtront ici.',
      it: 'Nessuna chiusura salvata. Qui compariranno i programmi che si chiudono da soli.',
      pt: 'Ainda não há fechos guardados. Aqui aparecem os programas que fecham sozinhos.',
      zh: '暂无已保存的关闭记录。自行关闭的程序会显示在这里。',
      ja: '保存された終了記録はまだありません。勝手に終了したプログラムがここに表示されます。',
      ko: '저장된 종료 기록이 없습니다. 저절로 종료된 프로그램이 여기에 표시됩니다.',
    },
    'evpage.off_name': {
      en: 'Unexpected power-off',
      es: 'Apagado inesperado',
      fr: 'Arrêt inattendu',
      it: 'Spegnimento imprevisto',
      pt: 'Desligamento inesperado',
      zh: '意外关机',
      ja: '予期しない電源オフ',
      ko: '예기치 않은 종료',
    },
    'evpage.kept_name': {
      en: 'Last 5 minutes',
      es: 'Últimos 5 minutos',
      fr: '5 dernières minutes',
      it: 'Ultimi 5 minuti',
      pt: 'Últimos 5 minutos',
      zh: '最近 5 分钟',
      ja: '直近 5 分',
      ko: '최근 5분',
    },
    'evpage.why_off': {
      en: 'No clean shutdown',
      es: 'Sin cierre limpio',
      fr: 'Arrêt non propre',
      it: 'Arresto non pulito',
      pt: 'Sem encerramento limpo',
      zh: '未正常关机',
      ja: '正常な終了なし',
      ko: '정상 종료 아님',
    },
    'evpage.why_kept': {
      en: 'Kept by hand',
      es: 'Guardado a mano',
      fr: 'Conservé à la main',
      it: 'Salvato a mano',
      pt: 'Guardado à mão',
      zh: '手动保留',
      ja: '手動で保存',
      ko: '직접 저장',
    },
    'evpage.why_unknown': {
      en: 'Not recorded',
      es: 'No registrado',
      fr: 'Non enregistré',
      it: 'Non registrato',
      pt: 'Não registado',
      zh: '未记录',
      ja: '記録なし',
      ko: '기록 없음',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  const TABS = ['all', 'shutdown', 'crash', 'thermal', 'system'];
  const TAB_KEY = 'rog.eventTab';
  const TAB_OF = { shutdown: 'shutdown', app_crash: 'crash', manual: 'system' };

  const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

  // The graph spaces points by position, so the readings go on an even 5 s grid over the 5 minutes
  // before the moment; a reading stands for at most 15 s.
  function onGrid(samples, key) {
    const grid = new Array(61).fill(NaN);
    for (const sample of samples) {
      const i = Math.round((sample.t + 300) / 5);
      if (i >= 0 && i < grid.length && isNumber(sample[key])) grid[i] = sample[key];
    }
    let last = NaN;
    let age = 0;
    for (let i = 0; i < grid.length; i += 1) {
      if (isNumber(grid[i])) {
        last = grid[i];
        age = 0;
      } else if ((age += 1) <= 3) grid[i] = last;
    }
    return grid;
  }

  // the forced power-off the backend found, when the closes do not list it
  function fromReport(report) {
    const samples = Array.isArray(report.samples) ? report.samples : [];
    return {
      id: `last-${report.id}`,
      kind: 'shutdown',
      ts: report.at,
      program: report.program || null,
      reason: report.cause,
      confidence: report.probably ? 'probable' : 'certain',
      saved: false,
      local: true, // not in the stored list: there is no log or file to ask for
      samples: samples.map((s) => ({ t: s.ts - report.at, cpu_temp: s.cpu_temp, gpu_temp: s.gpu_temp, ram_pct: s.ram })),
    };
  }

  function createEventsPage({ container, t }) {
    const doc = container.ownerDocument;
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.ev', blocks: ['events-block'] });
    const block = doc.getElementById('events-block');
    if (!block) return page;

    const make = (tag, className, text) => {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };
    // data-i18n keeps these translated; setting the text covers the time before the next apply().
    const label = (el, key) => {
      el.setAttribute('data-i18n', key);
      el.innerHTML = t(key);
      return el;
    };
    const button = (className, key, onClick) => {
      const el = make('button', className);
      el.type = 'button';
      if (key) label(el, key);
      el.addEventListener('click', onClick);
      return el;
    };
    const lang = () => (root.i18n && root.i18n.get ? root.i18n.get() : 'en');
    const say = (text, kind) => { if (typeof root.toast === 'function') root.toast(text, kind); };
    const can = (name) => Boolean(root.rog) && typeof root.rog[name] === 'function';
    // a call that does not answer within 10 s has failed; the save dialog is the one that may take longer
    const soon = (promise) => new Promise((resolve, reject) => {
      const timer = root.setTimeout(() => reject(new Error('timeout')), WAIT_MS);
      Promise.resolve(promise).then(resolve, reject).finally(() => root.clearTimeout(timer));
    });
    const ask = (name, ...args) => soon(root.rog[name](...args)).then((reply) => {
      if (!reply || reply.ok !== true) throw new Error('refused');
      return reply;
    });

    const clock = (ts, seconds) => new Intl.DateTimeFormat(lang(), {
      hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}), hourCycle: 'h23',
    }).format(ts * 1000);
    const daysAgo = (ts) => Math.round((new Date(ts * 1000).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
    function dayName(ts) {
      const days = daysAgo(ts);
      if (days < -1) return new Intl.DateTimeFormat(lang(), { day: 'numeric', month: 'short' }).format(ts * 1000);
      const name = new Intl.RelativeTimeFormat(lang(), { numeric: 'auto' }).format(days, 'day');
      return name.charAt(0).toUpperCase() + name.slice(1);
    }

    /* ---------- what the page knows ---------- */

    let incidents = [];
    let state = can('getIncidents') ? 'idle' : 'absent'; // idle | reading | ok | error | absent
    let partial = false;
    let token = 0;
    let readAt = 0;
    let report = null; // the forced power-off of last_shutdown
    let picked = null; // the close the user chose; the newest one until then
    let ramTotal = null;
    let gpuMax = null;

    function closes() {
      const list = incidents.filter((c) => c && TAB_OF[c.kind] && isNumber(c.ts)).map((c) => ({ ...c }));
      if (report && isNumber(report.at)) {
        // the same power-off, whatever id each side gave it
        const same = list.find((c) => c.kind === 'shutdown' && Math.abs(c.ts - report.at) <= 300);
        if (same) same.report = report;
        else list.push({ ...fromReport(report), report });
      }
      return list.sort((a, b) => b.ts - a.ts);
    }
    const current = () => {
      const list = closes();
      return list.find((c) => c.id === picked) || list[0] || null;
    };

    // a power-off of another day has only what the list says
    const shutdownOf = (close) => root.RogV25LastShutdown.describeShutdown(close.report
      || { cause: close.reason, probably: close.confidence !== 'certain', program: close.program, samples: close.samples }, t);

    function sentence(close) {
      if (close.kind === 'manual') return t('evpage.row_kept');
      if (close.kind === 'shutdown') return t('evpage.row_off', { cause: shutdownOf(close).short.replace(/[.。]$/, '') });
      const raw = close.reason_text || '';
      const why = /^SIG/.test(raw) ? t('evpage.signal', { name: raw }) : raw;
      const what = t('evpage.row_crash', { program: close.program || t('evpage.a_program') });
      return why ? `${what} · ${why}` : what;
    }

    /* what event-detail.js needs to draw the list */
    const view = {
      tab: 'all',
      get chosen() {
        const close = current();
        return close && close.id;
      },
      rows: () => closes().map((c) => [
        clock(c.ts, true), c.kind === 'manual' ? 'info' : 'crit', sentence(c), '',
        { ts_epoch: c.ts, close: c.id, kind: TAB_OF[c.kind] },
      ]),
      choose(id) {
        picked = id;
        paint();
      },
    };
    try {
      const kept = root.localStorage.getItem(TAB_KEY);
      if (TABS.includes(kept)) view.tab = kept;
    } catch (_) { /* no storage: the page starts on All */ }
    api.view = view;
    const redraw = (fromStart) => { if (root.RogEventDetail) root.RogEventDetail.redraw(fromStart); };

    /* ---------- the blocks ---------- */

    const head = container.querySelector('.v25-page-head');
    const collect = button('v25-btn sug evp-collect', null, () => collectNow());
    collect.hidden = !can('collectIncident');
    head.appendChild(collect);

    const noteHost = make('div', 'v25-ls');
    const shutdownNote = root.RogV25LastShutdown.createLastShutdownCard({
      document: doc, window: root, container: noteHost, t, storage: root.localStorage,
    });

    const tabs = make('div', 'v25-segs evp-tabs');
    tabs.setAttribute('role', 'group');
    for (const key of TABS) {
      const tab = button('v25-seg', `evpage.tab_${key}`, () => {
        view.tab = key;
        try { root.localStorage.setItem(TAB_KEY, key); } catch (_) { /* kept for this run only */ }
        paintTabs();
        redraw(true);
      });
      tab.setAttribute('data-tab', key);
      tabs.appendChild(tab);
    }
    // one title: the block's own heading goes; its Export, already wired, moves beside the tabs
    const exportList = doc.getElementById('export-events');
    exportList.className = 'v25-btn';
    label(exportList, 'evpage.export_list');
    const more = doc.getElementById('events-more');
    more.className = 'v25-btn';
    const bar = make('div', 'evp-bar');
    bar.append(tabs, exportList);
    block.before(noteHost, bar);
    block.querySelector('h2')?.remove();
    doc.getElementById('events-help')?.remove();

    const list = doc.getElementById('events');
    const stale = make('p', 'evp-stale');
    stale.setAttribute('role', 'status');
    block.prepend(stale);
    let lost = false;
    const paintStale = () => {
      const text = lost ? t('evpage.stale') : '';
      if (stale.textContent !== text) stale.textContent = text;
    };

    // Until the first reading draws the list. A reload keeps the page and asks for readings again.
    const waiting = label(make('li', 'evp-state'), 'evpage.loading');
    list.replaceChildren(waiting);
    const retry = button('v25-btn evp-retry', 'evpage.retry', () => root.location.reload());
    retry.hidden = true;
    list.after(retry);
    const timer = root.setTimeout(() => {
      if (waiting.isConnected) label(waiting, 'evpage.nothing');
      else { // the closes are listed, today's events are not
        lost = true;
        paintStale();
      }
      retry.hidden = false;
    }, WAIT_MS);

    const note = make('div', 'evp-closes');
    const incident = make('section', 'v25-card evp-incident');
    incident.setAttribute('data-v25-ev', 'incident');
    const saved = make('section', 'v25-card evp-saved');
    saved.setAttribute('data-v25-ev', 'saved');
    block.after(note, incident, saved);

    /* ---------- reading the closes ---------- */

    function read() {
      if (!can('getIncidents')) return Promise.resolve();
      const mine = ++token;
      readAt = Date.now();
      if (state !== 'ok') state = 'reading'; // a later look says nothing until it answers
      paintNote();
      return ask('getIncidents').then((reply) => {
        if (mine !== token) return;
        incidents = Array.isArray(reply.incidents) ? reply.incidents : [];
        partial = Boolean(reply.partial && reply.partial.length);
        state = 'ok';
        paint();
      }, () => {
        if (mine !== token) return;
        state = 'error';
        paint();
      });
    }

    let noteDrawn = '';
    function paintNote() {
      const key = state === 'ok' ? (partial && 'closes_partial')
        : { reading: 'closes_reading', error: 'closes_fail', absent: 'closes_absent' }[state];
      const sig = key ? `${key}|${lang()}` : '';
      note.hidden = !key;
      if (sig === noteDrawn) return;
      noteDrawn = sig;
      note.replaceChildren();
      if (!key) return;
      const text = make('p', '', t(`evpage.${key}`));
      text.setAttribute('role', 'status');
      note.append(text);
      if (state === 'error') note.append(button('v25-btn', 'evpage.retry', () => read()));
    }

    let collecting = false;
    function paintCollect() {
      collect.setAttribute('aria-disabled', collecting ? 'true' : 'false');
      label(collect, collecting ? 'evpage.collecting' : 'evpage.collect');
    }
    function collectNow() {
      if (collecting) return;
      collecting = true;
      paintCollect();
      ask('collectIncident').then(() => read().then(() => {
        const kept = closes().find((c) => c.kind === 'manual');
        if (kept) view.choose(kept.id);
        say(t('evpage.collect_ok'));
      }), () => say(t('evpage.collect_fail'), 'err')).finally(() => {
        collecting = false;
        paintCollect();
      });
    }

    /* ---------- the chosen close ---------- */

    let cardDrawn = '';
    let slot = null; // where the log or the list of the .zip opens
    let panel = null; // { type: 'log' | 'preview', id, reply, busy }
    const act = (name) => incident.querySelector(`[data-act="${name}"]`);

    function closePanel(focus) {
      if (!panel) return;
      const opener = act(panel.type === 'log' ? 'log' : 'export');
      panel = null;
      slot.replaceChildren();
      if (focus && opener) opener.focus();
      paintCard(); // what arrived while it was open
    }
    incident.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !panel) return;
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    });

    function drawPanel() {
      const log = panel.type === 'log';
      const box = make('div', 'evp-panel');
      box.setAttribute('data-v25-ev', panel.type);
      box.append(make('h4', 'evp-panel-title', t(log ? 'evpage.log_title' : 'evpage.preview_title')));
      const actions = make('div', 'evp-actions');
      let first = null;
      if (!panel.reply) {
        const wait = make('p', 'evp-dim', t(log ? 'evpage.log_reading' : 'evpage.preview_reading'));
        wait.setAttribute('role', 'status');
        box.append(wait);
      } else if (log) {
        const lines = panel.reply.lines || [];
        const text = make(lines.length ? 'pre' : 'p', lines.length ? 'evp-log' : 'evp-dim',
          lines.length ? lines.join('\n') : t('evpage.log_empty'));
        text.tabIndex = 0;
        box.append(text);
      } else {
        const files = make('ul', 'evp-files');
        for (const file of panel.reply.files || []) {
          const item = make('li');
          const size = isNumber(file.bytes) ? `${Math.max(1, Math.round(file.bytes / 1024))} KiB` : '—';
          item.append(make('strong', '', file.name), make('span', '', file.what), make('span', 'evp-size', size));
          files.append(item);
        }
        box.append(files);
        first = button('v25-btn sug', null, () => writeZip());
        first.textContent = t(panel.busy ? 'evpage.writing' : 'evpage.save');
        first.setAttribute('aria-disabled', panel.busy ? 'true' : 'false');
        actions.append(first);
      }
      const shut = button('v25-btn', null, () => closePanel(true));
      shut.textContent = t(log ? 'evpage.close' : 'evpage.cancel');
      actions.append(shut);
      box.append(actions);
      slot.replaceChildren(box);
      (first || shut).focus();
    }

    function openPanel(type) {
      const mine = { type, id: current().id, reply: null, busy: false };
      panel = mine;
      picked = mine.id; // a newer close does not take the card away while this is read
      drawPanel();
      ask(type === 'log' ? 'getIncidentLog' : 'previewIncidentExport', mine.id).then((reply) => {
        if (panel !== mine) return;
        mine.reply = reply;
        drawPanel();
      }, () => {
        if (panel !== mine) return;
        closePanel(true);
        say(t(type === 'log' ? 'evpage.log_fail' : 'evpage.preview_fail'), 'err');
      });
    }

    function writeZip() {
      const mine = panel;
      if (!mine || mine.busy) return;
      mine.busy = true;
      drawPanel();
      const done = (reply) => {
        mine.busy = false;
        if (reply && reply.ok) {
          if (panel === mine) closePanel(true);
          say(t('evpage.export_ok', { name: reply.path_name }));
          return;
        }
        if (panel === mine) drawPanel();
        // closing the save dialog is a choice, not a failure
        if (!reply || reply.code !== 'cancelled') say(t('evpage.export_fail'), 'err');
      };
      Promise.resolve(root.rog.exportIncident(mine.id)).then(done, () => done(null));
    }

    function graph(title, resource, values, max, unit, second) {
      const all = values.concat(second || []).filter(isNumber);
      const box = make('div', 'evp-graph');
      box.setAttribute('data-v25-ev', 'graph');
      box.setAttribute('role', 'img');
      box.setAttribute('aria-label', all.length
        ? t('evpage.g_range', { title, min: `${Math.round(Math.min(...all))} ${unit}`, max: `${Math.round(Math.max(...all))} ${unit}` })
        : `${title}: ${t('evpage.g_none')}`);
      const top = make('div', 'v25-gl');
      top.append(make('span', '', title), make('span', '', `${max} ${unit}`));
      const plot = make('div', 'evp-plot');
      plot.innerHTML = root.RogV25Graph.renderGraphSvg({
        resource, samples: values, max, height: 74, mini: true,
        ...(second ? { secondaryResource: 'gpu', secondarySamples: second } : {}),
      });
      const mark = make('span', 'evp-mark');
      mark.setAttribute('data-v25-ev', 'mark');
      plot.append(mark);
      if (!all.length) plot.append(make('span', 'evp-noread', t('evpage.g_none')));
      box.append(top, plot);
      return box;
    }

    function graphs(close, samples) {
      const series = (key) => onGrid(samples, key);
      const peak = (values) => Math.max(10, Math.ceil(Math.max(0, ...values.filter(isNumber)) / 10) * 10);
      const wrap = make('div', 'evp-graphs');
      const power = series('gpu_power');
      const ram = series('ram_gib');
      const vram = series('vram_gib');
      wrap.append(
        graph(t('evpage.g_cpu'), 'tmp', series('cpu_temp'), 100, '°C'),
        graph(t('evpage.g_gpu'), 'gpu', series('gpu_temp'), 100, '°C'),
        graph(t('evpage.g_power'), 'gpu', power, Math.max(isNumber(gpuMax) ? Math.round(gpuMax) : 0, peak(power)), 'W'),
        // a power-off the closes do not list only has the share of memory in use
        close.local
          ? graph(t('evpage.g_ram'), 'mem', series('ram_pct'), 100, '%')
          : graph(t('evpage.g_mem'), 'mem', ram, isNumber(ramTotal) ? Math.round(ramTotal) : peak(ram.concat(vram)), 'GiB', vram),
      );
      return wrap;
    }

    function headings(close, samples) {
      const time = clock(close.ts, true) + (daysAgo(close.ts) ? ` · ${dayName(close.ts)}` : '');
      const kind = { app_crash: 'crash', shutdown: 'off', manual: 'kept' }[close.kind];
      const span = Math.round(-Math.min(0, ...samples.map((s) => s.t).filter(isNumber)));
      let spanText = t('evpage.span_full');
      if (span < 270) spanText = span >= 60 ? t('evpage.span_min', { n: Math.round(span / 60) }) : t('evpage.span_s', { n: span });
      const box = make('div', 'evp-titles');
      box.append(make('h3', 'v25-ch', t(`evpage.head_${kind}`, { program: close.program || t('evpage.a_program'), time })),
        make('p', 'evp-dim', samples.length ? t(`evpage.sub_${kind}`, { span: spanText }) : t('evpage.no_samples')));
      return box;
    }

    function paintCard() {
      const close = current();
      if (panel && close && panel.id === close.id) return; // the log being read stays; closing it draws the card
      incident.hidden = !close;
      const sig = close ? JSON.stringify([close, lang(), ramTotal, gpuMax]) : '';
      if (sig === cardDrawn) return; // the same close: the log stays open and the focus where it is
      const focused = incident.contains(doc.activeElement) && doc.activeElement.getAttribute('data-act');
      cardDrawn = sig;
      panel = null;
      incident.replaceChildren();
      if (!close) return;
      const samples = Array.isArray(close.samples) ? close.samples : [];
      const top = make('div', 'evp-head');
      const actions = make('div', 'evp-actions');
      if (!close.local && can('getIncidentLog')) {
        const log = button('v25-btn', 'evpage.view_log', () => openPanel('log'));
        log.setAttribute('data-act', 'log');
        actions.append(log);
      }
      const zips = !close.local && can('previewIncidentExport') && can('exportIncident');
      if (zips) {
        const zip = button('v25-btn sug', 'evpage.export_zip', () => openPanel('preview'));
        zip.setAttribute('data-act', 'export');
        actions.append(zip);
      }
      top.append(headings(close, samples), actions);
      incident.append(top);
      if (close.kind === 'shutdown') {
        const said = shutdownOf(close);
        incident.append(make('p', 'evp-cause', said.cause), make('p', 'evp-advice', said.advice));
      }
      if (samples.length) incident.append(graphs(close, samples));
      slot = make('div', 'evp-slot');
      incident.append(slot);
      if (zips) incident.append(make('p', 'evp-dim', t('evpage.zip_note')));
      if (focused && act(focused)) act(focused).focus();
    }

    /* ---------- saved closes ---------- */

    let savedDrawn = '';
    function paintSaved() {
      const rows = closes();
      saved.hidden = !rows.length && state !== 'ok';
      const sig = JSON.stringify([rows.map((c) => [c.id, c.ts, c.saved]), lang(), rows.map((c) => daysAgo(c.ts))]);
      if (sig === savedDrawn) return;
      savedDrawn = sig;
      saved.replaceChildren(make('h3', 'v25-ch', t('evpage.saved_title')));
      if (!rows.length) {
        saved.append(make('p', 'evp-dim', t('evpage.saved_none')));
        return;
      }
      const table = make('table');
      const header = make('tr');
      for (const column of ['program', 'when', 'reason', 'package']) {
        const th = make('th', '', t(`evpage.col_${column}`));
        th.setAttribute('scope', 'col');
        header.append(th);
      }
      const thead = make('thead');
      thead.append(header);
      const body = make('tbody');
      for (const close of rows) {
        let name = close.program || t('evpage.a_program');
        let why = close.reason_text || t('evpage.why_unknown');
        if (close.kind === 'shutdown') [name, why] = [t('evpage.off_name'), t('evpage.why_off')];
        if (close.kind === 'manual') [name, why] = [t('evpage.kept_name'), t('evpage.why_kept')];
        const tr = make('tr');
        for (const text of [name, `${dayName(close.ts)} ${clock(close.ts)}`, why, t(close.saved ? 'evpage.pkg_saved' : 'evpage.pkg_none')]) {
          tr.append(make('td', '', text));
        }
        body.append(tr);
      }
      table.append(thead, body);
      const scroll = make('div', 'evp-scroll');
      scroll.append(table);
      saved.append(scroll);
    }

    function paintTabs() {
      tabs.setAttribute('aria-label', t('v25.page.ev'));
      for (const tab of tabs.children) {
        const on = tab.getAttribute('data-tab') === view.tab;
        tab.classList.toggle('on', on);
        tab.setAttribute('aria-pressed', on ? 'true' : 'false');
        label(tab, `evpage.tab_${tab.getAttribute('data-tab')}`);
      }
    }

    function paint() {
      paintNote();
      paintCard();
      paintSaved();
      redraw();
    }

    paintTabs();
    paintCollect();
    paint();

    return {
      enter: () => { read(); },
      // null = the readings are lost; the list keeps what it had
      update(snapshot) {
        lost = snapshot === null;
        paintStale();
        if (!snapshot) return;
        if (!waiting.isConnected) root.clearTimeout(timer);
        retry.hidden = true;
        ramTotal = snapshot.sys && snapshot.sys.ram_total_gb;
        gpuMax = snapshot.gpu && snapshot.gpu.active && snapshot.gpu.active.power_limit_w;
        const shutdown = snapshot.last_shutdown || null;
        const forced = shutdown && shutdown.state === 'forced' ? shutdown : null;
        shutdownNote.update({ last_shutdown: forced ? null : shutdown });
        if ((forced && forced.id) === (report && report.id)) {
          paintCard();
          if (state === 'ok' && Date.now() - readAt >= REREAD_MS) read();
          return;
        }
        report = forced;
        if (state === 'ok') read(); // found after the list was read: the list may hold it by now
        paint();
      },
      refreshLabels() {
        page.refreshLabels();
        paintStale();
        paintTabs();
        paintCollect();
        closePanel();
        paint();
      },
      destroy() {
        root.clearTimeout(timer);
        shutdownNote.destroy();
      },
    };
  }

  const api = { createEventsPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageEvents = api;
})(typeof window !== 'undefined' ? window : null);
