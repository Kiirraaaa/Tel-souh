"""Vérifications communes à « check » (un bot) et « portfolio check ».

Toutes en lecture seule : aucune ne passe d'ordre ni n'écrit d'état. Chacune
renvoie None si tout va bien, sinon une phrase qui décrit le problème ; la
commande choisit sa présentation (« ERREUR : », « ✗ BTC/USD : »...).
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import ccxt
import pandas as pd

from .data import drop_incomplete, fetch_ccxt
from .live import history_limit
from .state import BotState, StateStore


def order_rights_error(exchange, symbol: str) -> str | None:
    """La clé API peut-elle relire les ordres ouverts et clos ? Le bot en a
    besoin pour retrouver un ordre dont la réponse s'est perdue, au lieu de
    le renvoyer."""
    try:
        exchange.fetch_open_orders(symbol)
        if exchange.has.get("fetchClosedOrders"):
            exchange.fetch_closed_orders(symbol, None, 1)
    except ccxt.AuthenticationError as exc:  # PermissionDenied compris
        return (f"la clé API ne peut pas consulter les ordres ({exc}). Donnez-lui aussi les droits "
                "de lecture des ordres ouverts et clos (jamais celui de retrait).")
    return None


def closed_candles(exchange, symbol: str, timeframe: str, strategy, now: datetime | None = None) -> pd.DataFrame:
    """Les bougies clôturées que le bot recevra à chaque cycle (même nombre demandé)."""
    raw = fetch_ccxt(exchange, symbol, timeframe, limit=history_limit(strategy))
    return drop_incomplete(raw, timeframe, now)


def history_error(candles: pd.DataFrame, strategy) -> str | None:
    """L'historique couvre-t-il la période de chauffe de la stratégie ?"""
    if len(candles) < strategy.warmup:
        return f"il faut au moins {strategy.warmup} bougies clôturées ({len(candles)} reçues)"
    return None


def saved_state(state_dir: str | Path) -> BotState | None:
    """L'état d'un bot déjà lancé, sans créer de dossier s'il n'existe pas."""
    if not (Path(state_dir) / "state.json").exists():
        return None
    return StateStore(state_dir).load()


def state_mismatch(state: BotState, cfg) -> str | None:
    """L'état enregistré est-il celui de ce bot (même refus que le bot lui-même) ?"""
    if state.mode != cfg.mode or state.symbol != cfg.exchange.symbol:
        return (f"L'état enregistré ({state.mode}, {state.symbol}) ne correspond pas à la configuration "
                f"({cfg.mode}, {cfg.exchange.symbol}). Utilisez un autre state_dir.")
    return None


def capital_note(state: BotState, cfg) -> str | None:
    """Capital changé dans la configuration après le démarrage : sans effet."""
    if state.initial_capital > 0 and abs(cfg.capital - state.initial_capital) >= 0.005:
        return (f"capital {cfg.capital:,.2f} {cfg.quote} dans la configuration, mais le bot a démarré avec "
                f"{state.initial_capital:,.2f} : la nouvelle valeur est ignorée une fois le bot lancé")
    return None

