"""Boucle de trading : papier fidèle au backtest, réel prudent face aux erreurs."""

import re

import ccxt
import pandas as pd
import pytest

from tradebot.backtest import Costs, run_backtest
from tradebot.broker import LiveBroker, OrderUncertain, PaperBroker
from tradebot.config import Config, ExchangeConfig, StrategyConfig
from tradebot.live import Trader, seconds_until_next_close
from tradebot.notify import NullNotifier
from tradebot.risk import RiskLimits
from tradebot.state import StateStore
from tradebot.strategies import build_strategy

from conftest import FakeExchange, close_time, make_candles

COSTS = Costs(fee_rate=0.001, slippage=0.0)


def make_cfg(tmp_path, mode="paper", strategy="donchian", **risk):
    limits = RiskLimits(**{"max_drawdown_halt": 1.0, "min_order_value": 0.0, **risk})
    return Config(
        mode=mode,
        capital=10_000.0,
        exchange=ExchangeConfig(id="fake", symbol="BTC/USD", timeframe="1d"),
        strategy=StrategyConfig(name=strategy),
        risk=limits,
        costs=COSTS,
        state_dir=str(tmp_path / "state"),
    )


def make_trader(tmp_path, candles, mode="paper", strategy="donchian", kraken_like=False, **risk):
    cfg = make_cfg(tmp_path, mode, strategy, **risk)
    ex = FakeExchange(candles, fee_rate=COSTS.fee_rate, kraken_like=kraken_like)
    ex.load_markets()
    if mode == "paper":
        broker = PaperBroker(ex, "BTC/USD", "1d", COSTS)
    else:
        broker = LiveBroker(ex, "BTC/USD", "1d", COSTS, fill_timeout=1, resolve_delays=(0.0,))
    broker.sleep = lambda s: None  # pas d'attente réelle dans les tests
    strat = build_strategy(strategy, "1d")
    return Trader(cfg, broker, strat, StateStore(cfg.state_dir), NullNotifier()), ex, strat


def run_until(trader, ex, candles, start, end):
    reports = []
    for i in range(start, end):
        now = close_time(candles, i)
        ex.set_time(now)
        reports.append(trader.run_cycle(now))
    return reports


def test_paper_trading_reproduces_backtest(tmp_path):
    """Le même code de stratégie, rejoué bougie par bougie en papier, passe
    exactement les mêmes ordres que le backtest, aux mêmes prix."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles)
    bt = run_backtest(candles, build_strategy("donchian", "1d"), COSTS, trader.limits, starting_cash=10_000.0)
    start, end = strat.warmup - 1, len(candles) - 1
    run_until(trader, ex, candles, start, end)
    journal = pd.read_csv(trader.store.journal_path)
    # Le cycle qui suit la clôture de la bougie i correspond à l'ouverture de i+1
    # dans le backtest ; les stops de la bougie i sont constatés à sa clôture.
    expected = bt.trades[bt.trades.time <= candles.index[end - 1]].reset_index(drop=True)
    assert len(journal) == len(expected) > 4
    assert journal["side"].tolist() == expected["side"].tolist()
    assert journal["reason"].tolist() == expected["reason"].tolist()
    for col in ("qty", "price", "fee"):
        assert journal[col].to_numpy() == pytest.approx(expected[col].to_numpy(), rel=1e-6, abs=1e-6), col
    assert (journal["reason"] == "stop déclenché").any()
    # Même grand livre final.
    state = trader.store.load()
    cash, qty = 10_000.0, 0.0
    for t in expected.itertuples():
        cash += -(t.value + t.fee) if t.side == "buy" else t.value - t.fee
        qty += t.qty if t.side == "buy" else -t.qty
    assert state.cash == pytest.approx(cash, rel=1e-9)
    assert state.qty == pytest.approx(max(qty, 0.0), abs=1e-9)


def test_cycle_is_idempotent(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, strategy="buy_hold")
    now = close_time(candles, 100)
    ex.set_time(now)
    first = trader.run_cycle(now)
    second = trader.run_cycle(now)
    assert first.action == "achat"
    assert second.action == "déjà traitée"
    assert len(pd.read_csv(trader.store.journal_path)) == 1


def test_incomplete_candle_is_ignored(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    now = close_time(candles, 100, delay_s=-3600)  # une heure AVANT la clôture de la bougie 100
    ex.set_time(now)
    report = trader.run_cycle(now)
    assert report.candle == candles.index[99].isoformat()


def test_stale_data_refuses_to_trade(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    ex.set_time(close_time(candles, 100))
    with pytest.raises(RuntimeError, match="périmées"):
        trader.run_cycle(close_time(candles, 104))  # la plateforme n'a rien publié depuis 4 jours


def test_live_places_and_follows_exchange_stop(tmp_path):
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")
    run_until(trader, ex, candles, strat.warmup - 1, len(candles) - 1)
    stops = [o for o in ex.created if "stopLossPrice" in o]
    assert stops, "aucun stop posé chez la plateforme"
    # Le grand livre du bot correspond au compte.
    state = trader.store.load()
    bal = ex.fetch_balance()
    assert bal["total"]["BTC"] == pytest.approx(state.qty, abs=1e-8)
    assert bal["total"]["USD"] == pytest.approx(state.cash, rel=1e-6)
    journal = pd.read_csv(trader.store.journal_path)
    assert (journal["reason"] == "stop déclenché").any()
    # Jamais plus d'un stop ouvert à la fois.
    assert sum(o["status"] == "open" for o in ex.orders.values()) <= 1


def test_network_error_before_order_reaches_exchange_is_not_resent_blindly(tmp_path):
    """Erreur réseau à l'envoi : l'ordre est noté « en suspens », aucun autre
    ne part ; au cycle suivant, introuvable chez la plateforme, il est
    abandonné et le bot reprend : un seul achat au final."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    now = close_time(candles, 100)
    ex.set_time(now)
    ex.fail_next_create = True
    with pytest.raises(OrderUncertain):
        trader.run_cycle(now)
    state = trader.store.load()
    assert state.pending and state.pending["side"] == "buy" and not state.halted
    assert state.qty == 0 and ex.fetch_balance()["total"]["BTC"] == 0
    later = close_time(candles, 101)
    ex.set_time(later)
    report = trader.run_cycle(later)
    assert report.action == "achat"
    state = trader.store.load()
    assert state.pending is None
    executed = [o for o in ex.orders.values() if o["type"] == "market"]
    assert len(executed) == 1
    assert ex.fetch_balance()["total"]["BTC"] == pytest.approx(state.qty, abs=1e-9)


def test_reconcile_detects_missing_coins(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    now = close_time(candles, 100)
    ex.set_time(now)
    trader.run_cycle(now)
    ex.free["BTC"] = 0.0  # quelqu'un a vendu à la main
    later = close_time(candles, 101)
    ex.set_time(later)
    assert trader.run_cycle(later).action == "arrêté"
    assert "pense en avoir" in trader.store.load().halt_reason


def test_drawdown_circuit_breaker_sells_and_stops(tmp_path):
    candles = make_candles(300, seed=5)
    crash = candles.copy()
    crash.iloc[150:, :4] *= 0.3  # chute de 70 %
    trader, ex, _ = make_trader(tmp_path, crash, strategy="buy_hold", max_drawdown_halt=0.3)
    run_until(trader, ex, crash, 100, 160)
    state = trader.store.load()
    assert state.halted and state.qty == 0
    assert re.fullmatch(r"perte de \d+,\d % depuis le sommet \(limite 30 %\)", state.halt_reason)
    journal = pd.read_csv(trader.store.journal_path)
    assert journal["reason"].iloc[-1] == "coupe-circuit"


def test_state_mismatch_is_refused(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    ex.set_time(close_time(candles, 100))
    trader.run_cycle(close_time(candles, 100))
    live_trader, ex2, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    ex2.set_time(close_time(candles, 101))
    with pytest.raises(RuntimeError, match="ne correspond pas"):
        live_trader.run_cycle(close_time(candles, 101))


def test_next_close_schedule():
    from datetime import datetime, timezone

    now = datetime(2026, 1, 1, 23, 59, 0, tzinfo=timezone.utc)
    assert seconds_until_next_close("1d", now, 60) == pytest.approx(120)
    assert seconds_until_next_close("4h", datetime(2026, 1, 1, 3, 0, tzinfo=timezone.utc), 0) == pytest.approx(3600)


def test_refused_stop_falls_back_to_soft_stop(tmp_path):
    """Si la plateforme refuse le stop, il est vérifié à chaque bougie et
    exécuté par une vente au marché."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")

    def refuse(*a, **k):
        params = k.get("params") or (a[5] if len(a) > 5 else {})
        if params.get("stopLossPrice"):
            raise ccxt.InvalidOrder("stop refusé")
        return FakeExchange.create_order(ex, *a, **k)

    ex.create_order = refuse
    held_with_soft_stop = 0
    for i in range(strat.warmup - 1, len(candles) - 1):
        now = close_time(candles, i)
        ex.set_time(now)
        trader.run_cycle(now)
        state = trader.store.load()
        if state.qty > 0:
            assert state.stop_price is not None and state.stop_order_id is None
            held_with_soft_stop += 1
    assert held_with_soft_stop > 10
    journal = pd.read_csv(trader.store.journal_path)
    assert (journal["reason"] == "stop déclenché").any()
    assert not any(o["status"] == "open" for o in ex.orders.values())


def test_dust_left_after_exit_is_not_a_position(tmp_path):
    """La plateforme arrondit la quantité vendue : le reliquat ne doit pas faire
    croire à la stratégie qu'elle est encore investie."""
    candles = make_candles(600, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live", strategy="trend", min_order_value=5.0)
    real_execute = trader.broker.execute

    def sell_almost_all(plan, client_id):
        if plan.side == "sell":
            plan.amount = float(ex.amount_to_precision("BTC/USD", plan.amount * 0.99999))
        return real_execute(plan, client_id)

    trader.broker.execute = sell_almost_all
    signal_exits = 0
    for i in range(strat.warmup - 1, len(candles) - 1):
        now = close_time(candles, i)
        ex.set_time(now)
        trader.run_cycle(now)
        if not trader.store.journal_path.exists():
            continue
        last = pd.read_csv(trader.store.journal_path).iloc[-1]
        if last["side"] == "sell" and str(last["reason"]).startswith("sortie") and last["candle"] == candles.index[i].isoformat():
            signal_exits += 1
            assert trader.store.load().qty == 0.0
            assert ex.fetch_balance()["total"]["BTC"] > 0  # le reliquat reste bien sur le compte
    assert signal_exits > 0


def test_virtual_exchange_triggers_stop_while_bot_is_away():
    from tradebot.virtual import VirtualExchange
    idx = pd.date_range("2024-01-01", periods=4, freq="1D", tz="UTC")
    candles = pd.DataFrame({"open": [100, 100, 90, 80], "high": [101, 101, 91, 81],
                            "low": [99, 95, 85, 79], "close": [100, 92, 88, 80], "volume": 1.0}, index=idx)
    ex = VirtualExchange(candles, cash=1000, fee_rate=0.0, slippage=0.01)
    ex.load_markets()
    ex.set_time(close_time(candles, 0))
    buy = ex.create_order("BTC/USD", "market", "buy", 5)
    assert buy["average"] == pytest.approx(101)  # ouverture de la bougie 1 + 1 % de glissement
    ex.create_order("BTC/USD", "market", "sell", 5, None, {"stopLossPrice": 96})
    assert ex.fetch_balance()["used"]["BTC"] == 5
    # Personne ne regarde pendant deux jours : le stop part tout seul pendant
    # la bougie 1 (plus bas 95), exécuté à 96 moins le glissement.
    ex.set_time(close_time(candles, 2))
    stop = next(o for o in ex.orders.values() if o["type"] == "stop")
    assert stop["status"] == "closed" and stop["average"] == pytest.approx(96 * 0.99)
    assert ex.fetch_balance()["total"]["BTC"] == 0
    # Trou de cotation : un stop à 95 posé avant une ouverture à 90 part à 90.
    ex2 = VirtualExchange(candles, cash=1000, fee_rate=0.0)
    ex2.load_markets()
    ex2.set_time(close_time(candles, 0))
    ex2.create_order("BTC/USD", "market", "buy", 5)
    ex2.set_time(close_time(candles, 1))
    ex2.create_order("BTC/USD", "market", "sell", 5, None, {"stopLossPrice": 95})
    ex2.set_time(close_time(candles, 2))
    assert next(o for o in ex2.orders.values() if o["type"] == "stop")["average"] == pytest.approx(90)


def test_real_bot_on_virtual_exchange_matches_backtest(tmp_path):
    """Le bot réel (LiveBroker, stops chez la plateforme) rejoué sur la
    plateforme virtuelle prend les mêmes décisions que le backtest."""
    from tradebot.virtual import simulate
    candles = make_candles(600, seed=5)
    costs = Costs(fee_rate=0.001, slippage=0.0005)
    limits = RiskLimits(max_drawdown_halt=1.0, min_order_value=10.0)
    sim = simulate(candles, "donchian", {}, costs, limits, tmp_path / "sim", capital=10_000.0)
    bt = run_backtest(candles, build_strategy("donchian", "1d"), costs, limits, starting_cash=10_000.0)
    expected = bt.trades[bt.trades.time <= candles.index[-2]]
    assert sim.halted is None and sim.stops_placed > 5
    assert sim.journal["side"].tolist() == expected["side"].tolist()
    assert sim.journal["reason"].tolist() == expected["reason"].tolist()
    # Seul écart : la marge de 0,2 % que le bot réel garde pour les frais.
    final_bt = bt.equity.iloc[-2]
    assert sim.equity.iloc[-1] == pytest.approx(final_bt, rel=0.01)
    bal = sim.exchange.fetch_balance()["total"]
    state = StateStore(tmp_path / "sim", simulation=True).load()
    assert bal["BTC"] == pytest.approx(state.qty, abs=1e-8) and bal["USD"] == pytest.approx(state.cash, rel=1e-9)
