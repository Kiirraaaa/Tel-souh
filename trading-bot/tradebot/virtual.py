"""Plateforme virtuelle : un compte de démonstration entièrement hors ligne.

`VirtualExchange` imite l'interface ccxt utilisée par le bot (bougies, prix,
soldes, ordres au marché, stops posés chez la plateforme, annulations) et
rejoue un historique réel. Le *vrai* bot (`Trader` + `LiveBroker`, le même
code que pour un compte réel) tourne dessus jour après jour : c'est un test
de bout en bout, sans argent et sans réseau.

Ce qu'elle reproduit d'une vraie plateforme :

* le temps passe : seules les bougies déjà ouvertes sont visibles, et la
  dernière est encore en cours ;
* un ordre au marché est exécuté au prix d'ouverture de la bougie en cours,
  moins favorable du glissement (`slippage`), avec des frais ;
* un stop posé chez la plateforme réserve l'actif (solde « utilisé ») et se
  déclenche tout seul quand une bougie passe dessous, même si le bot ne
  regarde pas ; exécution au stop, ou à l'ouverture en cas de trou ;
* soldes libres et réservés, minimums d'ordre, arrondis de quantité ;
* pannes à la demande (`fail_next_create`) pour tester la prudence du bot.
"""

from __future__ import annotations

import copy
import itertools
import logging
import math
import shutil
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from pathlib import Path

import ccxt
import numpy as np
import pandas as pd

from .backtest import Costs
from .broker import LiveBroker
from .config import Config, ExchangeConfig, StrategyConfig
from .live import Trader
from .notify import NullNotifier
from .risk import RiskLimits
from .state import StateStore
from .strategies import build_strategy
from .timeframes import infer_periods_per_year, timeframe_ms


class VirtualExchange:
    id = "virtuel"

    def __init__(
        self,
        candles: pd.DataFrame,
        timeframe: str = "1d",
        cash: float = 10_000.0,
        fee_rate: float = 0.001,
        slippage: float = 0.0,
        base: str = "BTC",
        quote: str = "USD",
        min_cost: float = 5.0,
        min_amount: float = 1e-8,
        amount_decimals: int = 8,
    ) -> None:
        self.candles = candles
        self.tf_ms = timeframe_ms(timeframe)
        self.step = pd.Timedelta(milliseconds=self.tf_ms)
        self.base, self.quote = base, quote
        self.symbol = f"{base}/{quote}"
        self.fee_rate, self.slippage = fee_rate, slippage
        self.min_cost, self.min_amount = min_cost, min_amount
        self.amount_decimals = amount_decimals
        self.free = {quote: float(cash), base: 0.0}
        self.used = {quote: 0.0, base: 0.0}
        self.orders: dict[str, dict] = {}
        self.ids = itertools.count(1)
        self.has = {"createStopOrder": True, "createStopLossOrder": True, "fetchOHLCV": True}
        self.markets: dict = {}
        self.now: datetime | None = None
        self.fail_next_create = False
        self.created: list[dict] = []
        # Colonnes en tableaux numpy : rejouer des milliers de jours reste rapide.
        self._index = candles.index
        self._ms = candles.index.as_unit("ms").asi8
        self._o = candles["open"].to_numpy(float)
        self._h = candles["high"].to_numpy(float)
        self._l = candles["low"].to_numpy(float)
        self._c = candles["close"].to_numpy(float)
        self._v = candles["volume"].to_numpy(float) if "volume" in candles else np.zeros(len(candles))

    # -- temps -------------------------------------------------------------

    def _visible(self) -> int:
        """Nombre de bougies déjà ouvertes à l'heure `now` (la dernière est en cours)."""
        if self.now is None:
            raise RuntimeError("Heure virtuelle non définie : appelez set_time()")
        return int(np.searchsorted(self._index, pd.Timestamp(self.now), side="right"))

    def _elapsed(self) -> int:
        """Nombre de bougies entièrement terminées à l'heure `now`."""
        return int(np.searchsorted(self._index + self.step, pd.Timestamp(self.now), side="right"))

    def set_time(self, now: datetime) -> None:
        """Avance l'horloge et déclenche les stops touchés entre-temps."""
        self.now = now
        done = self._elapsed()
        for order in self.orders.values():
            if order["status"] != "open" or order["type"] != "stop":
                continue
            for i in range(order["_next"], done):
                if self._l[i] <= order["stopPrice"]:
                    self._fill(order, min(self._o[i], order["stopPrice"]))
                    break
            else:
                order["_next"] = max(order["_next"], done)

    def _current(self) -> int:
        n = self._visible()
        if n == 0:
            raise ccxt.ExchangeError("Aucune bougie à cette date")
        return n - 1

    def last_close(self) -> float:
        """Dernière clôture connue (bougie terminée) : pour valoriser le compte."""
        done = self._elapsed()
        return float(self._c[done - 1]) if done else float(self._o[0])

    # -- API façon ccxt ------------------------------------------------------

    def load_markets(self):
        self.markets = {
            self.symbol: {
                "symbol": self.symbol,
                "limits": {"amount": {"min": self.min_amount}, "cost": {"min": self.min_cost}},
            }
        }
        return self.markets

    def market(self, symbol):
        return self.markets[symbol]

    def fetch_ohlcv(self, symbol, timeframe, since=None, limit=None):
        n = self._visible()  # inclut la bougie en cours, comme une vraie plateforme
        lo = 0
        if since is not None:
            lo = int(np.searchsorted(self._ms, since, side="left"))
        hi = n
        if limit:
            if since is None:
                lo = max(lo, n - limit)
            else:
                hi = min(n, lo + limit)
        cols = (self._ms[lo:hi], self._o[lo:hi], self._h[lo:hi], self._l[lo:hi], self._c[lo:hi], self._v[lo:hi])
        return [list(r) for r in zip(*(c.tolist() for c in cols))]

    def fetch_ticker(self, symbol):
        px = float(self._o[self._current()])
        return {"last": px, "bid": px * (1 - self.slippage), "ask": px * (1 + self.slippage)}

    def amount_to_precision(self, symbol, amount):
        q = 10 ** self.amount_decimals
        return f"{math.floor(float(amount) * q) / q:.{self.amount_decimals}f}"

    def price_to_precision(self, symbol, price):
        return f"{float(price):.6g}"

    def fetch_balance(self):
        total = {k: self.free[k] + self.used[k] for k in self.free}
        return {"free": dict(self.free), "used": dict(self.used), "total": total}

    def total_value(self, price: float | None = None) -> float:
        price = self.last_close() if price is None else price
        return self.free[self.quote] + self.used[self.quote] + (self.free[self.base] + self.used[self.base]) * price

    def _fill(self, order, ref_price):
        amount = order["amount"]
        side = order["side"]
        price = ref_price * (1 + self.slippage if side == "buy" else 1 - self.slippage)
        cost = amount * price
        fee = cost * self.fee_rate
        if side == "buy":
            if cost + fee > self.free[self.quote] + 1e-9:
                raise ccxt.InsufficientFunds(f"fonds insuffisants : {cost + fee:.2f} > {self.free[self.quote]:.2f}")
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
            raise ccxt.NetworkError("délai dépassé (panne simulée)")
        amount = float(amount)
        if amount < self.min_amount:
            raise ccxt.InvalidOrder(f"quantité {amount} sous le minimum {self.min_amount}")
        cur = self._current()
        oid = str(next(self.ids))
        order = {"id": oid, "symbol": symbol, "side": side, "amount": amount, "status": "open",
                 "filled": 0.0, "type": type}
        if "stopLossPrice" in params:
            if side != "sell":
                raise ccxt.InvalidOrder("stop de vente uniquement (compte au comptant)")
            if amount > self.free[self.base] + 1e-12:
                raise ccxt.InsufficientFunds("actif insuffisant pour le stop")
            order.update(type="stop", stopPrice=float(params["stopLossPrice"]), _next=cur)
            self.free[self.base] -= amount
            self.used[self.base] += amount
        else:
            if amount * self._o[cur] < self.min_cost:
                raise ccxt.InvalidOrder(f"montant sous le minimum de {self.min_cost} {self.quote}")
            self._fill(order, float(self._o[cur]))
        self.orders[oid] = order
        return copy.deepcopy(order)

    def fetch_order(self, oid, symbol=None):
        if oid not in self.orders:
            raise ccxt.OrderNotFound(oid)
        return copy.deepcopy(self.orders[oid])

    def cancel_order(self, oid, symbol=None):
        order = self.orders.get(oid)
        if order is None or order["status"] != "open":
            raise ccxt.OrderNotFound(oid)
        order["status"] = "canceled"
        self.used[self.base] -= order["amount"]
        self.free[self.base] += order["amount"]
        return copy.deepcopy(order)


# --------------------------------------------------------------------------- #
# Rejouer un historique avec le vrai bot
# --------------------------------------------------------------------------- #

@dataclass
class Simulation:
    equity: pd.Series
    journal: pd.DataFrame
    exchange: VirtualExchange
    stops_placed: int
    halted: str | None
    actions: dict[str, int] = field(default_factory=dict)


def simulate(
    candles: pd.DataFrame,
    strategy: str,
    params: dict | None,
    costs: Costs,
    limits: RiskLimits,
    state_dir: str | Path,
    capital: float = 10_000.0,
    symbol: str = "BTC/USD",
    timeframe: str = "1d",
    start: pd.Timestamp | None = None,
    delay_s: int = 60,
    amount_decimals: int = 8,
) -> Simulation:
    """Fait tourner le bot réel (Trader + LiveBroker) sur la plateforme
    virtuelle, une bougie après l'autre, comme le ferait cron."""
    if infer_periods_per_year(candles.index, timeframe) == 252:
        # Bourse fermée le week-end et les jours fériés : le lundi, la
        # dernière bougie a trois jours ou plus sans être « périmée ».
        limits = replace(limits, stale_bars=max(limits.stale_bars, 7))
    state_dir = Path(state_dir)
    if state_dir.exists():
        shutil.rmtree(state_dir)  # chaque simulation repart d'un compte neuf
    base, quote = symbol.split("/")
    cfg = Config(
        mode="live",
        capital=capital,
        exchange=ExchangeConfig(id="virtuel", symbol=symbol, timeframe=timeframe),
        strategy=StrategyConfig(name=strategy, params=dict(params or {})),
        risk=limits,
        costs=costs,
        state_dir=str(state_dir),
    )
    cfg.validate()
    ex = VirtualExchange(candles, timeframe, cash=capital, fee_rate=costs.fee_rate, slippage=costs.slippage,
                         base=base, quote=quote, min_cost=max(limits.min_order_value, 1.0),
                         amount_decimals=amount_decimals)
    broker = LiveBroker(ex, symbol, timeframe, costs, fill_timeout=1)
    strat = build_strategy(strategy, timeframe, params)
    trader = Trader(cfg, broker, strat, StateStore(state_dir), NullNotifier())

    index = candles.index
    first = strat.warmup - 1
    if start is not None:
        first = max(first, int(np.searchsorted(index, start)))
    times, values = [], []
    actions: dict[str, int] = {}
    halted = None
    live_log = logging.getLogger("tradebot")
    level = live_log.level
    live_log.setLevel(logging.WARNING)  # un message par jour serait illisible
    try:
        for i in range(first, len(index) - 1):
            # Juste après l'ouverture de la bougie i+1 (le lundi matin après la
            # clôture du vendredi, pour une bourse fermée le week-end).
            now = (index[i + 1] + timedelta(seconds=delay_s)).to_pydatetime()
            ex.set_time(now)
            report = trader.run_cycle(now)
            actions[report.action] = actions.get(report.action, 0) + 1
            if report.action == "arrêté" and halted is None:
                halted = trader.store.load().halt_reason
            times.append(index[i])
            values.append(ex.total_value(float(candles["close"].iloc[i])))
    finally:
        live_log.setLevel(level)
    journal = pd.read_csv(trader.store.journal_path) if trader.store.journal_path.exists() else pd.DataFrame()
    stops = sum(1 for o in ex.created if "stopLossPrice" in o)
    return Simulation(pd.Series(values, index=pd.DatetimeIndex(times), name="equity"), journal, ex, stops, halted, actions)
