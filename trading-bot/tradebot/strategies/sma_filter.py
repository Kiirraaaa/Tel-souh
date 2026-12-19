"""Filtre de moyenne mobile (Faber, « A Quantitative Approach to Tactical
Asset Allocation », 2007).

Investi quand le prix est au-dessus de sa moyenne des ~10 derniers mois
(200 séances), en liquidités sinon, avec une décision par mois. Sur les
actions, l'étude rapporte des rendements comparables à l'achat-conservation
avec une volatilité et des pertes maximales bien plus faibles. Le revers,
connu : des sorties inutiles dans les marchés haussiers hésitants.
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import indicators as ind
from .base import Context, Signal, Strategy
from .trend import vol_target_exposure
from .tsmom import new_month_flags


class SmaFilterStrategy(Strategy):
    name = "sma_filter"
    defaults = {
        "sma": 200,
        "monthly": True,
        # 0 = toujours 100 % investi au-dessus de la moyenne (règle d'origine).
        "target_vol": 0.0,
        "vol_lookback": 20,
        "max_exposure": 1.0,
    }

    def validate(self) -> None:
        if self.params["sma"] < 2:
            raise ValueError("sma doit valoir au moins 2")
        if not 0 < self.params["max_exposure"] <= 1:
            raise ValueError("max_exposure doit être dans ]0, 1] : pas d'effet de levier")

    @property
    def warmup(self) -> int:
        return max(self.params["sma"], self.params["vol_lookback"] + 1)

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        out = df.copy()
        out["sma"] = ind.sma(df["close"], p["sma"])
        out["vol"] = ind.realized_vol(df["close"], p["vol_lookback"], self.ppy(df))
        out["new_month"] = new_month_flags(df.index)
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        mem = ctx.memory
        if math.isnan(row["sma"]):
            return Signal(0.0, None, "indicateurs pas encore prêts")
        if not p["monthly"] or row["new_month"] or "invested" not in mem:
            mem["invested"] = bool(row["close"] > row["sma"])
        if not mem["invested"]:
            return Signal(0.0, None, "en liquidités : prix sous la moyenne 200 jours")
        size = vol_target_exposure(row["vol"], p["target_vol"], p["max_exposure"]) if p["target_vol"] else p["max_exposure"]
        return Signal(size, None, "investi : prix au-dessus de la moyenne 200 jours")
