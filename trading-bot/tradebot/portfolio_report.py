"""Page HTML du portefeuille : courbe de capital de chaque bot et du total,
lue dans les relevés (equity.csv) de leurs dossiers. Aucun accès à la
plateforme."""

from __future__ import annotations

import csv
from datetime import datetime, timezone

import pandas as pd

from .lab_report import CSS, JS, SERIES, esc, line_chart, money, num, pct
from .metrics import summarize
from .portfolio import PortfolioConfig, last_problems, start_capitals
from .state import StateStore

TOTAL = "Total"


def equity_curves(cfg: PortfolioConfig) -> dict[str, pd.Series]:
    """Capital de chaque bot à la clôture de chaque bougie traitée."""
    out: dict[str, pd.Series] = {}
    for b in cfg.bots:
        rows = StateStore(b.state_dir).equity_curve()
        points: dict[pd.Timestamp, float] = {}
        for r in rows:
            try:
                points[pd.Timestamp(r["candle"])] = float(r["equity"])
            except (KeyError, TypeError, ValueError):
                continue  # ligne abîmée : ignorée
        if points:
            s = pd.Series(points).sort_index()
            if s.index.tz is None:
                s.index = s.index.tz_localize("UTC")
            out[b.exchange.symbol] = s
    return out


def total_curve(cfg: PortfolioConfig, curves: dict[str, pd.Series],
                starts: dict[str, float] | None = None) -> pd.Series:
    """Somme des bots : un bot pas encore démarré compte pour sa part de
    départ (`starts`, voir start_capitals), un bot sans nouvelle bougie garde
    sa dernière valeur."""
    if not curves:
        return pd.Series(dtype=float)
    starts = starts if starts is not None else start_capitals(cfg)
    frame = pd.DataFrame(curves).sort_index().ffill()
    for b in cfg.bots:
        name = b.exchange.symbol
        if name not in frame:
            frame[name] = starts[name]
        else:
            frame[name] = frame[name].fillna(starts[name])
    return frame.sum(axis=1)


def _when(text: str | None, with_time: bool = True) -> str:
    """Date ISO -> « 03/02/2021 00:01 » (le texte tel quel s'il est illisible)."""
    if not text:
        return "—"
    try:
        t = pd.Timestamp(text)
    except (TypeError, ValueError):
        return text
    if t.tzinfo is not None:
        t = t.tz_convert("UTC")
    return f"{t:%d/%m/%Y %H:%M}" if with_time else f"{t:%d/%m/%Y}"


def _signed_money(v: float) -> str:
    return ("+" if v >= 0 else "−") + money(abs(v))


def _recent_passages(cfg: PortfolioConfig, limit: int = 30) -> list[dict[str, str]]:
    path = cfg.state_dir / "passages.csv"
    if not path.exists():
        return []
    with path.open(newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    return rows[-limit:][::-1]


def render_portfolio(cfg: PortfolioConfig) -> str:
    curves = equity_curves(cfg)
    # Parts de départ : celles enregistrées au démarrage de chaque bot (une
    # part modifiée ensuite dans portefeuille.yaml est ignorée par le bot).
    starts = start_capitals(cfg)
    start = sum(starts.values())
    total = total_curve(cfg, curves, starts)
    generated = datetime.now(timezone.utc).strftime("%d/%m/%Y %H:%M UTC")
    q = esc(cfg.quote)

    tiles = ""
    charts = "<p class='intro'>Pas encore de relevé : le portefeuille n'a traité aucune bougie.</p>"
    if len(total):
        now_value = float(total.iloc[-1])
        dd_now = now_value / float(total.cummax().iloc[-1]) - 1
        dd_max = float((total / total.cummax() - 1).min())
        tiles = (
            "<div class='tiles'>"
            f"<div class='tile'><div class='k'>Capital total</div><div class='v'>{money(now_value)} {q}</div>"
            f"<div class='d'>départ {money(start)} {q}</div></div>"
            f"<div class='tile'><div class='k'>Depuis le départ</div><div class='v'>{pct(now_value / start - 1, signed=True)}</div>"
            f"<div class='d'>{_signed_money(now_value - start)} {q}</div></div>"
            f"<div class='tile'><div class='k'>Recul depuis le sommet</div><div class='v'>{pct(dd_now)}</div>"
            f"<div class='d'>le pire : {pct(-dd_max)}</div></div>"
            "</div>"
        )
        series = {TOTAL: (total, SERIES[0])}
        for k, (name, s) in enumerate(curves.items(), start=1):
            series[name] = (s, SERIES[k % len(SERIES)])
        charts = line_chart(series, f"Capital ({q})", desc="Total du portefeuille et capital de chaque bot.")
        charts += line_chart({TOTAL: (total / total.cummax() - 1, SERIES[0])}, "Recul du total depuis son sommet",
                             kind="pct", height=180, desc="Perte en cours par rapport au plus haut précédent.")

    rows = []
    problems = last_problems(cfg)
    for b in cfg.bots:
        name = b.exchange.symbol
        store = StateStore(b.state_dir)
        if not store.exists():
            why = f" — {problems[name]}" if name in problems else ""  # non lancé, paire introuvable...
            rows.append(f"<tr class='off'><th scope='row'>{esc(name)}</th><td>{money(b.capital)}</td>"
                        f"<td class='l' colspan='5'>pas encore démarré{esc(why)}</td></tr>")
            continue
        s = store.load()
        curve = curves.get(name)
        equity = float(curve.iloc[-1]) if curve is not None and len(curve) else None
        stats = summarize(curve, cfg.timeframe) if curve is not None and len(curve) > 2 else {}
        state = "arrêté : " + s.halt_reason if s.halted else ("investi" if s.qty > 0 else "en liquidités")
        if s.pending:
            state += ", ordre en suspens"
        stop = s.stop_order_price or s.stop_price
        rows.append(
            f"<tr><th scope='row'>{esc(name)}</th><td>{money(starts[name])}</td>"
            f"<td>{'—' if equity is None else money(equity)}</td>"
            f"<td>{'—' if equity is None else pct(equity / starts[name] - 1, signed=True)}</td>"
            f"<td>{pct(stats.get('max_drawdown'))}</td><td>{'—' if not stop else num(stop, 2)}</td>"
            f"<td class='l'>{esc(state)} · {esc(b.strategy.name)} · dernière bougie "
            f"{esc(_when(s.last_candle, with_time=cfg.timeframe not in ('1d', '1w')))}</td></tr>"
        )
    bots = (
        "<div class='scroll'><table><thead><tr><th>Bot</th><th>Part de départ</th><th>Capital</th><th>Depuis le départ</th>"
        f"<th>Perte max</th><th>Stop</th><th class='l'>État</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div>"
    )

    passages = _recent_passages(cfg)
    log_html = ""
    if passages:
        lines = "".join(
            f"<tr{' class=off' if not r.get('error') and r.get('action') in ('aucune', 'déjà traitée') else ''}>"
            f"<td class='l'>{esc(_when(r.get('time')))}</td><th scope='row'>{esc(r.get('symbol', ''))}</th>"
            f"<td class='l'>{esc(r.get('action', ''))}</td><td>{esc(r.get('equity', ''))}</td>"
            f"<td class='l note'>{esc(r.get('error', ''))}</td></tr>"
            for r in passages
        )
        log_html = (
            "<h2>Derniers passages</h2><div class='scroll'><table><thead><tr><th class='l'>Heure (UTC)</th><th>Bot</th>"
            f"<th class='l'>Action</th><th>Capital</th><th class='l'>Erreur</th></tr></thead><tbody>{lines}</tbody></table></div>"
        )

    mode = "argent réel" if cfg.mode == "live" else "papier (aucun ordre réel)"
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Portefeuille de bots</title><style>{CSS}</style></head>
<body class="viz"><main>
<h1>Portefeuille de {len(cfg.bots)} bots</h1>
<p class="sub">{esc(cfg.exchange.id)} · {mode} · bougies {esc(cfg.timeframe)} · généré le {generated}</p>
{tiles}
{charts}
<h2>Les bots</h2>
{bots}
{log_html}
<p class="method">Capital à la clôture de chaque bougie traitée, au dernier cours : ce que donnerait une vente, frais non
compris. Un bot pas encore démarré compte pour sa part de départ.</p>
</main><script>{JS}</script></body></html>"""
