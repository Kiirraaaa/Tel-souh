"""Outils en ligne de commande : backtest, sweep, walkforward, simulate, download."""

from __future__ import annotations

import logging

import pytest

from tradebot import cli
from tradebot.backtest import Costs, run_backtest
from tradebot.data import save_csv
from tradebot.metrics import summarize
from tradebot.risk import RiskLimits
from tradebot.strategies import build_strategy

from conftest import make_candles


@pytest.fixture
def restore_logging():
    """setup_logging (appelé par main) remplace les gestionnaires du journal
    racine : on remet ceux de pytest après le test."""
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


CAPPED = """\
mode: paper
capital: 1000
strategy:
  name: donchian
  params: {entry: 55, exit: 20, vol_lookback: 30, target_vol: 0.5}
risk:
  rebalance_threshold: 0.2
  min_order_value: 10
  max_order_value: 200
costs: {fee_rate: 0.008, slippage: 0.0005}
"""


def _table(out: str) -> list[dict[str, str]]:
    lines = [line.split() for line in out.strip().splitlines()]
    return [dict(zip(lines[0], row)) for row in lines[1:]]


# --------------------------------------------------------------------------- #
# INT-1 : sweep et walkforward simulent le capital de --config (ou --capital).

def test_sweep_uses_the_capital_of_the_config_like_backtest(tmp_path, candles_csv, restore_logging, capsys):
    config = tmp_path / "config.yaml"
    config.write_text(CAPPED, encoding="utf-8")
    df = make_candles(700, seed=5)
    params = {"entry": 55, "exit": 20, "vol_lookback": 30, "target_vol": 0.5}
    costs = Costs(fee_rate=0.008, slippage=0.0005)
    limits = RiskLimits(rebalance_threshold=0.2, min_order_value=10, max_order_value=200)

    def stats(cash):
        res = run_backtest(df, build_strategy("donchian", "1d", params), costs, limits, starting_cash=cash)
        return summarize(res.active_equity, "1d", res.trades, res.exposure)

    small, large = stats(1000.0), stats(10_000.0)
    assert round(small["cagr"], 3) != round(large["cagr"], 3)  # le plafond d'ordre pèse

    assert cli.main(["sweep", "--data", str(candles_csv), "--config", str(config), "--grid", "entry=55"]) == 0
    row = _table(capsys.readouterr().out)[0]
    assert float(row["cagr"]) == pytest.approx(round(small["cagr"], 3))
    assert float(row["sharpe"]) == pytest.approx(round(small["sharpe"], 3))

    # Le backtest de la même configuration affiche les mêmes chiffres.
    assert cli.main(["backtest", "--data", str(candles_csv), "--config", str(config)]) == 0
    out = capsys.readouterr().out
    assert f"{small['cagr'] * 100:.1f} %" in out and f"{small['sharpe']:.2f}" in out

    # --capital remplace celui de la configuration.
    assert cli.main(["sweep", "--data", str(candles_csv), "--config", str(config), "--grid", "entry=55",
                     "--capital", "10000"]) == 0
    row = _table(capsys.readouterr().out)[0]
    assert float(row["cagr"]) == pytest.approx(round(large["cagr"], 3))


def test_walkforward_uses_the_capital_of_the_config(tmp_path, candles_csv, restore_logging, capsys, monkeypatch):
    from tradebot import walkforward

    config = tmp_path / "config.yaml"
    config.write_text(CAPPED, encoding="utf-8")
    seen = []
    real = walkforward.walk_forward

    def spy(*args, **kwargs):
        seen.append(kwargs.get("starting_cash"))
        return real(*args, **kwargs)

    monkeypatch.setattr(walkforward, "walk_forward", spy)
    base = ["walkforward", "--data", str(candles_csv), "--config", str(config), "--grid", "entry=40,55",
            "--train", "250", "--test", "150"]
    assert cli.main(base) == 0
    assert cli.main([*base, "--capital", "5000"]) == 0
    assert seen == [1000.0, 5000.0]


# --------------------------------------------------------------------------- #
# INT-3 : réglages et coûts du labo (et de l'univers) vérifiés comme config.yaml.

LAB_YAML = """
starting_cash: 1000
holdout_start: "2019-01-01"
costs:
  crypto: {fee_rate: 0.001, slippage: 0.0005}
candidates:
  crypto:
    - {name: buy_hold}
    - CANDIDATE
bots:
  - {name: A, symbol: A/USD, class: crypto, file: data/A.csv}
"""


@pytest.mark.parametrize("candidate, expected", [
    # Avant : acceptés, et vrais (« "false" » et « non » sont des textes non vides).
    ('{name: tsmom, params: {lookback: 252, allow_short: "false"}}',
     "« lab.yaml › candidates › crypto › tsmom » › params › allow_short doit valoir true ou false (sans guillemets)"),
    ("{name: tsmom, params: {allow_short: non}}", "allow_short doit valoir true ou false, pas 'non'"),
    ('{name: sma_filter, params: {sma: 200, monthly: "false"}}', "monthly doit valoir true ou false"),
    # Avant : « '<' not supported between instances of 'str' and 'int' ».
    ("{name: sma_filter, params: {sma: abc}}",
     "« lab.yaml › candidates › crypto › sma_filter » › params › sma doit être un nombre, pas 'abc'"),
    # Avant : « unhashable type: 'list' ».
    ("{name: [tsmom, donchian]}", "› name : un nom de stratégie est attendu, pas ['tsmom', 'donchian']"),
])
def test_lab_refuses_strategy_settings_that_config_yaml_refuses(tmp_path, candidate, expected):
    from tradebot.lab import load_lab

    (tmp_path / "lab.yaml").write_text(LAB_YAML.replace("CANDIDATE", candidate), encoding="utf-8")
    with pytest.raises(ValueError) as err:
        load_lab(tmp_path / "lab.yaml")
    assert expected in str(err.value)


def test_lab_reads_quoted_numbers_like_config_yaml(tmp_path):
    from tradebot.lab import load_lab

    (tmp_path / "lab.yaml").write_text(LAB_YAML.replace("CANDIDATE", '{name: sma_filter, params: {sma: "200"}}'),
                                       encoding="utf-8")
    lab = load_lab(tmp_path / "lab.yaml")
    assert lab.candidates["crypto"][1].params == {"sma": 200}


@pytest.mark.parametrize("costs, expected", [
    # Avant : 80 % par ordre accepté en silence.
    ("{fee_rate: 0.8, slippage: 0.0005}", "« lab.yaml › costs › crypto » › fee_rate doit être positif ou nul"),
    ("{fee_rate: 0.001, slippage: -0.1}", "« lab.yaml › costs › crypto » › slippage doit être positif ou nul"),
    ('{fee_rate: "0,004"}', "« lab.yaml › costs › crypto » › fee_rate doit être un nombre (point décimal"),
    ("{fee_rate: 0.001, short_rate: 2}", "« lab.yaml › costs › crypto » › short_rate doit être compris entre -1 et 1"),
])
def test_lab_checks_costs_like_config_yaml(tmp_path, costs, expected):
    from tradebot.lab import load_lab

    text = LAB_YAML.replace("CANDIDATE", "{name: buy_hold}").replace("{fee_rate: 0.001, slippage: 0.0005}", costs)
    (tmp_path / "lab.yaml").write_text(text, encoding="utf-8")
    with pytest.raises(ValueError) as err:
        load_lab(tmp_path / "lab.yaml")
    assert expected in str(err.value)


@pytest.mark.parametrize("line, expected", [
    # Avant : « '<' not supported between instances of 'str' and 'int' ».
    ('risk: {rebalance_threshold: "0.2", max_order_value: "1,5"}',
     "« lab.yaml › risk » › max_order_value doit être un nombre (point décimal : 0.004, pas 0,004), pas '1,5'"),
    ("risk: {min_order_value: null}", "« lab.yaml › risk » › min_order_value doit être un nombre, pas une valeur vide"),
    ("risk: {stale_bars: 1.5}", "« lab.yaml › risk » › stale_bars doit être un nombre entier"),
    # Avant : « true » lu comme un capital de 1.
    ("starting_cash: true", "« lab.yaml » › starting_cash doit être un nombre, pas True"),
    ("starting_cash: -5", "« lab.yaml » › starting_cash doit être un montant positif, pas -5"),
    ("min_sharpe: abc", "« lab.yaml » › min_sharpe doit être un nombre, pas 'abc'"),
])
def test_lab_checks_risk_and_amounts_like_config_yaml(tmp_path, line, expected):
    from tradebot.lab import load_lab

    text = LAB_YAML.replace("CANDIDATE", "{name: buy_hold}").replace("starting_cash: 1000\n", "") + line + "\n"
    (tmp_path / "lab.yaml").write_text(text, encoding="utf-8")
    with pytest.raises(ValueError) as err:
        load_lab(tmp_path / "lab.yaml")
    assert expected in str(err.value)


def test_lab_reads_quoted_risk_numbers_like_config_yaml(tmp_path):
    from tradebot.lab import load_lab

    text = LAB_YAML.replace("CANDIDATE", "{name: buy_hold}") + 'risk: {rebalance_threshold: "0.1", stale_bars: 3}\n'
    (tmp_path / "lab.yaml").write_text(text, encoding="utf-8")
    lab = load_lab(tmp_path / "lab.yaml")
    assert (lab.limits.rebalance_threshold, lab.limits.stale_bars, lab.starting_cash) == (0.1, 3, 1000.0)


def test_universe_strategies_are_checked_like_config_yaml(tmp_path):
    from tradebot.universe import load_universe_config

    path = tmp_path / "univers.yaml"
    path.write_text('strategies:\n  - {name: tsmom, params: {allow_short: "false"}}\nvintages: [2021-01-01]\n',
                    encoding="utf-8")
    with pytest.raises(ValueError, match="allow_short doit valoir true ou false"):
        load_universe_config(path)
    path.write_text('strategies:\n  - {name: donchian, params: {entry: "55"}}\nvintages: [2021-01-01]\n',
                    encoding="utf-8")
    assert load_universe_config(path).strategies[0].params == {"entry": 55}


# --------------------------------------------------------------------------- #
# INT-4 : simulate sans bougie à rejouer : message clair, rien sur le disque.

@pytest.mark.parametrize("extra, expected", [
    # Avant : « index 0 is out of bounds for axis 0 with size 0 ».
    (["--from", "2030-01-01"], "Trop peu de bougies à simuler (0) : il en faut au moins 2 après la période de "
                               "chauffe (56 bougies) et la date de départ (2030-01-01) ; données du 2020-01-01 au "
                               "2021-11-30"),
    # Avant : « max() iterable argument is empty » (une seule bougie à rejouer).
    (["--from", "2021-11-29"], "Trop peu de bougies à simuler (1)"),
    # Moins de bougies que la période de chauffe.
    (["--start", "2021-10-10"], "Trop peu de bougies à simuler (0) : il en faut au moins 2 après la période de "
                                "chauffe (56 bougies) ; données du 2021-10-10 au 2021-11-30"),
])
def test_simulate_refuses_an_empty_replay_before_writing(tmp_path, candles_csv, restore_logging, capsys,
                                                         extra, expected):
    sim_dir = tmp_path / "sim"
    argv = ["simulate", "--data", str(candles_csv), "--strategy", "donchian", "--state-dir", str(sim_dir), *extra]
    assert cli.main(argv) == 1
    assert expected in capsys.readouterr().err
    assert not sim_dir.exists()


def test_simulate_refuses_a_short_strategy_before_writing(tmp_path, candles_csv, restore_logging, capsys):
    # Le vrai bot n'achète qu'au comptant ; avant : refus, mais un dossier vide restait.
    sim_dir = tmp_path / "sim"
    argv = ["simulate", "--data", str(candles_csv), "--strategy", "tsmom", "--param", "lookback=20",
            "--param", "allow_short=true", "--state-dir", str(sim_dir)]
    assert cli.main(argv) == 1
    assert "allow_short : la vente à découvert n'existe que dans le labo" in capsys.readouterr().err
    assert not sim_dir.exists()


def test_simulate_runs_with_two_candles_to_replay(tmp_path, candles_csv, restore_logging, capsys):
    argv = ["simulate", "--data", str(candles_csv), "--strategy", "donchian", "--state-dir", str(tmp_path / "sim"),
            "--from", "2021-11-28"]
    assert cli.main(argv) == 0
    assert "du 2021-11-28 au 2021-11-29" in capsys.readouterr().out


# --------------------------------------------------------------------------- #
# INT-5 : --start / --end hors des données : message clair, pas « float NaN ».

@pytest.mark.parametrize("command", [
    ["backtest", "--start", "2030-01-01"],
    ["backtest", "--end", "2010-01-01"],
    ["sweep", "--start", "2021-11-30", "--grid", "entry=55"],  # une seule bougie
    ["walkforward", "--start", "2030-01-01", "--grid", "entry=55"],
    ["simulate", "--start", "2030-01-01"],
])
def test_dates_outside_the_data_are_refused_clearly(tmp_path, candles_csv, restore_logging, capsys, command):
    argv = [command[0], "--data", str(candles_csv), *command[1:]]
    if command[0] == "simulate":
        argv += ["--state-dir", str(tmp_path / "sim")]
    assert cli.main(argv) == 1
    err = capsys.readouterr().err
    assert "Pas assez de bougies entre --start et --end (données du 2020-01-01 au 2021-11-30)" in err
    assert "NaN" not in err


# --------------------------------------------------------------------------- #
# INT-6 : tournoi détaillé d'un bot au choix a priori : « — » en sélection.

def test_tournament_table_shows_no_selection_sharpe_for_an_a_priori_choice(tmp_path):
    import re

    from tradebot.lab import load_lab, run_lab
    from tradebot.lab_report import _tournament

    data = tmp_path / "data"
    data.mkdir()
    save_csv(make_candles(1500, seed=4, start="2017-01-01"), data / "AAA.csv")
    save_csv(make_candles(500, seed=2, start="2019-10-01"), data / "NEW.csv")
    (tmp_path / "lab.yaml").write_text("""
starting_cash: 1000
holdout_start: "2020-06-01"
min_selection_years: 3
min_sharpe: -99
candidates:
  crypto:
    - {name: buy_hold}
    - {name: donchian, params: {entry: 20, exit: 10}}
bots:
  - {name: A, symbol: A/USD, class: crypto, file: data/AAA.csv}
  - {name: Neuf, symbol: N/USD, class: crypto, file: data/NEW.csv, default: {name: donchian, params: {entry: 20, exit: 10}}}
simulate: {enabled: false}
""", encoding="utf-8")
    res = run_lab(load_lab(tmp_path / "lab.yaml"), simulate=False, progress=lambda *_: None)
    a, new = res.bots
    assert new.a_priori and not a.a_priori
    rows = {re.match(r"<th scope='row'>([^<]+)", r).group(1): r for r in _tournament(res).split("<tr>")[2:]}
    # Avant : « 0,00 → 1,02 retenue » et « sélection dès le … », comme si la candidate avait gagné.
    assert "choix a priori" in rows["Neuf"] and "sélection dès le" not in rows["Neuf"]
    assert re.findall(r"<span class='a'>([^<]+)</span>", rows["Neuf"]) == ["—", "—"]
    assert "retenue" in rows["Neuf"]
    # Un bot départagé par la sélection garde ses chiffres.
    assert "sélection dès le" in rows["A"] and "choix a priori" not in rows["A"]
    assert "—" not in "".join(re.findall(r"<span class='a'>([^<]+)</span>", rows["A"]))


# --------------------------------------------------------------------------- #
# INT-9 : le message de manque de bougies ne se contredit plus.

def test_too_few_candles_message_gives_the_real_minimum(candles_csv, restore_logging, capsys):
    base = ["backtest", "--data", str(candles_csv), "--strategy", "donchian"]
    # Avant : « Trop peu de bougies (57) : il en faut plus que la période de chauffe (56) ».
    assert cli.main([*base, "--start", "2021-10-05"]) == 1
    assert ("Trop peu de bougies (57) : il en faut au moins 58 (période de chauffe de 56, puis deux clôtures)"
            in capsys.readouterr().err)
    assert cli.main([*base, "--start", "2021-10-04"]) == 0  # 58 bougies : le minimum annoncé suffit


# --------------------------------------------------------------------------- #
# INT-10 : prix des derniers ordres à environ six chiffres, heure en intrajournalier.

def test_report_prices_keep_about_six_significant_digits():
    from tradebot.report import _price

    # Avant : 1,15 et 1,15 pour une entrée et son stop sur l'euro-dollar.
    assert (_price(1.152322), _price(1.146937)) == ("1,15232", "1,14694")
    assert _price(12.3456789) == "12,3457"
    assert _price(150.12345) == "150,123"
    assert _price(91234.567) == "91\u202f234,57"
    assert _price(0.5) == "0,500000" and _price(0.00001234) == "0,0000123400"  # jamais « 1.234e-05 »
    assert _price(float("nan")) == "—"


def _order_rows(page: str) -> list[str]:
    import re

    table = page.split("<h2>Derniers ordres</h2>")[1]
    return re.findall(r"<tr><th scope='row'>([^<]+)</th><td class='l'>[^<]+</td><td>([^<]+)</td>", table)


def test_report_shows_forex_prices_and_intraday_hours(tmp_path, restore_logging):
    fx = tmp_path / "EURUSD-1d.csv"
    save_csv(make_candles(700, seed=3, price=1.1, vol=0.006, freq="1B"), fx)
    out = tmp_path / "fx.html"
    assert cli.main(["backtest", "--data", str(fx), "--costs", "forex", "--param", "entry=40", "--param", "exit=15",
                     "--report", str(out)]) == 0
    rows = _order_rows(out.read_text(encoding="utf-8"))
    assert rows and all(len(price.split(",")[1]) == 5 for _, price in rows)
    assert all(len(when) == 10 for when, _ in rows)  # bougies journalières : la date seule

    h4 = tmp_path / "BTCUSDT-4h.csv"
    save_csv(make_candles(700, seed=3, freq="4h", price=30_000.0, vol=0.01), h4)
    out = tmp_path / "h4.html"
    assert cli.main(["backtest", "--data", str(h4), "--param", "entry=40", "--param", "exit=15",
                     "--report", str(out)]) == 0
    rows = _order_rows(out.read_text(encoding="utf-8"))
    assert rows and all(len(when) == 16 and when[10] == " " for when, _ in rows)  # « 22/10/2026 16:00 »
    assert any(not when.endswith("00:00") for when, _ in rows)


# --------------------------------------------------------------------------- #
# INT-11 : download garde la période demandée, quelle que soit la source.
# Aucun accès réseau : les sources sont remplacées par des séries factices.

def _weekday_series(first: str, last: str):
    import numpy as np
    import pandas as pd

    idx = pd.bdate_range(first, last, tz="UTC", name="time")
    close = 100 + np.arange(len(idx)) * 0.01
    return pd.DataFrame({"open": close, "high": close + 1, "low": close - 1, "close": close, "volume": 1.0},
                        index=idx)


def _download(tmp_path, *args):
    from tradebot.data import load_csv

    out = tmp_path / "out.csv"
    argv = ["download", *args, "--out", str(out)]
    assert cli.cmd_download(cli.build_parser().parse_args(argv)) == 0
    df = load_csv(out)
    return f"{df.index[0]:%Y-%m-%d}", f"{df.index[-1]:%Y-%m-%d}"


def test_download_keeps_the_requested_period_for_fx(tmp_path, monkeypatch):
    import pandas as pd

    from tradebot import sources

    days = pd.bdate_range("2000-01-03", "2003-12-31")
    fred = "Date,Country,Exchange rate\n" + "".join(f"{d:%Y-%m-%d},Euro,{1 / (1 + 1e-4 * i):.6f}\n"
                                                     for i, d in enumerate(days))
    monkeypatch.setattr(sources, "_get", lambda url, timeout=60: fred.encode())
    # Avant : 2000-01-03 → 2003-12-31 malgré --start et --end.
    assert _download(tmp_path, "--source", "fx", "--symbol", "EURUSD", "--start", "2002-01", "--end", "2002-06") \
        == ("2002-01-01", "2002-06-28")
    # Sans --start : tout l'historique (le labo s'en sert), pas seulement depuis 2005.
    assert _download(tmp_path, "--source", "fx", "--symbol", "EURUSD") == ("2000-01-03", "2003-12-31")
    with pytest.raises(RuntimeError, match="période demandée"):
        _download(tmp_path, "--source", "fx", "--symbol", "EURUSD", "--start", "2010-01")


def test_download_keeps_the_requested_period_for_etf_and_yahoo(tmp_path, monkeypatch):
    from tradebot import sources

    monkeypatch.setattr(sources, "download_etf_mirror", lambda symbol: _weekday_series("2010-01-04", "2020-12-31"))
    assert _download(tmp_path, "--source", "etf", "--symbol", "SPY", "--start", "2015-03", "--end", "2015-06") \
        == ("2015-03-02", "2015-06-30")
    assert _download(tmp_path, "--source", "etf", "--symbol", "SPY") == ("2010-01-04", "2020-12-31")

    starts = []

    def yahoo(symbol, start="2000-01-01"):
        starts.append(start)
        return _weekday_series("2005-01-03", "2020-12-31")

    monkeypatch.setattr(sources, "download_yahoo", yahoo)
    # Avant : --end ignoré (jusqu'à aujourd'hui).
    assert _download(tmp_path, "--source", "yahoo", "--symbol", "SPY", "--end", "2019-12") == ("2005-01-03", "2019-12-31")
    assert _download(tmp_path, "--source", "yahoo", "--symbol", "SPY", "--start", "2018-02-15") \
        == ("2018-02-15", "2020-12-31")
    assert starts == ["2005-01-01", "2018-02-15"]  # 2005-01 par défaut, comme avant


def test_download_keeps_the_requested_end_for_ccxt(tmp_path, monkeypatch):
    import pandas as pd

    from tradebot import broker

    asked = []

    def fetch(exchange, symbol, timeframe, since=None, **_):
        asked.append(since)
        idx = pd.date_range("2024-01-01", "2024-12-31", tz="UTC", name="time")
        return pd.DataFrame({"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0}, index=idx)

    monkeypatch.setattr(broker, "make_exchange", lambda name: object())
    monkeypatch.setattr(cli, "fetch_ccxt", fetch)
    # Avant : --end ignoré.
    assert _download(tmp_path, "--source", "ccxt", "--symbol", "BTC/USD", "--start", "2024-03", "--end", "2024-06") \
        == ("2024-03-01", "2024-06-30")
    assert f"{asked[0]:%Y-%m-%d}" == "2024-03-01"


def test_download_refuses_an_end_that_is_not_a_month(tmp_path, monkeypatch):
    from tradebot import sources

    monkeypatch.setattr(sources, "download_fx", lambda pair: _weekday_series("2010-01-04", "2020-12-31"))
    assert _download(tmp_path, "--source", "fx", "--symbol", "EURUSD", "--end", "2019-12") == ("2010-01-04", "2019-12-31")
    # Avant : « --end 2019 » gardait en silence janvier 2019 seulement (fin au 2019-01-31).
    for end in ("2019", "2019-12-31"):
        with pytest.raises(ValueError, match=f"--end '{end}' : un mois au format AAAA-MM est attendu"):
            _download(tmp_path, "--source", "fx", "--symbol", "EURUSD", "--end", end)


def test_download_help_says_which_sources_default_to_2005(capsys):
    with pytest.raises(SystemExit):
        cli.build_parser().parse_args(["download", "--help"])
    text = " ".join(capsys.readouterr().out.split())
    assert "2005-01 pour binance, ccxt et yahoo ; tout l'historique pour etf et fx" in text


# --------------------------------------------------------------------------- #
# R5 : fin de série en retard signalée aussi pour Yahoo et le forex (même seuil
# que les copies GitHub des ETF : plus d'une semaine de bourse).

@pytest.mark.parametrize("source, symbol", [("fx", "EURUSD"), ("yahoo", "SPY")])
def test_download_warns_when_a_weekday_series_stops_early(tmp_path, monkeypatch, capsys, source, symbol):
    from datetime import datetime, timezone

    from tradebot import data, sources

    series = {"last": "2026-11-06"}
    monkeypatch.setattr(sources, "download", lambda source, symbol, start=None: _weekday_series("2026-01-01",
                                                                                                 series["last"]))

    def frozen(day):
        class Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                when = datetime(*day, 12, tzinfo=timezone.utc)
                return when if tz is None else when.astimezone(tz)

        monkeypatch.setattr(data, "datetime", Frozen)

    # Avant : rien, alors qu'il manquait six semaines de séances.
    frozen((2026, 12, 21))
    _download(tmp_path, "--source", source, "--symbol", symbol)
    assert ("Attention : 30 jours ouvrés sans données après la dernière séance (2026-11-06) : source pas encore "
            "à jour, ou cotation arrêtée ?") in capsys.readouterr().out
    # Une semaine de bourse de retard (série H.10 du forex, hebdomadaire) : rien à signaler.
    series["last"] = "2026-12-11"
    _download(tmp_path, "--source", source, "--symbol", symbol)
    assert "Attention" not in capsys.readouterr().out
    # Avec --end : jusqu'à la fin de la période demandée seulement.
    series["last"] = "2026-11-27"
    _download(tmp_path, "--source", source, "--symbol", symbol, "--end", "2026-11")
    assert "Attention" not in capsys.readouterr().out
    _download(tmp_path, "--source", source, "--symbol", symbol, "--end", "2026-12")
    assert "Attention : 15 jours ouvrés sans données après la dernière séance (2026-11-27)" in capsys.readouterr().out
