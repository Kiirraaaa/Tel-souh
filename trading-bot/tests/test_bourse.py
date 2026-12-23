"""Essai bourse : le frein, la revue de fin de mois, les quatre comptes, le rattrapage, le rejeu."""

import json
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest

from tradebot import bourse, fonds


def day(when):
    return when if isinstance(when, pd.Timestamp) else pd.Timestamp(when, tz="UTC")


def sessions(start, end):
    return pd.DatetimeIndex([d for d in pd.date_range(day(start), day(end)) if fonds.is_open(d)])


# --------------------------------------------------------------------------- #
# Le frein
# --------------------------------------------------------------------------- #

def flat_then(last, months=13):
    """Une série de 13 mois à 100, avec `last` à la dernière séance."""
    index = pd.bdate_range("2025-01-01", periods=21 * months, tz="UTC")
    s = pd.Series(100.0, index=index)
    s.iloc[-1] = last
    return s


def test_the_brake_has_two_halves():
    rates = pd.Series(0.0, index=flat_then(1).index)
    assert bourse.brake_on(flat_then(101.0), rates, flat_then(1).index[-1]) == 1.0
    assert bourse.brake_on(flat_then(99.0), rates, flat_then(1).index[-1]) == 0.0
    assert bourse.brake_on(flat_then(100.0), rates, flat_then(1).index[-1]) == 0.0   # égalité : dehors
    # +1 % en un an, mais 5 % chez les bons du Trésor : seule la moyenne dit oui.
    assert bourse.brake_on(flat_then(101.0), rates + 5.0, flat_then(1).index[-1]) == 0.5


def test_the_brake_needs_thirteen_month_ends():
    short = flat_then(101.0, months=11)
    with pytest.raises(fonds.FundError, match="13 fins de mois"):
        bourse.brake_on(short, short * 0, short.index[-1])


def random_index(seed=3, start="2015-01-01", end="2026-12-22"):
    index = sessions(start, end)
    return pd.Series(100 * np.exp(np.cumsum(np.random.default_rng(seed).normal(0.0002, 0.012, len(index)))), index=index)


def test_the_future_never_changes_a_decision():
    closes, rates = random_index(), random_index(4) / 40
    dates = bourse.month_ends(closes)
    whole = bourse.brake(closes, rates, dates)
    assert set(whole) == {0.0, 0.5, 1.0} and whole.index[0] == dates[12]
    for d in whole.index[::9]:
        changed, other = closes.copy(), rates.copy()
        changed[changed.index > d] *= 3
        other[other.index > d] = 90.0
        assert bourse.brake_on(changed, other, d) == whole[d]
    assert bourse.month_ends(closes)[-1] == day("2026-11-30")   # décembre n'est pas fini
    assert bourse.month_ends(closes, 2)[-1] == day("2026-12-02")


def test_the_month_ends_with_its_last_open_session():
    last = [d for d in pd.date_range(day("2026-05-01"), day("2027-01-31"))
            if fonds.is_open(d) and bourse.last_session_of_month(d)]
    assert [f"{d:%m-%d}" for d in last] == ["05-29", "06-30", "07-31", "08-31", "09-30", "10-30", "11-30", "12-31", "01-29"]
    assert bourse.next_review(day("2026-12-22")) == day("2026-12-31")
    assert bourse.next_review(day("2026-12-31")) == day("2027-01-29")


# --------------------------------------------------------------------------- #
# Les comptes
# --------------------------------------------------------------------------- #

class Yahoo:
    """Un Yahoo d'essai : les séries s'allongent quand `until` avance."""

    def __init__(self, start="2025-01-01", end="2027-12-31"):
        index = sessions(start, end)
        self.series = {s: pd.Series(100.0, index=index) for s in [*bourse.FUNDS.values(), bourse.INDEX, bourse.RATE]}
        self.series[bourse.RATE] *= 0.0
        self.series[bourse.INDEX] += np.arange(len(index)) * 0.1     # le S&P 500 monte : frein ouvert
        self.until, self.late = day(end), {}

    def __call__(self, symbol, start):
        return self.series[symbol][day(start):self.late.get(symbol, self.until)]

    def set(self, symbol, start, value):
        self.series[symbol][day(start):] = value


@pytest.fixture
def desk(tmp_path, capsys):
    class Desk:
        yahoo, folder = Yahoo(), tmp_path / "bourse"

        def night(self, date, code=0):
            """Le passage qui suit la clôture du `date`."""
            self.yahoo.until = day(date)
            now = (day(date) + timedelta(days=1, minutes=20)).to_pydatetime()
            assert bourse.main(["--dossier", str(self.folder), "jour"], closes=self.yahoo, now=now) == code
            out = capsys.readouterr()
            return out.out + out.err

        def nights(self, start, end):
            return "".join(self.night(d) for d in sessions(start, end))

        state = property(lambda self: json.loads((self.folder / "etat.json").read_text(encoding="utf-8")))
        book = property(lambda self: bourse.Book(self.folder))
        rows = property(lambda self: self.book.rows(self.book.accounts_path))
        orders = property(lambda self: self.book.rows(self.book.orders_path))
    return Desk()


def test_the_first_orders_wait_for_the_next_session(desk):
    out = desk.night("2026-12-22")
    assert "premiers achats" in out and "tout investi" in out and "31/12/2026" in out
    assert desk.rows == [] and all(c["fonds"] == {} for c in desk.state["comptes"].values())
    desk.yahoo.set("XEQT.TO", "2026-12-23", 200.0)       # hausse avant l'achat : pas pour nous
    desk.night("2026-12-23")
    assert float(desk.rows[-1]["monde"]) == pytest.approx(1000 * (1 - bourse.COST))
    assert [(o["compte"], o["fonds"]) for o in desk.orders] == [
        ("monde", "XEQT"), ("monde_btc", "FBTC"), ("monde_btc", "XEQT"), ("sp500", "VFV"), ("frein", "VFV")]
    desk.yahoo.set("XEQT.TO", "2026-12-24", 220.0)
    desk.night("2026-12-24")
    assert float(desk.rows[-1]["monde"]) == pytest.approx(1100 * (1 - bourse.COST), abs=1e-3)
    assert float(desk.rows[-1]["monde_btc"]) == pytest.approx(1000 * (1 - bourse.COST) * (0.95 * 1.1 + 0.05), abs=1e-3)


def test_a_second_pass_changes_nothing(desk):
    desk.nights("2026-12-22", "2026-12-24")
    before = desk.state, desk.rows, desk.orders
    desk.night("2026-12-24")
    assert (desk.state, desk.rows, desk.orders) == before


def crash(desk):
    desk.nights("2026-12-22", "2026-12-30")
    desk.yahoo.set(bourse.INDEX, "2026-12-31", 50.0)


def test_the_brake_sells_at_the_session_after_the_review(desk):
    crash(desk)
    out = desk.night("2026-12-31")
    assert "tout en argent" in out and "ordre à la prochaine séance" in out
    assert float(desk.rows[-1]["part_frein"]) == 1.0
    desk.yahoo.set("VFV.TO", "2027-01-04", 80.0)         # la chute de la séance d'exécution est subie
    desk.night("2027-01-04")
    desk.yahoo.set("VFV.TO", "2027-01-05", 40.0)         # la suivante, non
    desk.night("2027-01-05")
    paid = (1 - bourse.COST) ** 2
    assert float(desk.rows[-1]["frein"]) == pytest.approx(800 * paid, abs=1e-3) and float(desk.rows[-1]["part_frein"]) == 0
    assert float(desk.rows[-1]["sp500"]) == pytest.approx(400 * (1 - bourse.COST), abs=1e-3)
    assert desk.orders[-1]["sens"] == "vente" and desk.orders[-1]["raison"] == "frein à 0\u00a0%"


def test_after_missed_nights_an_order_never_uses_a_known_price(desk):
    crash(desk)
    desk.yahoo.set("VFV.TO", "2027-01-04", 80.0)
    desk.night("2027-01-05")                              # trois séances rattrapées d'un coup
    assert [r["seance"] for r in desk.rows[-3:]] == ["2026-12-31", "2027-01-04", "2027-01-05"]
    assert desk.state["ordres"]["frein"]["apres"] == "2027-01-05" and float(desk.rows[-1]["part_frein"]) == 1.0
    desk.night("2027-01-06")
    assert desk.orders[-1]["seance"] == "2027-01-06" and float(desk.rows[-1]["part_frein"]) == 0.0


def test_the_review_waits_for_the_index(desk):
    crash(desk)
    desk.yahoo.late[bourse.INDEX] = day("2026-12-30")
    assert "attend le prochain passage" in desk.night("2026-12-31")
    assert desk.state["seance"] == "2026-12-30" and desk.state["frein"] == 1.0
    desk.yahoo.late.clear()
    desk.night("2027-01-04")
    assert desk.state["frein"] == 0.0 and desk.state["ordres"]["frein"]["apres"] == "2027-01-04"


def test_a_fund_that_is_late_is_not_guessed(desk):
    desk.nights("2026-12-22", "2026-12-23")
    desk.yahoo.set("FBTC.TO", "2026-12-24", 150.0)
    desk.yahoo.late["FBTC.TO"] = day("2026-12-23")
    desk.night("2026-12-24")
    assert desk.state["seance"] == "2026-12-23"
    desk.yahoo.late.clear()
    desk.night("2026-12-29")
    assert float(desk.rows[-1]["monde_btc"]) == pytest.approx(1000 * (1 - bourse.COST) * (0.95 + 0.075), abs=1e-3)


def test_half_the_bitcoin_is_sold_once_when_it_has_doubled(desk):
    desk.nights("2026-12-22", "2026-12-23")
    desk.yahoo.set("FBTC.TO", "2026-12-24", 199.0)
    desk.night("2026-12-24")
    assert desk.state["ordres"] == {}
    desk.yahoo.set("FBTC.TO", "2026-12-29", 200.0)
    desk.night("2026-12-29")
    assert desk.state["ordres"]["monde_btc"]["raison"] == "bitcoin doublé"
    desk.night("2026-12-30")
    held = desk.state["comptes"]["monde_btc"]["fonds"]
    start = 1000 * (1 - bourse.COST)
    assert held["FBTC"] == pytest.approx(0.05 * start, rel=1e-3) and held["XEQT"] == pytest.approx(start, rel=1e-3)
    desk.yahoo.set("FBTC.TO", "2026-12-31", 900.0)
    desk.nights("2026-12-31", "2027-01-05")
    assert sum(o["raison"] == "bitcoin doublé" for o in desk.orders) == 2   # une vente, un achat


def test_a_dividend_that_rescales_the_past_changes_nothing(desk):
    desk.nights("2026-12-22", "2026-12-29")
    desk.yahoo.series["XEQT.TO"] *= 0.98                  # Yahoo réajuste tout l'historique
    desk.night("2026-12-30")
    assert float(desk.rows[-1]["monde"]) == pytest.approx(1000 * (1 - bourse.COST), abs=1e-3)


def test_a_yahoo_failure_loses_nothing(desk, monkeypatch, capsys):
    desk.nights("2026-12-22", "2026-12-23")
    before = desk.state
    monkeypatch.setattr(bourse.time, "sleep", lambda s: None)
    monkeypatch.setattr(bourse, "download_yahoo", lambda *a: (_ for _ in ()).throw(OSError("panne")))
    assert bourse.main(["--dossier", str(desk.folder), "jour"], closes=bourse.yahoo_closes) == 2
    err = capsys.readouterr().err
    assert "introuvables" in err and "panne" in err and "rattrape" in err
    assert desk.state == before


def test_the_report_compares_with_the_crypto_bot(desk, tmp_path):
    assert "Aucun compte" in bourse.report(desk.book, tmp_path / "rien.csv")[0]
    desk.nights("2026-12-22", "2026-12-24")
    desk.yahoo.set("VFV.TO", "2026-12-29", 90.0)
    desk.nights("2026-12-29", "2026-12-30")
    crypto = tmp_path / "comptes.csv"
    crypto.write_text("bougie,bot\n2026-12-21T00:00:00+00:00,1000\n2026-12-23T00:00:00+00:00,1100\n"
                      "2026-12-30T00:00:00+00:00,1210\n2027-01-08T00:00:00+00:00,9999\n", encoding="utf-8")
    text = "\n".join(bourse.report(desk.book, crypto))
    assert "S&P 500 gardé (VFV) : 899,10" in text.replace("\u202f", " ").replace("\xa0", " ")
    assert "+10,0" in text and "en $ US" in text
    assert "bot crypto" not in "\n".join(bourse.report(desk.book, tmp_path / "rien.csv"))


# --------------------------------------------------------------------------- #
# Rejeu
# --------------------------------------------------------------------------- #

def test_the_replay_holds_exactly_the_index_when_nothing_moves():
    closes = random_index()
    returns = closes.pct_change()
    start = day("2017-01-03")
    kept = bourse.simulate(returns, pd.Series(1.0, index=closes.index[:1]), start, cost=0.0)
    assert kept.iloc[-1] == pytest.approx(closes.iloc[-1] / closes[start])
    half = bourse.simulate(returns, pd.Series([1.0, 0.0], index=[closes.index[0], day("2018-01-31")]), start)
    out = day("2018-02-01")
    assert half[out] == pytest.approx(closes[out] / closes[start] * (1 - bourse.COST) ** 2)
    assert half.iloc[-1] == half[out]
    with pytest.raises(fonds.FundError, match="trop tôt"):
        bourse.simulate(returns, pd.Series(1.0, index=[start]), start)


def test_the_live_trial_and_the_replay_agree(desk):
    """Deux ans joués soir par soir : même compte que le rejeu, départ compris."""
    prices = random_index(8, "2024-06-03", "2027-12-31")
    desk.yahoo.series[bourse.INDEX] = prices
    desk.yahoo.series["VFV.TO"] = prices * 1.0
    desk.yahoo.series[bourse.RATE] = prices * 0
    desk.nights("2026-01-02", "2027-12-30")
    live = pd.Series({day(r["seance"]): float(r["frein"]) for r in desk.rows})
    targets = bourse.brake(prices, prices * 0, bourse.month_ends(prices))
    changes = targets[targets != targets.shift()]         # l'essai ne passe un ordre que si la part change
    replay = bourse.simulate(prices.pct_change(), changes, live.index[0])[: live.index[-1]]
    assert len(set(targets["2026-01-05":])) > 1
    assert (live / (1000 * replay)).to_numpy() == pytest.approx(1.0, abs=2e-6)


def test_the_replay_command(desk, capsys, monkeypatch):
    prices = random_index(5, "2010-01-04")
    series = {bourse.INDEX: prices, bourse.RATE: prices * 0}
    monkeypatch.setattr(bourse, "download_fx", lambda pair: pd.DataFrame({"close": [1.0]}, index=[day("2010-01-01")]))
    assert bourse.main(["rejouer", "--fin", "2020-12-31"], closes=lambda s, start: series[s]) == 0
    out = capsys.readouterr().out
    assert "02/01/2013 au 31/12/2020" in out and "médiane des 21" in out and "jour de revue, la perte" in out
    assert bourse.main(["rejouer", "--debut", "2010-06-01"], closes=lambda s, start: series[s]) == 2


# --------------------------------------------------------------------------- #
# Yahoo en retard, incomplet ou corrigé après coup ; trous signalés à la relecture
# --------------------------------------------------------------------------- #

def monthly(levels):
    """Une clôture par mois, tenue tout le mois : le mois i est au niveau levels[i]."""
    index = sessions("2025-12-01", "2026-12-31")
    return pd.Series([float(levels[(d.year - 2025) * 12 + d.month - 12]) for d in index], index=index)


def test_the_brake_looks_back_exactly_twelve_months():
    end = day("2026-12-31")
    s = monthly([100] + [120] * 11 + [110])               # +10 % en 12 mois, mais -8 % en 11 mois
    assert bourse.brake_on(s, s * 0, end) == 0.5
    s = monthly([200] + [50] * 2 + [100] * 9 + [95])       # moyenne de 12 fins de mois : 91 ; de 10 : 99
    assert bourse.brake_on(s, s * 0, end) == 0.5
    s = monthly([100] * 12 + [104.5])                      # bons à 5 % : environ +5,1 % en 12 mois
    assert bourse.brake_on(s, s * 0 + 5.0, end) == 0.5


def test_a_doubling_seen_after_missed_nights_waits_too(desk):
    desk.nights("2026-12-22", "2026-12-23")
    desk.yahoo.set("FBTC.TO", "2026-12-24", 200.0)
    desk.night("2026-12-30")
    assert desk.state["ordres"]["monde_btc"]["apres"] == "2026-12-30"


def test_a_hole_in_the_middle_keeps_the_last_price(desk):
    desk.nights("2026-12-22", "2026-12-24")
    desk.yahoo.set("VFV.TO", "2026-12-30", 110.0)
    desk.yahoo.series["VFV.TO"] = desk.yahoo.series["VFV.TO"].drop(day("2026-12-29"))
    desk.night("2026-12-30")
    assert [round(float(r["sp500"]), 2) for r in desk.rows[-2:]] == [999.0, 1098.9]


def test_a_session_that_vanishes_stops_the_trial(desk):
    desk.nights("2026-12-22", "2026-12-29")
    before = desk.state
    for f in bourse.FUNDS.values():
        desk.yahoo.series[f] = desk.yahoo.series[f].drop(day("2026-12-29"))
    assert "relancez" in desk.night("2026-12-30", code=2) and desk.state == before


def test_the_brake_can_be_closed_at_the_start(desk):
    desk.yahoo.set(bourse.INDEX, "2026-11-30", 50.0)
    desk.nights("2026-12-22", "2026-12-23")
    assert desk.state["frein"] == 0.0 and float(desk.rows[-1]["frein"]) == 1000.0


def test_the_worst_fall_is_measured_from_the_top(desk, tmp_path):
    desk.nights("2026-12-22", "2026-12-23")
    desk.yahoo.set("VFV.TO", "2026-12-24", 200.0)
    desk.night("2026-12-24")
    desk.yahoo.set("VFV.TO", "2026-12-29", 150.0)
    desk.night("2026-12-29")
    assert "25,0" in next(x for x in bourse.report(desk.book, tmp_path / "rien.csv") if "gardé (VFV)" in x)


def test_the_replay_is_in_canadian_dollars():
    prices = random_index(5, "2010-01-04")
    fx = pd.Series(np.linspace(1.0, 1.5, len(prices)), index=prices.index)
    lines = [bourse.replay_lines(lambda s, start: prices * (0 if s == bourse.RATE else 1), x, day("2013-01-02"), None)[1]
             for x in (fx, fx * 0 + 1)]
    assert lines[0] != lines[1]


def test_an_order_never_uses_a_price_already_published(desk):
    desk.nights("2026-12-22", "2027-01-28")
    desk.yahoo.set(bourse.INDEX, "2027-01-29", 50.0)      # le frein se ferme à la revue du 29/01, nuit manquée
    desk.yahoo.set("VFV.TO", "2027-02-01", 80.0)
    desk.yahoo.set("VFV.TO", "2027-02-02", 60.0)
    desk.yahoo.late["FBTC.TO"] = day("2027-01-29")        # le 01/02, VFV est publié mais pas FBTC
    desk.night("2027-02-01")
    assert desk.state["ordres"]["frein"]["apres"] == "2027-02-01"
    desk.yahoo.late.clear()
    desk.night("2027-02-02")
    assert float(desk.rows[-1]["frein"]) == pytest.approx(999.0 * 0.6 * 0.999, abs=0.01)


def test_the_first_order_waits_even_when_yahoo_is_late(desk):
    desk.yahoo.late = {s: day("2026-12-22") for s in bourse.FUNDS.values()}
    desk.night("2026-12-23")
    assert {o["apres"] for o in desk.state["ordres"].values()} == {"2026-12-23"}


def test_an_order_waits_for_a_real_price(desk):
    desk.nights("2026-12-22", "2027-01-28")
    desk.yahoo.set(bourse.INDEX, "2027-01-29", 50.0)
    desk.night("2027-01-29")
    desk.yahoo.set("VFV.TO", "2027-02-01", 70.0)
    desk.yahoo.series["VFV.TO"] = desk.yahoo.series["VFV.TO"].drop(day("2027-02-01"))
    desk.night("2027-02-01")
    assert "frein" in desk.state["ordres"]
    desk.night("2027-02-02")
    assert "frein" not in desk.state["ordres"] and float(desk.rows[-1]["frein"]) == pytest.approx(698.60, abs=0.01)


def test_a_price_that_vanishes_is_never_counted_twice(desk):
    desk.nights("2026-12-22", "2027-01-05")
    desk.yahoo.set("XEQT.TO", "2027-01-06", 110.0)
    desk.night("2027-01-06")
    whole = desk.yahoo.series["XEQT.TO"]
    desk.yahoo.series["XEQT.TO"] = whole.drop(day("2027-01-06"))
    assert "disparu" in desk.night("2027-01-07", code=2)
    desk.yahoo.series["XEQT.TO"] = whole
    desk.night("2027-01-07")
    assert float(desk.rows[-1]["monde"]) == pytest.approx(1098.90)


def test_a_fund_without_prices_is_reported(desk):
    desk.nights("2026-12-22", "2027-01-05")
    desk.yahoo.late["FBTC.TO"] = day("2027-01-05")
    desk.nights("2027-01-06", "2027-01-07")
    assert "FBTC" in desk.night("2027-01-08", code=2)


@pytest.mark.parametrize("before, account, value", [(0.99, "monde", 999.0), (1 / 3, "sp500", 999.0)])
def test_a_late_dividend_or_split_is_repaired(desk, before, account, value):
    fund = {"monde": "XEQT.TO", "sp500": "VFV.TO"}[account]
    desk.nights("2026-12-22", "2026-12-29")
    desk.yahoo.set(fund, "2026-12-30", 100.0 * before)
    desk.night("2026-12-30")
    assert float(desk.rows[-1][account]) == pytest.approx(value * before, abs=0.01)
    desk.yahoo.series[fund][:day("2026-12-29")] *= before                  # l'ajustement arrive le lendemain
    assert "corrigé" in desk.night("2026-12-31") and "corrigé" not in desk.night("2027-01-04")
    assert float(desk.rows[-1][account]) == pytest.approx(value, abs=0.01)


def test_a_repair_never_touches_what_was_bought_later(desk):
    desk.nights("2026-12-22", "2026-12-23")                               # achat le 23/12
    desk.yahoo.series["XEQT.TO"][:day("2026-12-22")] *= 0.9
    assert "corrigé" not in desk.night("2026-12-24")
    assert float(desk.rows[-1]["monde"]) == pytest.approx(999.0)


def test_a_first_pass_on_the_last_evening_of_the_month_uses_that_review(desk):
    desk.yahoo.set(bourse.INDEX, "2026-12-31", 50.0)
    desk.night("2026-12-31")
    assert desk.state["frein"] == 0.0


def test_the_review_happens_even_without_the_last_session(desk):
    desk.nights("2026-12-22", "2027-01-28")
    desk.yahoo.set(bourse.INDEX, "2027-01-28", 50.0)
    for s in [*bourse.FUNDS.values(), bourse.INDEX]:
        desk.yahoo.series[s] = desk.yahoo.series[s].drop(day("2027-01-29"))
    desk.night("2027-02-01")
    assert desk.state["frein"] == 0.0


def test_the_review_does_not_wait_for_new_york_on_memorial_day(desk):
    desk.nights("2027-05-26", "2027-05-28")
    desk.yahoo.set(bourse.INDEX, "2027-05-28", 50.0)
    desk.yahoo.series[bourse.INDEX] = desk.yahoo.series[bourse.INDEX].drop(day("2027-05-31"))
    assert "pas encore là" not in desk.night("2027-05-31")
    assert desk.state["frein"] == 0.0


def test_the_report_dates_the_crypto_bot(desk, tmp_path):
    desk.nights("2026-12-22", "2026-12-29")
    crypto = tmp_path / "crypto.csv"
    crypto.write_text("bougie,bot\n2026-12-23,1000\n2026-12-28,1100\n", encoding="utf-8")
    assert "du 23/12/2026 au 28/12/2026" in bourse.report(desk.book, crypto)[-1]


def test_the_last_closed_session_follows_toronto_time():
    at = lambda text: bourse.last_closed(datetime.fromisoformat(text).replace(tzinfo=timezone.utc))
    assert at("2026-12-23T20:30") == day("2026-12-22")      # 15 h 30 à Toronto : séance en cours
    assert at("2026-12-23T21:30") == day("2026-12-23")      # 16 h 30
    assert at("2026-12-26T00:20") == day("2026-12-24")      # Noël fermé
