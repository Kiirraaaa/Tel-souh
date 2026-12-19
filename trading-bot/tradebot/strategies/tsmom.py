"""Momentum en série temporelle (Moskowitz, Ooi et Pedersen, 2012).

La règle la mieux documentée de la finance quantitative : on achète un
marché dont le rendement des 12 derniers mois est positif, on le vend (ou on
reste à l'écart) s'il est négatif. Hurst, Ooi et Pedersen (« A Century of
Evidence on Trend-Following », 2017) la trouvent rentable sur plus d'un
siècle, sur 67 marchés d'actions, d'obligations, de devises et de matières
premières, et particulièrement utile pendant les crises.

* signal : signe du rendement sur `lookback` bougies (252 = un an de bourse) ;
* revu une fois par mois (`monthly`), comme dans les études, pour éviter
  les allers-retours quand le rendement annuel frôle zéro ;
* taille : volatilité cible `target_vol`, sans effet de levier ;
* `allow_short` : vente à découvert quand le signal est négatif (forex,
  labo) ; sinon on reste en liquidités.
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import indicators as ind
from .base import Context, Signal, Strategy
from .trend import vol_target_exposure


def new_month_flags(index: pd.DatetimeIndex) -> pd.Series:
    """Vrai sur la première bougie de chaque mois (ne regarde que la bougie
    précédente : causal)."""
    months = pd.Series(index.year * 12 + index.month, index=index)
    return months != months.shift(1)


class TsmomStrategy(Strategy):
    name = "tsmom"
    defaults = {
        "lookback": 252,
        "vol_lookback": 60,
        "target_vol": 0.15,
        "max_exposure": 1.0,
        "monthly": True,
        "allow_short": False,
    }

    def validate(self) -> None:
        p = self.params
        if p["lookback"] < 2:
            raise ValueError("lookback doit valoir au moins 2")
        if not 0 < p["max_exposure"] <= 1:
            raise ValueError("max_exposure doit être dans ]0, 1] : pas d'effet de levier")

    @property
    def warmup(self) -> int:
        p = self.params
        return max(p["lookback"] + 1, p["vol_lookback"] + 1)

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        out = df.copy()
        out["momentum"] = df["close"] / df["close"].shift(p["lookback"]) - 1
        out["vol"] = ind.realized_vol(df["close"], p["vol_lookback"], self.ppy(df))
        out["new_month"] = new_month_flags(df.index)
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        mem = ctx.memory
        if math.isnan(row["momentum"]) or math.isnan(row["vol"]):
            return Signal(0.0, None, "indicateurs pas encore prêts")
        if not p["monthly"] or row["new_month"] or "direction" not in mem:
            if row["momentum"] > 0:
                mem["direction"] = 1
            else:
                mem["direction"] = -1 if self.allows_short else 0
        direction = mem["direction"]
        if direction == 0:
            return Signal(0.0, None, f"attente : rendement sur un an {row['momentum']:+.1%}")
        size = vol_target_exposure(row["vol"], p["target_vol"], p["max_exposure"])
        reason = "tendance annuelle haussière" if direction > 0 else "tendance annuelle baissière : vendeur"
        return Signal(direction * size, None, reason)
