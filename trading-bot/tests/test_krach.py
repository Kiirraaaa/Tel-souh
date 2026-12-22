"""Essai des krachs éclairs : signal, achat-revente, vrais échanges, passages du soir, rejeu."""

from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest

from tradebot import fonds, krach, match
from tradebot.backtest import run_backtest
from tradebot.fonds import FundError
from tradebot.portfolio import load_portfolio
from tradebot.state import file_lock

from conftest import make_candles

STEP = krach.STEP
BOT = load_portfolio(match.ROOT / "essai-papier" / "essai.yaml").bots[0]
T0 = pd.Timestamp("2026-12-01", tz="UTC")


def calm(n, start=T0, price=100.0, volume=1.0):
    index = pd.date_range(start, periods=n, freq=STEP)
    return pd.DataFrame({"open": price, "high": price, "low": price, "close": price, "volume": volume}, index=index)


def crash(bars, i, drop=0.10, volume=200.0, after=None):
    """Chute pendant la bougie `i` ; le prix reste ensuite à `after` (sinon en bas)."""
    bars = bars.copy()
    low = bars["close"].iloc[i - 1] * (1 - drop)
    bars.iloc[i, 2:] = [low, low, volume]
    bars.iloc[i + 1:, :4] = low if after is None else after
    return bars


def hourly(bars):
    g = bars.resample("1h")
    return pd.DataFrame({"open": g["open"].first(), "high": g["high"].max(), "low": g["low"].min(),
                         "close": g["close"].last(), "volume": g["volume"].sum()})


def long_history(volume=1.0):
    """30 jours calmes avant T0 : le volume habituel de 2 heures est 24 x volume."""
    return hourly(calm(30 * 288, T0 - pd.Timedelta(days=30), volume=volume))


def table(bars):
    return krach.watch(bars, pd.concat([long_history(), hourly(bars)]))


def at_open(_t, open_, _side, _value):
    return open_


# --------------------------------------------------------------------------- #
# Le signal
# --------------------------------------------------------------------------- #

def test_a_crash_needs_a_deep_fall_and_a_huge_volume():
    def alerts(**how):
        found = table(crash(calm(100), 50, **how))
        return list(found.index[found["signal"]])
    assert alerts()[0] == T0 + 50 * STEP                   # vu à la clôture de la bougie de la chute
    assert len(alerts()) == 24                             # tant que le haut d'avant est dans les 2 heures
    assert alerts(drop=0.079) == [] and alerts(drop=0.081) != []
    assert alerts(volume=5 * 24 - 23 - 1) == [] and alerts(volume=5 * 24 - 23 + 1) != []


def test_the_usual_volume_only_counts_finished_hours():
    index = pd.date_range(T0, periods=36, freq=STEP)
    hours = long_history()
    hours.loc[T0:] = np.nan
    busy = pd.concat([hours, hourly(calm(24, volume=1000.0))])
    usual = krach.usual_volume(busy, index)
    assert usual.iloc[:23].eq(24.0).all()                  # deux heures folles ne déplacent pas la médiane
    half = pd.concat([hours.iloc[-300:], hourly(calm(400 * 12, volume=1000.0))])
    late = krach.usual_volume(half, pd.date_range(T0, periods=400 * 12, freq=STEP)).dropna()
    assert late.index[0] == T0 + pd.Timedelta(hours=480 - 299) - STEP   # 480 sommes de 2 heures


def test_no_alert_without_two_hours_of_history():
    assert not table(crash(calm(60), 20))["signal"].iloc[:23].any()


def test_the_alert_never_sees_the_future():
    bars = crash(calm(300), 120)
    changed = bars.copy()
    changed.iloc[131:] *= 7
    a, b = table(bars).iloc[:131], table(changed).iloc[:131]
    assert a["signal"].any()
    pd.testing.assert_frame_equal(a, b)


# --------------------------------------------------------------------------- #
# Achat et revente
# --------------------------------------------------------------------------- #

def test_the_purchase_and_the_sale_four_hours_after_the_last_alert():
    bars = crash(calm(200), 50)
    bars.iloc[80:, :4] = 95.0
    part, seen = krach.new_part(500.0), table(bars)
    (trade,), story = krach.play(part, "btc", seen, 0.008, at_open)
    alerts = seen.index[seen["signal"]]
    assert pd.Timestamp(trade["achat"]) == alerts[0] + STEP
    assert pd.Timestamp(trade["vente"]) == alerts[-1] + pd.Timedelta(hours=4) + STEP
    assert trade["prix_achat"] == 90 and trade["prix_vente"] == 95 and trade["mise"] == 500
    assert trade["gain"] == pytest.approx(500 / 1.008 / 90 * 95 * 0.992 - 500)
    assert part["facteur"] == pytest.approx(1 + trade["gain"] / 500) and part["achat"] is None and part["signaux"] == [] and not part["essaye"]
    assert len(story) == 2 and "acheté" in story[0] and "revendu" in story[1]


def test_playing_in_pieces_changes_nothing():
    """Un passage par soir ou un seul à la fin : mêmes ordres, même résultat."""
    seen = table(crash(crash(calm(900), 70), 500, after=70.0))
    whole, pieces = krach.new_part(500.0), krach.new_part(500.0)
    trades = krach.play(whole, "btc", seen, 0.008, at_open)[0]
    for cut in (72, 1, 47, 130, 0, 650):
        done, seen = krach.play(pieces, "btc", seen.iloc[:cut], 0.008, at_open)[0], seen.iloc[cut:]
        assert done == trades[:len(done)]
        trades = trades[len(done):]
    assert trades == [] and pieces == whole


def test_the_second_crash_plays_the_first_gain_too():
    bars = crash(calm(900), 70)
    bars.iloc[80:, :4] = 120.0
    trades, _ = krach.play(part := krach.new_part(500.0), "btc", table(crash(bars, 500)), 0.01, at_open)
    assert len(trades) == 2 and trades[1]["gain"] < 0 and trades[0]["gain"] == pytest.approx(500 / 1.01 / 90 * 120 * 0.99 - 500)
    assert trades[1]["mise"] == pytest.approx(500 + trades[0]["gain"])
    assert krach.profit(part, 0.0) == pytest.approx(sum(t["gain"] for t in trades))


def test_money_lost_in_a_crash_is_not_invested_again_by_the_bot():
    """Un krach joué avec 40 % du compte perd 10 % : le compte perd 4 %, et ce
    qui suit (gains, pertes, achats du bot) porte sur les 96 % qui restent."""
    bars = crash(calm(200), 50, after=100.0)
    bars.iloc[80:, :4] = 90.0
    part = {**krach.new_part(500.0), "libre": 200.0}
    (trade,), _ = krach.play(part, "btc", table(bars), 0.0, at_open)
    assert trade["gain"] == pytest.approx(-20) and part["facteur"] == pytest.approx(0.96)
    part["libre"], part["total"] = 0.0, 1000.0             # le bot a tout investi, puis doublé
    assert krach.profit(part, 0.0) == pytest.approx(-40)


@pytest.mark.parametrize("free, bought", [(100.0, True), (99.0, False), (0.0, False)])
def test_no_purchase_when_the_bot_has_already_invested(free, bought):
    part = {**krach.new_part(500.0), "libre": free}
    trades, story = krach.play(part, "btc", table(crash(calm(200), 50)), 0.008, at_open)
    assert len(trades) == bought and (story == [] or bought or "déjà investi" in story[0])
    assert len(story) == (2 if bought else 1)              # dit une fois, pas à chaque bougie


def test_money_freed_during_a_crash_is_not_used_late():
    seen, part = table(crash(calm(200), 50)), {**krach.new_part(500.0), "libre": 0.0}
    krach.play(part, "btc", seen.iloc[:60], 0.008, at_open)
    part["libre"] = 500.0
    assert krach.play(part, "btc", seen.iloc[60:], 0.008, at_open) == ([], [])
    assert part["signaux"] == [] and not part["essaye"]    # prêt pour le krach suivant


@pytest.mark.parametrize("factor, bought", [(0.75, False), (0.751, True)])
def test_a_crypto_stops_after_losing_a_quarter_of_its_money(factor, bought):
    part = {**krach.new_part(500.0), "facteur": factor}
    trades, story = krach.play(part, "btc", table(crash(calm(200), 50)), 0.008, at_open)
    assert len(trades) == bought and (bought or "arrêté" in story[0])


def test_an_outage_at_the_end_of_a_crash_does_not_block_the_next_one():
    seen = table(crash(crash(calm(900), 70), 500, after=70.0))
    last = seen.index[:300][seen["signal"].iloc[:300]][-1]
    seen.loc[(seen.index > last + 47 * STEP) & (seen.index < last + 52 * STEP), "open"] = np.nan
    trades, story = krach.play({**krach.new_part(500.0), "libre": 0.0}, "btc", seen, 0.0, at_open)
    assert trades == [] and len(story) == 2


def test_no_order_during_an_outage():
    bars = crash(calm(200), 50)
    seen = table(bars)
    seen.loc[seen.index[51:55], "open"] = np.nan
    last = seen.index[seen["signal"]][-1]
    seen.loc[(seen.index > last + 47 * STEP) & (seen.index < last + 52 * STEP), "open"] = np.nan
    (trade,), _ = krach.play(krach.new_part(500.0), "btc", seen, 0.0, at_open)
    assert pd.Timestamp(trade["achat"]) == seen.index[55] and pd.Timestamp(trade["vente"]) == last + 52 * STEP
    assert pd.Timestamp(trade["signal"]) == seen.index[50]


def test_a_missing_candle_is_an_outage_and_keeps_the_last_price():
    bars = crash(calm(100), 50).drop(T0 + 60 * STEP)
    seen = table(bars)
    assert np.isnan(seen["open"].iloc[60]) and seen["drop"].iloc[60] == pytest.approx(-0.10) and len(seen) == 100


# --------------------------------------------------------------------------- #
# Vrais échanges
# --------------------------------------------------------------------------- #

class Tape:
    def __init__(self, *trades):
        self.trades, self.asked = trades, []

    def fetch_trades(self, symbol, since=None, limit=None):
        self.asked.append((symbol, since, limit))
        rows = [t for t in self.trades if t[0] >= since - 1][:limit]
        return [dict(zip(("timestamp", "side", "price", "amount"), t)) for t in rows]


def test_the_price_is_the_one_others_really_paid():
    minute = int((T0 + pd.Timedelta(minutes=1)).timestamp() * 1000)
    tape = Tape((minute - 1, "buy", 1.0, 99.0), (minute, "sell", 98.0, 1.0), (minute + 5, "buy", 100.0, 2.0),
                (minute + 9, "buy", 110.0, 50.0), (minute + 9, "buy", 500.0, 50.0))
    price = krach.real_prices(tape, "btc")
    assert price(T0, 1.0, "buy", 200.0) == pytest.approx(100)
    assert price(T0, 1.0, "buy", 420.0) == pytest.approx(420 / (2 + 220 / 110))   # 200 $ à 100, le reste à 110
    assert price(T0, 1.0, "sell", 9999.0) == pytest.approx(98)                    # moins d'échanges que voulu
    assert tape.asked[0] == ("BTC/USD", minute, 1000)
    with pytest.raises(FundError, match="Aucun échange"):
        krach.real_prices(Tape((minute, "sell", 98.0, 1.0)), "eth")(T0, 1.0, "buy", 10.0)


def test_a_long_run_of_trades_on_the_other_side_is_read_further():
    minute = int((T0 + pd.Timedelta(minutes=1)).timestamp() * 1000)
    sales = [(minute + i, "sell", 90.0, 1.0) for i in range(2500)]
    tape = Tape(*sales, (minute + 2600, "buy", 100.0, 5.0), (minute + 2601, "buy", 1.0, 5.0))
    assert krach.real_prices(tape, "btc")(T0, 1.0, "buy", 500.0) == pytest.approx(100)
    assert len(tape.asked) == 3
    with pytest.raises(FundError, match="Aucun échange"):
        krach.real_prices(Tape(*[(minute + i, "sell", 90.0, 1.0) for i in range(20_000)]), "btc")(T0, 1.0, "buy", 10.0)


# --------------------------------------------------------------------------- #
# Les passages du soir
# --------------------------------------------------------------------------- #

NIGHT = datetime(2026, 12, 22, 0, 21, tzinfo=timezone.utc)


class Market:
    """40 jours de calme ; `fall` fait chuter le bitcoin à l'heure dite."""

    def __init__(self):
        self.now, self.start = NIGHT, pd.Timestamp("2026-11-20", tz="UTC")
        n = 50 * 288
        self.bars = {"BTC/USD": calm(n, self.start), "ETH/USD": calm(n, self.start, price=10.0)}

    def fall(self, when, symbol="BTC/USD", **how):
        i = self.bars[symbol].index.get_loc(pd.Timestamp(when, tz="UTC"))
        self.bars[symbol] = crash(self.bars[symbol], i, volume=500.0, **how)

    def fetch_ohlcv(self, symbol, timeframe, limit=None):
        now = pd.Timestamp(self.now)
        df = self.bars[symbol][lambda d: d.index <= now]
        df = df if timeframe == "5m" else hourly(df)
        return [[int(t.timestamp() * 1000), *map(float, r)] for t, r in zip(df.index, df.to_numpy())][-limit:]

    def fetch_ticker(self, symbol):
        p = float(self.bars[symbol]["close"].asof(pd.Timestamp(self.now)))
        return {"bid": p, "ask": p, "last": p}

    def fetch_trades(self, symbol, since=None, limit=None):
        assert since <= self.now.timestamp() * 1000
        p = float(self.bars[symbol]["open"].asof(pd.Timestamp(since, unit="ms", tz="UTC")))
        return [{"timestamp": since, "side": s, "price": p * k, "amount": 1e6} for s, k in (("buy", 1.01), ("sell", 0.99))]


@pytest.fixture
def trial(tmp_path):
    config = tmp_path / "essai.yaml"
    config.write_text("mode: paper\nexchange: {id: kraken, timeframe: 1d}\nstate_dir: etat\n"
                      "defaults: {strategy: {name: donchian}, costs: {fee_rate: 0.008}}\n"
                      "bots:\n  - {symbol: BTC/USD, capital: 500}\n  - {symbol: ETH/USD, capital: 500}\n",
                      encoding="utf-8")
    market = Market()

    def run(*args):
        return krach.main(["--essai", str(config), "--dossier", str(tmp_path / "krach"), *args], market, market.now)

    def bot(qty=0.0, **cash):
        for c, value in cash.items():
            store = match.StateStore(tmp_path / "etat" / f"{c}-usd")
            state = store.load() if store.exists() else store.init("paper", f"{c.upper()}/USD", 500.0)
            state.cash, state.qty = value, qty
            store.save(state)

    bot(btc=500.0, eth=500.0)
    run.market, run.config, run.book, run.bot, run.dir = market, config, krach.Book(tmp_path / "krach"), bot, tmp_path
    return run


def text_of(capsys):
    return capsys.readouterr().out.replace("\xa0", " ")


def test_the_trial_starts_now_and_ignores_past_crashes(trial, capsys):
    trial.market.fall("2026-12-21 22:00")
    assert trial("jour") == 0
    assert "commence maintenant" in text_of(capsys)
    state = trial.book.load()
    assert state["vu"] == "2026-12-22T00:15:00+00:00" and state["parts"]["btc"]["achat"] is None
    assert trial.book.rows(trial.book.orders_path) == []
    (row,) = trial.book.rows(trial.book.accounts_path)
    assert (row["bougie"], row["bot"], row["krachs"], row["total"]) == ("2026-12-21", "1000.0000", "0.0000", "1000.0000")


def test_a_crash_during_the_day_is_bought_and_sold_at_real_prices(trial, capsys):
    trial("jour")
    trial.market.fall("2026-12-22 15:00", after=95.0)
    trial.market.now += timedelta(days=1)
    capsys.readouterr()
    assert trial("jour") == 0
    text = text_of(capsys)
    assert "acheté pour 500,00 USD à 95,95 USD le 22/12 à 15:05 UTC" in text and "revendu à 94,05 USD" in text
    (trade,) = trial.book.rows(trial.book.orders_path)
    gain = 500 / 1.008 / 95.95 * 94.05 * 0.992 - 500
    assert float(trade["gain"]) == pytest.approx(gain)
    last = trial.book.rows(trial.book.accounts_path)[-1]
    assert float(last["krachs"]) == pytest.approx(gain, abs=1e-3)
    assert float(last["total"]) == pytest.approx(1000 + gain, abs=1e-3)
    assert "Ether : rien à faire" in text
    assert trial("bilan") == 0
    text = text_of(capsys)
    assert "1 achat(s) revendu(s), 0 gagnant(s)" in text and "1 jour(s) de krach sur les 20" in text


def test_a_purchase_still_open_at_the_pass_is_sold_the_next_day(trial, capsys):
    trial("jour")
    trial.market.fall("2026-12-22 22:30")
    trial.market.now += timedelta(days=1)
    assert trial("jour") == 0
    bought = trial.book.load()["parts"]["btc"]["achat"]
    row = trial.book.rows(trial.book.accounts_path)[-1]
    assert float(row["krachs"]) == pytest.approx(bought["quantite"] * 90 - 500, abs=1e-3) and float(row["krachs"]) < 0
    trial.market.now += timedelta(days=1)
    capsys.readouterr()
    assert trial("jour") == 0
    assert "revendu" in text_of(capsys) and trial.book.load()["parts"]["btc"]["achat"] is None
    assert len(trial.book.rows(trial.book.orders_path)) == 1


def test_a_crash_just_before_the_pass_is_bought_at_the_next_one(trial):
    trial("jour")
    trial.market.fall("2026-12-23 00:15")
    trial.market.now += timedelta(days=1)
    trial("jour")
    part = trial.book.load()["parts"]["btc"]
    assert part["achat"] is None and len(part["signaux"]) == 1
    trial.market.now += timedelta(days=1)
    trial("jour")
    (trade,) = trial.book.rows(trial.book.orders_path)
    assert trade["achat"] == "2026-12-23T00:20:00+00:00"


def test_both_cryptos_falling_at_the_same_minute_make_two_trades(trial):
    trial("jour")
    for symbol in ("BTC/USD", "ETH/USD"):
        trial.market.fall("2026-12-22 15:00", symbol)
    trial.market.now += timedelta(days=1)
    trial("jour")
    rows = trial.book.rows(trial.book.orders_path)
    assert {r["crypto"] for r in rows} == {"btc", "eth"} and rows[0]["signal"] == rows[1]["signal"]
    assert float(trial.book.rows(trial.book.accounts_path)[-1]["krachs"]) == pytest.approx(
        sum(float(r["gain"]) for r in rows), abs=1e-3)


def test_each_candle_is_read_once(trial):
    trial("jour")
    trial.market.fall("2026-12-22 00:30")
    trial.market.now += timedelta(minutes=15)              # passages à 0 h 36 puis 0 h 46
    trial("jour")
    trial.market.now += timedelta(minutes=10)
    trial("jour")
    heures = [s["heure"][11:16] for s in trial.book.load()["parts"]["btc"]["signaux"]]
    assert heures == ["00:30", "00:35", "00:40"]


def test_late_candles_never_replay_the_past(trial):
    """Deuxième passage avec des bougies en retard : la mémoire ne recule pas."""
    trial("jour")
    trial.market.fall("2026-12-22 15:00")
    trial.market.now = datetime(2026, 12, 22, 15, 21, tzinfo=timezone.utc)
    trial("jour")
    assert trial.book.load()["parts"]["btc"]["achat"]
    full, vu = trial.market.bars["ETH/USD"], trial.book.load()["vu"]
    trial.market.bars["ETH/USD"] = full.loc[:"2026-12-22 14:40"]
    assert trial("jour") == 0 and trial.book.load()["vu"] == vu
    trial.market.bars["ETH/USD"] = full
    trial.market.now = NIGHT + timedelta(days=1)
    trial("jour")
    (trade,) = trial.book.rows(trial.book.orders_path)
    assert trade["achat"] == "2026-12-22T15:05:00+00:00" and float(trade["gain"]) < 0
    assert trial.book.load()["parts"]["btc"]["facteur"] == pytest.approx(1 + float(trade["gain"]) / 500)


def test_two_passes_at_the_same_time_are_refused(trial, capsys):
    trial("jour")
    before = trial.book.state_path.read_text()
    trial.market.now += timedelta(days=1)
    with file_lock(trial.book.dir / "krach.lock", "essai"):
        assert trial("jour") == 2
    assert trial.book.state_path.read_text() == before


def test_a_second_pass_changes_no_order(trial, capsys):
    trial("jour")
    trial.market.fall("2026-12-22 15:00")
    trial.market.now += timedelta(days=1)
    trial("jour")
    before = trial.book.load(), trial.book.orders_path.read_text()
    assert trial("jour") == 0
    assert (trial.book.load(), trial.book.orders_path.read_text()) == before
    assert "Rien de nouveau" in capsys.readouterr().out
    assert len(trial.book.rows(trial.book.accounts_path)) == 2


def test_the_money_is_what_the_bot_left_free_at_the_previous_pass(trial):
    trial("jour")
    trial.market.fall("2026-12-22 15:00")
    trial.market.now += timedelta(days=1)
    trial.bot(btc=300.0, qty=2.0)                          # le bot, passé juste avant, a acheté ce soir
    trial("jour")
    assert float(trial.book.rows(trial.book.orders_path)[0]["mise"]) == 500
    part = trial.book.load()["parts"]["btc"]
    assert part["libre"] == 300 and part["total"] == pytest.approx(300 + 2 * 90) and part["facteur"] < 1


def test_missed_passes_are_told_and_the_rest_is_replayed(trial, capsys):
    trial("jour")
    trial.market.fall("2026-12-26 15:00")
    trial.market.now += timedelta(days=5)
    capsys.readouterr()
    assert trial("jour") == 0
    text = text_of(capsys)
    assert "pas surveillé du 22/12 à 00:15 UTC au 24/12 à 14:20 UTC" in text and "revendu" in text
    trial.market.now += timedelta(days=2)
    trial("jour")
    assert "pas surveillé" not in text_of(capsys)          # 48 heures : Kraken en donne 60


def test_a_purchase_is_closed_after_a_long_absence(trial):
    trial("jour")
    trial.market.fall("2026-12-22 23:00")
    trial.market.now += timedelta(days=1)
    trial("jour")
    assert trial.book.load()["parts"]["btc"]["achat"]
    trial.market.now += timedelta(days=10)
    trial("jour")
    (trade,) = trial.book.rows(trial.book.orders_path)
    assert pd.Timestamp(trade["vente"]) == pd.Timestamp("2026-12-30 12:25", tz="UTC")   # première bougie disponible


def test_stale_candles_stop_the_pass(trial, capsys):
    trial("jour")
    before = trial.book.state_path.read_text()
    trial.market.bars["ETH/USD"] = trial.market.bars["ETH/USD"].loc[:"2026-12-22 20:00"]
    trial.market.now += timedelta(days=1)
    assert trial("jour") == 2
    assert "s'arrêtent le 22/12 à 20:00 UTC" in capsys.readouterr().err
    assert trial.book.state_path.read_text() == before


def test_without_the_bot_the_total_stays_empty(trial, capsys):
    for c in ("btc", "eth"):
        (trial.dir / "etat" / f"{c}-usd" / "state.json").unlink()
    assert trial("jour") == 0 and trial("bilan") == 0
    assert trial.book.rows(trial.book.accounts_path)[0]["total"] == "" and "Aucun krach" in text_of(capsys)


def test_real_money_is_refused(trial, capsys, monkeypatch):
    trial.config.write_text(trial.config.read_text(encoding="utf-8").replace("mode: paper", "mode: live"), encoding="utf-8")
    assert trial("jour") == 2 and "argent fictif" in capsys.readouterr().err
    assert not trial.book.state_path.exists()
    monkeypatch.setattr(krach, "connect", lambda _bot: pytest.fail("connexion en mode réel"))
    assert krach.main(["--essai", str(trial.config), "--dossier", str(trial.book.dir), "jour"]) == 2


# --------------------------------------------------------------------------- #
# Rejeu
# --------------------------------------------------------------------------- #

def test_the_replay_uses_the_money_left_after_the_midnight_order():
    seen = table(crash(calm(3 * 288), 288 + 100))
    days = pd.date_range(T0 - pd.Timedelta(days=1), periods=4, tz="UTC")
    equity, free = pd.Series([500.0, 500.0, 500.0, 1000.0], days), pd.Series([1.0, 1.0, 400.0, 1.0], days)
    gains, (trade,) = krach.replay(krach.new_part(500.0), "btc", seen, equity, free, 0.008)
    assert trade["mise"] == 400 and trade["prix_achat"] == pytest.approx(90 * 1.002)
    assert trade["prix_vente"] == pytest.approx(90 * 0.998)
    assert list(gains.index) == list(days[1:]) and gains.iloc[0] == 0
    assert gains.iloc[1] == pytest.approx(trade["gain"]) and gains.iloc[2] == pytest.approx(2 * trade["gain"])


def test_the_idle_cash_of_a_day_ignores_a_stop_hit_later():
    df = make_candles(400, seed=3, drift=0.02, vol=0.03)
    result = run_backtest(df, fonds.make_strategy(BOT), BOT.costs, BOT.risk, 1000.0)
    free, orders = krach.idle_cash(result), result.trades
    stops = orders[orders["reason"] == "stop déclenché"]
    assert len(stops) and (free.iloc[1:] > -1e-6).all()
    close = result.equity * (1 - result.exposure)
    quiet = ~close.index.isin(stops["time"])
    pd.testing.assert_series_equal(free[quiet].iloc[1:], close[quiet].iloc[1:], check_names=False, check_freq=False)
    day = stops["time"].iloc[0]                            # l'argent du stop n'est libre que le lendemain
    assert free[day] < close[day] and free[day + pd.Timedelta(days=1)] == pytest.approx(close[day])


def test_the_replay_command(trial, tmp_path, capsys):
    data = tmp_path / "data"
    data.mkdir()
    for i, c in enumerate(("BTC", "ETH")):
        daily = make_candles(130, seed=i, start="2026-08-01", drift=0.0, vol=0.001)
        daily["high"] += 5                                 # jamais de cassure : tout l'argent dort
        bars = crash(calm(60 * 288, pd.Timestamp("2026-10-09", tz="UTC")), 50 * 288, volume=500.0)
        for tf, df in (("1d", daily), ("1h", hourly(bars)), ("5m", bars)):
            df.to_csv(data / f"{c}USDT-{tf}.csv", index_label="time")
    assert trial("rejouer", "--donnees", str(data), "--debut", "2026-10-20") == 0
    text = text_of(capsys)
    assert "Bot seul : +0,0 % par an" in text and "Bot + krachs : −" in text
    assert "2 achats en 1 jour(s) de krach, 0 % gagnants, −2,0 % en moyenne" in text
