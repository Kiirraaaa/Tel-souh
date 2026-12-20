"""Données synthétiques et fausse plateforme pour les tests (aucun accès réseau)."""

from __future__ import annotations

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest

from tradebot.virtual import VirtualExchange


def make_candles(n: int = 600, seed: int = 1, start: str = "2020-01-01", freq: str = "1D",
                 drift: float = 0.0005, vol: float = 0.03, price: float = 100.0) -> pd.DataFrame:
    """Marche aléatoire géométrique, avec ouverture = clôture précédente."""
    rng = np.random.default_rng(seed)
    # Alternance de phases haussières et baissières pour provoquer des signaux.
    regime = np.where((np.arange(n) // 120) % 2 == 0, 1.0, -1.0)
    rets = drift * 4 * regime + rng.normal(0, vol, n)
    close = price * np.exp(np.cumsum(rets))
    open_ = np.concatenate([[price], close[:-1]])
    spread = np.abs(rng.normal(0, vol / 2, n))
    high = np.maximum(open_, close) * (1 + spread)
    low = np.minimum(open_, close) * (1 - spread)
    idx = pd.date_range(start, periods=n, freq=freq, tz="UTC", name="time")
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": 1.0}, index=idx
    )


@pytest.fixture
def candles() -> pd.DataFrame:
    return make_candles()


class FakeExchange(VirtualExchange):
    """La plateforme virtuelle du labo, sans glissement, pour les tests."""

    def __init__(self, candles: pd.DataFrame, timeframe: str = "1d", cash: float = 10_000.0,
                 fee_rate: float = 0.001, base: str = "BTC", quote: str = "USD", kraken_like: bool = False) -> None:
        super().__init__(candles, timeframe, cash=cash, fee_rate=fee_rate, slippage=0.0,
                         base=base, quote=quote, min_cost=5.0, min_amount=1e-5, kraken_like=kraken_like)


def close_time(candles: pd.DataFrame, i: int, delay_s: int = 60) -> datetime:
    step = candles.index[1] - candles.index[0]
    return (candles.index[i] + step + timedelta(seconds=delay_s)).to_pydatetime()
