import numpy as np
import pandas as pd
import pytest

from tradebot import indicators as ind


def test_ema_matches_recursive_definition(candles):
    period = 10
    out = ind.ema(candles["close"], period)
    alpha = 2 / (period + 1)
    expected = [candles["close"].iloc[0]]
    for x in candles["close"].iloc[1:]:
        expected.append(alpha * x + (1 - alpha) * expected[-1])
    assert out.iloc[: period - 1].isna().all()
    np.testing.assert_allclose(out.iloc[period - 1:], expected[period - 1:], rtol=1e-12)


def test_atr_on_hand_computed_example():
    df = pd.DataFrame(
        {"open": [10, 11, 12, 11], "high": [11, 13, 12, 12], "low": [9, 10, 10, 9], "close": [10, 12, 11, 10]},
        dtype=float,
    )
    # TR : 2 ; max(3, 3, 0) = 3 ; max(2, 0, 2) = 2 ; max(3, 1, 2) = 3
    tr = ind.true_range(df)
    assert tr.tolist() == [2, 3, 2, 3]
    atr = ind.atr(df, period=2)
    # Wilder, alpha 1/2 : 2 -> 2.5 -> 2.25 -> 2.625 (valide à partir de 2 valeurs)
    assert np.isnan(atr.iloc[0])
    np.testing.assert_allclose(atr.iloc[1:], [2.5, 2.25, 2.625])


def test_rsi_bounds_and_extremes(candles):
    r = ind.rsi(candles["close"], 14).dropna()
    assert ((r >= 0) & (r <= 100)).all()
    rising = pd.Series(np.arange(1, 50, dtype=float))
    assert ind.rsi(rising, 14).dropna().eq(100).all()


def test_realized_vol_scales_with_sqrt_time(candles):
    v = ind.realized_vol(candles["close"], 30, periods_per_year=365).dropna()
    log_ret = np.log(candles["close"] / candles["close"].shift(1))
    assert v.iloc[-1] == pytest.approx(log_ret.iloc[-30:].std() * np.sqrt(365))


@pytest.mark.parametrize(
    "fn",
    [
        lambda df: ind.ema(df["close"], 20),
        lambda df: ind.sma(df["close"], 20),
        lambda df: ind.atr(df, 14),
        lambda df: ind.rsi(df["close"], 14),
        lambda df: ind.realized_vol(df["close"], 30, 365),
        lambda df: ind.highest(df["high"], 55),
        lambda df: ind.lowest(df["low"], 20),
    ],
)
def test_indicators_are_causal(candles, fn):
    """Tronquer l'historique ne change aucune valeur passée : pas de regard vers l'avant."""
    full = fn(candles)
    for k in (60, 200, 450):
        part = fn(candles.iloc[:k])
        pd.testing.assert_series_equal(full.iloc[:k], part, check_names=False)
