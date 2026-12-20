"""Bot réel face aux pannes : chaque scénario de l'audit de sécurité.

La plateforme virtuelle simule les incidents d'une vraie plateforme : réponse
perdue après l'envoi d'un ordre, suivi impossible, clé API sans droit de
lecture, soldes illisibles, stop annulé hors du bot, flux de bougies figé...
"""

from datetime import datetime, timedelta, timezone

import ccxt
import pandas as pd
import pytest

from tradebot.backtest import Costs, run_backtest
from tradebot.broker import LiveBroker, OrderUncertain, stop_support
from tradebot.config import Config, ExchangeConfig, StrategyConfig
from tradebot.live import Trader, seconds_until_next_close
from tradebot.notify import NullNotifier
from tradebot.risk import RiskLimits
from tradebot.state import StateStore
from tradebot.strategies import build_strategy

from conftest import FakeExchange, close_time, make_candles
from test_live import COSTS, make_trader, run_until


def market_orders(ex):
    return [o for o in ex.orders.values() if o["type"] == "market"]


def open_stops(ex):
    return [o for o in ex.orders.values() if o["type"] == "stop" and o["status"] == "open"]


def ledger_matches_account(trader, ex):
    state = trader.store.load()
    bal = ex.fetch_balance()["total"]
    return bal["BTC"] == pytest.approx(state.qty, abs=1e-8) and bal["USD"] == pytest.approx(state.cash, rel=1e-6)


def hold_with_stop(tmp_path, n=500, seed=5, **kw):
    """Fait tourner Donchian jusqu'à détenir une position protégée par un stop."""
    candles = make_candles(n, seed=seed)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live", **kw)
    for i in range(strat.warmup - 1, len(candles) - 60):
        now = close_time(candles, i)
        ex.set_time(now)
        trader.run_cycle(now)
        state = trader.store.load()
        if state.qty > 0 and state.stop_order_id and len(market_orders(ex)) >= 1:
            return trader, ex, candles, i
    raise AssertionError("aucune position avec stop")


# --------------------------------------------------------------------------- #
# Ordres : jamais de doublon
# --------------------------------------------------------------------------- #

def test_lost_response_of_executed_order_is_found_not_resent(tmp_path):
    """La plateforme exécute l'achat mais la réponse se perd : le bot le
    retrouve par son identifiant client et ne le renvoie pas."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold", kraken_like=True)
    now = close_time(candles, 100)
    ex.set_time(now)
    ex.inject("create_order", ccxt.RequestTimeout("réponse perdue"), after=True)
    report = trader.run_cycle(now)
    assert report.action == "achat"
    assert len(market_orders(ex)) == 1
    assert ledger_matches_account(trader, ex)
    assert trader.store.load().pending is None


def test_lookup_failure_keeps_order_pending_then_resolves_next_cycle(tmp_path):
    """Réponse perdue ET recherche impossible pendant le cycle : l'ordre reste
    en suspens (aucun nouvel ordre), puis il est retrouvé au cycle suivant."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold", kraken_like=True)
    now = close_time(candles, 100)
    ex.set_time(now)
    ex.inject("create_order", ccxt.NetworkError("coupure"), after=True)
    ex.inject("fetch_order", ccxt.RequestTimeout("coupure"), times=10)
    ex.inject("fetch_open_orders", ccxt.RequestTimeout("coupure"), times=10)
    with pytest.raises(OrderUncertain):
        trader.run_cycle(now)
    state = trader.store.load()
    assert state.pending and not state.halted
    assert state.qty == 0 and ex.fetch_balance()["total"]["BTC"] > 0  # exécuté, pas encore compté
    ex.faults.clear()
    later = close_time(candles, 101)
    ex.set_time(later)
    trader.run_cycle(later)
    assert len(market_orders(ex)) == 1  # jamais renvoyé
    assert ledger_matches_account(trader, ex)
    journal = pd.read_csv(trader.store.journal_path)
    assert journal["reason"].str.contains("retrouvé").any()


def test_status_polling_failure_after_accepted_order_is_not_resent(tmp_path):
    """Réponse « à la Kraken » (identifiant seul) et suivi de l'ordre en panne :
    l'exécution est relue au lieu d'être renvoyée au cycle suivant."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold", kraken_like=True)
    now = close_time(candles, 100)
    ex.set_time(now)
    ex.inject("fetch_order", ccxt.RequestTimeout("suivi impossible"), times=5)
    trader.run_cycle(now)
    for i in range(101, 106):
        t = close_time(candles, i)
        ex.set_time(t)
        trader.run_cycle(t)
    assert len(market_orders(ex)) == 1
    assert ledger_matches_account(trader, ex)


def test_api_key_without_query_rights_halts_after_one_order(tmp_path):
    """Clé autorisée à trader mais pas à consulter les ordres : un seul ordre
    part, puis le bot s'arrête au lieu d'en renvoyer un à chaque bougie."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold", kraken_like=True)
    for method in ("fetch_order", "fetch_open_orders", "fetch_closed_orders"):
        ex.inject(method, ccxt.PermissionDenied("EGeneral:Permission denied"), times=100)
    for i in range(100, 106):
        t = close_time(candles, i)
        ex.set_time(t)
        try:
            trader.run_cycle(t)
        except OrderUncertain:
            pass
    assert len(market_orders(ex)) == 1
    state = trader.store.load()
    assert state.halted and "incertain" in state.halt_reason


def test_order_rejected_explicitly_is_not_pending(tmp_path):
    """Refus explicite (fonds insuffisants) : l'ordre n'existe pas, rien n'est
    laissé en suspens et le cycle suivant peut réessayer."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    now = close_time(candles, 100)
    ex.set_time(now)
    ex.inject("create_order", ccxt.InsufficientFunds("EOrder:Insufficient funds"))
    with pytest.raises(ccxt.InsufficientFunds):
        trader.run_cycle(now)
    state = trader.store.load()
    assert state.pending is None and not state.halted
    retry = close_time(candles, 100, delay_s=400)
    ex.set_time(retry)
    assert trader.run_cycle(retry).action == "achat"


def test_unexplained_extra_coins_halt_but_keep_stop(tmp_path):
    """Plus d'actif que prévu sur le compte (ordre non enregistré ?) : le bot
    s'arrête, mais son stop reste posé et continue de protéger la position."""
    trader, ex, candles, i = hold_with_stop(tmp_path)
    state = trader.store.load()
    stop_id = state.stop_order_id
    ex.free["BTC"] += state.qty * 0.1  # achat que le bot ne connaît pas
    t = close_time(candles, i + 1)
    ex.set_time(t)
    assert trader.run_cycle(t).action == "arrêté"
    state = trader.store.load()
    assert state.halted and "de plus que prévu" in state.halt_reason
    assert ex.orders[stop_id]["status"] == "open"  # protection maintenue


# --------------------------------------------------------------------------- #
# Stop : jamais retiré sans raison
# --------------------------------------------------------------------------- #

def test_exchange_stop_stays_in_place_and_is_moved_not_recreated(tmp_path):
    """Le stop n'est plus annulé à chaque cycle : il est modifié sur place
    quand son niveau monte, et il n'y en a jamais deux à la fois."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")
    in_position = 0
    for i in range(strat.warmup - 1, len(candles) - 1):
        t = close_time(candles, i)
        ex.set_time(t)
        trader.run_cycle(t)
        assert len(open_stops(ex)) <= 1
        state = trader.store.load()
        if state.qty > 0 and state.stop_order_id:
            in_position += 1
            assert ex.orders[state.stop_order_id]["status"] == "open"
    created = [o for o in ex.created if "stopLossPrice" in o]
    assert ex.edits, "le stop devrait monter sur place"
    assert in_position > 20 and len(created) < in_position / 3  # avant : un nouveau stop à chaque cycle
    assert ledger_matches_account(trader, ex)


def test_read_error_mid_cycle_leaves_exchange_stop_in_place(tmp_path):
    """Soldes illisibles pendant un cycle : le cycle échoue, mais le stop
    n'a jamais été retiré (avant : position sans protection pendant 24 h)."""
    trader, ex, candles, i = hold_with_stop(tmp_path)
    stop_id = trader.store.load().stop_order_id
    t = close_time(candles, i + 1)
    ex.set_time(t)
    ex.inject("fetch_balance", ccxt.ExchangeNotAvailable("EService:Unavailable"), times=5)
    with pytest.raises(ccxt.ExchangeNotAvailable):
        trader.run_cycle(t)
    state = trader.store.load()
    assert state.stop_order_id == stop_id and ex.orders[stop_id]["status"] == "open"
    ex.faults.clear()
    retry = close_time(candles, i + 1, delay_s=400)
    ex.set_time(retry)
    trader.run_cycle(retry)
    assert ledger_matches_account(trader, ex)
    assert len(open_stops(ex)) <= 1


def test_maintenance_during_sell_restores_stop(tmp_path):
    """Plateforme en maintenance au moment de vendre : le stop, retiré pour
    libérer l'actif, est reposé aussitôt ; la vente se fait au cycle suivant."""
    from tradebot.strategies.base import Signal

    trader, ex, candles, i = hold_with_stop(tmp_path)
    trader.strategy.decide = lambda row, ctx: Signal(0.0, None, "sortie forcée")
    t = close_time(candles, i + 1)
    ex.set_time(t)
    ex.inject("create_order", ccxt.OnMaintenance("EService:Market in cancel_only mode"))
    with pytest.raises(OrderUncertain):
        trader.run_cycle(t)
    state = trader.store.load()
    assert state.pending and state.pending["side"] == "sell" and state.qty > 0
    stops = open_stops(ex)
    assert len(stops) == 1 and stops[0]["amount"] == pytest.approx(state.qty, abs=1e-8)
    later = close_time(candles, i + 2)
    ex.set_time(later)
    trader.run_cycle(later)
    state = trader.store.load()
    assert state.qty == 0 and state.pending is None and not open_stops(ex)
    assert len([o for o in market_orders(ex) if o["side"] == "sell"]) == 1
    assert ledger_matches_account(trader, ex)


def test_stop_cancelled_outside_bot_falls_back_to_candle_check(tmp_path):
    """Stop annulé à la main (ou expiré) : le bot le voit, vérifie les bougies
    et vend si le niveau a été franchi, au lieu de l'ignorer."""
    trader, ex, candles, i = hold_with_stop(tmp_path)
    state = trader.store.load()
    ex.cancel_order(state.stop_order_id)
    ex.books["BTC/USD"].l[i + 1] = state.stop_price * 0.9  # la bougie suivante passe sous le stop
    t = close_time(candles, i + 1)
    ex.set_time(t)
    trader.run_cycle(t)
    journal = pd.read_csv(trader.store.journal_path)
    rows = journal[journal["candle"] == candles.index[i + 1].isoformat()]
    assert (rows["reason"] == "stop déclenché").any()
    assert ledger_matches_account(trader, ex)


def test_stop_with_lost_response_is_adopted_not_duplicated(tmp_path):
    """Stop posé mais réponse perdue : retrouvé par son identifiant client au
    cycle suivant, jamais posé deux fois."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")
    armed = False
    for i in range(strat.warmup - 1, len(candles) - 1):
        t = close_time(candles, i)
        ex.set_time(t)
        state = trader.store.load() if trader.store.exists() else None
        if not armed and state is not None and state.qty == 0:
            ex.inject("create_stop", ccxt.RequestTimeout("réponse perdue"), after=True)
            ex.inject("fetch_open_orders", ccxt.RequestTimeout("coupure"), times=10)
            armed = True
        trader.run_cycle(t)
        assert len(open_stops(ex)) <= 1
        if armed and trader.store.load().stop_order_id:
            break
    state = trader.store.load()
    assert state.stop_order_id and ex.orders[state.stop_order_id]["status"] == "open"
    assert ledger_matches_account(trader, ex)


def test_partial_stop_fill_is_counted_once_even_after_crash(tmp_path):
    trader, ex, candles, i = hold_with_stop(tmp_path)
    journal_before = pd.read_csv(trader.store.journal_path)
    stops_before = int((journal_before["reason"] == "stop déclenché").sum())
    state = trader.store.load()
    sid = state.stop_order_id
    order = ex.orders[sid]
    half = round(order["amount"] / 2, 8)
    px = state.stop_price
    # Exécution partielle du stop chez la plateforme.
    order.update(filled=half, remaining=order["amount"] - half, average=px, cost=half * px,
                 fees=[{"cost": 0.0, "currency": "USD"}])
    ex.used["BTC"] -= half
    ex.free["USD"] += half * px
    for _ in range(2):  # deux relectures, comme après un plantage
        state = trader.store.load()
        trader._sync_stop(state, candles.index[i].isoformat(), px, None)
    state = trader.store.load()
    assert state.qty == pytest.approx(order["amount"] - half, abs=1e-8)
    assert state.stop_filled == pytest.approx(half, abs=1e-8)
    journal = pd.read_csv(trader.store.journal_path)
    assert int((journal["reason"] == "stop déclenché").sum()) == stops_before + 1


# --------------------------------------------------------------------------- #
# Données et calendrier
# --------------------------------------------------------------------------- #

def test_missed_month_start_is_replayed(tmp_path):
    """tsmom ne change d'avis qu'au premier jour du mois : si ce cycle-là n'a
    pas tourné, le suivant rejoue la bougie manquée et suit quand même."""
    candles = make_candles(900, seed=11)
    strat = build_strategy("tsmom", "1d")
    prepared = strat.prepare(candles)
    flips = []
    prev = None
    for idx, row in prepared.iterrows():
        if pd.isna(row["momentum"]) or not row["new_month"]:
            continue
        sign = row["momentum"] > 0
        if prev is not None and sign != prev:
            flips.append(idx)
        prev = sign
    assert flips, "données sans changement de tendance"
    flip = candles.index.get_loc(flips[0])
    trader, ex, _ = make_trader(tmp_path, candles, mode="paper", strategy="tsmom")
    for i in list(range(strat.warmup - 1, flip)) + [flip + 1]:  # le cycle du 1er du mois saute
        t = close_time(candles, i)
        ex.set_time(t)
        trader.run_cycle(t)
    bt = run_backtest(candles.iloc[: flip + 3], build_strategy("tsmom", "1d"), COSTS, trader.limits)
    expected_invested = bt.exposure.iloc[flip + 2] > 0
    assert (trader.store.load().qty > 0) == expected_invested


def test_frozen_candle_feed_is_reported(tmp_path):
    """Plus aucune nouvelle bougie : chaque cycle le signale (avant : « déjà
    traitée » en silence, indéfiniment)."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    t = close_time(candles, 299)
    ex.set_time(t)
    trader.run_cycle(t)
    frozen = t + timedelta(days=3)
    ex.set_time(frozen)
    with pytest.raises(RuntimeError, match="périmées"):
        trader.run_cycle(frozen)


def test_weekly_candles_close_on_monday():
    sunday_night = datetime(2026, 1, 4, 23, 59, tzinfo=timezone.utc)  # le 5 janvier 2026 est un lundi
    assert seconds_until_next_close("1w", sunday_night, 30) == pytest.approx(90)


def test_dust_left_by_stop_counts_as_flat(tmp_path):
    """Reliquat sous le pas de quantité après un stop : la position est soldée
    et la stratégie ne rachète pas aussitôt toute la position."""
    trader, ex, candles, i = hold_with_stop(tmp_path)
    remainder = 0.000004  # sous le minimum de 0,00001 BTC
    state = trader.store.load()
    state.qty += remainder
    trader.store.save(state)
    ex.free["BTC"] += remainder
    ex.books["BTC/USD"].l[i + 1] = state.stop_price * 0.95
    t = close_time(candles, i + 1)
    ex.set_time(t)
    trader.run_cycle(t)
    state = trader.store.load()
    assert state.qty == 0
    journal = pd.read_csv(trader.store.journal_path)
    assert journal["side"].iloc[-1] == "sell" and journal["reason"].iloc[-1] == "stop déclenché"


# --------------------------------------------------------------------------- #
# Plateformes
# --------------------------------------------------------------------------- #

class _Untested:
    id = "htx"
    features = {"spot": {"createOrder": {"stopLossPrice": True}}}


def test_untested_exchange_uses_candle_stop_unless_forced():
    on, note = stop_support(_Untested(), "auto")
    assert not on and "pas été testé" in note
    assert stop_support(_Untested(), "on")[0]
    assert not stop_support(_Untested(), "off")[0]


def test_derivative_symbol_is_refused():
    cfg = Config(mode="paper", exchange=ExchangeConfig(symbol="BTC/USDT:USDT"),
                 strategy=StrategyConfig(name="buy_hold"))
    with pytest.raises(ValueError, match="dérivé"):
        cfg.validate()


def test_simulation_never_deletes_a_foreign_directory(tmp_path):
    from tradebot.virtual import simulate

    real = tmp_path / "state-live"
    real.mkdir()
    (real / "state.json").write_text("{}")
    candles = make_candles(400, seed=5)
    with pytest.raises(ValueError, match="pas vide"):
        simulate(candles, "buy_hold", {}, COSTS, RiskLimits(max_drawdown_halt=1.0), real)
    assert (real / "state.json").read_text() == "{}"
    sim_dir = tmp_path / "sim"
    simulate(candles, "buy_hold", {}, COSTS, RiskLimits(max_drawdown_halt=1.0), sim_dir)
    simulate(candles, "buy_hold", {}, COSTS, RiskLimits(max_drawdown_halt=1.0), sim_dir)  # réutilisable
    with pytest.raises(RuntimeError, match="simulation"):
        StateStore(sim_dir)  # le vrai bot refuse un dossier de simulation
