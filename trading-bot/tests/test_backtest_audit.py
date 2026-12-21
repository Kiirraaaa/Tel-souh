"""Constats confirmés de l'audit du moteur de backtest, du walk-forward et des
mesures : chacun de ces tests échoue sur l'ancien code."""

import math

import numpy as np
import pandas as pd
import pytest

from tradebot.backtest import Costs, is_close_only, run_backtest
from tradebot.data import load_csv, save_csv
from tradebot.metrics import summarize
from tradebot.risk import RiskLimits
from tradebot.sources import fx_from_closes
from tradebot.strategies import build_strategy
from tradebot.strategies.base import Signal, Strategy
from tradebot.timeframes import infer_periods_per_year
from tradebot.walkforward import ParameterSwitch, param_grid, sweep, walk_forward

from conftest import make_candles

NO_COSTS = Costs(fee_rate=0.0, slippage=0.0)


def fixings(values, start="2024-01-01"):
    """Bougies de forex construites, comme dans le labo, à partir des seuls fixings."""
    idx = pd.date_range(start, periods=len(values), freq="1D", tz="UTC")
    return fx_from_closes(pd.Series(values, index=idx, dtype=float))


class Held(Strategy):
    """Position fixe (`side` : 1 acheteur, -1 vendeur) avec un stop, jusqu'au premier stop."""

    name = "held"
    defaults = {"stop": 95.0, "side": 1}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.copy()

    def decide(self, row, ctx):
        if ctx.stopped_out or ctx.memory.get("done"):
            ctx.memory["done"] = True
            return Signal(0.0, None, "fini")
        return Signal(float(self.params["side"]), self.params["stop"], "position")


class Scripted(Strategy):
    """Expositions données à l'avance, une par décision (la dernière est ensuite gardée)."""

    name = "scripted"
    defaults = {"targets": (1.0,), "allow_short": False}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.copy()

    def decide(self, row, ctx):
        if ctx.position < 0 and not self.allows_short:
            raise AssertionError("position courte présentée à une stratégie acheteuse seulement")
        k = ctx.memory.get("k", 0)
        ctx.memory["k"] = k + 1
        targets = self.params["targets"]
        return Signal(targets[min(k, len(targets) - 1)], None, f"décision {k + 1}")


# --------------------------------------------------------------------------- #
# Forex : bougies construites à partir d'un seul cours par jour
# --------------------------------------------------------------------------- #

def test_close_only_series_are_recognised_from_their_prices(tmp_path):
    fx = fixings([100, 101, 99, 98, 102, 97])
    assert is_close_only(fx)
    assert is_close_only(fx.iloc[2:])  # historique coupé (option `start` du labo)
    # Reconnue aux prix, pas à une étiquette : l'aller-retour en CSV n'y change rien.
    save_csv(fx, tmp_path / "fx.csv")
    assert is_close_only(load_csv(tmp_path / "fx.csv"))
    # De vraies bougies ont des plus haut et plus bas atteints en séance.
    assert not is_close_only(make_candles(300))
    real = fx.copy()
    real.iloc[3, real.columns.get_loc("high")] = real["high"].iloc[3] * 1.01
    assert not is_close_only(real)
    assert not is_close_only(fx.iloc[:2])  # trop court pour en juger


def test_close_only_long_stop_is_filled_at_the_fixing_beyond_it():
    # Fixings 100, 100, 100 puis 80 : le stop à 95 est franchi, mais le seul
    # cours observé après le franchissement est 80 (l'ancien moteur notait 95).
    fx = fixings([100, 100, 100, 80, 80])
    limits = RiskLimits(min_order_value=1)
    res = run_backtest(fx, Held(stop=95.0), NO_COSTS, limits, starting_cash=1000)
    stops = res.trades[res.trades.reason == "stop déclenché"]
    assert len(stops) == 1 and stops["price"].iloc[0] == pytest.approx(80)
    assert res.equity.iloc[-1] == pytest.approx(800)
    # Forcé en vraies bougies, la règle habituelle s'applique : au prix du stop.
    res = run_backtest(fx, Held(stop=95.0), NO_COSTS, limits, starting_cash=1000, close_only=False)
    assert res.trades[res.trades.reason == "stop déclenché"]["price"].iloc[0] == pytest.approx(95)


def test_close_only_short_stop_is_filled_at_the_fixing_beyond_it():
    fx = fixings([100, 100, 100, 120, 120])
    res = run_backtest(fx, Held(stop=105.0, side=-1), NO_COSTS, RiskLimits(min_order_value=1), starting_cash=1000)
    stops = res.trades[res.trades.reason == "stop déclenché"]
    assert len(stops) == 1 and stops["side"].iloc[0] == "buy"
    assert stops["price"].iloc[0] == pytest.approx(120)
    assert res.equity.iloc[-1] == pytest.approx(800)


def test_close_only_stop_triggers_only_when_a_fixing_crosses_it():
    # Un fixing au-dessus du stop ne le déclenche pas ; le suivant, sous le
    # stop, le déclenche, et la sortie se fait à ce fixing (pas au stop).
    fx = fixings([100, 100, 100, 96, 94.5, 94])
    res = run_backtest(fx, Held(stop=95.0), NO_COSTS, RiskLimits(min_order_value=1), starting_cash=1000)
    stops = res.trades[res.trades.reason == "stop déclenché"]
    assert stops["time"].tolist() == [fx.index[4]]
    assert stops["price"].iloc[0] == pytest.approx(94.5)


# --------------------------------------------------------------------------- #
# Ratio de Sortino
# --------------------------------------------------------------------------- #

def test_sortino_uses_downside_deviation_over_all_periods():
    # Stratégie souvent en liquidités : beaucoup de jours à zéro.
    pattern = [0.02, 0.0, 0.0, -0.01, 0.0, 0.0, 0.0, 0.03, 0.0, -0.03, 0.0, 0.0]
    r = np.array(pattern * 100)
    idx = pd.date_range("2018-01-01", periods=len(r) + 1, freq="1D", tz="UTC")
    eq = pd.Series(10_000 * np.cumprod(np.r_[1.0, 1 + r]), index=idx)
    rets = eq.pct_change().dropna()
    ppy = infer_periods_per_year(idx, "1d")
    expected = rets.mean() / math.sqrt((np.minimum(rets, 0.0) ** 2).mean()) * math.sqrt(ppy)
    stats = summarize(eq, "1d")
    assert stats["sortino"] == pytest.approx(expected, rel=1e-9)
    # Moyenne positive : l'écart à la baisse est sous l'écart type.
    assert stats["sortino"] >= stats["sharpe"] > 0
    # Aucune perte : pas de division par zéro.
    flat = pd.Series(10_000 * np.cumprod(np.r_[1.0, np.full(50, 1.001)]),
                     index=pd.date_range("2018-01-01", periods=51, freq="1D", tz="UTC"))
    assert summarize(flat, "1d")["sortino"] == 0.0


# --------------------------------------------------------------------------- #
# Walk-forward : premier jour, compte unique, frais aux changements de réglages
# --------------------------------------------------------------------------- #

def _bar(df, day) -> int:
    return df.index.get_loc(pd.Timestamp(day, tz="UTC"))


def test_walkforward_windows_count_their_first_day():
    """Achat-conservation sans frais : la stratégie EST la référence, fenêtre par fenêtre."""
    df = make_candles(700, seed=21)
    wf = walk_forward(df, "buy_hold", "1d", {"exposure": [1.0]}, 200, 100, NO_COSTS, RiskLimits())
    w = wf.windows
    assert len(w) >= 3
    assert np.allclose(w["test_return"], w["buy_hold_return"], rtol=0, atol=1e-12)
    assert np.allclose(w["test_return"], w["fixed_return"], rtol=0, atol=1e-12)
    # Les trois courbes partent du capital initial à la clôture qui précède le
    # test : le premier jour est compté.
    first = _bar(df, w["test_start"].iloc[0])
    for curve in (wf.oos_equity, wf.fixed_equity, wf.benchmark_equity):
        assert curve.index[0] == df.index[first - 1] and curve.iloc[0] == pytest.approx(10_000)
        assert curve.index[-1] == pd.Timestamp(w["test_end"].iloc[-1], tz="UTC")
    total = wf.oos_equity.iloc[-1] / wf.oos_equity.iloc[0] - 1
    assert total == pytest.approx(float(np.prod(1 + w["test_return"]) - 1), rel=1e-12)


def test_walkforward_is_one_account_that_pays_for_changing_parameters():
    # Hausse (1er apprentissage : tout investi), forte baisse (2e : 30 %), puis
    # cours plat : passer de 100 % à 30 % se fait, et se paie, à l'ouverture
    # de la 2e période de test. Avant, chaque période repartait d'une position
    # constituée gratuitement pendant sa chauffe.
    steps = np.r_[0.0, np.full(61, 0.01), np.full(30, -0.02), np.zeros(38)]
    close = 100 * np.cumprod(1 + steps)
    open_ = np.r_[close[0], close[:-1]]
    idx = pd.date_range("2022-01-01", periods=len(close), freq="1D", tz="UTC")
    df = pd.DataFrame({"open": open_, "high": np.maximum(open_, close) * 1.001,
                       "low": np.minimum(open_, close) * 0.999, "close": close, "volume": 1.0}, index=idx)
    costs = Costs(fee_rate=0.001, slippage=0.0005)
    wf = walk_forward(df, "buy_hold", "1d", {"exposure": [0.3, 1.0]}, 60, 30, costs, RiskLimits(),
                      objective="cagr")
    w = wf.windows
    assert w["exposure"].tolist() == [1.0, 0.3]
    switch = _bar(df, w["test_start"].iloc[1])
    before, after = wf.oos_equity.loc[df.index[switch - 1]], wf.oos_equity.loc[df.index[switch]]
    # Cours inchangé ce jour-là : seule la vente de 70 % du capital (frais et
    # glissement) fait baisser le capital.
    assert before - after == pytest.approx(0.7 * before * (1 - (1 - 0.0005) * (1 - 0.001)), rel=1e-6)
    # Et c'est compté dans la période de test où cela arrive.
    assert w["test_return"].iloc[1] == pytest.approx(wf.oos_equity.iloc[-1] / before - 1, rel=1e-12)
    assert w["test_return"].iloc[1] < 0


def test_walkforward_with_one_parameter_set_is_a_single_continuous_run():
    """Mêmes réglages dans toutes les fenêtres : rien ne se passe aux frontières
    (ni nouvelle entrée gratuite, ni mémoire remise à zéro)."""
    df = make_candles(900, seed=13)
    wf = walk_forward(df, "donchian", "1d", {"entry": [30]}, 250, 120, Costs(), RiskLimits())
    assert len(wf.windows) >= 3
    first = _bar(df, wf.windows["test_start"].iloc[0])
    last = _bar(df, wf.windows["test_end"].iloc[-1])
    plain = run_backtest(df.iloc[:last + 1], build_strategy("donchian", "1d", {"entry": 30}), Costs(), RiskLimits(),
                         start_at=df.index[first - 1])
    pd.testing.assert_series_equal(wf.oos_equity, plain.equity.iloc[first - 1:], check_names=False)


def test_parameter_switch_keeps_one_memory_per_parameter_set_up_to_date():
    df = make_candles(60, seed=2)
    t = df.index
    plan = [(t[10], Scripted(targets=(0.5,))), (t[20], Scripted(targets=(0.9,))),
            (t[30], Scripted(targets=(0.5,)))]  # A, B, puis A de nouveau
    res = run_backtest(df, ParameterSwitch(plan), NO_COSTS, RiskLimits(), keep_signals=True, start_at=t[10])
    targets = [s.target_exposure for s in res.signals]
    assert targets[:10] == [0.5] * 10 and targets[10:20] == [0.9] * 10 and set(targets[20:]) == {0.5}
    # A a suivi le compte à chaque clôture pendant que B avait la main : sa
    # mémoire n'est ni figée (11e décision) ni remise à zéro (1re).
    assert res.signals[20].reason == "décision 21"


def test_walkforward_learns_and_tests_on_the_same_account_size():
    """Avec un plafond d'ordre, le résultat dépend de la taille du compte :
    l'apprentissage simule le même capital que le test. Capital, plafond et
    ordre minimal multipliés par 10 : mêmes choix, courbe multipliée par 10
    (avant, l'apprentissage tournait toujours sur 10 000)."""
    df = make_candles(700, seed=3)
    costs = Costs(fee_rate=0.001, slippage=0.0005)
    grid = {"entry": [10, 30, 60], "exit": [10, 30]}
    small = walk_forward(df, "donchian", "1d", grid, 200, 100, costs,
                         RiskLimits(min_order_value=10, max_order_value=300), starting_cash=1_000)
    big = walk_forward(df, "donchian", "1d", grid, 200, 100, costs,
                       RiskLimits(min_order_value=100, max_order_value=3_000), starting_cash=10_000)
    pd.testing.assert_frame_equal(small.windows[["entry", "exit"]], big.windows[["entry", "exit"]])
    np.testing.assert_allclose(small.oos_equity * 10, big.oos_equity, rtol=1e-9)


def test_parameter_switch_long_only_set_covers_a_short_it_cannot_manage():
    df = make_candles(40, seed=3)
    t = df.index
    plan = [(t[5], Scripted(targets=(-1.0,), allow_short=True)), (t[20], Scripted(targets=(0.5,)))]
    res = run_backtest(df, ParameterSwitch(plan), NO_COSTS, RiskLimits(), start_at=t[5])
    assert res.exposure.iloc[20] < -0.5 and res.exposure.iloc[-1] > 0.3
    flip = res.trades[res.trades.time == t[21]]
    assert flip["side"].tolist() == ["buy", "buy"]  # rachat de la vente à découvert, puis achat


# --------------------------------------------------------------------------- #
# Balayage : même période pour toutes les combinaisons
# --------------------------------------------------------------------------- #

def test_sweep_measures_every_combination_over_the_same_period():
    df = make_candles(900, seed=8)
    table = sweep(df, "donchian", "1d", {"entry": [10, 120]}, Costs(), RiskLimits())
    assert table["years"].nunique() == 1
    # La plus longue chauffe fixe le départ ; son résultat ne change pas.
    slow = run_backtest(df, build_strategy("donchian", "1d", {"entry": 120}), Costs(), RiskLimits())
    assert table.loc[table.entry == 120, "sharpe"].iloc[0] == pytest.approx(
        summarize(slow.active_equity, "1d")["sharpe"], rel=1e-12)
    # La chauffe courte part en liquidités à la même date et y paie ses entrées.
    t0 = slow.active_equity.index[0]
    fast = run_backtest(df, build_strategy("donchian", "1d", {"entry": 10}), Costs(), RiskLimits(), start_at=t0)
    row = table.loc[table.entry == 10].iloc[0]
    expected = summarize(fast.active_equity, "1d", fast.trades, fast.exposure)
    assert row["sharpe"] == pytest.approx(expected["sharpe"], rel=1e-12)
    assert row["round_trips"] == expected["round_trips"]


# --------------------------------------------------------------------------- #
# Grille de paramètres complétée par les paramètres de base
# --------------------------------------------------------------------------- #

def test_param_grid_checks_each_combination_with_the_base_parameters():
    assert param_grid({"fast": [20, 150, 200]}, "trend", {"slow": 300}) == [{"fast": 20}, {"fast": 150}, {"fast": 200}]
    assert param_grid({"fast": [20, 50, 80]}, "trend", {"slow": 60}) == [{"fast": 20}, {"fast": 50}]
    assert param_grid({"fast": [20, 150]}, "trend") == [{"fast": 20}]  # défauts : slow=100
    with pytest.raises(ValueError, match="inconnue"):
        param_grid({"fast": [20]}, "inexistante")


def test_sweep_and_walkforward_skip_combinations_invalid_with_the_base_parameters():
    df = make_candles(1200, seed=4)
    table = sweep(df, "trend", "1d", {"fast": [20, 150, 200]}, base_params={"slow": 300})
    assert sorted(table["fast"]) == [20, 150, 200]  # valides avec slow=300, pas avec le défaut 100
    table = sweep(df, "trend", "1d", {"fast": [20, 50, 80]}, base_params={"slow": 60})
    assert sorted(table["fast"]) == [20, 50]  # fast=80 sauté, sans arrêter le balayage
    wf = walk_forward(df, "trend", "1d", {"fast": [20, 50, 80]}, 400, 200, base_params={"slow": 60})
    assert len(wf.windows) and set(wf.windows["fast"]) <= {20, 50}
    with pytest.raises(ValueError, match="Grille"):
        sweep(df, "trend", "1d", {"fast": [80, 90]}, base_params={"slow": 60})


def test_grid_errors_name_the_unknown_parameter_or_the_reason():
    """Une faute de frappe (grille ou réglages de base) n'est pas une
    combinaison à sauter : l'erreur la nomme, comme avant la vérification des
    combinaisons ; une grille sans combinaison valide dit pourquoi."""
    with pytest.raises(ValueError, match=r"inconnu.*entyr"):
        param_grid({"exit": [10, 20]}, "donchian", {"entyr": 30})
    with pytest.raises(ValueError, match=r"inconnu.*exti"):
        param_grid({"exti": [10, 20]}, "donchian")
    df = make_candles(400, seed=4)
    with pytest.raises(ValueError, match=r"inconnu.*entyr"):
        sweep(df, "donchian", "1d", {"exit": [10, 20]}, base_params={"entyr": 30})
    with pytest.raises(ValueError, match=r"inconnu.*entyr"):
        walk_forward(df, "donchian", "1d", {"exit": [10, 20]}, 100, 50, base_params={"entyr": 30})
    with pytest.raises(ValueError, match=r"Grille.*au moins 2"):
        walk_forward(df, "donchian", "1d", {"exit": [10, 20]}, 100, 50, base_params={"entry": 1})
    with pytest.raises(ValueError, match=r"Grille.*fast < slow"):
        sweep(df, "trend", "1d", {"fast": [80, 90]}, base_params={"slow": 60})


def test_walkforward_explains_invalid_fixed_parameters_before_computing():
    """La référence à paramètres fixes, ce sont les réglages de base seuls :
    invalides avec le défaut d'une clé de la grille, l'erreur le dit d'emblée
    (et non « Il faut 1 < fast < slow » après tout l'apprentissage)."""
    df = make_candles(1200, seed=4)
    with pytest.raises(ValueError, match=r"référence à paramètres fixes.*fast < slow"):
        walk_forward(df, "trend", "1d", {"slow": [200, 300]}, 400, 200, base_params={"fast": 150})
    wf = walk_forward(df, "trend", "1d", {"slow": [200, 300]}, 400, 200, base_params={"fast": 150, "slow": 200})
    assert len(wf.windows) and set(wf.windows["slow"]) <= {200, 300}


def test_walkforward_and_grids_refuse_degenerate_settings_clearly(monkeypatch):
    df = make_candles(400, seed=4)
    with pytest.raises(ValueError, match="trop courtes"):
        walk_forward(df, "donchian", "1d", {"exit": [10, 20]}, 1, 50)
    with pytest.raises(ValueError, match="Objectif inconnu"):
        walk_forward(df, "donchian", "1d", {"exit": [10, 20]}, 100, 50, objective="sharp")
    # Une valeur du mauvais type est une erreur, pas une combinaison à sauter.
    with pytest.raises(ValueError, match="grille entry doit être un nombre"):
        param_grid({"entry": ["abc", 20]}, "donchian")
    with pytest.raises(ValueError, match="réglage exit doit être un nombre"):
        param_grid({"entry": [20]}, "donchian", {"exit": "vingt"})
    assert param_grid({"entry": [20.0]}, "donchian") == [{"entry": 20}]
    # Aucune mesure possible sur une fenêtre d'apprentissage : message clair.
    import tradebot.walkforward as wfmod
    monkeypatch.setattr(wfmod, "summarize", lambda *a, **k: {})
    with pytest.raises(ValueError, match="aucun jeu de paramètres n'a de sharpe mesurable"):
        walk_forward(df, "donchian", "1d", {"exit": [10, 20]}, 100, 50)


# --------------------------------------------------------------------------- #
# Plafond d'ordre (max_order_value), comme le bot réel
# --------------------------------------------------------------------------- #

def test_backtest_caps_buys_like_the_real_bot():
    idx = pd.date_range("2024-01-01", periods=10, freq="1D", tz="UTC")
    df = pd.DataFrame({"open": 100.0, "high": 101.0, "low": 99.0, "close": 100.0, "volume": 1.0}, index=idx)
    limits = RiskLimits(min_order_value=1, max_order_value=300)
    res = run_backtest(df, build_strategy("buy_hold"), NO_COSTS, limits, starting_cash=1000)
    # 30 %, 60 %, 90 %, puis l'écart restant (10 %) est sous le seuil de 20 %.
    assert res.trades["value"].tolist() == pytest.approx([300, 300, 300])
    assert res.exposure.iloc[-1] == pytest.approx(0.9)
    # Le rachat d'une vente à découvert n'est pas plafonné ; l'achat qui suit l'est.
    flip = run_backtest(df, Scripted(targets=(-1.0, 1.0), allow_short=True), NO_COSTS, limits, starting_cash=1000)
    buys = flip.trades[flip.trades.side == "buy"]
    assert buys["time"].iloc[0] == buys["time"].iloc[1] == idx[2]
    assert buys["qty"].iloc[0] == pytest.approx(10) and buys["value"].iloc[1] == pytest.approx(300)


def test_capped_backtest_tracks_the_real_bot_on_the_virtual_exchange(tmp_path):
    """Le vrai bot (Trader + LiveBroker) sur la plateforme virtuelle, avec un
    plafond d'ordre qui l'oblige à entrer en plusieurs fois : le backtest
    passe les mêmes ordres."""
    from tradebot.virtual import simulate

    candles = make_candles(400, seed=5)
    costs = Costs(fee_rate=0.001, slippage=0.0005)
    limits = RiskLimits(max_drawdown_halt=1.0, min_order_value=10.0, max_order_value=3000.0)
    sim = simulate(candles, "donchian", {}, costs, limits, tmp_path / "sim", capital=10_000.0)
    bt = run_backtest(candles, build_strategy("donchian", "1d"), costs, limits, starting_cash=10_000.0)
    expected = bt.trades[bt.trades.time <= candles.index[-2]]
    buys = expected[expected.side == "buy"]
    assert buys["value"].max() <= 3000 and (buys["reason"] == "maintien").any()  # entrées en plusieurs fois
    assert sim.halted is None
    assert sim.journal["side"].tolist() == expected["side"].tolist()
    assert sim.journal["reason"].tolist() == expected["reason"].tolist()
    assert sim.equity.iloc[-1] == pytest.approx(bt.equity.iloc[-2], rel=0.01)
