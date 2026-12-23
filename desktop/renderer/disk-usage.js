/* Disk space usage (WizTree-style view), read-only.
 * A page of the layout, also opened from the Disks panel. The scan starts ONLY when the button is pressed and a
 * folder is chosen (default: home); it runs in a separate process (main → rog_monitor.disk_usage),
 * so the telemetry stream does not wait. Drawn inside its page; the mounted disks are
 * one click away (secondary disks included). "Squarified" map (rectangles, square corners,
 * 1 px gaps, folders in neutral fills by depth, files coloured by type), click/Enter to go in, breadcrumbs to
 * go up, a list of the largest files in the current folder and totals by extension,
 * both 10 at a time, each row with a bar. Each block says whether it is the user's or the system's; a second view
 * groups the space by file type. A file or folder of the user's can be moved to the trash after
 * a confirmation (never a permanent delete; rog_monitor.disk_trash checks every rule again).
 * Pure functions (squarify, layoutTreemap, fmtBytes, …) exported for node:test. */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    open: ['USO DE ESPACIO', 'SPACE USAGE', 'ESPACE UTILISÉ', 'USO SPAZIO', 'USO DE ESPAÇO', '空间占用', '容量の内訳', '공간 사용량'],
    intro: ["Elige una carpeta o un disco para ver qué ocupa más espacio. Nada se borra para siempre: solo va a la papelera lo que tú confirmes.", "Choose a folder or a disk to see what takes the most space. Nothing is deleted for good: only what you confirm goes to the trash.", "Choisissez un dossier ou un disque pour voir ce qui occupe le plus d’espace. Rien n’est supprimé définitivement\u00a0: seul ce que vous confirmez va à la corbeille.", "Scegli una cartella o un disco per vedere cosa occupa più spazio. Nulla viene eliminato per sempre: va nel cestino solo ciò che confermi.", "Escolha uma pasta ou um disco para ver o que ocupa mais espaço. Nada é apagado para sempre: só vai para o lixo o que confirmar.", "选择文件夹或磁盘，查看占用空间最多的内容。不会永久删除任何内容：只有你确认的项目才会移到回收站。", "フォルダーかディスクを選ぶと、容量を多く使っているものがわかります。完全に削除されるものはなく、確認したものだけがゴミ箱へ移動します。", "폴더나 디스크를 선택하면 공간을 가장 많이 차지하는 항목을 볼 수 있습니다. 영구 삭제되는 것은 없으며, 확인한 항목만 휴지통으로 이동합니다."],
    scope: ["El análisis se queda en el disco elegido y no sigue enlaces.", "The scan stays on the disk you choose and does not follow links.", "L’analyse reste sur le disque choisi et ne suit pas les liens.", "L’analisi resta sul disco scelto e non segue i collegamenti.", "A análise fica no disco escolhido e não segue ligações.", "扫描只在所选磁盘内进行，不跟随链接。", "スキャンは選んだディスク内だけを対象にし、リンクはたどりません。", "분석은 선택한 디스크 안에서만 하며 링크를 따라가지 않습니다."],
    pick: ['Elegir carpeta y analizar…', 'Choose folder and scan…', 'Choisir un dossier et analyser…', 'Scegli cartella e analizza…', 'Escolher pasta e analisar…', '选择文件夹并扫描…', 'フォルダーを選んでスキャン…', '폴더 선택 후 분석…'],
    disks: ['Discos:', 'Disks:', 'Disques :', 'Dischi:', 'Discos:', '磁盘：', 'ディスク：', '디스크:'],
    scan_disk: ['Analizar todo el disco montado en {mount} ({used} de {total})', 'Scan the whole disk mounted at {mount} ({used} of {total})', 'Analyser tout le disque monté sur {mount} ({used} sur {total})', 'Analizza tutto il disco montato su {mount} ({used} di {total})', 'Analisar todo o disco montado em {mount} ({used} de {total})', '扫描挂载在 {mount} 的整个磁盘（已用 {used}，共 {total}）', '{mount} にマウントされたディスク全体をスキャン（{used} / {total}）', '{mount}에 마운트된 디스크 전체 분석 ({used} / {total})'],
    again: ['Analizar otra carpeta…', 'Scan another folder…', 'Analyser un autre dossier…', 'Analizza un’altra cartella…', 'Analisar outra pasta…', '扫描其他文件夹…', '別のフォルダーをスキャン…', '다른 폴더 분석…'],
    scanning: ['Analizando {path}…', 'Scanning {path}…', 'Analyse de {path}…', 'Analisi di {path}…', 'A analisar {path}…', '正在扫描 {path}…', '{path} をスキャン中…', '{path} 분석 중…'],
    progress: ['{entries} entradas · {size} · {secs} s', '{entries} entries · {size} · {secs} s', '{entries} entrées · {size} · {secs} s', '{entries} voci · {size} · {secs} s', '{entries} entradas · {size} · {secs} s', '{entries} 个条目 · {size} · {secs} 秒', '{entries} 項目 · {size} · {secs} 秒', '항목 {entries}개 · {size} · {secs}초'],
    retry: ["Reintentar", "Try again", "Réessayer", "Riprova", "Tentar novamente", "重试", "再試行", "다시 시도"],
    starting: ["Preparando el análisis de {path}…", "Starting to scan {path}…", "Démarrage de l’analyse de {path}…", "Avvio dell’analisi di {path}…", "A iniciar a análise de {path}…", "正在准备扫描 {path}…", "{path} のスキャンを準備中…", "{path} 분석을 준비하는 중…"],
    err_silent: ["El análisis no ha empezado en 10 segundos. No se ha cambiado nada. Inténtalo de nuevo.", "The scan did not start in 10 seconds. Nothing was changed. Try again.", "L’analyse n’a pas démarré en 10 secondes. Rien n’a été modifié. Réessayez.", "L’analisi non è partita entro 10 secondi. Non è cambiato nulla. Riprova.", "A análise não começou em 10 segundos. Nada foi alterado. Tente novamente.", "扫描在 10 秒内没有开始。未做任何更改。请重试。", "10 秒経ってもスキャンが始まりません。何も変更していません。もう一度お試しください。", "10초 안에 분석이 시작되지 않았습니다. 바뀐 것은 없습니다. 다시 시도하세요."],
    trash_mixed: ["Una parte es del sistema o de otro usuario: no se mueve desde aquí.", "Part of it belongs to the system or another user, so it is not moved from here.", "Une partie appartient au système ou à un autre utilisateur : il n’est pas déplacé d’ici.", "Una parte appartiene al sistema o a un altro utente: non si sposta da qui.", "Uma parte pertence ao sistema ou a outro utilizador: não é movido daqui.", "其中一部分属于系统或其他用户，因此不能从这里移动。", "一部がシステムまたは他のユーザーのものなので、ここからは移動しません。", "일부가 시스템 또는 다른 사용자의 것이라 여기서는 옮기지 않습니다."],
    trash_unknown: ["No se sabe de quién es: no se mueve desde aquí.", "It is not known whose it is, so it is not moved from here.", "On ne sait pas à qui il appartient : il n’est pas déplacé d’ici.", "Non si sa di chi sia: non si sposta da qui.", "Não se sabe a quem pertence: não é movido daqui.", "无法确认归属，因此不能从这里移动。", "持ち主がわからないため、ここからは移動しません。", "누구의 것인지 알 수 없어 여기서는 옮기지 않습니다."],
    cancel: ['Cancelar', 'Cancel', 'Annuler', 'Annulla', 'Cancelar', '取消', 'キャンセル', '취소'],
    cancelled: ['Análisis cancelado.', 'Scan cancelled.', 'Analyse annulée.', 'Analisi annullata.', 'Análise cancelada.', '扫描已取消。', 'スキャンをキャンセルしました。', '분석이 취소되었습니다.'],
    summary: ['{size} en {files} archivos y {dirs} carpetas · {secs} s', '{size} in {files} files and {dirs} folders · {secs} s', '{size} dans {files} fichiers et {dirs} dossiers · {secs} s', '{size} in {files} file e {dirs} cartelle · {secs} s', '{size} em {files} ficheiros e {dirs} pastas · {secs} s', '{size}，{files} 个文件，{dirs} 个文件夹 · {secs} 秒', '{size}（ファイル {files} 個、フォルダー {dirs} 個）· {secs} 秒', '{size} · 파일 {files}개, 폴더 {dirs}개 · {secs}초'],
    partial_time: ['Resultado parcial: se alcanzó el límite de tiempo.', 'Partial result: the time limit was reached.', 'Résultat partiel : limite de temps atteinte.', 'Risultato parziale: raggiunto il limite di tempo.', 'Resultado parcial: atingido o limite de tempo.', '部分结果：已达到时间上限。', '部分的な結果：時間の上限に達しました。', '부분 결과: 시간 제한에 도달했습니다.'],
    partial_entries: ['Resultado parcial: se alcanzó el límite de entradas.', 'Partial result: the entry limit was reached.', 'Résultat partiel : limite d’entrées atteinte.', 'Risultato parziale: raggiunto il limite di voci.', 'Resultado parcial: atingido o limite de entradas.', '部分结果：已达到条目上限。', '部分的な結果：項目数の上限に達しました。', '부분 결과: 항목 수 제한에 도달했습니다.'],
    partial_cancelled: ['Resultado parcial: análisis cancelado.', 'Partial result: scan cancelled.', 'Résultat partiel : analyse annulée.', 'Risultato parziale: analisi annullata.', 'Resultado parcial: análise cancelada.', '部分结果：扫描已取消。', '部分的な結果：スキャンをキャンセルしました。', '부분 결과: 분석이 취소되었습니다.'],
    errors: ['{n} elementos no se pudieron leer (permisos u otros errores) y no se cuentan.', '{n} items could not be read (permissions or other errors) and are not counted.', '{n} éléments n’ont pas pu être lus (permissions ou autres erreurs) et ne sont pas comptés.', '{n} elementi non leggibili (permessi o altri errori), non conteggiati.', '{n} itens não puderam ser lidos (permissões ou outros erros) e não são contados.', '{n} 个项目无法读取（权限或其他错误），未计入。', '{n} 個の項目を読み取れませんでした（権限などのエラー）。集計に含まれません。', '{n}개 항목을 읽을 수 없어(권한 또는 기타 오류) 집계에서 제외했습니다.'],
    mounts: ['{n} puntos de montaje de otro sistema de archivos omitidos.', '{n} mount points of another filesystem skipped.', '{n} points de montage d’un autre système de fichiers ignorés.', '{n} punti di mount di un altro file system saltati.', '{n} pontos de montagem de outro sistema de ficheiros ignorados.', '已跳过 {n} 个其他文件系统的挂载点。', '別のファイルシステムのマウントポイント {n} 個を除外しました。', '다른 파일 시스템의 마운트 지점 {n}개를 건너뛰었습니다.'],
    other: ['Otros ({n} elementos)', 'Other ({n} items)', 'Autres ({n} éléments)', 'Altro ({n} elementi)', 'Outros ({n} itens)', '其他（{n} 项）', 'その他（{n} 項目）', '기타 ({n}개 항목)'],
    not_detailed: ['Sin detalle (límite de profundidad o de tamaño del resultado)', 'Not detailed (depth or result-size limit)', 'Non détaillé (limite de profondeur ou de taille du résultat)', 'Non dettagliato (limite di profondità o di dimensione)', 'Sem detalhe (limite de profundidade ou de tamanho do resultado)', '未细分（深度或结果大小上限）', '詳細なし（深さまたは結果サイズの上限）', '세부 정보 없음(깊이 또는 결과 크기 제한)'],
    files_here: ['Archivos más grandes aquí', 'Largest files here', 'Plus gros fichiers ici', 'File più grandi qui', 'Maiores ficheiros aqui', '此处最大的文件', 'ここで最も大きいファイル', '여기서 가장 큰 파일'],
    none_here: ['Ninguno de los 50 archivos más grandes está en esta carpeta.', 'None of the 50 largest files is in this folder.', 'Aucun des 50 plus gros fichiers n’est dans ce dossier.', 'Nessuno dei 50 file più grandi è in questa cartella.', 'Nenhum dos 50 maiores ficheiros está nesta pasta.', '最大的 50 个文件都不在此文件夹中。', '最大の 50 ファイルはこのフォルダーにはありません。', '가장 큰 파일 50개 중 이 폴더에 있는 파일은 없습니다.'],
    by_ext: ['Por extensión', 'By extension', 'Par extension', 'Per estensione', 'Por extensão', '按扩展名', '拡張子別', '확장자별'],
    no_ext: ['(sin extensión)', '(no extension)', '(sans extension)', '(senza estensione)', '(sem extensão)', '（无扩展名）', '（拡張子なし）', '(확장자 없음)'],
    ext_other: ['otras {n} extensiones', '{n} other extensions', '{n} autres extensions', 'altre {n} estensioni', 'outras {n} extensões', '其他 {n} 种扩展名', 'その他の拡張子 {n} 種類', '기타 확장자 {n}개'],
    count: ['{n} archivos', '{n} files', '{n} fichiers', '{n} file', '{n} ficheiros', '{n} 个文件', '{n} ファイル', '파일 {n}개'],
    more: ['Mostrar {n} más', 'Show {n} more', 'Afficher {n} de plus', 'Mostra altri {n}', 'Mostrar mais {n}', '再显示 {n} 项', 'さらに {n} 件表示', '{n}개 더 보기'],
    path: ['Ruta', 'Path', 'Chemin', 'Percorso', 'Caminho', '路径', 'パス', '경로'],
    up: ['Subir un nivel', 'Up one level', 'Remonter d’un niveau', 'Su di un livello', 'Subir um nível', '返回上一级', '1 つ上へ', '한 단계 위로'],
    map_label: ['Mapa de espacio de {path}', 'Space map of {path}', 'Carte de l’espace de {path}', 'Mappa dello spazio di {path}', 'Mapa de espaço de {path}', '{path} 的空间图', '{path} の容量マップ', '{path}의 공간 지도'],
    hint: ['Clic o Enter en una carpeta para entrar; Retroceso o las migas para subir.', 'Click or press Enter on a folder to open it; Backspace or the breadcrumb goes up.', 'Clic ou Entrée sur un dossier pour l’ouvrir ; Retour arrière ou le fil d’Ariane pour remonter.', 'Clic o Invio su una cartella per aprirla; Backspace o il percorso per risalire.', 'Clique ou Enter numa pasta para entrar; Retrocesso ou o caminho para subir.', '点击文件夹或按 Enter 进入；按 Backspace 或使用路径返回。', 'フォルダーをクリックまたは Enter で開きます。Backspace またはパスで戻ります。', '폴더를 클릭하거나 Enter로 열고, Backspace 또는 경로로 위로 이동합니다.'],
    empty: ['Esta carpeta está vacía.', 'This folder is empty.', 'Ce dossier est vide.', 'Questa cartella è vuota.', 'Esta pasta está vazia.', '此文件夹为空。', 'このフォルダーは空です。', '이 폴더는 비어 있습니다.'],
    err_generic: ['No se pudo analizar la carpeta. Elige otra carpeta o inténtalo de nuevo.', 'The folder could not be scanned. Choose another folder or try again.', 'Impossible d’analyser le dossier. Choisissez un autre dossier ou réessayez.', 'Impossibile analizzare la cartella. Scegli un’altra cartella o riprova.', 'Não foi possível analisar a pasta. Escolha outra pasta ou tente novamente.', '无法扫描该文件夹。请选择其他文件夹或重试。', 'フォルダーをスキャンできませんでした。別のフォルダーを選ぶか、もう一度お試しください。', '폴더를 분석할 수 없습니다. 다른 폴더를 선택하거나 다시 시도하세요.'],
    err_busy: ['Ya hay un análisis en curso. Inténtalo de nuevo en unos segundos.', 'A scan is already running. Try again in a few seconds.', 'Une analyse est déjà en cours. Réessayez dans quelques secondes.', 'Un’analisi è già in corso. Riprova tra qualche secondo.', 'Já há uma análise em curso. Tente novamente daqui a alguns segundos.', '已有扫描正在进行。请几秒后重试。', 'すでにスキャン中です。数秒後にもう一度お試しください。', '이미 분석이 진행 중입니다. 잠시 후 다시 시도하세요.'],
    err_path: ['La ruta no es una carpeta absoluta válida. Elige otra carpeta.', 'The path is not a valid absolute folder. Choose another folder.', 'Le chemin n’est pas un dossier absolu valide. Choisissez un autre dossier.', 'Il percorso non è una cartella assoluta valida. Scegli un’altra cartella.', 'O caminho não é uma pasta absoluta válida. Escolha outra pasta.', '该路径不是有效的绝对文件夹路径。请选择其他文件夹。', 'パスが有効な絶対フォルダーではありません。別のフォルダーを選んでください。', '경로가 올바른 절대 폴더가 아닙니다. 다른 폴더를 선택하세요.'],
    err_missing: ['La carpeta no existe o no se puede leer. Elige otra carpeta.', 'The folder does not exist or cannot be read. Choose another folder.', 'Le dossier n’existe pas ou est illisible. Choisissez un autre dossier.', 'La cartella non esiste o non è leggibile. Scegli un’altra cartella.', 'A pasta não existe ou não pode ser lida. Escolha outra pasta.', '文件夹不存在或无法读取。请选择其他文件夹。', 'フォルダーが存在しないか、読み取れません。別のフォルダーを選んでください。', '폴더가 없거나 읽을 수 없습니다. 다른 폴더를 선택하세요.'],
    err_not_directory: ['La ruta elegida no es una carpeta. Elige otra carpeta.', 'The chosen path is not a folder. Choose another folder.', 'Le chemin choisi n’est pas un dossier. Choisissez un autre dossier.', 'Il percorso scelto non è una cartella. Scegli un’altra cartella.', 'O caminho escolhido não é uma pasta. Escolha outra pasta.', '所选路径不是文件夹。请选择其他文件夹。', '選んだパスはフォルダーではありません。別のフォルダーを選んでください。', '선택한 경로가 폴더가 아닙니다. 다른 폴더를 선택하세요.'],
    err_virtual_fs: ["Esa carpeta contiene información del sistema, no archivos: no se analiza. Elige otra carpeta.", "That folder holds system information, not files, so it is not scanned. Choose another folder.", "Ce dossier contient des informations système, pas des fichiers : il n’est pas analysé. Choisissez un autre dossier.", "Quella cartella contiene informazioni di sistema, non file: non viene analizzata. Scegli un’altra cartella.", "Essa pasta contém informações do sistema, não ficheiros: não é analisada. Escolha outra pasta.", "该文件夹包含的是系统信息而不是文件，因此不扫描。请选择其他文件夹。", "そのフォルダーはファイルではなくシステム情報なので、スキャンしません。別のフォルダーを選んでください。", "그 폴더는 파일이 아니라 시스템 정보를 담고 있어 분석하지 않습니다. 다른 폴더를 선택하세요."],
    err_unavailable: ['Esta función no está disponible en esta versión de la app. Actualiza la app para usarla.', 'This feature is not available in this version of the app. Update the app to use it.', 'Cette fonction n’est pas disponible dans cette version de l’app. Mettez l’app à jour pour l’utiliser.', 'Questa funzione non è disponibile in questa versione dell’app. Aggiorna l’app per usarla.', 'Esta função não está disponível nesta versão da app. Atualize a app para usar.', '此版本的应用不提供该功能。请更新应用后使用。', 'このバージョンのアプリではこの機能を利用できません。アプリを更新してご利用ください。', '이 버전의 앱에서는 이 기능을 사용할 수 없습니다. 사용하려면 앱을 업데이트하세요.'],
    owner_summary: ['Tuyo: {mine} · Sistema y otros usuarios: {sys}', 'Yours: {mine} · System and other users: {sys}', 'À vous : {mine} · Système et autres utilisateurs : {sys}', 'Tuoi: {mine} · Sistema e altri utenti: {sys}', 'Seus: {mine} · Sistema e outros utilizadores: {sys}', '你的：{mine} · 系统和其他用户：{sys}', 'あなたのもの：{mine} · システムと他のユーザー：{sys}', '내 파일: {mine} · 시스템 및 다른 사용자: {sys}'],
    legend_mine: ['Tuyo', 'Yours', 'À vous', 'Tuo', 'Seu', '你的', 'あなたのもの', '내 파일'],
    legend_sys: ['Sistema u otro usuario', 'System or another user', 'Système ou autre utilisateur', 'Sistema o altro utente', 'Sistema ou outro utilizador', '系统或其他用户', 'システムまたは他のユーザー', '시스템 또는 다른 사용자'],
    owner_mine: ['tuyo', 'yours', 'à vous', 'tuo', 'seu', '你的', 'あなたのもの', '내 파일'],
    owner_sys: ['del sistema u otro usuario', 'system or another user', 'système ou autre utilisateur', 'del sistema o di un altro utente', 'do sistema ou de outro utilizador', '系统或其他用户', 'システムまたは他のユーザー', '시스템 또는 다른 사용자'],
    owner_mixed: ['mezcla de tuyo y del sistema', 'a mix of yours and system', 'mélange de vos fichiers et du système', 'misto tuoi e di sistema', 'mistura de seus e do sistema', '你的和系统的混合', 'あなたのものとシステムの混在', '내 파일과 시스템 파일 혼합'],
    view_folders: ['Carpetas', 'Folders', 'Dossiers', 'Cartelle', 'Pastas', '文件夹', 'フォルダー', '폴더'],
    view_types: ['Tipos de archivo', 'File types', 'Types de fichiers', 'Tipi di file', 'Tipos de ficheiro', '文件类型', 'ファイルの種類', '파일 형식'],
    view_label: ['Ver por', 'View by', 'Afficher par', 'Vista per', 'Ver por', '查看方式', '表示', '보기 기준'],
    types_hint: ['Cada bloque es un tipo de archivo y, dentro, sus extensiones. Cuenta todo lo analizado.', 'Each block is a file type with its extensions inside. It counts everything scanned.', 'Chaque bloc est un type de fichier avec ses extensions. Tout ce qui a été analysé est compté.', 'Ogni blocco è un tipo di file con le sue estensioni. Conta tutto ciò che è stato analizzato.', 'Cada bloco é um tipo de ficheiro com as suas extensões. Conta tudo o que foi analisado.', '每个方块是一种文件类型，里面是它的扩展名。统计所有已扫描内容。', '各ブロックはファイルの種類で、中に拡張子が入っています。スキャンしたすべてを数えます。', '각 블록은 파일 형식이며 안에 확장자가 있습니다. 분석한 모든 항목을 셉니다.'],
    by_type: ['Por tipo', 'By type', 'Par type', 'Per tipo', 'Por tipo', '按类型', '種類別', '형식별'],
    cat_video: ['Vídeo', 'Video', 'Vidéo', 'Video', 'Vídeo', '视频', '動画', '동영상'],
    cat_image: ['Imágenes', 'Images', 'Images', 'Immagini', 'Imagens', '图片', '画像', '이미지'],
    cat_audio: ['Audio', 'Audio', 'Audio', 'Audio', 'Áudio', '音频', 'オーディオ', '오디오'],
    cat_document: ['Documentos', 'Documents', 'Documents', 'Documenti', 'Documentos', '文档', '文書', '문서'],
    cat_archive: ['Comprimidos', 'Archives', 'Archives', 'Archivi', 'Arquivos compactados', '压缩包', '圧縮ファイル', '압축 파일'],
    cat_disk: ['Imágenes de disco y VM', 'Disk images and VMs', 'Images disque et VM', 'Immagini disco e VM', 'Imagens de disco e VM', '磁盘映像和虚拟机', 'ディスクイメージと VM', '디스크 이미지 및 VM'],
    cat_code: ['Código y datos', 'Code and data', 'Code et données', 'Codice e dati', 'Código e dados', '代码和数据', 'コードとデータ', '코드 및 데이터'],
    cat_program: ['Programas y librerías', 'Programs and libraries', 'Programmes et bibliothèques', 'Programmi e librerie', 'Programas e bibliotecas', '程序和库', 'プログラムとライブラリ', '프로그램 및 라이브러리'],
    cat_other: ['Otros', 'Other', 'Autres', 'Altro', 'Outros', '其他', 'その他', '기타'],
    info_hint: ['Pasa el cursor o el foco por un bloque para ver su ruta y tamaño. Clic en un archivo para elegirlo.', 'Hover or focus a block to see its path and size. Click a file to select it.', 'Survolez ou ciblez un bloc pour voir son chemin et sa taille. Cliquez sur un fichier pour le choisir.', 'Passa sopra o metti a fuoco un blocco per vederne percorso e dimensione. Clic su un file per sceglierlo.', 'Passe o cursor ou o foco por um bloco para ver o caminho e o tamanho. Clique num ficheiro para o escolher.', '将鼠标悬停或聚焦到方块上可查看路径和大小。点击文件可选中它。', 'ブロックにカーソルやフォーカスを合わせるとパスとサイズが表示されます。ファイルをクリックすると選択できます。', '블록에 커서나 포커스를 두면 경로와 크기가 보입니다. 파일을 클릭하면 선택됩니다.'],
    info_line: ['{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}', '{size} · {pct} % · {owner}'],
    reveal: ['Mostrar en la carpeta', 'Show in folder', 'Afficher dans le dossier', 'Mostra nella cartella', 'Mostrar na pasta', '在文件夹中显示', 'フォルダーで表示', '폴더에서 보기'],
    err_reveal_missing: ['Ya no está ahí. Vuelve a analizar la carpeta.', 'It is no longer there. Scan the folder again.', 'Il n’est plus là. Analysez à nouveau le dossier.', 'Non c’è più. Analizza di nuovo la cartella.', 'Já não está lá. Analise a pasta de novo.', '它已不在那里。请重新扫描文件夹。', 'もうそこにありません。フォルダーを再スキャンしてください。', '더 이상 그 자리에 없습니다. 폴더를 다시 분석하세요.'],
    err_reveal: ['No se pudo abrir el administrador de archivos. Ábrela desde tu administrador de archivos.', 'The file manager could not be opened. Open it from your file manager.', 'Impossible d’ouvrir le gestionnaire de fichiers. Ouvrez-le depuis votre gestionnaire de fichiers.', 'Impossibile aprire il gestore file. Aprilo dal tuo gestore file.', 'Não foi possível abrir o gestor de ficheiros. Abra-o no seu gestor de ficheiros.', '无法打开文件管理器。请从文件管理器中打开。', 'ファイルマネージャーを開けませんでした。ファイルマネージャーから開いてください。', '파일 관리자를 열 수 없습니다. 파일 관리자에서 여세요.'],
    trash_file: ['Mover a la papelera…', 'Move to trash…', 'Mettre à la corbeille…', 'Sposta nel cestino…', 'Mover para o lixo…', '移到回收站…', 'ゴミ箱へ移動…', '휴지통으로 이동…'],
    trash_folder: ['Mover esta carpeta a la papelera…', 'Move this folder to trash…', 'Mettre ce dossier à la corbeille…', 'Sposta questa cartella nel cestino…', 'Mover esta pasta para o lixo…', '将此文件夹移到回收站…', 'このフォルダーをゴミ箱へ移動…', '이 폴더를 휴지통으로 이동…'],
    trash_not_mine: ['Es del sistema o de otro usuario: no se mueve desde aquí.', 'It belongs to the system or another user, so it is not moved from here.', 'Il appartient au système ou à un autre utilisateur : il n’est pas déplacé d’ici.', 'Appartiene al sistema o a un altro utente: non si sposta da qui.', 'Pertence ao sistema ou a outro utilizador: não é movido daqui.', '它属于系统或其他用户，不能从这里移动。', 'システムまたは他のユーザーのものなので、ここからは移動しません。', '시스템 또는 다른 사용자의 항목이라 여기서 옮기지 않습니다.'],
    confirm_title: ['¿Mover a la papelera?', 'Move to trash?', 'Mettre à la corbeille ?', 'Spostare nel cestino?', 'Mover para o lixo?', '移到回收站？', 'ゴミ箱へ移動しますか？', '휴지통으로 이동할까요?'],
    confirm_body: ['Podrás recuperarlo desde la papelera de tu sistema. No se borra para siempre.', 'You can restore it from your system’s trash. Nothing is deleted for good.', 'Vous pourrez le restaurer depuis la corbeille du système. Rien n’est supprimé définitivement.', 'Potrai recuperarlo dal cestino del sistema. Niente viene eliminato per sempre.', 'Pode recuperá-lo a partir do lixo do sistema. Nada é apagado para sempre.', '你可以从系统回收站中恢复它。不会被永久删除。', 'システムのゴミ箱から元に戻せます。完全には削除されません。', '시스템 휴지통에서 되돌릴 수 있습니다. 영구 삭제되지 않습니다.'],
    confirm_yes: ['Mover a la papelera', 'Move to trash', 'Mettre à la corbeille', 'Sposta nel cestino', 'Mover para o lixo', '移到回收站', 'ゴミ箱へ移動', '휴지통으로 이동'],
    trashing: ['Moviendo a la papelera…', 'Moving to trash…', 'Déplacement vers la corbeille…', 'Spostamento nel cestino…', 'A mover para o lixo…', '正在移到回收站…', 'ゴミ箱へ移動中…', '휴지통으로 이동 중…'],
    trashed: ['«{name}» está en la papelera ({size} liberados al vaciarla).', '“{name}” is in the trash ({size} freed when you empty it).', '« {name} » est dans la corbeille ({size} libérés en la vidant).', '«{name}» è nel cestino ({size} liberati svuotandolo).', '«{name}» está no lixo ({size} libertados ao esvaziá-lo).', '“{name}”已在回收站（清空后释放 {size}）。', '「{name}」をゴミ箱へ移動しました（空にすると {size} 空きます）。', '“{name}”을(를) 휴지통으로 옮겼습니다(비우면 {size} 확보).'],
    err_trash_not_mine: ['No se movió: es del sistema o de otro usuario. Elige algo tuyo.', 'Not moved: it belongs to the system or another user. Choose something of yours.', 'Non déplacé : il appartient au système ou à un autre utilisateur. Choisissez un élément à vous.', 'Non spostato: appartiene al sistema o a un altro utente. Scegli qualcosa di tuo.', 'Não movido: pertence ao sistema ou a outro utilizador. Escolha algo seu.', '未移动：它属于系统或其他用户。请选择属于你的项目。', '移動しませんでした：システムまたは他のユーザーのものです。自分の項目を選んでください。', '옮기지 않았습니다: 시스템 또는 다른 사용자의 항목입니다. 내 항목을 선택하세요.'],
    err_trash_protected: ['No se movió: es una carpeta del sistema o tu carpeta personal. Elige otra cosa.', 'Not moved: it is a system folder or your home folder. Choose something else.', 'Non déplacé : c’est un dossier système ou votre dossier personnel. Choisissez autre chose.', 'Non spostato: è una cartella di sistema o la tua cartella home. Scegli qualcos’altro.', 'Não movido: é uma pasta do sistema ou a sua pasta pessoal. Escolha outra coisa.', '未移动：这是系统文件夹或你的主文件夹。请选择其他项目。', '移動しませんでした：システムフォルダーまたはホームフォルダーです。別の項目を選んでください。', '옮기지 않았습니다: 시스템 폴더 또는 홈 폴더입니다. 다른 항목을 선택하세요.'],
    err_trash_no_trash: ['No se movió: ese disco no tiene papelera, y desde aquí nunca se borra para siempre. Si quieres quitarlo, usa tu administrador de archivos.', 'Not moved: that drive has no trash, and nothing is ever deleted for good from here. To remove it, use your file manager.', 'Non déplacé : ce disque n’a pas de corbeille, et rien n’est jamais supprimé définitivement d’ici. Pour le retirer, utilisez votre gestionnaire de fichiers.', 'Non spostato: quel disco non ha un cestino e da qui non si elimina mai nulla per sempre. Per rimuoverlo, usa il gestore file.', 'Não movido: esse disco não tem lixo e daqui nunca se apaga nada para sempre. Para o remover, use o gestor de ficheiros.', '未移动：该磁盘没有回收站，这里从不永久删除。如需删除，请使用文件管理器。', '移動しませんでした：そのドライブにゴミ箱がなく、ここから完全に削除することはありません。削除するにはファイルマネージャーを使ってください。', '옮기지 않았습니다: 그 드라이브에는 휴지통이 없으며 여기서는 영구 삭제하지 않습니다. 삭제하려면 파일 관리자를 사용하세요.'],
    err_trash_missing: ['No se movió: ya no está ahí. Vuelve a analizar la carpeta.', 'Not moved: it is no longer there. Scan the folder again.', 'Non déplacé : il n’est plus là. Analysez à nouveau le dossier.', 'Non spostato: non c’è più. Analizza di nuovo la cartella.', 'Não movido: já não está lá. Analise a pasta de novo.', '未移动：它已不在那里。请重新扫描文件夹。', '移動しませんでした：もうそこにありません。フォルダーを再スキャンしてください。', '옮기지 않았습니다: 더 이상 그 자리에 없습니다. 폴더를 다시 분석하세요.'],
    err_trash_failed: ['No se pudo mover a la papelera. Vuelve a analizar la carpeta para comprobarlo.', 'It could not be moved to the trash. Scan the folder again to check it.', 'Impossible de le mettre à la corbeille. Analysez à nouveau le dossier pour vérifier.', 'Impossibile spostarlo nel cestino. Analizza di nuovo la cartella per controllare.', 'Não foi possível mover para o lixo. Analise a pasta de novo para confirmar.', '无法移到回收站。请重新扫描文件夹进行确认。', 'ゴミ箱へ移動できませんでした。フォルダーを再スキャンして確認してください。', '휴지통으로 옮기지 못했습니다. 폴더를 다시 분석해 확인하세요.'],
  };
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    ['du.' + key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));

  function text(key, vars) {
    const full = 'du.' + key;
    const translated = root && typeof root.t === 'function' ? root.t(full) : null;
    const base = translated && translated !== full ? translated : TEXT[full].en;
    return base.replace(/\{(\w+)\}/g, (m, name) => (vars && vars[name] != null ? String(vars[name]) : m));
  }

  /* ------------------------------------------------------------ pure functions */
  const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  function fmtBytes(n) {
    let v = Number(n);
    if (!Number.isFinite(v) || v < 0) return '—';
    let i = 0;
    while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i += 1; }
    return (i === 0 ? String(Math.round(v)) : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + UNITS[i];
  }

  function fmtCount(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return '0';
    return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  }

  // Worst aspect ratio of a row (Bruls, Huizing, van Wijk 2000).
  function worst(row, sum, side) {
    if (!row.length || sum <= 0) return Infinity;
    let max = -Infinity; let min = Infinity;
    for (const it of row) { if (it.area > max) max = it.area; if (it.area < min) min = it.area; }
    const s2 = sum * sum; const w2 = side * side;
    return Math.max((w2 * max) / s2, s2 / (w2 * min));
  }

  // "Squarified" treemap: values → rectangles that fill rect, in input order
  // (index i of the value). Values <= 0 or non-numeric values produce no rectangle.
  function squarify(values, rect) {
    const { x = 0, y = 0, w = 0, h = 0 } = rect || {};
    const items = [];
    let total = 0;
    (values || []).forEach((v, i) => {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) { items.push({ i, v: n }); total += n; }
    });
    if (!items.length || !(w > 0) || !(h > 0)) return [];
    items.sort((a, b) => b.v - a.v || a.i - b.i);
    const scale = (w * h) / total;
    for (const it of items) it.area = it.v * scale;
    const out = [];
    let cx = x; let cy = y; let cw = w; let ch = h;
    let row = []; let rowSum = 0;
    const flush = (last) => {
      if (!row.length) return;
      if (cw >= ch) { // columna a la izquierda
        const colW = last ? cw : rowSum / ch;
        let yy = cy;
        row.forEach((it, k) => {
          const hh = k === row.length - 1 ? cy + ch - yy : it.area / colW;
          out.push({ i: it.i, x: cx, y: yy, w: colW, h: hh });
          yy += hh;
        });
        cx += colW; cw -= colW;
      } else { // row on top
        const rowH = last ? ch : rowSum / cw;
        let xx = cx;
        row.forEach((it, k) => {
          const ww = k === row.length - 1 ? cx + cw - xx : it.area / rowH;
          out.push({ i: it.i, x: xx, y: cy, w: ww, h: rowH });
          xx += ww;
        });
        cy += rowH; ch -= rowH;
      }
      row = []; rowSum = 0;
    };
    let k = 0;
    while (k < items.length) {
      const it = items[k];
      const side = Math.min(cw, ch);
      if (!row.length || worst(row.concat(it), rowSum + it.area, side) <= worst(row, rowSum, side)) {
        row.push(it); rowSum += it.area; k += 1;
      } else {
        flush(false);
      }
    }
    flush(true);
    out.sort((a, b) => a.i - b.i);
    return out;
  }

  // Nested treemap of a node: flat list of blocks {node, path, depth, x, y, w, h, header}.
  // path = indices inside children from the view's root node. Each block leaves `gap`
  // px on the right and below (thin lines between neighbours). Folders with room reserve a
  // strip of `header` px for their name and draw their children inside, down to maxDepth.
  function layoutTreemap(node, rect, opts = {}) {
    const gap = opts.gap ?? 1;
    const header = opts.header ?? 16;
    const pad = opts.pad ?? 2;
    const maxDepth = opts.maxDepth ?? 3;
    const minSize = opts.minSize ?? 3;
    const maxRects = opts.maxRects ?? 1500;
    const out = [];
    const queue = [{ node, rect, depth: 1, path: [] }];
    // breadth-first: if maxRects runs out, the deepest levels are lost first
    while (queue.length) {
      const { node: parent, rect: r, depth, path } = queue.shift();
      const kids = Array.isArray(parent && parent.children) ? parent.children : [];
      const rects = squarify(kids.map((c) => (c && c.size) || 0), r);
      for (const b of rects) {
        if (out.length >= maxRects) return out;
        const kid = kids[b.i];
        const w = b.w - gap; const h = b.h - gap;
        if (w < minSize || h < minSize) continue;
        const block = { node: kid, path: path.concat(b.i), depth, x: b.x, y: b.y, w, h, header: false };
        out.push(block);
        const canNest = kid.kind === 'dir' && Array.isArray(kid.children) && kid.children.length > 0
          && depth < maxDepth && w > header + 4 * minSize && h > header + 4 * minSize;
        if (canNest) {
          block.header = true;
          queue.push({ node: kid, depth: depth + 1, path: block.path,
            rect: { x: b.x + pad, y: b.y + header, w: w - 2 * pad + gap, h: h - header - pad + gap } });
        }
      }
    }
    return out;
  }

  function nodeAt(tree, path) {
    let n = tree;
    for (const i of path || []) {
      if (!n || !Array.isArray(n.children) || !n.children[i]) return null;
      n = n.children[i];
    }
    return n;
  }

  // Absolute path of a node from the scan root and the chain of names.
  function joinPath(rootPath, names) {
    let p = String(rootPath || '');
    for (const name of names) p = p === '/' ? '/' + name : p + '/' + name;
    return p;
  }

  // Top-50 files that are inside `dir` (they already come sorted from largest to smallest).
  function filesUnder(topFiles, dir) {
    const prefix = dir === '/' ? '/' : dir + '/';
    return (topFiles || []).filter((f) => f && typeof f.path === 'string' && f.path.startsWith(prefix));
  }

  // Minimal local pager (window.RogPagedList lives on another branch): shows `shown` rows
  // and offers "Show N more" with N = min(step, remaining).
  function pageInfo(total, shown, step = 10) {
    const visible = Math.max(0, Math.min(total, shown));
    return { visible, remaining: total - visible, next: Math.min(step, total - visible) };
  }

  // File type of an extension (lower case, no dot). Unknown extensions are 'other'.
  const CATEGORY_EXTS = {
    video: 'mp4 mkv avi mov webm m4v wmv flv mpg mpeg m2ts mts vob 3gp ogv',
    image: 'jpg jpeg png gif webp bmp tif tiff heic heif avif cr2 cr3 nef arw dng orf rw2 raf svg psd xcf kra ico exr hdr',
    audio: 'mp3 flac wav ogg oga opus m4a aac wma aiff aif alac mid midi ape',
    document: 'pdf doc docx odt rtf txt md xls xlsx ods csv ppt pptx odp epub mobi djvu tex',
    archive: 'zip rar 7z tar gz tgz bz2 xz zst lz4 lzma cab deb rpm pkg apk appimage flatpak snap whl jar',
    disk: 'iso img qcow2 vdi vmdk vhd vhdx dmg wim',
    code: 'py js mjs cjs ts tsx jsx rs c h cpp hpp cc java kt go rb php cs swift sh json yaml yml toml xml html css scss sql db sqlite sqlite3 ipynb lock log pyc class npy npz parquet h5 gguf safetensors ckpt pt pth onnx',
    program: 'so dll exe msi dylib sys ko o a lib node wasm pak',
  };
  const CATEGORIES = Object.keys(CATEGORY_EXTS).concat('other');
  const EXT_CATEGORY = {};
  for (const [cat, list] of Object.entries(CATEGORY_EXTS)) for (const ext of list.split(' ')) EXT_CATEGORY[ext] = cat;
  function categoryOf(ext) {
    return EXT_CATEGORY[String(ext || '').toLowerCase()] || 'other';
  }
  // Same rule as the scanner's extension_of: no dotfiles, at most 10 letters or digits.
  function extensionOf(name) {
    const n = String(name || '');
    const dot = n.lastIndexOf('.');
    if (dot <= 0 || dot === n.length - 1) return '';
    const ext = n.slice(dot + 1).toLowerCase();
    return ext.length <= 10 && /^[\p{L}\p{N}]+$/u.test(ext) ? ext : '';
  }
  const fileCategory = (name) => categoryOf(extensionOf(name));

  // Folders get colours too: every folder of the level on screen has its own hue
  // (FOLDER_HUES of them, in turn) and the folders inside it a deeper shade of the same hue,
  // so the eye can follow a folder down the map. Files keep the colour of their type.
  const FOLDER_HUES = 12;
  const folderHue = (index) => ((Number(index) || 0) % FOLDER_HUES + FOLDER_HUES) % FOLDER_HUES;
  // Files of one type are not all one flat colour: each extension gets one of three shades of
  // its type's colour, always the same one for the same extension.
  function extShade(ext) {
    let h = 0;
    for (const ch of String(ext || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 3;
  }

  // Bar width (0-100) of each row against the biggest one in the list.
  function barWidths(sizes) {
    const max = Math.max(0, ...sizes.map((v) => Number(v) || 0));
    return sizes.map((v) => (max > 0 ? Math.max(0.5, Math.round(((Number(v) || 0) / max) * 1000) / 10) : 0));
  }

  // The disks the Disks panel shows, as scan shortcuts: real mount points only, each once.
  function diskShortcuts(disks) {
    const seen = new Set();
    const out = [];
    for (const d of Array.isArray(disks) ? disks : []) {
      const mount = d && typeof d.mount === 'string' ? d.mount : '';
      if (!mount.startsWith('/') || seen.has(mount) || /^\/(proc|sys|dev)(\/|$)/.test(mount)
        || (/^\/run(\/|$)/.test(mount) && !/^\/run\/media\//.test(mount))) continue;
      seen.add(mount);
      const gb = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) * 1e9 : null);
      out.push({ mount, label: String(d.label || mount.slice(mount.lastIndexOf('/') + 1) || mount),
        used: gb(d.used_gb), total: gb(d.total_gb) });
    }
    return out;
  }

  // Tree for the "file types" view: one folder per type, its extensions inside.
  function typeTree(res, label = (cat) => cat) {
    const groups = new Map();
    const add = (cat, child) => {
      if (!groups.has(cat)) groups.set(cat, { name: label(cat), kind: 'dir', cat, size: 0, count: 0, children: [] });
      const g = groups.get(cat);
      g.size += child.size; g.count += child.count || 0; g.children.push(child);
    };
    for (const row of (res && res.extensions) || []) {
      const bytes = Number(row && row.bytes) || 0;
      if (bytes <= 0) continue;
      add(row.ext ? categoryOf(row.ext) : 'other',
        { name: row.ext ? '.' + row.ext : '', ext: row.ext || '', kind: 'file', size: bytes, count: row.count || 0 });
    }
    const rest = res && res.extensions_other;
    if (rest && rest.bytes > 0) add('other', { name: '', kind: 'other', size: rest.bytes, count: rest.kinds || 0, files: rest.count || 0 });
    const children = [...groups.values()].sort((a, b) => b.size - a.size);
    for (const g of children) g.children.sort((a, b) => b.size - a.size);
    return { name: '', kind: 'dir', size: children.reduce((s, g) => s + g.size, 0), children };
  }

  // Whose bytes a node holds: 'mine', 'sys', 'mixed', or null when the scan did not say.
  function ownerOf(node) {
    if (!node || typeof node.mine !== 'number' || !(node.size > 0)) return null;
    const share = node.mine / node.size;
    if (share >= 0.9) return 'mine';
    if (share <= 0.1) return 'sys';
    return 'mixed';
  }

  // After a successful move to the trash: takes the item out of the result and lowers the
  // sizes and counts above it, so the map is right without scanning again. `item` is
  // { path, size, mine, kind, files, dirs }. Returns false when the path is not in this scan.
  function removeFromResult(res, item) {
    if (!res || !res.tree || !item || typeof item.path !== 'string') return false;
    const base = res.root === '/' ? '/' : res.root + '/';
    if (!item.path.startsWith(base) || item.path.length <= base.length) return false;
    const names = item.path.slice(base.length).split('/');
    const size = Math.max(0, Number(item.size) || 0);
    const mine = Math.max(0, Number(item.mine) || 0);
    const isDir = item.kind === 'dir';
    const files = isDir ? Number(item.files) || 0 : 1;
    const dirs = isDir ? (Number(item.dirs) || 0) + 1 : 0;
    const chain = [res.tree];
    let node = res.tree; let found = null; let other = null;
    for (let k = 0; k < names.length; k++) {
      const kids = Array.isArray(node.children) ? node.children : [];
      const idx = kids.findIndex((c) => c && c.kind !== 'other' && c.name === names[k]);
      if (idx < 0) { other = kids.find((c) => c && c.kind === 'other') || null; break; }
      if (k === names.length - 1) { found = { parent: node, idx }; break; }
      node = kids[idx]; chain.push(node);
    }
    for (const n of chain) {
      n.size = Math.max(0, n.size - size);
      if (typeof n.mine === 'number') n.mine = Math.max(0, n.mine - mine);
      if (typeof n.files === 'number') n.files = Math.max(0, n.files - files);
      if (typeof n.dirs === 'number') n.dirs = Math.max(0, n.dirs - dirs);
    }
    if (other) {
      other.size = Math.max(0, other.size - size);
      if (typeof other.mine === 'number') other.mine = Math.max(0, other.mine - mine);
      other.count = Math.max(0, (other.count || 0) - 1);
    }
    if (found) found.parent.children.splice(found.idx, 1);
    res.total_bytes = res.tree.size;
    if (typeof res.mine_bytes === 'number') res.mine_bytes = Math.max(0, res.mine_bytes - mine);
    if (typeof res.files === 'number') res.files = Math.max(0, res.files - files);
    if (typeof res.dirs === 'number') res.dirs = Math.max(0, res.dirs - dirs);
    res.top_files = (res.top_files || []).filter((f) => f && f.path !== item.path && !f.path.startsWith(item.path + '/'));
    if (!isDir) {
      const name = names[names.length - 1];
      const dot = name.lastIndexOf('.');
      const ext = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : '';
      const row = (res.extensions || []).find((r) => r && r.ext === ext);
      if (row) { row.bytes = Math.max(0, row.bytes - size); row.count = Math.max(0, row.count - 1); }
    }
    return true;
  }

  /* ------------------------------------------------------------ UI */
  const START_MS = 10000;
  const HEAD_PX = 20; // a folder's name strip holds one 15 px line
  let panel = null; let doc = null; let active = false; let initialized = false;
  let attempt = 0; let deadline = null; // a new start or leaving makes older answers stale
  let state = { phase: 'idle', result: null, view: [], scanId: null, progress: null, message: '', path: '',
    mode: 'folders', selected: null, confirm: null, busy: false, folderItem: null, retry: false };
  let disks = [];
  let pages = { files: 10, ext: 10, types: 10 };
  let unsubscribe = [];
  let resizeObserver = null;

  const api = () => (root && root.rog) || {};
  function el(tag, attrs, content) {
    const node = doc.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v; else node.setAttribute(k, v === true ? '' : String(v));
    }
    if (content != null) node.textContent = String(content);
    return node;
  }
  const $ = (sel) => panel.querySelector(sel);

  function errorText(reason) {
    if (reason === 'busy') return text('err_busy');
    if (reason === 'invalid_path' || reason === 'not_absolute') return text('err_path');
    if (reason === 'missing' || reason === 'unreadable') return text('err_missing');
    if (reason === 'not_directory') return text('err_not_directory');
    if (reason === 'virtual_fs') return text('err_virtual_fs');
    if (reason === 'unavailable') return text('err_unavailable');
    if (reason === 'cancelled') return text('cancelled');
    return text('err_generic');
  }

  function build(host) {
    if (panel && panel.parentNode === host) return;
    doc = host.ownerDocument;
    panel = el('div', { class: 'du-root' });
    const start = el('div', { class: 'v25-card du-start' });
    const again = el('button', { type: 'button', class: 'v25-btn sug', id: 'du-again' });
    again.addEventListener('click', () => startScan(state.path));
    start.append(
      el('p', { class: 'du-intro', id: 'du-intro' }),
      el('div', { class: 'du-actions' }),
      el('p', { class: 'du-status', id: 'du-status', role: 'status', 'aria-live': 'polite' }),
      el('div', { class: 'du-progress', 'aria-hidden': 'true' }),
      again,
    );
    panel.append(start, el('div', { id: 'du-body' }));
    panel.addEventListener('keydown', onKey);
    host.appendChild(panel);
  }

  function onKey(e) {
    if (e.key === 'Escape' && state.confirm) { e.preventDefault(); closeConfirm(true); return; }
    if (state.confirm && e.key === 'Tab') { // focus stays on the two answers
      const no = $('#du-confirm-no'); const yes = $('#du-confirm-yes');
      e.preventDefault();
      (doc.activeElement === no ? yes : no).focus();
      return;
    }
    if (state.confirm) return; // the other page keys wait for the answer
    const inField = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if ((e.key === 'Backspace' && !inField) || (e.key === 'ArrowUp' && e.altKey)) {
      if (state.phase === 'done' && state.view.length) { e.preventDefault(); goTo(state.view.length - 1); }
      return;
    }
  }

  const busy = () => state.phase === 'starting' || state.phase === 'scanning';
  const progressLine = (p) => text('scanning', { path: state.path }) + ' ' + text('progress', {
    entries: fmtCount(p.entries || 0), size: fmtBytes(p.bytes || 0), secs: Number(p.elapsed_s || 0).toFixed(1) });

  function render() {
    if (!active) return;
    const intro = $('#du-intro');
    intro.textContent = text('intro') + ' ' + text('scope');
    intro.hidden = Boolean(state.result) || busy();
    // with a result on screen the choice is a plain row, not a card of its own
    $('.du-start').className = state.result && !busy() && !state.message ? 'du-start' : 'v25-card du-start';
    const actions = $('.du-actions');
    actions.textContent = '';
    if (busy()) {
      const b = el('button', { class: 'v25-btn', type: 'button', id: 'du-cancel' }, text('cancel'));
      b.addEventListener('click', cancelScan);
      actions.appendChild(b);
    } else {
      const b = el('button', { class: state.result || state.retry ? 'v25-btn' : 'v25-btn sug', type: 'button', id: 'du-pick' },
        text(state.result ? 'again' : 'pick'));
      b.addEventListener('click', pickAndScan);
      actions.appendChild(b);
      if (disks.length) {
        const group = el('div', { class: 'du-disks', role: 'group', 'aria-labelledby': 'du-disks-label' });
        group.appendChild(el('span', { class: 'du-disks-label', id: 'du-disks-label' }, text('disks')));
        for (const d of disks) {
          const tip = text('scan_disk', { mount: d.mount, used: fmtBytes(d.used), total: fmtBytes(d.total) });
          const db = el('button', { class: 'v25-btn du-disk', type: 'button', title: tip, 'aria-label': tip });
          db.append(el('span', { class: 'du-disk-name' }, d.label), el('small', null, d.mount));
          db.addEventListener('click', () => startScan(d.mount));
          group.appendChild(db);
        }
        actions.appendChild(group);
      }
    }
    const status = $('#du-status');
    status.textContent = state.phase === 'starting' ? text('starting', { path: state.path })
      : state.phase === 'scanning' ? progressLine(state.progress || {}) : state.message || '';
    status.title = (state.phase === 'scanning' && state.progress && state.progress.current) || '';
    status.hidden = !status.textContent;
    $('.du-progress').hidden = !busy();
    const again = $('#du-again');
    again.textContent = text('retry');
    again.hidden = busy() || !state.retry;
    renderBody();
  }

  function renderBody() {
    const body = $('#du-body');
    body.textContent = '';
    const res = state.result;
    if (!res || busy()) return;
    const notes = el('ul', { class: 'du-notes' });
    const add = (msg, cls) => notes.appendChild(el('li', cls ? { class: cls } : null, msg));
    add(text('summary', { size: fmtBytes(res.total_bytes), files: fmtCount(res.files), dirs: fmtCount(res.dirs),
      secs: Number(res.elapsed_s || 0).toFixed(1) }));
    if (typeof res.mine_bytes === 'number') {
      add(text('owner_summary', { mine: fmtBytes(res.mine_bytes), sys: fmtBytes(Math.max(0, res.total_bytes - res.mine_bytes)) }));
    }
    if (res.partial) add(text('partial_' + (['time', 'entries', 'cancelled'].includes(res.stop_reason) ? res.stop_reason : 'cancelled')), 'du-warn');
    const errs = ((res.errors && res.errors.permission) || 0) + ((res.errors && res.errors.other) || 0);
    if (errs) add(text('errors', { n: fmtCount(errs) }), 'du-warn');
    const mounts = res.skipped && res.skipped.mount_count;
    if (mounts) add(text('mounts', { n: fmtCount(mounts) }));
    body.appendChild(notes);

    // folders / file types
    const switcher = el('div', { class: 'v25-segs du-views', role: 'group', 'aria-label': text('view_label') });
    for (const mode of ['folders', 'types']) {
      const b = el('button', { type: 'button', class: 'v25-seg du-view' + (state.mode === mode ? ' on' : ''),
        'aria-pressed': state.mode === mode ? 'true' : 'false' },
        text(mode === 'folders' ? 'view_folders' : 'view_types'));
      b.addEventListener('click', () => {
        if (state.mode === mode) return;
        state.mode = mode; state.selected = null; render();
        const again = panel.querySelector('.du-view[aria-pressed="true"]');
        if (again) again.focus();
      });
      switcher.appendChild(b);
    }
    body.appendChild(switcher);
    if (state.mode === 'types') { renderTypes(body, res); return; }

    // breadcrumbs
    const names = [];
    let n = res.tree;
    const crumbs = el('nav', { class: 'du-crumbs', 'aria-label': text('path') });
    const crumbNodes = [res.tree];
    for (const i of state.view) { n = n.children[i]; crumbNodes.push(n); names.push(n.name); }
    crumbNodes.forEach((cn, k) => {
      const label = k === 0 ? res.root : cn.name;
      const last = k === crumbNodes.length - 1;
      const b = el('button', { type: 'button', class: 'du-crumb', 'aria-current': last ? 'location' : null }, label);
      b.title = joinPath(res.root, names.slice(0, k)) + ' · ' + fmtBytes(cn.size);
      if (last) b.disabled = true; else b.addEventListener('click', () => goTo(k));
      crumbs.appendChild(b);
      if (!last) crumbs.appendChild(el('span', { class: 'du-sep', 'aria-hidden': 'true' }, '/'));
    });
    if (state.view.length) {
      const up = el('button', { type: 'button', class: 'v25-btn du-up', 'aria-label': text('up'), title: text('up') }, '↑');
      up.addEventListener('click', () => goTo(state.view.length - 1));
      crumbs.prepend(up);
    }
    body.appendChild(crumbs);

    const current = n;
    const currentPath = joinPath(res.root, names);
    const layout = el('div', { class: 'du-layout' });
    const mapWrap = el('div', { class: 'du-map-wrap' });
    const map = el('div', { class: 'du-map', role: 'group', 'aria-label': text('map_label', { path: currentPath }) });
    const info = el('div', { class: 'du-info', id: 'du-info', 'aria-live': 'polite' });
    const legend = el('p', { class: 'du-legend' });
    if (typeof res.mine_bytes === 'number') {
      legend.append(el('span', { class: 'du-sw du-sw-mine', 'aria-hidden': 'true' }), el('span', null, text('legend_mine')),
        el('span', { class: 'du-sw du-sw-sys', 'aria-hidden': 'true' }), el('span', null, text('legend_sys')));
    }
    const cats = (current.children || []).filter((c) => c && c.kind === 'file').map((c) => fileCategory(c.name));
    mapWrap.append(map, info, legend, categoryLegend(cats), el('p', { class: 'du-hint' }, text('hint') + ' ' + text('info_hint')));
    const side = el('div', { class: 'du-side' });
    layout.append(mapWrap, side);
    body.appendChild(layout);
    const folderItem = {
      path: currentPath, name: names.length ? names[names.length - 1] : res.root, size: current.size,
      mine: current.mine, kind: 'dir', files: current.files, dirs: current.dirs,
      pct: 100, owner: ownerOf(current), trashable: names.length > 0,
    };
    state.folderItem = folderItem;
    if (state.selected && !state.selected.path.startsWith(currentPath === '/' ? '/' : currentPath + '/')) state.selected = null;
    drawMap(map, current, names);
    map.addEventListener('mouseleave', () => showInfo(state.selected || state.folderItem));
    // the info bar is where the focus goes next: rebuilding it then would drop the button
    map.addEventListener('focusout', (e) => {
      if (!map.contains(e.relatedTarget) && !info.contains(e.relatedTarget)) showInfo(state.selected || state.folderItem);
    });
    showInfo(state.selected || folderItem);
    if (resizeObserver) { resizeObserver.disconnect(); resizeObserver.observe(map); }
    renderSide(side, res, currentPath);
  }

  function blockLabel(node) {
    if (node.kind === 'other') return text('other', { n: fmtCount(node.count || 0) });
    return node.name;
  }

  function ownerText(owner) {
    if (owner === 'mine') return text('owner_mine');
    if (owner === 'sys') return text('owner_sys');
    if (owner === 'mixed') return text('owner_mixed');
    return '';
  }

  // The bar under the map: path, size, share and owner of the block under the pointer (or of
  // the selected file, or of the folder on screen), with the button to move it to the trash.
  function showInfo(item) {
    const box = panel && panel.querySelector('#du-info');
    if (!box) return;
    box.textContent = '';
    if (!item) return;
    const meta = [fmtBytes(item.size)];
    if (item.pct != null) meta.push(item.pct + ' %');
    if (item.count != null) meta.push(text('count', { n: fmtCount(item.count) }));
    const owner = ownerText(item.owner);
    if (owner) meta.push(owner);
    const shown = item.shown || item.path || item.name || '';
    box.append(el('div', { class: 'du-info-path', title: shown }, shown),
      el('div', { class: 'du-info-meta' }, meta.join(' · ')));
    if (item.path && !state.busy && api() && typeof api().diskUsageReveal === 'function') {
      const r = el('button', { type: 'button', class: 'v25-btn du-reveal' }, text('reveal'));
      r.addEventListener('click', () => revealItem(item, box));
      box.appendChild(r);
    }
    if (!item.trashable || state.busy || state.mode !== 'folders') return;
    // fail closed: only what the scan says is the user's can be moved
    if (item.owner !== 'mine') {
      const why = item.owner === 'sys' ? 'trash_not_mine' : item.owner === 'mixed' ? 'trash_mixed' : 'trash_unknown';
      box.appendChild(el('div', { class: 'du-info-note' }, text(why)));
      return;
    }
    const b = el('button', { type: 'button', class: 'v25-btn dang du-trash' },
      text(item.kind === 'dir' ? 'trash_folder' : 'trash_file'));
    b.addEventListener('click', () => askTrash(item));
    box.appendChild(b);
  }

  function select(item) {
    state.selected = item;
    for (const node of panel.querySelectorAll('.du-selected')) node.classList.remove('du-selected');
    showInfo(item);
  }

  function drawMap(map, current, names) {
    const res = state.result;
    const width = Math.max(200, Math.floor(map.clientWidth || 640));
    const height = Math.max(200, Math.floor(map.clientHeight || 420));
    map.dataset.w = String(width);
    const kids = (current.children || []).filter((c) => c && c.size > 0);
    if (!kids.length) {
      map.appendChild(el('p', { class: 'du-empty' }, current.truncated || current.collapsed ? text('not_detailed') : text('empty')));
      return;
    }
    const blocks = layoutTreemap(current, { x: 0, y: 0, w: width + 1, h: height + 1 }, { header: HEAD_PX });
    const total = current.size || 1;
    for (const b of blocks) {
      const node = b.node;
      const nodeNames = names.concat(b.path.map((_, k) => nodeAt(current, b.path.slice(0, k + 1)).name));
      const fullPath = node.kind === 'other' ? joinPath(res.root, names) : joinPath(res.root, nodeNames);
      const pct = ((node.size / total) * 100).toFixed(1);
      const owner = ownerOf(node);
      const tip = `${node.kind === 'other' ? blockLabel(node) + ' — ' + fullPath : fullPath}\n${fmtBytes(node.size)} · ${pct} %`
        + (owner ? ' · ' + ownerText(owner) : '')
        + (node.truncated || node.collapsed ? '\n' + text('not_detailed') : '');
      const drillable = node.kind === 'dir' && Array.isArray(node.children) && node.children.length > 0;
      const selectable = node.kind === 'file';
      // level 1: buttons (Tab + Enter); inner levels: mouse only (the keyboard goes in through the parent)
      const tag = b.depth === 1 ? 'button' : 'div';
      const item = {
        path: fullPath, name: blockLabel(node), size: node.size, mine: node.mine, kind: node.kind,
        files: node.files, dirs: node.dirs, pct, owner, trashable: selectable,
        shown: node.kind === 'other' ? `${fullPath} · ${blockLabel(node)}` : fullPath,
      };
      const selected = selectable && state.selected && state.selected.path === fullPath;
      const blk = el(tag, {
        class: `du-blk du-${node.kind} du-d${Math.min(b.depth, 3)}${b.header ? ' du-has-head' : ''}`
          + (node.kind === 'file' ? ' du-cat-' + fileCategory(node.name) + ' du-sh-' + extShade(extensionOf(node.name)) : '')
          + (node.kind === 'dir' ? ' du-fc-' + folderHue(b.path[0]) : '')
          + (owner === 'sys' ? ' du-own-sys' : owner === 'mixed' ? ' du-own-mixed' : '') + (selected ? ' du-selected' : ''),
        type: tag === 'button' ? 'button' : null,
        title: tip,
        'aria-label': tag === 'button' ? `${blockLabel(node)}, ${fmtBytes(node.size)}, ${pct} %${owner ? ', ' + ownerText(owner) : ''}` : null,
        'aria-disabled': tag === 'button' && !drillable && !selectable ? 'true' : null,
      });
      blk.style.left = b.x + 'px'; blk.style.top = b.y + 'px';
      blk.style.width = b.w + 'px'; blk.style.height = b.h + 'px';
      if (b.header || (b.w > 56 && b.h > 30)) {
        const lab = el('span', { class: 'du-lab' }, blockLabel(node));
        if (!b.header && b.h > 34) lab.appendChild(el('small', null, fmtBytes(node.size)));
        else if (b.header && b.w > 120) lab.appendChild(el('small', null, ' ' + fmtBytes(node.size)));
        blk.appendChild(lab);
      }
      const hover = (e) => { e.stopPropagation(); showInfo(item); };
      blk.addEventListener('mouseover', hover);
      blk.addEventListener('focus', hover);
      if (drillable) {
        const path = state.view.concat(b.path);
        blk.addEventListener('click', (e) => { e.stopPropagation(); drill(path); });
      } else if (selectable) {
        blk.addEventListener('click', (e) => { e.stopPropagation(); select(item); blk.classList.add('du-selected'); });
      }
      map.appendChild(blk);
    }
  }

  function renderTypes(body, res) {
    const tree = typeTree(res, (cat) => text('cat_' + cat));
    const layout = el('div', { class: 'du-layout' });
    const mapWrap = el('div', { class: 'du-map-wrap' });
    const map = el('div', { class: 'du-map du-types', role: 'group', 'aria-label': text('view_types') });
    const info = el('div', { class: 'du-info', id: 'du-info', 'aria-live': 'polite' });
    mapWrap.append(map, info, categoryLegend(tree.children.map((g) => g.cat)), el('p', { class: 'du-hint' }, text('types_hint')));
    const side = el('div', { class: 'du-side' });
    layout.append(mapWrap, side);
    body.appendChild(layout);
    const width = Math.max(200, Math.floor(map.clientWidth || 640));
    const height = Math.max(200, Math.floor(map.clientHeight || 420));
    map.dataset.w = String(width);
    const total = tree.size || 1;
    const whole = { path: '', name: text('view_types'), size: tree.size, pct: 100, count: null };
    if (!tree.children.length) map.appendChild(el('p', { class: 'du-empty' }, text('empty')));
    for (const b of layoutTreemap(tree, { x: 0, y: 0, w: width + 1, h: height + 1 }, { maxDepth: 2, header: HEAD_PX })) {
      const node = b.node;
      const group = b.depth === 1 ? node : nodeAt(tree, b.path.slice(0, 1));
      const name = node.kind === 'other' ? text('ext_other', { n: node.count || 0 })
        : b.depth === 1 ? node.name : node.name || text('no_ext');
      const label = b.depth === 1 ? name : `${group.name} · ${name}`;
      const pct = ((node.size / total) * 100).toFixed(1);
      const count = node.kind === 'other' ? node.files : node.count;
      const tag = b.depth === 1 ? 'button' : 'div';
      const blk = el(tag, {
        class: `du-blk du-${b.depth === 1 ? 'dir' : 'file'} du-d${Math.min(b.depth, 3)}${b.header ? ' du-has-head' : ''}`
          + ` du-cat-${group.cat || 'other'}` + (b.depth > 1 ? ` du-sh-${extShade(node.name)}` : ''),
        type: tag === 'button' ? 'button' : null,
        title: `${label}\n${fmtBytes(node.size)} · ${pct} %` + (count ? ' · ' + text('count', { n: fmtCount(count) }) : ''),
        'aria-label': tag === 'button' ? `${label}, ${fmtBytes(node.size)}, ${pct} %` : null,
        'aria-disabled': tag === 'button' ? 'true' : null,
      });
      blk.style.left = b.x + 'px'; blk.style.top = b.y + 'px';
      blk.style.width = b.w + 'px'; blk.style.height = b.h + 'px';
      if (b.header || (b.w > 56 && b.h > 30)) {
        const lab = el('span', { class: 'du-lab' }, name);
        if (!b.header && b.h > 34) lab.appendChild(el('small', null, fmtBytes(node.size)));
        else if (b.header && b.w > 120) lab.appendChild(el('small', null, ' ' + fmtBytes(node.size)));
        blk.appendChild(lab);
      }
      const item = { path: '', name: label, size: node.size, pct, count: count || null };
      const hover = (e) => { e.stopPropagation(); showInfo(item); };
      blk.addEventListener('mouseover', hover);
      blk.addEventListener('focus', hover);
      map.appendChild(blk);
    }
    map.addEventListener('mouseleave', () => showInfo(whole));
    showInfo(whole);
    if (resizeObserver) { resizeObserver.disconnect(); resizeObserver.observe(map); }
    side.appendChild(el('h4', null, text('by_type')));
    const typeBars = barWidths(tree.children.map((g) => g.size));
    side.appendChild(pagedList(tree.children, 'types', (g, i) => {
      const li = el('li');
      li.append(el('span', { class: 'du-name', title: text('count', { n: fmtCount(g.count) }) }, g.name),
        el('span', { class: 'du-num' }, fmtBytes(g.size)), bar(typeBars[i], g.cat));
      return li;
    }));
  }

  function renderSide(side, res, currentPath) {
    const files = filesUnder(res.top_files, currentPath);
    side.appendChild(el('h4', null, text('files_here')));
    if (!files.length) side.appendChild(el('p', { class: 'du-empty' }, text('none_here')));
    const fileBars = barWidths(files.map((f) => f.size));
    if (files.length) side.appendChild(pagedList(files, 'files', (f, i) => {
      const rel = f.path.slice(currentPath === '/' ? 1 : currentPath.length + 1);
      const owner = typeof f.mine === 'boolean' ? (f.mine ? 'mine' : 'sys') : null;
      const item = { path: f.path, name: f.path.slice(f.path.lastIndexOf('/') + 1), size: f.size,
        mine: f.mine ? f.size : 0, kind: 'file', owner, trashable: true,
        pct: currentPath && state.folderItem && state.folderItem.size ? ((f.size / state.folderItem.size) * 100).toFixed(1) : null };
      const selected = state.selected && state.selected.path === f.path;
      const li = el('li', { class: 'du-pick' + (selected ? ' du-selected' : ''), tabindex: '0', role: 'button', 'aria-pressed': selected ? 'true' : 'false' });
      li.append(el('span', { class: 'du-name', title: f.path }, rel), el('span', { class: 'du-num' }, fmtBytes(f.size)),
        bar(fileBars[i], fileCategory(item.name)));
      const pick = () => {
        select(item);
        for (const row of panel.querySelectorAll('.du-pick')) row.setAttribute('aria-pressed', 'false');
        li.classList.add('du-selected'); li.setAttribute('aria-pressed', 'true');
      };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      return li;
    }));
    const rows = (res.extensions || []).filter((r) => r && r.bytes > 0);
    const otherExt = res.extensions_other;
    if (otherExt && otherExt.kinds) rows.push({ ext: null, bytes: otherExt.bytes, count: otherExt.count, kinds: otherExt.kinds });
    if (rows.length) side.appendChild(el('h4', null, text('by_ext')));
    const extBars = barWidths(rows.map((r) => r.bytes));
    side.appendChild(pagedList(rows, 'ext', (r, i) => {
      const li = el('li');
      const label = r.ext === null ? text('ext_other', { n: r.kinds }) : r.ext ? '.' + r.ext : text('no_ext');
      li.append(el('span', { class: 'du-name', title: text('count', { n: fmtCount(r.count) }) }, label),
        el('span', { class: 'du-num' }, fmtBytes(r.bytes)), bar(extBars[i], r.ext === null ? 'other' : categoryOf(r.ext)));
      return li;
    }));
  }

  /* ---------------------------------------------------- show in the file manager */
  async function revealItem(item, box) {
    let res = null;
    try { res = await api().diskUsageReveal(item.path); } catch (_) { res = null; }
    if (res && res.ok) return;
    const note = el('div', { class: 'du-info-note' },
      text(res && res.reason === 'missing' ? 'err_reveal_missing' : 'err_reveal'));
    const old = box.querySelector('.du-reveal-err');
    if (old) old.remove();
    note.classList.add('du-reveal-err');
    box.appendChild(note);
  }

  /* ---------------------------------------------------- move to the trash */
  function trashErrorText(reason) {
    if (reason === 'not_mine') return text('err_trash_not_mine');
    if (reason === 'protected' || reason === 'in_trash' || reason === 'mount_point') return text('err_trash_protected');
    if (reason === 'no_trash') return text('err_trash_no_trash');
    if (reason === 'missing') return text('err_trash_missing');
    if (reason === 'unavailable') return text('err_unavailable');
    return text('err_trash_failed');
  }

  function askTrash(item) {
    closeConfirm(false);
    state.confirm = item;
    const box = el('div', { class: 'du-confirm', role: 'alertdialog', 'aria-modal': 'true',
      'aria-labelledby': 'du-confirm-title', 'aria-describedby': 'du-confirm-body' });
    box.append(
      el('h4', { id: 'du-confirm-title' }, text('confirm_title')),
      el('p', { class: 'du-confirm-name' }, `${item.name} · ${fmtBytes(item.size)}`),
      el('p', { class: 'du-confirm-path' }, item.path),
      el('p', { id: 'du-confirm-body', class: 'sub' }, text('confirm_body')),
    );
    const row = el('div', { class: 'du-actions' });
    const no = el('button', { type: 'button', class: 'v25-btn', id: 'du-confirm-no' }, text('cancel'));
    const yes = el('button', { type: 'button', class: 'v25-btn dang', id: 'du-confirm-yes' }, text('confirm_yes'));
    no.addEventListener('click', () => closeConfirm(true));
    yes.addEventListener('click', () => doTrash(item));
    row.append(no, yes);
    box.appendChild(row);
    panel.appendChild(box);
    no.focus();
  }

  function closeConfirm(refocus) {
    const box = panel && panel.querySelector('.du-confirm');
    if (box) box.remove();
    state.confirm = null;
    if (refocus) { const b = panel.querySelector('.du-trash'); if (b) b.focus(); }
  }

  async function doTrash(item) {
    const rog = api();
    const toMap = () => { if (active && !state.confirm) (panel.querySelector('.du-map button') || $('#du-pick') || $('#du-cancel')).focus(); };
    closeConfirm(false);
    if (typeof rog.diskUsageTrash !== 'function') { state.message = trashErrorText('unavailable'); render(); toMap(); return; }
    state.busy = true; state.message = text('trashing'); render(); toMap();
    let res = null;
    try { res = await rog.diskUsageTrash(item.path); } catch (_) { res = null; }
    state.busy = false;
    if (res && res.ok) {
      // the view holds positions and the removal shifts them: find the open folder again by name
      const names = state.view.map((_, k) => nodeAt(state.result.tree, state.view.slice(0, k + 1)).name);
      removeFromResult(state.result, item);
      state.selected = null;
      state.view = [];
      for (const name of names) {
        const at = nodeAt(state.result.tree, state.view).children.findIndex((c) => c.kind === 'dir' && c.name === name);
        if (at < 0) break; // the folder on screen is the one that was moved: its parent
        state.view.push(at);
      }
      state.message = text('trashed', { name: item.name, size: fmtBytes(item.size) });
    } else {
      state.message = trashErrorText(res && res.reason);
    }
    const inPage = panel.contains(doc.activeElement); // the user may be somewhere else by now
    render();
    if (inPage) toMap();
  }

  // A bar under a list row, as long as its share of the biggest row, in the colour of its type.
  function bar(width, cat) {
    const track = el('span', { class: 'du-bar', 'aria-hidden': 'true' });
    const fill = el('i', { class: 'du-cat-' + (CATEGORIES.includes(cat) ? cat : 'other') });
    fill.style.width = (Number(width) || 0) + '%';
    track.appendChild(fill);
    return track;
  }

  // One swatch per file type present, in the map's order of types.
  function categoryLegend(cats) {
    const present = CATEGORIES.filter((c) => cats.includes(c));
    const legend = el('p', { class: 'du-legend du-cats' });
    for (const c of present) legend.append(el('span', { class: 'du-sw du-cat-' + c, 'aria-hidden': 'true' }), el('span', null, text('cat_' + c)));
    return legend;
  }

  function pagedList(items, key, row) {
    const wrap = el('div');
    const list = el('ol', { class: 'du-list' });
    const info = pageInfo(items.length, pages[key]);
    items.slice(0, info.visible).forEach((it, i) => list.appendChild(row(it, i)));
    wrap.appendChild(list);
    if (info.remaining > 0) {
      const more = el('button', { type: 'button', class: 'v25-btn du-more' }, text('more', { n: info.next }));
      more.addEventListener('click', () => {
        pages[key] += 10;
        const focusIndex = info.visible;
        render();
        // focus stays on the first new row or on the new button
        const lists = panel.querySelectorAll('.du-list');
        const target = lists[key === 'ext' ? lists.length - 1 : 0];
        const next = target && target.children[focusIndex] && target.children[focusIndex].querySelector('.du-name');
        if (next) { next.setAttribute('tabindex', '-1'); next.focus(); }
      });
      wrap.appendChild(more);
    }
    return wrap;
  }

  function drill(path) {
    state.view = path;
    state.selected = null;
    pages.files = 10;
    render();
    const first = panel.querySelector('.du-map button');
    if (first) first.focus();
  }

  function goTo(level) {
    state.view = state.view.slice(0, level);
    state.selected = null;
    pages.files = 10;
    render();
    const first = panel.querySelector('.du-map button') || panel.querySelector('#du-pick');
    if (first) first.focus();
  }

  const NO_RETRY = ['cancelled', 'unavailable', 'virtual_fs', 'not_directory', 'invalid_path', 'not_absolute'];
  function fail(reason, focus = true) {
    state = { ...state, phase: state.result ? 'done' : 'idle', retry: Boolean(state.path) && !NO_RETRY.includes(reason),
      message: reason === 'silent' ? text('err_silent') : errorText(reason) };
    render();
    const f = focus && active && (state.retry ? $('#du-again') : $('#du-pick'));
    if (f) f.focus();
  }

  async function pickAndScan() {
    const rog = api();
    if (typeof rog.diskUsagePickFolder !== 'function' || typeof rog.diskUsageStart !== 'function') { fail('unavailable'); return; }
    const mine = attempt;
    let picked = null;
    try { picked = await rog.diskUsagePickFolder(); } catch (_) { state.path = ''; fail(null); return; }
    // the page was left while the chooser was open: nothing starts unseen
    if (mine !== attempt || !active || !picked || !picked.ok || !picked.path) return;
    await startScan(picked.path);
  }

  const focusCancel = () => { const c = active && $('#du-cancel'); if (c) c.focus(); };

  async function startScan(path) {
    const rog = api();
    if (typeof rog.diskUsageStart !== 'function') { fail('unavailable'); return; }
    if (busy()) return;
    const mine = ++attempt;
    state = { ...state, phase: 'starting', scanId: null, path, progress: null, message: '', retry: false };
    render();
    focusCancel();
    // only the answer to the start is timed: a running scan takes as long as it takes
    if (root.setTimeout) deadline = root.setTimeout(() => { if (mine === attempt) { attempt++; api().diskUsageCancel?.(); fail('silent'); } }, START_MS);
    let res = null;
    try { res = await rog.diskUsageStart(path); } catch (_) { res = null; }
    if (mine !== attempt) { if (res && res.ok && !busy()) api().diskUsageCancel?.(); return; }
    if (root.clearTimeout) root.clearTimeout(deadline);
    if (!res || !res.ok) { fail(res && res.reason); return; }
    state = { ...state, phase: 'scanning', scanId: res.id, path: res.path };
    render();
    focusCancel();
  }

  function cancelScan() {
    const rog = api();
    if (typeof rog.diskUsageCancel === 'function') rog.diskUsageCancel();
    // cancelled before the start answered: there is no scan to wait for
    if (state.phase === 'starting') {
      attempt++;
      state = { ...state, phase: state.result ? 'done' : 'idle', message: text('cancelled') };
      render();
    }
  }

  function onProgress(p) {
    if (!p || p.id !== state.scanId || state.phase !== 'scanning') return;
    state.progress = p;
    if (active) {
      const status = $('#du-status');
      status.textContent = progressLine(p);
      status.title = p.current || '';
    }
  }

  function onDone(d) {
    if (!d || d.id !== state.scanId) return;
    const hadFocus = active && panel.contains(doc.activeElement);
    if (panel) closeConfirm(false);
    if (d.ok && d.result) {
      state = { ...state, phase: 'done', result: d.result, view: [], message: '', selected: null, busy: false, retry: false };
      pages = { files: 10, ext: 10, types: 10 };
    } else {
      fail(d.reason, hadFocus);
      return;
    }
    render();
    if (hadFocus) { const f = panel.querySelector('.du-map button') || $('#du-pick'); if (f) f.focus(); }
  }

  function init() {
    if (initialized || !root || typeof document === 'undefined') return;
    initialized = true;
    const rog = api();
    if (typeof rog.onDiskUsageProgress === 'function') unsubscribe.push(rog.onDiskUsageProgress(onProgress));
    if (typeof rog.onDiskUsageDone === 'function') unsubscribe.push(rog.onDiskUsageDone(onDone));
    if (root.i18n && typeof root.i18n.onChange === 'function') root.i18n.onChange(render);
    const btn = document.getElementById('disk-usage-open');
    if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); open(); });
    // the question also closes with Escape when the focus is no longer inside it
    if (document.addEventListener) document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && active && state.confirm) closeConfirm(true);
    });
    if (root.addEventListener) root.addEventListener('pagehide', leave);
    if (typeof root.ResizeObserver === 'function') {
      let lastW = 0; let lastH = 0;
      resizeObserver = new root.ResizeObserver((entries) => {
        const box = entries[0] && entries[0].contentRect;
        const w = Math.floor(box ? box.width : 0); const h = Math.floor(box ? box.height : 0);
        if (w && (Math.abs(w - lastW) > 4 || Math.abs(h - lastH) > 4) && state.phase === 'done') {
          // the redraw replaces every block and row: the keyboard focus stays on the map
          const had = $('#du-body').contains(doc.activeElement);
          lastW = w; lastH = h; renderBody();
          if (had) panel.querySelector('.du-map button')?.focus({ preventScroll: true });
        }
      });
    }
  }

  /** The page is on screen. Nothing is scanned until a folder or a disk is chosen. */
  function enter(host) {
    init(); build(host);
    active = true;
    render();
  }

  // Leaving does not leave a scan running in the background: it is cancelled.
  function leave() {
    if (!active) return;
    closeConfirm(false);
    if (busy()) cancelScan();
    active = false;
    attempt++;
    if (root.clearTimeout) root.clearTimeout(deadline);
    if (resizeObserver) resizeObserver.disconnect();
  }

  /** The button of the Disks panel: go to the page. */
  function open() {
    const item = document.querySelector('#v25-sidebar [data-v25-page="map"]');
    if (item) item.click();
  }

  // The Disks panel passes the mounted disks on every telemetry update.
  function setDisks(list) {
    const next = diskShortcuts(list);
    const same = next.length === disks.length && next.every((d, i) => d.mount === disks[i].mount && d.label === disks[i].label);
    disks = next;
    if (!same && !busy()) render();
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);
  const exported = { squarify, layoutTreemap, fmtBytes, fmtCount, nodeAt, joinPath, filesUnder, pageInfo,
    categoryOf, extensionOf, fileCategory, folderHue, extShade, FOLDER_HUES, barWidths, diskShortcuts, typeTree, ownerOf, removeFromResult,
    CATEGORIES, TEXT, init, open, enter, leave, setDisks };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.RogDiskUsage = exported;
  if (root && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : null);
