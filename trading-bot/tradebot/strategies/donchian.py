"""Cassure de canal de Donchian (approche « turtle »).

* entrée à l'achat : la clôture dépasse le plus haut des `entry` bougies
  précédentes ;
* sortie : stop au plus bas des `exit` dernières bougies, remonté à chaque
  clôture (il ne redescend jamais) ;
* avec `allow_short` (labo, forex) : symétrique à la vente, entrée sous le
  plus bas des `entry` bougies, stop au plus haut des `exit` dernières ;
* même dimensionnement par volatilité cible que la stratégie de tendance.
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import indicators as ind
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
        "allow_short": False,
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
        # Extrêmes des `entry` bougies PRÉCÉDENTES (shift) : la bougie courante
        # doit les dépasser.
        out["upper"] = ind.highest(df["high"], p["entry"]).shift(1)
        out["lower"] = ind.lowest(df["low"], p["exit"])
        if self.allows_short:
            out["lower_entry"] = ind.lowest(df["low"], p["entry"]).shift(1)
            out["upper_exit"] = ind.highest(df["high"], p["exit"])
        out["vol"] = ind.realized_vol(df["close"], p["vol_lookback"], self.ppy(df))
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        mem = ctx.memory
        needed = ("upper", "lower", "vol") + (("lower_entry", "upper_exit") if self.allows_short else ())
        if any(math.isnan(row[c]) for c in needed):
            return Signal(0.0, None, "indicateurs pas encore prêts")
        size = vol_target_exposure(row["vol"], p["target_vol"], p["max_exposure"])

        if ctx.position == 0:
            mem.pop("stop", None)
            if size <= 0:
                return Signal(0.0, None, "attente : volatilité indisponible")
            if row["close"] > row["upper"]:
                mem["stop"] = row["lower"]
                return Signal(size, row["lower"], "entrée : cassure du canal")
            if self.allows_short and row["close"] < row["lower_entry"]:
                mem["stop"] = row["upper_exit"]
                return Signal(-size, row["upper_exit"], "vente à découvert : cassure par le bas")
            return Signal(0.0, None, "attente : pas de cassure")

        if ctx.position > 0:
            stop = max(mem.get("stop", -math.inf), row["lower"])
            mem["stop"] = stop
            return Signal(size, stop, "maintien")

        stop = min(mem.get("stop", math.inf), row["upper_exit"])
        mem["stop"] = stop
        return Signal(-size, stop, "maintien (vendeur)")
