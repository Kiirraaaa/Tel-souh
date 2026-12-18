"""Cassure de canal de Donchian (approche « turtle »), long uniquement.

* entrée : la clôture dépasse le plus haut des `entry` bougies précédentes ;
* sortie : stop au plus bas des `exit` dernières bougies, remonté à chaque
  clôture (il ne redescend jamais) ;
* même dimensionnement par volatilité cible que la stratégie de tendance.

Sert surtout de point de comparaison : si deux stratégies de tendance
différentes donnent des résultats voisins, l'effet est plus crédible qu'un
seul jeu de paramètres très optimisé.
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import indicators as ind
from ..timeframes import periods_per_year
from .base import Context, Signal, Strategy
from .trend import vol_target_exposure


class DonchianStrategy(Strategy):
    name = "donchian"
    defaults = {
        "entry": 55,
        "exit": 20,
        "vol_lookback": 30,
        "target_vol": 0.5,
        "max_exposure": 1.0,
    }

    def validate(self) -> None:
        p = self.params
        if p["entry"] < 2 or p["exit"] < 2:
            raise ValueError("entry et exit doivent valoir au moins 2")
        if not 0 < p["max_exposure"] <= 1:
            raise ValueError("max_exposure doit être dans ]0, 1] : pas d'effet de levier")

    @property
    def warmup(self) -> int:
        p = self.params
        return max(p["entry"] + 1, p["exit"], p["vol_lookback"] + 1)

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        out = df.copy()
        # Plus haut des `entry` bougies PRÉCÉDENTES (shift) : la bougie courante
        # doit le dépasser.
        out["upper"] = ind.highest(df["high"], p["entry"]).shift(1)
        out["lower"] = ind.lowest(df["low"], p["exit"])
        out["vol"] = ind.realized_vol(df["close"], p["vol_lookback"], periods_per_year(self.timeframe))
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        mem = ctx.memory
        if any(math.isnan(row[c]) for c in ("upper", "lower", "vol")):
            return Signal(0.0, None, "indicateurs pas encore prêts")
        size = vol_target_exposure(row["vol"], p["target_vol"], p["max_exposure"])

        if not ctx.in_position:
            mem.pop("stop", None)
            if row["close"] > row["upper"] and size > 0:
                mem["stop"] = row["lower"]
                return Signal(size, row["lower"], "entrée : cassure du canal")
            return Signal(0.0, None, "attente : pas de cassure")

        stop = max(mem.get("stop", -math.inf), row["lower"])
        mem["stop"] = stop
        return Signal(size, stop, "maintien")
