"""TUI view of the persistent history (key `l`): last 24 h, min/avg/max + sparkline.

Pure presentation: the data comes from history_store.summary(), which App caches
(LONG_HISTORY_TTL) so the TUI never reads SQLite per tick.
"""

from .graph import BLOCKS, GAP
from .history_store import METRICS

_L = ("es", "en", "fr", "it", "pt", "zh", "ja", "ko")


def _row(*values):
    return dict(zip(_L, values))


LABELS = {
    "back_hint": _row("Esc · espacio · clic derecho: volver", "Esc · Space · right click: back",
                      "Échap · Espace · clic droit : retour", "Esc · Spazio · clic destro: indietro",
                      "Esc · Espaço · clique direito: voltar", "Esc · 空格 · 右键：返回",
                      "Esc · Space · 右クリック：戻る", "Esc · Space · 우클릭: 뒤로"),
    "lh.key": _row("historial 24 h", "24 h history", "historique 24 h", "storico 24 h",
                   "histórico 24 h", "24 小时历史", "24 時間履歴", "24시간 기록"),
    "lh.title": _row("HISTORIAL PERSISTENTE · ÚLTIMAS 24 h", "LONG-TERM HISTORY · LAST 24 h",
                     "HISTORIQUE LONG TERME · DERNIÈRES 24 h", "STORICO A LUNGO TERMINE · ULTIME 24 h",
                     "HISTÓRICO DE LONGO PRAZO · ÚLTIMAS 24 h", "长期历史 · 最近 24 小时",
                     "長期履歴 · 直近 24 時間", "장기 기록 · 최근 24시간"),
    "lh.empty": _row("Aún no hay historial guardado: se escribe una fila por minuto.",
                     "No saved history yet: one row is written per minute.",
                     "Pas encore d’historique enregistré : une ligne est écrite par minute.",
                     "Nessuno storico salvato: viene scritta una riga al minuto.",
                     "Ainda não há histórico guardado: é escrita uma linha por minuto.",
                     "尚无已保存的历史：每分钟写入一行。",
                     "保存された履歴はまだありません。1 分ごとに 1 行書き込みます。",
                     "저장된 기록이 아직 없습니다. 1분마다 한 줄씩 기록합니다."),
    "lh.disabled": _row("Historial persistente desactivado en la configuración (history.enabled).",
                        "Long-term history is disabled in the configuration (history.enabled).",
                        "L’historique long terme est désactivé dans la configuration (history.enabled).",
                        "Lo storico a lungo termine è disattivato nella configurazione (history.enabled).",
                        "O histórico de longo prazo está desativado na configuração (history.enabled).",
                        "长期历史已在配置中关闭 (history.enabled)。",
                        "長期履歴は設定で無効になっています (history.enabled)。",
                        "장기 기록이 설정에서 꺼져 있습니다 (history.enabled)."),
    "lh.rows": _row("{n} minutos guardados", "{n} minutes stored", "{n} minutes enregistrées",
                    "{n} minuti salvati", "{n} minutos guardados", "已保存 {n} 分钟",
                    "{n} 分を保存", "{n}분 저장됨"),
    "lh.no_data": _row("sin datos", "no data", "aucune donnée", "nessun dato", "sem dados",
                       "无数据", "データなし", "데이터 없음"),
    "lh.cpu_temp": _row("Temp CPU", "CPU temp", "Temp CPU", "Temp CPU", "Temp CPU",
                        "CPU 温度", "CPU 温度", "CPU 온도"),
    "lh.gpu_temp": _row("Temp GPU", "GPU temp", "Temp GPU", "Temp GPU", "Temp GPU",
                        "GPU 温度", "GPU 温度", "GPU 온도"),
    "lh.cpu_usage": _row("Uso CPU", "CPU usage", "Utilisation CPU", "Uso CPU", "Uso CPU",
                         "CPU 使用率", "CPU 使用率", "CPU 사용률"),
    "lh.gpu_util": _row("Uso GPU", "GPU usage", "Utilisation GPU", "Uso GPU", "Uso GPU",
                        "GPU 使用率", "GPU 使用率", "GPU 사용률"),
    "lh.ram_used": _row("RAM usada", "RAM used", "RAM utilisée", "RAM usata", "RAM usada",
                        "内存占用", "RAM 使用量", "RAM 사용량"),
    "lh.cpu_power": _row("Potencia CPU", "CPU power", "Puissance CPU", "Potenza CPU",
                         "Potência CPU", "CPU 功耗", "CPU 電力", "CPU 전력"),
    "lh.gpu_power": _row("Potencia GPU", "GPU power", "Puissance GPU", "Potenza GPU",
                         "Potência GPU", "GPU 功耗", "GPU 電力", "GPU 전력"),
    "lh.fan_rpm": _row("Ventilador (máx)", "Fan (max)", "Ventilateur (max)", "Ventola (max)",
                       "Ventoinha (máx)", "风扇（最高）", "ファン（最大）", "팬 (최대)"),
}


def sparkline(values, width: int) -> str:
    """One-row sparkline of `values` squeezed into at most `width` cells (bucket mean),
    on their own min..max scale. A bucket with no data is a GAP."""
    data = list(values or [])
    if width <= 0:
        return ""
    if len(data) > width:
        n = len(data)
        groups = [data[i * n // width:(i + 1) * n // width] for i in range(width)]
        data = [None if not (g := [v for v in grp if v is not None]) else sum(g) / len(g)
                for grp in groups]
    nums = [v for v in data if v is not None]
    if not nums:
        return GAP * len(data)
    lo, hi = min(nums), max(nums)
    span = (hi - lo) or 1.0
    return "".join(GAP if v is None else BLOCKS[1 + round((v - lo) / span * 7)] for v in data)


def _num(value, unit: str) -> str:
    if value is None:
        return "--"
    return f"{value:.0f}" if unit == "rpm" else f"{value:.1f}"


def rows(summary, t, spark_width: int = 32):
    """[(label, min, avg, max, unit, sparkline)] for the metrics that have data."""
    out = []
    metrics = (summary or {}).get("metrics") or {}
    for m in METRICS:
        info = metrics.get(m)
        if not info or info.get("max") is None:
            continue
        unit = info.get("unit", "")
        out.append((t(f"lh.{m}"), _num(info.get("min"), unit), _num(info.get("avg"), unit),
                    _num(info.get("max"), unit), unit, sparkline(info.get("spark"), spark_width)))
    return out


def fit(values, width: int) -> list:
    """`values` stretched or squeezed to exactly `width` columns (bucket mean when there are
    more values, nearest value when there are fewer), so a chart always fills its width."""
    data = list(values or [])
    if width <= 0 or not data:
        return []
    n = len(data)
    if n >= width:
        out = []
        for i in range(width):
            grp = [v for v in data[i * n // width:(i + 1) * n // width] if v is not None]
            out.append(sum(grp) / len(grp) if grp else None)
        return out
    return [data[i * n // width] for i in range(width)]


def scale(lo, hi, unit: str) -> tuple[float, float]:
    """Y range for a chart: a little room above and below, never empty; % stays 0..100."""
    if unit == "%":
        return 0.0, 100.0
    lo, hi = float(lo), float(hi)
    pad = max(1.0, (hi - lo) * 0.1)
    lo = max(0.0, lo - pad)
    return lo, max(hi + pad, lo + 1.0)


def charts(summary, t, width: int, rows_each: int) -> list[tuple]:
    """[(title_parts, y_hi, y_lo, chart_lines)] for the metrics with data: one chart of
    `rows_each` rows and `width` cells each (the y labels are drawn by the caller)."""
    from .graph import render

    out = []
    metrics = (summary or {}).get("metrics") or {}
    for m in METRICS:
        info = metrics.get(m)
        if not info or info.get("max") is None:
            continue
        unit = info.get("unit", "")
        lo, hi = scale(info.get("min") if info.get("min") is not None else 0, info["max"], unit)
        lines = render(fit(info.get("spark"), width), width, rows_each, lo, hi)
        title = (t(f"lh.{m}"), _num(info.get("min"), unit), _num(info.get("avg"), unit),
                 _num(info.get("max"), unit), unit)
        out.append((title, hi, lo, lines))
    return out
