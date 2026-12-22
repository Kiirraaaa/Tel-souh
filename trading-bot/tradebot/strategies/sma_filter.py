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

from .. import formats as fmt
from .. import indicators as ind
from .base import Context, Outlook, Signal, Strategy
from .trend import vol_target_exposure
from .tsmom import new_month_flags, review_schedule


def next_sma_level(close: pd.Series, period: int) -> pd.Series:
    """Clôture c qui égalera la moyenne mobile de `period` clôtures à la
    bougie suivante : c > (somme des period − 1 dernières + c) / period
    revient à c > moyenne des period − 1 dernières. Causal."""
    if period < 2:
        return pd.Series(math.nan, index=close.index)
    return ind.sma(close, period - 1)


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
        # Prochaine revue et niveau de la moyenne à la clôture suivante (`outlook`).
        out["review_in"], out["review_ms"] = review_schedule(df.index, self.timeframe, p["monthly"])
        out["sma_next"] = next_sma_level(df["close"], p["sma"])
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

    def outlook(self, row: Mapping[str, float], ctx: Context, unit: str = "") -> Outlook | None:
        p = self.params
        invested = ctx.memory.get("invested")
        if invested is None or math.isnan(row["sma"]):
            return None
        close, mean = row["close"], f"moyenne {self.span(p['sma'])}"
        if not p["monthly"] or row["review_in"] == 1:
            # Revue à la prochaine clôture : niveau exact.
            level = row["sma_next"]
            detail = f"{fmt.price(level, unit)} ({fmt.pct(level / close - 1)}, niveau de la {mean})"
            if not p["monthly"]:
                what = "Sortie si une clôture passe sous" if invested else "Achat si une clôture dépasse"
                return Outlook(f"{what} {detail}", {"review": level})
            what = "sortie si le prix est alors sous" if invested else "achat si le prix dépasse alors"
            when = fmt.candle(row["review_ms"], self.timeframe)
            return Outlook(f"Revue mensuelle à la clôture {when} : {what} {detail}", {"review": level})
        when = ("au début du mois prochain" if math.isnan(row["review_ms"])
                else f"à la clôture {fmt.candle(row['review_ms'], self.timeframe)}")
        what = "sortie si le prix est alors sous" if invested else "achat si le prix est alors au-dessus de"
        # Le niveau dépendra des clôtures d'ici là : celui d'aujourd'hui, pour situer.
        return Outlook(f"Revue mensuelle {when} : {what} sa {mean} "
                       f"({fmt.price(row['sma'], unit)} aujourd'hui, {fmt.pct(row['sma'] / close - 1)})")
