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

from .. import indicators as ind
from .base import Context, Signal, Strategy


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
        return out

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
