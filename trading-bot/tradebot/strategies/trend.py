"""Suivi de tendance, long uniquement.

C'est l'approche la mieux étayée pour un bot simple en crypto : le
« momentum en série temporelle » (acheter ce qui monte, rester à l'écart de ce
qui baisse) est l'effet le plus robuste relevé par la recherche sur ce marché,
et il se concentre dans les phases haussières, d'où le choix de ne jamais
vendre à découvert.

Règles (volontairement peu nombreuses, pour limiter le sur-ajustement) :

* tendance haussière : EMA rapide > EMA lente et clôture > EMA lente ;
* entrée à l'ouverture suivante quand la tendance est haussière ;
* sortie quand la tendance se retourne, ou par un stop suiveur placé à
  `atr_mult` ATR sous la plus haute clôture depuis l'entrée ;
* après un stop, on ne rachète que si le prix dépasse le sommet d'avant le
  stop (la tendance a repris), ou après un retournement complet ;
* taille de position : on vise une volatilité annuelle `target_vol`. Plus le
  marché est agité, moins on investit, sans jamais dépasser `max_exposure`
  (1 = 100 % du capital, aucun effet de levier).
"""

from __future__ import annotations

import math
from typing import Mapping

import pandas as pd

from .. import formats as fmt
from .. import indicators as ind
from .base import Context, Outlook, Signal, Strategy


def vol_target_exposure(realized: float, target_vol: float, max_exposure: float) -> float:
    """Exposition qui ramène la volatilité du portefeuille vers `target_vol`."""
    if not target_vol or target_vol <= 0:
        return max_exposure
    if not realized or math.isnan(realized) or realized <= 0:
        return 0.0
    return max(0.0, min(max_exposure, target_vol / realized))


class TrendStrategy(Strategy):
    name = "trend"
    defaults = {
        "fast": 20,
        "slow": 100,
        "atr_period": 14,
        "atr_mult": 5.0,
        "vol_lookback": 30,
        "target_vol": 0.5,
        "max_exposure": 1.0,
    }

    def validate(self) -> None:
        p = self.params
        if not 1 < p["fast"] < p["slow"]:
            raise ValueError("Il faut 1 < fast < slow")
        if p["atr_mult"] <= 0:
            raise ValueError("atr_mult doit être positif")
        if not 0 < p["max_exposure"] <= 1:
            raise ValueError("max_exposure doit être dans ]0, 1] : pas d'effet de levier")

    @property
    def warmup(self) -> int:
        p = self.params
        return max(p["slow"], p["atr_period"] + 1, p["vol_lookback"] + 1)

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        p = self.params
        out = df.copy()
        out["ema_fast"] = ind.ema(df["close"], p["fast"])
        out["ema_slow"] = ind.ema(df["close"], p["slow"])
        out["atr"] = ind.atr(df, p["atr_period"])
        out["vol"] = ind.realized_vol(df["close"], p["vol_lookback"], self.ppy(df))
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        p = self.params
        mem = ctx.memory
        close, atr = row["close"], row["atr"]
        if any(math.isnan(row[c]) for c in ("ema_fast", "ema_slow", "atr", "vol")):
            return Signal(0.0, None, "indicateurs pas encore prêts")

        uptrend = row["ema_fast"] > row["ema_slow"] and close > row["ema_slow"]
        size = vol_target_exposure(row["vol"], p["target_vol"], p["max_exposure"])

        if ctx.stopped_out:
            # On retient le sommet atteint avant le stop : il faudra le dépasser.
            mem["reentry_above"] = mem.get("trail_high", close)
        if not uptrend:
            mem.pop("reentry_above", None)

        if not ctx.in_position:
            mem.pop("trail_high", None)
            mem.pop("stop", None)
            if not uptrend:
                return Signal(0.0, None, "attente : pas de tendance haussière")
            level = mem.get("reentry_above")
            if level is not None and close <= level:
                return Signal(0.0, None, f"attente : reprise au-dessus de {level:.2f} après le stop")
            if size <= 0:
                return Signal(0.0, None, "attente : volatilité indisponible")
            mem.pop("reentry_above", None)
            stop = close - p["atr_mult"] * atr
            mem["trail_high"], mem["stop"] = close, stop
            return Signal(size, stop, "entrée : tendance haussière")

        if not uptrend:
            mem.pop("trail_high", None)
            mem.pop("stop", None)
            return Signal(0.0, None, "sortie : fin de la tendance")

        trail_high = max(mem.get("trail_high", close), close)
        stop = max(mem.get("stop", -math.inf), trail_high - p["atr_mult"] * atr)
        mem["trail_high"], mem["stop"] = trail_high, stop
        if stop >= close:
            mem.pop("trail_high", None)
            mem.pop("stop", None)
            mem["reentry_above"] = trail_high
            return Signal(0.0, None, "sortie : clôture sous le stop suiveur")
        return Signal(size, stop, "maintien")

    def trend_level(self, row: Mapping[str, float]) -> float:
        """Clôture au-dessus de laquelle la tendance sera haussière à la
        bougie suivante. Chaque EMA y vaudra a·c + (1 − a)·e (a = 2 / (n + 1)) :
        « c > EMA lente » revient à c > e_lente, et « EMA rapide > EMA lente »
        à c au-dessus du croisement des deux."""
        p = self.params
        af, a_s = 2.0 / (p["fast"] + 1), 2.0 / (p["slow"] + 1)
        ef, es = row["ema_fast"], row["ema_slow"]
        cross = ((1 - a_s) * es - (1 - af) * ef) / (af - a_s)
        return max(es, cross)

    def outlook(self, row: Mapping[str, float], ctx: Context, unit: str = "") -> Outlook | None:
        if any(math.isnan(row[c]) for c in ("ema_fast", "ema_slow", "atr", "vol")):
            return None
        close, mem = row["close"], ctx.memory
        level = self.trend_level(row)
        if not ctx.in_position:
            reentry = mem.get("reentry_above")
            if reentry is not None and reentry > level:
                return Outlook(f"Achat si une clôture dépasse {fmt.level(reentry, close, unit)} : "
                               "reprise au-dessus du sommet d'avant le stop", {"entry": reentry})
            fast, slow = (f"moyenne {self.span(self.params[k])}" for k in ("fast", "slow"))
            # Moyenne rapide au-dessus de la lente : il suffit de clôturer
            # au-dessus de la lente. Sinon, le niveau est celui où la rapide la
            # repasserait en une seule clôture : souvent très loin, et il
            # baisse de jour en jour quand les deux se rapprochent.
            why = (f"tendance haussière (retour au-dessus de la {slow})" if row["ema_fast"] > row["ema_slow"]
                   else f"la {fast} repasserait alors au-dessus de la {slow}")
            return Outlook(f"Achat si une clôture dépasse {fmt.level(level, close, unit)} : {why}", {"entry": level})
        stop = mem.get("stop")
        if stop is None or not math.isfinite(stop):
            return None
        text = f"Sortie si le prix passe sous le stop suiveur {fmt.level(stop, close, unit)}"
        levels = {"stop": stop}
        if level > stop:
            # Plus bas, une clôture sous ce niveau a déjà touché le stop.
            text += f" ou si une clôture passe sous {fmt.level(level, close, unit)} : fin de tendance"
            levels["trend"] = level
        return Outlook(text, levels)
