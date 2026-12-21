"""« Combien de cryptos ? » : paniers des N premières du classement, règle de
choix fixée d'avance, taille des ordres, et portefeuille recommandé (aucun
accès réseau)."""

import math
import re
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from tradebot import universe as U
from tradebot.backtest import Costs
from tradebot.data import save_csv
from tradebot.lab import Candidate, combine
from tradebot.risk import RiskLimits

from conftest import make_candles

ROOT = Path(__file__).resolve().parent.parent


def coin(n, seed, start, price=100.0, drift=0.0005, vol=0.03):
    return make_candles(n, seed=seed, start=start, price=price, drift=drift, vol=vol)


def vintages(tmp_path, sizes=(1, 2, 3)):
    """Deux départs sur quatre cryptos : AAA en tête du classement, CCC déjà
    retirée au départ, BBB retirée en cours de route, DDD plus agitée."""
    data = {
        "AAAUSDT": coin(900, 1, "2020-01-01"),
        "CCCUSDT": coin(400, 3, "2020-01-01").loc[:"2020-10-31"],
        "BBBUSDT": coin(900, 2, "2020-01-01", price=10.0).loc[:"2021-09-30"],
        "DDDUSDT": coin(900, 4, "2020-01-01", vol=0.06),
    }
    for sym, df in data.items():
        save_csv(df, tmp_path / f"{sym}-1d.csv")
    cfg = U.UniverseConfig(
        strategies=[Candidate("donchian", {"entry": 20, "exit": 10})],
        costs=Costs(fee_rate=0.008, slippage=0.0005), limits=RiskLimits(min_order_value=10.0),
        vintages=[pd.Timestamp("2021-01-01", tz="UTC"), pd.Timestamp("2021-03-01", tz="UTC")],
        data_dir=tmp_path, basket_sizes=list(sizes), inverse_vol_days=30,
    )
    chosen = [{"symbol": s, "volume": float(100 - k)} for k, s in enumerate(data)]  # ordre du classement
    end = data["AAAUSDT"].index[-1]
    results = [U.run_vintage(v, chosen, cfg, end) for v in cfg.vintages]
    return results, cfg, data


def test_top_n_follows_the_vintage_ranking_without_replacing_unlisted_coins(tmp_path):
    results, cfg, _ = vintages(tmp_path)
    res = results[0]
    assert [c.name for c in U.top_coins(res, 1)] == ["AAA"]
    # CCC (2e du classement) n'est plus cotée au départ : pas remplacée par la 3e.
    assert [c.name for c in U.top_coins(res, 2)] == ["AAA"]
    assert [c.name for c in U.top_coins(res, 3)] == ["AAA", "BBB"]
    assert [c.name for c in U.top_coins(res, 20)] == ["AAA", "BBB", "DDD"]


def test_study_runs_when_the_first_ranked_coin_is_already_gone(tmp_path):
    """La 1re du classement n'est plus cotée au départ : pas remplacée, le
    panier N = 1 reste en liquidités (et la commande ne plante pas)."""
    data = {"CCCUSDT": coin(400, 3, "2020-01-01").loc[:"2020-10-31"], "AAAUSDT": coin(900, 1, "2020-01-01"),
            "BBBUSDT": coin(900, 2, "2020-01-01", price=10.0)}
    for sym, df in data.items():
        save_csv(df, tmp_path / f"{sym}-1d.csv")
    cfg = U.UniverseConfig(
        strategies=[Candidate("donchian", {"entry": 20, "exit": 10})],
        costs=Costs(fee_rate=0.008, slippage=0.0005), limits=RiskLimits(min_order_value=10.0),
        vintages=[pd.Timestamp("2021-01-01", tz="UTC")], data_dir=tmp_path, basket_sizes=[1, 2, 3],
    )
    chosen = [{"symbol": s, "volume": float(100 - k)} for k, s in enumerate(data)]
    results = [U.run_vintage(v, chosen, cfg, data["AAAUSDT"].index[-1]) for v in cfg.vintages]
    study = U.size_study(results, cfg)
    assert study.names[1] == [[]] and study.names[2] == [["AAA"]]
    for name in (*U.WEIGHTINGS, U.BUY_HOLD):
        assert study.stats[(name, 1)][0]["sharpe"] == 0.0 and study.stats[(name, 1)][0]["cagr"] == 0.0
    assert "N = 1" in U.text_summary(results, cfg, study)
    from tradebot.universe_report import render_universe

    page = render_universe(results, cfg, study)
    assert "<h2>Combien de cryptos ?</h2>" in page and not re.search(r"\bnan\b", page, re.IGNORECASE)


def test_full_size_basket_is_the_existing_bot_basket(tmp_path):
    """Avec toutes les cryptos, les parts égales et l'achat-conservation de
    l'étude sont exactement les paniers déjà montrés (rien de recalculé
    autrement)."""
    results, cfg, _ = vintages(tmp_path)
    for res in results:
        baskets = U.size_baskets(res, cfg.size, cfg)
        main = res.baskets[cfg.strategies[0].label]
        pd.testing.assert_series_equal(baskets[U.EQUAL_SHARES].equity, main.equity)
        pd.testing.assert_series_equal(baskets[U.BUY_HOLD].equity, res.baskets[U.BUY_HOLD].equity)
        assert baskets[U.INVERSE_VOL].equity.iloc[0] == pytest.approx(cfg.starting_cash)
        assert np.isfinite(baskets[U.INVERSE_VOL].equity).all()


def test_shares_never_reviewed_like_the_real_portfolio(tmp_path):
    """« Parts jamais revues » : chaque bot part avec la même somme et la
    garde ; le total est la somme des bots, sans aucun frais de révision."""
    results, cfg, _ = vintages(tmp_path)
    res = results[0]
    kept = U.size_baskets(res, 1, cfg)[U.KEPT_SHARES]
    alone = U.size_baskets(res, 1, cfg)[U.EQUAL_SHARES]
    pd.testing.assert_series_equal(kept.equity, alone.equity, check_freq=False)  # une crypto : rien à revoir
    coins = U.top_coins(res, 20)
    total = U.size_baskets(res, 20, cfg)[U.KEPT_SHARES].equity
    share, day = cfg.starting_cash / len(coins), res.date + pd.Timedelta(days=120)
    assert total[day] == pytest.approx(sum(
        share * c.runs[0].equity[day] / c.runs[0].equity[c.runs[0].equity.index >= res.date].iloc[0] for c in coins))


def test_the_same_rule_is_applied_to_shares_never_reviewed():
    stats = {(w, n): [{"cagr": 0.1, "sharpe": s, "max_drawdown": 0.3} for s in sharpes]
             for w in U.SIZE_BASKETS for n, sharpes in {1: [0.4, 0.6], 2: [0.60, 0.76], 3: [0.62, 0.78]}.items()}
    dates = [pd.Timestamp(f"{y}-01-01", tz="UTC") for y in (2021, 2022)]
    study = U.SizeStudy([1, 2, 3], dates, stats, {}, None, None,
                        kept=U.pick([(n, U.spread(stats[(U.KEPT_SHARES, n)])) for n in (1, 2, 3)]))
    assert study.kept == (3, 2)
    text = U.kept_text(study)
    assert "la même règle retient N = 2 (Sharpe médian 0,68, contre 0,70 au mieux avec 3 cryptos" in text
    assert "à 2 départs sur 2" in text and "Mesure ajoutée après la première" in text
    study.kept = None
    assert U.kept_text(study) == ""


def test_study_inverse_volatility_basket_is_weighted_by_the_coin_price(tmp_path):
    """Dans l'étude, la pondération inverse suit la volatilité du cours de
    chaque crypto sur inverse_vol_days jours, pas celle de la courbe du bot."""
    results, cfg, _ = vintages(tmp_path)
    res = results[0]
    coins = U.top_coins(res, 3)
    curves = {c.name: c.runs[0].equity for c in coins}
    cost = cfg.costs.fee_rate + cfg.costs.slippage
    common = dict(trade_cost={k: cost for k in curves}, charge_initial=False, vol_window=cfg.inverse_vol_days)
    by_price = combine(curves, res.date, cfg.starting_cash, vol_source={c.name: c.data["close"] for c in coins},
                       **common)
    by_bot = combine(curves, res.date, cfg.starting_cash, **common)
    got = U.size_baskets(res, 3, cfg)[U.INVERSE_VOL]
    pd.testing.assert_frame_equal(got.weights, by_price.weights)
    pd.testing.assert_series_equal(got.equity, by_price.equity)
    assert not np.allclose(by_bot.equity.to_numpy(), by_price.equity.to_numpy())  # la source compte


def test_inverse_volatility_uses_the_coin_price_known_at_each_review():
    """Parts inversement proportionnelles à la volatilité du cours (pas à
    celle de la courbe du bot, nulle quand il est en liquidités), sur la
    fenêtre précédant la révision : changer les cours suivants n'y change
    rien."""
    idx = pd.date_range("2021-01-01", periods=120, freq="D", tz="UTC")
    flat = {"A": pd.Series(1000.0, index=idx), "B": pd.Series(1000.0, index=idx)}  # bots en liquidités
    rng = np.random.default_rng(0)
    calm = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.01, 120))), index=idx)
    wild = pd.Series(100 * np.exp(np.cumsum(rng.normal(0, 0.02, 120))), index=idx)
    start = idx[60]  # 1er mars : 59 rendements connus
    own = combine(flat, start, 1000.0, vol_window=30)
    assert own.weights.iloc[0].to_dict() == pytest.approx({"A": 0.5, "B": 0.5})  # plancher pour les deux
    p = combine(flat, start, 1000.0, vol_window=30, vol_source={"A": calm, "B": wild})
    w = p.weights.iloc[0]
    va = calm.pct_change().iloc[31:61].std()
    vb = wild.pct_change().iloc[31:61].std()
    assert w["A"] / w["B"] == pytest.approx(vb / va)
    later = wild.copy()
    later.iloc[61:] *= 3.0  # cours postérieurs à la révision
    again = combine(flat, start, 1000.0, vol_window=30, vol_source={"A": calm, "B": later})
    assert again.weights.iloc[0]["B"] == pytest.approx(w["B"])


def summaries(rows):
    """{(pondération, N): {...}} à partir de (pondération, N, Sharpe médian, pire perte max)."""
    return {(w, n): {"median_sharpe": s, "worst_dd": dd} for w, n, s, dd in rows}


def test_choice_rule_smallest_size_close_to_the_best():
    eq, iv = U.EQUAL_SHARES, U.INVERSE_VOL
    rows = [(eq, 1, 0.80, 0.30), (eq, 2, 0.96, 0.32), (eq, 3, 1.00, 0.31), (eq, 5, 0.98, 0.25),
            (iv, 1, 0.80, 0.30), (iv, 2, 0.90, 0.30), (iv, 3, 0.97, 0.30), (iv, 5, 1.01, 0.29)]
    c = U.choose_size(summaries(rows), [1, 2, 3, 5])
    assert c.best == {eq: 3, iv: 5}
    assert c.retained == {eq: 2, iv: 3}  # 0,96 >= 1,00 - 0,05 ; 0,97 >= 1,01 - 0,05
    # Entre pondérations : parts égales (0,96) à 0,05 près de l'inverse (0,97).
    assert (c.weighting, c.size) == (eq, 2)


def test_choice_rule_checks_the_worst_drawdown_and_prefers_equal_shares_only_when_close():
    eq, iv = U.EQUAL_SHARES, U.INVERSE_VOL
    rows = [(eq, 1, 0.99, 0.31), (eq, 2, 1.00, 0.20), (iv, 1, 0.99, 0.31), (iv, 2, 1.10, 0.25)]
    c = U.choose_size(summaries(rows), [1, 2])
    # N = 1 : Sharpe assez proche, mais pire perte max 11 points au-dessus du meilleur.
    assert c.retained == {eq: 2, iv: 2}
    assert (c.weighting, c.size) == (iv, 2)  # 1,00 < 1,10 - 0,05
    rows = [(eq, 1, 1.00, 0.30), (iv, 1, 1.04, 0.26)]
    assert U.choose_size(summaries(rows), [1]).weighting == eq  # 1,00 >= 0,99 et 30 % <= 26 % + 5
    rows = [(eq, 1, 1.00, 0.30), (iv, 1, 1.04, 0.24)]
    assert U.choose_size(summaries(rows), [1]).weighting == iv  # perte max 6 points au-dessus


def test_order_sizing_sets_the_minimum_share_of_a_bot(tmp_path):
    results, cfg, _ = vintages(tmp_path)
    f = U.order_fractions(results, 3, cfg)
    assert len(f) and (f > 0).all() and (f <= 1.0 + 1e-9).all()  # au comptant : jamais plus que le capital
    choice = U.SizeChoice(U.EQUAL_SHARES, 3, {}, {})
    z = U.order_sizing(results, choice, pd.Series({"AAA": 0.5, "BBB": 0.5}), cfg)
    expected = math.ceil(3 * 10.0 / float(np.median(f)) / 10) * 10
    assert z.capital_per_bot == expected and z.total == 3 * expected
    assert z.orders == len(f) and z.low_fraction <= z.median_fraction
    # Ce que ce minimum laisse de côté : les ordres sous l'ordre minimal (ignorés par le bot).
    assert z.ignored == pytest.approx(float(np.mean(f * expected < 10.0)))
    ignored = U.ignored_text(z)
    assert (ignored == "") == (z.ignored < 0.005)
    big = U.OrderSizing(10, 0.5, 0.1, 10.0, 60, 180, 0.16)
    assert U.ignored_text(big) == (" À ce minimum, 16 % des ordres (de petits ajustements) resteraient sous "
                                   "l'ordre minimal et seraient ignorés : prévoir davantage.")
    assert U.ignored_text(U.OrderSizing(0, math.nan, math.nan, 10.0, math.nan, math.nan)) == ""
    # Parts inégales : la plus petite part doit couvrir le minimum d'un bot.
    inv = U.order_sizing(results, U.SizeChoice(U.INVERSE_VOL, 3, {}, {}), pd.Series({"A": 0.2, "B": 0.8}), cfg)
    assert inv.total == math.ceil(expected / 0.2 / 10) * 10


def test_study_section_in_text_and_dashboard(tmp_path):
    from tradebot.universe_report import render_universe

    results, cfg, _ = vintages(tmp_path)
    study = U.size_study(results, cfg)
    assert study.sizes == [1, 2, 3] and [len(v) for v in study.stats.values()] == [2] * 12
    assert study.leaders(1) == ["AAA"] and study.leaders(2) is None  # CCC absente : un seul cours pour N = 2
    assert study.choice.size in (1, 2, 3) and study.choice.weighting in U.WEIGHTINGS
    text = U.text_summary(results, cfg, study)
    assert "Combien de cryptos ?" in text and "Règle fixée d'avance" in text
    assert "Diversifier a-t-il aidé ?" in text and "Inverse de la volatilité (30 jours)" in text
    assert "2021 " in text and "USD par bot" in text
    assert U.KEPT_SHARES in text and U.kept_text(study) in text
    page = render_universe(results, cfg, study)
    assert "<h2>Combien de cryptos ?</h2>" in page and "class='pick'" in page
    assert "parts jamais revues (comme le vrai portefeuille)" in page and "la même règle retient N = " in page
    assert "Départ par départ : rendement, perte maximale, Sharpe" in page
    assert not re.search(r"\bnan\b", page, re.IGNORECASE)
    # Sans basket_sizes, rien ne change.
    assert "Combien de cryptos" not in U.text_summary(results, cfg)
    assert "Combien de cryptos" not in render_universe(results, cfg)


def test_diversification_verdict_names_the_leaders():
    eq = U.EQUAL_SHARES

    def study(size, best):
        stats = {(w, n): [{"cagr": 0.1, "sharpe": 0.5 + n / 100, "max_drawdown": 0.3}]
                 for w in (*U.WEIGHTINGS, U.BUY_HOLD) for n in (1, 2, 5)}
        names = {1: [["BTC"]], 2: [["BTC", "ETH"]], 5: [["BTC", "ETH", "XRP", "BNB", "SOL"]]}
        return U.SizeStudy([1, 2, 5], [pd.Timestamp("2021-01-01", tz="UTC")], stats, names,
                           U.SizeChoice(eq, size, {w: best for w in U.WEIGHTINGS}, {}), None)

    answer, why = U.diversification(study(2, 5))
    assert answer == "Non" and "BTC et ETH" in why and "0,55 au mieux (5 cryptos)" in why
    answer, why = U.diversification(study(1, 1))
    assert answer == "Non" and "BTC seul suffit" in why
    answer, why = U.diversification(study(5, 5))
    assert answer == "Oui" and "font mieux que BTC seul ou BTC et ETH" in why and "fragile" not in why


def test_diversification_verdict_says_when_the_gain_is_fragile():
    """Plus de cryptos au Sharpe médian, mais un plus mauvais départ pire
    qu'avec BTC et ETH : « Oui, de peu ». Et plus de cryptos encore n'ajoute rien."""
    eq = U.EQUAL_SHARES

    def study(sharpes):
        k = len(sharpes[1])
        stats = {(w, n): [{"cagr": 0.1, "sharpe": v, "max_drawdown": 0.3} for v in sharpes[n]]
                 for w in (*U.WEIGHTINGS, U.BUY_HOLD) for n in sharpes}
        names = {1: [["BTC"]] * k, 2: [["BTC", "ETH"]] * k, 3: [["BTC", "ETH", "XRP"]] * k,
                 5: [["BTC", "ETH", "XRP", "BNB", "ADA"]] * k}
        dates = [pd.Timestamp(f"{2021 + i}-01-01", tz="UTC") for i in range(k)]
        return U.SizeStudy([1, 2, 3, 5], dates, stats, names,
                           U.SizeChoice(eq, 3, {w: 3 for w in U.WEIGHTINGS}, {}), None)

    # Mieux à 2 départs sur 3, mais le plus mauvais départ est pire.
    answer, why = U.diversification(study({1: [0.5, 0.6, 0.6], 2: [0.6, 0.7, 0.8], 3: [0.3, 1.1, 0.9],
                                           5: [0.55, 0.55, 0.55]}))
    assert answer == "Oui, de peu"
    assert "le Sharpe de 3 cryptos dépasse celui de BTC et ETH à 2 départs sur 3." in why
    assert "Gain fragile : au plus mauvais départ, Sharpe 0,30 contre 0,60 avec BTC et ETH" in why
    assert "Au-delà de 3, plus de cryptos n'ajoute rien (Sharpe médian de 0,55 avec 5 cryptos)" in why
    # Meilleur Sharpe médian, mais pas mieux que BTC et ETH à plus de la
    # moitié des départs (3 sur 6) : la règle garde 3, la réponse est nuancée.
    answer, why = U.diversification(study({1: [0.4] * 6, 2: [1.05, 0.99, 0.71, 0.44, 0.69, 0.66],
                                           3: [1.10, 0.95, 0.81, 0.31, 0.76, 0.50], 5: [0.6] * 6}))
    assert answer == "Pas nettement"
    assert "à 3 départs sur 6 seulement." in why and "Gain fragile" in why
    assert "selon la règle (Sharpe médian), 3 cryptos font mieux" in why


def test_study_lists_the_bots_that_would_have_hit_the_drawdown_halt(tmp_path):
    """Le coupe-circuit du vrai bot (max_drawdown_halt) n'est pas simulé :
    l'étude nomme les bots du panier retenu qui l'auraient déclenché."""
    from tradebot.universe_report import render_universe

    results, cfg, _ = vintages(tmp_path)
    cfg.limits = RiskLimits(min_order_value=10.0, max_drawdown_halt=1.0)
    study = U.size_study(results, cfg)
    assert study.halts == [] and U.halt_text(study) == ""
    assert "Coupe-circuit non simulé" not in U.text_summary(results, cfg, study)
    worst = [(f"{r.date:%Y}", c.name, c.runs[0].stats["max_drawdown"])
             for r in results for c in U.top_coins(r, study.choice.size)]
    limit = sorted(dd for *_, dd in worst)[len(worst) // 2]  # la moitié des bots au moins l'atteint
    cfg.limits = RiskLimits(min_order_value=10.0, max_drawdown_halt=limit)
    study = U.size_study(results, cfg)
    expected = [w for w in worst if w[2] >= limit]
    assert expected and study.halts == expected
    text = U.halt_text(study)
    assert text.startswith("Coupe-circuit non simulé : dans le panier retenu,")
    assert f"{expected[0][1]} (départ {expected[0][0]}, " in text and "max_drawdown_halt" in text
    assert text in U.text_summary(results, cfg, study)
    assert "Coupe-circuit non simulé" in render_universe(results, cfg, study)


def test_basket_sizes_config(tmp_path):
    path = tmp_path / "u.yaml"
    head = "vintages: ['2021-01-01']\nstrategies: [{name: donchian}]\nsize: 10\n"
    path.write_text(head, encoding="utf-8")
    cfg = U.load_universe_config(path)
    assert cfg.basket_sizes == [] and cfg.inverse_vol_days == 90  # sans la clé : pas d'étude
    path.write_text(head + "basket_sizes: [5, 1, 2, 2]\ninverse_vol_days: 60\n", encoding="utf-8")
    cfg = U.load_universe_config(path)
    assert cfg.basket_sizes == [1, 2, 5] and cfg.inverse_vol_days == 60
    for bad, match in (("basket_sizes: [0, 2]", "basket_sizes"), ("basket_sizes: [1, 20]", r"au plus size \(10\)"),
                       ("basket_sizes: 3", "basket_sizes"), ("basket_sizes: [1.5]", "basket_sizes"),
                       ("inverse_vol_days: 5", "inverse_vol_days")):
        path.write_text(head + bad + "\n", encoding="utf-8")
        with pytest.raises(ValueError, match=match):
            U.load_universe_config(path)


def test_univers_yaml_declares_the_study():
    cfg = U.load_universe_config(ROOT / "univers.yaml")
    assert cfg.basket_sizes == [1, 2, 3, 5, 10, 20] and cfg.inverse_vol_days == 90
    assert cfg.strategies[0].name == "donchian" and cfg.limits.min_order_value == 10


def test_rank_command_lists_the_coming_universe(monkeypatch, tmp_path, capsys):
    """« universe --rank 2027-01-01 » : le classement du mois précédent, pour
    revoir la liste du portefeuille chaque 1er janvier (aucun calcul)."""
    from tradebot import cli

    path = tmp_path / "u.yaml"
    path.write_text("vintages: ['2021-01-01']\nstrategies: [{name: donchian}]\nsize: 3\n", encoding="utf-8")
    asked = []

    def fake_select(date, cfg, session, symbols, progress=print):
        asked.append((date, cfg.size, symbols))
        return [{"symbol": "BTCUSDT", "volume": 41.2e9}, {"symbol": "ETHUSDT", "volume": 17.45e9},
                {"symbol": "SOLUSDT", "volume": 5.7e9}]

    monkeypatch.setattr(U, "list_months", lambda session, symbol: ["2026-11", "2026-12"])
    monkeypatch.setattr(U, "list_symbols", lambda session: ["BTCUSDT", "ETHUSDT", "SOLUSDT"])
    monkeypatch.setattr(U, "select_universe", fake_select)
    monkeypatch.setattr(U, "run_universes", lambda *a, **k: pytest.fail("le classement ne calcule rien"))
    assert cli.main(["universe", "--config", str(path), "--rank", "2027-01-01"]) == 0
    out = capsys.readouterr().out
    assert asked == [(pd.Timestamp("2027-01-01", tz="UTC"), 3, ["BTCUSDT", "ETHUSDT", "SOLUSDT"])]
    assert "Les 3 paires en USDT les plus échangées en décembre 2026" in out
    assert re.search(r"1\. BTC\s+41 200 M USDT", out) and re.search(r"3\. SOL\s+5 700 M USDT", out)
    assert "portfolio check" in out
    # Mois pas encore publié : arrêt avant tout téléchargement (sinon mis en cache comme absent).
    monkeypatch.setattr(U, "list_months", lambda session, symbol: ["2026-11"])
    asked.clear()
    assert cli.main(["universe", "--config", str(path), "--rank", "2027-01-01"]) == 1
    assert "pas encore publiée" in capsys.readouterr().err and not asked
    assert cli.main(["universe", "--config", str(path), "--rank", "2027-01-15"]) == 1
    assert "premier du mois" in capsys.readouterr().err
    assert cli.main(["universe", "--config", str(path), "--rank", "bientôt"]) == 1
    assert "date illisible" in capsys.readouterr().err


def test_recommended_portfolio_file_is_a_valid_paper_portfolio(tmp_path):
    """portefeuille.recommande.yaml : bitcoin et ether (parts jamais revues,
    comme le vrai portefeuille), en papier, lisible par « portfolio » ; le bot
    de l'étude (réglages, coûts) ; parts égales, au-dessus du minimum calculé."""
    from tradebot.portfolio import load_portfolio

    path = ROOT / "portefeuille.recommande.yaml"
    cfg = load_portfolio(path)
    assert cfg.mode == "paper" and cfg.exchange.id == "kraken" and cfg.quote == "USD"
    assert [b.exchange.symbol for b in cfg.bots] == ["BTC/USD", "ETH/USD"]
    assert len({b.capital for b in cfg.bots}) == 1  # parts égales
    study = U.load_universe_config(ROOT / "univers.yaml")
    bot = study.strategies[0]
    for b in cfg.bots:
        assert (b.strategy.name, b.strategy.params) == (bot.name, bot.params)
        assert b.costs == study.costs and b.risk.min_order_value == study.limits.min_order_value
        # Ordre médian de l'étude : 83 % de la part, au moins 3 fois l'ordre minimal.
        assert b.capital * 0.83 >= U.ORDER_MARGIN * b.risk.min_order_value
        assert b.capital >= 40
    text = path.read_text(encoding="utf-8")
    # README : « retirez le # devant la ligne SOL/USD », et rien d'autre.
    assert text.count("  #- {symbol: SOL/USD") == 1
    (tmp_path / "p.yaml").write_text(text.replace("  #- {symbol: SOL", "  - {symbol: SOL"), encoding="utf-8")
    assert [b.exchange.symbol for b in load_portfolio(tmp_path / "p.yaml").bots] == ["BTC/USD", "ETH/USD", "SOL/USD"]
    assert "Revoir la liste chaque 1er janvier" in text and "universe --rank" in text
    assert "portfolio check" in text and "mode: paper" in text
    assert "coupe-circuit" in text and "reset-halt" in text  # arrêt du vrai bot, absent du test
