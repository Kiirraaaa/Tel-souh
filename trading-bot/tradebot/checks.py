"""Vérifications communes à « check » (un bot), « portfolio check » et
« reset-halt --rebase ».

Toutes en lecture seule : aucune ne passe d'ordre ni n'écrit d'état. Les
contrôles (*_error, state_mismatch, capital_note) renvoient None si tout va
bien, sinon une phrase qui décrit le problème ; la commande choisit sa
présentation (« ERREUR : », « ✗ BTC/USD : »...). closed_candles et
saved_state lisent les données que ces contrôles examinent.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path

import ccxt
import pandas as pd

from .broker import FINAL_STATUSES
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
    """L'état enregistré est-il celui de ce bot ? (Trader.load_state refuse avec ce texte.)"""
    if state.mode != cfg.mode or state.symbol != cfg.exchange.symbol:
        return (f"L'état enregistré ({state.mode}, {state.symbol}) ne correspond pas à la configuration "
                f"({cfg.mode}, {cfg.exchange.symbol}). Utilisez un autre state_dir.")
    return None


def capital_note(state: BotState, cfg, source: str = "la configuration") -> str | None:
    """Capital changé dans la configuration (le fichier `source`) après le
    démarrage du bot : sans effet, le bot garde son capital de départ."""
    if state.initial_capital > 0 and abs(cfg.capital - state.initial_capital) >= 0.005:
        return (f"{source} indique {cfg.capital:,.2f} {cfg.quote}, mais le bot a démarré avec "
                f"{state.initial_capital:,.2f} : un capital modifié après le démarrage est ignoré")
    return None


STOP_STATUSES = {"closed": "exécuté", "canceled": "annulé", "expired": "expiré", "rejected": "refusé"}


def unsynced_error(exchange, state: BotState, symbol: str) -> str | None:
    """En réel : la plateforme a-t-elle bougé l'argent du bot depuis son
    dernier passage (stop exécuté, ordre en suspens) ? Son grand livre ne le
    sait pas encore : ses liquidités ne sont pas celles du compte."""
    if state.pending:
        p = state.pending
        side = {"buy": "achat", "sell": "vente"}.get(p.get("side"), p.get("side"))
        return (f"ordre en suspens ({side}, identifiant client {p.get('client_id')}) : son issue n'est pas "
                "encore dans le grand livre du bot")
    return stop_error(exchange, state, symbol)


def stop_error(exchange, state: BotState, symbol: str) -> str | None:
    """En réel : le stop posé chez la plateforme a-t-il bougé (exécuté, annulé,
    illisible) depuis le dernier passage du bot ?"""
    sid = state.stop_order_id
    if sid in (None, "papier"):
        return None
    try:
        order = exchange.fetch_order(sid, symbol)
    except Exception as exc:  # lecture impossible : rien ne garantit que le stop attend encore
        return f"stop {sid} illisible chez la plateforme ({type(exc).__name__}: {exc})"
    status = order.get("status")
    if status in FINAL_STATUSES:
        return (f"stop {sid} {STOP_STATUSES.get(status, status)} chez la plateforme depuis le dernier passage, "
                "pas encore dans le grand livre du bot")
    if float(order.get("filled") or 0.0) > state.stop_filled + 1e-12:
        return f"stop {sid} en partie exécuté depuis le dernier passage, pas encore dans le grand livre du bot"
    return None
