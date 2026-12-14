"""Fleet view of the TUI: `monitor --fleet` (docs/fleet/spec.md).

One card per server (state, CPU, RAM, fullest disk, hottest sensor, load,
uptime); Enter opens a server (its disks and top processes), `a` shows the
host key fingerprints of a new server for the user to compare and accept,
`r` tries again, Esc goes back, `q` quits. Read-only: nothing on a server can
be changed from here.

FleetView holds the screen state and answers keys without any I/O, so it is
tested directly; run() wires it to the keyboard, Rich Live and fleet_runner.
"""

import time

from rich.console import Group
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from . import fleet
from .keys import DOWN, ENTER, ESC, LEFT, MOUSE, RIGHT, UP, mouse_event

_L = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")


def _row(*values):
    return dict(zip(_L, values))


LABELS = {
    "fl.title": _row("FLOTA", "FLEET", "FLOTTE", "FLOTTA", "FROTA", "服务器群", "フリート", "서버 목록"),
    "fl.count": _row("{n} servidores · {on} en línea", "{n} servers · {on} online",
                     "{n} serveurs · {on} en ligne", "{n} server · {on} online",
                     "{n} servidores · {on} online", "{n} 台服务器 · {on} 台在线",
                     "{n} 台のサーバー · {on} 台オンライン", "서버 {n}대 · 온라인 {on}대"),
    "fl.empty": _row("No hay servidores. Agrega uno: monitor --fleet-add Casa ubuntu@10.0.0.5",
                     "No servers yet. Add one: monitor --fleet-add Home ubuntu@10.0.0.5",
                     "Aucun serveur. Ajoutez-en un : monitor --fleet-add Maison ubuntu@10.0.0.5",
                     "Nessun server. Aggiungine uno: monitor --fleet-add Casa ubuntu@10.0.0.5",
                     "Nenhum servidor. Adicione um: monitor --fleet-add Casa ubuntu@10.0.0.5",
                     "还没有服务器。添加一台：monitor --fleet-add Home ubuntu@10.0.0.5",
                     "サーバーがありません。追加: monitor --fleet-add Home ubuntu@10.0.0.5",
                     "서버가 없습니다. 추가: monitor --fleet-add Home ubuntu@10.0.0.5"),
    "fl.keys": _row("flechas: mover · Enter: abrir · a: aceptar huella · r: reintentar · q: salir",
                    "arrows: move · Enter: open · a: accept fingerprint · r: retry · q: quit",
                    "flèches : déplacer · Entrée : ouvrir · a : accepter l’empreinte · r : réessayer · q : quitter",
                    "frecce: sposta · Invio: apri · a: accetta impronta · r: riprova · q: esci",
                    "setas: mover · Enter: abrir · a: aceitar impressão · r: tentar de novo · q: sair",
                    "方向键：移动 · Enter：打开 · a：接受指纹 · r：重试 · q：退出",
                    "矢印: 移動 · Enter: 開く · a: 指紋を承認 · r: 再試行 · q: 終了",
                    "화살표: 이동 · Enter: 열기 · a: 지문 승인 · r: 다시 시도 · q: 종료"),
    "fl.back": _row("Esc · espacio · clic derecho: volver", "Esc · space · right click: back",
                    "Échap · espace · clic droit : retour", "Esc · spazio · clic destro: indietro",
                    "Esc · espaço · clique direito: voltar", "Esc · 空格 · 右键：返回",
                    "Esc · スペース · 右クリック: 戻る", "Esc · 스페이스 · 오른쪽 클릭: 뒤로"),
    "fl.s.idle": _row("en pausa", "paused", "en pause", "in pausa", "pausado", "已暂停", "一時停止", "일시 중지"),
    "fl.s.preparing": _row("preparando", "preparing", "préparation", "preparazione", "preparando",
                           "准备中", "準備中", "준비 중"),
    "fl.s.connecting": _row("conectando", "connecting", "connexion", "connessione", "conectando",
                            "连接中", "接続中", "연결 중"),
    "fl.s.online": _row("en línea", "online", "en ligne", "online", "online", "在线", "オンライン", "온라인"),
    "fl.s.unreachable": _row("sin conexión", "unreachable", "injoignable", "non raggiungibile",
                             "inacessível", "无法连接", "接続できません", "연결 불가"),
    "fl.s.host_key_unknown": _row("servidor nuevo: revisa su huella (a)", "new server: check its fingerprint (a)",
                                  "nouveau serveur : vérifiez son empreinte (a)",
                                  "server nuovo: controlla l’impronta (a)",
                                  "servidor novo: confira a impressão (a)",
                                  "新服务器：请核对指纹 (a)", "新しいサーバー: 指紋を確認 (a)",
                                  "새 서버: 지문을 확인하세요 (a)"),
    "fl.s.host_key_changed": _row("¡LA IDENTIDAD DEL SERVIDOR CAMBIÓ! No se conecta",
                                  "THE SERVER'S IDENTITY CHANGED! Not connecting",
                                  "L’IDENTITÉ DU SERVEUR A CHANGÉ ! Pas de connexion",
                                  "L’IDENTITÀ DEL SERVER È CAMBIATA! Non si connette",
                                  "A IDENTIDADE DO SERVIDOR MUDOU! Sem conexão",
                                  "服务器身份已改变！不会连接", "サーバーの身元が変わりました！接続しません",
                                  "서버 신원이 바뀌었습니다! 연결하지 않습니다"),
    "fl.s.auth_failed": _row("el servidor no acepta tu llave (solo llaves, sin contraseñas)",
                             "the server does not accept your key (keys only, no passwords)",
                             "le serveur refuse votre clé (clés uniquement, pas de mot de passe)",
                             "il server non accetta la tua chiave (solo chiavi, niente password)",
                             "o servidor não aceita sua chave (só chaves, sem senhas)",
                             "服务器不接受你的密钥（只用密钥，不用密码）",
                             "サーバーが鍵を受け付けません（鍵のみ、パスワードなし）",
                             "서버가 키를 받지 않습니다 (키만 사용, 비밀번호 없음)"),
    "fl.s.no_python": _row("el servidor no tiene Python 3.10+", "the server has no Python 3.10+",
                           "le serveur n’a pas Python 3.10+", "il server non ha Python 3.10+",
                           "o servidor não tem Python 3.10+", "服务器没有 Python 3.10+",
                           "サーバーに Python 3.10+ がありません", "서버에 Python 3.10+ 가 없습니다"),
    "fl.s.error": _row("error", "error", "erreur", "errore", "erro", "错误", "エラー", "오류"),
    "fl.since": _row("hace {t}", "{t} ago", "il y a {t}", "{t} fa", "há {t}", "{t} 前", "{t} 前", "{t} 전"),
    "fl.uptime": _row("encendido {t}", "up {t}", "allumé {t}", "acceso da {t}", "ligado há {t}",
                      "已运行 {t}", "稼働 {t}", "가동 {t}"),
    "fl.load": _row("carga", "load", "charge", "carico", "carga", "负载", "負荷", "부하"),
    "fl.disk": _row("disco", "disk", "disque", "disco", "disco", "磁盘", "ディスク", "디스크"),
    "fl.procs": _row("PROCESOS", "PROCESSES", "PROCESSUS", "PROCESSI", "PROCESSOS", "进程", "プロセス", "프로세스"),
    "fl.disks": _row("DISCOS", "DISKS", "DISQUES", "DISCHI", "DISCOS", "磁盘", "ディスク", "디스크"),
    "fl.waiting": _row("Esperando datos del servidor…", "Waiting for data from the server…",
                       "En attente des données du serveur…", "In attesa dei dati dal server…",
                       "Aguardando dados do servidor…", "正在等待服务器数据…",
                       "サーバーからのデータを待っています…", "서버 데이터를 기다리는 중…"),
    "fl.key_title": _row("HUELLA DEL SERVIDOR", "SERVER FINGERPRINT", "EMPREINTE DU SERVEUR",
                         "IMPRONTA DEL SERVER", "IMPRESSÃO DO SERVIDOR", "服务器指纹", "サーバーの指紋", "서버 지문"),
    "fl.key_help": _row(
        "Compárala con la que muestra tu proveedor o con `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` en el servidor. Acepta solo si coincide.",
        "Compare it with the one your provider shows, or with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server. Accept only if it matches.",
        "Comparez-la avec celle de votre fournisseur ou avec `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` sur le serveur. Acceptez seulement si elle correspond.",
        "Confrontala con quella del tuo fornitore o con `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` sul server. Accetta solo se coincide.",
        "Compare com a do seu provedor ou com `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` no servidor. Aceite só se for igual.",
        "请与服务商显示的指纹或服务器上 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 的结果比较，一致才接受。",
        "プロバイダーの表示、またはサーバーで `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` の結果と比べ、一致した場合のみ承認してください。",
        "공급자가 보여주는 지문이나 서버의 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 결과와 비교하고 같을 때만 승인하세요."),
    "fl.key_yn": _row("y: aceptar · n: cancelar", "y: accept · n: cancel", "y : accepter · n : annuler",
                      "y: accetta · n: annulla", "y: aceitar · n: cancelar", "y：接受 · n：取消",
                      "y: 承認 · n: キャンセル", "y: 승인 · n: 취소"),
    "fl.key_none": _row("El servidor no respondió con una llave. Revisa la dirección y el puerto.",
                        "The server did not answer with a key. Check the address and port.",
                        "Le serveur n’a pas répondu avec une clé. Vérifiez l’adresse et le port.",
                        "Il server non ha risposto con una chiave. Controlla indirizzo e porta.",
                        "O servidor não respondeu com uma chave. Confira o endereço e a porta.",
                        "服务器没有返回密钥。请检查地址和端口。",
                        "サーバーが鍵を返しませんでした。アドレスとポートを確認してください。",
                        "서버가 키로 응답하지 않았습니다. 주소와 포트를 확인하세요."),
}

STATE_STYLE = {
    "online": "green", "connecting": "cyan", "preparing": "cyan", "idle": "grey58",
    "unreachable": "yellow", "host_key_unknown": "bold yellow", "host_key_changed": "bold red",
    "auth_failed": "red", "no_python": "red", "error": "red",
}
CARD_W = 38
CARD_H = 8


def ago(seconds):
    s = max(0, int(seconds))
    if s < 60:
        return f"{s} s"
    if s < 3600:
        return f"{s // 60} min"
    if s < 86400:
        return f"{s // 3600} h"
    return f"{s // 86400} d"


def _pct_style(p):
    if p is None:
        return "grey58"
    return "bold red" if p >= 90 else "dark_orange" if p >= 75 else "green"


def _meter(label, pct, width=16):
    line = Text(f"{label:<5}")
    if pct is None:
        return line.append("N/A", style="grey58")
    filled = int(width * max(0, min(100, pct)) / 100)
    line.append("█" * filled, style=_pct_style(pct))
    line.append("░" * (width - filled), style="grey30")
    return line.append(f" {pct:5.1f}%", style="bold white")


def card_panel(row, t, selected=False, now=None):
    now = time.time() if now is None else now
    card = row.get("card") or {}
    state = row["state"]
    lines = [Text(t(f"fl.s.{state}"), style=STATE_STYLE.get(state, "white"))]
    if state != "online" and row.get("since"):
        lines[0].append("  " + t("fl.since", t=ago(now - row["since"])), style="grey58")
    if card:
        lines.append(_meter("CPU", card.get("cpu")))
        lines.append(_meter("RAM", card.get("ram")))
        lines.append(_meter(t("fl.disk")[:5], card.get("disk")))
        extra = Text()
        if card.get("temp") is not None:
            extra.append(f"{card['temp']:.0f}°C  ", style=_pct_style(card["temp"] + 5))
        if card.get("load") is not None:
            extra.append(f"{t('fl.load')} {card['load']:.2f}  ", style="grey85")
        if card.get("uptime_h") is not None:
            extra.append(t("fl.uptime", t=ago(card["uptime_h"] * 3600)), style="grey62")
        lines.append(extra)
    elif state == "online":
        lines.append(Text(t("fl.waiting"), style="grey58"))
    title = Text(row["alias"], style="bold white")
    sub = Text(row["host"], style="grey62")
    border = "bold bright_white" if selected else STATE_STYLE.get(state, "grey50").replace("bold ", "")
    return Panel(Group(*lines), title=title, subtitle=sub, title_align="left",
                 subtitle_align="right", border_style=border, width=CARD_W, height=CARD_H)


def grid(rows, t, selected, width, now=None):
    cols = max(1, width // CARD_W)
    table = Table.grid(padding=(0, 0))
    for _ in range(cols):
        table.add_column(width=CARD_W)
    cells = [card_panel(r, t, i == selected, now) for i, r in enumerate(rows)]
    for i in range(0, len(cells), cols):
        chunk = cells[i:i + cols]
        table.add_row(*chunk, *([""] * (cols - len(chunk))))
    return table, cols


def detail(row, snap, t, width, height):
    card = row.get("card") or {}
    head = Text()
    head.append(row["alias"], style="bold white")
    head.append(f"  {row['host']}  ", style="grey62")
    head.append(t(f"fl.s.{row['state']}"), style=STATE_STYLE.get(row["state"], "white"))
    parts = [head]
    if card.get("model"):
        parts.append(Text(card["model"], style="grey70"))
    parts += [_meter("CPU", card.get("cpu"), 30), _meter("RAM", card.get("ram"), 30)]
    if not snap:
        parts.append(Text(t("fl.waiting"), style="grey58"))
        return Panel(Group(*parts), title=t("fl.title"), subtitle=t("fl.back"), height=height)
    disks = Table(title=t("fl.disks"), title_justify="left", expand=True, box=None,
                  header_style="grey62")
    for col in ("mount", "%", "GB", "°C"):
        disks.add_column(col, justify="left" if col == "mount" else "right")
    for d in (snap.get("sys") or {}).get("disks") or []:
        if not isinstance(d, dict):
            continue
        pct, used, total, temp = (fleet._num(d.get(k)) for k in ("percent", "used_gb", "total_gb", "temp"))
        disks.add_row(Text(fleet._text(d.get("mount")) or "?", style="white"),
                      Text("N/A" if pct is None else f"{pct:.0f}", style=_pct_style(pct)),
                      "" if used is None or total is None else f"{used:.0f}/{total:.0f}",
                      "" if temp is None else f"{temp:.0f}")
    procs = Table(title=t("fl.procs"), title_justify="left", expand=True, box=None,
                  header_style="grey62")
    for col, just in (("PID", "right"), ("name", "left"), ("CPU %", "right"), ("RAM MB", "right")):
        procs.add_column(col, justify=just)
    # Busy processes first; an idle server has none, so its biggest ones by RAM.
    rows = [p for p in snap.get("procs") or [] if isinstance(p, dict)]
    rows = rows or [p for p in snap.get("procs_mem") or [] if isinstance(p, dict)]
    room = max(3, height - 14 - len((snap.get("sys") or {}).get("disks") or []))
    for p in rows[:room]:
        pid, cpu, mem = fleet._num(p.get("pid")), fleet._num(p.get("cpu_core")), fleet._num(p.get("mem_mb"))
        procs.add_row(Text("" if pid is None else str(int(pid)), style="bold white"),
                      Text(fleet._text(p.get("name")) or "?", style="white"),
                      "" if cpu is None else f"{cpu:.1f}", "" if mem is None else f"{mem:.0f}")
    parts += [Text(""), disks, Text(""), procs]
    return Panel(Group(*parts), title=t("fl.title"), subtitle=t("fl.back"), height=height)


def key_prompt(row, keys, t):
    body = [Text(f"{row['alias']}  {row['host']}", style="bold white"), Text("")]
    if not keys:
        body.append(Text(t("fl.key_none"), style="yellow"))
    for kind, _key, fp in keys:
        body.append(Text.assemble((f"{kind:<14}", "grey70"), (fp, "bold bright_white")))
    body += [Text(""), Text(t("fl.key_help"), style="grey85"), Text(""),
             Text(t("fl.key_yn"), style="bold yellow")]
    return Panel(Group(*body), title=t("fl.key_title"), border_style="yellow")


class FleetView:
    """Screen state of the fleet view; `handle` returns an action for run()."""

    def __init__(self):
        self.selected = 0
        self.open = None        # alias of the server shown in detail
        self.keys = None        # (alias, [(kind, key, fp)]) while asking about a host key
        self.cols = 1

    def handle(self, key, rows):
        """None, ("quit",), ("scan", alias), ("accept", alias, kind, key) or ("retry", alias)."""
        n = len(rows)
        if self.keys is not None:
            alias, keys = self.keys
            if key in ("y", "Y", "s", "S") and keys:
                self.keys = None
                kind, k, _fp = keys[0]
                return ("accept", alias, kind, k)
            if key in ("n", "N", ESC, " ", "q"):
                self.keys = None
            return None
        if key.startswith(MOUSE):
            ev = mouse_event(key)
            if ev and ev[0] == "right":
                key = ESC
            else:
                return None
        if self.open is not None:
            if key in (ESC, " ", "q", LEFT):
                self.open = None
            elif key == "r":
                return ("retry", self.open)
            return None
        if key in ("q", "Q", ESC):
            return ("quit",)
        if not n:
            return None
        moves = {RIGHT: 1, "l": 1, LEFT: -1, "h": -1, DOWN: self.cols, "j": self.cols,
                 UP: -self.cols, "k": -self.cols}
        if key in moves:
            self.selected = max(0, min(n - 1, self.selected + moves[key]))
            return None
        self.selected = min(self.selected, n - 1)
        row = rows[self.selected]
        if key == ENTER:
            self.open = row["alias"]
        elif key == "a" and row["state"] == "host_key_unknown":
            return ("scan", row["alias"])
        elif key == "r":
            return ("retry", row["alias"])
        return None

    def render(self, rows, t, width, height, snapshot_of=None, now=None):
        if self.keys is not None:
            alias, keys = self.keys
            row = next((r for r in rows if r["alias"] == alias), None)
            if row is not None:
                return key_prompt(row, keys, t)
        if self.open is not None:
            row = next((r for r in rows if r["alias"] == self.open), None)
            if row is not None:
                snap = snapshot_of(self.open) if snapshot_of else None
                return detail(row, snap, t, width, height)
            self.open = None
        on = sum(r["state"] == "online" for r in rows)
        head = Text.assemble(("Rog-Monitor · ", "bold red"), (t("fl.title"), "bold white"),
                             ("  " + t("fl.count", n=len(rows), on=on), "grey70"))
        if not rows:
            return Group(head, Text(""), Text(t("fl.empty"), style="yellow"))
        table, self.cols = grid(rows, t, self.selected, width, now)
        return Group(head, table, Text(t("fl.keys"), style="grey62"))


def run(t, servers=None, interval=2.0):
    """The interactive fleet view."""
    import threading

    from rich.console import Console
    from rich.live import Live

    from . import fleet_collector, fleet_runner
    from .keys import KeyReader

    console = Console()
    servers = fleet.load() if servers is None else servers
    collector = fleet_collector.build()
    fl = fleet_runner.Fleet(servers, collector=collector, interval=interval)
    view = FleetView()
    scans = {}

    def snapshot_of(alias):
        link = fl.link(alias)
        return link.snapshot if link else None

    def frame():
        return view.render(fl.rows(), t, console.width, console.height, snapshot_of)

    fl.start()
    try:
        with KeyReader(mouse=True) as keyboard, Live(frame(), console=console, screen=True,
                                                     auto_refresh=False) as live:
            last = 0.0
            while True:
                key = keyboard.get(timeout=0.2)
                if key is not None:
                    action = view.handle(key, fl.rows())
                    if action and action[0] == "quit":
                        break
                    if action and action[0] == "retry":
                        fl.restart(action[1])
                    elif action and action[0] == "scan":
                        alias = action[1]

                        def _scan(alias=alias):
                            scans[alias] = fl.scan_keys(alias)
                        threading.Thread(target=_scan, daemon=True).start()
                    elif action and action[0] == "accept":
                        link = fl.link(action[1])
                        fleet.accept_host_key(link.server, action[2], action[3])
                        fl.restart(action[1])
                for alias in list(scans):
                    view.keys = (alias, scans.pop(alias))
                if key is not None or time.monotonic() - last >= 1.0:
                    last = time.monotonic()
                    live.update(frame(), refresh=True)
    except KeyboardInterrupt:
        pass
    finally:
        fl.stop()
    return 0
