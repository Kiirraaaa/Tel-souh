"""Essai des fonds en bourse : calendrier, ordre du lendemain, stop du soir, rejeu."""

import math
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest

from tradebot import fonds, match
from tradebot.backtest import Costs, run_backtest
from tradebot.risk import RiskLimits
from tradebot.strategies import build_strategy

from conftest import make_candles

FUND = fonds.Fund("TEST", "test", 0.01, 0.0)
LIMITS = RiskLimits()


def day(text):
    return pd.Timestamp(text, tz="UTC")


def donchian():
    return build_strategy("donchian", "1d", {})


# --------------------------------------------------------------------------- #
# Bourse de Toronto
# --------------------------------------------------------------------------- #

def test_the_toronto_calendar():
    closed = ["2026-01-01", "2026-02-16", "2026-04-03", "2026-05-18", "2026-07-01", "2026-08-03", "2026-09-07",
              "2026-10-12", "2026-12-25", "2026-12-28", "2021-12-27", "2021-12-28", "2022-01-03", "2022-12-26",
              "2022-12-27", "2026-12-26", "2026-12-27"]
    assert not any(fonds.is_open(day(d)) for d in closed)
    # Ouverte alors que New York est fermée, et la veille de Noël.
    assert all(fonds.is_open(day(d)) for d in ["2026-11-26", "2026-07-03", "2026-12-24", "2026-12-29", "2027-01-04"])


def test_the_order_time_follows_daylight_saving():
    assert fonds.order_time(day("2026-12-22")) == pd.Timestamp("2026-12-22 15:00", tz="UTC")
    assert fonds.order_time(day("2026-07-02")) == pd.Timestamp("2026-07-02 14:00", tz="UTC")


def test_the_session_price_is_the_open_at_ten():
    index = pd.date_range("2026-12-22", periods=96, freq="30min", tz="UTC")
    bars = pd.DataFrame({"open": np.arange(96.0)}, index=index)
    assert fonds.session_price(bars, day("2026-12-22")) == 30
    hole = bars.drop(index[30:33])
    assert fonds.session_price(hole, day("2026-12-22")) == 33
    assert fonds.session_price(bars.drop(index[30:42]), day("2026-12-22")) is None  # séance finie
    assert fonds.session_price(bars, day("2026-12-24")) is None                      # pas encore là
    weekend = bars.set_axis(index + pd.Timedelta(days=4))
    assert fonds.session_price(weekend, day("2026-12-26")) is None                   # samedi


# --------------------------------------------------------------------------- #
# Une journée
# --------------------------------------------------------------------------- #

class Script:
    """Stratégie jouée d'avance : (part visée, stop) à chaque clôture."""

    def __init__(self, *steps):
        self.steps, self.seen = list(steps), []

    def decide(self, row, ctx):
        self.seen.append((ctx.in_position, ctx.stopped_out))
        ctx.memory["jours"] = ctx.memory.get("jours", 0) + 1
        target, stop = self.steps.pop(0)
        return type("S", (), {"target_exposure": target, "stop_price": stop, "reason": "essai"})()


def live(part, script, date, low=100.0, close=100.0, price=None, fund=FUND, **how):
    return fonds.play_day(part, fund, script, LIMITS, day(date), {"low": low, "close": close}, price, **how)


def test_the_order_written_in_the_evening_is_filled_the_next_morning():
    part, script = fonds.new_part(1000.0), Script((0.5, 90.0), (0.5, 90.0))
    assert live(part, script, "2026-12-21") is None
    assert part["ordre"] == {"sens": "achat", "montant": 500.0, "raison": "essai"} and part["qty"] == 0
    done = live(part, script, "2026-12-22", price=110.0)
    assert done["cours"] == pytest.approx(110 * 1.01) and done["montant"] == pytest.approx(500)
    assert part["cash"] == pytest.approx(500) and part["qty"] == pytest.approx(500 / (110 * 1.01))
    assert done["cout"] == pytest.approx(part["qty"] * 1.10)
    assert part["ordre"] is None and script.seen == [(False, False), (True, False)]
    assert part["memoire"] == {"jours": 2}


def test_a_stop_hit_at_night_is_sold_at_the_next_session():
    part, script = fonds.new_part(1000.0), Script((1.0, 90.0), (1.0, 90.0), (0.0, None), (0.0, None))
    live(part, script, "2026-12-21")
    live(part, script, "2026-12-22", price=100.0)
    assert live(part, script, "2026-12-23", low=89.0, close=95.0) is None  # rien n'est vendu au stop
    assert part["qty"] > 0 and part["ordre"]["sens"] == "vente" and part["ordre"]["raison"] == "stop touché"
    assert script.seen[-1] == (False, True)
    done = live(part, script, "2026-12-24", low=70.0, close=80.0, price=80.0)
    assert done["cours"] == pytest.approx(80 * 0.99) and part["qty"] == 0


def test_no_order_is_written_before_a_closed_day():
    part, script = fonds.new_part(1000.0), Script(*[(1.0, 90.0)] * 5)
    for date in ("2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"):  # Noël, fin de semaine, lundi férié
        live(part, script, date)
        assert part["ordre"] is None
    live(part, script, "2026-12-28")
    assert part["ordre"]["montant"] == 1000


def test_a_late_pass_keeps_the_signal_for_the_next_evening():
    part, script = fonds.new_part(1000.0), Script((1.0, 90.0), (1.0, 95.0))
    live(part, script, "2026-12-21", send=False)
    assert part["ordre"] is None and part["signal"] and part["stop"] == 90
    live(part, script, "2026-12-22")
    assert part["ordre"]["sens"] == "achat"


def test_an_entry_missed_in_the_evening_is_not_taken_afterwards():
    part, script = fonds.new_part(1000.0), Script((1.0, 90.0), (0.0, None))
    live(part, script, "2026-12-21", missed=True)
    assert part["ordre"] is None and not part["signal"] and part["stop"] is None
    live(part, script, "2026-12-22")
    assert script.seen[-1] == (False, False) and part["ordre"] is None


def test_a_signal_already_on_survives_a_missed_evening():
    part, script = fonds.new_part(1000.0), Script((1.0, 90.0), (1.0, 95.0), (1.0, 95.0))
    live(part, script, "2026-12-25")               # cassure un jour férié : achat reporté
    live(part, script, "2026-12-26", missed=True)
    assert part["signal"] and part["stop"] == 95 and part["ordre"] is None
    live(part, script, "2026-12-28")
    assert part["ordre"]["sens"] == "achat"


def test_a_partial_sale_keeps_the_rest():
    part, script = fonds.new_part(1000.0), Script((1.0, 1.0), (1.0, 1.0), (0.5, 1.0), (0.5, 1.0))
    live(part, script, "2026-12-14")
    live(part, script, "2026-12-15", price=100.0)
    held = part["qty"]
    live(part, script, "2026-12-16")
    live(part, script, "2026-12-17", price=100.0)
    assert part["qty"] == pytest.approx(held / 2) and part["ordre"] is None


def test_the_circuit_breaker_sells_and_stays_out():
    part, script = fonds.new_part(1000.0), Script(*[(1.0, 1.0)] * 5)
    live(part, script, "2026-12-14")
    live(part, script, "2026-12-15", price=100.0)
    live(part, script, "2026-12-16", close=56.0)
    assert part["arret"] is None and part["sommet"] == 1000
    live(part, script, "2026-12-17", close=54.0)
    assert part["arret"] == "2026-12-17" and part["ordre"]["raison"] == "coupe-circuit"
    live(part, script, "2026-12-18", close=54.0, price=54.0)
    assert part["qty"] == 0 and part["ordre"] is None


def test_the_circuit_breaker_counts_from_the_peak():
    part, script = fonds.new_part(1000.0), Script(*[(1.0, 1.0)] * 4)
    live(part, script, "2026-12-14")
    live(part, script, "2026-12-15", price=100.0, close=200.0)
    live(part, script, "2026-12-16", close=105.0)   # −47 % depuis le sommet, mais au-dessus du départ
    assert part["arret"] == "2026-12-16"


def test_the_yearly_fee_is_charged_every_day():
    part = {**fonds.new_part(0.0), "qty": 10.0, "sommet": 1000.0}
    fund = fonds.Fund("T", "t", 0.0, 0.10)
    script = Script(*[(1.0, 1.0)] * 365)
    for d in pd.date_range("2026-01-01", periods=365, tz="UTC"):
        fonds.play_day(part, fund, script, LIMITS, d, {"low": 100.0, "close": 100.0}, None)
    assert part["qty"] == pytest.approx(10 * math.exp(-0.10))


# --------------------------------------------------------------------------- #
# Rejeu
# --------------------------------------------------------------------------- #

def bars_at_open(df):
    """Une bougie par jour à 10 h, au cours d'ouverture du jour."""
    return pd.DataFrame({"open": df["open"].to_numpy()}, index=[fonds.order_time(d) for d in df.index])


def test_the_replay_matches_the_backtest_when_the_market_never_closes(monkeypatch):
    """Bourse toujours ouverte, ordres à l'ouverture, aucun stop touché, aucun
    frais de fonds : le rejeu doit redonner le backtest, au centime près."""
    monkeypatch.setattr(fonds, "is_open", lambda d: True)
    df = make_candles(400, seed=3, drift=0.02, vol=0.03)
    start = df.index[60]
    equity, orders = fonds.replay(df, bars_at_open(df), FUND, donchian(), LIMITS, 1000.0, start, df.index[-1])
    result = run_backtest(df, donchian(), Costs(0.0, 0.01), LIMITS, 1000.0, start_at=start)
    stop = result.trades.loc[result.trades["reason"] == "stop déclenché", "time"]
    until = stop.iloc[0] - pd.Timedelta(days=1) if len(stop) else df.index[-1]
    assert (until - start).days > 60 and result.exposure[start:until].max() > 0.5
    pd.testing.assert_series_equal(equity[:until], result.equity[start:until], check_names=False, check_freq=False)


def test_the_replay_never_sees_the_future():
    df = make_candles(500, seed=5, vol=0.04)
    start, cut = df.index[80], df.index[350]
    _, orders = fonds.replay(df, bars_at_open(df), FUND, donchian(), LIMITS, 1000.0, start, df.index[-1])
    other = df.copy()
    other.loc[other.index > cut, ["open", "high", "low", "close"]] *= 3
    _, changed = fonds.replay(other, bars_at_open(other), FUND, donchian(), LIMITS, 1000.0, start, df.index[-1])
    before = f"{cut:%Y-%m-%d}"
    assert [o for o in orders if o["seance"] <= before] == [o for o in changed if o["seance"] <= before]
    assert any(o["seance"] <= before for o in orders) and orders != changed
    assert all(fonds.is_open(day(o["seance"])) for o in orders)


# --------------------------------------------------------------------------- #
# L'essai du soir
# --------------------------------------------------------------------------- #

NOW = datetime(2026, 12, 22, 0, 20, tzinfo=timezone.utc)


class Market:
    """Bitcoin en cassure de canal le 21 décembre, ether immobile."""

    def __init__(self):
        self.now, self.days = NOW, {}
        index = pd.date_range(end=day("2026-12-21"), periods=420, name="time")
        for s, p in (("BTC/USD", 100.0), ("ETH/USD", 10.0)):
            df = pd.DataFrame({"open": p, "high": p * 1.02, "low": p * 0.98, "close": p, "volume": 1.0}, index=index)
            df.loc[df.index[::2], "close"] = p * 1.01
            df.iloc[-1, 3] = p
            self.days[s] = df
        self.days["BTC/USD"].iloc[-1] = [100.0, 105.0, 100.0, 104.0, 1.0]
        self.morning = {"BTC/USD": 110.0, "ETH/USD": 10.0}
        self.asked, self.tick = [], {}

    def next_day(self, low=None, close=104.0):
        self.now += timedelta(days=1)
        for s, df in self.days.items():
            c = close if s == "BTC/USD" else 10.0
            df.loc[df.index[-1] + pd.Timedelta(days=1)] = [c, c, low if low and s == "BTC/USD" else c, c, 1.0]

    def fetch_ticker(self, symbol):
        p = self.tick.get(symbol) or float(self.days[symbol]["close"].iloc[-1])
        return {"bid": p, "ask": p, "last": p}

    def fetch_ohlcv(self, symbol, timeframe, limit=None):
        self.asked.append((symbol, timeframe))
        if timeframe == "30m":
            times = pd.date_range(end=pd.Timestamp(self.now).floor("30min"), periods=limit, freq="30min")
            p = self.morning[symbol]
            return [[int(t.timestamp() * 1000), p, p, p, p, 1.0] for t in times]
        df = self.days[symbol]
        rows = [[int(t.timestamp() * 1000), *map(float, r)] for t, r in zip(df.index, df.to_numpy())]
        return [*rows, [rows[-1][0] + 86_400_000, 1.0, 1000.0, 1.0, 999.0, 1.0]][-limit:]  # bougie en cours


@pytest.fixture
def trial(tmp_path):
    config = tmp_path / "essai.yaml"
    config.write_text("mode: paper\nexchange: {id: kraken, timeframe: 1d}\nstate_dir: etat\n"
                      "defaults: {strategy: {name: donchian}}\n"
                      "bots:\n  - {symbol: BTC/USD, capital: 500}\n  - {symbol: ETH/USD, capital: 500}\n",
                      encoding="utf-8")
    market = Market()

    def run(*args):
        return fonds.main(["--essai", str(config), "--dossier", str(tmp_path / "fonds"), *args], market, market.now)

    run.market, run.config, run.book, run.dir = market, config, fonds.Book(tmp_path / "fonds"), tmp_path
    return run


def test_a_full_evening_then_the_purchase(trial, capsys):
    assert trial("jour") == 0
    text = capsys.readouterr().out.replace("\xa0", " ")
    assert "ACHETER pour" in text and "FBTC" in text and "consigne pour le 22/12/2026" in text
    assert "FETH (ether, 0 % investi) : rien à faire. Achat si une clôture dépasse" in text
    order = trial.book.load()["parts"]["btc"]["ordre"]
    trial.market.next_day()
    assert trial("jour") == 0
    assert "Séance du 22/12/2026 : acheté pour" in capsys.readouterr().out
    (row,) = trial.book.rows(trial.book.orders_path)
    assert float(row["cours"]) == pytest.approx(110 * 1.0023) and float(row["montant"]) == pytest.approx(order["montant"])
    assert ("ETH/USD", "30m") not in trial.market.asked  # rien à acheter, rien à demander
    first, last = trial.book.rows(trial.book.accounts_path)
    assert float(first["fonds"]) == 1000 and float(last["fonds"]) < 1000 and first["bot_kraken"] == ""
    assert trial("bilan") == 0
    assert "1 ordre(s)" in capsys.readouterr().out


def test_a_second_pass_the_same_evening_changes_nothing(trial, capsys):
    trial("jour")
    first, before = capsys.readouterr().out, trial.book.state_path.read_text()
    assert trial("jour") == 0
    assert capsys.readouterr().out == first and trial.book.state_path.read_text() == before
    assert len(trial.book.rows(trial.book.accounts_path)) == 1


def test_a_pass_after_the_session_opened_gives_no_order_for_it(trial, capsys):
    trial.market.now = datetime(2026, 12, 22, 15, 1, tzinfo=timezone.utc)   # 10 h 01 à Toronto
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "trop tard" in text and "ACHETER" not in text and trial.book.load()["parts"]["btc"]["ordre"] is None
    trial.market.now = NOW
    trial.market.next_day()
    assert trial("jour") == 0
    assert "ACHETER pour" in capsys.readouterr().out and trial.book.rows(trial.book.orders_path) == []


def test_a_second_late_pass_does_not_contradict_the_order(trial, capsys):
    trial("jour")
    trial.market.now = datetime(2026, 12, 22, 15, 1, tzinfo=timezone.utc)
    capsys.readouterr()
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "reste la même" in text and "trop tard" not in text and "ACHETER pour" in text


def test_the_text_announces_what_waits_for_the_next_session(trial, capsys):
    """Cassure puis stop touché avant un jour fermé : la suite est annoncée."""
    trial.market.days = {s: df.set_axis(df.index + pd.Timedelta(days=3)) for s, df in trial.market.days.items()}
    trial.market.now += timedelta(days=3)          # soir du 24 décembre, bourse fermée le 25
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "bourse fermée" in text and "achat à la prochaine séance" in text and "Sortie si" not in text
    for _ in range(5):                             # 25 au 29 : achat le 29
        trial.market.next_day()
        assert trial("jour") == 0
    assert trial.book.load()["parts"]["btc"]["qty"] > 0
    trial.market.next_day()                        # 30
    trial("jour")
    trial.market.next_day(low=50.0)                # 31 : stop touché, bourse fermée le 1er janvier
    capsys.readouterr()
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "vente à la prochaine séance" in text and "Achat si une clôture dépasse 1" not in text.split("FETH")[0]


def test_both_accounts_are_valued_at_the_price_of_the_pass(trial):
    trial("jour")
    trial.market.next_day()
    trial("jour")
    trial.market.next_day()
    trial.market.tick["BTC/USD"] = 208.0           # le double de la clôture
    trial("jour")
    parts, row = trial.book.load()["parts"], trial.book.rows(trial.book.accounts_path)[-1]
    expected = parts["btc"]["cash"] + parts["btc"]["qty"] * 208 + parts["eth"]["cash"]
    assert float(row["fonds"]) == pytest.approx(expected, abs=1e-3) and float(row["btc"]) == 208


def test_missed_evenings_are_caught_up(trial, capsys):
    trial("jour")
    trial.market.next_day()
    trial.market.next_day(low=50.0)   # stop touché une soirée manquée
    capsys.readouterr()
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "Séance du 22/12/2026 : acheté" in text and "TOUT VENDRE" in text
    trial.market.morning["BTC/USD"] = 60.0
    trial.market.next_day(close=60.0)
    trial("jour")
    orders = trial.book.rows(trial.book.orders_path)
    assert [(o["seance"], o["sens"]) for o in orders] == [("2026-12-22", "achat"), ("2026-12-24", "vente")]
    assert trial.book.load()["parts"]["btc"]["qty"] == 0


def test_a_sale_missed_in_the_evening_is_not_made_up(trial):
    trial("jour")
    trial.market.next_day(low=50.0)   # stop touché le 22, soirée manquée
    trial.market.next_day()
    assert trial("jour") == 0
    assert [o["sens"] for o in trial.book.rows(trial.book.orders_path)] == ["achat"]
    assert trial.book.load()["parts"]["btc"]["ordre"]["sens"] == "vente"


def test_a_missing_candle_stops_the_evening(trial, capsys):
    trial("jour")
    before = trial.book.state_path.read_text()
    for _ in range(3):
        trial.market.next_day()
    trial.market.days["ETH/USD"] = trial.market.days["ETH/USD"].drop(day("2026-12-23"))
    assert trial("jour") == 2
    assert "23/12/2026 absente pour ETH/USD" in capsys.readouterr().err
    assert trial.book.state_path.read_text() == before


def test_an_order_without_a_price_is_dropped_and_rewritten(trial, capsys):
    trial("jour")
    for _ in range(16):  # plus de 15 jours d'absence : les bougies de 30 minutes ne remontent pas si loin
        trial.market.next_day()
    capsys.readouterr()
    assert trial("jour") == 0
    text = capsys.readouterr().out
    assert "introuvable" in text and "ACHETER pour" in text
    assert trial.book.rows(trial.book.orders_path) == []


def test_a_crash_while_saving_leaves_no_duplicate(trial, monkeypatch):
    trial("jour")
    trial.market.next_day()
    real = fonds.Book._replace
    monkeypatch.setattr(fonds.Book, "_replace", staticmethod(lambda *a: (_ for _ in ()).throw(OSError("disque plein"))))
    assert trial("jour") == 2
    monkeypatch.setattr(fonds.Book, "_replace", staticmethod(real))
    assert trial("jour") == 0
    assert len(trial.book.rows(trial.book.orders_path)) == 1 and len(trial.book.rows(trial.book.accounts_path)) == 2


def test_the_kraken_bot_starts_level(trial):
    for name, cash in (("btc-usd", 700.0), ("eth-usd", 500.0)):
        folder = trial.dir / "etat" / name
        folder.mkdir(parents=True)
        symbol = name.upper().replace("-", "/")
        store = match.StateStore(folder)
        store.init("paper", symbol, cash)
    trial("jour")
    assert float(trial.book.rows(trial.book.accounts_path)[-1]["bot_kraken"]) == 1000


def test_real_money_and_other_portfolios_are_refused(trial, capsys):
    text = trial.config.read_text(encoding="utf-8")
    trial.config.write_text(text.replace("mode: paper", "mode: live"), encoding="utf-8")
    assert trial("jour") == 2
    assert "argent fictif" in capsys.readouterr().err
    trial.config.write_text(text.replace("  - {symbol: ETH/USD, capital: 500}\n", ""), encoding="utf-8")
    assert trial("jour") == 2 and "exactement deux bots" in capsys.readouterr().err
    assert not trial.book.state_path.exists()


def test_the_replay_command(trial, tmp_path, capsys):
    data = tmp_path / "data"
    data.mkdir()
    for i, c in enumerate(("BTC", "ETH")):
        df = make_candles(300, seed=i, drift=0.004, vol=0.03)
        df.to_csv(data / f"{c}USDT-1d.csv", index_label="time")
        bars = df.set_axis([fonds.order_time(d) for d in df.index])
        bars.to_csv(data / f"{c}USDT-30m.csv", index_label="time")
    start = f"{df.index[100]:%Y-%m-%d}"
    assert trial("rejouer", "--donnees", str(data), "--debut", start) == 0
    text = capsys.readouterr().out
    assert "Fonds en bourse :" in text and "Kraken :" in text and "par an" in text
    assert trial("rejouer", "--donnees", str(data), "--debut", start, "--cout", "0.05") == 0
    dearer = capsys.readouterr().out
    assert trial("rejouer", "--donnees", str(data), "--debut", "2020-01-10") == 2
    assert "trop tôt" in capsys.readouterr().err
    assert text.splitlines()[1] != dearer.splitlines()[1] and text.splitlines()[2] == dearer.splitlines()[2]
