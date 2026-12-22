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

import numpy as np
import pandas as pd

from .. import formats as fmt
from .. import indicators as ind
from ..timeframes import timeframe_ms, weekdays_only
from .base import Context, Outlook, Signal, Strategy
from .trend import vol_target_exposure


def new_month_flags(index: pd.DatetimeIndex) -> pd.Series:
    """Vrai sur la première bougie de chaque mois (ne regarde que la bougie
    précédente : causal)."""
    months = pd.Series(index.year * 12 + index.month, index=index)
    return months != months.shift(1)


def review_schedule(index: pd.DatetimeIndex, timeframe: str, monthly: bool) -> tuple[np.ndarray, np.ndarray]:
    """Pour `outlook` : à chaque bougie, nombre de bougies jusqu'à la
    prochaine revue (1 = la suivante) et heure d'ouverture de celle-ci (ms).
    Revue mensuelle : première bougie qui ouvre le mois suivant. Ne dépend que
    de la date de la bougie (causal). Bougies régulières supposées (crypto,
    ouverte en continu) ; marché fermé le week-end : inconnu (NaN)."""
    tf = timeframe_ms(timeframe)
    stamps = (index.tz_convert(None) if index.tz is not None else index).to_numpy()  # UTC
    opens = stamps.astype("datetime64[ms]").astype(np.int64).astype(float)
    if not monthly:
        bars = np.ones(len(index))
    else:
        next_month = (stamps.astype("datetime64[M]") + np.timedelta64(1, "M")).astype("datetime64[ms]")
        bars = np.ceil((next_month.astype(np.int64) - opens) / tf)
    review = opens + bars * tf
    if tf < fmt.WEEK_MS and weekdays_only(index):
        # Marché fermé le week-end (détecté sur tout l'historique, comme le
        # nombre de bougies par an) : date de la prochaine bougie inconnue.
        review[:] = np.nan
        if monthly:
            bars[:] = np.nan
    return bars, review


def lookback_close(close: pd.Series, bars: np.ndarray, lookback: int) -> np.ndarray:
    """Clôture `lookback` bougies avant la bougie située `bars` plus loin :
    la référence du rendement à cette bougie, connue dès maintenant tant que
    bars <= lookback (sinon NaN : elle est encore à venir)."""
    values = close.to_numpy(float)
    pos = np.arange(len(values)) + np.nan_to_num(bars, nan=lookback + 1.0) - lookback
    known = (bars <= lookback) & (pos >= 0)
    return np.where(known, values[np.clip(pos, 0, len(values) - 1).astype(int)], np.nan)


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
        # Prochaine revue et cours de référence de son rendement (`outlook`).
        out["review_in"], out["review_ms"] = review_schedule(df.index, self.timeframe, p["monthly"])
        out["review_ref"] = lookback_close(df["close"], out["review_in"].to_numpy(), p["lookback"])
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

    def outlook(self, row: Mapping[str, float], ctx: Context, unit: str = "") -> Outlook | None:
        p = self.params
        direction = ctx.memory.get("direction")
        if direction is None or math.isnan(row["vol"]):
            return None
        close, ref = row["close"], row["review_ref"]
        if direction > 0:
            what = "passage à la vente" if self.allows_short else "sortie"
            cond = ("si le prix est alors sous", "si une clôture passe sous")
        else:
            what = "passage à l'achat" if direction < 0 else "achat"
            cond = ("si le prix dépasse alors", "si une clôture dépasse")
        if p["monthly"]:
            when = ("au début du mois prochain" if math.isnan(row["review_ms"])
                    else f"à la clôture {fmt.candle(row['review_ms'], self.timeframe)}")
            text = f"Revue mensuelle {when} : {what} {cond[0]}"
        else:
            text = f"{what[0].upper()}{what[1:]} {cond[1]}"
        if math.isnan(ref):
            return Outlook(f"{text} son cours de {p['lookback']} bougies plus tôt")
        text += f" {fmt.level(ref, close, unit)}"
        if not math.isnan(row["review_ms"]):
            text += f", son cours du {fmt.date(row['review_ms'] - p['lookback'] * timeframe_ms(self.timeframe))}"
        return Outlook(text, {"review": ref})
