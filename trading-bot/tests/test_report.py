"""Rapport HTML du backtest : même format que les tableaux de bord du labo."""

import re

from tradebot import cli
from tradebot.data import save_csv
from tradebot.report import strategy_title

from conftest import make_candles


def test_backtest_report_page(tmp_path):
    data = tmp_path / "BTCUSDT-1d.csv"
    save_csv(make_candles(700, seed=3), data)
    out = tmp_path / "rapport.html"
    assert cli.main(["backtest", "--data", str(data), "--param", "entry=40", "--param", "exit=15",
                     "--report", str(out)]) == 0
    page = out.read_text(encoding="utf-8")
    assert page.startswith("<!DOCTYPE html>")
    # Titre lisible, avec les périodes réellement testées.
    assert "<h1>Backtest : Canal de Donchian 40/15</h1>" in page
    assert "frais 0,80 % et glissement 0,05 % par ordre" in page
    # Chiffres à la française, deux graphiques interactifs, ordres et années.
    assert re.search(r"Rendement par an</div><div class='v'>[+−]\d+,\d %", page)
    assert page.count('type="application/json"') == 2
    assert "Année par année" in page and "Derniers ordres" in page
    assert not re.search(r"\bnan\b", page, re.IGNORECASE)
    assert not re.search(r"\d\.\d+ %", page)  # pas de point décimal à l'anglaise


def test_strategy_title_uses_the_real_settings():
    assert strategy_title("donchian", {}) == "Canal de Donchian 55/20"
    assert strategy_title("donchian", {"entry": 40, "allow_short": True}) == "Canal de Donchian 40/20 (achat/vente)"
    assert strategy_title("trend", {"fast": 10}) == "Croisement de moyennes 10/100"
    assert strategy_title("inconnue", {}) == "inconnue"
