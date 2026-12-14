"""TUI process view (key o): every process, sorted by CPU or RAM, with a detail pane.

Keys: up/down or j/k move, [ and ] page, s switches the sort (CPU <-> RAM), Enter opens or
closes the detail of the selected process, t asks to end the selected process (SIGTERM) and
K to force it (SIGKILL), both with a y/n confirmation; Esc, Space, a right click or o closes. With the mouse: a click on a
row selects it and a second click opens its detail, a click on the CPU or RAM header sorts
by it, the wheel scrolls.

The rows come from the sample of the main loop (ProcReader.table() on Linux, the top CPU and
top RAM lists elsewhere), so the view adds no /proc walk of its own; only the detail of the
selected process reads /proc/<pid>.
"""

import os
import signal

from rich.panel import Panel
from rich.text import Text

from .keys import DOWN, ENTER, ESC, UP

SORTS = ("cpu", "mem")
WHEEL_STEP = 3

# Fixed column widths (cells) so the mouse can tell the CPU header from the RAM header.
PID_W, BAR_W, CPU_W, MEM_W = 7, 8, 7, 9


def merge_rows(procs: list[dict] | None, procs_mem: list[dict] | None) -> list[dict]:
    """Rows for readers without table() (Windows, macOS): the top CPU list plus the top RAM
    list, one row per pid."""
    out: dict[int, dict] = {}
    for row in procs or ():
        out[row["pid"]] = dict(row)
    for row in procs_mem or ():
        out.setdefault(row["pid"], {"pid": row["pid"], "name": row.get("name"), "cpu": 0.0,
                                    "mem_mb": row.get("mem_mb")})
    return list(out.values())


def sort_rows(rows: list[dict], key: str) -> list[dict]:
    field = "mem_mb" if key == "mem" else "cpu"
    other = "cpu" if key == "mem" else "mem_mb"
    return sorted(rows, key=lambda r: (r.get(field) or 0, r.get(other) or 0, -r["pid"]),
                  reverse=True)


CMD_MIN_W = 30  # with a name column at least this wide, the command line follows the name


def kill_process(pid: int, force: bool = False) -> str:
    """Send SIGTERM (or SIGKILL with force) to `pid`: "ok", "denied", "gone" or "refused".
    Never pid 0/1 or this process itself; no sudo: another user's process is "denied"."""
    if not isinstance(pid, int) or pid <= 1 or pid == os.getpid():
        return "refused"
    sig = getattr(signal, "SIGKILL", signal.SIGTERM) if force else signal.SIGTERM
    try:
        os.kill(pid, sig)
    except ProcessLookupError:
        return "gone"
    except PermissionError:
        return "denied"
    except OSError:
        return "denied"
    return "ok"


class ProcView:
    def __init__(self, detail_reader=None, cmd_reader=None, killer=kill_process):
        self.is_open = False
        self.sort = "cpu"
        self.selected_pid: int | None = None
        self.index = 0
        self.top = 0
        self.show_detail = False
        self.page = 20  # rows on screen; ui.build() tells us the real figure
        self._rows: list[dict] = []
        self._detail_reader = detail_reader
        self._cmd_reader = cmd_reader
        self._cmds: dict[int, str] = {}  # pid -> command line, read once per process
        self._killer = killer
        self.confirm: dict | None = None  # {"pid", "name", "force"} while asking y/n
        self.notice: tuple[str, dict] | None = None  # (i18n key, vars) after an attempt

    # --- state ---------------------------------------------------------------------------
    def open(self) -> None:
        self.is_open = True
        self.index = self.top = 0
        self.selected_pid = None
        self.show_detail = False

    def close(self) -> None:
        self.is_open = False
        self.show_detail = False
        self.confirm = None
        self.notice = None

    def ask_kill(self, force: bool) -> None:
        if self.selected_pid is None or not self._rows:
            return
        row = self._rows[self.index]
        self.confirm = {"pid": row["pid"], "name": row.get("name") or "?", "force": force}
        self.notice = None

    def _answer(self, key: str) -> None:
        ask, self.confirm = self.confirm, None
        if key not in ("y", "Y", "s", "S", ENTER):
            return
        result = self._killer(ask["pid"], ask["force"]) if self._killer else "refused"
        self.notice = ("pv.kill_" + result, {"pid": ask["pid"], "name": ask["name"]})

    def set_rows(self, rows: list[dict]) -> None:
        """New sample: keep the selection on the same pid when it is still there."""
        self._rows = sort_rows(rows, self.sort)
        self._follow()

    def _follow(self) -> None:
        if self.selected_pid is not None:
            for i, row in enumerate(self._rows):
                if row["pid"] == self.selected_pid:
                    self.index = i
                    break
        self._clamp()

    def _clamp(self) -> None:
        n = len(self._rows)
        self.index = max(0, min(self.index, n - 1)) if n else 0
        page = max(1, self.page)
        if self.index < self.top:
            self.top = self.index
        elif self.index >= self.top + page:
            self.top = self.index - page + 1
        self.top = max(0, min(self.top, max(0, n - page)))
        self.selected_pid = self._rows[self.index]["pid"] if n else None

    def move(self, delta: int) -> None:
        self.index += delta
        self._clamp()

    def select(self, index: int) -> None:
        """Mouse click on a row: the first click selects, a second click on the same row
        opens or closes the detail."""
        if not 0 <= index < len(self._rows):
            return
        if index == self.index and self.selected_pid == self._rows[index]["pid"]:
            self.show_detail = not self.show_detail
        else:
            self.index = index
            self._clamp()

    def set_sort(self, key: str) -> None:
        if key in SORTS and key != self.sort:
            self.sort = key
            self._rows = sort_rows(self._rows, key)
            self._follow()

    def handle(self, key: str) -> None:
        if self.confirm is not None:
            self._answer(key)
            return
        self.notice = None
        if key in (ESC, "o", " "):
            self.close()
        elif key == "t":
            self.ask_kill(False)
        elif key == "K":
            self.ask_kill(True)
        elif key in (UP, "k"):
            self.move(-1)
        elif key in (DOWN, "j"):
            self.move(1)
        elif key == "[":
            self.move(-max(1, self.page))
        elif key == "]":
            self.move(max(1, self.page))
        elif key == "s":
            self.set_sort("mem" if self.sort == "cpu" else "cpu")
        elif key == ENTER:
            self.show_detail = not self.show_detail

    def view(self) -> dict:
        detail = None
        if self.show_detail and self.selected_pid is not None:
            reader = self._detail_reader
            detail = reader(self.selected_pid) if reader is not None else None
            if detail is None:
                detail = {"pid": self.selected_pid, "gone": reader is not None}
        cmds = {}
        if self._cmd_reader is not None:
            shown = self._rows[self.top:self.top + max(1, self.page)]
            alive = {row["pid"] for row in self._rows}
            self._cmds = {pid: cmd for pid, cmd in self._cmds.items() if pid in alive}
            for row in shown:
                pid = row["pid"]
                if pid not in self._cmds:
                    self._cmds[pid] = self._cmd_reader(pid)
                cmds[pid] = self._cmds[pid]
        return {"rows": self._rows, "index": self.index, "top": self.top, "sort": self.sort,
                "detail": detail, "cmds": cmds, "confirm": self.confirm, "notice": self.notice}


# --- drawing -------------------------------------------------------------------------------
def _bar(fraction: float, th: dict) -> Text:
    fraction = max(0.0, min(1.0, fraction))
    full = round(fraction * BAR_W)
    if fraction > 0 and full == 0:
        full = 1
    text = Text("█" * full, style=th["accent"])
    text.append("░" * (BAR_W - full), style="grey30")
    return text


def _ago(seconds: int | None, t) -> str:
    if seconds is None:
        return "—"
    if seconds < 3600:
        return t("pv.ago_m", n=max(1, seconds // 60))
    if seconds < 86400:
        return t("pv.ago_h", n=seconds // 3600)
    return t("pv.ago_d", n=seconds // 86400)


def detail_lines(detail: dict, t) -> list[Text]:
    """Two to four lines about the selected process."""
    if detail.get("gone"):
        return [Text(t("pv.gone", pid=detail["pid"]), style="grey58")]
    if "cmd" not in detail:
        return [Text(t("pv.no_detail"), style="grey58")]
    lines = [Text(detail.get("cmd") or f"[{detail.get('name', '')}]", style="bold")]
    facts = [
        (t("pv.user"), detail.get("user") or "—"),
        (t("pv.state"), detail.get("state") or "—"),
        (t("pv.threads"), "—" if detail.get("threads") is None else str(detail["threads"])),
        (t("pv.parent"), "—" if detail.get("ppid") is None else str(detail["ppid"])),
        (t("pv.started"), _ago(detail.get("started_s_ago"), t)),
        ("RAM", "—" if detail.get("rss_mb") is None else f"{detail['rss_mb']} MB"),
        ("Swap", "—" if detail.get("swap_mb") is None else f"{detail['swap_mb']} MB"),
    ]
    line = Text()
    for i, (label, value) in enumerate(facts):
        if i:
            line.append("  ·  ", style="grey30")
        line.append(label + " ", style="grey58")
        line.append(value)
    lines.append(line)
    return lines


def layout(width: int) -> dict:
    """Column spans (x, 0-based, relative to the panel's left edge) and the name width."""
    inner = max(20, width - 4)  # borders + one cell of padding each side
    name_w = max(8, inner - (PID_W + 1 + 1 + BAR_W + 1 + CPU_W + 1 + BAR_W + 1 + MEM_W))
    x = 2 + PID_W + 1 + name_w + 1
    cpu = (x, x + BAR_W + 1 + CPU_W)
    x = cpu[1] + 1
    mem = (x, x + BAR_W + 1 + MEM_W)
    return {"name_w": name_w, "cpu": cpu, "mem": mem}


def procs_panel(view: dict, t, th: dict, width: int, height: int | None = None):
    """The process screen. Returns (panel, rows_shown, detail_height)."""
    rows = view["rows"]
    detail = detail_lines(view["detail"], t) if view.get("detail") else []
    ask = view.get("confirm")
    if ask:
        line = Text(t("pv.kill_force_ask" if ask["force"] else "pv.kill_ask",
                      name=ask["name"], pid=ask["pid"]), style="bold yellow")
        line.append("   " + t("pv.kill_yn"), style="bold")
        detail = [line] + detail
    elif view.get("notice"):
        key, args = view["notice"]
        detail = [Text(t(key, **args), style="bold green" if key == "pv.kill_ok" else "bold yellow")] + detail
    detail_h = len(detail) + 1 if detail else 0  # + the rule above it
    page = max(1, (height if height is not None else 30) - 3 - detail_h)
    cols = layout(width)
    name_w = cols["name_w"]
    arrow = {k: (" ▼" if view["sort"] == k else "") for k in SORTS}

    head = Text()
    head.append(f"{'PID':>{PID_W}} ", style="grey62")
    head.append(f"{t('proc_name'):<{name_w}} "[:name_w + 1], style="grey62")
    cpu_label = ("CPU %" + arrow["cpu"]).rjust(BAR_W + 1 + CPU_W)
    mem_label = ("RAM" + arrow["mem"]).rjust(BAR_W + 1 + MEM_W)
    head.append(cpu_label + " ", style=th["key"] if arrow["cpu"] else "grey62")
    head.append(mem_label, style=th["key"] if arrow["mem"] else "grey62")

    top = view["top"]
    shown = rows[top:top + page]
    max_cpu = max((r.get("cpu") or 0 for r in rows), default=0) or 1
    max_mem = max((r.get("mem_mb") or 0 for r in rows), default=0) or 1
    body = Text()
    body.append_text(head)
    for i, row in enumerate(shown):
        body.append("\n")
        selected = top + i == view["index"]
        line = Text()
        # Selected row: a band in the theme's colours with bold text instead of a reverse video
        # that turned the coloured numbers into blocks; PID and RAM brighter on every row.
        line.append(f"{row['pid']:>{PID_W}} ", style="bold white" if selected else "grey78")
        name = (row.get("name") or "?")[:name_w]
        cell = Text(name, style="bold white" if selected else "")
        cmd = (view.get("cmds") or {}).get(row["pid"], "")
        if cmd and name_w >= CMD_MIN_W and name_w - len(name) > 3:
            cell.append("  " + cmd, style="grey70" if selected else "grey54")
        cell.truncate(name_w, overflow="ellipsis", pad=True)
        line.append_text(cell)
        line.append(" ")
        cpu = row.get("cpu") or 0
        line.append_text(_bar(cpu / max_cpu, th))
        line.append(f" {cpu:>{CPU_W - 1}.1f}%", style="bold " + th["accent"] if selected else th["accent"])
        line.append(" ")
        mem = row.get("mem_mb") or 0
        line.append_text(_bar(mem / max_mem, th))
        line.append(f" {mem:>{MEM_W - 3}} MB", style="bold white" if selected else "grey85")
        if selected:
            line = Text("▌", style=th["key"]) + line[1:] if line.plain.startswith(" ") else line
            line.stylize("on grey23")
        body.append_text(line)
    if not rows:
        body.append("\n")
        body.append(t("pv.empty"), style="grey58")
    if detail:
        body.append("\n")
        body.append("─" * max(1, width - 4), style="grey30")
        for line in detail:
            body.append("\n")
            line.truncate(max(1, width - 4), overflow="ellipsis")
            body.append_text(line)
    n = len(rows)
    subtitle = Text(t("pv.keys", a=min(n, top + 1), b=min(n, top + page), n=n), style="grey58")
    panel = Panel(body, title=Text(f" {t('processes')} ", style=th["title"]), subtitle=subtitle,
                  border_style=th["border"], height=None if height is None else max(4, height))
    return panel, page


def _L(*values: str) -> dict:
    return dict(zip(("es", "en", "fr", "it", "pt", "zh", "ja", "ko"), values))


LABELS = {
    "pv.key": _L("procesos", "processes", "processus", "processi", "processos", "进程",
                 "プロセス", "프로세스"),
    "pv.help": _L("procesos: todos, por CPU o RAM, con detalle (Enter) y mouse",
                  "processes: all of them, by CPU or RAM, with detail (Enter) and mouse",
                  "processus : tous, par CPU ou RAM, avec détail (Entrée) et souris",
                  "processi: tutti, per CPU o RAM, con dettaglio (Invio) e mouse",
                  "processos: todos, por CPU ou RAM, com detalhe (Enter) e rato",
                  "进程：全部，按 CPU 或内存排序，Enter 查看详情，支持鼠标",
                  "プロセス: 全件、CPU/RAM 順、Enter で詳細、マウス対応",
                  "프로세스: 전체, CPU 또는 RAM 순, Enter로 상세, 마우스 지원"),
    "pv.keys": _L("{a}-{b} de {n} · ↑↓ mover · s ordenar · Enter detalle · t terminar · K forzar · Esc/espacio/clic derecho volver",
                  "{a}-{b} of {n} · ↑↓ move · s sort · Enter detail · t end · K force · Esc/Space/right click back",
                  "{a}-{b} sur {n} · ↑↓ déplacer · s trier · Entrée détail · t terminer · K forcer · Échap/Espace/clic droit retour",
                  "{a}-{b} di {n} · ↑↓ sposta · s ordina · Invio dettaglio · t termina · K forza · Esc/Spazio/clic destro indietro",
                  "{a}-{b} de {n} · ↑↓ mover · s ordenar · Enter detalhe · t terminar · K forçar · Esc/Espaço/clique direito voltar",
                  "{a}-{b} / {n} · ↑↓ 移动 · s 排序 · Enter 详情 · t 结束 · K 强制 · Esc/空格/右键 返回",
                  "{a}-{b} / {n} · ↑↓ 移動 · s 並べ替え · Enter 詳細 · t 終了 · K 強制 · Esc/Space/右クリック 戻る",
                  "{a}-{b} / {n} · ↑↓ 이동 · s 정렬 · Enter 상세 · t 종료 · K 강제 · Esc/Space/우클릭 뒤로"),
    "pv.kill_ask": _L("¿Terminar «{name}» (PID {pid})?", "End \"{name}\" (PID {pid})?",
                      "Terminer « {name} » (PID {pid}) ?", "Terminare «{name}» (PID {pid})?",
                      "Terminar «{name}» (PID {pid})?", "结束“{name}”（PID {pid}）？",
                      "「{name}」(PID {pid}) を終了しますか？", "\"{name}\"(PID {pid})을(를) 종료할까요?"),
    "pv.kill_force_ask": _L("¿Forzar el cierre de «{name}» (PID {pid})? Puede perder datos sin guardar.",
                            "Force \"{name}\" (PID {pid}) to close? Unsaved data can be lost.",
                            "Forcer la fermeture de « {name} » (PID {pid}) ? Les données non enregistrées peuvent être perdues.",
                            "Forzare la chiusura di «{name}» (PID {pid})? I dati non salvati possono andare persi.",
                            "Forçar o fecho de «{name}» (PID {pid})? Dados não guardados podem perder-se.",
                            "强制关闭“{name}”（PID {pid}）？未保存的数据可能丢失。",
                            "「{name}」(PID {pid}) を強制終了しますか？未保存のデータは失われます。",
                            "\"{name}\"(PID {pid})을(를) 강제 종료할까요? 저장하지 않은 데이터가 사라질 수 있습니다."),
    "pv.kill_yn": _L("y sí · n no", "y yes · n no", "y oui · n non", "y sì · n no", "y sim · n não",
                     "y 是 · n 否", "y はい · n いいえ", "y 예 · n 아니요"),
    "pv.kill_ok": _L("Señal enviada a «{name}» (PID {pid}).", "Signal sent to \"{name}\" (PID {pid}).",
                     "Signal envoyé à « {name} » (PID {pid}).", "Segnale inviato a «{name}» (PID {pid}).",
                     "Sinal enviado a «{name}» (PID {pid}).", "已向“{name}”（PID {pid}）发送信号。",
                     "「{name}」(PID {pid}) にシグナルを送りました。", "\"{name}\"(PID {pid})에 신호를 보냈습니다."),
    "pv.kill_denied": _L("Sin permiso para cerrar «{name}»: es de otro usuario o del sistema.",
                         "No permission to end \"{name}\": it belongs to another user or the system.",
                         "Pas la permission de terminer « {name} » : il appartient à un autre utilisateur ou au système.",
                         "Nessun permesso per terminare «{name}»: appartiene a un altro utente o al sistema.",
                         "Sem permissão para terminar «{name}»: é de outro utilizador ou do sistema.",
                         "无权结束“{name}”：它属于其他用户或系统。",
                         "「{name}」を終了する権限がありません（他のユーザーまたはシステムのもの）。",
                         "\"{name}\"을(를) 종료할 권한이 없습니다(다른 사용자 또는 시스템 소유)."),
    "pv.kill_gone": _L("«{name}» (PID {pid}) ya había terminado.", "\"{name}\" (PID {pid}) had already ended.",
                       "« {name} » (PID {pid}) était déjà terminé.", "«{name}» (PID {pid}) era già terminato.",
                       "«{name}» (PID {pid}) já tinha terminado.", "“{name}”（PID {pid}）已经结束。",
                       "「{name}」(PID {pid}) は既に終了しています。", "\"{name}\"(PID {pid})은(는) 이미 종료되었습니다."),
    "pv.kill_refused": _L("Ese proceso no se cierra desde aquí.", "That process is not closed from here.",
                          "Ce processus ne se ferme pas d’ici.", "Quel processo non si chiude da qui.",
                          "Esse processo não se fecha daqui.", "此进程不能在这里关闭。",
                          "このプロセスはここからは終了できません。", "이 프로세스는 여기서 종료할 수 없습니다."),
    "pv.empty": _L("Leyendo procesos…", "Reading processes…", "Lecture des processus…",
                   "Lettura dei processi…", "A ler processos…", "正在读取进程…",
                   "プロセスを読み込み中…", "프로세스 읽는 중…"),
    "pv.gone": _L("El proceso {pid} ya terminó.", "Process {pid} has ended.",
                  "Le processus {pid} est terminé.", "Il processo {pid} è terminato.",
                  "O processo {pid} terminou.", "进程 {pid} 已结束。", "プロセス {pid} は終了しました。",
                  "프로세스 {pid}이(가) 종료되었습니다."),
    "pv.no_detail": _L("En este sistema solo hay nombre, CPU y RAM.",
                       "On this system there is only name, CPU and RAM.",
                       "Sur ce système, seuls le nom, le CPU et la RAM sont disponibles.",
                       "Su questo sistema ci sono solo nome, CPU e RAM.",
                       "Neste sistema só há nome, CPU e RAM.", "此系统仅提供名称、CPU 和内存。",
                       "このシステムでは名前・CPU・RAM のみです。",
                       "이 시스템에서는 이름, CPU, RAM만 있습니다."),
    "pv.user": _L("Usuario", "User", "Utilisateur", "Utente", "Utilizador", "用户", "ユーザー", "사용자"),
    "pv.state": _L("Estado", "State", "État", "Stato", "Estado", "状态", "状態", "상태"),
    "pv.threads": _L("Hilos", "Threads", "Threads", "Thread", "Threads", "线程", "スレッド", "스레드"),
    "pv.parent": _L("Padre", "Parent", "Parent", "Padre", "Pai", "父进程", "親", "부모"),
    "pv.started": _L("Inició", "Started", "Démarré", "Avviato", "Iniciado", "启动", "開始", "시작"),
    "pv.ago_m": _L("hace {n} min", "{n} min ago", "il y a {n} min", "{n} min fa", "há {n} min",
                   "{n} 分钟前", "{n} 分前", "{n}분 전"),
    "pv.ago_h": _L("hace {n} h", "{n} h ago", "il y a {n} h", "{n} h fa", "há {n} h",
                   "{n} 小时前", "{n} 時間前", "{n}시간 전"),
    "pv.ago_d": _L("hace {n} d", "{n} d ago", "il y a {n} j", "{n} g fa", "há {n} d",
                   "{n} 天前", "{n} 日前", "{n}일 전"),
    "pv.top": _L("Más CPU", "Top CPU", "Plus de CPU", "Più CPU", "Mais CPU", "CPU 最高",
                 "CPU 上位", "CPU 상위"),
}
