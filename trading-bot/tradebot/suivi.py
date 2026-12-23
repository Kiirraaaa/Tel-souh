"""Page de suivi des essais en argent fictif, faite pour un téléphone.

    python -m tradebot.suivi                 écrit reports/suivi.html
    python -m tradebot.suivi --limites data  recalcule essai-papier/limites.csv sur
                                             le passé (bougies journalières en CSV)

Lit seulement les fichiers de essai-papier/ : aucun accès à Internet, aucun
ordre, rien n'est modifié dans les essais. Un essai pas encore commencé est
annoncé comme tel ; un fichier abîmé arrête la page au lieu de l'inventer."""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pandas as pd

from . import bourse
from . import formats as fmt
from .lab_report import esc, script_json
from .report import write_report

ROOT = Path(__file__).resolve().parents[1]
START = 1000.0
CITY = "America/Toronto"
MONTHS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre",
          "novembre", "décembre")


@dataclass(frozen=True)
class Account:
    key: str
    name: str
    about: str
    file: str       # fichier des relevés, sous essai-papier/
    column: str
    color: str = ""  # une des quatre courbes du graphique


CRYPTO = (
    Account("bot", "Le bot", "achète les hausses, vend quand elles cassent", "match/comptes.csv", "bot", "--s1"),
    Account("krachs", "Le bot + krachs éclairs", "l'argent qui dort achète les chutes brutales", "krach/comptes.csv", "total"),
    Account("fonds", "Le bot, avec des fonds de Toronto", "mêmes ordres, moins de frais", "fonds/comptes.csv", "fonds"),
    Account("ia", "L'IA qui lit les nouvelles", "décide chaque soir", "match/comptes.csv", "ia", "--s3"),
    Account("ia_sans", "L'IA sans les nouvelles", "la même, sans rien lire", "match/comptes.csv", "ia_sans_nouvelles"),
    Account("moyenne", "Moyenne de 200 jours", "la règle la plus simple", "match/comptes.csv", "moyenne_200"),
    Account("garder", "Garder bitcoin et ether", "acheté le premier jour, plus touché", "match/comptes.csv", "garder", "--s2"),
)
STOCKS = (
    Account("monde", "Garder un fonds monde", "XEQT, plus touché", "bourse/comptes.csv", "monde", "--s4"),
    Account("monde_btc", "Monde + 5 % de bitcoin", "XEQT et un peu de FBTC", "bourse/comptes.csv", "monde_btc"),
    Account("sp500", "Garder le S&P 500", "VFV, plus touché", "bourse/comptes.csv", "sp500"),
    Account("frein", "S&P 500 avec frein", "sort quand la tendance d'un an casse", "bourse/comptes.csv", "frein"),
    Account("melange", "90 % monde + 10 % de bot", "calculé : une petite part de bot à côté du fonds", "", ""),
)


def day_text(day: pd.Timestamp) -> str:
    return f"{day.day}{'er' if day.day == 1 else ''} {MONTHS[day.month - 1]} {day.year}"


def local_day(when: str) -> str:
    """Le jour à Toronto d'une heure UTC : un ordre de 0 h 20 UTC y est passé la veille au soir."""
    return f"{pd.Timestamp(when).tz_convert(CITY):%Y-%m-%d}"


def gain_text(gain: float | None) -> str:
    return fmt.pct(gain, signed=gain is not None and round(gain, 3) != 0)


def read_rows(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open(newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def read_json(path: Path) -> dict[str, Any] | None:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def curve(folder: Path, account: Account) -> pd.Series:
    """Valeur du compte, jour par jour, ramenée à 1 000 au départ."""
    rows = read_rows(folder / account.file)
    points = {pd.Timestamp((r.get("bougie") or r["seance"])[:10]): float(r[account.column])
              for r in rows if r.get(account.column)}
    return pd.Series(points, dtype=float).sort_index()


def blend(world: pd.Series, bot: pd.Series, share: float = 0.10) -> pd.Series:
    """900 $ dans le fonds monde et 100 $ dans le bot version Toronto, le même
    jour, puis plus rien n'est déplacé (BOURSE.md). Le bot compte pour son
    gain en %, sans l'effet du dollar canadien."""
    known = bot.reindex(bot.index.union(world.index)).ffill().reindex(world.index).dropna()
    if known.empty:
        return pd.Series(dtype=float)
    first = known.index[0]
    base = START if first == world.index[0] else world[first]     # un bot parti après le fonds : on repart de 1 000
    return START * ((1 - share) * world[known.index] / base + share * known / known.iloc[0])


def worst_fall(values: pd.Series) -> float:
    peak = values.cummax().clip(lower=START)
    return float((1 - values / peak).max())


def holdings(folder: Path) -> tuple[list[str], list[str]]:
    """Cryptos détenues par le bot, et bots arrêtés par leur garde-fou."""
    held, halted = [], []
    for name, word in (("btc-usd", "du bitcoin"), ("eth-usd", "de l'ether")):
        state = read_json(folder / "etat" / name / "state.json") or {}
        if state.get("qty", 0) > 0:
            held.append(word)
        if state.get("halted"):
            halted.append(word)
    return held, halted


def headline(folder: Path) -> tuple[str, str]:
    held, halted = holdings(folder)
    if halted:
        return "Le bot s'est arrêté tout seul", "Sa perte a atteint la limite fixée. Regarde le dernier message de la session."
    if held:
        return f"Le bot a {' et '.join(held)}", "Il vendra quand la hausse cassera. Tu n'as rien à faire."
    return "Le bot attend, tout en argent", "Aucune hausse assez nette pour acheter. Tu n'as rien à faire."


def orders(folder: Path, limit: int = 8) -> list[tuple[pd.Timestamp, str]]:
    """Les derniers achats et ventes de tous les essais, les plus récents d'abord."""
    out: list[tuple[pd.Timestamp, str]] = []

    def note(when: str, text: str) -> None:
        out.append((pd.Timestamp(when).tz_localize(None).normalize(), text))
    names = {a.key: a.name for a in STOCKS}
    verb = {"buy": "achat", "sell": "vente"}
    for name in ("btc-usd", "eth-usd"):
        for r in read_rows(folder / "etat" / name / "trades.csv"):
            note(local_day(r["time"]), f"Le bot : {verb.get(r['side'], r['side'])} de {r['symbol'].split('/')[0]} "
                                 f"pour {fmt.money(float(r['value']), '$')}")
    for r in read_rows(folder / "krach" / "krachs.csv"):
        note(local_day(r["vente"]), f"Krach éclair : {r['crypto'].upper()} acheté puis revendu, "
                              f"{fmt.money(float(r['gain']), '$', signed=True)}")
    for r in read_rows(folder / "fonds" / "ordres.csv"):
        note(r["seance"], f"Fonds de Toronto : {r['sens']} de {r['fonds']} pour {fmt.money(float(r['montant']), '$')}")
    for r in read_rows(folder / "bourse" / "ordres.csv"):
        note(r["seance"], f"{names[r['compte']]} : {r['sens']} de {r['fonds']} "
                          f"pour {fmt.money(float(r['montant']), '$')}")
    return sorted(out, key=lambda o: o[0], reverse=True)[:limit]


def last_decision(folder: Path) -> dict[str, Any] | None:
    path = folder / "match" / "decisions.jsonl"
    if not path.exists():
        return None
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    return next((r for r in reversed(rows) if r["type"] == "decision"), None)


def account_list(accounts: tuple[Account, ...], curves: dict[str, pd.Series], unit: str, scale: float) -> str:
    items = []
    for a in accounts:
        values = curves[a.key]
        key = f"<i style='background:var({a.color})'></i>" if a.color else ""
        if values.empty:
            items.append(f"<li><div class='who'><b>{key}{esc(a.name)}</b><span>{esc(a.about)}</span></div>"
                         "<div class='val'><b>—</b><span>pas encore commencé</span></div></li>")
            continue
        gain = float(values.iloc[-1]) / START - 1
        width = min(50.0, abs(gain) / scale * 50)
        side = f"left:50%;width:{width:.1f}%" if gain >= 0 else f"right:50%;width:{width:.1f}%"
        items.append(
            f"<li><div class='who'><b>{key}{esc(a.name)}</b><span>{esc(a.about)}</span></div>"
            f"<div class='val'><b>{gain_text(gain)}</b><span>{fmt.money(float(values.iloc[-1]), unit)}</span></div>"
            f"<div class='bar'><u class='{'up' if gain >= 0 else 'down'}' style='{side}'></u></div>"
            f"<small>Pire baisse : {fmt.pct(worst_fall(values), signed=False)}</small></li>")
    return f"<ul class='accounts'>{''.join(items)}</ul>"


IDEAS = (("aide", "Ce qui aide"), ("essai", "À l'essai, en argent fictif"), ("rejet", "Pas retenu"))


def tight(text: str) -> str:
    """Jamais de retour à la ligne juste avant « % » ou « : », ni au milieu de « 2 463 »."""
    return re.sub(r"(?<=\d) (?=\d{3}\b)| (?=[%:;?!])", fmt.NBSP, text)


def ideas(folder: Path) -> str:
    """Toutes les idées testées, avec leur verdict (essai-papier/idees.csv, tenu à la main)."""
    rows = read_rows(folder / "idees.csv")
    if not rows:
        return ""
    if wrong := {r["groupe"] for r in rows} - {key for key, _ in IDEAS}:
        raise ValueError(f"groupe inconnu dans idees.csv : {', '.join(sorted(map(str, wrong)))}")
    out = ""
    for key, name in IDEAS:
        items = [r for r in rows if r["groupe"] == key]
        body = "<ul class='ideas'>" + "".join(
            f"<li><b>{esc(tight(r['idee']))}</b><span>{esc(tight(r['resultat']))}</span></li>" for r in items) + "</ul>"
        if items and key == "rejet":
            out += f"<details><summary>{name} ({len(items)})</summary>{body}</details>"
        elif items:
            out += f"<h3>{name}</h3>{body}"
    return (f"<section><h2>Les {len(rows)} idées déjà testées</h2><p class='unit'>Jugées sur le passé, frais compris, sauf l'IA. "
            f"Le passé ne garantit pas la suite.</p>{out}</section>")


SPANS = ((30, "1 mois"), (91, "3 mois"), (182, "6 mois"), (365, "1 an"))
SINCE = "2022-01-01"        # la période de jugement du README


def usual(equity: pd.Series) -> list[dict[str, Any]]:
    """Gain du bot sur toutes les périodes de 1 mois à 1 an : limites habituelles
    (9 périodes sur 10), et part des périodes en perte ou sans rien faire."""
    out = []
    for days, name in SPANS:
        gain = (equity.shift(-days) / equity - 1).dropna()
        out.append({"jours": days, "nom": name, "bas": round(gain.quantile(.05), 4), "haut": round(gain.quantile(.95), 4),
                    "perte": round((gain < -5e-5).mean(), 3), "rien": round((gain.abs() <= 5e-5).mean(), 3)})
    return out


def past_equity(folder: Path, data: Path) -> pd.Series:
    """Le bot de l'essai (bitcoin et ether, mêmes réglages et mêmes frais) rejoué depuis SINCE."""
    from . import fonds
    from .backtest import run_backtest
    from .data import load_csv
    from .portfolio import load_portfolio
    parts = [run_backtest(load_csv(data / f"{coin.upper()}USDT-1d.csv"), fonds.make_strategy(bot), bot.costs, bot.risk, bot.capital,
                          start_at=pd.Timestamp(SINCE, tz="UTC")).active_equity
             for coin, bot in fonds.settings(load_portfolio(folder / "essai.yaml")).items()]
    return sum(parts[1:], parts[0]).dropna()


def expectations(folder: Path, bot: pd.Series) -> str:
    """Ce qui est normal pour le bot, et où il en est (essai-papier/limites.csv)."""
    rows = read_rows(folder / "limites.csv")
    if not rows:
        return ""
    days, gain = (bot.index[-1] - bot.index[0]).days, float(bot.iloc[-1]) / START - 1
    row = next((r for r in rows if int(r["jours"]) >= days), None)
    if days < 30:
        verdict = "Trop tôt pour juger : reviens voir après un mois."
    elif row is None:
        verdict = "Plus d'un an a passé : c'est le jugement du match qui compte maintenant."
    elif gain < float(row["bas"]):
        verdict = "C'est plus bas que d'habitude. Un mauvais moment est possible, mais il faut regarder de près."
    elif gain > float(row["haut"]):
        verdict = "C'est plus haut que d'habitude. Ne compte pas sur la même chose pour la suite."
    else:
        verdict = "C'est dans ses limites habituelles."
    items = "".join(
        f"<li><div class='who'><b>En {esc(r['nom'])}</b><span>{tight(notes(r))}</span></div>"
        f"<div class='val'><b>{fmt.pct(float(r['bas']), 0)} à {fmt.pct(float(r['haut']), 0)}</b></div></li>" for r in rows)
    return (f"<section><h2>Ce qui est normal pour le bot</h2><p class='unit'>Ses résultats sur le passé, de 2022 à 2026, frais "
            f"compris : 9 fois sur 10, il était entre ces deux chiffres. Sur un an, cela ne fait que cinq années à comparer.</p><ul class='accounts'>{items}</ul>"
            f"<p><b>Aujourd'hui{fmt.NBSP}: {gain_text(gain)} après {days} jour{'s' if days > 1 else ''}.</b> {tight(verdict)}</p></section>")


def notes(row: dict[str, str]) -> str:
    still = float(row["rien"])
    return f"En perte {float(row['perte']) * 100:.0f} % du temps" + (f", sans rien faire {still * 100:.0f} %" if still >= .05 else "")


def next_dates(today: pd.Timestamp) -> list[tuple[pd.Timestamp, str]]:
    dates = [(pd.Timestamp("2027-03-22"), "Premier point : est-ce que tout tourne bien ? Trop tôt pour dire qui gagne."),
             (pd.Timestamp("2027-12-21"), "Premier vrai jugement du match, après 12 mois."),
             (pd.Timestamp("2028-12-21"), "Deuxième jugement, après 24 mois."),
             (pd.Timestamp("2029-12-21"), "Dernier jugement, après 36 mois.")]
    review = bourse.next_review(today.tz_localize("UTC")).tz_localize(None)
    return sorted([d for d in dates if d[0] > today] + [(review, "Le frein du S&P 500 est revu, comme à chaque fin de mois.")])


def render(folder: Path) -> str:
    curves = {a.key: curve(folder, a) for a in CRYPTO + STOCKS if a.file}
    curves["melange"] = blend(curves["monde"], curves["fonds"])
    bot = curves["bot"]
    if bot.empty:
        raise ValueError(f"aucun relevé du bot dans {folder}")
    today = max(c.index[-1] for c in curves.values() if len(c))
    title, advice = headline(folder)
    gains = [abs(float(c.iloc[-1]) / START - 1) for c in curves.values() if len(c)]
    scale = max(0.05, *gains)
    drawn = sorted((a for a in CRYPTO + STOCKS if a.color and len(curves[a.key])), key=lambda a: a.color)
    frame = pd.DataFrame({a.key: curves[a.key] for a in drawn}).sort_index()
    data = {"d": [day_text(d) for d in frame.index], "t": [int(d.timestamp()) for d in frame.index],
            "s": [{"n": a.name, "c": a.color, "v": [None if pd.isna(v) else round(v / START - 1, 5) for v in frame[a.key]]}
                  for a in drawn]}
    legend = "".join(f"<span><i style='background:var({a.color})'></i>{esc(a.name)}</span>" for a in drawn)
    decision = last_decision(folder)
    ai = ""
    if decision:
        links = "".join(f"<a href='{esc(u)}'>{esc(u.split('/')[2].removeprefix('www.'))}</a>"
                        for u in decision.get("sources", []) if u.startswith("https://"))
        ai = (f"<section><h2>Ce que l'IA a décidé</h2><p class='unit'>Relevé du "
              f"{day_text(pd.Timestamp(decision['bougie'][:10]))}.</p><p class='big'>{decision['btc']} % en bitcoin, "
              f"{decision['eth']} % en ether</p><p>{esc(decision['raison'])}</p><p class='links'>{links}</p></section>")
    done = orders(folder)
    moves = "".join(f"<li><time>{day_text(d)}</time><span>{esc(t.replace(' : ', f'{fmt.NBSP}: '))}</span></li>" for d, t in done) \
        or "<li><span>Aucun achat pour l'instant.</span></li>"
    dates = "".join(f"<li><time>{day_text(d)}</time><span>{esc(t)}</span></li>" for d, t in next_dates(today))
    recent = frame.tail(14)[::-1]
    table = "".join(f"<tr><th scope='row'>{d:%d/%m}</th>" + "".join(
        f"<td>{gain_text(None if pd.isna(v) else v / START - 1)}</td>" for v in row) + "</tr>"
        for d, row in zip(recent.index, recent.to_numpy()))
    heads = "".join(f"<th scope='col'>{esc(a.name)}</th>" for a in drawn)
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Suivi du bot</title>
<meta name="claude:search" content="Tableau de bord d'un bot de trading en argent fictif : ce que fait le bot, une courbe des gains, tous les comptes comparés, les derniers achats et les prochaines dates. Page claire à lire sur téléphone, mise à jour après chaque passage.">
<style>{CSS}</style></head><body>
<header><p>Argent fictif. Relevé du {day_text(today)}.</p><h1>{esc(title)}</h1><p>{esc(advice)}</p></header>
<section class="top"><div class="hero"><b>{gain_text(float(bot.iloc[-1]) / START - 1)}</b><span>Le bot, depuis le {day_text(bot.index[0])}</span></div>
<figure><figcaption>Gain depuis le départ</figcaption><div class="legend">{legend}</div>
<div class="plot"><svg id="courbe" role="img" tabindex="0" aria-label="Gain de chaque compte depuis le départ, en pourcentage"></svg><div id="bulle" hidden></div></div></figure></section>
<section class="two"><div><h2>En crypto</h2><p class="unit">Départ : 1 000 $ US fictifs chacun.</p>{account_list(CRYPTO, curves, '$', scale)}</div>
<div><h2>En bourse</h2><p class="unit">Départ : 1 000 $ CA fictifs chacun.</p>{account_list(STOCKS, curves, '$', scale)}</div></section>
<div class="two pair">{ai}<section><h2>Derniers achats et ventes</h2><ul class="log">{moves}</ul></section></div>
<section><h2>Prochaines dates</h2><ul class="log">{dates}</ul>
<p class="unit">Quelques semaines ne prouvent rien : un compte devant aujourd'hui peut finir derrière.</p>
<details><summary>Les chiffres des derniers jours</summary><div class="scroll"><table><thead><tr><th>Jour</th>{heads}</tr></thead><tbody>{table}</tbody></table></div></details></section>
{expectations(folder, bot)}
{ideas(folder)}
<script type="application/json" id="donnees">{script_json(data)}</script><script>{JS}</script></body></html>"""


CSS = """
:root{color-scheme:light dark;--bg:light-dark(#fff,#101418);--ink:light-dark(#101418,#f2f4f5);--ink2:light-dark(#55606b,#a3adb6);
--line:light-dark(#e3e6e9,#2b3239);--slab:#ffd84a;--s1:light-dark(#257de0,#338ced);--s2:light-dark(#f47230,#e76624);
--s3:light-dark(#00b894,#00a888);--s4:light-dark(#f2a600,#d28e05);--up:light-dark(#2370cd,#338ced);--down:light-dark(#dc3c3d,#eb6263)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 Manrope,system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
header,section{max-width:1080px;margin:0 auto;padding:0 max(16px,4vw)}
header{padding-top:28px}header p{margin:0;color:var(--ink2)}
h1{font-size:clamp(32px,7vw,48px);line-height:1.05;margin:10px 0;letter-spacing:-.02em;text-wrap:balance}
h2{font-size:22px;line-height:1.2;margin:0 0 4px}h3{font-size:17px;margin:20px 0 6px}
section{margin-top:40px}section:last-of-type{padding-bottom:56px}
.top{display:grid;gap:20px;margin-top:24px}
.hero{background:var(--slab);color:#101418;padding:18px 20px;display:flex;flex-direction:column;justify-content:flex-end}
.hero b{font-size:clamp(52px,14vw,76px);line-height:1;letter-spacing:-.03em}.hero span{margin-top:8px}
figure{margin:0}figcaption{font-weight:700}
.legend{display:flex;flex-wrap:wrap;gap:4px 16px;font-size:14px;color:var(--ink2);margin:4px 0 8px}
i{display:inline-block;width:14px;height:3px;border-radius:2px;margin-right:7px;vertical-align:middle}
.plot{position:relative}svg{display:block;width:100%;height:240px;overflow:visible}svg:focus-visible{outline:2px solid var(--s1);outline-offset:4px}
svg text{font-size:13px;fill:var(--ink2);font-variant-numeric:tabular-nums}
#bulle{position:absolute;top:0;background:var(--bg);border:1px solid var(--line);padding:8px 10px;font-size:13px;pointer-events:none;box-shadow:0 4px 14px rgb(0 0 0/.14)}
#bulle p{margin:0;white-space:nowrap}
.two{display:grid;gap:40px}.pair{max-width:1080px;margin:40px auto 0;gap:40px 0}.pair section{margin:0;padding-bottom:0}
.unit{color:var(--ink2);margin:0 0 8px;font-size:14px}
ul{list-style:none;margin:0;padding:0}
.accounts li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 16px;padding:12px 0;border-top:1px solid var(--line)}
.who b,.who span,.val b,.val span{display:block}.who span,.val span,small{color:var(--ink2);font-size:14px}
.val{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{grid-column:1/-1;height:6px;position:relative;margin-top:6px;background:linear-gradient(var(--line),var(--line)) center/100% 1px no-repeat}
.bar::after{content:"";position:absolute;left:50%;top:-3px;height:12px;width:1px;background:var(--ink2)}
.bar u{position:absolute;top:0;height:6px}.up{background:var(--up);border-radius:0 3px 3px 0}.down{background:var(--down);border-radius:3px 0 0 3px}
small{grid-column:1/-1}
.big{font-size:22px;font-weight:700;margin:6px 0}.links a{color:inherit;display:inline-block;padding:10px 16px 10px 0;overflow-wrap:anywhere}
.log li{display:grid;grid-template-columns:minmax(0,9.5em) minmax(0,1fr);gap:4px 12px;padding:10px 0;border-top:1px solid var(--line)}
.log li span:only-child{grid-column:1/-1}time{color:var(--ink2)}
.ideas li{padding:10px 0;border-top:1px solid var(--line);max-width:70ch}.ideas b,.ideas span{display:block}.ideas span{color:var(--ink2)}
.log+.unit{margin-top:12px}summary{padding:12px 0;font-weight:700;cursor:pointer}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-size:14px;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:7px 8px;border-top:1px solid var(--line);text-align:right}th:first-child{text-align:left}thead th{color:var(--ink2);vertical-align:bottom}
@media(min-width:760px){.top{grid-template-columns:minmax(0,1fr) minmax(0,2fr)}.two{grid-template-columns:repeat(2,minmax(0,1fr))}
}
"""

JS = r"""
{
  const D=JSON.parse(document.getElementById("donnees").textContent),svg=document.getElementById("courbe"),tip=document.getElementById("bulle");
  const NS="http://www.w3.org/2000/svg",n=D.t.length,H=240,L=54,R=14,T=10,B=26;let at=n-1,X;
  const pct=(v,d=1)=>v==null?"—":(v>0?"+":v<0?"\u2212":"")+Math.abs(v*100).toFixed(d).replace(".",",")+"\u00a0%";
  const add=(tag,a,text)=>{const e=document.createElementNS(NS,tag);for(const k in a)e.setAttribute(k,a[k]);if(text)e.textContent=text;svg.append(e);return e};
  const all=D.s.flatMap(s=>s.v).filter(v=>v!=null),lo=Math.min(0,...all),hi=Math.max(0,...all);
  const step=[.01,.02,.05,.1,.2,.5,1,2,5,10].find(s=>(hi-lo)/s<=4)||20,a=Math.min(Math.floor(lo/step)*step,-step),b=Math.max(Math.ceil(hi/step)*step,step);
  let line;
  const draw=()=>{
    const W=svg.clientWidth;if(!W)return;svg.setAttribute("viewBox",`0 0 ${W} ${H}`);svg.replaceChildren();
    X=i=>n<2?L+(W-L-R)/2:L+(W-L-R)*(D.t[i]-D.t[0])/(D.t[n-1]-D.t[0]);const Y=v=>T+(H-T-B)*(b-v)/(b-a);
    for(let k=Math.round(a/step);k<=Math.round(b/step);k++){const y=Y(k*step);
      add("line",{x1:L,x2:W-R,y1:y,y2:y,stroke:k?"var(--line)":"var(--ink2)"});add("text",{x:L-8,y:y+4,"text-anchor":"end"},pct(k*step,0))}
    add("text",{x:L,y:H-4},D.d[0]);if(n>1)add("text",{x:W-R,y:H-4,"text-anchor":"end"},D.d[n-1]);
    line=add("line",{y1:T,y2:H-B,stroke:"var(--ink2)",visibility:"hidden"});
    for(const s of [...D.s].reverse()){const p=s.v.map((v,i)=>v==null?null:[X(i),Y(v)]).filter(Boolean),e=p[p.length-1];
      add("polyline",{points:p.join(" "),fill:"none",stroke:`var(${s.c})`,"stroke-width":2,"stroke-linejoin":"round","stroke-linecap":"round"});
      add("circle",{cx:e[0],cy:e[1],r:5,fill:`var(${s.c})`,stroke:"var(--bg)","stroke-width":2})}
  };
  const show=i=>{at=i;line.setAttribute("x1",X(i));line.setAttribute("x2",X(i));line.setAttribute("visibility","visible");
    tip.replaceChildren(...[D.d[i],...D.s].map(s=>{const p=document.createElement("p");if(typeof s=="string")p.textContent=s;
      else{const k=document.createElement("i");k.style.background=`var(${s.c})`;p.append(k,`${pct(s.v[i])}  ${s.n}`)}return p}));
    tip.hidden=false;const w=tip.offsetWidth,W=svg.clientWidth;tip.style.left=Math.max(0,X(i)+12+w>W?X(i)-12-w:X(i)+12)+"px"};
  const hide=()=>{tip.hidden=true;line?.setAttribute("visibility","hidden")};
  const near=e=>{const x=e.clientX-svg.getBoundingClientRect().left;let m=0;for(let i=1;i<n;i++)if(Math.abs(X(i)-x)<Math.abs(X(m)-x))m=i;show(m)};
  svg.addEventListener("pointermove",near);svg.addEventListener("pointerdown",near);svg.addEventListener("pointerleave",hide);
  svg.addEventListener("focus",()=>show(at));svg.addEventListener("blur",hide);
  svg.addEventListener("keydown",e=>{const d={ArrowLeft:-1,ArrowRight:1}[e.key];if(d){show(Math.max(0,Math.min(n-1,at+d)));e.preventDefault()}if(e.key=="Escape")hide()});
  const ro=new ResizeObserver(draw);ro.observe(svg);
}
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tradebot.suivi", description=__doc__.split("\n")[0])
    parser.add_argument("--dossier", type=Path, default=ROOT / "essai-papier", help="dossier des essais")
    parser.add_argument("--sortie", type=Path, default=ROOT / "reports" / "suivi.html", help="page à écrire")
    parser.add_argument("--limites", type=Path, metavar="DONNEES", help="recalcule limites.csv avec les bougies de ce dossier")
    args = parser.parse_args(argv)
    try:
        if args.limites:
            rows = usual(past_equity(args.dossier, args.limites))
            pd.DataFrame(rows).to_csv(args.dossier / "limites.csv", index=False)
        page = render(args.dossier)
        write_report(args.sortie, page)
    except (OSError, ValueError, KeyError) as exc:
        print(f"Page de suivi non écrite : {exc}", file=sys.stderr)
        return 2
    print(f"Page de suivi : {args.sortie}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
