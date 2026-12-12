/* Uso de espacio en disco (vista tipo WizTree), solo lectura.
 * Se abre desde el panel de Discos. El análisis empieza SOLO al pulsar el botón y elegir
 * carpeta (por defecto: home); corre en un proceso aparte (main → rog_monitor.disk_usage),
 * así el stream de telemetría no espera. Mapa "squarified" (rectángulos, esquinas rectas,
 * separación de 1 px, rellenos neutros por profundidad), clic/Enter para entrar, migas para
 * subir, lista de los archivos más grandes de la carpeta actual y totales por extensión,
 * ambas de 10 en 10. Esta vista NUNCA borra archivos.
 * Funciones puras (squarify, layoutTreemap, fmtBytes, …) exportadas para node:test. */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    open: ['USO DE ESPACIO', 'SPACE USAGE', 'ESPACE UTILISÉ', 'USO SPAZIO', 'USO DE ESPAÇO', '空间占用', '容量の内訳', '공간 사용량'],
    title: ['Uso de espacio en disco', 'Disk space usage', 'Utilisation de l’espace disque', 'Utilizzo dello spazio su disco', 'Uso do espaço em disco', '磁盘空间占用', 'ディスク容量の内訳', '디스크 공간 사용량'],
    intro: ['Analiza una carpeta y muestra qué ocupa más espacio. Solo lectura: esta vista nunca borra archivos.', 'Scans a folder and shows what takes the most space. Read-only: this view never deletes files.', 'Analyse un dossier et montre ce qui occupe le plus d’espace. Lecture seule : cette vue ne supprime jamais de fichiers.', 'Analizza una cartella e mostra cosa occupa più spazio. Sola lettura: questa vista non elimina mai file.', 'Analisa uma pasta e mostra o que ocupa mais espaço. Só leitura: esta vista nunca apaga ficheiros.', '扫描一个文件夹并显示占用空间最多的内容。只读：此视图从不删除文件。', 'フォルダーをスキャンし、容量を多く使っているものを表示します。読み取り専用：この画面がファイルを削除することはありません。', '폴더를 분석해 공간을 가장 많이 차지하는 항목을 보여 줍니다. 읽기 전용: 이 화면은 파일을 절대 삭제하지 않습니다.'],
    scope: ['Se queda en el mismo sistema de archivos, no sigue enlaces simbólicos y omite /proc, /sys, /dev y /run.', 'Stays on the same filesystem, does not follow symlinks and skips /proc, /sys, /dev and /run.', 'Reste sur le même système de fichiers, ne suit pas les liens symboliques et ignore /proc, /sys, /dev et /run.', 'Resta sullo stesso file system, non segue i collegamenti simbolici e salta /proc, /sys, /dev e /run.', 'Fica no mesmo sistema de ficheiros, não segue ligações simbólicas e ignora /proc, /sys, /dev e /run.', '仅限同一文件系统，不跟随符号链接，并跳过 /proc、/sys、/dev 和 /run。', '同じファイルシステム内だけを調べ、シンボリックリンクはたどらず、/proc・/sys・/dev・/run は除外します。', '같은 파일 시스템 안에서만 분석하고, 심볼릭 링크를 따라가지 않으며 /proc, /sys, /dev, /run은 건너뜁니다.'],
    pick: ['Elegir carpeta y analizar…', 'Choose folder and scan…', 'Choisir un dossier et analyser…', 'Scegli cartella e analizza…', 'Escolher pasta e analisar…', '选择文件夹并扫描…', 'フォルダーを選んでスキャン…', '폴더 선택 후 분석…'],
    again: ['Analizar otra carpeta…', 'Scan another folder…', 'Analyser un autre dossier…', 'Analizza un’altra cartella…', 'Analisar outra pasta…', '扫描其他文件夹…', '別のフォルダーをスキャン…', '다른 폴더 분석…'],
    scanning: ['Analizando {path}…', 'Scanning {path}…', 'Analyse de {path}…', 'Analisi di {path}…', 'A analisar {path}…', '正在扫描 {path}…', '{path} をスキャン中…', '{path} 분석 중…'],
    progress: ['{entries} entradas · {size} · {secs} s', '{entries} entries · {size} · {secs} s', '{entries} entrées · {size} · {secs} s', '{entries} voci · {size} · {secs} s', '{entries} entradas · {size} · {secs} s', '{entries} 个条目 · {size} · {secs} 秒', '{entries} 項目 · {size} · {secs} 秒', '항목 {entries}개 · {size} · {secs}초'],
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
    close: ['Cerrar', 'Close', 'Fermer', 'Chiudi', 'Fechar', '关闭', '閉じる', '닫기'],
    err_generic: ['No se pudo analizar la carpeta.', 'The folder could not be scanned.', 'Impossible d’analyser le dossier.', 'Impossibile analizzare la cartella.', 'Não foi possível analisar a pasta.', '无法扫描该文件夹。', 'フォルダーをスキャンできませんでした。', '폴더를 분석할 수 없습니다.'],
    err_busy: ['Ya hay un análisis en curso.', 'A scan is already running.', 'Une analyse est déjà en cours.', 'Un’analisi è già in corso.', 'Já há uma análise em curso.', '已有扫描正在进行。', 'すでにスキャン中です。', '이미 분석이 진행 중입니다.'],
    err_path: ['La ruta no es una carpeta absoluta válida.', 'The path is not a valid absolute folder.', 'Le chemin n’est pas un dossier absolu valide.', 'Il percorso non è una cartella assoluta valida.', 'O caminho não é uma pasta absoluta válida.', '该路径不是有效的绝对文件夹路径。', 'パスが有効な絶対フォルダーではありません。', '경로가 올바른 절대 폴더가 아닙니다.'],
    err_missing: ['La carpeta no existe o no se puede leer.', 'The folder does not exist or cannot be read.', 'Le dossier n’existe pas ou est illisible.', 'La cartella non esiste o non è leggibile.', 'A pasta não existe ou não pode ser lida.', '文件夹不存在或无法读取。', 'フォルダーが存在しないか、読み取れません。', '폴더가 없거나 읽을 수 없습니다.'],
    err_not_directory: ['La ruta elegida no es una carpeta.', 'The chosen path is not a folder.', 'Le chemin choisi n’est pas un dossier.', 'Il percorso scelto non è una cartella.', 'O caminho escolhido não é uma pasta.', '所选路径不是文件夹。', '選んだパスはフォルダーではありません。', '선택한 경로가 폴더가 아닙니다.'],
    err_virtual_fs: ['/proc, /sys, /dev y /run son sistemas de archivos virtuales: no se analizan.', '/proc, /sys, /dev and /run are virtual filesystems and are not scanned.', '/proc, /sys, /dev et /run sont des systèmes de fichiers virtuels : non analysés.', '/proc, /sys, /dev e /run sono file system virtuali: non vengono analizzati.', '/proc, /sys, /dev e /run são sistemas de ficheiros virtuais: não são analisados.', '/proc、/sys、/dev 和 /run 是虚拟文件系统，不会扫描。', '/proc・/sys・/dev・/run は仮想ファイルシステムのため、スキャンしません。', '/proc, /sys, /dev, /run은 가상 파일 시스템이라 분석하지 않습니다.'],
    err_unavailable: ['Esta función no está disponible en esta versión de la app.', 'This feature is not available in this version of the app.', 'Cette fonction n’est pas disponible dans cette version de l’app.', 'Questa funzione non è disponibile in questa versione dell’app.', 'Esta função não está disponível nesta versão da app.', '此版本的应用不提供该功能。', 'このバージョンのアプリではこの機能を利用できません。', '이 버전의 앱에서는 이 기능을 사용할 수 없습니다.'],
  };
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    ['du.' + key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));

  function text(key, vars) {
    const full = 'du.' + key;
    const translated = root && typeof root.t === 'function' ? root.t(full) : null;
    const base = translated && translated !== full ? translated : TEXT[full].en;
    return base.replace(/\{(\w+)\}/g, (m, name) => (vars && vars[name] != null ? String(vars[name]) : m));
  }

  /* ------------------------------------------------------------ funciones puras */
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

  // Peor relación de aspecto de una fila (Bruls, Huizing, van Wijk 2000).
  function worst(row, sum, side) {
    if (!row.length || sum <= 0) return Infinity;
    let max = -Infinity; let min = Infinity;
    for (const it of row) { if (it.area > max) max = it.area; if (it.area < min) min = it.area; }
    const s2 = sum * sum; const w2 = side * side;
    return Math.max((w2 * max) / s2, s2 / (w2 * min));
  }

  // Treemap "squarified": valores → rectángulos que llenan rect, en el orden de entrada
  // (índice i del valor). Los valores <= 0 o no numéricos no producen rectángulo.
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
      } else { // fila arriba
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

  // Treemap anidado de un nodo: lista plana de bloques {node, path, depth, x, y, w, h, header}.
  // path = índices dentro de children desde el nodo raíz de la vista. Cada bloque deja `gap`
  // px a la derecha y abajo (líneas finas entre vecinos). Las carpetas con sitio reservan una
  // franja de `header` px para su nombre y dibujan dentro a sus hijos hasta maxDepth.
  function layoutTreemap(node, rect, opts = {}) {
    const gap = opts.gap ?? 1;
    const header = opts.header ?? 16;
    const pad = opts.pad ?? 2;
    const maxDepth = opts.maxDepth ?? 3;
    const minSize = opts.minSize ?? 3;
    const maxRects = opts.maxRects ?? 1500;
    const out = [];
    const queue = [{ node, rect, depth: 1, path: [] }];
    // en anchura: si se agota maxRects se pierden primero los niveles más profundos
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

  // Ruta absoluta de un nodo a partir de la raíz del escaneo y la cadena de nombres.
  function joinPath(rootPath, names) {
    let p = String(rootPath || '');
    for (const name of names) p = p === '/' ? '/' + name : p + '/' + name;
    return p;
  }

  // Archivos del top-50 que están dentro de `dir` (ya vienen ordenados de mayor a menor).
  function filesUnder(topFiles, dir) {
    const prefix = dir === '/' ? '/' : dir + '/';
    return (topFiles || []).filter((f) => f && typeof f.path === 'string' && f.path.startsWith(prefix));
  }

  // Paginador local mínimo (window.RogPagedList vive en otra rama): muestra `shown` filas
  // y ofrece "Mostrar N más" con N = min(step, restantes).
  function pageInfo(total, shown, step = 10) {
    const visible = Math.max(0, Math.min(total, shown));
    return { visible, remaining: total - visible, next: Math.min(step, total - visible) };
  }

  /* ------------------------------------------------------------ UI */
  let modal = null; let returnFocus = null; let initialized = false;
  let state = { phase: 'idle', result: null, view: [], scanId: null, progress: null, message: '', path: '' };
  let pages = { files: 10, ext: 10 };
  let unsubscribe = [];
  let resizeObserver = null;

  const api = () => (root && root.rog) || {};
  function el(tag, attrs, content) {
    const node = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v; else node.setAttribute(k, v === true ? '' : String(v));
    }
    if (content != null) node.textContent = String(content);
    return node;
  }
  const $ = (sel) => modal.querySelector(sel);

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

  function build() {
    if (modal) return;
    modal = el('div', { id: 'disk-usage-modal', class: 'modal hidden', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'du-title' });
    const card = el('div', { class: 'modal-card du-card' });
    card.append(
      el('h3', { id: 'du-title' }),
      el('p', { class: 'sub', id: 'du-intro' }),
      el('div', { class: 'du-actions' }),
      el('p', { class: 'du-status', id: 'du-status', role: 'status', 'aria-live': 'polite' }),
      el('div', { id: 'du-body' }),
      el('button', { class: 'ghost modal-close', type: 'button', id: 'du-close' }),
    );
    modal.appendChild(card);
    document.body.appendChild(modal);
    $('#du-close').addEventListener('click', close);
    modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
    modal.addEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    const inField = e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
    if ((e.key === 'Backspace' && !inField) || (e.key === 'ArrowUp' && e.altKey)) {
      if (state.phase === 'done' && state.view.length) { e.preventDefault(); goTo(state.view.length - 1); }
      return;
    }
    if (e.key === 'Tab') { // foco atrapado dentro del modal
      const focusables = [...modal.querySelectorAll('button:not([disabled]), [tabindex="0"]')].filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0]; const last = focusables[focusables.length - 1];
      if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    }
  }

  function render() {
    if (!modal) return;
    $('#du-title').textContent = text('title');
    $('#du-intro').textContent = text('intro') + ' ' + text('scope');
    $('#du-close').textContent = text('close');
    const actions = $('.du-actions');
    actions.textContent = '';
    if (state.phase === 'scanning') {
      const b = el('button', { class: 'ghost', type: 'button', id: 'du-cancel' }, text('cancel'));
      b.addEventListener('click', cancelScan);
      actions.appendChild(b);
    } else {
      const b = el('button', { class: 'ghost', type: 'button', id: 'du-pick' }, text(state.result ? 'again' : 'pick'));
      b.addEventListener('click', pickAndScan);
      actions.appendChild(b);
    }
    const status = $('#du-status');
    if (state.phase === 'scanning') {
      const p = state.progress || {};
      status.textContent = text('scanning', { path: state.path }) + ' ' + text('progress', {
        entries: fmtCount(p.entries || 0), size: fmtBytes(p.bytes || 0), secs: (p.elapsed_s || 0).toFixed(1) });
      status.title = p.current || '';
    } else {
      status.textContent = state.message || '';
      status.title = '';
    }
    renderBody();
  }

  function renderBody() {
    const body = $('#du-body');
    body.textContent = '';
    const res = state.result;
    if (!res || state.phase === 'scanning') return;
    const notes = el('ul', { class: 'du-notes' });
    const add = (msg, cls) => notes.appendChild(el('li', cls ? { class: cls } : null, msg));
    add(text('summary', { size: fmtBytes(res.total_bytes), files: fmtCount(res.files), dirs: fmtCount(res.dirs),
      secs: Number(res.elapsed_s || 0).toFixed(1) }));
    if (res.partial) add(text('partial_' + (['time', 'entries', 'cancelled'].includes(res.stop_reason) ? res.stop_reason : 'cancelled')), 'du-warn');
    const errs = ((res.errors && res.errors.permission) || 0) + ((res.errors && res.errors.other) || 0);
    if (errs) add(text('errors', { n: fmtCount(errs) }), 'du-warn');
    const mounts = res.skipped && res.skipped.mount_count;
    if (mounts) add(text('mounts', { n: fmtCount(mounts) }));
    body.appendChild(notes);

    // migas de pan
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
      const up = el('button', { type: 'button', class: 'ghost du-up', 'aria-label': text('up'), title: text('up') }, '..');
      up.addEventListener('click', () => goTo(state.view.length - 1));
      crumbs.prepend(up);
    }
    body.appendChild(crumbs);

    const current = n;
    const currentPath = joinPath(res.root, names);
    const layout = el('div', { class: 'du-layout' });
    const mapWrap = el('div', { class: 'du-map-wrap' });
    const map = el('div', { class: 'du-map', role: 'group', 'aria-label': text('map_label', { path: currentPath }) });
    mapWrap.append(map, el('p', { class: 'du-hint' }, text('hint')));
    const side = el('div', { class: 'du-side' });
    layout.append(mapWrap, side);
    body.appendChild(layout);
    drawMap(map, current, names);
    if (resizeObserver) { resizeObserver.disconnect(); resizeObserver.observe(map); }
    renderSide(side, res, currentPath);
  }

  function blockLabel(node) {
    if (node.kind === 'other') return text('other', { n: fmtCount(node.count || 0) });
    return node.name;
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
    const blocks = layoutTreemap(current, { x: 0, y: 0, w: width + 1, h: height + 1 });
    const total = current.size || 1;
    for (const b of blocks) {
      const node = b.node;
      const nodeNames = names.concat(b.path.map((_, k) => nodeAt(current, b.path.slice(0, k + 1)).name));
      const fullPath = node.kind === 'other' ? joinPath(res.root, names) : joinPath(res.root, nodeNames);
      const pct = ((node.size / total) * 100).toFixed(1);
      const tip = `${node.kind === 'other' ? blockLabel(node) + ' — ' + fullPath : fullPath}\n${fmtBytes(node.size)} · ${pct} %`
        + (node.truncated || node.collapsed ? '\n' + text('not_detailed') : '');
      const drillable = node.kind === 'dir' && Array.isArray(node.children) && node.children.length > 0;
      // nivel 1: botones (Tab + Enter); niveles internos: solo ratón (el teclado entra por su padre)
      const tag = b.depth === 1 ? 'button' : 'div';
      const blk = el(tag, {
        class: `du-blk du-${node.kind} du-d${Math.min(b.depth, 3)}${b.header ? ' du-has-head' : ''}`,
        type: tag === 'button' ? 'button' : null,
        title: tip,
        'aria-label': tag === 'button' ? `${blockLabel(node)}, ${fmtBytes(node.size)}, ${pct} %` : null,
        'aria-disabled': tag === 'button' && !drillable ? 'true' : null,
      });
      blk.style.left = b.x + 'px'; blk.style.top = b.y + 'px';
      blk.style.width = b.w + 'px'; blk.style.height = b.h + 'px';
      if (b.header || (b.w > 56 && b.h > 30)) {
        const lab = el('span', { class: 'du-lab' }, blockLabel(node));
        if (!b.header && b.h > 30) lab.appendChild(el('small', null, fmtBytes(node.size)));
        else if (b.header && b.w > 120) lab.appendChild(el('small', null, ' ' + fmtBytes(node.size)));
        blk.appendChild(lab);
      }
      if (drillable) {
        const path = state.view.concat(b.path);
        blk.addEventListener('click', (e) => { e.stopPropagation(); drill(path); });
      }
      map.appendChild(blk);
    }
  }

  function renderSide(side, res, currentPath) {
    const files = filesUnder(res.top_files, currentPath);
    side.appendChild(el('h4', null, text('files_here')));
    if (!files.length) side.appendChild(el('p', { class: 'du-empty' }, text('none_here')));
    else side.appendChild(pagedList(files, 'files', (f) => {
      const li = el('li');
      const rel = f.path.slice(currentPath === '/' ? 1 : currentPath.length + 1);
      li.append(el('span', { class: 'du-name', title: f.path }, rel), el('span', { class: 'du-num' }, fmtBytes(f.size)));
      return li;
    }));
    side.appendChild(el('h4', null, text('by_ext')));
    const rows = (res.extensions || []).slice();
    const otherExt = res.extensions_other;
    if (otherExt && otherExt.kinds) rows.push({ ext: null, bytes: otherExt.bytes, count: otherExt.count, kinds: otherExt.kinds });
    side.appendChild(pagedList(rows, 'ext', (r) => {
      const li = el('li');
      const label = r.ext === null ? text('ext_other', { n: r.kinds }) : r.ext ? '.' + r.ext : text('no_ext');
      li.append(el('span', { class: 'du-name', title: text('count', { n: fmtCount(r.count) }) }, label),
        el('span', { class: 'du-num' }, fmtBytes(r.bytes)));
      return li;
    }));
  }

  function pagedList(items, key, row) {
    const wrap = el('div');
    const list = el('ol', { class: 'du-list' });
    const info = pageInfo(items.length, pages[key]);
    items.slice(0, info.visible).forEach((it) => list.appendChild(row(it)));
    wrap.appendChild(list);
    if (info.remaining > 0) {
      const more = el('button', { type: 'button', class: 'ghost du-more' }, text('more', { n: info.next }));
      more.addEventListener('click', () => {
        pages[key] += 10;
        const focusIndex = info.visible;
        render();
        // el foco sigue en la primera fila nueva o en el nuevo botón
        const lists = modal.querySelectorAll('.du-list');
        const target = lists[key === 'files' ? 0 : lists.length - 1];
        const next = target && target.children[focusIndex] && target.children[focusIndex].querySelector('.du-name');
        if (next) { next.setAttribute('tabindex', '-1'); next.focus(); }
      });
      wrap.appendChild(more);
    }
    return wrap;
  }

  function drill(path) {
    state.view = path;
    pages.files = 10;
    render();
    const first = modal.querySelector('.du-map button');
    if (first) first.focus();
  }

  function goTo(level) {
    state.view = state.view.slice(0, level);
    pages.files = 10;
    render();
    const first = modal.querySelector('.du-map button') || modal.querySelector('#du-pick');
    if (first) first.focus();
  }

  async function pickAndScan() {
    const rog = api();
    if (typeof rog.diskUsagePickFolder !== 'function' || typeof rog.diskUsageStart !== 'function') {
      state.message = errorText('unavailable'); render(); return;
    }
    const picked = await rog.diskUsagePickFolder();
    if (!picked || !picked.ok || !picked.path) return;
    const res = await rog.diskUsageStart(picked.path);
    if (!res || !res.ok) { state.message = errorText(res && res.reason); render(); return; }
    state = { ...state, phase: 'scanning', scanId: res.id, path: res.path, progress: null, message: '' };
    render();
    const cancelBtn = $('#du-cancel');
    if (cancelBtn) cancelBtn.focus();
  }

  function cancelScan() {
    const rog = api();
    if (typeof rog.diskUsageCancel === 'function') rog.diskUsageCancel();
  }

  function onProgress(p) {
    if (!p || p.id !== state.scanId || state.phase !== 'scanning') return;
    state.progress = p;
    if (modal && !modal.classList.contains('hidden')) {
      const status = $('#du-status');
      status.textContent = text('scanning', { path: state.path }) + ' ' + text('progress', {
        entries: fmtCount(p.entries), size: fmtBytes(p.bytes), secs: Number(p.elapsed_s || 0).toFixed(1) });
      status.title = p.current || '';
    }
  }

  function onDone(d) {
    if (!d || d.id !== state.scanId) return;
    const hadFocus = modal && modal.contains(document.activeElement);
    if (d.ok && d.result) {
      state = { ...state, phase: 'done', result: d.result, view: [], message: '' };
      pages = { files: 10, ext: 10 };
    } else {
      state = { ...state, phase: state.result ? 'done' : 'idle', message: errorText(d.reason) };
    }
    render();
    if (hadFocus) { const f = modal.querySelector('.du-map button') || $('#du-pick'); if (f) f.focus(); }
  }

  function init() {
    if (initialized || !root || typeof document === 'undefined') return;
    initialized = true;
    const rog = api();
    if (typeof rog.onDiskUsageProgress === 'function') unsubscribe.push(rog.onDiskUsageProgress(onProgress));
    if (typeof rog.onDiskUsageDone === 'function') unsubscribe.push(rog.onDiskUsageDone(onDone));
    if (root.i18n && typeof root.i18n.onChange === 'function') root.i18n.onChange(() => { if (modal && !modal.classList.contains('hidden')) render(); });
    const btn = document.getElementById('disk-usage-open');
    if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); open(btn); });
    if (typeof root.ResizeObserver === 'function') {
      let lastW = 0;
      resizeObserver = new root.ResizeObserver((entries) => {
        const w = Math.floor(entries[0] && entries[0].contentRect ? entries[0].contentRect.width : 0);
        if (w && Math.abs(w - lastW) > 4 && state.phase === 'done') { lastW = w; renderBody(); }
      });
    }
  }

  function open(trigger) {
    init(); build();
    if (modal.classList.contains('hidden')) returnFocus = trigger || document.activeElement;
    modal.classList.remove('hidden');
    render();
    const f = $('#du-pick') || $('#du-cancel');
    if (f) f.focus();
  }

  // Cerrar no deja un escaneo corriendo en segundo plano: se cancela.
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    if (state.phase === 'scanning') cancelScan();
    modal.classList.add('hidden');
    if (resizeObserver) resizeObserver.disconnect();
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);
  const exported = { squarify, layoutTreemap, fmtBytes, fmtCount, nodeAt, joinPath, filesUnder, pageInfo, TEXT, init, open, close };
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  if (root) root.RogDiskUsage = exported;
  if (root && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : null);
