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


ALL_STRATEGIES = [
    ("trend", {}),
    ("donchian", {}),
    ("donchian", {"allow_short": True}),
    ("tsmom", {}),
    ("tsmom", {"allow_short": True, "lookback": 120}),
    ("sma_filter", {}),
    ("sma_filter", {"monthly": False, "target_vol": 0.3}),
    ("rsi2", {}),
]


@pytest.mark.parametrize("name,params", ALL_STRATEGIES)
def test_no_lookahead_future_changes_do_not_alter_past(name, params):
    """Test métamorphique : bouleverser l'avenir ne change rien au passé."""
    df = make_candles(700, seed=3)
    strat = lambda: build_strategy(name, "1d", params)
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


@pytest.mark.parametrize("name,params", ALL_STRATEGIES)
def test_accounting_invariants(name, params):
    df = make_candles(900, seed=7)
    res = run_backtest(df, build_strategy(name, "1d", params), Costs(), RiskLimits(rebalance_threshold=0.05))
    # Une vente à découvert perdante grossit pendant que le capital fond : son
    # exposition dépasse -100 % entre deux rééquilibrages, sans dériver.
    low = -1.5 if params.get("allow_short") else -1e-12
    assert (res.exposure >= low).all() and (res.exposure <= 1 + 1e-9).all()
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
    assert cash + qty * df["close"].iloc[-1] == pytest.approx(res.equity.iloc[-1], rel=1e-9)
    if not params.get("allow_short"):
        assert cash >= -1e-6 and qty >= -1e-12


@pytest.mark.parametrize("name,params", ALL_STRATEGIES)
def test_strategies_trade_within_limits(name, params):
    df = make_candles(900, seed=11)
    res = run_backtest(df, build_strategy(name, "1d", params), Costs(), keep_signals=True)
    assert len(res.trades) > 2, name
    low = -1 if params.get("allow_short") else 0
    assert all(low <= s.target_exposure <= 1 for s in res.signals)
    if params.get("allow_short"):
        assert any(s.target_exposure < 0 for s in res.signals), "jamais vendeur"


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


class FixedShort(Strategy):
    """Vend à découvert à la première clôture, avec un stop fixe au-dessus."""

    name = "fixed_short"
    defaults = {"stop": 110.0}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.copy()

    def decide(self, row, ctx):
        if ctx.stopped_out or ctx.memory.get("done"):
            ctx.memory["done"] = True
            return Signal(0.0, None, "fini")
        return Signal(-1.0, self.params["stop"], "vente")


def test_short_profits_when_price_falls():
    df = frame([
        (100, 101, 99, 100),
        (100, 101, 95, 96),    # vente à découvert à 100
        (96, 97, 89, 90),
        (90, 91, 79, 80),
    ])
    res = run_backtest(df, FixedShort(stop=200.0), NO_COSTS, starting_cash=1000)
    # 10 unités vendues à 100, valorisées à 80 : +200.
    assert res.equity.iloc[-1] == pytest.approx(1200)
    assert res.exposure.iloc[-1] == pytest.approx(-800 / 1200)


def test_short_stop_and_gap():
    df = frame([
        (100, 101, 99, 100),
        (100, 104, 99, 103),
        (103, 112, 102, 111),  # le plus haut passe 110 : rachat à 110
        (111, 112, 110, 111),
    ])
    res = run_backtest(df, FixedShort(stop=110.0), NO_COSTS, starting_cash=1000)
    buys = res.trades[res.trades.side == "buy"]
    assert buys["price"].iloc[0] == pytest.approx(110)
    assert res.equity.iloc[-1] == pytest.approx(900)
    gap = frame([
        (100, 101, 99, 100),
        (100, 104, 99, 103),
        (120, 125, 118, 121),  # ouverture au-dessus du stop : rachat à 120
        (121, 122, 120, 121),
    ])
    res = run_backtest(gap, FixedShort(stop=110.0), NO_COSTS, starting_cash=1000)
    assert res.trades[res.trades.side == "buy"]["price"].iloc[0] == pytest.approx(120)
    rt = round_trips(res.trades)
    assert rt["side"].tolist() == ["vente"] and rt["pnl"].iloc[0] == pytest.approx(-200)


def test_borrow_cost_is_charged_per_calendar_day():
    rows = [(100, 100, 100, 100)] * 367
    df = frame(rows)
    res = run_backtest(df, FixedShort(stop=1e9), Costs(0, 0, short_rate=0.0365), starting_cash=1000)
    # 1 000 de position courte, vendue à l'ouverture de la bougie 1 et tenue
    # jusqu'à la clôture de la 366e : 366 jours facturés (le jour d'entrée est
    # compté en entier, par prudence), à 3,65 %/an.
    assert res.equity.iloc[-1] == pytest.approx(1000 - 1000 * 0.0365 * 366 / 365.25, rel=1e-6)


def test_flip_from_long_to_short():
    from tradebot.risk import plan_rebalance
    limits = RiskLimits(rebalance_threshold=0.2, min_order_value=10)
    assert plan_rebalance(-0.5, 1000, 800, limits) == pytest.approx(-1300)
    assert plan_rebalance(0.5, 1000, -800, limits) == pytest.approx(1300)
    assert plan_rebalance(-0.55, 1000, -500, limits) == 0  # écart de 5 % : rien


def test_periods_per_year_detects_trading_days():
    from tradebot.timeframes import infer_periods_per_year
    weekdays = pd.bdate_range("2020-01-01", periods=300, tz="UTC")
    every_day = pd.date_range("2020-01-01", periods=300, tz="UTC")
    assert infer_periods_per_year(weekdays, "1d") == 252
    assert infer_periods_per_year(every_day, "1d") == pytest.approx(365)
