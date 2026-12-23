"""Match IA contre règles simples : comptes, limites de l'IA, journal des décisions."""

import json
import os
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import pytest

from tradebot import match
from tradebot.backtest import Costs

from conftest import make_candles

NOW = datetime(2026, 12, 22, 0, 20, tzinfo=timezone.utc)
COST = 1 - 1 / (1.0005 * 1.008)      # part perdue à l'achat
SITES = ["--source", "https://www.a.com/1", "--source", "https://b.org/2"]


class Market:
    """Deux cryptos, bougies fixes, prix instantané réglable."""

    spread = 0.0

    def __init__(self, flat: bool = True, days: int = 420):
        self.price = {"BTC/USD": 100.0, "ETH/USD": 10.0}
        self.now = NOW
        self.calls: list[str] = []
        self.frames = {}
        for i, (s, p) in enumerate(self.price.items()):
            df = make_candles(days, seed=i, price=p, vol=0.02)
            if flat:
                df[["open", "high", "low", "close"]] = p
                df.loc[df.index[::2], "close"] = p * 1.01   # volatilité faible mais pas nulle
                df.iloc[-1, df.columns.get_loc("close")] = p
            df.index = pd.date_range(end=pd.Timestamp("2026-12-21", tz="UTC"), periods=days, name="time")
            self.frames[s] = df

    def next_day(self, **closes: float) -> datetime:
        """Ajoute une bougie et avance d'un jour ; le prix instantané suit la clôture."""
        self.now += timedelta(days=1)
        for s, df in self.frames.items():
            c = closes.get(s[:3].lower(), float(df["close"].iloc[-1]))
            df.loc[df.index[-1] + pd.Timedelta(days=1)] = [c, c, c, c, 1.0]
            self.price[s] = c
        return self.now

    def fetch_ohlcv(self, symbol, timeframe, limit=None):
        df = self.frames[symbol]
        rows = [[int(t.timestamp() * 1000), *map(float, r)] for t, r in zip(df.index, df.to_numpy())]
        last = float(df["close"].iloc[-1])
        rows.append([rows[-1][0] + 86_400_000, last, last * 5, last / 5, last * 3, 1.0])  # bougie en cours
        return rows[-limit:]

    def fetch_ticker(self, symbol):
        self.calls.append(symbol)
        p = self.price[symbol]
        return {"bid": p * (1 - self.spread), "ask": p * (1 + self.spread), "last": p}


@pytest.fixture
def table(tmp_path):
    config = tmp_path / "essai.yaml"
    config.write_text("mode: paper\nexchange: {id: kraken, timeframe: 1d}\nstate_dir: etat\n"
                      "defaults: {strategy: {name: donchian}}\n"
                      "bots:\n  - {symbol: BTC/USD, capital: 500}\n  - {symbol: ETH/USD, capital: 500}\n",
                      encoding="utf-8")
    market = Market()

    def run(*args, now=None):
        return match.main(["--essai", str(config), "--dossier", str(tmp_path / "match"), *args],
                          exchange=market, now=now or market.now)

    run.market, run.book, run.config = market, match.Book(tmp_path / "match"), config
    return run


def after_news(btc=0, eth=0, sources=SITES, proba=("0.5", "0.5")):
    return ["decider", "--btc", str(btc), "--eth", str(eth), "--proba-btc", proba[0], "--proba-eth", proba[1],
            "--raison", "test", *sources]


def play(run, btc=0, eth=0, blind=(0, 0), sources=SITES, proba=("0.5", "0.5"), now=None):
    """Une journée complète de l'IA : fiche, choix sans nouvelles, puis décision."""
    assert run("jour", now=now) == 0
    assert run("avis", "--btc", str(blind[0]), "--eth", str(blind[1]), now=now) == 0
    return run(*after_news(btc, eth, sources, proba), now=now)


def part(run, player, crypto="btc"):
    return run.book.load()["comptes"][player]["parts"][crypto]


def test_everyone_starts_with_the_same_money_and_costs(table):
    assert table("jour") == 0
    hold = table.book.load()["comptes"][match.HOLD]
    assert hold["parts"]["btc"] == {"cash": 0.0, "qty": pytest.approx(500 * (1 - COST) / 100), "cible": 100,
                                    "derniere_hausse": NOW.isoformat()}
    assert hold["ordres"][0]["frais"] == pytest.approx(500 / 1.008 * 0.008)
    row = table.book.accounts()[-1]
    assert float(row["garder"]) == pytest.approx(1000 * (1 - COST), abs=1e-3)
    assert float(row["ia"]) == 1000 and row["bot"] == ""  # l'essai du bot n'a pas encore démarré


def test_a_second_pass_the_same_day_changes_nothing(table):
    table("jour")
    before = table.book.state_path.read_text()
    table.market.price["BTC/USD"] = 500.0
    assert table("jour") == 0
    assert table.book.state_path.read_text() == before and len(table.book.accounts()) == 1
    assert float(table.book.accounts()[0]["prix_btc"]) == 100.0
    play(table, btc=100, eth=100)
    table.market.price.update({"BTC/USD": 20.0, "ETH/USD": 2.0})
    table("jour")
    assert not table.book.load()["comptes"][match.AI]["arret"]  # l'arrêt se décide une fois par jour


def test_everyone_trades_at_the_same_quote_and_buys_at_the_ask(table):
    table.market.spread = 0.01
    play(table, btc=100, blind=(50, 0))
    accounts = table.book.load()["comptes"]
    prices = {p: accounts[p]["ordres"][0]["prix"] for p in (match.AI, match.BLIND, match.HOLD)}
    assert list(prices.values()) == [pytest.approx(101 * 1.0005)] * 3
    assert table.market.calls == ["BTC/USD", "ETH/USD"] * 2  # une lecture par passage : jour, puis decider
    assert float(table.book.accounts()[-1]["prix_btc"]) == 100.0  # comptes valorisés au milieu
    play(table, blind=(50, 0), now=table.market.next_day())
    assert table.book.load()["comptes"][match.AI]["ordres"][-1]["prix"] == pytest.approx(99 * 0.9995)


def test_a_late_pass_creates_no_fictitious_gain(table):
    """Clôture à 100, mais le prix vaut déjà 80 au moment du passage."""
    table.market.price.update({"BTC/USD": 80.0, "ETH/USD": 8.0})
    table("jour", now=NOW + timedelta(hours=15))
    row = table.book.accounts()[-1]
    assert float(row["garder"]) == pytest.approx(1000 * (1 - COST), abs=1e-3)
    assert (row["cloture_btc"], row["prix_btc"]) == ("100.0", "80.0")


def test_the_candle_in_progress_is_never_used(table):
    """La fausse plateforme renvoie toujours une bougie en cours à prix triplé."""
    table("jour")
    assert float(table.book.accounts()[-1]["cloture_btc"]) == 100.0


def test_a_late_candle_stops_the_pass(table, capsys):
    assert table("jour", now=NOW + timedelta(days=2)) == 2
    assert "pas encore publiée" in capsys.readouterr().err
    assert table.book.load() is None


def test_slow_rule_follows_the_200_day_average(table):
    table("jour")
    assert part(table, match.SLOW)["cible"] == 0
    table.market.next_day(btc=150.0)
    table("jour")
    assert part(table, match.SLOW)["cible"] == 100 and part(table, match.SLOW, "eth")["cible"] == 0
    table.market.next_day(btc=50.0)
    table("jour")
    assert part(table, match.SLOW)["qty"] == 0


def test_the_slow_average_really_covers_200_days():
    """20 jours très hauts, puis un prix entre la moyenne de 100 jours et celle de 200."""
    df = Market().frames["BTC/USD"]
    df["close"] = [100.0] * 220 + [200.0] * 100 + [100.0] * 99 + [120.0]
    facts = match.signals(df)
    assert facts["sma200"] == pytest.approx((200 * 100 + 100 * 99 + 120) / 200)
    assert facts["changes"][365] == pytest.approx(0.2) and facts["changes"][1] == pytest.approx(0.2)


def test_the_decision_is_written_before_the_price_is_read(table, monkeypatch, capsys):
    table("jour")
    table("avis", "--btc", "0", "--eth", "0")

    def broken(symbol):
        assert table.book.decisions()[-1]["btc"] == 50  # déjà dans le journal
        raise RuntimeError("panne")

    monkeypatch.setattr(table.market, "fetch_ticker", broken)
    assert table(*after_news(btc=50)) == 2
    assert part(table, match.AI)["cible"] == 0
    monkeypatch.undo()
    capsys.readouterr()
    table("jour")
    assert "PAS appliquée" in capsys.readouterr().out
    assert table(*after_news(btc=0, eth=100)) == 0  # nouvelle demande ignorée : la première fait foi
    assert "nouvelle demande est ignorée" in capsys.readouterr().out
    assert part(table, match.AI)["cible"] == 50 and part(table, match.AI, "eth")["cible"] == 0
    assert [d["type"] for d in table.book.decisions()] == ["avis", "decision"]


def test_the_blind_choice_comes_first_and_only_once(table, capsys):
    assert table("avis", "--btc", "0", "--eth", "0") == 2
    assert table(*after_news()) == 2
    assert capsys.readouterr().err.count("Lancez d'abord") == 2
    table("jour")
    assert table(*after_news()) == 2
    assert "sans nouvelles" in capsys.readouterr().err
    assert table("avis", "--btc", "25", "--eth", "0") == 0
    assert table("avis", "--btc", "0", "--eth", "0") == 2
    assert part(table, match.BLIND)["cible"] == 0  # pas encore appliqué
    assert table(*after_news()) == 0
    assert part(table, match.BLIND)["cible"] == 25 and part(table, match.AI)["cible"] == 0
    assert table(*after_news(btc=50)) == 2
    assert "déjà appliquée" in capsys.readouterr().err


def test_going_beyond_the_blind_choice_needs_two_sites(table):
    same_site = ["--source", "https://www.a.com/1", "--source", "https://m.a.com/2"]
    play(table, btc=50, eth=50, blind=(50, 25), sources=same_site)
    assert part(table, match.AI)["cible"] == 50           # même choix que sans nouvelles : rien à prouver
    assert part(table, match.AI, "eth")["cible"] == 0     # au-delà : un seul site ne suffit pas
    assert part(table, match.BLIND, "eth")["cible"] == 25
    play(table, btc=50, eth=50, blind=(50, 25), now=table.market.next_day())
    assert part(table, match.AI, "eth")["cible"] == 50
    play(table, btc=0, eth=50, blind=(50, 25), sources=[], now=table.market.next_day())
    assert part(table, match.AI)["qty"] == 0              # une baisse ne demande rien


def test_sites_are_counted_by_owner():
    def sites(*urls):
        return match.count_sites([f"https://{u}/x" for u in urls])

    assert sites("a.com", "www.a.com", "m.a.com", "news.a.com", "a.com.") == 1
    assert sites("bbc.co.uk", "www.ft.co.uk") == 2 and sites("gouv.qc.ca", "www.lautorite.qc.ca") == 2
    assert sites() == 0


def test_seven_days_between_two_increases_even_after_a_sale(table):
    seen, asked = [], [25, 50, 0, 25, 50, 50, 50, 50, 50]
    for target in asked:
        play(table, btc=target)
        seen.append(part(table, match.AI)["cible"])
        table.market.next_day()
    assert seen == [25, 25, 0, 0, 0, 0, 0, 50, 50]


def test_a_rise_already_made_by_the_price_is_not_a_purchase():
    """25 % devenus 55 % par la montée du prix : passer à 50 % n'achète rien."""
    account = match.new_state("x")["comptes"][match.AI]
    account["parts"]["btc"].update(cash=450.0, qty=5.5, cible=25)
    match.move_to(account, "btc", 50, match.Quotes(Market()), Costs(), NOW)
    assert account["parts"]["btc"] == {"cash": 450.0, "qty": 5.5, "cible": 50, "derniere_hausse": None}
    assert account["ordres"] == []


def test_decisions_respect_the_volatility_ceiling(table):
    df = table.market.frames["BTC/USD"]
    df.loc[df.index[-60::2], "close"] = 104.0  # environ 75 % de volatilité par an
    vol = match.signals(df)["vol"]
    assert 0.67 < vol < 1.0
    play(table, btc=100, eth=100, blind=(100, 100))
    for player in (match.AI, match.BLIND):
        assert part(table, player)["cible"] == 50 and part(table, player, "eth")["cible"] == 100


def test_a_wild_market_caps_the_share():
    assert [match.vol_ceiling(v) for v in (0.3, 0.5, 0.51, 0.85, 1.0, 2.1, float("nan"), 0)] == \
        [100, 100, 75, 50, 50, 0, 0, 0]
    account = match.new_state("x")["comptes"][match.AI]
    assert match.allowed_target(account, "btc", 100, 0.85, NOW, 2) == (50, "plafonnée à 50 % : marché trop agité")
    account["parts"]["btc"]["cible"] = 75  # déjà au-dessus : jamais de vente forcée
    assert match.allowed_target(account, "btc", 100, 0.85, NOW, 2)[0] == 75
    assert match.allowed_target(account, "btc", 25, 0.85, NOW, 0) == (25, "")
    assert match.allowed_target(account, "btc", 75, 0.85, NOW, 0) == (75, "")  # ne rien changer : aucun refus


def test_the_fee_budget_blocks_increases_only():
    account = match.new_state("x")["comptes"][match.AI]
    account["parts"]["btc"]["cible"] = 50
    account["ordres"] = [{"heure": (NOW - timedelta(days=d)).isoformat(), "frais": 30.0} for d in (400, 200, 10)]
    assert match.recent_fees(account, NOW) == 60  # celui de 400 jours ne compte plus
    assert match.allowed_target(account, "btc", 75, 0.3, NOW, 2)[0] == 50
    assert match.allowed_target(account, "btc", 0, 0.3, NOW, 2)[0] == 0
    account["ordres"][1]["frais"] = 20.0   # 50 USD : 5 % de 1 000, budget atteint
    assert match.allowed_target(account, "btc", 75, 0.3, NOW, 2)[0] == 50
    account["ordres"][1]["frais"] = 19.9
    assert match.allowed_target(account, "btc", 75, 0.3, NOW, 2)[0] == 75


def test_both_ai_stop_45_percent_below_their_peak(table):
    play(table, btc=100, eth=100, blind=(100, 100))
    table("jour", now=table.market.next_day(btc=200.0, eth=20.0))   # nouveau sommet
    table("jour", now=table.market.next_day(btc=112.0, eth=11.2))   # -44 %
    accounts = table.book.load()["comptes"]
    assert not accounts[match.AI]["arret"] and not accounts[match.BLIND]["arret"]
    table("jour", now=table.market.next_day(btc=109.0, eth=10.9))   # -45,5 % : au-dessus du départ
    accounts = table.book.load()["comptes"]
    for player in (match.AI, match.BLIND):
        assert accounts[player]["arret"] and all(p["qty"] == 0 for p in accounts[player]["parts"].values())
    table("avis", "--btc", "25", "--eth", "0")
    assert table(*after_news(btc=25)) == 0
    assert part(table, match.AI)["cible"] == 0 and part(table, match.BLIND)["cible"] == 0
    assert part(table, match.HOLD)["cible"] == 100


def test_partial_moves_keep_the_accounts_balanced():
    account = match.new_state("x")["comptes"][match.AI]
    market = Market()
    costs = Costs()
    for target, px in ((50, 100.0), (100, 120.0), (25, 90.0), (0, 95.0)):
        market.price["BTC/USD"] = px
        p = account["parts"]["btc"]
        before, held = p["cash"] + p["qty"] * px, p["qty"] * px
        match.move_to(account, "btc", target, match.Quotes(market), costs, NOW)
        moved = abs(p["qty"] * px - held)
        after = p["cash"] + p["qty"] * px
        assert before - after == pytest.approx(moved * 0.0085, rel=0.02)
        assert p["cash"] >= 0 and p["qty"] >= 0
        assert p["qty"] * px / after == pytest.approx(target / 100, abs=0.01)
    assert len(account["ordres"]) == 4


def test_a_live_configuration_is_refused(table, capsys):
    table.config.write_text(table.config.read_text().replace("mode: paper", "mode: live"), encoding="utf-8")
    assert table("jour") == 2
    assert capsys.readouterr().err.startswith("Erreur du match")
    assert table.book.load() is None


@pytest.mark.parametrize("bad", ["a.com", "javascript:alert(1)", "https://"])
def test_a_bad_source_is_refused_before_the_journal(table, bad):
    assert play(table, sources=["--source", bad]) == 2
    assert [d["type"] for d in table.book.decisions()] == ["avis"]


def test_forecast_score_and_reference_account(table, capsys):
    play(table, btc=100, proba=("0.8", "0.3"))
    table("jour", now=table.market.next_day(btc=110.0, eth=9.6))  # une hausse, une baisse
    rows = table.book.accounts()
    score, count = match.brier(rows, table.book.decisions())
    assert count == 2 and score == pytest.approx((0.2 ** 2 + 0.3 ** 2) / 2)
    exposure = [float(r["exposition_ia"]) for r in rows]
    assert exposure[0] == pytest.approx(0.5, abs=0.01)  # la moitié BTC, investie à 100 %
    assert match.same_exposure(rows) == [pytest.approx(sum(exposure) / 2 * (0.10 - 0.04) / 2)]
    capsys.readouterr()
    assert table("bilan") == 0
    text = capsys.readouterr().out
    assert "0,065" in text and "Trop court pour conclure" in text and "Jugement" not in text


def test_a_forecast_made_during_the_day_does_not_count(table):
    late = NOW + timedelta(hours=2)
    play(table, proba=("1", "1"), now=late)
    table("jour", now=table.market.next_day(btc=110.0, eth=11.0))
    assert match.brier(table.book.accounts(), table.book.decisions()) is None


def test_worst_loss_is_measured_from_the_peak():
    assert match.max_loss([100, 120, 90, 130, 104]) == pytest.approx(0.25)
    assert match.max_loss([100, 110]) == 0


def history(days: int, ai_edge: float, bot_step: float = 0.0, blind_end: float = 1.0) -> list[dict[str, str]]:
    """Relevés fictifs : prix qui oscille, IA investie à moitié avec un avantage quotidien."""
    rows, price, ai, bot = [], 100.0, 1000.0, 1000.0
    for i in range(days + 1):
        if i:
            move = 0.02 if i % 2 else -0.0196
            price *= 1 + move
            ai *= 1 + move / 2 + ai_edge + (0.001 if i % 3 else -0.002)
            bot *= 1 + bot_step + (0.01 if i % 2 else -0.0099)
        day = pd.Timestamp("2026-12-22", tz="UTC") + pd.Timedelta(days=i)
        rows.append({"bougie": day.isoformat(), "prix_btc": price, "prix_eth": price, "bot": bot, match.AI: ai,
                     match.BLIND: ai * blind_end * 0.999, "exposition_ia": 0.5})
    return rows


def test_the_advantage_is_mean_over_uncertainty():
    rows = history(300, 0.0002)
    gaps = [0.0002 + (0.001 if i % 3 else -0.002) for i in range(1, 301)]
    s = pd.Series(gaps)
    assert match.advantage(rows) == pytest.approx(s.mean() / s.std() * 300 ** 0.5, rel=1e-6)
    values = pd.Series([r[match.AI] for r in rows])
    r = values.pct_change().dropna()
    assert match.sharpe(list(values)) == pytest.approx(r.mean() / r.std() * 365 ** 0.5)


def test_an_ai_that_never_invests_proves_nothing():
    rows = [{**r, match.AI: 1000.0, match.BLIND: 999.0, "exposition_ia": 0.0} for r in history(365, 0.0, -0.001)]
    assert match.advantage(rows) == 0
    assert "non concluant" in match.verdicts(rows)[0]


def test_verdicts_only_on_the_three_dates():
    assert match.verdicts(history(364, 0.001)) == []
    one = match.verdicts(history(365, 0.001))
    assert len(one) == 1 and one[0].startswith("Jugement à 12 mois : RÉUSSITE")
    later = match.verdicts(history(365, 0.001) + history(500, -0.01)[366:])
    assert later == one                                                     # figé à sa date
    assert len(match.verdicts(history(1095, 0.001))) == 3
    assert "non concluant" in match.verdicts(history(365, 0.0))[0]            # pas d'avantage
    assert "non concluant" in match.verdicts(history(365, 0.001, bot_step=0.05))[0]   # bot meilleur
    assert "non concluant" in match.verdicts(history(365, 0.001, blind_end=1.1))[0]   # nouvelles inutiles


def test_the_bot_account_starts_level_and_uses_the_same_prices(table):
    directory = table.config.parent / "etat"
    for symbol, cash, qty in (("btc-usd", 100.0, 4.0), ("eth-usd", 300.0, 0.0)):
        (directory / symbol).mkdir(parents=True)
        (directory / symbol / "state.json").write_text(json.dumps(
            {"mode": "paper", "symbol": symbol, "cash": cash, "qty": qty, "peak_equity": 500.0, "last_price": 1.0}))
    table("jour")
    assert float(table.book.accounts()[-1]["bot"]) == 1000
    table("jour", now=table.market.next_day(btc=200.0))
    assert float(table.book.accounts()[-1]["bot"]) == 1000 * (100 + 4 * 200 + 300) / 800


# --------------------------------------------------------------------------- #
# Scripts : l'état ne se perd jamais, quoi qu'il arrive
# --------------------------------------------------------------------------- #

TRIAL = Path(__file__).resolve().parents[1] / "essai-papier"
FAKE_PYTHON = """#!/usr/bin/env bash
# Remplace le bot et le match : chaque « jour » ou choix écrit une ligne d'état.
case "$*" in
  *"fonds jour"*) mkdir -p essai-papier/fonds; echo x >> essai-papier/fonds/etat.json; touch essai-papier/fonds/fonds.lock;
    exit "${FONDS_CODE:-0}";;
  *"bourse jour"*) mkdir -p essai-papier/bourse; echo x >> essai-papier/bourse/etat.json; touch essai-papier/bourse/bourse.lock;
    exit "${BOURSE_CODE:-0}";;
  *"match jour"*|*"match avis"*|*"match decider"*)
    mkdir -p essai-papier/match; echo "$*" >> essai-papier/match/decisions.jsonl; touch essai-papier/match/match.lock
    [ -n "${POUSSER:-}" ] && bash -c "$POUSSER" >/dev/null 2>&1
    exit "${MATCH_CODE:-0}";;
esac
exit 0
"""


@pytest.fixture
def cloud(tmp_path):
    """Un « GitHub » local et des machines neuves, chacune un clone."""
    if not shutil.which("bash") or not shutil.which("git"):
        pytest.skip("bash et git requis")
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1", "ESSAI_BRANCHE": "essai",
           "ESSAI_ATTENTES": "0 0", **{f"GIT_{w}_{k}": "t@t" for w in ("AUTHOR", "COMMITTER") for k in ("NAME", "EMAIL")}}

    def git(*args, cwd):
        return subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True, text=True, check=True).stdout

    seed = tmp_path / "seed"
    shutil.copytree(TRIAL, seed / "trading-bot" / "essai-papier", ignore=shutil.ignore_patterns("etat", "match", "fonds", "krach", "bourse"))
    (seed / "trading-bot" / ".gitignore").write_text(".venv/\nmatch.lock\nfonds.lock\n")
    (seed / "autre.txt").write_text("x\n")
    git("init", "-q", "-b", "essai", cwd=seed)
    git("add", "-A", cwd=seed)
    git("commit", "-q", "-m", "départ", cwd=seed)
    git("clone", "-q", "--bare", str(seed), str(tmp_path / "gh.git"), cwd=tmp_path)

    class Cloud:
        remote = tmp_path / "gh.git"
        count = 0

        def machine(self) -> Path:
            self.count += 1
            root = tmp_path / f"m{self.count}"
            git("clone", "-q", str(self.remote), str(root), cwd=tmp_path)
            python = root / "trading-bot" / ".venv" / "bin" / "python"
            python.parent.mkdir(parents=True)
            python.write_text(FAKE_PYTHON)
            python.chmod(0o755)
            return root

        def run(self, root: Path, script: str, *args: str, **extra: str):
            return subprocess.run(["bash", str(root / "trading-bot" / "essai-papier" / script), *args], cwd=root,
                                  env={**env, **extra}, capture_output=True, text=True, timeout=60)

        def saved(self) -> list[str]:
            """Ce que GitHub a gardé du journal."""
            text = git("show", "essai:trading-bot/essai-papier/match/decisions.jsonl", cwd=self.remote)
            return [line.split("tradebot.match ")[1] for line in text.splitlines()]

    Cloud.git = staticmethod(git)
    return Cloud()


def test_a_failed_decision_is_still_saved(cloud):
    root = cloud.machine()
    assert cloud.run(root, "passage.sh").returncode == 0
    assert cloud.run(root, "decision.sh", "decider", "--btc", "50", MATCH_CODE="2").returncode == 2
    assert cloud.saved() == ["jour", "decider --btc 50"]
    assert "match.lock" not in cloud.git("ls-files", cwd=root)
    assert cloud.run(root, "decision.sh", "autre").returncode == 3


def test_the_funds_account_is_saved_and_its_failure_reported(cloud):
    root = cloud.machine()
    assert cloud.run(root, "passage.sh").returncode == 0
    assert cloud.run(root, "passage.sh", FONDS_CODE="2").returncode == 2
    saved = cloud.git("ls-tree", "-r", "--name-only", "essai", cwd=cloud.remote)
    assert "essai-papier/fonds/etat.json" in saved and ".lock" not in saved
    assert cloud.saved() == ["jour", "jour"]  # le match a quand même joué
    with (root / "trading-bot/essai-papier/fonds/etat.json").open("a") as f:
        f.write("interrompu\n")
    assert cloud.run(root, "passage.sh").returncode == 0


def test_the_stock_account_is_saved_and_its_failure_reported(cloud):
    root = cloud.machine()
    assert cloud.run(root, "passage.sh", BOURSE_CODE="2").returncode == 2
    saved = cloud.git("ls-tree", "-r", "--name-only", "essai", cwd=cloud.remote)
    assert "essai-papier/bourse/etat.json" in saved and "bourse.lock" not in saved
    assert cloud.saved() == ["jour"]  # le match a quand même joué
    with (root / "trading-bot/essai-papier/bourse/etat.json").open("a") as f:
        f.write("interrompu\n")
    assert cloud.run(root, "passage.sh").returncode == 0


def test_an_interrupted_pass_is_picked_up(cloud):
    root = cloud.machine()
    cloud.run(root, "passage.sh")
    with (root / "trading-bot/essai-papier/match/decisions.jsonl").open("a") as f:
        f.write("python -m tradebot.match interrompu\n")  # tué avant le commit
    assert cloud.run(root, "passage.sh").returncode == 0
    assert cloud.saved() == ["jour", "interrompu", "jour"]


def test_a_failed_push_is_sent_by_the_next_command(cloud):
    root = cloud.machine()
    cloud.run(root, "passage.sh")
    hidden = cloud.remote.with_name("panne.git")
    result = cloud.run(root, "decision.sh", "avis", POUSSER=f"mv {cloud.remote} {hidden}")
    assert result.returncode == 3 and "non enregistré" in result.stderr
    hidden.rename(cloud.remote)
    assert cloud.run(root, "decision.sh", "avis", MATCH_CODE="2").returncode == 2
    assert cloud.saved()[:2] == ["jour", "avis"]


def test_work_pushed_meanwhile_does_not_block_the_trial(cloud):
    root, other = cloud.machine(), cloud.machine()
    push = f"cd {other} && echo y >> autre.txt && git commit -qam autre && git push -q origin essai"
    assert cloud.run(root, "passage.sh", POUSSER=push).returncode == 0
    assert cloud.saved() == ["jour"]
    assert cloud.git("show", "essai:autre.txt", cwd=cloud.remote) == "x\ny\n"


def test_a_machine_left_behind_starts_from_the_latest_state(cloud):
    first, late = cloud.machine(), cloud.machine()
    assert cloud.run(first, "passage.sh").returncode == 0
    assert cloud.run(late, "passage.sh").returncode == 0
    assert cloud.saved() == ["jour", "jour"]


def test_a_git_failure_is_never_reported_as_success(cloud):
    root = cloud.machine()
    result = cloud.run(root, "passage.sh", POUSSER=f"touch {root}/.git/index.lock")
    assert result.returncode == 3 and "ESSAI ARRÊTÉ" in result.stderr


def test_the_trial_refuses_real_money_and_foreign_changes(cloud):
    root = cloud.machine()
    (root / "autre.txt").write_text("modifié\n")
    assert cloud.run(root, "passage.sh").returncode == 3
    cloud.git("checkout", "-q", "autre.txt", cwd=root)
    config = root / "trading-bot/essai-papier/essai.yaml"
    config.write_text(config.read_text(encoding="utf-8").replace("\nmode: paper", "\nmode: live"), encoding="utf-8")
    result = cloud.run(root, "passage.sh")
    assert result.returncode == 3 and "mode papier" in result.stderr
