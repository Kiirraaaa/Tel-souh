from typing import Mapping

import numpy as np
import pandas as pd
import pytest

from tradebot.backtest import Costs, run_backtest
from tradebot.metrics import max_drawdown, round_trips, summarize
from tradebot.risk import RiskLimits
from tradebot.strategies import build_strategy
from tradebot.strategies.base import Context, Signal, Strategy

from conftest import make_candles

NO_COSTS = Costs(fee_rate=0.0, slippage=0.0)


class FixedStop(Strategy):
    """Achète à la première clôture et pose un stop fixe."""

    name = "fixed_stop"
    defaults = {"stop": 90.0}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.copy()

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        if ctx.stopped_out or ctx.memory.get("done"):
            ctx.memory["done"] = True
            return Signal(0.0, None, "fini")
        return Signal(1.0, self.params["stop"], "achat")


def frame(rows):
    idx = pd.date_range("2024-01-01", periods=len(rows), freq="1D", tz="UTC")
    return pd.DataFrame(rows, columns=["open", "high", "low", "close"], index=idx).assign(volume=1.0)


def test_buy_hold_without_costs_tracks_price(candles):
    res = run_backtest(candles, build_strategy("buy_hold"), NO_COSTS, starting_cash=1000)
    # Décision à la clôture 0, achat à l'ouverture 1.
    expected = 1000 * candles["close"].iloc[-1] / candles["open"].iloc[1]
    assert res.equity.iloc[-1] == pytest.approx(expected)
    assert res.equity.iloc[0] == 1000
    assert len(res.trades) == 1


def test_fees_and_slippage_are_charged(candles):
    costs = Costs(fee_rate=0.01, slippage=0.002)
    res = run_backtest(candles, build_strategy("buy_hold"), costs, starting_cash=1000)
    entry = candles["open"].iloc[1] * 1.002
    expected = 1000 / (entry * 1.01) * candles["close"].iloc[-1]
    assert res.equity.iloc[-1] == pytest.approx(expected)
    assert res.trades["fee"].iloc[0] == pytest.approx(1000 - 1000 / 1.01)


def test_stop_fills_at_stop_price():
    df = frame([
        (100, 101, 99, 100),   # décision : achat, stop 90
        (100, 105, 95, 104),   # achat à 100
        (104, 106, 88, 92),    # le plus bas passe sous 90 : vente à 90
        (92, 95, 91, 94),
    ])
    res = run_backtest(df, FixedStop(stop=90.0), NO_COSTS, starting_cash=1000)
    sells = res.trades[res.trades.side == "sell"]
    assert len(sells) == 1
    assert sells["price"].iloc[0] == pytest.approx(90)
    assert sells["reason"].iloc[0] == "stop déclenché"
    assert res.equity.iloc[-1] == pytest.approx(900)


def test_stop_gap_fills_at_open():
    df = frame([
        (100, 101, 99, 100),
        (100, 105, 95, 104),
        (80, 85, 78, 82),      # ouverture sous le stop : vente à 80, pas à 90
        (82, 84, 81, 83),
    ])
    res = run_backtest(df, FixedStop(stop=90.0), NO_COSTS, starting_cash=1000)
    assert res.trades[res.trades.side == "sell"]["price"].iloc[0] == pytest.approx(80)
    assert res.equity.iloc[-1] == pytest.approx(800)


@pytest.mark.parametrize("name", ["trend", "donchian"])
def test_no_lookahead_future_changes_do_not_alter_past(name):
    """Test métamorphique : bouleverser l'avenir ne change rien au passé."""
    df = make_candles(700, seed=3)
    strat = lambda: build_strategy(name, "1d")
    base = run_backtest(df, strat(), Costs())
    for k in (250, 400, 600):
        altered = df.copy()
        rng = np.random.default_rng(k)
        noise = np.exp(rng.normal(0, 0.2, len(df) - k))
        altered.iloc[k:, :4] = altered.iloc[k:, :4].mul(noise, axis=0)
        altered["high"] = altered[["open", "high", "low", "close"]].max(axis=1)
        altered["low"] = altered[["open", "high", "low", "close"]].min(axis=1)
        other = run_backtest(altered, strat(), Costs())
        # La bougie k change dès son ouverture : tout ce qui précède est identique.
        pd.testing.assert_series_equal(base.equity.iloc[:k], other.equity.iloc[:k])
        t = df.index[k]
        pd.testing.assert_frame_equal(
            base.trades[base.trades.time < t].reset_index(drop=True),
            other.trades[other.trades.time < t].reset_index(drop=True),
        )


@pytest.mark.parametrize("name", ["trend", "donchian"])
def test_accounting_invariants(name):
    df = make_candles(900, seed=7)
    res = run_backtest(df, build_strategy(name, "1d"), Costs(), RiskLimits(rebalance_threshold=0.05))
    assert (res.exposure >= -1e-12).all() and (res.exposure <= 1 + 1e-9).all()
    assert (res.equity > 0).all()
    # Rejouer les ordres redonne le capital final.
    cash, qty = 10_000.0, 0.0
    for t in res.trades.itertuples():
        if t.side == "buy":
            cash -= t.value + t.fee
            qty += t.qty
        else:
            cash += t.value - t.fee
            qty -= t.qty
    assert cash >= -1e-6
    assert cash + qty * df["close"].iloc[-1] == pytest.approx(res.equity.iloc[-1], rel=1e-9)


def test_strategies_trade_and_are_long_only():
    df = make_candles(900, seed=11)
    for name in ("trend", "donchian"):
        res = run_backtest(df, build_strategy(name, "1d"), Costs(), keep_signals=True)
        assert len(res.trades) > 2, name
        assert all(0 <= s.target_exposure <= 1 for s in res.signals)


def test_no_leverage_allowed():
    with pytest.raises(ValueError):
        build_strategy("donchian", "1d", {"max_exposure": 2.0})
    with pytest.raises(ValueError):
        build_strategy("trend", "1d", {"fast": 50, "slow": 20})
    with pytest.raises(ValueError):
        build_strategy("trend", "1d", {"inconnu": 1})


def test_metrics_basic():
    idx = pd.date_range("2020-01-01", periods=3, freq="365D", tz="UTC")
    eq = pd.Series([100.0, 50.0, 200.0], index=idx)
    assert max_drawdown(eq) == pytest.approx(0.5)
    stats = summarize(eq, "1d")
    assert stats["total_return"] == pytest.approx(1.0)


def test_round_trips_pairs_entries_and_exits():
    t = pd.date_range("2024-01-01", periods=4, freq="1D", tz="UTC")
    trades = pd.DataFrame({
        "time": t, "side": ["buy", "sell", "buy", "sell"], "qty": [1, 1, 2, 2],
        "price": [100, 110, 100, 90], "value": [100, 110, 200, 180], "fee": [0, 0, 0, 0],
        "reason": ["", "", "", "stop"],
    })
    rt = round_trips(trades)
    assert rt["pnl"].tolist() == [10, -20]
    assert rt["exit_reason"].tolist() == ["", "stop"]
