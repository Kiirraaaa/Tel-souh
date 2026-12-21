"""Test de robustesse sans biais du survivant : choix mécanique de l'univers,
cryptos retirées de la cote, paniers (aucun accès réseau)."""

import io
import json
import re
import zipfile

import numpy as np
import pandas as pd
import pytest

from tradebot import universe as U
from tradebot.backtest import Costs
from tradebot.data import save_csv
from tradebot.lab import Candidate, combine
from tradebot.risk import RiskLimits

from conftest import make_candles


def zipped(rows: list[str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("x.csv", "\n".join(rows))
    return buf.getvalue()


def test_eligible_pairs_exclude_stablecoins_wrapped_and_leveraged_tokens():
    bases = {"BTC", "ETH", "BTCUP", "JUP", "USDC", "WBTC"}
    ex = set(U.DEFAULT_EXCLUDE)
    assert U.eligible("BTCUSDT", "USDT", bases, ex)
    assert U.eligible("JUPUSDT", "USDT", bases, ex)  # « UP » sans crypto « J » : un vrai jeton
    assert not U.eligible("BTCUPUSDT", "USDT", bases, ex)  # jeton à effet de levier
    assert not U.eligible("BULLUSDT", "USDT", bases | {"BULL"}, ex)  # jetons 3x seuls, sur le bitcoin
    assert not U.eligible("BEARUSDT", "USDT", bases | {"BEAR"}, ex)
    assert not U.eligible("USDCUSDT", "USDT", bases, ex)
    assert not U.eligible("WBTCUSDT", "USDT", bases, ex)
    assert not U.eligible("BTCBUSD", "USDT", bases, ex)


def test_month_volume_is_the_quote_volume_column():
    rows = ["1700000000000,1,2,0.5,1.5,10,1700086399999,123.5,7,0,0,0",
            "1700086400000,1,2,0.5,1.5,10,1700172799999,76.5,7,0,0,0"]
    assert U.month_quote_volume(zipped(rows)) == pytest.approx(200.0)


def test_listed_segment_never_splices_a_reused_ticker():
    """Un même ticker repris par une autre crypto après un retrait de la cote
    (LUNA en 2022) : seul le segment coté au départ compte."""
    old = make_candles(100, seed=3, start="2022-01-01")
    new = make_candles(60, seed=4, start="2022-05-31", price=5.0)
    df = pd.concat([old.iloc[:90], new])  # 90 jours, trou de plusieurs semaines, nouvelle crypto
    seg = U.listed_segment(df, pd.Timestamp("2022-02-01", tz="UTC"), max_gap_days=7)
    assert seg.index[-1] == old.index[89] and len(seg) == 90
    later = U.listed_segment(df, pd.Timestamp("2022-06-15", tz="UTC"), max_gap_days=7)
    assert later.index[0] == new.index[0]


def test_universe_is_ranked_on_the_previous_month_volume(monkeypatch, tmp_path):
    volumes = {"BTCUSDT": 900.0, "ETHUSDT": 500.0, "USDCUSDT": 10_000.0, "DOGEUSDT": 700.0, "OLDUSDT": None}
    asked = []

    def fake_get(session, path, cache):
        asked.append(path)
        symbol = path.split("/")[4]
        v = volumes[symbol]
        return None if v is None else zipped([f"1700000000000,1,1,1,1,1,1700086399999,{v},1,0,0,0"])

    monkeypatch.setattr(U, "_get", fake_get)
    cfg = U.UniverseConfig(strategies=[Candidate("donchian", {})], costs=Costs(), limits=RiskLimits(),
                           vintages=[pd.Timestamp("2023-01-01", tz="UTC")], size=2, data_dir=tmp_path)
    chosen = U.select_universe(cfg.vintages[0], cfg, None, list(volumes), progress=lambda *a: None)
    assert [c["symbol"] for c in chosen] == ["BTCUSDT", "DOGEUSDT"]  # le stablecoin est exclu
    assert all("-1d-2022-12.zip" in p for p in asked)  # décembre, jamais un mois postérieur au départ


def coin(n, seed, start, price=100.0, drift=0.0005):
    return make_candles(n, seed=seed, start=start, price=price, drift=drift)


def small_vintage(tmp_path):
    start = pd.Timestamp("2021-01-01", tz="UTC")
    data = {
        "AAAUSDT": coin(900, 1, "2020-01-01"),
        "BBBUSDT": coin(900, 2, "2020-01-01", price=10.0).loc[:"2021-09-30"],  # retirée en cours de route
        "CCCUSDT": coin(400, 3, "2020-01-01").loc[:"2020-10-31"],  # déjà retirée au départ
    }
    for sym, df in data.items():
        save_csv(df, tmp_path / f"{sym}-1d.csv")
    cfg = U.UniverseConfig(
        strategies=[Candidate("donchian", {"entry": 20, "exit": 10}), Candidate("buy_hold", {})],
        costs=Costs(fee_rate=0.008, slippage=0.0005), limits=RiskLimits(min_order_value=0.0),
        vintages=[start], data_dir=tmp_path,
    )
    chosen = [{"symbol": s, "volume": 1.0} for s in data]
    end = data["AAAUSDT"].index[-1]
    return U.run_vintage(start, chosen, cfg, end), cfg, data


def test_vintage_keeps_delisted_coins_and_skips_unlisted_ones(tmp_path):
    res, cfg, data = small_vintage(tmp_path)
    start, end = res.date, data["AAAUSDT"].index[-1]
    by = {c.symbol: c for c in res.coins}
    assert by["CCCUSDT"].skipped and not by["AAAUSDT"].skipped
    b = by["BBBUSDT"]
    assert b.delisted and b.end == data["BBBUSDT"].index[-1]
    # Le panier continue après le retrait de BBB, sur les cryptos restantes.
    for basket in res.baskets.values():
        assert basket.equity.index[0] >= start and basket.equity.index[-1] == end
        assert np.isfinite(basket.equity).all()
    sb = U.scoreboard(res)
    assert sb["n"] == 2
    text = U.text_summary([res], cfg)
    assert "†" in text  # retirée de la cote pendant le test
    assert "CCC       — plus cotée à la date de départ" in text


def test_baskets_do_not_pay_the_entry_fees_twice(tmp_path):
    """Les courbes combinées paient déjà leurs frais d'entrée : chaque panier
    part de son capital de départ, et les frais des révisions suivantes
    restent comptés (rendements inchangés, capital final cohérent)."""
    res, cfg, data = small_vintage(tmp_path)
    for basket in res.baskets.values():
        assert basket.equity.iloc[0] == pytest.approx(cfg.starting_cash)
    curves = {c.name: c.buy_hold for c in res.tested()}
    kw = dict(trade_cost={n: 0.0085 for n in curves}, fixed={n: 1.0 for n in curves})
    old = combine(curves, res.date, 1000.0, **kw)
    new = combine(curves, res.date, 1000.0, charge_initial=False, **kw)
    assert old.equity.iloc[0] == pytest.approx(1000.0 * (1 - 0.0085))
    assert new.equity.iloc[0] == pytest.approx(1000.0)
    ratio = new.equity / old.equity
    assert ratio.max() == pytest.approx(ratio.min())  # mêmes rendements, jour après jour
    assert new.costs_paid == pytest.approx((old.costs_paid - 1000.0 * 0.0085) / (1 - 0.0085))


def test_first_allocation_is_free_only_for_curves_starting_that_day():
    """Une courbe qui commence le jour de la première répartition paiera
    elle-même son entrée ; une courbe déjà en route l'a payée avant : sa part
    paie le coût (cas des bots du labo, lancés bien avant le portefeuille)."""
    idx = pd.date_range("2021-01-01", periods=60, freq="D", tz="UTC")
    running = pd.Series(1000.0, index=idx)  # en route depuis le 1er janvier
    fresh = pd.Series(1000.0, index=idx[9:])  # commence le jour de la répartition
    kw = dict(trade_cost={"running": 0.01, "fresh": 0.01}, fixed={"running": 1.0, "fresh": 1.0})
    p = combine({"running": running, "fresh": fresh}, idx[9], 1000.0, charge_initial=False, **kw)
    assert p.costs_paid == pytest.approx(500.0 * 0.01)
    assert p.equity.iloc[0] == pytest.approx(1000.0 - 5.0)
    p = combine({"running": running, "fresh": fresh}, idx[9], 1000.0, **kw)
    assert p.costs_paid == pytest.approx(10.0)


def test_each_strategy_is_compared_with_buy_and_hold_over_its_own_period(tmp_path):
    """Une stratégie à longue chauffe commence plus tard que celle du bot :
    elle est jugée face à l'achat-conservation de la même crypto à partir de
    son propre départ, pas de celui du bot."""
    start = pd.Timestamp("2021-01-01", tz="UTC")
    df = coin(700, 5, "2020-11-01")  # cotée deux mois avant le départ
    save_csv(df, tmp_path / "AAAUSDT-1d.csv")
    cfg = U.UniverseConfig(
        strategies=[Candidate("donchian", {"entry": 20, "exit": 10}), Candidate("sma_filter", {"sma": 200})],
        costs=Costs(fee_rate=0.008, slippage=0.0005), limits=RiskLimits(min_order_value=0.0),
        vintages=[start], data_dir=tmp_path,
    )
    res = U.run_vintage(start, [{"symbol": "AAAUSDT", "volume": 1.0}], cfg, df.index[-1])
    c = res.tested()[0]
    bot, sma = c.runs
    assert bot.equity.index[0] == c.buy_hold.index[0] and sma.equity.index[0] > c.buy_hold.index[0]
    own = U.summarize(sma.result.active_benchmark, "1d")
    assert sma.bh_stats == own and bot.bh_stats == c.buy_hold_stats
    assert own["total_return"] != pytest.approx(c.buy_hold_stats["total_return"])  # périodes différentes
    # Le tableau de la stratégie n°1 ne lit jamais l'achat-conservation de la période du bot.
    c.buy_hold_stats = {**c.buy_hold_stats, "max_drawdown": 0.99, "total_return": -0.5}
    sb = U.scoreboard(res, 1)
    assert sb["median_dd_buy_hold"] == pytest.approx(own["max_drawdown"])
    assert sb["lost_buy_hold"] == int(own["total_return"] < 0)


def test_hold_basket_waits_in_cash_and_sells_a_delisted_coin_once():
    idx = pd.date_range("2021-01-01", periods=6, freq="D", tz="UTC")
    a = pd.Series([100.0, 110, 120, 130, 140, 150], index=idx)
    b = pd.Series([50.0, 100, 25], index=idx[2:5])  # commence plus tard, retirée avant la fin
    p = U.hold_basket({"A": a, "B": b}, idx[0], 1000.0, exit_cost={"B": 0.01})
    # 500 sur chacune ; B attend en liquidités, puis est vendue une fois à 250 (1 % de frais).
    assert list(p.equity) == pytest.approx([1000, 1050, 1100, 1650, 950, 997.5])
    assert p.costs_paid == pytest.approx(2.5)


def test_buy_and_hold_basket_is_never_rebalanced(tmp_path):
    """« Achat-conservation » : parts égales au départ, puis plus aucun
    échange ; le panier revu chaque mois est un autre repère, nommé à part."""
    res, cfg, data = small_vintage(tmp_path)
    hold, equal = res.baskets[U.BUY_HOLD], res.baskets[U.EQUAL_WEIGHT]
    cost = cfg.costs.fee_rate + cfg.costs.slippage
    share = cfg.starting_cash / len(res.tested())
    expected = 0.0
    for c in res.tested():
        last = c.buy_hold.iloc[-1] / c.buy_hold.iloc[0] * share
        expected += last * (1 - cost) if c.delisted else last  # une seule vente, au retrait de la cote
    assert hold.equity.iloc[0] == pytest.approx(cfg.starting_cash)
    assert hold.equity.iloc[-1] == pytest.approx(expected)
    assert equal.equity.iloc[-1] != pytest.approx(expected)  # revu chaque mois : autre résultat
    assert list(res.baskets)[-2:] == [U.BUY_HOLD, U.EQUAL_WEIGHT]
    text = U.text_summary([res], cfg)
    assert U.BUY_HOLD in text and U.EQUAL_WEIGHT in text


def test_dashboard_counts_cases_not_cryptos(tmp_path):
    """Une même crypto revient d'un départ à l'autre : le tableau de bord
    compte des cas crypto × départ et dit combien de cryptos différentes."""
    from tradebot.universe_report import render_universe

    res, cfg, data = small_vintage(tmp_path)
    chosen = [{"symbol": s, "volume": 1.0} for s in data]
    later = U.run_vintage(pd.Timestamp("2021-03-01", tz="UTC"), chosen, cfg, data["AAAUSDT"].index[-1])
    page = render_universe([res, later], cfg)
    assert "Cas crypto × départ où la perte maximale" in page
    assert "4 cas (2 cryptos, 2 départs)" in page and re.search(r"\d cas sur 4", page)
    assert "Cryptos où la perte maximale" not in page


def test_texts_follow_the_data_not_hard_coded_values(tmp_path):
    """Taille réelle de chaque univers, et mois du classement tiré de la date
    de départ (n'importe quel premier du mois est accepté)."""
    from tradebot.universe_report import render_universe

    res, cfg, data = small_vintage(tmp_path)  # 3 cryptos choisies, size: 20 par défaut
    two = [{"symbol": s, "volume": 1.0} for s in ("AAAUSDT", "BBBUSDT")]
    july = U.run_vintage(pd.Timestamp("2021-07-01", tz="UTC"), two, cfg, data["AAAUSDT"].index[-1])
    assert "les 2 paires les plus échangées en juin 2021" in U.text_summary([july], cfg)
    assert "les 3 paires les plus échangées en décembre 2020" in U.text_summary([res], cfg)
    page = render_universe([res, july], cfg)
    assert "2 univers de 2 à 3 cryptos" in page and "jusqu'à 20 cryptos" in page
    assert "janvier" not in page and "au premier jour de chaque mois de départ" in page
    page = render_universe([july], cfg)
    assert "1 univers de 2 cryptos" in page and "au 1<sup>er</sup> juillet de chaque année" in page
    assert "(1 départ)" in page and "2 cas (2 cryptos, 1 départ)" in page and "1 départs" not in page


def test_saved_universe_is_checked_against_the_rules(monkeypatch, tmp_path):
    """Le choix enregistré dans univers.json n'est réutilisé qu'avec les
    règles qui l'ont fait (size, quote, exclude) ; --download choisit de
    nouveau les seuls départs dont les règles ont changé."""
    res, cfg, data = small_vintage(tmp_path)
    v1, v2 = pd.Timestamp("2021-01-01", tz="UTC"), pd.Timestamp("2021-03-01", tz="UTC")
    cfg.vintages = [v1, v2]
    coins = [{"symbol": s, "volume": 1.0} for s in data]
    quiet = dict(progress=lambda *a: None)
    # Fichier d'avant l'enregistrement des règles : fait avec les règles par défaut.
    cfg.selection_path.write_text(json.dumps({"2021-01-01": coins, "2021-03-01": coins}))
    assert len(U.run_universes(cfg, **quiet)) == 2
    cfg.exclude = list(reversed(U.DEFAULT_EXCLUDE))  # même liste, autre ordre : rien ne change
    assert len(U.run_universes(cfg, **quiet)) == 2
    cfg.exclude = [*U.DEFAULT_EXCLUDE, "BTC"]
    with pytest.raises(ValueError, match="Règles de l'univers modifiées .* relancez avec --download"):
        U.run_universes(cfg, **quiet)
    cfg.exclude, cfg.size = list(U.DEFAULT_EXCLUDE), 2
    with pytest.raises(ValueError, match="2021-01-01, 2021-03-01 : relancez avec --download"):
        U.run_universes(cfg, **quiet)

    saved = json.loads(cfg.selection_path.read_text())
    saved["2021-03-01"] = {"rules": U.selection_rules(cfg), "coins": coins[:2]}  # déjà choisi avec size: 2
    cfg.selection_path.write_text(json.dumps(saved))
    asked = []

    def fake_select(date, cfg, session, symbols, progress=print):
        asked.append(date)
        return coins[: cfg.size]

    monkeypatch.setattr(U, "list_symbols", lambda session: list(data))
    monkeypatch.setattr(U, "select_universe", fake_select)
    monkeypatch.setattr(U, "download_history", lambda *a: pytest.fail("historiques déjà là"))
    U.prepare_data(cfg, **quiet)
    assert asked == [v1]  # seul le départ aux règles périmées est choisi de nouveau
    stored = json.loads(cfg.selection_path.read_text())
    assert all(e == {"rules": U.selection_rules(cfg), "coins": coins[:2]} for e in stored.values())
    assert [len(r.coins) for r in U.run_universes(cfg, **quiet)] == [2, 2]


def test_universe_config_rules(tmp_path):
    path = tmp_path / "u.yaml"
    path.write_text("vintages: ['2021-01-15']\nstrategies: [{name: donchian}]\n", encoding="utf-8")
    with pytest.raises(ValueError, match="premier du mois"):
        U.load_universe_config(path)
    path.write_text("vintages: ['2021-01-01']\nstrategies: []\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Aucune stratégie"):
        U.load_universe_config(path)
    path.write_text("vintages: ['2021-01-01']\nstrategies: [{name: donchian}]\ndata_dir: d\n", encoding="utf-8")
    cfg = U.load_universe_config(path)
    assert cfg.data_dir == tmp_path / "d"  # relatif au fichier de configuration


def test_universe_config_checks_costs_like_config_yaml(tmp_path):
    path = tmp_path / "u.yaml"
    head = "vintages: ['2021-01-01']\nstrategies: [{name: donchian}]\n"
    path.write_text(head + "costs: {fee_rate: 0.8, slippage: 0.0005}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="costs.fee_rate"):  # 80 % par ordre : une faute de frappe
        U.load_universe_config(path)
    path.write_text(head + "costs: {fee: 0.008}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="inconnue"):
        U.load_universe_config(path)
    path.write_text(head + "costs: {fee_rate: '0.004', slippage: 0.0005}\n", encoding="utf-8")
    assert U.load_universe_config(path).costs == Costs(fee_rate=0.004, slippage=0.0005)


def test_report_page(tmp_path):
    from tradebot.universe_report import render_universe

    res, cfg, data = small_vintage(tmp_path)
    page = render_universe([res], cfg)
    assert page.startswith("<!DOCTYPE html>") and "Au-delà du bitcoin" in page
    assert "plus cotée à la date de départ" in page and "†" in page
    assert U.EQUAL_WEIGHT in page and "sans jamais rééquilibrer" in page
    assert "achète les mêmes cryptos et les garde" not in page  # ancien libellé du panier revu chaque mois
    stats = U.basket_stats(res)
    behind = int(stats[cfg.strategies[0].label]["cagr"] < stats[U.BUY_HOLD]["cagr"])
    assert re.search(rf"que l'achat-conservation pour {behind} départ sur\s+1\.", page)
    assert not re.search(r"\bnan\b", page, re.IGNORECASE)  # aucune valeur manquante affichée
