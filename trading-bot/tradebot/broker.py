"""Exécution des ordres : simulée (papier) ou réelle (plateforme via ccxt).

Les deux courtiers ont la même interface ; la boucle de trading (live.py) ne
sait pas lequel elle utilise.

Sécurité des ordres réels :

* chaque ordre porte un identifiant client (clientOrderId), noté dans
  state.json AVANT l'envoi. Si la réponse se perd (coupure réseau, plantage,
  redémarrage), le bot retrouve l'ordre par cet identifiant au lieu de le
  renvoyer : une position n'est jamais doublée ;
* seule une réponse d'erreur explicite de la plateforme (fonds insuffisants,
  ordre invalide, clé refusée...) prouve qu'un ordre n'a pas eu lieu. Après
  toute autre erreur, aucun nouvel ordre ne part tant que le premier n'a pas
  été retrouvé ou que son absence n'est pas certaine ;
* les lectures (prix, bougies, soldes, état d'un ordre) sont réessayées avec
  un délai croissant ;
* le stop de protection reste posé chez la plateforme en permanence. Il
  n'est modifié que si son prix ou sa quantité change, et retiré seulement
  juste avant une vente.
"""

from __future__ import annotations

import logging
import os
import secrets
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, Callable, TypeVar

import ccxt
import pandas as pd

from .backtest import Costs, Fill, simulate_buy, simulate_sell
from .data import fetch_ccxt

log = logging.getLogger("tradebot")
T = TypeVar("T")

# Plateformes dont les stops ont été vérifiés avec le bot (format exact de
# l'ordre, suivi, modification, annulation). Ailleurs, le stop est vérifié à
# chaque bougie (stop « logiciel »), sauf `exchange_stops: on`.
TESTED_STOP_EXCHANGES = {"kraken", "virtuel"}
# Plateformes où un stop peut être modifié sur place (Kraken : AmendOrder).
AMEND_EXCHANGES = {"kraken", "virtuel"}
CLIENT_ID_PREFIX = "tb"
FINAL_STATUSES = ("closed", "canceled", "expired", "rejected")


class OrderUncertain(RuntimeError):
    """On ne sait pas (encore) si un ordre a été exécuté.

    `order_id` : identifiant donné par la plateforme, s'il est connu.
    `halt` : une vérification manuelle est nécessaire (indices contradictoires,
    ou plateforme qui ne permet pas de retrouver un ordre).
    """

    def __init__(self, message: str, order_id: str | None = None, halt: bool = False) -> None:
        super().__init__(message)
        self.order_id = order_id
        self.halt = halt


class OrderNotFilled(RuntimeError):
    """La plateforme a clos l'ordre sans rien exécuter : il n'a pas eu lieu."""


class StopGone(RuntimeError):
    """Le stop n'est plus en attente (exécuté ou annulé) : relire son état."""


class StopExecuted(RuntimeError):
    """La plateforme a exécuté le « stop » tout de suite au lieu de l'attendre."""

    def __init__(self, message: str, order: dict[str, Any]) -> None:
        super().__init__(message)
        self.order = order


@dataclass
class ExchangeFill(Fill):
    """Exécution réelle, avec le détail utile au journal (et aux impôts).

    `fee` reste le total des frais exprimé en devise de cotation ;
    `quote_fee` est la part débitée des liquidités, `base_fee` celle prélevée
    sur l'actif.
    """
    quote_fee: float = 0.0
    base_fee: float = 0.0
    order_id: str | None = None
    client_id: str | None = None
    fee_currency: str | None = None
    fee_native: float | None = None


@dataclass
class OrderPlan:
    side: str
    amount: float             # quantité d'actif (estimée pour un achat)
    value: float              # montant visé en devise de cotation
    ref_price: float
    price_arg: float | None   # prix transmis aux plateformes qui l'exigent pour un achat au marché
    base_total: float         # solde total de l'actif juste avant l'ordre


@dataclass
class StopRef:
    id: str
    qty: float
    price: float
    client_id: str | None = None


def new_client_id() -> str:
    """Identifiant client d'un ordre : 18 caractères (format libre accepté par Kraken)."""
    return CLIENT_ID_PREFIX + secrets.token_hex(8)


def is_rejection(exc: BaseException) -> bool:
    """Vrai si l'erreur prouve que la plateforme a refusé l'ordre.

    Dans ccxt, ExchangeError et ses sous-classes (fonds insuffisants, ordre
    invalide, clé refusée...) traduisent une réponse d'erreur explicite. Les
    erreurs réseau, les réponses illisibles et toute autre exception laissent
    planer le doute : l'ordre est peut-être passé.
    """
    return isinstance(exc, ccxt.ExchangeError)


def with_retry(fn: Callable[[], T], what: str, attempts: int = 5, base_delay: float = 2.0,
               sleep: Callable[[float], None] = time.sleep) -> T:
    """Réessaie une LECTURE après une erreur réseau (2, 4, 8, 16 s)."""
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except ccxt.NetworkError as exc:
            if attempt == attempts:
                raise
            delay = base_delay * 2 ** (attempt - 1)
            log.warning("%s : erreur réseau (%s), nouvel essai dans %.0f s", what, exc, delay)
            sleep(delay)
    raise AssertionError("inaccessible")


def make_exchange(exchange_id: str, api_key: str | None = None, secret: str | None = None,
                  sandbox: bool = False, options: dict[str, Any] | None = None):
    try:
        cls = getattr(ccxt, exchange_id)
    except AttributeError:
        raise ValueError(f"Plateforme inconnue de ccxt : {exchange_id!r}") from None
    # requests_trust_env : ccxt ignore sinon HTTPS_PROXY et REQUESTS_CA_BUNDLE,
    # et ne sort pas d'un réseau d'entreprise ou d'une machine du cloud filtrée.
    params: dict[str, Any] = {"enableRateLimit": True, "requests_trust_env": True, **(options or {})}
    if api_key:
        params["apiKey"] = api_key
        params["secret"] = secret
    exchange = cls(params)
    if sandbox:
        # À appeler juste après la création, avant toute requête.
        try:
            exchange.set_sandbox_mode(True)
        except Exception:
            raise ValueError(
                f"{exchange_id} n'a pas d'environnement de test (sandbox) dans ccxt : mettez sandbox: false "
                "et utilisez le mode papier pour tester"
            ) from None
    return exchange


def stop_support(exchange, setting: str = "auto") -> tuple[bool, str]:
    """(stops posés chez la plateforme ?, explication)."""
    features = getattr(exchange, "features", None) or {}
    create = ((features.get("spot") or {}).get("createOrder")) or {}
    native = bool(create.get("stopLossPrice"))
    if setting == "off":
        return False, "désactivés (exchange_stops: off) : stop vérifié à chaque bougie"
    if not native:
        return False, f"{exchange.id} n'accepte pas de stop-loss au marché via ccxt : stop vérifié à chaque bougie"
    if setting == "on" or exchange.id in TESTED_STOP_EXCHANGES:
        return True, "oui" if exchange.id in TESTED_STOP_EXCHANGES else "oui (forcé, plateforme non testée)"
    return False, (f"{exchange.id} n'a pas été testé avec le bot : stop vérifié à chaque bougie "
                   "(exchange_stops: on pour forcer, à vos risques)")


def market_buy_requires_price(exchange) -> bool:
    features = getattr(exchange, "features", None) or {}
    create = ((features.get("spot") or {}).get("createOrder")) or {}
    if create.get("marketBuyRequiresPrice"):
        return True
    return bool((getattr(exchange, "options", None) or {}).get("createMarketBuyOrderRequiresPrice"))


class Broker(ABC):
    name = "broker"
    paper = False
    exchange_stops = False

    def __init__(self, exchange, symbol: str, timeframe: str, costs: Costs) -> None:
        self.exchange = exchange
        self.symbol = symbol
        self.timeframe = timeframe
        self.costs = costs
        self.base, self.quote = symbol.split("/")[0], symbol.split("/")[1].split(":")[0]
        self.sleep: Callable[[float], None] = time.sleep
        self._minimums: tuple[float, float] | None = None

    def retry(self, fn: Callable[[], T], what: str) -> T:
        return with_retry(fn, what, sleep=self.sleep)

    def fetch_candles(self, limit: int) -> pd.DataFrame:
        return self.retry(lambda: fetch_ccxt(self.exchange, self.symbol, self.timeframe, limit=limit),
                          "lecture des bougies")

    def ticker(self) -> dict[str, Any]:
        return self.retry(lambda: self.exchange.fetch_ticker(self.symbol), "lecture du prix")

    def min_order(self) -> tuple[float, float]:
        """(quantité minimale, montant minimal) imposés par la plateforme."""
        if self._minimums is None:
            if not getattr(self.exchange, "markets", None):
                self.retry(self.exchange.load_markets, "chargement des marchés")
            market = self.exchange.market(self.symbol)
            limits = market.get("limits") or {}
            min_qty = (limits.get("amount") or {}).get("min") or 0.0
            min_cost = (limits.get("cost") or {}).get("min") or 0.0
            self._minimums = (float(min_qty), float(min_cost))
        return self._minimums

    def to_precision(self, qty: float) -> float:
        """Quantité arrondie vers le bas au pas de la plateforme (0 si en dessous)."""
        try:
            return float(self.exchange.amount_to_precision(self.symbol, qty))
        except (ccxt.InvalidOrder, ccxt.ExchangeError):
            return 0.0

    def is_dust(self, qty: float, price: float, min_order_value: float = 0.0) -> bool:
        """Reliquat trop petit pour être vendu : ce n'est plus une position."""
        if qty <= 0:
            return True
        try:
            min_qty, min_cost = self.min_order()
        except Exception:
            min_qty, min_cost = 0.0, 0.0
        if qty < min_qty or self.to_precision(qty) <= 0:
            return True
        return qty * price < max(min_order_value, min_cost, 1e-6)

    # -- ordres ---------------------------------------------------------------

    @abstractmethod
    def plan(self, side: str, size: float, ref_price: float) -> OrderPlan | None:
        """Prépare un ordre (achat : `size` en devise de cotation ; vente : en
        actif). None : en dessous des minimums de la plateforme."""

    @abstractmethod
    def execute(self, plan: OrderPlan, client_id: str) -> Fill:
        """Envoie l'ordre préparé et renvoie son exécution."""

    def find_order(self, client_id: str, order_id: str | None = None, since: int | None = None) -> dict | None:
        """Retrouve un ordre envoyé (None : la plateforme ne l'a jamais reçu)."""
        return None

    def order_fill(self, order: dict[str, Any], side: str, client_id: str | None = None,
                   already: float = 0.0) -> Fill | None:
        """Exécution (nouvelle partie seulement, au-delà de `already`) d'un ordre lu."""
        return None

    def base_total(self) -> float:
        """Solde total de l'actif sur le compte (0 en papier)."""
        return 0.0

    def free_quote(self) -> float | None:
        """Devise de cotation disponible sur le compte (None en papier : pas de compte)."""
        return None

    def reconcile(self, qty: float, outside_base: float, dust: float) -> tuple[str | None, float]:
        """Cohérence avec le compte : (message d'anomalie ou None, actif hors bot mis à jour)."""
        return None, outside_base

    # -- stops ----------------------------------------------------------------

    def simulated_stop(self, qty: float, stop_price: float, new_candles: pd.DataFrame) -> Fill | None:
        """Stop simulé sur les bougies (papier) : comme dans le backtest."""
        return None

    def place_stop(self, qty: float, stop_price: float, client_id: str) -> StopRef:
        raise NotImplementedError

    def move_stop(self, ref: StopRef, qty: float, stop_price: float, client_id: str) -> StopRef:
        raise NotImplementedError

    def cancel_stop(self, order_id: str) -> dict[str, Any]:
        raise NotImplementedError

    def fetch_stop(self, order_id: str) -> dict[str, Any]:
        raise NotImplementedError

    def find_open_stop(self, client_id: str) -> dict[str, Any] | None:
        return None

    def same_stop(self, price_a: float | None, qty_a: float, price_b: float, qty_b: float) -> bool:
        if price_a is None:
            return False
        try:
            pa = float(self.exchange.price_to_precision(self.symbol, price_a))
            pb = float(self.exchange.price_to_precision(self.symbol, price_b))
        except Exception:
            pa, pb = price_a, price_b
        return pa == pb and self.to_precision(qty_a) == self.to_precision(qty_b)


# --------------------------------------------------------------------------- #
# Papier : prix réels, exécutions simulées
# --------------------------------------------------------------------------- #

class PaperBroker(Broker):
    name = "papier"
    paper = True

    def _price(self, side: str, ref_price: float) -> float:
        try:
            t = self.ticker()
            px = t.get("ask") if side == "buy" else t.get("bid")
            return float(px or t.get("last") or ref_price)
        except Exception as exc:  # le papier ne doit pas échouer pour un prix
            log.warning("Prix instantané indisponible (%s), clôture utilisée", exc)
            return ref_price

    def plan(self, side: str, size: float, ref_price: float) -> OrderPlan | None:
        px = self._price(side, ref_price)
        if side == "buy":
            return OrderPlan("buy", size / px, size, px, None, 0.0)
        return OrderPlan("sell", size, size * px, px, None, 0.0)

    def execute(self, plan: OrderPlan, client_id: str) -> Fill:
        if plan.side == "buy":
            return simulate_buy(plan.value, plan.ref_price, self.costs)
        return simulate_sell(plan.amount, plan.ref_price, self.costs)

    def simulated_stop(self, qty: float, stop_price: float, new_candles: pd.DataFrame) -> Fill | None:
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
                 fill_timeout: float = 60.0, exchange_stops: str = "auto",
                 resolve_delays: tuple[float, ...] = (3.0, 10.0)) -> None:
        super().__init__(exchange, symbol, timeframe, costs)
        self.fill_timeout = fill_timeout
        self.resolve_delays = resolve_delays
        self.retry(self.exchange.load_markets, "chargement des marchés")
        if symbol not in self.exchange.markets:
            raise ValueError(f"{symbol} n'existe pas sur {self.exchange.id}")
        market = self.exchange.market(symbol)
        if market.get("spot") is False or market.get("type") not in (None, "spot"):
            raise ValueError(f"{symbol} n'est pas un marché au comptant : le bot n'utilise jamais de dérivés")
        self.exchange_stops, self.stop_note = stop_support(exchange, exchange_stops)
        self.can_amend = exchange.id in AMEND_EXCHANGES and bool(exchange.has.get("editOrder"))
        self.buy_needs_price = market_buy_requires_price(exchange)

    # -- lectures -------------------------------------------------------------

    def balance(self) -> dict[str, Any]:
        return self.retry(self.exchange.fetch_balance, "lecture des soldes")

    def base_total(self) -> float:
        return float((self.balance().get("total") or {}).get(self.base) or 0.0)

    def free_quote(self) -> float | None:
        return float((self.balance().get("free") or {}).get(self.quote) or 0.0)

    def find_order(self, client_id: str, order_id: str | None = None, since: int | None = None) -> dict | None:
        if order_id:
            try:
                return self.retry(lambda: self.exchange.fetch_order(order_id, self.symbol), "lecture de l'ordre")
            except ccxt.OrderNotFound:
                pass
            except ccxt.AuthenticationError as exc:
                raise OrderUncertain(
                    f"La clé API ne peut pas consulter les ordres ({exc}) : donnez-lui le droit de lecture "
                    "des ordres, puis vérifiez l'historique à la main", order_id=order_id, halt=True) from exc
        has = self.exchange.has
        if has.get("fetchOpenOrders") and has.get("fetchClosedOrders"):
            methods = [("fetch_open_orders", None), ("fetch_closed_orders", since)]
        elif has.get("fetchOrders"):
            methods = [("fetch_orders", since)]
        else:
            raise OrderUncertain(
                f"{self.exchange.id} ne permet pas de retrouver un ordre par son identifiant client "
                f"({client_id}) : vérifiez l'historique des ordres à la main", halt=True)
        for method, start in methods:
            for order in self._list_orders(method, start, client_id):
                if order.get("clientOrderId") == client_id:
                    return order
        return None

    def _list_orders(self, method: str, since: int | None, client_id: str) -> list[dict]:
        fn = getattr(self.exchange, method)
        try:
            return self.retry(lambda: fn(self.symbol, since, None, {"clientOrderId": client_id}), "recherche de l'ordre")
        except ccxt.AuthenticationError as exc:
            raise OrderUncertain(
                f"La clé API ne peut pas consulter les ordres ({exc}) : donnez-lui le droit de lecture "
                "des ordres, puis vérifiez l'historique à la main", halt=True) from exc
        except ccxt.ExchangeError:
            # Filtre non reconnu par cette plateforme : on filtre nous-mêmes.
            return self.retry(lambda: fn(self.symbol, since, None), "recherche de l'ordre")

    # -- exécutions -----------------------------------------------------------

    def order_fill(self, order: dict[str, Any], side: str, client_id: str | None = None,
                   already: float = 0.0) -> ExchangeFill | None:
        filled = float(order.get("filled") or 0.0)
        new_qty = filled - already
        if new_qty <= 1e-12:
            return None
        cost = order.get("cost")
        price = float(order.get("average") or (float(cost) / filled if cost else 0.0) or order.get("price") or 0.0)
        if price <= 0:
            raise OrderUncertain(f"Ordre {order.get('id')} exécuté sans prix lisible", order_id=order.get("id"))
        share = new_qty / filled
        quote_fee = base_fee = 0.0
        currencies, native = [], 0.0
        fees = order.get("fees") or ([order["fee"]] if order.get("fee") else [])
        for fee in fees:
            amount = float(fee.get("cost") or 0.0) * share
            currency = fee.get("currency")
            if amount:
                currencies.append(str(currency))
                native += amount
            if currency == self.quote:
                quote_fee += amount
            elif currency == self.base:
                base_fee += amount
            elif amount:
                log.warning("Frais payés en %s : non déduits du grand livre (%.8f)", currency, amount)
        if not fees:
            quote_fee = new_qty * price * self.costs.fee_rate  # estimation
            log.warning("Frais non communiqués par la plateforme : estimation %.4f %s", quote_fee, self.quote)
        return ExchangeFill(
            side, new_qty, price, quote_fee + base_fee * price, quote_fee=quote_fee, base_fee=base_fee,
            order_id=str(order.get("id")) if order.get("id") is not None else None,
            client_id=client_id or order.get("clientOrderId"),
            fee_currency=",".join(sorted(set(currencies))) or (self.quote if not fees else None),
            fee_native=native if fees else quote_fee,
        )

    def _wait_filled(self, order: dict[str, Any]) -> dict[str, Any]:
        deadline = time.monotonic() + self.fill_timeout
        oid = order.get("id")
        while order.get("status") not in FINAL_STATUSES:
            if oid is None:
                raise OrderUncertain("Ordre accepté sans identifiant")
            if time.monotonic() > deadline:
                raise OrderUncertain(f"Ordre {oid} toujours en attente après {self.fill_timeout:.0f} s", order_id=oid)
            self.sleep(1)
            order = self.retry(lambda: self.exchange.fetch_order(oid, self.symbol), "suivi de l'ordre")
        return order

    def _final_fill(self, order: dict[str, Any], side: str, client_id: str) -> Fill:
        fill = self.order_fill(order, side, client_id)
        if fill is None:
            raise OrderNotFilled(f"Ordre {order.get('id')} clos sans exécution (statut {order.get('status')})")
        return fill

    def plan(self, side: str, size: float, ref_price: float) -> OrderPlan | None:
        min_qty, min_cost = self.min_order()
        bal = self.balance()
        free, total = bal.get("free") or {}, bal.get("total") or {}
        base_total = float(total.get(self.base) or 0.0)
        if side == "buy":
            t = self.ticker()
            ask = float(t.get("ask") or t.get("last") or ref_price)
            value = min(size, float(free.get(self.quote) or 0.0))
            # Marge pour les frais et un léger mouvement de prix pendant l'envoi.
            amount = self.to_precision(value / (ask * (1 + self.costs.fee_rate + 0.002)))
            if amount <= 0 or amount < min_qty or amount * ask < min_cost:
                return None
            return OrderPlan("buy", amount, value, ask, ask if self.buy_needs_price else None, base_total)
        free_base = float(free.get(self.base) or 0.0)
        if free_base < size * 0.999 and self._cancel_orphans():
            bal = self.balance()
            free_base = float((bal.get("free") or {}).get(self.base) or 0.0)
        if free_base < size * 0.999:
            raise RuntimeError(
                f"Seulement {free_base:.8f} {self.base} disponibles pour en vendre {size:.8f} : des {self.base} "
                "sont bloqués par un ordre ouvert que le bot ne connaît pas, ou ont été retirés. "
                "Vérifiez les ordres ouverts sur la plateforme."
            )
        amount = self.to_precision(min(size, free_base))
        if amount <= 0 or amount < min_qty:
            return None
        return OrderPlan("sell", amount, amount * ref_price, ref_price, None, base_total)

    def execute(self, plan: OrderPlan, client_id: str) -> Fill:
        params = {"clientOrderId": client_id}
        try:
            order = self.exchange.create_order(self.symbol, "market", plan.side, plan.amount, plan.price_arg, params)
        except Exception as exc:
            if is_rejection(exc):
                raise  # refus explicite : l'ordre n'existe pas
            return self._resolve_now(plan.side, client_id, None, exc)
        oid = order.get("id")
        try:
            return self._final_fill(self._wait_filled(order), plan.side, client_id)
        except OrderNotFilled:
            raise
        except Exception as exc:
            # L'ordre est accepté : toute erreur de suivi laisse planer le doute.
            return self._resolve_now(plan.side, client_id, oid, exc)

    def _resolve_now(self, side: str, client_id: str, order_id: str | None, exc: Exception) -> Fill:
        """Après une réponse perdue : attendre un peu, puis retrouver l'ordre."""
        if isinstance(exc, OrderUncertain) and exc.halt:
            raise exc
        for delay in self.resolve_delays:
            self.sleep(delay)
            try:
                order = self.find_order(client_id, order_id)
            except OrderUncertain:
                raise
            except Exception as lookup_exc:
                log.warning("Recherche de l'ordre %s impossible : %s", client_id, lookup_exc)
                continue
            if order is not None and order.get("status") in FINAL_STATUSES:
                return self._final_fill(order, side, client_id)
        raise OrderUncertain(
            f"ordre {side} {client_id} : réponse perdue ({type(exc).__name__}: {exc}). "
            "Il sera recherché au prochain cycle ; aucun autre ordre d'ici là.",
            order_id=order_id or getattr(exc, "order_id", None),
        ) from exc

    def _cancel_orphans(self, keep: set[str] | None = None) -> bool:
        """Annule les ordres ouverts du bot (identifiant client « tb... ») que
        le grand livre ne connaît pas : stop dont la réponse s'était perdue..."""
        if not self.exchange.has.get("fetchOpenOrders"):
            return False
        keep = keep or set()
        cancelled = False
        try:
            orders = self.retry(lambda: self.exchange.fetch_open_orders(self.symbol), "ordres ouverts")
        except Exception as exc:  # simple ménage : ne doit jamais bloquer un ordre
            log.warning("Lecture des ordres ouverts impossible (%s)", exc)
            return False
        for order in orders:
            cid = str(order.get("clientOrderId") or "")
            if order.get("symbol") not in (None, self.symbol):
                continue  # ordre d'un autre bot du même compte (autre marché)
            if cid.startswith(CLIENT_ID_PREFIX) and str(order.get("id")) not in keep:
                log.warning("Ordre ouvert oublié %s (%s) : annulé", order.get("id"), cid)
                try:
                    self.retry(lambda: self.exchange.cancel_order(order["id"], self.symbol), "annulation")
                    cancelled = True
                except ccxt.OrderNotFound:
                    pass
        return cancelled

    # -- stops ----------------------------------------------------------------

    def fetch_stop(self, order_id: str) -> dict[str, Any]:
        return self.retry(lambda: self.exchange.fetch_order(order_id, self.symbol), "lecture du stop")

    def find_open_stop(self, client_id: str) -> dict[str, Any] | None:
        if not self.exchange.has.get("fetchOpenOrders"):
            return None
        for order in self._list_orders("fetch_open_orders", None, client_id):
            if order.get("clientOrderId") == client_id:
                return order
        return None

    def place_stop(self, qty: float, stop_price: float, client_id: str) -> StopRef:
        amount = self.to_precision(qty)
        price = float(self.exchange.price_to_precision(self.symbol, stop_price))
        if amount <= 0:
            raise ccxt.InvalidOrder("quantité du stop nulle après arrondi")
        self._cancel_orphans()
        params = {"stopLossPrice": price, "clientOrderId": client_id}
        try:
            order = self.exchange.create_order(self.symbol, "market", "sell", amount, None, params)
        except Exception as exc:
            if is_rejection(exc):
                raise
            for delay in self.resolve_delays:
                self.sleep(delay)
                try:
                    found = self.find_open_stop(client_id)
                except Exception:
                    continue
                if found is not None:
                    return StopRef(str(found["id"]), amount, price, client_id)
            raise OrderUncertain(f"pose du stop incertaine ({type(exc).__name__}: {exc})") from exc
        oid = order.get("id")
        if oid is None:
            raise OrderUncertain("stop accepté sans identifiant")
        # Contrôle : un stop doit attendre, pas être exécuté tout de suite.
        try:
            check = order if order.get("status") else self.fetch_stop(str(oid))
        except Exception:
            check = order
        if float(check.get("filled") or 0.0) > 0 or check.get("status") == "closed":
            self.exchange_stops = False
            raise StopExecuted(f"{self.exchange.id} a exécuté le stop immédiatement : stops chez la plateforme "
                               "désactivés, stop vérifié à chaque bougie", check)
        return StopRef(str(oid), amount, price, client_id)

    def move_stop(self, ref: StopRef, qty: float, stop_price: float, client_id: str) -> StopRef:
        amount = self.to_precision(qty)
        price = float(self.exchange.price_to_precision(self.symbol, stop_price))
        if self.can_amend and amount > 0:
            try:
                self.exchange.edit_order(ref.id, self.symbol, "market", "sell", amount, None, {"stopLossPrice": price})
                return StopRef(ref.id, amount, price, ref.client_id)
            except ccxt.OrderNotFound as exc:
                raise StopGone(str(exc)) from exc
            except Exception as exc:
                if is_rejection(exc):
                    log.warning("Modification du stop refusée (%s) : remplacement", exc)
                else:
                    # Modification incertaine : on relit le stop tel qu'il est.
                    order = self.fetch_stop(ref.id)
                    if order.get("status") != "open":
                        raise StopGone(f"stop {ref.id} {order.get('status')}") from exc
                    now_price = order.get("stopLossPrice") or order.get("triggerPrice") or order.get("stopPrice")
                    now_qty = order.get("remaining") or order.get("amount") or ref.qty
                    return StopRef(ref.id, float(now_qty), float(now_price or ref.price), ref.client_id)
        final = self.cancel_stop(ref.id)
        if float(final.get("filled") or 0.0) > 0 or final.get("status") == "closed":
            raise StopGone(f"stop {ref.id} exécuté pendant son remplacement")
        return self.place_stop(qty, stop_price, client_id)

    def cancel_stop(self, order_id: str) -> dict[str, Any]:
        try:
            self.retry(lambda: self.exchange.cancel_order(order_id, self.symbol), "annulation du stop")
        except ccxt.OrderNotFound:
            pass  # déjà exécuté ou annulé : relu ci-dessous
        order = self.fetch_stop(order_id)
        if order.get("status") == "open":
            raise RuntimeError(f"Le stop {order_id} est toujours ouvert après son annulation")
        return order

    def reconcile(self, qty: float, outside_base: float, dust: float) -> tuple[str | None, float]:
        total = self.base_total()
        tol = max(qty * 0.005, dust, 1e-12)
        if total < qty - tol:
            return (
                f"Le compte détient {total:.8f} {self.base} alors que le bot pense en avoir {qty:.8f}. "
                "Vente manuelle, retrait ou ordre non suivi ? Vérifiez, puis corrigez state.json.",
                outside_base,
            )
        expected = qty + outside_base
        if total > expected + tol:
            return (
                f"Le compte détient {total:.8f} {self.base}, soit {total - expected:.8f} de plus que prévu "
                f"(bot : {qty:.8f}, hors bot au départ : {outside_base:.8f}). Un ordre a peut-être été exécuté "
                "sans être enregistré : vérifiez l'historique des ordres. Si vous avez ajouté ces "
                f"{self.base} vous-même : tradebot reset-halt --rebase.",
                outside_base,
            )
        if total < expected - tol:
            # Des actifs hors bot ont été retirés : on suit le nouveau solde.
            outside_base = max(0.0, total - qty)
        return None, outside_base


def connect(cfg):
    """Connexion à la plateforme : avec les clés API en réel, publique en papier."""
    ex = cfg.exchange
    if cfg.mode == "live":
        key, secret = os.environ.get(ex.api_key_env), os.environ.get(ex.api_secret_env)
        if not key or not secret:
            raise RuntimeError(f"Clés API manquantes : définissez {ex.api_key_env} et {ex.api_secret_env}")
        return make_exchange(ex.id, key, secret, ex.sandbox, ex.options)
    return make_exchange(ex.id, sandbox=False, options=ex.options)


def build_broker(cfg, exchange=None) -> Broker:
    """Courtier papier ou réel selon la configuration. `exchange` : connexion
    déjà ouverte à partager (plusieurs bots sur un même compte)."""
    ex = cfg.exchange
    exchange = exchange if exchange is not None else connect(cfg)
    if cfg.mode == "live":
        return LiveBroker(exchange, ex.symbol, ex.timeframe, cfg.costs, exchange_stops=ex.exchange_stops)
    return PaperBroker(exchange, ex.symbol, ex.timeframe, cfg.costs)
