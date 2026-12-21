"""Étude des ordres limites (frais « maker ») dans le backtest : modèle
d'exécution, bilan des ordres, ligne de commande. Le bot réel, lui, reste au
marché."""

from __future__ import annotations

import html
import logging
import math
from typing import Mapping

import numpy as np
import pandas as pd
import pytest

from tradebot import cli
from tradebot.backtest import Costs, limit_order_summary, run_backtest
from tradebot.data import save_csv
from tradebot.risk import RiskLimits
from tradebot.strategies import build_strategy
from tradebot.strategies.base import Context, Signal, Strategy

from conftest import make_candles

COSTS = Costs(fee_rate=0.008, slippage=0.0005)
LIMIT = {"entry_orders": "limit", "maker_fee": 0.004, "limit_margin": 0.0005}


class Script(Strategy):
    """Expositions et stops décidés d'avance, une valeur par clôture (la
    dernière se répète)."""

    name = "script"
    defaults = {"targets": (1.0,), "stops": (None,)}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df):
        return df.copy()

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        k = ctx.memory.get("k", 0)
        ctx.memory["k"] = k + 1
        targets, stops = self.params["targets"], self.params["stops"]
        return Signal(targets[min(k, len(targets) - 1)], stops[min(k, len(stops) - 1)], f"décision {k}")


def frame(rows):
    idx = pd.date_range("2024-01-01", periods=len(rows), freq="1D", tz="UTC")
    return pd.DataFrame(rows, columns=["open", "high", "low", "close"], index=idx).assign(volume=1.0)


def run(rows, targets, stops=(None,), costs=COSTS, **kw):
    options = {**LIMIT, **kw}
    return run_backtest(frame(rows), Script(targets=tuple(targets), stops=tuple(stops)), costs,
                        RiskLimits(), starting_cash=1000, **options)


# --------------------------------------------------------------------------- #
# Exécution
# --------------------------------------------------------------------------- #

def test_limit_buy_fills_at_the_decision_close_with_maker_fee_and_no_slippage():
    res = run([
        (100, 101, 99, 100),      # décision : achat
        (100, 103, 99.9, 102),    # plus bas 99,9 <= 100 x (1 - 0,0005) : exécuté à 100
        (102, 104, 101, 103),
    ], targets=[1.0], stops=[50.0])
    buy = res.trades.iloc[0]
    qty = 1000 / (100 * 1.004)
    assert len(res.trades) == 1
    assert buy["price"] == pytest.approx(100)
    assert buy["qty"] == pytest.approx(qty)
    assert buy["fee"] == pytest.approx(qty * 100 * 0.004)
    assert buy["reason"] == "décision 0 (ordre limite)"
    order = res.limit_orders.iloc[0]
    assert (order["outcome"], order["kind"], order["candles"]) == ("maker", "entry", 1)
    assert order["limit"] == pytest.approx(100)
    assert order["market"] == pytest.approx(100 * 1.0005)  # l'ordre au marché, à l'ouverture
    assert res.equity.iloc[-1] == pytest.approx(qty * 103)


def test_unfilled_limit_is_placed_again_at_the_next_close():
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.96, 102),   # 99,96 > 99,95 : pas exécuté
        (102, 104, 101.9, 103),   # nouvel ordre à 102 : 101,9 <= 101,949, exécuté
        (103, 104, 102, 103),
    ], targets=[1.0], stops=[50.0])
    assert len(res.trades) == 1
    assert res.trades["time"].iloc[0] == res.equity.index[2]
    assert res.trades["price"].iloc[0] == pytest.approx(102)
    assert res.equity.iloc[1] == pytest.approx(1000)  # rien ne s'est passé à la bougie 1
    order = res.limit_orders.iloc[0]
    assert len(res.limit_orders) == 1  # un seul ordre voulu, posé deux fois
    assert (order["outcome"], order["candles"]) == ("maker", 2)
    assert order["limit"] == pytest.approx(100) and order["price"] == pytest.approx(102)
    s = limit_order_summary(res.limit_orders)
    assert s["avg_candles"] == 2 and s["first_candle_share"] == 0
    # Payé 102 au lieu de 100 x 1,0005 à la première ouverture.
    assert s["price_gap"] == pytest.approx(102 / 100.05 - 1)


def test_order_missed_when_the_strategy_no_longer_asks_for_it():
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.96, 102),   # pas exécuté
        (102, 104, 95, 96),       # la stratégie ne veut plus acheter : rien
        (96, 97, 95, 96),
    ], targets=[1.0, 0.0])
    assert res.trades.empty
    assert list(res.limit_orders["outcome"]) == ["missed"]
    s = limit_order_summary(res.limit_orders)
    assert (s["wanted"], s["maker"], s["missed"], s["entries"], s["missed_entries"]) == (1, 0, 1, 1, 1)
    assert s["maker_share"] == 0 and math.isnan(s["avg_candles"])
    # Rien d'exécuté : ni attente moyenne ni écart de prix (pas de « nan »).
    lines = cli.limit_order_lines(s)
    assert lines[0] == "Ordres limites : 1 ordre voulu (entrées, ajustements, sorties hors stop)"
    assert lines[1] == "  exécutés en ordre limite : 0 (0%), dont 0% des ordres voulus dès la première bougie"
    assert not any("nan" in line for line in lines) and not any("prix obtenu" in line for line in lines)


@pytest.mark.parametrize("margin,low,filled", [
    (0.0005, 99.95, True),    # pile la marge : exécuté
    (0.0005, 99.96, False),
    (0.0, 100.0, True),       # marge nulle : il suffit de toucher la limite
    (0.0, 100.01, False),
    (0.002, 99.9, False),     # marge de 0,2 % : il faut descendre à 99,8
    (0.002, 99.8, True),
])
def test_fill_needs_the_candle_to_trade_through_the_margin(margin, low, filled):
    res = run([(100, 101, 99, 100), (100, 103, low, 102), (102, 103, 101, 102)], targets=[1.0, 0.0],
              limit_margin=margin)
    assert int((res.trades["side"] == "buy").sum()) == filled
    assert res.limit_orders["outcome"].iloc[0] == ("maker" if filled else "missed")


def test_limit_sell_fills_on_the_high_and_stop_exits_stay_market_orders():
    rows = [
        (100, 101, 99, 100),
        (100, 103, 99.9, 102),    # achat à 100
        (102, 104, 101, 103),     # décision : sortie
        (103, 103.04, 102, 103),  # 103,04 < 103 x 1,0005 : vente pas exécutée
        (103, 105, 102, 104),     # nouvel ordre à 103 : exécuté à 103
    ]
    res = run(rows, targets=[1.0, 1.0, 0.0], stops=[50.0, 50.0, None])
    qty = 1000 / (100 * 1.004)
    sell = res.trades.iloc[-1]
    assert list(res.trades["side"]) == ["buy", "sell"]
    assert sell["price"] == pytest.approx(103) and sell["fee"] == pytest.approx(qty * 103 * 0.004)
    assert list(res.limit_orders["kind"]) == ["entry", "exit"]
    assert res.limit_orders["candles"].tolist() == [1, 2]

    stop = run([(100, 101, 99, 100), (100, 103, 99.9, 102), (102, 103, 88, 92), (92, 93, 91, 92)],
               targets=[1.0, 1.0, 0.0], stops=[90.0])
    sell = stop.trades.iloc[-1]
    assert sell["reason"] == "stop déclenché"
    assert sell["price"] == pytest.approx(90 * 0.9995)  # glissement
    assert sell["fee"] == pytest.approx(qty * 90 * 0.9995 * 0.008)  # frais « taker »
    assert list(stop.limit_orders["outcome"]) == ["maker"]  # le stop n'est pas un ordre limite


def test_stop_is_assumed_to_pass_before_a_limit_sell_in_the_same_candle():
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.9, 102),    # achat à 100 ; décision : réduire à 50 %
        (102, 106, 85, 88),       # la vente limite à 102 serait touchée, mais le stop à 90 aussi
        (88, 89, 87, 88),
    ], targets=[1.0, 0.5, 0.0], stops=[90.0])
    assert list(res.trades["reason"]) == ["décision 0 (ordre limite)", "stop déclenché"]
    assert res.trades["qty"].iloc[1] == pytest.approx(res.trades["qty"].iloc[0])  # tout au stop
    assert list(res.limit_orders["outcome"]) == ["maker", "stopped"]


def test_stop_in_place_protects_a_waiting_limit_exit():
    """Une stratégie qui sort sans donner de stop (ex. trend) : tant que la
    vente limite n'est pas exécutée, le stop déjà posé reste en place."""
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.9, 102),    # achat à 100 ; décision : sortie, sans stop
        (102, 102.02, 85, 88),    # vente limite à 102 pas touchée ; le stop à 90 l'est
        (88, 89, 87, 88),
    ], targets=[1.0, 0.0], stops=[90.0, None])
    assert list(res.trades["reason"]) == ["décision 0 (ordre limite)", "stop déclenché"]
    assert res.trades["price"].iloc[1] == pytest.approx(90 * 0.9995)
    assert list(res.limit_orders["outcome"]) == ["maker", "stopped"]


def test_short_cover_limit_also_yields_to_the_stop():
    res = run([
        (100, 101, 99, 100),      # décision : vente à découvert
        (100, 100.1, 99, 99.5),   # 100,1 >= 100,05 : vendu à 100
        (99.5, 112, 99.4, 105),   # rachat limite touché, mais le stop à 110 aussi
        (105, 106, 104, 105),
    ], targets=[-1.0, 0.0], stops=[110.0])
    assert list(res.trades["side"]) == ["sell", "buy"]
    assert res.trades["price"].iloc[0] == pytest.approx(100)
    assert res.trades["price"].iloc[1] == pytest.approx(110 * 1.0005)
    assert list(res.limit_orders["outcome"]) == ["maker", "stopped"]


def test_waiting_reversal_keeps_the_stop_of_the_position_held():
    """Retournement acheteur -> vendeur par ordre limite : tant qu'il n'est
    pas exécuté, la position acheteuse garde son stop (90) ; le stop de la
    position courte visée (110, au-dessus du cours) ne s'applique qu'une fois
    le retournement fait."""
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.9, 102),      # achat à 100 ; décision : vendeur, stop 110
        (102, 102.02, 101, 101.5),  # vente limite à 102 pas touchée, stop 90 non plus : rien
        (101.5, 102, 100, 101),     # vente limite à 101,5 touchée : retournement aux frais « maker »
        (101, 111, 100, 109),       # le stop 110 de la position courte est touché
    ], targets=[1.0, -1.0], stops=[90.0, 110.0])
    assert list(res.trades["reason"]) == ["décision 0 (ordre limite)", "décision 2 (ordre limite)",
                                          "décision 2 (ordre limite)", "stop déclenché"]
    assert list(res.trades["side"]) == ["buy", "sell", "sell", "buy"]
    assert res.trades["price"].iloc[1] == pytest.approx(101.5) and res.trades["price"].iloc[2] == pytest.approx(101.5)
    assert res.trades["fee"].iloc[1] == pytest.approx(res.trades["value"].iloc[1] * 0.004)
    assert res.trades["price"].iloc[3] == pytest.approx(110 * 1.0005)
    assert res.exposure.iloc[2] > 0  # toujours acheteur après la bougie 2
    assert list(res.limit_orders["outcome"]) == ["maker", "maker"]
    assert res.limit_orders["candles"].tolist() == [1, 2]


def test_limit_price_is_the_decision_close_even_when_the_next_open_gaps():
    """L'ordre est posé au cours de clôture de la décision, pas à l'ouverture
    suivante : un trou à la baisse l'exécute à sa limite (sans amélioration
    de prix, hypothèse prudente), un trou à la hausse le laisse sans
    exécution là où un ordre au marché aurait acheté."""
    down = run([(100, 101, 99, 100), (98, 99, 97.5, 98.5), (98.5, 99, 98, 98.5)], targets=[1.0], stops=[50.0])
    assert list(down.trades["price"]) == [pytest.approx(100)]
    up = run([(100, 101, 99, 100), (103, 105, 102, 104), (104, 105, 103, 104)], targets=[1.0, 0.0])
    assert up.trades.empty
    assert list(up.limit_orders["outcome"]) == ["missed"]
    assert up.limit_orders["market"].iloc[0] == pytest.approx(103 * 1.0005)


def test_unfilled_market_variant_drops_the_order_once_the_stop_fires():
    res = run([
        (100, 101, 99, 100),
        (100, 101, 99.9, 100),      # achat de la moitié à 100 ; décision : tout investir, stop 99,97
        (100, 100.5, 99.96, 100.2), # achat limite pas touché (99,96 > 99,95), mais le stop 99,97 l'est
        (100.2, 101, 100, 100.5),   # pas de rattrapage au marché : le stop a tout vendu
        (100.5, 101, 100, 100.5),
    ], targets=[0.5, 1.0, 0.0], stops=[50.0, 99.97, None], unfilled="market")
    assert list(res.trades["reason"]) == ["décision 0 (ordre limite)", "stop déclenché"]
    assert list(res.limit_orders["outcome"]) == ["maker", "stopped"]


def test_unfilled_market_variant_buys_at_the_next_open():
    res = run([
        (100, 101, 99, 100),      # décision : achat, stop 80
        (100, 103, 99.96, 102),   # pas exécuté ; la stratégie ne demande plus rien
        (102, 104, 101, 103),     # au marché à l'ouverture : 102 x 1,0005, frais 0,80 %
        (103, 104, 79, 80),       # le stop de l'ordre manqué protège la position
    ], targets=[1.0, 0.0, 1.0], stops=[80.0, None, 80.0], unfilled="market")
    buy = res.trades.iloc[0]
    price = 102 * 1.0005
    qty = 1000 / (price * 1.008)
    assert buy["reason"] == "décision 0 (au marché, ordre limite non exécuté)"
    assert buy["price"] == pytest.approx(price) and buy["qty"] == pytest.approx(qty)
    assert buy["fee"] == pytest.approx(qty * price * 0.008)
    assert res.trades["reason"].iloc[1] == "stop déclenché"
    order = res.limit_orders.iloc[0]
    assert (order["outcome"], order["candles"]) == ("market", 2)
    s = limit_order_summary(res.limit_orders)
    assert (s["market"], s["maker"], s["maker_share"]) == (1, 0, 0)


def test_unfilled_market_variant_gives_up_after_a_stop():
    res = run([
        (100, 101, 99, 100),
        (100, 103, 99.9, 102),    # achat à 100 ; décision : réduire à 50 %
        (102, 102.02, 85, 88),    # vente limite pas touchée, stop à 90 déclenché
        (88, 95, 87, 94),         # aucun rattrapage au marché après le stop
        (94, 95, 93, 94),
    ], targets=[1.0, 0.5, 0.0], stops=[90.0], unfilled="market")
    assert list(res.trades["reason"]) == ["décision 0 (ordre limite)", "stop déclenché"]
    assert list(res.limit_orders["outcome"]) == ["maker", "stopped"]


def test_order_still_waiting_at_the_end_is_not_counted_as_wanted():
    res = run([(100, 101, 99, 100), (100, 103, 99.96, 102), (102, 104, 101.99, 103)], targets=[1.0])
    assert res.trades.empty
    assert list(res.limit_orders["outcome"]) == ["open"] and res.limit_orders["candles"].iloc[0] == 2
    s = limit_order_summary(res.limit_orders)
    assert (s["wanted"], s["open"]) == (0, 1) and math.isnan(s["maker_share"])
    assert cli.limit_order_lines(s) == ["Ordres limites : 0 ordre voulu (entrées, ajustements, sorties hors stop)",
                                        "  encore en attente à la fin des données : 1"]


# --------------------------------------------------------------------------- #
# Ordres au marché inchangés, réglages vérifiés
# --------------------------------------------------------------------------- #

def test_market_orders_remain_the_default_and_ignore_limit_settings(candles):
    strat = lambda: build_strategy("donchian", "1d")
    base = run_backtest(candles, strat(), COSTS)
    other = run_backtest(candles, strat(), COSTS, entry_orders="market", maker_fee=0.0, limit_margin=0.01,
                         unfilled="market")
    assert base.limit_orders is None and other.limit_orders is None
    pd.testing.assert_series_equal(base.equity, other.equity)
    pd.testing.assert_frame_equal(base.trades, other.trades)


@pytest.mark.parametrize("kwargs,message", [
    ({"entry_orders": "limite"}, "entry_orders"),
    ({"unfilled": "cancel"}, "unfilled"),
    ({"maker_fee": -0.001}, "maker_fee"),
    ({"maker_fee": 0.4}, "maker_fee"),
    ({"limit_margin": 0.05}, "limit_margin"),
])
def test_order_settings_are_checked(candles, kwargs, message):
    with pytest.raises(ValueError, match=message):
        run_backtest(candles, build_strategy("donchian", "1d"), COSTS, **kwargs)


STRATEGIES = [("donchian", {}), ("donchian", {"allow_short": True}), ("tsmom", {"lookback": 120}),
              ("sma_filter", {"monthly": False}), ("rsi2", {}), ("trend", {})]


@pytest.mark.parametrize("unfilled", ["wait", "market"])
@pytest.mark.parametrize("name,params", STRATEGIES)
def test_limit_orders_keep_the_accounts_consistent_and_never_look_ahead(name, params, unfilled):
    df = make_candles(700, seed=3)
    options = {**LIMIT, "unfilled": unfilled}
    base = run_backtest(df, build_strategy(name, "1d", params), COSTS, **options)
    # Rejouer les ordres redonne le capital final.
    cash, qty = 10_000.0, 0.0
    for t in base.trades.itertuples():
        sign = 1 if t.side == "buy" else -1
        cash -= sign * t.value + t.fee
        qty += sign * t.qty
    assert cash + qty * df["close"].iloc[-1] == pytest.approx(base.equity.iloc[-1], rel=1e-9)
    assert len(base.limit_orders) > 0
    assert base.limit_orders["outcome"].isin(["maker", "market", "missed", "stopped", "open"]).all()
    # Bouleverser les prix à partir de la bougie k ne change rien avant k.
    for k in (250, 450):
        altered = df.copy()
        noise = np.exp(np.random.default_rng(k).normal(0, 0.2, len(df) - k))
        altered.iloc[k:, :4] = altered.iloc[k:, :4].mul(noise, axis=0)
        altered["high"] = altered[["open", "high", "low", "close"]].max(axis=1)
        altered["low"] = altered[["open", "high", "low", "close"]].min(axis=1)
        other = run_backtest(altered, build_strategy(name, "1d", params), COSTS, **options)
        pd.testing.assert_series_equal(base.equity.iloc[:k], other.equity.iloc[:k])
        t = df.index[k]
        pd.testing.assert_frame_equal(base.trades[base.trades.time < t].reset_index(drop=True),
                                      other.trades[other.trades.time < t].reset_index(drop=True))


def test_limit_orders_save_fees_on_a_trending_series():
    """Sur une série où chaque bougie traverse son ouverture, tous les
    ordres limites passent : mêmes ordres, frais « maker » sur les entrées."""
    df = make_candles(900, seed=7)
    market = run_backtest(df, build_strategy("donchian", "1d"), COSTS)
    limit = run_backtest(df, build_strategy("donchian", "1d"), COSTS, **LIMIT)
    assert len(limit.trades) == len(market.trades)
    assert limit.trades["fee"].sum() < market.trades["fee"].sum()
    s = limit_order_summary(limit.limit_orders)
    assert s["maker_share"] == 1.0 and s["missed"] == 0


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

@pytest.fixture
def restore_logging():
    root = logging.getLogger()
    handlers, level = root.handlers[:], root.level
    yield
    for h in root.handlers[:]:
        if h not in handlers:
            root.removeHandler(h)
            h.close()
    for h in handlers:
        if h not in root.handlers:
            root.addHandler(h)
    root.setLevel(level)


@pytest.fixture
def candles_csv(tmp_path):
    path = tmp_path / "btc.csv"
    save_csv(make_candles(700, seed=5), path)
    return path


def test_cli_backtest_with_limit_orders_reports_fills(candles_csv, tmp_path, restore_logging, capsys):
    report = tmp_path / "rapport.html"
    assert cli.main(["backtest", "--data", str(candles_csv), "--entry-orders", "limit", "--maker-fee", "0.004",
                     "--report", str(report)]) == 0
    out = capsys.readouterr().out
    assert "Ordres limites au cours de clôture, valables une bougie : frais 0.40%" in out
    assert "Stops au marché : frais 0.80%, glissement 0.05%" in out
    assert "Ordres limites : " in out and "exécutés en ordre limite : " in out
    assert "au marché après un ordre limite non exécuté" not in out
    page = html.unescape(report.read_text(encoding="utf-8"))
    assert "ordres limites : frais 0,40 %" in page and "Stops au marché" in page
    assert "s'il ne l'est pas, la stratégie redécide à la clôture suivante." in page

    assert cli.main(["backtest", "--data", str(candles_csv), "--entry-orders", "limit", "--unfilled", "market",
                     "--limit-margin", "0.002"]) == 0
    out = capsys.readouterr().out
    assert "passe 0.20% au-delà ; non exécutés : ordre au marché à l'ouverture suivante" in out
    assert "au marché après un ordre limite non exécuté : " in out


def test_cli_market_backtest_is_unchanged(candles_csv, restore_logging, capsys):
    assert cli.main(["backtest", "--data", str(candles_csv)]) == 0
    out = capsys.readouterr().out
    assert "Frais 0.80% par ordre, glissement 0.05%" in out and "Ordres limites" not in out


@pytest.mark.parametrize("extra,message", [
    (["--maker-fee", "0.002"], "ne servent qu'avec --entry-orders limit"),
    (["--entry-orders", "limit", "--maker-fee", "0.4"], "--maker-fee doit être positif ou nul et inférieur à 0.05"),
    (["--entry-orders", "limit", "--limit-margin", "-0.001"], "--limit-margin doit être positif"),
])
def test_cli_refuses_bad_limit_settings(candles_csv, restore_logging, capsys, extra, message):
    assert cli.main(["backtest", "--data", str(candles_csv), *extra]) == 1
    assert message in capsys.readouterr().err
