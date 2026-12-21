"""Retour à la moyenne à court terme (Connors et Alvarez, « Short Term
Trading Strategies That Work », 2008).

Dans un marché d'actions en tendance haussière (prix au-dessus de sa moyenne
200 jours), on achète un repli brutal (RSI sur 2 jours sous 10) et on revend
dès que le prix repasse au-dessus de sa moyenne 5 jours. Positions de
quelques jours, beaucoup d'ordres : ne convient qu'aux marchés à frais très
bas (ETF d'actions). Résultats publiés surtout par l'auteur lui-même : à
vérifier hors échantillon, ce que fait le labo.
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import formats as fmt
from .. import indicators as ind
from .base import Context, Outlook, Signal, Strategy
from .sma_filter import next_sma_level


class Rsi2Strategy(Strategy):
    name = "rsi2"
    defaults = {
        "rsi_period": 2,
        "entry": 10.0,
        "exit_sma": 5,
        "trend_sma": 200,
        "max_exposure": 1.0,
    }

    def validate(self) -> None:
        if not 0 < self.params["max_exposure"] <= 1:
            raise ValueError("max_exposure doit être dans ]0, 1] : pas d'effet de levier")

    @property
    def warmup(self) -> int:
        p = self.params
        return max(p["trend_sma"], p["exit_sma"], p["rsi_period"] + 1)

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        out = df.copy()
        out["rsi"] = ind.rsi(df["close"], p["rsi_period"])
        out["sma_exit"] = ind.sma(df["close"], p["exit_sma"])
        out["sma_trend"] = ind.sma(df["close"], p["trend_sma"])
        # Pour `outlook` : moyennes des gains et des pertes du RSI, niveaux des
        # deux moyennes à la clôture suivante.
        delta = df["close"].diff()
        out["rsi_gain"] = ind.wilder(delta.clip(lower=0.0), p["rsi_period"])
        out["rsi_loss"] = ind.wilder((-delta).clip(lower=0.0), p["rsi_period"])
        out["sma_exit_next"] = next_sma_level(df["close"], p["exit_sma"])
        out["sma_trend_next"] = next_sma_level(df["close"], p["trend_sma"])
        return out

    def rsi_level(self, row: Mapping[str, float]) -> float:
        """Clôture sous laquelle le RSI de la bougie suivante passera sous
        `entry`. Lissage de Wilder (a = 1 / période) : gain et perte moyens y
        vaudront (1 − a)·g + a·hausse et (1 − a)·l + a·baisse ; RSI < E revient
        à gain < r·perte, avec r = E / (100 − E). NaN : jamais."""
        p = self.params
        entry = p["entry"]
        if not 0 < entry < 100:
            return math.nan
        r = entry / (100.0 - entry)
        k = p["rsi_period"] - 1.0  # (1 − a) / a
        gap = r * row["rsi_loss"] - row["rsi_gain"]
        # Seuil au-dessus de la clôture (une hausse suffit) si RSI < E déjà,
        # sinon en dessous (il faut une baisse).
        return row["close"] + (k * gap if gap > 0 else k * gap / r)

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        if any(math.isnan(row[c]) for c in ("rsi", "sma_exit", "sma_trend")):
            return Signal(0.0, None, "indicateurs pas encore prêts")
        if ctx.position == 0:
            if row["close"] > row["sma_trend"] and row["rsi"] < p["entry"]:
                return Signal(p["max_exposure"], None, f"achat : repli (RSI2 {row['rsi']:.0f}) en tendance haussière")
            return Signal(0.0, None, "attente : pas de repli")
        if row["close"] > row["sma_exit"]:
            return Signal(0.0, None, "sortie : retour au-dessus de la moyenne 5 jours")
        return Signal(p["max_exposure"], None, "maintien")

    def outlook(self, row: Mapping[str, float], ctx: Context, unit: str = "") -> Outlook | None:
        p = self.params
        if any(math.isnan(row[c]) for c in ("rsi", "sma_exit", "sma_trend")):
            return None
        close = row["close"]
        if ctx.position != 0:
            level = row["sma_exit_next"]
            if math.isnan(level):
                return Outlook(f"Sortie si une clôture passe au-dessus de la moyenne {self.span(p['exit_sma'])}")
            return Outlook(f"Sortie si une clôture dépasse {fmt.level(level, close, unit)} : "
                           f"retour au-dessus de la moyenne {self.span(p['exit_sma'])}", {"exit": level})
        floor, ceiling = row["sma_trend_next"], self.rsi_level(row)
        trend = f"moyenne {self.span(p['trend_sma'])}"
        dip = f"RSI {p['rsi_period']} sous {p['entry']:g}"
        if math.isnan(floor) or math.isnan(ceiling):
            return None
        if floor < ceiling:
            return Outlook(f"Achat si une clôture tombe entre {fmt.price(floor, unit)} et {fmt.price(ceiling, unit)} "
                           f"({fmt.pct(floor / close - 1)} à {fmt.pct(ceiling / close - 1)}) : repli ({dip}) "
                           f"au-dessus de la {trend}", {"floor": floor, "ceiling": ceiling})
        return Outlook(f"Pas d'achat possible à la prochaine clôture : il faudrait un repli sous "
                       f"{fmt.price(ceiling, unit)} ({dip}) en restant au-dessus de {fmt.price(floor, unit)} "
                       f"({trend})", {"floor": floor, "ceiling": ceiling})
