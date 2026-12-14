"""Disk space view for the TUI (key w): the same read-only scanner as the desktop
app's WizTree-like view, drawn as a list of bars.

The scan runs in a background thread (``disk_usage.DiskScanner``) so the TUI keeps
refreshing; closing the view or quitting cancels it. Each row says how much is yours
and how much belongs to the system (POSIX: owner uid; Windows: inside your profile).
Nothing here deletes or moves anything: moving to the trash stays in the desktop app,
which asks before it does.

Keys inside the view (all work on Windows too, where the console drops arrow keys):
  ↑/↓ or k/j   move          Enter or → or o   open the folder
  ← or b       go up          y                 by folder ↔ by file type
  r            scan again     Esc or w          close
"""

from __future__ import annotations

import os
import threading

from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from . import disk_usage

UP, DOWN, LEFT, RIGHT, ENTER = "UP", "DOWN", "LEFT", "RIGHT", "ENTER"
ESC = "\x1b"
LANGS = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")
BAR_WIDTH = 24
MAX_SECONDS = 90.0

# Same file types as desktop/renderer/disk-usage.js (CATEGORY_EXTS).
CATEGORY_EXTS = {
    "video": "mp4 mkv avi mov webm m4v wmv flv mpg mpeg m2ts mts vob 3gp ogv",
    "image": "jpg jpeg png gif webp bmp tif tiff heic heif avif cr2 cr3 nef arw dng orf rw2 raf svg psd xcf kra ico exr hdr",
    "audio": "mp3 flac wav ogg oga opus m4a aac wma aiff aif alac mid midi ape",
    "document": "pdf doc docx odt rtf txt md xls xlsx ods csv ppt pptx odp epub mobi djvu tex",
    "archive": "zip rar 7z tar gz tgz bz2 xz zst lz4 lzma cab deb rpm pkg apk appimage flatpak snap whl jar",
    "disk": "iso img qcow2 vdi vmdk vhd vhdx dmg wim",
    "code": ("py js mjs cjs ts tsx jsx rs c h cpp hpp cc java kt go rb php cs swift sh json yaml yml toml xml "
             "html css scss sql db sqlite sqlite3 ipynb lock log pyc class npy npz parquet h5 gguf safetensors "
             "ckpt pt pth onnx"),
    "program": "so dll exe msi dylib sys ko o a lib node wasm pak",
}
_EXT_CATEGORY = {ext: cat for cat, exts in CATEGORY_EXTS.items() for ext in exts.split()}


def category_of(ext: str) -> str:
    return _EXT_CATEGORY.get((ext or "").lower(), "other")


def human_size(n: int | float) -> str:
    """1536 -> '1.5 KB'; decimal-free for bytes. Units are powers of 1024, like the desktop view."""
    n = float(n or 0)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or unit == "TB":
            return f"{int(n)} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


def type_rows(result: dict) -> list[dict]:
    """Rows of the "by file type" view: one per type, biggest first."""
    groups: dict[str, dict] = {}
    for row in result.get("extensions") or []:
        size = int(row.get("bytes") or 0)
        if size <= 0:
            continue
        cat = category_of(row.get("ext", "")) if row.get("ext") else "other"
        g = groups.setdefault(cat, {"cat": cat, "size": 0, "count": 0, "exts": []})
        g["size"] += size
        g["count"] += int(row.get("count") or 0)
        g["exts"].append(row.get("ext") or "")
    other = result.get("extensions_other") or {}
    if other.get("bytes"):
        g = groups.setdefault("other", {"cat": "other", "size": 0, "count": 0, "exts": []})
        g["size"] += int(other["bytes"])
        g["count"] += int(other.get("count") or 0)
    return sorted(groups.values(), key=lambda g: (-g["size"], g["cat"]))


class DiskMode:
    """State of the disk view. ``handle(key)`` and ``view()`` never block."""

    def __init__(self, scanner_factory=None):
        self._factory = scanner_factory or (lambda root, **kw: disk_usage.DiskScanner(root, **kw))
        self.is_open = False
        self.root = os.path.expanduser("~")
        self.by_type = False
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._cancel = threading.Event()
        self._progress: dict | None = None
        self._result: dict | None = None
        self._error: str | None = None
        self._stack: list[dict] = []   # folders opened, root first
        self._selected = 0

    # ------------------------------------------------------------------ scan
    def _start_scan(self) -> None:
        self.cancel()
        cancel = threading.Event()
        self._cancel = cancel
        with self._lock:
            self._progress, self._result, self._error = {}, None, None
            self._stack, self._selected = [], 0

        def progress(payload):
            with self._lock:
                if not cancel.is_set():
                    self._progress = payload

        def worker():
            try:
                scanner = self._factory(self.root, cancel=cancel.is_set, progress=progress,
                                        max_seconds=MAX_SECONDS)
                result = scanner.scan()
                err = None
            except disk_usage.ScanError as exc:
                result, err = None, getattr(exc, "reason", None) or "unreadable"
            except Exception:
                result, err = None, "unreadable"
            with self._lock:
                if cancel.is_set() and result is None:
                    return
                self._result, self._error = result, err
                self._progress = None
                if result:
                    self._stack = [result["tree"]]

        self._thread = threading.Thread(target=worker, name="disk-scan", daemon=True)
        self._thread.start()

    def cancel(self) -> None:
        self._cancel.set()

    @property
    def scanning(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    # ------------------------------------------------------------------ keys
    def open(self, root: str | None = None) -> None:
        if root:
            self.root = root
        self.is_open = True
        if self._result is None and not self.scanning:
            self._start_scan()

    def close(self) -> None:
        self.is_open = False

    def shutdown(self) -> None:
        self.cancel()
        self.is_open = False

    def _rows(self) -> list[dict]:
        if self.by_type:
            return type_rows(self._result or {})
        if not self._stack:
            return []
        return [c for c in self._stack[-1].get("children") or [] if c.get("size", 0) > 0 or c.get("kind") != "other"]

    def handle(self, key: str) -> None:
        if key in (ESC, "w"):
            self.close()
            return
        if key == "r":
            self._start_scan()
            return
        if key == "y":
            self.by_type = not self.by_type
            self._selected = 0
            return
        with self._lock:
            rows = self._rows()
            if key in (UP, "k"):
                self._selected = max(0, self._selected - 1)
            elif key in (DOWN, "j"):
                self._selected = min(max(0, len(rows) - 1), self._selected + 1)
            elif key in (ENTER, RIGHT, "o") and not self.by_type and rows:
                node = rows[min(self._selected, len(rows) - 1)]
                if node.get("kind") == "dir" and node.get("children"):
                    self._stack.append(node)
                    self._selected = 0
            elif key in (LEFT, "b") and not self.by_type and len(self._stack) > 1:
                child = self._stack.pop()
                kids = self._stack[-1].get("children") or []
                self._selected = next((i for i, n in enumerate(kids) if n is child), 0)

    # ------------------------------------------------------------------ view
    def view(self) -> dict:
        """Plain data for disk_panel() (and tests)."""
        with self._lock:
            result = self._result
            path = self.root
            if result and self._stack:
                path = os.path.join(result["root"], *[n["name"] for n in self._stack[1:]])
            rows = self._rows()
            parent = (self._stack[-1] if self._stack else None)
            return {
                "scanning": self._progress is not None and result is None and self._error is None,
                "progress": dict(self._progress or {}),
                "error": self._error,
                "by_type": self.by_type,
                "path": path,
                "depth": max(0, len(self._stack) - 1),
                "total": (result or {}).get("total_bytes", 0),
                "mine": (result or {}).get("mine_bytes", 0),
                "partial": bool((result or {}).get("partial")),
                "stop_reason": (result or {}).get("stop_reason"),
                "parent_size": (parent or {}).get("size") or (result or {}).get("total_bytes") or 0,
                "rows": rows,
                "selected": min(self._selected, max(0, len(rows) - 1)),
                "ready": result is not None,
            }


def _bar(fraction: float, mine_fraction: float, width: int, th: dict) -> Text:
    """Bar of `width` cells: solid for your share, shaded for the system's."""
    fraction = max(0.0, min(1.0, fraction))
    mine_fraction = max(0.0, min(1.0, mine_fraction))
    filled = round(fraction * width)
    mine = min(filled, round(fraction * mine_fraction * width))
    bar = Text()
    bar.append("█" * mine, style=th.get("accent", "cyan"))
    bar.append("▒" * (filled - mine), style="grey50")
    bar.append("·" * (width - filled), style="grey23")
    return bar


def disk_panel(view: dict, t, th: dict, width: int, height: int | None = None) -> Panel:
    title = Text(f" {t('dk.title')} ", style=th.get("title", "bold"))
    body = Table.grid(expand=True, padding=(0, 1))
    body.add_column(no_wrap=True, overflow="ellipsis", ratio=1)
    head = Text(view["path"], style="bold")
    if view["by_type"]:
        head = Text(t("dk.by_type"), style="bold")
    body.add_row(head)
    if view["error"]:
        key = "dk.err." + view["error"]
        body.add_row(Text(t(key if key in LABELS else "dk.err.unreadable"), style="bold red"))
    elif view["scanning"]:
        p = view["progress"]
        body.add_row(Text(t("dk.scanning", entries=f"{p.get('entries', 0):,}", size=human_size(p.get("bytes", 0)),
                            s=int(p.get("elapsed_s") or 0)), style="yellow"))
        if p.get("current"):
            body.add_row(Text(p["current"], style="grey58"))
    elif view["ready"]:
        total, mine = view["total"], view["mine"]
        line = Text(t("dk.totals", total=human_size(total), mine=human_size(mine),
                      system=human_size(max(0, total - mine))), style="grey70")
        if view["partial"]:
            line.append("  " + t("dk.partial"), style="yellow")
        body.add_row(line)
        legend = Text() if not view["by_type"] else Text(" ")
        if not view["by_type"]:  # a file type has no owner split
            legend.append("█", style=th.get("accent", "cyan"))
            legend.append(f" {t('dk.mine')}   ")
            legend.append("▒", style="grey50")
            legend.append(f" {t('dk.system')}")
        body.add_row(legend)
        body.add_row(Text(""))
        rows = view["rows"]
        size_rows = max(3, (height or 30) - 9)
        sel = view["selected"]
        start = max(0, min(sel - size_rows // 2, len(rows) - size_rows))
        bar_w = max(8, min(BAR_WIDTH, width // 5))
        parent = view["parent_size"] or 1
        table = Table.grid(expand=True, padding=(0, 1))
        table.add_column(width=1, no_wrap=True)
        table.add_column(width=bar_w, no_wrap=True)
        table.add_column(width=6, no_wrap=True, justify="right")
        table.add_column(width=9, no_wrap=True, justify="right")
        table.add_column(ratio=1, no_wrap=True, overflow="ellipsis")
        if not rows:
            table.add_row("", "", "", "", Text(t("dk.empty"), style="grey58"))
        for i, row in enumerate(rows[start:start + size_rows], start):
            size = row.get("size", 0)
            if view["by_type"]:
                name = Text(t("dk.cat_" + row["cat"]))
                exts = ", ".join("." + e for e in row["exts"][:6] if e)
                if exts:
                    name.append(f"  {exts}", style="grey58")
                share = size / (view["total"] or 1)
                bar = _bar(share, 1.0, bar_w, th)  # a type has no owner split: one solid bar
            else:
                kind = row.get("kind")
                if kind == "other":
                    name = Text(t("dk.other", n=f"{row.get('count', 0):,}"), style="grey58")
                elif kind == "dir":
                    name = Text(row["name"] + os.sep, style="bold")
                    if row.get("children"):
                        name.append("  ›", style="grey58")
                else:
                    name = Text(row["name"])
                share = size / parent
                bar = _bar(share, (row.get("mine", 0) / size) if size else 0.0, bar_w, th)
            pointer = Text("›" if i == sel else " ", style=th.get("key", "bold"))
            if i == sel:
                name.stylize("reverse")
            table.add_row(pointer, bar, Text(f"{share * 100:.1f}%", style="grey70"),
                          Text(human_size(size)), name)
        body.add_row(table)
    keys = Text(t("dk.keys_type") if view["by_type"] else t("dk.keys"), style=th.get("key", "bold"))
    return Panel(body, title=title, subtitle=keys, border_style=th.get("border", "white"))


def _L(*values: str) -> dict:
    return dict(zip(LANGS, values))


LABELS = {
    "dk.key": _L("disco", "disk", "disque", "disco", "disco", "磁盘", "ディスク", "디스크"),
    "dk.title": _L("ESPACIO EN DISCO", "DISK SPACE", "ESPACE DISQUE", "SPAZIO SU DISCO", "ESPAÇO EM DISCO",
                   "磁盘空间", "ディスク容量", "디스크 공간"),
    "dk.help": _L("ver qué ocupa espacio en el disco (solo lectura)", "see what takes up disk space (read-only)",
                  "voir ce qui occupe le disque (lecture seule)", "vedere cosa occupa il disco (sola lettura)",
                  "ver o que ocupa espaço no disco (só leitura)", "查看磁盘空间占用（只读）",
                  "ディスクを使っているものを見る（読み取り専用）", "디스크 공간을 차지하는 항목 보기(읽기 전용)"),
    "dk.scanning": _L("Analizando… {entries} elementos · {size} · {s} s",
                      "Scanning… {entries} items · {size} · {s} s",
                      "Analyse… {entries} éléments · {size} · {s} s",
                      "Analisi… {entries} elementi · {size} · {s} s",
                      "A analisar… {entries} itens · {size} · {s} s",
                      "正在扫描… {entries} 项 · {size} · {s} 秒",
                      "スキャン中… {entries} 件 · {size} · {s} 秒",
                      "분석 중… {entries}개 · {size} · {s}초"),
    "dk.totals": _L("{total} en total · {mine} tuyo · {system} del sistema",
                    "{total} in total · {mine} yours · {system} system",
                    "{total} au total · {mine} à vous · {system} système",
                    "{total} in totale · {mine} tuoi · {system} di sistema",
                    "{total} no total · {mine} seu · {system} do sistema",
                    "共 {total} · 你的 {mine} · 系统 {system}",
                    "合計 {total} · あなたの {mine} · システム {system}",
                    "총 {total} · 내 파일 {mine} · 시스템 {system}"),
    "dk.partial": _L("(análisis incompleto: se detuvo por tiempo)", "(partial scan: it stopped on the time limit)",
                     "(analyse partielle : arrêtée par la limite de temps)",
                     "(analisi parziale: fermata per limite di tempo)",
                     "(análise parcial: parou pelo limite de tempo)", "（扫描不完整：已达时间上限）",
                     "（部分スキャン：時間制限で停止）", "(부분 분석: 시간 제한으로 중지됨)"),
    "dk.mine": _L("tuyo", "yours", "à vous", "tuo", "seu", "你的", "あなたの", "내 것"),
    "dk.system": _L("del sistema", "system", "système", "di sistema", "do sistema", "系统", "システム", "시스템"),
    "dk.other": _L("{n} elementos más pequeños", "{n} smaller items", "{n} éléments plus petits",
                   "{n} elementi più piccoli", "{n} itens mais pequenos", "{n} 个较小项目", "{n} 件の小さい項目",
                   "더 작은 항목 {n}개"),
    "dk.empty": _L("Carpeta vacía", "Empty folder", "Dossier vide", "Cartella vuota", "Pasta vazia", "空文件夹",
                   "空のフォルダー", "빈 폴더"),
    "dk.by_type": _L("Por tipo de archivo", "By file type", "Par type de fichier", "Per tipo di file",
                     "Por tipo de ficheiro", "按文件类型", "ファイルの種類別", "파일 형식별"),
    "dk.keys": _L("↑↓/jk mover · Enter/o abrir · ←/b subir · y por tipo · r analizar · Esc cerrar",
                  "↑↓/jk move · Enter/o open · ←/b up · y by type · r rescan · Esc close",
                  "↑↓/jk déplacer · Entrée/o ouvrir · ←/b remonter · y par type · r analyser · Échap fermer",
                  "↑↓/jk muovi · Invio/o apri · ←/b su · y per tipo · r rianalizza · Esc chiudi",
                  "↑↓/jk mover · Enter/o abrir · ←/b subir · y por tipo · r analisar · Esc fechar",
                  "↑↓/jk 移动 · Enter/o 打开 · ←/b 上一级 · y 按类型 · r 重新扫描 · Esc 关闭",
                  "↑↓/jk 移動 · Enter/o 開く · ←/b 上へ · y 種類別 · r 再スキャン · Esc 閉じる",
                  "↑↓/jk 이동 · Enter/o 열기 · ←/b 위로 · y 형식별 · r 다시 분석 · Esc 닫기"),
    "dk.keys_type": _L("↑↓/jk mover · y por carpeta · r analizar · Esc cerrar",
                       "↑↓/jk move · y by folder · r rescan · Esc close",
                       "↑↓/jk déplacer · y par dossier · r analyser · Échap fermer",
                       "↑↓/jk muovi · y per cartella · r rianalizza · Esc chiudi",
                       "↑↓/jk mover · y por pasta · r analisar · Esc fechar",
                       "↑↓/jk 移动 · y 按文件夹 · r 重新扫描 · Esc 关闭",
                       "↑↓/jk 移動 · y フォルダー別 · r 再スキャン · Esc 閉じる",
                       "↑↓/jk 이동 · y 폴더별 · r 다시 분석 · Esc 닫기"),
    "dk.err.missing": _L("La carpeta no existe.", "The folder does not exist.", "Le dossier n’existe pas.",
                         "La cartella non esiste.", "A pasta não existe.", "文件夹不存在。", "フォルダーがありません。",
                         "폴더가 없습니다."),
    "dk.err.unreadable": _L("No se pudo leer la carpeta.", "The folder could not be read.",
                            "Impossible de lire le dossier.", "Impossibile leggere la cartella.",
                            "Não foi possível ler a pasta.", "无法读取文件夹。", "フォルダーを読み取れません。",
                            "폴더를 읽을 수 없습니다."),
    "dk.err.not_directory": _L("Eso no es una carpeta.", "That is not a folder.", "Ce n’est pas un dossier.",
                               "Non è una cartella.", "Isso não é uma pasta.", "这不是文件夹。",
                               "フォルダーではありません。", "폴더가 아닙니다."),
    "dk.err.virtual_fs": _L("Esa carpeta es del sistema virtual (/proc, /sys…) y no se analiza.",
                            "That folder is a virtual system tree (/proc, /sys…) and is not scanned.",
                            "Ce dossier est un arbre système virtuel (/proc, /sys…) et n’est pas analysé.",
                            "Quella cartella è un albero di sistema virtuale (/proc, /sys…) e non viene analizzata.",
                            "Essa pasta é uma árvore virtual do sistema (/proc, /sys…) e não é analisada.",
                            "该文件夹是虚拟系统目录（/proc、/sys…），不扫描。",
                            "仮想システムツリー（/proc、/sys…）のためスキャンしません。",
                            "가상 시스템 트리(/proc, /sys…)라서 분석하지 않습니다."),
    "dk.cat_video": _L("Vídeo", "Video", "Vidéo", "Video", "Vídeo", "视频", "動画", "동영상"),
    "dk.cat_image": _L("Imágenes", "Images", "Images", "Immagini", "Imagens", "图片", "画像", "이미지"),
    "dk.cat_audio": _L("Audio", "Audio", "Audio", "Audio", "Áudio", "音频", "オーディオ", "오디오"),
    "dk.cat_document": _L("Documentos", "Documents", "Documents", "Documenti", "Documentos", "文档", "文書", "문서"),
    "dk.cat_archive": _L("Comprimidos", "Archives", "Archives", "Archivi", "Arquivos compactados", "压缩包",
                         "圧縮ファイル", "압축 파일"),
    "dk.cat_disk": _L("Imágenes de disco y VM", "Disk images and VMs", "Images disque et VM",
                      "Immagini disco e VM", "Imagens de disco e VM", "磁盘映像和虚拟机", "ディスクイメージと VM",
                      "디스크 이미지 및 VM"),
    "dk.cat_code": _L("Código y datos", "Code and data", "Code et données", "Codice e dati", "Código e dados",
                      "代码和数据", "コードとデータ", "코드 및 데이터"),
    "dk.cat_program": _L("Programas y librerías", "Programs and libraries", "Programmes et bibliothèques",
                         "Programmi e librerie", "Programas e bibliotecas", "程序和库", "プログラムとライブラリ",
                         "프로그램 및 라이브러리"),
    "dk.cat_other": _L("Otros", "Other", "Autres", "Altro", "Outros", "其他", "その他", "기타"),
}
