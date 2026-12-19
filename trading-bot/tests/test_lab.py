"""Labo : règles du tournoi et combinaison des bots."""

import numpy as np
import pandas as pd
import pytest

from tradebot.data import save_csv
from tradebot.lab import cap_weights, combine, load_lab, run_lab

from conftest import make_candles


def test_cap_weights_redistributes_excess():
    w = cap_weights(pd.Series({"a": 1.0, "b": 1.0, "c": 10.0}), 0.4)
    assert w.to_dict() == pytest.approx({"a": 0.3, "b": 0.3, "c": 0.4})
    assert w.sum() == pytest.approx(1.0)


def test_combine_fixed_weights_and_early_end():
    idx = pd.date_range("2020-01-01", periods=120, freq="1D", tz="UTC")
    up = pd.Series(100 * 1.001 ** np.arange(120), index=idx)
    flat = pd.Series(100.0, index=idx[:40])  # données arrêtées au 9 février
    p = combine({"up": up, "flat": flat}, idx[0], 1000.0, fixed={"up": 1.0, "flat": 1.0})
    first = p.weights.iloc[0]
    assert first.to_dict() == pytest.approx({"up": 0.5, "flat": 0.5})
    # Après la fin de « flat », la révision de mars donne tout à « up ».
    march = p.weights.loc[p.weights.index >= "2020-03-01"].iloc[0]
    assert march.to_dict() == pytest.approx({"up": 1.0, "flat": 0.0})
    # Janvier : moitié du capital qui croît de 0,1 % par jour.
    jan_end = p.equity.loc["2020-01-31"]
    assert jan_end == pytest.approx(500 * 1.001 ** 30 + 500, rel=1e-9)


def test_risk_parity_gives_less_capital_to_volatile_curves():
    rng = np.random.default_rng(0)
    idx = pd.bdate_range("2018-01-01", periods=600, tz="UTC")
    calm = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.005, 600))), index=idx)
    wild = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.02, 600))), index=idx)
    p = combine({"calm": calm, "wild": wild}, idx[200], 1000.0)
    w = p.weights.mean()
    assert w["calm"] > 3 * w["wild"]


def _write_lab(tmp_path, min_sharpe=0.3, default=None, holdout="2020-06-01"):
    data = tmp_path / "data"
    data.mkdir(exist_ok=True)
    save_csv(make_candles(1500, seed=4, start="2017-01-01"), data / "AAA.csv")
    save_csv(make_candles(1500, seed=9, start="2017-01-01"), data / "BBB.csv")
    save_csv(make_candles(500, seed=2, start="2019-10-01"), data / "NEW.csv")
    default_yaml = f", default: {{name: {default}}}" if default else ""
    (tmp_path / "lab.yaml").write_text(f"""
starting_cash: 1000
holdout_start: "{holdout}"
min_selection_years: 3
min_sharpe: {min_sharpe}
report: rapport.html
candidates:
  crypto:
    - {{name: buy_hold}}
    - {{name: donchian, params: {{entry: 20, exit: 10}}}}
    - {{name: sma_filter, params: {{sma: 50}}}}
bots:
  - {{name: A, symbol: A/USD, class: crypto, file: data/AAA.csv}}
  - {{name: B, symbol: B/USD, class: crypto, file: data/BBB.csv}}
  - {{name: Neuf, symbol: N/USD, class: crypto, file: data/NEW.csv{default_yaml}}}
benchmarks:
  - {{name: "A seul", weights: {{A/USD: 1.0}}}}
simulate:
  enabled: true
  state_dir: state
""")
    return load_lab(tmp_path / "lab.yaml")


def test_tournament_picks_best_selection_sharpe_and_never_peeks(tmp_path):
    lab = _write_lab(tmp_path)
    res = run_lab(lab, progress=lambda *_: None)
    a, b, new = res.bots
    for bot in (a, b):
        best = max(bot.entries, key=lambda e: e.selection["sharpe"])
        if best.selection["sharpe"] >= lab.min_sharpe:
            assert bot.chosen is best
        # Le résultat du test ne dépend pas de ce qui a été choisi : les
        # statistiques de sélection s'arrêtent avant la date de test.
        for e in bot.entries:
            assert e.result.active_equity[e.result.active_equity.index < lab.holdout_start].index[-1] < lab.holdout_start
    # Trop peu d'historique et pas de choix a priori : liquidités.
    assert not new.active and "liquidités" in new.reason
    assert "A seul" in res.benchmarks and res.portfolio is not None
    # Le vrai bot a tourné sur la plateforme virtuelle pour les bots retenus.
    assert all(bot.simulation is not None for bot in res.active_bots())


def test_tournament_respects_minimum_and_a_priori_choice(tmp_path):
    lab = _write_lab(tmp_path, min_sharpe=99, default="buy_hold")
    res = run_lab(lab, simulate=False, progress=lambda *_: None)
    a, b, new = res.bots
    assert not a.active and not b.active
    assert new.active and new.chosen.candidate.name == "buy_hold" and "a priori" in new.reason
