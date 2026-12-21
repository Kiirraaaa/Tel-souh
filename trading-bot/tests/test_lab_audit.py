"""Labo : constats de l'audit (fenêtres de sélection, références, plafond,
graphiques, échappement, lab.yaml, vrai bot comparé au backtest)."""

import dataclasses
import json
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from tradebot.backtest import COST_PRESETS, run_backtest
from tradebot.data import save_csv
from tradebot.lab import (_candidate, cap_weights, check_simulation, combine, load_lab, period_stats, run_lab,
                          split_periods, text_summary)
from tradebot.lab_report import line_chart, render_lab, stacked_area
from tradebot.risk import RiskLimits
from tradebot.strategies import build_strategy

from conftest import make_candles

QUIET = {"progress": lambda *_: None}


class _Text(HTMLParser):
    """Texte affiché d'une page : sans balises, scripts ni styles ; les
    cellules de tableau sont aussi relevées, ligne par ligne."""

    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self.rows: list[list[str]] = []
        self._skip = 0
        self._cell: list[str] | None = None

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip += 1
        elif tag == "tr":
            self.rows.append([])
        elif tag in ("th", "td"):
            self._cell = []
        elif self._cell is not None:  # balise dans une cellule (étiquette sur sa ligne)
            self._cell.append(" ")
        self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self._skip -= 1
        elif tag in ("th", "td") and self._cell is not None and self.rows:
            self.rows[-1].append(" ".join("".join(self._cell).split()))
            self._cell = None
        self.parts.append(" ")

    def handle_data(self, data):
        if not self._skip:
            self.parts.append(data)
            if self._cell is not None:
                self._cell.append(data)


def _parse(page: str) -> _Text:
    parser = _Text()
    parser.feed(page)
    parser.close()
    return parser


def _text(page: str) -> str:
    """Texte affiché d'une page HTML, entités décodées et espaces normalisées."""
    return " ".join("".join(_parse(page).parts).split())


def _row(page: str, first: str, after: str = "") -> list[str]:
    """Cellules de la première ligne de tableau qui commence par `first`
    (après le texte `after` s'il est donné)."""
    rows = _parse(page[page.index(after):] if after else page).rows
    return next(r for r in rows if r and r[0] == first)


class _Scripts(HTMLParser):
    """Éléments <script> d'une page, comme un navigateur les découpe."""

    def __init__(self) -> None:
        super().__init__()
        self.blocks: list[tuple[dict, str]] = []
        self._open: list | None = None

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self._open = [dict(attrs), ""]

    def handle_data(self, data):
        if self._open is not None:
            self._open[1] += data

    def handle_endtag(self, tag):
        if tag == "script" and self._open is not None:
            self.blocks.append((self._open[0], self._open[1]))
            self._open = None


def _scripts(page: str) -> list[tuple[dict, str]]:
    parser = _Scripts()
    parser.feed(page)
    parser.close()
    return parser.blocks


def _chart_data(page: str) -> list[dict]:
    return [json.loads(text) for attrs, text in _scripts(page) if attrs.get("type") == "application/json"]


# --------------------------------------------------------------------------- #
# Un petit labo : trois marchés, dont un (« Obligations ») qui s'arrête tôt
# --------------------------------------------------------------------------- #

LAB_YAML = """
starting_cash: 1000
holdout_start: "2019-01-01"
min_selection_years: 1
min_sharpe: -99
report: rapport.html
candidates:
  etf:
    - {name: buy_hold}
    - {name: donchian, params: {entry: 20, exit: 10}}
    - {name: sma_filter, params: {sma: 200}}
bots:
  - {name: Actions, symbol: S/USD, class: etf, file: data/S.csv}
  - {name: Or, symbol: G/USD, class: etf, file: data/G.csv}
  - {name: Obligations, symbol: T/USD, class: etf, file: data/T.csv}
portfolio: {start: "2017-01-01", vol_window: 126, max_weight: 0.25}
benchmarks:
  - {name: "Actions seules", weights: {S/USD: 1.0}}
  - {name: "60/40", weights: {S/USD: 0.6, T/USD: 0.4}}
simulate: {enabled: false, state_dir: state}
"""


def _write_lab(root: Path, text: str = LAB_YAML) -> Path:
    data = root / "data"
    data.mkdir(exist_ok=True)
    save_csv(make_candles(1600, seed=4, start="2016-01-01"), data / "S.csv")
    save_csv(make_candles(1600, seed=9, start="2016-01-01"), data / "G.csv")
    save_csv(make_candles(1300, seed=2, start="2016-01-01"), data / "T.csv")  # s'arrête le 23/07/2019
    path = root / "lab.yaml"
    path.write_text(text)
    return path


@pytest.fixture(scope="module")
def lab_run(tmp_path_factory):
    lab = load_lab(_write_lab(tmp_path_factory.mktemp("labo")))
    return run_lab(lab, simulate=False, **QUIET)


def _bot(res, name):
    return next(b for b in res.bots if b.spec.name == name)


# --------------------------------------------------------------------------- #
# Tournoi : une seule fenêtre de sélection par marché
# --------------------------------------------------------------------------- #

def test_candidates_share_one_selection_window(lab_run):
    hold = lab_run.config.holdout_start
    for bot in lab_run.bots:
        starts = {e.result.active_equity.index[0] for e in bot.entries}
        assert len(starts) > 1  # chauffes différentes : achat-conservation tout de suite, moyenne 200 jours bien après
        # Même durée de sélection pour toutes les candidates d'un marché.
        assert len({round(e.selection["years"], 9) for e in bot.entries}) == 1
        assert bot.selection_start == max(starts)
        for e in bot.entries:
            sel, test = split_periods(e.result.active_equity, hold)
            # Sélection : même période pour toutes, à partir de la plus lente.
            assert e.selection == pytest.approx(period_stats(e.result, sel[sel.index >= bot.selection_start]), nan_ok=True)
            # Test : inchangé.
            assert e.test == pytest.approx(period_stats(e.result, test), nan_ok=True)
    page = _text(render_lab(lab_run))
    assert f"sélection dès le {lab_run.bots[0].selection_start:%d/%m/%Y}" in page


# --------------------------------------------------------------------------- #
# Références à poids fixes et marchés qui s'arrêtent plus tôt
# --------------------------------------------------------------------------- #

def test_fixed_weight_benchmark_stops_with_its_shortest_component(lab_run):
    bench = lab_run.benchmarks["60/40"]
    bonds_end = _bot(lab_run, "Obligations").data.index[-1]
    assert bench.equity.index[-1] == bonds_end
    # Jamais 100 % actions sous le nom « 60/40 » : chaque révision garde 60/40.
    assert bench.weights["S/USD"].to_numpy() == pytest.approx(0.6)
    assert bench.weights["T/USD"].to_numpy() == pytest.approx(0.4)
    # La référence sans obligations va, elle, jusqu'au bout.
    assert lab_run.benchmarks["Actions seules"].equity.index[-1] == lab_run.end


def test_benchmark_without_common_test_period_is_skipped(tmp_path):
    text = LAB_YAML.replace('holdout_start: "2019-01-01"', 'holdout_start: "2019-09-01"')
    res = run_lab(load_lab(_write_lab(tmp_path, text)), simulate=False, **QUIET)
    assert "60/40" not in res.benchmarks and "Actions seules" in res.benchmarks
    # Le tableau de bord se construit quand même, et dit pourquoi la référence manque.
    why = "ses composantes n'ont pas de période commune pendant le test"
    assert res.skipped == {"60/40": why}
    assert f"Référence « 60/40 » non montrée : {why}." in _text(render_lab(res))
    assert f"Référence « 60/40 » non calculée : {why}." in text_summary(res)


def test_early_end_is_stated_in_summary_and_dashboard(lab_run):
    summary = text_summary(lab_run)
    assert "Période de test : du 2019-01-01 au 2020-05-18" in summary
    line = next(r for r in summary.splitlines() if r.startswith("Obligations"))
    assert "test jusqu'au 2019-07-23 (fin des données)" in line
    line = next(r for r in summary.splitlines() if r.startswith("60/40"))
    assert "jusqu'au 2019-07-23" in line
    assert "jusqu'au" not in next(r for r in summary.splitlines() if r.startswith("Actions seules"))
    assert ("Obligations : plus de données après le 2019-07-23 ; dans les portefeuilles de bots, sa part va "
            "aux autres bots à la révision suivante.") in summary

    page = render_lab(lab_run)
    flat = _text(page)
    assert "60/40 (jusqu'au 23/07/2019)" in flat  # tableau et légendes
    assert "Actions seules (jusqu'au" not in flat
    assert "« 60/40 » s'arrête le 23/07/2019, avec les données de sa composante Obligations" in flat
    assert "Obligations : plus de données après le 23/07/2019." in flat
    assert "Dernières données : le 18/05/2020, sauf le 23/07/2019 pour Obligations." in flat
    assert "Obligations jusqu'au 23/07/2019" in flat  # ligne du tableau des bots
    # Dans les graphiques, la série s'arrête à sa dernière donnée.
    for chart in _chart_data(page):
        for s in chart["s"]:
            if s["n"].startswith("60/40") and chart["k"] != "share":
                last = max(i for i, v in enumerate(s["v"]) if v is not None)
                assert chart["d"][last] == "23/07/2019"
    # Tournoi : les Sharpe de test des obligations s'arrêtent aussi le 23/07/2019.
    tournament = _text(page[page.index("Le tournoi en détail"):page.index("Les bots se ressemblent-ils")])
    assert "Obligations sélection dès le" in tournament and "test jusqu'au 23/07/2019" in tournament
    assert tournament.count("test jusqu'au") == 1
    # Portefeuille sans aucune révision calculée : la note reste lisible.
    bare = dataclasses.replace(lab_run, portfolio=dataclasses.replace(lab_run.portfolio, weights=pd.DataFrame()))
    assert "est ensuite répartie entre les autres bots à la révision suivante" in _text(render_lab(bare))


# --------------------------------------------------------------------------- #
# Parité de risque : le plafond par bot tient toujours
# --------------------------------------------------------------------------- #

def test_cap_weights_keeps_the_cap_with_few_curves():
    w = cap_weights(pd.Series({"a": 10.0, "b": 1.0, "c": 1.0}), 0.25)
    assert w.to_dict() == pytest.approx({"a": 0.25, "b": 0.25, "c": 0.25})  # le reste : liquidités
    w = cap_weights(pd.Series({"a": 10.0, "b": 1.0, "c": 1.0, "d": 1.0, "e": 1.0}), 0.25)
    assert w.max() <= 0.25 + 1e-12 and w.sum() == pytest.approx(1.0)


def test_combine_keeps_capped_remainder_in_cash():
    idx = pd.date_range("2020-01-01", periods=200, freq="1D", tz="UTC")
    curves = {k: pd.Series(100 * 1.001 ** np.arange(200), index=idx) for k in "abc"}
    p = combine(curves, idx[100], 1000.0, max_weight=0.25)
    assert p.weights.max(axis=1).max() <= 0.25 + 1e-12
    assert p.weights.sum(axis=1).to_numpy() == pytest.approx(0.75)
    # Vingt jours plus tard, avant la révision de mai : 750 placés, 250 en liquidités.
    assert p.equity.loc[idx[120]] == pytest.approx(750 * 1.001 ** 20 + 250, rel=1e-9)


def test_combine_without_cap_keeps_nothing_in_cash():
    # Poids qui font 1 (poids égaux, références) : tout est placé, comme avant
    # le plafond ; pas même un reliquat d'arrondi gardé à part, qui ferait
    # encore valoir quelque chose à des courbes ruinées.
    idx = pd.date_range("2020-01-01", periods=40, freq="1D", tz="UTC")
    ruined = pd.Series(np.r_[1.0, np.zeros(39)], index=idx)
    for k in range(20):
        p = combine({n: ruined for n in "abc"}, idx[0], 1000.0 + 0.37 * k, fixed={n: 1.0 for n in "abc"})
        assert p.equity.iloc[0] == pytest.approx(1000.0 + 0.37 * k, rel=1e-15)
        assert p.equity.iloc[-1] == 0.0


def test_dashboard_states_the_cap_and_shows_the_cash(lab_run):
    assert lab_run.portfolio.weights.max(axis=1).max() <= 0.25 + 1e-12
    page = render_lab(lab_run)
    flat = _text(page)
    assert ("au plus 25 % par bot ; avec moins de 4 bots à répartir, ce que ce plafond empêche de placer "
            "reste en liquidités") in flat
    share = next(c for c in _chart_data(page) if c["k"] == "share")
    cash = next(s for s in share["s"] if s["n"] == "Liquidités")
    assert min(cash["v"]) >= 0.25 - 1e-4


def test_dashboard_with_six_benchmarks(lab_run):
    ref = lab_run.benchmarks["Actions seules"]
    res = dataclasses.replace(lab_run, benchmarks={f"Référence {k}": ref for k in range(1, 7)})
    flat = _text(render_lab(res))
    assert all(f"Référence {k}" in flat for k in range(1, 7))


# --------------------------------------------------------------------------- #
# Graphiques
# --------------------------------------------------------------------------- #

def test_chart_keeps_a_one_day_trough_when_thinning():
    idx = pd.date_range("2012-01-01", periods=3000, freq="1D", tz="UTC")
    s = pd.Series(np.linspace(100.0, 200.0, 3000), index=idx)
    s.iloc[1003] = 50.0  # krach d'un jour
    dd = s / s.cummax() - 1
    page = line_chart({"A": (s, "var(--s1)")}, "Capital") + line_chart({"A": (dd, "var(--s1)")}, "Recul", kind="pct")
    capital, recul = _chart_data(page)
    assert min(v for v in capital["s"][0]["v"] if v is not None) == 50.0
    assert min(v for v in recul["s"][0]["v"] if v is not None) == pytest.approx(dd.min(), abs=1e-6)
    assert len(capital["x"]) <= 500 and len(recul["x"]) <= 500
    assert capital["d"][0] == "01/01/2012" and capital["d"][-1] == f"{idx[-1]:%d/%m/%Y}"


def test_chart_stops_a_series_at_its_last_date():
    idx = pd.date_range("2020-01-01", periods=400, freq="1D", tz="UTC")
    full = pd.Series(np.linspace(100.0, 150.0, 400), index=idx)
    short = pd.Series(np.linspace(100.0, 90.0, 300), index=idx[:300])
    page = line_chart({"Long": (full, "var(--s1)"), "Court": (short, "var(--s2)")}, "Capital")
    (data,) = _chart_data(page)
    court = data["s"][1]["v"]
    last = max(i for i, v in enumerate(court) if v is not None)
    assert data["d"][last] == f"{short.index[-1]:%d/%m/%Y}"
    assert page.count('class="end"') == 1  # étiquette de marge pour la seule série complète


def test_chart_json_cannot_close_its_script_element():
    name = "X</script><script>alert(1)</script> & co\u2028"
    idx = pd.date_range("2020-01-01", periods=50, freq="1D", tz="UTC")
    s = pd.Series(np.linspace(100.0, 110.0, 50), index=idx)
    weights = pd.DataFrame({name: [0.4, 0.5], "Liquidités": [0.6, 0.5]}, index=idx[[0, 31]])
    for page in (line_chart({name: (s, "var(--s1)"), "B": (s * 1.1, "var(--s2)")}, "Capital"),
                 stacked_area(weights, "Parts", {name: "var(--s1)", "Liquidités": "var(--s2)"})):
        blocks = _scripts(page)
        assert len(blocks) == 1 and blocks[0][0]["type"] == "application/json"
        raw = blocks[0][1]
        assert "<" not in raw and ">" not in raw and "&" not in raw and "\u2028" not in raw
        assert json.loads(raw)["s"][0]["n"] == name


def test_dashboard_escapes_names_from_lab_yaml(tmp_path):
    evil = "Actions</script><img src=x onerror=alert(1)>"
    text = LAB_YAML.replace("name: Actions,", f"name: '{evil}',").replace('"Actions seules"', '"Réf </script><b>"')
    res = run_lab(load_lab(_write_lab(tmp_path, text)), simulate=False, **QUIET)
    page = render_lab(res)
    blocks = _scripts(page)
    charts = page.count("<figure")
    assert len(blocks) == charts + 1  # une donnée par graphique, plus le script de survol
    names = {s["n"] for attrs, raw in blocks if attrs.get("type") == "application/json" for s in json.loads(raw)["s"]}
    assert evil in names and "Réf </script><b>" in names
    assert "<img" not in page


# --------------------------------------------------------------------------- #
# lab.yaml : une faute de frappe est refusée, avec la clé et la section
# --------------------------------------------------------------------------- #

VALID_YAML = """
starting_cash: 1000
holdout_start: "2019-01-01"
costs:
  crypto: {fee_rate: 0.001, slippage: 0.0005}
risk:
  max_drawdown_halt: 0.5
candidates:
  crypto:
    - {name: buy_hold}
    - {name: donchian, params: {entry: 20, exit: 10}}
bots:
  - {name: A, symbol: A/USD, class: crypto, file: data/A.csv, default: {name: buy_hold}}
portfolio: {start: "2017-01-01", max_weight: 0.25}
benchmarks:
  - {name: "A seul", weights: {A/USD: 1.0}}
simulate: {enabled: false, state_dir: state}
"""


def test_valid_lab_yaml_and_shipped_lab_yaml_load(tmp_path):
    (tmp_path / "lab.yaml").write_text(VALID_YAML)
    lab = load_lab(tmp_path / "lab.yaml")
    assert lab.bots[0].default.name == "buy_hold" and lab.portfolio["max_weight"] == 0.25
    shipped = load_lab(Path(__file__).resolve().parents[1] / "lab.yaml")
    assert len(shipped.bots) == 13


@pytest.mark.parametrize("old, new, key, where", [
    ('holdout_start: "2019-01-01"', 'holdout_start: "2019-01-01"\nmin_sharp: 0.9', "min_sharp", "« lab.yaml »"),
    ("starting_cash: 1000", "starting_cash: 1000\nholdout_strat: 2015-01-01", "holdout_strat", "« lab.yaml »"),
    ("default: {name: buy_hold}", "defaut: {name: buy_hold}", "defaut", "« lab.yaml › bots › A »"),
    ("default: {name: buy_hold}", "default: {name: buy_hold, param: {}}", "param", "« lab.yaml › bots › A › default »"),
    ("{name: donchian, params:", "{name: donchian, parms:", "parms", "« lab.yaml › candidates › crypto › donchian »"),
    ("slippage: 0.0005}", "slipage: 0.0005}", "slipage", "« lab.yaml › costs › crypto »"),
    ("max_drawdown_halt: 0.5", "max_drawdown_hlt: 0.5", "max_drawdown_hlt", "« lab.yaml › risk »"),
    ("max_weight: 0.25}", "max_weigth: 0.25}", "max_weigth", "« lab.yaml › portfolio »"),
    ('weights: {A/USD: 1.0}', 'weight: {A/USD: 1.0}', "weight", "« lab.yaml › benchmarks › A seul »"),
    ("enabled: false", "enable: false", "enable", "« lab.yaml › simulate »"),
    (", file: data/A.csv", "", "file", "« lab.yaml › bots › A »"),
    # Réglage ou stratégie inconnus : refusés par la stratégie, mais situés.
    ("{entry: 20, exit: 10}", "{entr: 20, exit: 10}", "entr", "« lab.yaml › candidates › crypto › donchian »"),
    ("default: {name: buy_hold}", "default: {name: buy_and_hold}", "buy_and_hold", "« lab.yaml › bots › A › default »"),
    # Une référence sur un marché mal écrit ne disparaît pas en silence.
    ("weights: {A/USD: 1.0}", "weights: {A/USDT: 1.0}", "A/USDT", "« lab.yaml › benchmarks › A seul › weights »"),
    ("weights: {A/USD: 1.0}", 'weights: {A/USD: "0,6"}', "0,6", "« lab.yaml › benchmarks › A seul › weights »"),
    ("weights: {A/USD: 1.0}", "weights: {A/USD: -1}", "-1", "« lab.yaml › benchmarks › A seul › weights »"),
    ("weights: {A/USD: 1.0}", "weights: {}", "poids positif", "« lab.yaml › benchmarks › A seul › weights »"),
])
def test_lab_yaml_rejects_unknown_or_missing_keys(tmp_path, old, new, key, where):
    assert old in VALID_YAML
    (tmp_path / "lab.yaml").write_text(VALID_YAML.replace(old, new, 1))
    with pytest.raises(ValueError) as err:
        load_lab(tmp_path / "lab.yaml")
    message = str(err.value)
    assert key in message and where in message


def test_candidate_alone_names_the_strategy_in_errors():
    # Appel à un seul argument (comme pour l'univers de marchés) : message situé lui aussi.
    assert _candidate({"name": "donchian", "params": {"entry": 20}}).params == {"entry": 20}
    with pytest.raises(ValueError) as err:
        _candidate({"name": "donchian", "params": {"entr": 20}})
    assert "« stratégie »" in str(err.value) and "entr" in str(err.value)


# --------------------------------------------------------------------------- #
# Le vrai bot comparé à son backtest, ordre par ordre
# --------------------------------------------------------------------------- #

@pytest.fixture(scope="module")
def twin():
    df = make_candles(700, seed=3, start="2018-01-01")
    strat = build_strategy("donchian", "1d", {"entry": 20, "exit": 10})
    res = run_backtest(df, strat, COST_PRESETS["crypto"], RiskLimits(), starting_cash=1000.0,
                       start_at=pd.Timestamp("2019-01-01", tz="UTC"))
    assert len(res.trades) > 6 and (res.trades["reason"] == "stop déclenché").any()
    return df, res


def _journal(df, trades) -> pd.DataFrame:
    """Journal que tiendrait un bot qui fait exactement comme le backtest : un
    ordre au marché est noté à la bougie de la décision (la veille de son
    exécution), un stop à la bougie où il s'exécute."""
    rows = []
    for t in trades.itertuples():
        pos = df.index.get_loc(t.time)
        candle = df.index[pos if t.reason == "stop déclenché" else pos - 1]
        rows.append({"candle": candle.isoformat(), "side": t.side, "qty": t.qty, "price": t.price, "reason": t.reason})
    return pd.DataFrame(rows, columns=["candle", "side", "qty", "price", "reason"])


def _sim(df, res, journal=None, equity=None, errors=(), halted=None):
    return SimpleNamespace(journal=_journal(df, res.trades) if journal is None else journal,
                           equity=res.active_equity if equity is None else equity,
                           errors=list(errors), halted=halted, stops_placed=0)


def test_simulation_check_identical(twin):
    df, res = twin
    chk = check_simulation(_sim(df, res), res, df.index)
    assert chk.identical and chk.matching == chk.bot_orders == chk.backtest_orders == len(res.trades)
    assert chk.verdict() == "identiques" and chk.equity_gap == 0.0


def test_simulation_check_shifted_order(twin):
    df, res = twin
    journal = _journal(df, res.trades)
    k = int(np.flatnonzero(journal["reason"] != "stop déclenché")[2])
    pos = df.index.get_loc(pd.Timestamp(journal.at[k, "candle"]))
    journal.at[k, "candle"] = df.index[pos + 1].isoformat()  # exécuté un jour plus tard
    chk = check_simulation(_sim(df, res, journal), res, df.index)
    assert not chk.identical and chk.matching == len(res.trades) - 1
    assert chk.first_gap == res.trades["time"].iloc[k]
    assert chk.verdict() == f"différents : 1 ordre(s) sans équivalent, le premier le {res.trades['time'].iloc[k]:%d/%m/%Y}"


def test_simulation_check_size_and_capital(twin):
    df, res = twin
    journal = _journal(df, res.trades)
    journal.at[0, "qty"] *= 1.05  # 5 % de plus sur un ordre de tout le capital
    chk = check_simulation(_sim(df, res, journal), res, df.index)
    assert chk.matching == len(res.trades) - 1 and not chk.identical
    assert chk.verdict() == f"différents : 1 ordre(s) sans équivalent, le premier le {res.trades['time'].iloc[0]:%d/%m/%Y}"
    equity = res.active_equity.copy()
    equity.iloc[len(equity) // 2:] *= 1.02
    chk = check_simulation(_sim(df, res, equity=equity), res, df.index)
    assert chk.matching == len(res.trades) and not chk.identical
    assert chk.verdict() == "différents : capital jusqu'à 2,0 % d'écart"
    assert chk.final_gap == pytest.approx(0.02)


def test_simulation_check_empty_or_truncated_journal(twin):
    df, res = twin
    first = res.trades["time"].iloc[0]
    empty = _journal(df, res.trades.iloc[:0])
    chk = check_simulation(_sim(df, res, empty, equity=pd.Series(1000.0, index=res.active_equity.index)), res, df.index)
    assert chk.bot_orders == 0 and chk.matching == 0 and not chk.identical
    assert chk.verdict().startswith(f"différents : {len(res.trades)} ordre(s) sans équivalent, le premier le {first:%d/%m/%Y}")
    short = _journal(df, res.trades.iloc[:2])
    chk = check_simulation(_sim(df, res, short), res, df.index)
    assert chk.matching == 2 and chk.backtest_orders == len(res.trades) and not chk.identical
    assert chk.first_gap == res.trades["time"].iloc[2]


def test_simulation_check_reports_errors_and_breaker(twin):
    df, res = twin
    chk = check_simulation(_sim(df, res, errors=["2019-03-01 : délai dépassé"]), res, df.index)
    assert chk.verdict() == "identiques ; 1 cycle(s) en erreur"
    chk = check_simulation(_sim(df, res, halted="perte de 45 % depuis le sommet"), res, df.index)
    assert chk.verdict() == "coupe-circuit : perte de 45 % depuis le sommet"


def test_dashboard_and_summary_do_not_call_an_idle_bot_identical(lab_run, twin):
    df, res = twin
    idle = _sim(df, res, _journal(df, res.trades.iloc[:0]), equity=pd.Series(1000.0, index=res.active_equity.index),
                errors=["2019-03-01 : délai dépassé"])
    bot = dataclasses.replace(_bot(lab_run, "Actions"), data=df, simulation=(idle, res))
    lab = dataclasses.replace(lab_run, bots=[bot if b.spec.name == "Actions" else b for b in lab_run.bots])
    page = render_lab(lab)
    # Ligne du bot dans le tableau de la simulation : ordres bot, backtest,
    # identiques, stops, rendements, écart de capital, perte max, erreurs, verdict.
    # (Les données d'emprunt s'arrêtent avant la fin du labo, ce que dit le nom.)
    row = _row(page, f"Actions jusqu'au {df.index[-1]:%d/%m/%Y}", after="Le vrai bot sur la plateforme virtuelle</h2>")
    assert "identiques" not in row[-1]
    assert row[-1].startswith(f"différents : {len(res.trades)} ordre(s) sans équivalent, le premier le ")
    assert row[1:4] == ["0", str(len(res.trades)), "0"] and row[-2] == "1"
    assert "Actions : 2019-03-01 : délai dépassé" in _text(page)  # cycles en erreur listés
    summary = text_summary(lab)
    row = next(r for r in summary.splitlines()[summary.splitlines().index(
        "Le vrai bot sur la plateforme virtuelle, comparé à son backtest sur la période de test :"):]
        if r.startswith("Actions"))
    assert f"0/{len(res.trades)}" in row and "différents" in row


def test_simulation_of_a_market_that_ends_early_says_so(lab_run):
    # Le vrai bot des obligations s'arrête avec leurs données (23/07/2019),
    # dix mois avant les autres : son tableau le dit, comme celui des bots.
    strat = {"name": "donchian", "params": {"entry": 20, "exit": 10}}
    bots = []
    for b in lab_run.bots:
        if b.spec.name in ("Actions", "Obligations"):
            res = run_backtest(b.data, build_strategy(strat["name"], "1d", strat["params"]), COST_PRESETS["etf"],
                               RiskLimits(), starting_cash=1000.0, start_at=lab_run.config.holdout_start)
            b = dataclasses.replace(b, simulation=(_sim(b.data, res), res))
        bots.append(b)
    lab = dataclasses.replace(lab_run, bots=bots)
    section = render_lab(lab)
    section = section[section.index("Le vrai bot sur la plateforme virtuelle</h2>"):]
    flat = _text(section[:section.index("</table>")])
    assert "Obligations jusqu'au 23/07/2019" in flat and flat.count("jusqu'au") == 1
    assert _row(section, "Obligations jusqu'au 23/07/2019")[-1] == "identiques"
    assert _row(section, "Actions")[-1] == "identiques"
    summary = text_summary(lab).splitlines()
    line = next(r for r in summary if r.startswith("Obligations") and "identiques" in r)
    assert line.endswith("(jusqu'au 2019-07-23, fin des données)")
    assert "jusqu'au" not in next(r for r in summary if r.startswith("Actions") and "identiques" in r)


# --------------------------------------------------------------------------- #
# Texte du tableau de bord : exécution des stops, actions et crypto / forex
# --------------------------------------------------------------------------- #

def test_dashboard_describes_both_stop_fills(lab_run):
    flat = _text(render_lab(lab_run))
    assert ("Actions et crypto : un stop est exécuté à son prix, ou à l'ouverture si le cours a sauté par-dessus. "
            "Forex : les données n'ont qu'un cours par jour (le fixing) ; un stop franchi est exécuté au fixing, "
            "hypothèse prudente.") in flat
    # « À savoir » le dit aussi, à côté de la source des cours de forex.
    assert ("Les stops y sont vérifiés d'une clôture à l'autre, pas en séance : un stop franchi est exécuté au "
            "fixing qui le franchit, pas à son niveau (hypothèse prudente).") in flat
