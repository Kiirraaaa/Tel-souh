"""Plateforme virtuelle : un compte de démonstration entièrement hors ligne.

`VirtualExchange` imite l'interface ccxt utilisée par le bot (bougies, prix,
soldes, ordres au marché, stops posés chez la plateforme, modifications,
annulations, recherche par identifiant client) et rejoue un historique réel,
sur un ou plusieurs marchés qui partagent le même compte. Le *vrai* bot
(`Trader` + `LiveBroker`, le même code que pour un compte réel) tourne dessus
jour après jour : c'est un test de bout en bout, sans argent et sans réseau.

Ce qu'elle reproduit d'une vraie plateforme :

* le temps passe : seules les bougies déjà ouvertes sont visibles, et la
  dernière est encore en cours ;
* un ordre au marché est exécuté au prix d'ouverture de la bougie en cours,
  moins favorable du glissement (`slippage`), avec des frais ;
* un stop posé chez la plateforme réserve l'actif (solde « utilisé ») et se
  déclenche tout seul quand une bougie passe dessous, même si le bot ne
  regarde pas ; exécution au stop, ou à l'ouverture en cas de trou ;
* soldes libres et réservés, minimums d'ordre, arrondis de quantité ;
* réponses « à la Kraken » en option : l'envoi d'un ordre ne renvoie que son
  identifiant, il faut le relire pour connaître son exécution ;
* pannes à la demande (`inject`) : erreur avant ou après l'envoi d'un ordre,
  lectures impossibles... pour tester la prudence du bot.
"""

from __future__ import annotations

import copy
import itertools
import logging
import math
import re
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
from .state import SIMULATION_MARKER, StateStore
from .strategies import build_strategy
from .timeframes import infer_periods_per_year, timeframe_ms

FINAL = ("closed", "canceled", "expired", "rejected")


class _Book:
    """Historique d'un marché, en tableaux numpy (rejouer des milliers de jours reste rapide)."""

    def __init__(self, candles: pd.DataFrame) -> None:
        self.candles = candles
        self.index = candles.index
        self.ms = candles.index.as_unit("ms").asi8
        self.o = candles["open"].to_numpy(float, copy=True)
        self.h = candles["high"].to_numpy(float, copy=True)
        self.l = candles["low"].to_numpy(float, copy=True)
        self.c = candles["close"].to_numpy(float, copy=True)
        self.v = candles["volume"].to_numpy(float, copy=True) if "volume" in candles else np.zeros(len(candles))


class VirtualExchange:
    id = "virtuel"

    def __init__(
        self,
        candles: pd.DataFrame | dict[str, pd.DataFrame],
        timeframe: str = "1d",
        cash: float = 10_000.0,
        fee_rate: float = 0.001,
        slippage: float = 0.0,
        base: str = "BTC",
        quote: str = "USD",
        min_cost: float = 5.0,
        min_amount: float = 1e-8,
        amount_decimals: int = 8,
        kraken_like: bool = False,
    ) -> None:
        if isinstance(candles, pd.DataFrame):
            candles = {f"{base}/{quote}": candles}
        if not candles:
            raise ValueError("Aucun marché")
        quotes = {s.split("/")[1] for s in candles}
        if len(quotes) != 1:
            raise ValueError("Tous les marchés doivent avoir la même devise de cotation")
        self.quote = quotes.pop()
        self.books = {s: _Book(df) for s, df in candles.items()}
        self.symbol = next(iter(self.books))  # premier marché (compatibilité)
        self.base = self.symbol.split("/")[0]
        self.candles = self.books[self.symbol].candles
        self.tf_ms = timeframe_ms(timeframe)
        self.step = pd.Timedelta(milliseconds=self.tf_ms)
        self.fee_rate, self.slippage = fee_rate, slippage
        self.min_cost, self.min_amount = min_cost, min_amount
        self.amount_decimals = amount_decimals
        self.kraken_like = kraken_like
        self.free = {self.quote: float(cash), **{s.split("/")[0]: 0.0 for s in self.books}}
        self.used = {k: 0.0 for k in self.free}
        self.orders: dict[str, dict] = {}
        self.ids = itertools.count(1)
        self.has = {"createStopOrder": True, "createStopLossOrder": True, "fetchOHLCV": True, "editOrder": True,
                    "fetchOrder": True, "fetchOpenOrders": True, "fetchClosedOrders": True, "cancelOrder": True}
        self.features = {"spot": {"createOrder": {"stopLossPrice": True, "marketBuyRequiresPrice": False}}}
        self.options: dict = {}
        self.markets: dict = {}
        self.now: datetime | None = None
        self.fail_next_create = False
        self.created: list[dict] = []   # appels à create_order (y compris refusés)
        self.edits: list[dict] = []     # modifications de stop réussies
        self.faults: dict[str, list[tuple[BaseException, bool]]] = {}

    # -- pannes simulées ------------------------------------------------------

    def inject(self, method: str, exc: BaseException, times: int = 1, after: bool = False) -> None:
        """Les `times` prochains appels de `method` lèvent `exc`.

        `after=True` : l'appel agit d'abord (l'ordre est bien passé), puis la
        réponse « se perd ». Méthodes : create_order (ordres au marché),
        create_stop, edit_order, cancel_order, fetch_order, fetch_balance,
        fetch_open_orders, fetch_closed_orders, fetch_ohlcv, fetch_ticker.
        """
        self.faults.setdefault(method, []).extend([(exc, after)] * times)

    def _fault(self, method: str, after: bool = False) -> None:
        queue = self.faults.get(method)
        if queue and queue[0][1] == after:
            exc, _ = queue.pop(0)
            raise exc

    # -- temps -------------------------------------------------------------

    def _book(self, symbol: str | None) -> _Book:
        try:
            return self.books[symbol or self.symbol]
        except KeyError:
            raise ccxt.BadSymbol(f"marché inconnu : {symbol}") from None

    def _visible(self, book: _Book) -> int:
        """Nombre de bougies déjà ouvertes à l'heure `now` (la dernière est en cours)."""
        if self.now is None:
            raise RuntimeError("Heure virtuelle non définie : appelez set_time()")
        return int(np.searchsorted(book.index, pd.Timestamp(self.now), side="right"))

    def _elapsed(self, book: _Book) -> int:
        """Nombre de bougies entièrement terminées à l'heure `now`."""
        return int(np.searchsorted(book.index + self.step, pd.Timestamp(self.now), side="right"))

    def set_time(self, now: datetime) -> None:
        """Avance l'horloge et déclenche les stops touchés entre-temps."""
        self.now = now
        for order in self.orders.values():
            if order["status"] != "open" or order["type"] != "stop":
                continue
            book = self._book(order["symbol"])
            done = self._elapsed(book)
            for i in range(order["_next"], done):
                if book.l[i] <= order["stopPrice"]:
                    self._fill(order, min(book.o[i], order["stopPrice"]))
                    break
            else:
                order["_next"] = max(order["_next"], done)

    def _current(self, book: _Book) -> int:
        n = self._visible(book)
        if n == 0:
            raise ccxt.ExchangeError("Aucune bougie à cette date")
        return n - 1

    def last_close(self, symbol: str | None = None) -> float:
        """Dernière clôture connue (bougie terminée) : pour valoriser le compte."""
        book = self._book(symbol)
        done = self._elapsed(book)
        return float(book.c[done - 1]) if done else float(book.o[0])

    def _now_ms(self) -> int:
        return int(pd.Timestamp(self.now).timestamp() * 1000) if self.now is not None else 0

    # -- API façon ccxt ------------------------------------------------------

    def load_markets(self):
        self.markets = {
            s: {
                "symbol": s, "base": s.split("/")[0], "quote": self.quote, "spot": True, "type": "spot",
                "limits": {"amount": {"min": self.min_amount}, "cost": {"min": self.min_cost}},
            }
            for s in self.books
        }
        return self.markets

    def market(self, symbol):
        return self.markets[symbol]

    def fetch_ohlcv(self, symbol, timeframe=None, since=None, limit=None, params=None):
        self._fault("fetch_ohlcv")
        book = self._book(symbol)
        n = self._visible(book)  # inclut la bougie en cours, comme une vraie plateforme
        lo = 0
        if since is not None:
            lo = int(np.searchsorted(book.ms, since, side="left"))
        hi = n
        if limit:
            if since is None:
                lo = max(lo, n - limit)
            else:
                hi = min(n, lo + limit)
        cols = (book.ms[lo:hi], book.o[lo:hi], book.h[lo:hi], book.l[lo:hi], book.c[lo:hi], book.v[lo:hi])
        return [list(r) for r in zip(*(c.tolist() for c in cols))]

    def fetch_ticker(self, symbol, params=None):
        self._fault("fetch_ticker")
        book = self._book(symbol)
        px = float(book.o[self._current(book)])
        return {"symbol": symbol, "last": px, "bid": px * (1 - self.slippage), "ask": px * (1 + self.slippage)}

    def amount_to_precision(self, symbol, amount):
        q = 10 ** self.amount_decimals
        return f"{math.floor(float(amount) * q + 1e-9) / q:.{self.amount_decimals}f}"

    def price_to_precision(self, symbol, price):
        return f"{float(price):.6g}"

    def fetch_balance(self, params=None):
        self._fault("fetch_balance")
        total = {k: self.free[k] + self.used[k] for k in self.free}
        return {"free": dict(self.free), "used": dict(self.used), "total": total}

    def total_value(self, price: float | dict[str, float] | None = None) -> float:
        """Valeur du compte : `price` (premier marché) ou {symbole: prix} ; sinon dernières clôtures."""
        if isinstance(price, (int, float)):
            prices = {self.symbol: float(price)}
        else:
            prices = dict(price or {})
        value = self.free[self.quote] + self.used[self.quote]
        for s in self.books:
            b = s.split("/")[0]
            held = self.free[b] + self.used[b]
            if held:
                value += held * prices.get(s, self.last_close(s))
        return value

    def _fill(self, order, ref_price):
        amount = order["amount"]
        side = order["side"]
        base = order["symbol"].split("/")[0]
        price = ref_price * (1 + self.slippage if side == "buy" else 1 - self.slippage)
        cost = amount * price
        fee = cost * self.fee_rate
        if side == "buy":
            if cost + fee > self.free[self.quote] + 1e-9:
                raise ccxt.InsufficientFunds(f"fonds insuffisants : {cost + fee:.2f} > {self.free[self.quote]:.2f}")
            self.free[self.quote] -= cost + fee
            self.free[base] += amount
        else:
            src = self.used if order["type"] == "stop" else self.free
            if amount > src[base] + 1e-12:
                raise ccxt.InsufficientFunds("actif insuffisant")
            src[base] -= amount
            self.free[self.quote] += cost - fee
        order.update(status="closed", filled=amount, remaining=0.0, average=price, cost=cost,
                     fee={"cost": fee, "currency": self.quote}, fees=[{"cost": fee, "currency": self.quote}],
                     lastTradeTimestamp=self._now_ms())

    @staticmethod
    def _public(order: dict) -> dict:
        return copy.deepcopy({k: v for k, v in order.items() if not k.startswith("_")})

    def create_order(self, symbol, type, side, amount, price=None, params=None):
        params = dict(params or {})
        stop = "stopLossPrice" in params
        method = "create_stop" if stop else "create_order"
        self.created.append({"symbol": symbol, "type": type, "side": side, "amount": float(amount), **params})
        if self.fail_next_create:
            self.fail_next_create = False
            raise ccxt.NetworkError("délai dépassé (panne simulée)")
        self._fault(method)
        book = self._book(symbol)
        base = symbol.split("/")[0]
        amount = float(amount)
        if amount < self.min_amount:
            raise ccxt.InvalidOrder(f"quantité {amount} sous le minimum {self.min_amount}")
        cur = self._current(book)
        oid = str(next(self.ids))
        order = {"id": oid, "clientOrderId": params.get("clientOrderId"), "symbol": symbol, "side": side,
                 "amount": amount, "remaining": amount, "status": "open", "filled": 0.0, "type": type,
                 "timestamp": self._now_ms()}
        if stop:
            if side != "sell":
                raise ccxt.InvalidOrder("stop de vente uniquement (compte au comptant)")
            if amount > self.free[base] + 1e-12:
                raise ccxt.InsufficientFunds("actif insuffisant pour le stop")
            level = float(params["stopLossPrice"])
            order.update(type="stop", stopPrice=level, stopLossPrice=level, triggerPrice=level, _next=cur)
            self.free[base] -= amount
            self.used[base] += amount
        else:
            if amount * book.o[cur] < self.min_cost:
                raise ccxt.InvalidOrder(f"montant sous le minimum de {self.min_cost} {self.quote}")
            self._fill(order, float(book.o[cur]))
        self.orders[oid] = order
        self._fault(method, after=True)
        if self.kraken_like and not stop:
            # Comme Kraken (AddOrder) : seulement l'identifiant, sans exécution.
            return {"id": oid, "clientOrderId": order["clientOrderId"], "status": None, "filled": None, "info": {}}
        return self._public(order)

    def edit_order(self, oid, symbol, type=None, side=None, amount=None, price=None, params=None):
        """Modification d'un stop sur place (comme AmendOrder chez Kraken)."""
        params = dict(params or {})
        self._fault("edit_order")
        order = self.orders.get(oid)
        if order is None or order["status"] != "open" or order["type"] != "stop":
            raise ccxt.OrderNotFound(oid)
        base = order["symbol"].split("/")[0]
        new_amount = float(amount) if amount is not None else order["amount"]
        extra = new_amount - order["amount"]
        if extra > self.free[base] + 1e-12:
            raise ccxt.InsufficientFunds("actif insuffisant pour agrandir le stop")
        self.free[base] -= extra
        self.used[base] += extra
        order["amount"] = order["remaining"] = new_amount
        if "stopLossPrice" in params:
            level = float(params["stopLossPrice"])
            order.update(stopPrice=level, stopLossPrice=level, triggerPrice=level)
        self.edits.append({"id": oid, "amount": new_amount, **params})
        self._fault("edit_order", after=True)
        return {"id": None, "info": {"amend_id": f"amend-{len(self.edits)}"}}

    def fetch_order(self, oid, symbol=None, params=None):
        self._fault("fetch_order")
        if oid not in self.orders:
            raise ccxt.OrderNotFound(oid)
        return self._public(self.orders[oid])

    def _select(self, symbol, since, params, statuses) -> list[dict]:
        cid = (params or {}).get("clientOrderId")
        out = []
        for order in self.orders.values():
            if order["status"] not in statuses or (symbol and order["symbol"] != symbol):
                continue
            if cid is not None and order.get("clientOrderId") != cid:
                continue
            if since is not None and order["timestamp"] < since:
                continue
            out.append(self._public(order))
        return out

    def fetch_open_orders(self, symbol=None, since=None, limit=None, params=None):
        self._fault("fetch_open_orders")
        return self._select(symbol, since, params, ("open",))

    def fetch_closed_orders(self, symbol=None, since=None, limit=None, params=None):
        self._fault("fetch_closed_orders")
        return self._select(symbol, since, params, FINAL)

    def cancel_order(self, oid, symbol=None, params=None):
        self._fault("cancel_order")
        order = self.orders.get(oid)
        if order is None or order["status"] != "open":
            raise ccxt.OrderNotFound(oid)
        order["status"] = "canceled"
        base = order["symbol"].split("/")[0]
        left = order["amount"] - order["filled"]
        self.used[base] -= left
        self.free[base] += left
        self._fault("cancel_order", after=True)
        return self._public(order)


# --------------------------------------------------------------------------- #
# Rejouer un historique avec le vrai bot
# --------------------------------------------------------------------------- #

# Fichiers qu'une simulation écrit dans son dossier (les seuls qu'elle efface).
SIMULATION_FILES = ("state.json", "state.json.tmp", "trades.csv", "trades.csv.tmp", "equity.csv", "bot.lock",
                    SIMULATION_MARKER)


def prepare_simulation_dir(state_dir: str | Path) -> Path:
    """Dossier neuf pour une simulation, sans jamais effacer autre chose
    qu'une simulation précédente."""
    path = Path(state_dir)
    if path.exists():
        content = list(path.iterdir())
        if content and not (path / SIMULATION_MARKER).exists():
            raise ValueError(
                f"{path} n'est pas vide et ne contient pas de simulation : choisissez un dossier neuf "
                "(ce pourrait être l'état d'un vrai bot)"
            )
        for item in content:
            if item.name in SIMULATION_FILES and item.is_file():
                item.unlink()
    path.mkdir(parents=True, exist_ok=True)
    return path


@dataclass
class Simulation:
    equity: pd.Series
    journal: pd.DataFrame
    exchange: VirtualExchange
    stops_placed: int
    halted: str | None
    actions: dict[str, int] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)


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
    kraken_like: bool = True,
) -> Simulation:
    """Fait tourner le bot réel (Trader + LiveBroker) sur la plateforme
    virtuelle, une bougie après l'autre, comme le ferait cron.

    La courbe de capital est relevée à la clôture de chaque bougie, avant le
    cycle qui suit (comme le backtest) ; une erreur de cycle est comptée et la
    simulation continue (le vrai bot réessaierait plus tard)."""
    if infer_periods_per_year(candles.index, timeframe) == 252:
        # Bourse fermée le week-end et les jours fériés : le lundi, la
        # dernière bougie a trois jours ou plus sans être « périmée ».
        limits = replace(limits, stale_bars=max(limits.stale_bars, 7))
    # Avant toute écriture sur le disque.
    if not re.fullmatch(r"[^/:\s]+/[^/:\s]+", symbol):
        raise ValueError(f"Paire {symbol!r} : format BASE/COTATION attendu, ex. BTC/USD")
    strat = build_strategy(strategy, timeframe, params)
    index = candles.index
    first = strat.warmup - 1
    if start is not None:
        first = max(first, int(np.searchsorted(index, start)))
    if len(index) - 1 - first < 2:
        # Sinon : erreur obscure de numpy, et un dossier de simulation vide.
        since = f" et la date de départ ({start:%Y-%m-%d})" if start is not None else ""
        data = f"données du {index[0]:%Y-%m-%d} au {index[-1]:%Y-%m-%d}" if len(index) else "aucune donnée"
        raise ValueError(
            f"Trop peu de bougies à simuler ({max(len(index) - 1 - first, 0)}) : il en faut au moins 2 après la "
            f"période de chauffe ({strat.warmup} bougies){since} ; {data}"
        )
    cfg = Config(
        mode="live",
        capital=capital,
        exchange=ExchangeConfig(id="virtuel", symbol=symbol, timeframe=timeframe),
        strategy=StrategyConfig(name=strategy, params=dict(params or {})),
        risk=limits,
        costs=costs,
        state_dir=str(Path(state_dir)),
    )
    cfg.validate()  # ex. allow_short refusé au vrai bot : avant de créer le dossier
    state_dir = prepare_simulation_dir(state_dir)
    base, quote = symbol.split("/")
    ex = VirtualExchange(candles, timeframe, cash=capital, fee_rate=costs.fee_rate, slippage=costs.slippage,
                         base=base, quote=quote, min_cost=max(limits.min_order_value, 1.0),
                         amount_decimals=amount_decimals, kraken_like=kraken_like)
    broker = LiveBroker(ex, symbol, timeframe, costs, fill_timeout=5, resolve_delays=(0.0,))
    broker.sleep = lambda s: None
    trader = Trader(cfg, broker, strat, StateStore(state_dir, simulation=True), NullNotifier())

    times, values = [], []
    actions: dict[str, int] = {}
    errors: list[str] = []
    halted = None
    live_log = logging.getLogger("tradebot")
    level = live_log.level
    live_log.setLevel(logging.CRITICAL)  # un message par jour serait illisible
    try:
        for i in range(first, len(index) - 1):
            # Juste après l'ouverture de la bougie i+1 (le lundi matin après la
            # clôture du vendredi, pour une bourse fermée le week-end).
            now = (index[i + 1] + timedelta(seconds=delay_s)).to_pydatetime()
            ex.set_time(now)  # les stops touchés pendant la bougie i partent ici
            times.append(index[i])
            values.append(ex.total_value(float(candles["close"].iloc[i])))
            try:
                report = trader.run_cycle(now)
                action = report.action
            except Exception as exc:  # le vrai bot réessaierait : on note et on continue
                action = "erreur"
                errors.append(f"{index[i]:%Y-%m-%d} : {type(exc).__name__}: {exc}")
            actions[action] = actions.get(action, 0) + 1
            if action == "arrêté" and halted is None:
                halted = trader.store.load().halt_reason
    finally:
        live_log.setLevel(level)
    journal = pd.read_csv(trader.store.journal_path) if trader.store.journal_path.exists() else pd.DataFrame()
    stops = sum(1 for o in ex.created if "stopLossPrice" in o) + len(ex.edits)
    return Simulation(pd.Series(values, index=pd.DatetimeIndex(times), name="equity"), journal, ex, stops, halted,
                      actions, errors)
