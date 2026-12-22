"""Rapport de backtest : une page HTML autonome, sans dépendance externe, au
même format que les tableaux de bord du labo (graphiques à survoler, chiffres
à la française, mode sombre, lisible sur téléphone)."""

from __future__ import annotations

import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

from .lab_report import CSS, JS, SERIES, esc, line_chart, money, num, pct
from .metrics import LABELS
from .strategies import REGISTRY

EXTRA_CSS = """
.up{color:var(--up)} .down{color:var(--down)}
h1{overflow-wrap:anywhere}
@media (max-width:420px){.orders th,.orders td{padding:6px 4px}}
"""


def yearly_returns(equity: pd.Series) -> pd.Series:
    yearly = equity.groupby(equity.index.year).last()
    first = equity.iloc[0]
    prev = yearly.shift(1)
    prev.iloc[0] = first
    return yearly / prev - 1


def strategy_title(name: str, params: dict[str, Any]) -> str:
    """Nom lisible d'une stratégie, avec ses périodes réelles (« Canal de
    Donchian 40/30 »), pas celles par défaut."""
    p = {**getattr(REGISTRY.get(name), "defaults", {}), **params}
    titles = {
        "donchian": lambda: f"Canal de Donchian {p['entry']}/{p['exit']}",
        "trend": lambda: f"Croisement de moyennes {p['fast']}/{p['slow']}",
        "tsmom": lambda: f"Momentum sur {p['lookback']} bougies",
        "sma_filter": lambda: f"Moyenne mobile de {p['sma']} bougies",
        "rsi2": lambda: "RSI(2) de Connors",
        "buy_hold": lambda: "Achat-conservation",
    }
    title = titles[name]() if name in titles else name
    return title + (" (achat/vente)" if p.get("allow_short") else "")


def _value(key: str, v: float | None) -> str:
    kind = LABELS.get(key, (key, "num"))[1]
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "—"
    if kind == "pct":
        return pct(v)
    if kind == "int":
        return f"{int(v)}"
    if kind == "money":
        return money(v)
    if isinstance(v, float) and math.isinf(v):
        return "∞"
    return num(v)


def _price(v: float) -> str:
    """Environ six chiffres significatifs : sur l'euro-dollar, un stop à
    1,14694 ne se confond pas avec l'entrée à 1,15232 (deux décimales : 1,15
    et 1,15)."""
    if not math.isfinite(v) or v <= 0:
        return num(v)
    digits = min(max(5 - math.floor(math.log10(v)), 2), 12)
    return f"{v:,.{digits}f}".replace(",", "\u202f").replace(".", ",")


def _signed(v: float) -> str:
    return f"<td class='{'up' if v >= 0 else 'down'}'>{pct(v, signed=True)}</td>"


def _tiles(names: list[str], metrics: dict[str, dict[str, float]]) -> str:
    s, b = (metrics[n] for n in names[:2])
    return (
        "<div class='tiles'>"
        f"<div class='tile'><div class='k'>Rendement par an</div><div class='v'>{pct(s.get('cagr'), signed=True)}</div>"
        f"<div class='d'>{esc(names[1].lower())} : {pct(b.get('cagr'), signed=True)}</div></div>"
        f"<div class='tile'><div class='k'>Perte maximale</div><div class='v'>{pct(s.get('max_drawdown'))}</div>"
        f"<div class='d'>{esc(names[1].lower())} : {pct(b.get('max_drawdown'))}</div></div>"
        f"<div class='tile'><div class='k'>Ratio de Sharpe</div><div class='v'>{num(s.get('sharpe'))}</div>"
        f"<div class='d'>{esc(names[1].lower())} : {num(b.get('sharpe'))}</div></div>"
        f"<div class='tile'><div class='k'>Temps investi</div><div class='v'>{pct(s.get('time_in_market'), digits=0)}</div>"
        f"<div class='d'>{_value('round_trips', s.get('round_trips'))} allers-retours, "
        f"{_value('fees_paid', s.get('fees_paid'))} de frais</div></div>"
        "</div>"
    )


def _metrics_table(metrics: dict[str, dict[str, float]]) -> str:
    keys = [k for k in LABELS if any(k in c for c in metrics.values())]
    head = "".join(f"<th>{esc(n)}</th>" for n in metrics)
    rows = "".join(
        f"<tr><th scope='row'>{esc(LABELS[k][0])}</th>"
        + "".join(f"<td>{_value(k, c[k]) if k in c else ''}</td>" for c in metrics.values())
        + "</tr>"
        for k in keys
    )
    return f"<div class='scroll'><table><thead><tr><th></th>{head}</tr></thead><tbody>{rows}</tbody></table></div>"


def _trades_table(trades: pd.DataFrame) -> str:
    last = trades.tail(40).iloc[::-1]
    times = pd.to_datetime(trades["time"])
    # Bougies de moins d'un jour : l'heure de l'ordre compte.
    when = "%d/%m/%Y %H:%M" if (times != times.dt.normalize()).any() else "%d/%m/%Y"
    body = "".join(
        f"<tr><th scope='row'>{t.time:{when}}</th><td class='l'>{'achat' if t.side == 'buy' else 'vente'}</td>"
        f"<td>{_price(t.price)}</td><td>{money(t.value)}</td><td class='l'>{esc(t.reason)}</td></tr>"
        for t in last.itertuples()
    )
    return (
        f"<h2>Derniers ordres</h2><p class='sub'>Les {len(last)} plus récents sur {len(trades)}, du plus récent au "
        "plus ancien.</p><div class='scroll'><table class='orders'><thead><tr><th>Exécution</th><th class='l'>Sens</th><th>Prix</th>"
        f"<th>Montant</th><th class='l'>Motif</th></tr></thead><tbody>{body}</tbody></table></div>"
    )


def render_report(
    title: str,
    subtitle: str,
    equity: pd.Series,
    benchmark: pd.Series,
    metrics: dict[str, dict[str, float]],
    trades: pd.DataFrame | None = None,
    notes: list[str] | None = None,
) -> str:
    """`metrics` : une colonne par courbe, dans l'ordre (stratégie, référence)."""
    names = list(metrics)
    curves = {names[0]: (equity, SERIES[0]), names[1]: (benchmark, SERIES[1])}
    capital = line_chart(curves, f"Capital ({money(equity.iloc[0])} au départ, échelle logarithmique)",
                         log_scale=True, desc="Valeur du compte, frais et glissement déduits.")
    dd = {n: (s / s.cummax() - 1, c) for n, (s, c) in curves.items()}
    drawdown = line_chart(dd, "Recul depuis le dernier sommet", kind="pct", height=180,
                          desc="Perte en cours par rapport au plus haut précédent.")
    yr_s, yr_b = yearly_returns(equity), yearly_returns(benchmark)
    years = "".join(f"<tr><th scope='row'>{y}</th>{_signed(yr_s[y])}{_signed(yr_b[y])}</tr>" for y in yr_s.index)
    partial = (f"<p class='method'>{yr_s.index[0]} : à partir du {equity.index[0]:%d/%m} ; "
               f"{yr_s.index[-1]} : jusqu'au {equity.index[-1]:%d/%m}.</p>")
    trades_html = _trades_table(trades) if trades is not None and len(trades) else ""
    notes_html = "".join(f"<li>{esc(n)}</li>" for n in (notes or []))
    generated = datetime.now(timezone.utc).strftime("%d/%m/%Y")
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)}</title><style>{CSS}{EXTRA_CSS}</style></head>
<body class="viz"><main>
<h1>{esc(title)}</h1>
<p class="sub">{esc(subtitle)} · généré le {generated}</p>
{_tiles(names, metrics)}
{capital}
{drawdown}
<h2>Résultats</h2>
{_metrics_table(metrics)}
<h2>Année par année</h2>
<div class='scroll'><table><thead><tr><th>Année</th><th>{esc(names[0])}</th><th>{esc(names[1])}</th></tr></thead>
<tbody>{years}</tbody></table></div>
{partial}
{trades_html}
{f"<h2>À savoir</h2><ul class='facts'>{notes_html}</ul>" if notes_html else ""}
</main><script>{JS}</script></body></html>"""


def write_report(path: str | Path, content: str) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path
