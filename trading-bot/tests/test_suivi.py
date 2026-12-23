"""Page de suivi : ce qu'elle affiche vient des fichiers des essais, sans rien inventer."""

import json
import re

import pandas as pd
import pytest

from tradebot import suivi


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@pytest.fixture
def folder(tmp_path):
    write(tmp_path / "match/comptes.csv", "bougie,bot,ia,ia_sans_nouvelles,moyenne_200,garder\n"
          "2027-01-04T00:00:00+00:00,1000,1000,1000,1000,1100\n2027-01-05T00:00:00+00:00,1050,1000,990,1000,880\n")
    for name in ("btc-usd", "eth-usd"):
        write(tmp_path / f"etat/{name}/state.json", json.dumps({"qty": 0.0, "halted": False}))
    return tmp_path


def plain(page):
    text = re.sub(r"<(script|style).*?</\1>", " ", page, flags=re.S)
    return " ".join(re.sub(r"<[^>]+>", " ", text).replace("\xa0", " ").replace("\u202f", " ").split())


def test_the_page_shows_each_account_and_says_what_has_not_started(folder):
    text = plain(suivi.render(folder))
    assert "Le bot attend, tout en argent" in text and "Relevé du 5 janvier 2027" in text
    assert "acheté le premier jour, plus touché −12,0 % 880,00 $ Pire baisse : 20,0 %" in text
    assert "décide chaque soir 0,0 % 1 000,00 $" in text  # pas de « +0,0 % »
    assert text.count("pas encore commencé") == 7  # krachs, fonds, et les cinq comptes en bourse
    assert "Aucun achat pour l'instant" in text


@pytest.mark.parametrize("btc, eth, title", [
    ({"qty": 0.1}, {"qty": 0.0}, "Le bot a du bitcoin"),
    ({"qty": 0.1}, {"qty": 2.0}, "Le bot a du bitcoin et de l'ether"),
    ({"qty": 0.1}, {"qty": 0.0, "halted": True}, "Le bot s'est arrêté tout seul"),
])
def test_the_title_says_what_the_bot_holds(folder, btc, eth, title):
    write(folder / "etat/btc-usd/state.json", json.dumps(btc))
    write(folder / "etat/eth-usd/state.json", json.dumps(eth))
    assert suivi.headline(folder)[0] == title


def test_orders_of_every_trial_most_recent_first(folder):
    write(folder / "etat/btc-usd/trades.csv", "time,symbol,side,value\n2027-01-04T00:20:00+00:00,BTC/USD,buy,400\n")
    write(folder / "krach/krachs.csv", "crypto,vente,gain\neth,2027-01-05T10:00:00+00:00,12.5\n")
    write(folder / "fonds/ordres.csv", "seance,fonds,sens,montant\n2027-01-04,FBTC,achat,390\n")
    write(folder / "bourse/ordres.csv", "seance,compte,fonds,sens,montant\n2027-01-02,frein,VFV,vente,500\n")
    texts = [t for _, t in suivi.orders(folder)]
    assert [t.split(" :")[0] for t in texts] == ["Krach éclair", "Fonds de Toronto", "Le bot", "S&P 500 avec frein"]
    assert "achat de BTC" in texts[2]
    assert f"{suivi.orders(folder)[2][0]:%Y-%m-%d}" == "2027-01-03"      # passé la veille au soir, heure de Toronto
    assert len(suivi.orders(folder, limit=2)) == 2


def test_news_text_stays_text_and_only_web_links_are_kept(folder):
    write(folder / "match/decisions.jsonl", json.dumps({
        "type": "decision", "bougie": "2027-01-05T00:00:00+00:00", "btc": 25, "eth": 0,
        "raison": "<script>alert(1)</script>", "sources": ["javascript:alert(1)", "https://www.exemple.org/a'b"]}) + "\n")
    page = suivi.render(folder)
    assert "<script>alert" not in page and "javascript:" not in page
    assert "25 % en bitcoin, 0 % en ether" in plain(page) and ">exemple.org</a>" in page
    assert "a'b" not in page  # l'apostrophe ne ferme pas l'attribut


def test_the_blend_follows_both_accounts_from_the_same_day():
    days = pd.to_datetime(["2027-01-04", "2027-01-05", "2027-01-06"])
    world = pd.Series([1000.0, 1100.0, 1050.0], days)
    bot = pd.Series([800.0, 1600.0], pd.to_datetime(["2027-01-03", "2027-01-05"]))  # déjà à −20 % ce jour-là
    assert suivi.blend(world, bot).tolist() == pytest.approx([1000.0, 1190.0, 1145.0])
    assert suivi.blend(world, pd.Series(dtype=float)).empty
    assert suivi.blend(world, bot[1:]).tolist() == pytest.approx([1000.0, 900 * 1050 / 1100 + 100])   # bot parti après


def test_next_dates_drop_those_already_past():
    dates = suivi.next_dates(pd.Timestamp("2027-04-02"))
    assert [f"{d:%Y-%m-%d}" for d, _ in dates] == ["2027-04-30", "2027-12-21", "2028-12-21", "2029-12-21"]


def test_the_ideas_are_grouped_by_verdict_and_an_unknown_verdict_stops_the_page(folder):
    assert "déjà testées" not in suivi.render(folder)          # pas de fichier, pas de rubrique
    write(folder / "idees.csv", "groupe,idee,resultat\nrejet,Lire <b>le marc</b>,\"rien, ou presque\"\n"
          "aide,Payer moins,3 points\n")
    page = suivi.render(folder)
    assert "Les 2 idées déjà testées" in plain(page) and "Lire &lt;b&gt;le marc" in page
    assert plain(page).index("Payer moins") < plain(page).index("Pas retenu (1)") < plain(page).index("rien, ou presque")
    assert suivi.tight("2 463 essais : 12 % de 85 gains") == "2\xa0463 essais\xa0: 12\xa0% de 85 gains"
    write(folder / "idees.csv", "groupe,idee,resultat\nrejeté,Lire,rien\n")
    with pytest.raises(ValueError, match="groupe inconnu"):
        suivi.render(folder)


def test_the_real_list_of_ideas_is_readable():
    rows = suivi.read_rows(suivi.ROOT / "essai-papier/idees.csv")
    assert len(rows) >= 24 and all(r["idee"] and r["resultat"] and None not in r for r in rows)
    assert "idées déjà testées" in suivi.ideas(suivi.ROOT / "essai-papier")


LIMITS = "jours,nom,bas,haut,perte,rien\n30,1 mois,-0.08,0.15,0.339,0.433\n365,1 an,-0.11,0.48,0.38,0.001\n"


@pytest.mark.parametrize("days, value, verdict", [
    (1, 700, "Trop tôt pour juger"),
    (30, 930, "dans ses limites habituelles"),
    (30, 910, "plus bas que d'habitude"),
    (31, 910, "dans ses limites habituelles"),      # au-delà d'un mois : les limites de la durée suivante
    (365, 1490, "plus haut que d'habitude"),
    (366, 1490, "Plus d'un an a passé"),
])
def test_the_page_says_whether_the_bot_is_in_its_usual_range(folder, days, value, verdict):
    write(folder / "limites.csv", LIMITS)
    start = pd.Timestamp("2027-01-04")
    text = plain(suivi.expectations(folder, pd.Series([1000.0, value], [start, start + pd.Timedelta(days=days)])))
    assert verdict in text and "En 1 mois En perte 34 % du temps, sans rien faire 43 % −8 % à +15 %" in text
    assert "En 1 an En perte 38 % du temps −11 %" in text      # « sans rien faire 0 % » n'est pas écrit
    assert suivi.expectations(folder / "vide", pd.Series([1000.0], [start])) == ""


def test_usual_range_counts_losses_and_idle_periods():
    days = pd.date_range("2022-01-01", periods=61, freq="D", tz="UTC")
    rows = suivi.usual(pd.Series([1000.0] * 31 + [990.0] * 30, days))
    assert [r["nom"] for r in rows] == ["1 mois", "3 mois", "6 mois", "1 an"]
    assert rows[0]["bas"] == rows[0]["haut"] == -0.01       # une seule période sur 31 sans perte
    assert rows[0]["perte"] == round(30 / 31, 3) and rows[0]["rien"] == round(1 / 31, 3)


def test_the_real_limits_are_readable():
    rows = suivi.read_rows(suivi.ROOT / "essai-papier" / "limites.csv")
    assert [int(r["jours"]) for r in rows] == [d for d, _ in suivi.SPANS]
    assert all(float(r["bas"]) < 0 < float(r["haut"]) for r in rows)


def test_a_damaged_file_stops_the_page(folder, capsys):
    out = folder / "suivi.html"
    assert suivi.main(["--dossier", str(folder), "--sortie", str(out)]) == 0 and out.exists()
    out.unlink()
    write(folder / "match/comptes.csv", "bougie,bot\n2027-01-04,abc\n")
    assert suivi.main(["--dossier", str(folder), "--sortie", str(out)]) == 2
    assert not out.exists() and "non écrite" in capsys.readouterr().err
