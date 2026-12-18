"""Mesures de performance d'une courbe de capital."""

from __future__ import annotations

import math

import numpy as np
import pandas as pd

from .timeframes import periods_per_year


def max_drawdown(equity: pd.Series) -> float:
    peak = equity.cummax()
    return float((1 - equity / peak).max()) if len(equity) else 0.0


def round_trips(trades: pd.DataFrame) -> pd.DataFrame:
    """Regroupe les ordres en allers-retours (de l'entrée à la sortie complète)."""
    out = []
    qty, cost, proceeds, start = 0.0, 0.0, 0.0, None
    for t in trades.itertuples(index=False):
        if t.side == "buy":
            if qty <= 0:
                start, cost, proceeds = t.time, 0.0, 0.0
            qty += t.qty
            cost += t.value + t.fee
        else:
            qty -= t.qty
            proceeds += t.value - t.fee
            if qty <= 1e-12 and start is not None:
                out.append(
                    {
                        "entry": start,
                        "exit": t.time,
                        "pnl": proceeds - cost,
                        "return": proceeds / cost - 1 if cost else 0.0,
                        "exit_reason": t.reason,
                    }
                )
                qty, start = 0.0, None
    return pd.DataFrame(out, columns=["entry", "exit", "pnl", "return", "exit_reason"])


def summarize(equity: pd.Series, timeframe: str, trades: pd.DataFrame | None = None,
              exposure: pd.Series | None = None) -> dict[str, float]:
    """Rendement annualisé, Sharpe, perte maximale, etc. Sans taux sans risque."""
    equity = equity.dropna()
    if len(equity) < 2:
        return {}
    ppy = periods_per_year(timeframe)
    rets = equity.pct_change().dropna()
    years = (equity.index[-1] - equity.index[0]).total_seconds() / (365.25 * 86400)
    total = equity.iloc[-1] / equity.iloc[0] - 1
    cagr = (equity.iloc[-1] / equity.iloc[0]) ** (1 / years) - 1 if years > 0 and equity.iloc[-1] > 0 else float("nan")
    std = rets.std()
    downside = rets[rets < 0].std()
    mdd = max_drawdown(equity)
    stats = {
        "total_return": float(total),
        "cagr": float(cagr),
        "volatility": float(std * math.sqrt(ppy)) if std > 0 else 0.0,
        "sharpe": float(rets.mean() / std * math.sqrt(ppy)) if std > 0 else 0.0,
        "sortino": float(rets.mean() / downside * math.sqrt(ppy)) if downside and downside > 0 else 0.0,
        "max_drawdown": mdd,
        "calmar": float(cagr / mdd) if mdd > 0 and not math.isnan(cagr) else 0.0,
        "years": float(years),
    }
    if exposure is not None:
        exp = exposure.loc[equity.index]
        stats["time_in_market"] = float((exp > 0).mean())
        stats["avg_exposure"] = float(exp.mean())
    if trades is not None:
        trades = trades[trades["time"] >= equity.index[0]]
        rt = round_trips(trades)
        wins = rt[rt["pnl"] > 0]
        losses = rt[rt["pnl"] <= 0]
        gross_loss = -losses["pnl"].sum()
        stats.update(
            {
                "orders": int(len(trades)),
                "round_trips": int(len(rt)),
                "win_rate": float(len(wins) / len(rt)) if len(rt) else 0.0,
                "profit_factor": float(wins["pnl"].sum() / gross_loss) if gross_loss > 0 else float("inf") if len(wins) else 0.0,
                "avg_trade": float(rt["return"].mean()) if len(rt) else 0.0,
                "fees_paid": float(trades["fee"].sum()),
            }
        )
    return stats


LABELS = {
    "total_return": ("Rendement total", "pct"),
    "cagr": ("Rendement annualisé", "pct"),
    "volatility": ("Volatilité annuelle", "pct"),
    "sharpe": ("Ratio de Sharpe", "num"),
    "sortino": ("Ratio de Sortino", "num"),
    "max_drawdown": ("Perte maximale (drawdown)", "pct"),
    "calmar": ("Ratio de Calmar", "num"),
    "years": ("Durée (années)", "num"),
    "time_in_market": ("Temps investi", "pct"),
    "avg_exposure": ("Exposition moyenne", "pct"),
    "orders": ("Ordres", "int"),
    "round_trips": ("Allers-retours", "int"),
    "win_rate": ("Allers-retours gagnants", "pct"),
    "profit_factor": ("Facteur de profit", "num"),
    "avg_trade": ("Gain moyen par aller-retour", "pct"),
    "fees_paid": ("Frais payés", "money"),
}


def fmt(key: str, value: float) -> str:
    kind = LABELS.get(key, (key, "num"))[1]
    if value is None or (isinstance(value, float) and np.isnan(value)):
        return "—"
    if kind == "pct":
        return f"{value * 100:,.1f} %".replace(",", " ")
    if kind == "int":
        return f"{int(value)}"
    if kind == "money":
        return f"{value:,.2f}".replace(",", " ")
    if math.isinf(value):
        return "∞"
    return f"{value:.2f}"


def comparison_table(columns: dict[str, dict[str, float]]) -> str:
    """Tableau texte : une colonne par série de résultats."""
    keys = [k for k in LABELS if any(k in c for c in columns.values())]
    names = list(columns)
    width = max(len(LABELS[k][0]) for k in keys) + 2
    col_w = max(14, *(len(n) + 2 for n in names))
    lines = [" " * width + "".join(n.rjust(col_w) for n in names)]
    for k in keys:
        cells = "".join(
            (fmt(k, columns[n][k]) if k in columns[n] else "").rjust(col_w) for n in names
        )
        lines.append(LABELS[k][0].ljust(width) + cells)
    return "\n".join(lines)
