"""Indicateurs techniques, tous causaux.

Chaque valeur à l'indice t ne dépend que des bougies 0..t : calculer un
indicateur sur un historique tronqué donne exactement les mêmes valeurs que
sur l'historique complet (vérifié par tests/test_indicators.py). C'est la
première protection contre le biais d'anticipation (« look-ahead »).
"""

from __future__ import annotations

import numpy as np
import pandas as pd


def sma(series: pd.Series, period: int) -> pd.Series:
    return series.rolling(period, min_periods=period).mean()


def ema(series: pd.Series, period: int) -> pd.Series:
    """Moyenne mobile exponentielle classique (alpha = 2 / (n + 1)).

    Les `period - 1` premières valeurs sont laissées vides : elles reposent sur
    trop peu de données pour être fiables.
    """
    out = series.ewm(span=period, adjust=False, min_periods=period).mean()
    return out


def wilder(series: pd.Series, period: int) -> pd.Series:
    """Lissage de Wilder (alpha = 1 / n), utilisé par l'ATR et le RSI."""
    return series.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()


def true_range(df: pd.DataFrame) -> pd.Series:
    prev_close = df["close"].shift(1)
    ranges = pd.concat(
        [
            df["high"] - df["low"],
            (df["high"] - prev_close).abs(),
            (df["low"] - prev_close).abs(),
        ],
        axis=1,
    )
    return ranges.max(axis=1, skipna=True)


def atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """Average True Range de Wilder : amplitude moyenne d'une bougie."""
    return wilder(true_range(df), period)


def rsi(series: pd.Series, period: int = 14) -> pd.Series:
    delta = series.diff()
    gain = wilder(delta.clip(lower=0.0), period)
    loss = wilder((-delta).clip(lower=0.0), period)
    rs = gain / loss.replace(0.0, np.nan)
    out = 100.0 - 100.0 / (1.0 + rs)
    # Aucune baisse sur la période : RSI = 100.
    return out.where(loss != 0.0, 100.0).where(gain.notna())


def realized_vol(series: pd.Series, period: int, periods_per_year: float) -> pd.Series:
    """Volatilité annualisée des rendements logarithmiques sur `period` bougies."""
    log_ret = np.log(series / series.shift(1))
    return log_ret.rolling(period, min_periods=period).std() * np.sqrt(periods_per_year)


def highest(series: pd.Series, period: int) -> pd.Series:
    return series.rolling(period, min_periods=period).max()


def lowest(series: pd.Series, period: int) -> pd.Series:
    return series.rolling(period, min_periods=period).min()
