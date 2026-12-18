"""Exécution des ordres : simulée (papier) ou réelle (plateforme via ccxt).

Les deux courtiers ont la même interface ; la boucle de trading (live.py) ne
sait pas lequel elle utilise.

Sécurité des ordres réels :

* un ordre de marché n'est JAMAIS renvoyé automatiquement après une erreur
  réseau : on ne sait pas s'il est passé, et le renvoyer pourrait doubler la
  position. Le bot s'arrête et demande une vérification manuelle ;
* les lectures (prix, bougies, soldes, état d'un ordre) sont, elles,
  réessayées avec un délai croissant.
"""

from __future__ import annotations

import logging
import os
import time
from abc import ABC, abstractmethod
from typing import Any, Callable, TypeVar

import ccxt
import pandas as pd

from .backtest import Costs, Fill, simulate_buy, simulate_sell
from .data import fetch_ccxt

log = logging.getLogger("tradebot")
T = TypeVar("T")


class OrderUncertain(RuntimeError):
    """On ne sait pas si un ordre a été exécuté : intervention manuelle requise."""


def with_retry(fn: Callable[[], T], what: str, attempts: int = 4, base_delay: float = 2.0) -> T:
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except (ccxt.NetworkError, ccxt.ExchangeNotAvailable) as exc:
            if attempt == attempts:
                raise
            delay = base_delay * 2 ** (attempt - 1)
            log.warning("%s : erreur réseau (%s), nouvel essai dans %.0f s", what, exc, delay)
            time.sleep(delay)
    raise AssertionError("inaccessible")


def make_exchange(exchange_id: str, api_key: str | None = None, secret: str | None = None,
                  sandbox: bool = False, options: dict[str, Any] | None = None):
    try:
        cls = getattr(ccxt, exchange_id)
    except AttributeError:
        raise ValueError(f"Plateforme inconnue de ccxt : {exchange_id!r}") from None
    params: dict[str, Any] = {"enableRateLimit": True, **(options or {})}
    if api_key:
        params["apiKey"] = api_key
        params["secret"] = secret
    exchange = cls(params)
    if sandbox:
        # À appeler juste après la création, avant toute requête.
        exchange.set_sandbox_mode(True)
    return exchange


class Broker(ABC):
    name = "broker"

    def __init__(self, exchange, symbol: str, timeframe: str, costs: Costs) -> None:
        self.exchange = exchange
        self.symbol = symbol
        self.timeframe = timeframe
        self.costs = costs

    def fetch_candles(self, limit: int) -> pd.DataFrame:
        return with_retry(
            lambda: fetch_ccxt(self.exchange, self.symbol, self.timeframe, limit=limit),
            "lecture des bougies",
        )

    def ticker(self) -> dict[str, Any]:
        return with_retry(lambda: self.exchange.fetch_ticker(self.symbol), "lecture du prix")

    @abstractmethod
    def buy(self, value: float, ref_price: float) -> Fill:
        """Achète pour environ `value` en devise de cotation, frais compris."""

    @abstractmethod
    def sell(self, qty: float, ref_price: float) -> Fill:
        """Vend `qty` unités de l'actif."""

    @abstractmethod
    def place_stop(self, qty: float, stop_price: float) -> str | None:
        """Pose un stop de vente ; renvoie son identifiant (None : stop non posé)."""

    @abstractmethod
    def resolve_stop(self, order_id: str | None, stop_price: float, qty: float,
                     new_candles: pd.DataFrame) -> Fill | None:
        """Vérifie si le stop a été exécuté ; sinon l'annule. Renvoie l'exécution éventuelle."""

    def min_order(self) -> tuple[float, float]:
        """(quantité minimale, montant minimal) imposés par la plateforme."""
        if not getattr(self.exchange, "markets", None):
            with_retry(self.exchange.load_markets, "chargement des marchés")
        market = self.exchange.market(self.symbol)
        limits = market.get("limits") or {}
        min_qty = (limits.get("amount") or {}).get("min") or 0.0
        min_cost = (limits.get("cost") or {}).get("min") or 0.0
        return float(min_qty), float(min_cost)

    def reconcile(self, qty: float) -> str | None:
        """Vérifie la cohérence avec le compte ; renvoie un message d'anomalie ou None."""
        return None


# --------------------------------------------------------------------------- #
# Papier : prix réels, exécutions simulées
# --------------------------------------------------------------------------- #

class PaperBroker(Broker):
    name = "papier"

    def _price(self, side: str, ref_price: float) -> float:
        try:
            t = self.ticker()
            px = t.get("ask") if side == "buy" else t.get("bid")
            return float(px or t.get("last") or ref_price)
        except Exception as exc:  # le papier ne doit pas échouer pour un prix
            log.warning("Prix instantané indisponible (%s), clôture utilisée", exc)
            return ref_price

    def buy(self, value: float, ref_price: float) -> Fill:
        return simulate_buy(value, self._price("buy", ref_price), self.costs)

    def sell(self, qty: float, ref_price: float) -> Fill:
        return simulate_sell(qty, self._price("sell", ref_price), self.costs)

    def place_stop(self, qty: float, stop_price: float) -> str | None:
        return "papier"

    def resolve_stop(self, order_id, stop_price, qty, new_candles) -> Fill | None:
        # Même règle que le backtest : stop touché si le plus bas passe dessous,
        # exécuté au stop, ou à l'ouverture si elle est déjà plus basse.
        for _, c in new_candles.iterrows():
            if c["low"] <= stop_price:
                return simulate_sell(qty, min(c["open"], stop_price), self.costs)
        return None


# --------------------------------------------------------------------------- #
# Réel
# --------------------------------------------------------------------------- #

class LiveBroker(Broker):
    name = "réel"

    def __init__(self, exchange, symbol: str, timeframe: str, costs: Costs,
                 fill_timeout: float = 60.0) -> None:
        super().__init__(exchange, symbol, timeframe, costs)
        self.fill_timeout = fill_timeout
        with_retry(self.exchange.load_markets, "chargement des marchés")
        if symbol not in self.exchange.markets:
            raise ValueError(f"{symbol} n'existe pas sur {self.exchange.id}")
        self.base, self.quote = symbol.split("/")[0], symbol.split("/")[1].split(":")[0]
        self.supports_stop = bool(
            self.exchange.has.get("createStopLossOrder") or self.exchange.has.get("createStopOrder")
        )

    # -- outils -------------------------------------------------------------

    def balance(self) -> dict[str, Any]:
        return with_retry(self.exchange.fetch_balance, "lecture des soldes")

    def _wait_filled(self, order: dict[str, Any]) -> dict[str, Any]:
        deadline = time.monotonic() + self.fill_timeout
        while order.get("status") not in ("closed", "canceled", "expired", "rejected"):
            if time.monotonic() > deadline:
                raise OrderUncertain(f"Ordre {order.get('id')} toujours en attente après {self.fill_timeout:.0f} s")
            time.sleep(2)
            order = with_retry(lambda: self.exchange.fetch_order(order["id"], self.symbol), "suivi de l'ordre")
        return order

    def _to_fill(self, order: dict[str, Any], side: str) -> Fill:
        filled = float(order.get("filled") or 0.0)
        if filled <= 0:
            raise OrderUncertain(f"Ordre {order.get('id')} sans exécution (statut {order.get('status')})")
        price = float(order.get("average") or (order.get("cost") or 0) / filled or order.get("price") or 0)
        fee_quote, qty = 0.0, filled
        fees = order.get("fees") or ([order["fee"]] if order.get("fee") else [])
        for fee in fees:
            cost = float(fee.get("cost") or 0.0)
            if fee.get("currency") == self.quote:
                fee_quote += cost
            elif fee.get("currency") == self.base:
                # Frais prélevés sur l'actif : on en reçoit (ou garde) un peu moins.
                fee_quote += cost * price
                if side == "buy":
                    qty -= cost
        if not fees:
            fee_quote = filled * price * self.costs.fee_rate  # estimation
            log.warning("Frais non communiqués par la plateforme : estimation %.4f", fee_quote)
        return Fill(side, qty, price, fee_quote)

    def _market_order(self, side: str, amount: float) -> Fill:
        amount_str = self.exchange.amount_to_precision(self.symbol, amount)
        try:
            order = self.exchange.create_order(self.symbol, "market", side, float(amount_str))
        except (ccxt.NetworkError, ccxt.ExchangeNotAvailable) as exc:
            # Pas de nouvel essai : l'ordre est peut-être passé.
            raise OrderUncertain(f"Erreur réseau pendant l'envoi d'un ordre {side} : {exc}") from exc
        return self._to_fill(self._wait_filled(order), side)

    # -- interface ----------------------------------------------------------

    def buy(self, value: float, ref_price: float) -> Fill:
        ask = float(self.ticker().get("ask") or ref_price)
        free_quote = float((self.balance().get("free") or {}).get(self.quote) or 0.0)
        value = min(value, free_quote)
        # Marge pour les frais et un léger mouvement de prix pendant l'envoi.
        amount = value / (ask * (1 + self.costs.fee_rate + 0.002))
        return self._market_order("buy", amount)

    def sell(self, qty: float, ref_price: float) -> Fill:
        free_base = float((self.balance().get("free") or {}).get(self.base) or 0.0)
        return self._market_order("sell", min(qty, free_base))

    def place_stop(self, qty: float, stop_price: float) -> str | None:
        if not self.supports_stop:
            log.warning("%s ne gère pas les stops via ccxt : stop vérifié à chaque bougie seulement", self.exchange.id)
            return None
        amount = float(self.exchange.amount_to_precision(self.symbol, qty))
        price = float(self.exchange.price_to_precision(self.symbol, stop_price))
        try:
            order = self.exchange.create_order(
                self.symbol, "market", "sell", amount, None, {"stopLossPrice": price}
            )
        except (ccxt.NetworkError, ccxt.ExchangeNotAvailable) as exc:
            raise OrderUncertain(f"Erreur réseau pendant la pose du stop : {exc}") from exc
        return str(order["id"])

    def resolve_stop(self, order_id, stop_price, qty, new_candles) -> Fill | None:
        if order_id is None:
            # Stop « logiciel » : vérifié sur les bougies, puis vente au marché.
            touched = (new_candles["low"] <= stop_price).any()
            return self.sell(qty, stop_price) if touched else None
        order = with_retry(lambda: self.exchange.fetch_order(order_id, self.symbol), "lecture du stop")
        if order.get("status") == "open":
            try:
                with_retry(lambda: self.exchange.cancel_order(order_id, self.symbol), "annulation du stop")
            except ccxt.OrderNotFound:
                pass  # exécuté entre-temps : relu ci-dessous
            order = with_retry(lambda: self.exchange.fetch_order(order_id, self.symbol), "relecture du stop")
        if float(order.get("filled") or 0.0) > 0:
            return self._to_fill(order, "sell")
        return None

    def reconcile(self, qty: float) -> str | None:
        total = float((self.balance().get("total") or {}).get(self.base) or 0.0)
        if total + 1e-12 < qty * 0.995:
            return (
                f"Le compte détient {total:.8f} {self.base} alors que le bot pense en avoir {qty:.8f}. "
                "Vente manuelle, retrait ou stop non suivi ? Vérifiez puis corrigez state.json."
            )
        return None


def build_broker(cfg) -> Broker:
    """Courtier papier ou réel selon la configuration."""
    ex = cfg.exchange
    if cfg.mode == "live":
        key, secret = os.environ.get(ex.api_key_env), os.environ.get(ex.api_secret_env)
        if not key or not secret:
            raise RuntimeError(f"Clés API manquantes : définissez {ex.api_key_env} et {ex.api_secret_env}")
        exchange = make_exchange(ex.id, key, secret, ex.sandbox, ex.options)
        return LiveBroker(exchange, ex.symbol, ex.timeframe, cfg.costs)
    exchange = make_exchange(ex.id, sandbox=False, options=ex.options)
    return PaperBroker(exchange, ex.symbol, ex.timeframe, cfg.costs)
