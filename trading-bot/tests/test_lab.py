"""Labo : règles du tournoi et combinaison des bots."""

import re
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from tradebot.backtest import run_backtest
from tradebot.data import save_csv
from tradebot.lab import cap_weights, combine, load_lab, period_stats, run_lab, text_summary
from tradebot.lab_report import render_lab
from tradebot.strategies import REGISTRY, Signal, Strategy, build_strategy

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


def _write_lab(tmp_path, min_sharpe=0.3, default=None, holdout="2020-06-01", extra=""):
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
    - {{name: sma_filter, params: {{sma: 50}}}}{extra}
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


def _assert_selection_never_peeks(res, lab):
    """Le choix ne dépend que des données d'avant le test : chaque candidate,
    rejouée sur l'historique coupé à la date de test, retrouve la même courbe
    de capital, les mêmes ordres et les mêmes statistiques de sélection."""
    hold = lab.holdout_start
    checked = 0
    for bot in res.bots:
        cut = bot.data[bot.data.index < hold]
        for e in bot.entries:
            if not e.selection:
                continue
            again = run_backtest(cut, build_strategy(e.candidate.name, "1d", e.candidate.params),
                                 lab.costs[bot.spec.asset_class], lab.limits, starting_cash=lab.starting_cash)
            full = e.result
            pd.testing.assert_series_equal(again.active_equity, full.active_equity[full.active_equity.index < hold],
                                           check_freq=False)
            pd.testing.assert_frame_equal(again.trades, full.trades[full.trades["time"] < hold].reset_index(drop=True))
            sel = again.active_equity[again.active_equity.index >= bot.selection_start]
            assert period_stats(again, sel) == pytest.approx(e.selection, nan_ok=True)
            checked += 1
    assert checked


class _Leaky(Strategy):
    """Stratégie fautive : son seuil est la moyenne de TOUT l'historique,
    période de test comprise (elle regarde vers l'avant)."""

    name = "fuite"
    defaults: dict = {}

    @property
    def warmup(self) -> int:
        return 5

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        out = df.copy()
        out["seuil"] = df["close"].mean()
        return out

    def decide(self, row, ctx) -> Signal:
        return Signal(1.0 if row["close"] > row["seuil"] else 0.0, None, "fuite")


def test_never_peeks_check_catches_a_leaky_strategy(tmp_path, monkeypatch):
    # La vérification n'est pas une tautologie : une candidate qui lit la
    # période de test la fait échouer.
    monkeypatch.setitem(REGISTRY, "fuite", _Leaky)
    lab = _write_lab(tmp_path, extra="\n    - {name: fuite}")
    res = run_lab(lab, simulate=False, progress=lambda *_: None)
    with pytest.raises(AssertionError):
        _assert_selection_never_peeks(res, lab)


def test_indicators_never_look_ahead():
    # Chaque candidate du labo : ses indicateurs sur un début d'historique
    # sont ceux calculés sur tout l'historique, tronqués (aucun regard vers
    # l'avant, même pendant la sélection).
    shipped = load_lab(Path(__file__).resolve().parents[1] / "lab.yaml")
    cands = [c for cs in shipped.candidates.values() for c in cs] + [b.default for b in shipped.bots if b.default]
    df = make_candles(900, seed=5)
    for c in {(c.name, repr(sorted(c.params.items()))): c for c in cands}.values():
        strat = build_strategy(c.name, "1d", c.params)
        full = strat.prepare(df)
        for k in (420, 600, 899):
            pd.testing.assert_frame_equal(strat.prepare(df.iloc[:k]), full.iloc[:k], check_exact=False, rtol=1e-12,
                                          obj=f"{c.label} sur {k} bougies")


def test_tournament_picks_best_selection_sharpe_and_never_peeks(tmp_path):
    lab = _write_lab(tmp_path)
    res = run_lab(lab, progress=lambda *_: None)
    a, b, new = res.bots
    for bot in (a, b):
        best = max(bot.entries, key=lambda e: e.selection["sharpe"])
        if best.selection["sharpe"] >= lab.min_sharpe:
            assert bot.chosen is best
    _assert_selection_never_peeks(res, lab)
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
    # Son Sharpe de sélection n'a rien décidé : « — », pas un chiffre trompeur.
    assert new.a_priori and not a.a_priori
    line = next(x for x in text_summary(res).splitlines() if x.startswith("Neuf"))
    assert "(a priori)" in line and line.split()[-4] == "—"
    assert re.search(r"<th scope='row'>Neuf</th><td class='l'>[^<]+</td><td>—</td>", render_lab(res))
