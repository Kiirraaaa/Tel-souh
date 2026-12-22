"""Non-anticipation de toute stratégie enregistrée dans strategies/__init__.py,
sans liste à tenir à jour : une nouvelle stratégie est testée d'office."""

import numpy as np
import pandas as pd
import pytest

from tradebot.backtest import Costs, run_backtest
from tradebot.strategies import REGISTRY, build_strategy
from tradebot.strategies.base import Signal, Strategy

from conftest import make_candles

# Réglages non par défaut qui changent le calcul (vente à découvert, revue
# quotidienne...), en plus des réglages par défaut de chaque stratégie.
VARIANTS = [
    ("donchian", {"allow_short": True}),
    ("tsmom", {"allow_short": True, "lookback": 120}),
    ("sma_filter", {"monthly": False, "target_vol": 0.3}),
]
CASES = [pytest.param(name, params, id=name + "".join(f"-{k}={v}" for k, v in params.items()))
         for name, params in [(name, {}) for name in sorted(REGISTRY)] + VARIANTS]


def assert_no_lookahead(name: str, params: dict) -> None:
    """Bouleverser les prix à partir de la bougie k ne change ni le capital,
    ni les ordres, ni les décisions prises aux clôtures précédentes."""
    df = make_candles(700, seed=3)
    base = run_backtest(df, build_strategy(name, "1d", params), Costs(), keep_signals=True)
    for k in (250, 400, 600):
        altered = df.copy()
        noise = np.exp(np.random.default_rng(k).normal(0, 0.2, len(df) - k))
        altered.iloc[k:, :4] = altered.iloc[k:, :4].mul(noise, axis=0)
        altered["high"] = altered[["open", "high", "low", "close"]].max(axis=1)
        altered["low"] = altered[["open", "high", "low", "close"]].min(axis=1)
        other = run_backtest(altered, build_strategy(name, "1d", params), Costs(), keep_signals=True)
        pd.testing.assert_series_equal(base.equity.iloc[:k], other.equity.iloc[:k])
        t = df.index[k]
        pd.testing.assert_frame_equal(
            base.trades[base.trades.time < t].reset_index(drop=True),
            other.trades[other.trades.time < t].reset_index(drop=True),
        )
        # La décision prise à la clôture de k-1 ne s'exécute qu'à l'ouverture
        # de k : seule la comparaison des décisions voit un regard d'une
        # bougie vers l'avant (shift(-1)). repr : un NaN égal à lui-même.
        decided = max(0, k - base.start_index)  # décisions des clôtures avant k
        assert ([repr(s) for s in base.signals[:decided]] == [repr(s) for s in other.signals[:decided]]), \
            "décision influencée par l'avenir"


@pytest.mark.parametrize("name,params", CASES)
def test_registered_strategies_never_look_ahead(name, params):
    assert_no_lookahead(name, params)


class _NextClose(Strategy):
    """Triche : achète si la clôture du lendemain est plus haute."""

    name = "next_close"
    defaults = {"shift": 1}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.assign(future=df["close"].shift(-self.params["shift"]))

    def decide(self, row, ctx):
        return Signal(1.0 if row["future"] > row["close"] else 0.0, None, "triche")


@pytest.mark.parametrize("shift", [1, 2])
def test_lookahead_check_catches_a_cheating_strategy(monkeypatch, shift):
    monkeypatch.setitem(REGISTRY, "next_close", _NextClose)
    with pytest.raises(AssertionError):
        assert_no_lookahead("next_close", {"shift": shift})
