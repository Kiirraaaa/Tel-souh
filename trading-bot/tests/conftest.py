"""Données synthétiques et fausse plateforme pour les tests (aucun accès réseau)."""

from __future__ import annotations

import copy
import itertools
import math
from datetime import datetime, timedelta

import ccxt
import numpy as np
import pandas as pd
import pytest

from tradebot.timeframes import timeframe_ms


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


class FakeExchange:
    """Plateforme en mémoire, au comportement proche de ccxt.

    Les bougies sont « révélées » selon l'heure simulée `now` ; les stops sont
    déclenchés quand le temps avance, comme chez une vraie plateforme.
    """

    id = "fake"

    def __init__(self, candles: pd.DataFrame, timeframe: str = "1d", cash: float = 10_000.0,
                 fee_rate: float = 0.001, base: str = "BTC", quote: str = "USD") -> None:
        self.candles = candles
        self.tf_ms = timeframe_ms(timeframe)
        self.base, self.quote = base, quote
        self.symbol = f"{base}/{quote}"
        self.fee_rate = fee_rate
        self.free = {quote: cash, base: 0.0}
        self.used = {quote: 0.0, base: 0.0}
        self.orders: dict[str, dict] = {}
        self.ids = itertools.count(1)
        self.has = {"createStopOrder": True, "fetchOHLCV": True}
        self.markets: dict = {}
        self.now: datetime | None = None
        self.fail_next_create = False
        self.created: list[dict] = []

    # -- temps -------------------------------------------------------------

    def set_time(self, now: datetime) -> None:
        self.now = now
        ts = pd.Timestamp(now)
        step = pd.Timedelta(milliseconds=self.tf_ms)
        for order in self.orders.values():
            if order["status"] != "open" or order["type"] != "stop":
                continue
            # Bougies entièrement écoulées depuis la pose du stop.
            mask = (self.candles.index >= order["placed_candle"]) & (self.candles.index + step <= ts)
            for t, c in self.candles[mask].iterrows():
                if c["low"] <= order["stopPrice"]:
                    px = min(c["open"], order["stopPrice"])
                    self._fill(order, px)
                    break

    def _current(self) -> pd.Series:
        ts = pd.Timestamp(self.now)
        visible = self.candles[self.candles.index <= ts]
        return visible.iloc[-1]

    def _current_time(self) -> pd.Timestamp:
        ts = pd.Timestamp(self.now)
        return self.candles.index[self.candles.index <= ts][-1]

    # -- API façon ccxt ------------------------------------------------------

    def load_markets(self):
        self.markets = {self.symbol: {"symbol": self.symbol, "limits": {"amount": {"min": 1e-5}, "cost": {"min": 5.0}}}}
        return self.markets

    def market(self, symbol):
        return self.markets[symbol]

    def fetch_ohlcv(self, symbol, timeframe, since=None, limit=None):
        ts = pd.Timestamp(self.now)
        visible = self.candles[self.candles.index <= ts]  # inclut la bougie en cours
        if limit:
            visible = visible.iloc[-limit:]
        return [[int(t.value // 1_000_000), r.open, r.high, r.low, r.close, r.volume] for t, r in visible.iterrows()]

    def fetch_ticker(self, symbol):
        px = float(self._current()["open"])
        return {"last": px, "bid": px, "ask": px}

    def amount_to_precision(self, symbol, amount):
        return f"{math.floor(amount * 1e8) / 1e8:.8f}"

    def price_to_precision(self, symbol, price):
        return f"{price:.2f}"

    def fetch_balance(self):
        total = {k: self.free[k] + self.used[k] for k in self.free}
        return {"free": dict(self.free), "used": dict(self.used), "total": total}

    def _fill(self, order, price):
        amount = order["amount"]
        cost = amount * price
        fee = cost * self.fee_rate
        if order["side"] == "buy":
            if cost + fee > self.free[self.quote] + 1e-9:
                raise ccxt.InsufficientFunds("fonds insuffisants")
            self.free[self.quote] -= cost + fee
            self.free[self.base] += amount
        else:
            src = self.used if order["type"] == "stop" else self.free
            if amount > src[self.base] + 1e-12:
                raise ccxt.InsufficientFunds("actif insuffisant")
            src[self.base] -= amount
            self.free[self.quote] += cost - fee
        order.update(status="closed", filled=amount, average=price, cost=cost,
                     fee={"cost": fee, "currency": self.quote}, fees=[{"cost": fee, "currency": self.quote}])

    def create_order(self, symbol, type, side, amount, price=None, params=None):
        params = params or {}
        self.created.append({"type": type, "side": side, "amount": float(amount), **params})
        if self.fail_next_create:
            self.fail_next_create = False
            raise ccxt.NetworkError("délai dépassé")
        oid = str(next(self.ids))
        order = {"id": oid, "symbol": symbol, "side": side, "amount": float(amount), "status": "open",
                 "filled": 0.0, "type": type}
        if "stopLossPrice" in params:
            if float(amount) > self.free[self.base] + 1e-12:
                raise ccxt.InsufficientFunds("actif insuffisant pour le stop")
            order.update(type="stop", stopPrice=float(params["stopLossPrice"]),
                         placed_candle=self._current_time())
            self.free[self.base] -= float(amount)
            self.used[self.base] += float(amount)
        else:
            self._fill(order, float(self._current()["open"]))
        self.orders[oid] = order
        return copy.deepcopy(order)

    def fetch_order(self, oid, symbol=None):
        return copy.deepcopy(self.orders[oid])

    def cancel_order(self, oid, symbol=None):
        order = self.orders.get(oid)
        if order is None or order["status"] != "open":
            raise ccxt.OrderNotFound(oid)
        order["status"] = "canceled"
        self.used[self.base] -= order["amount"]
        self.free[self.base] += order["amount"]
        return copy.deepcopy(order)


def close_time(candles: pd.DataFrame, i: int, delay_s: int = 60) -> datetime:
    step = candles.index[1] - candles.index[0]
    return (candles.index[i] + step + timedelta(seconds=delay_s)).to_pydatetime()
