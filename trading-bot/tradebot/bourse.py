"""Essai en argent fictif : la bourse. Garder un fonds, ou le vendre quand la tendance casse ?

    python -m tradebot.bourse jour       un passage par soir, après la clôture de Toronto
    python -m tradebot.bourse bilan      les quatre comptes, à côté du bot crypto
    python -m tradebot.bourse rejouer    le « frein » sur le passé, pour les 21 jours de revue possibles

Quatre comptes de 1 000 $ CA, avec des fonds de Toronto : le monde gardé, le
monde avec 5 % de bitcoin, le S&P 500 gardé, et le S&P 500 avec un frein. Le
règlement et ce que l'étude a trouvé sont dans essai-papier/BOURSE.md.

Le frein (modèle « Downside Protection » d'Alpha Architect) est revu une fois
par mois, à la dernière séance : une moitié investie si le S&P 500 a fait mieux
sur 12 mois que les bons du Trésor américain à 3 mois, l'autre s'il est
au-dessus de la moyenne de ses 12 dernières fins de mois. Le reste attend en
argent, sans intérêt.

Une décision prise un soir est exécutée à la clôture de la séance suivante,
jamais à un prix déjà connu quand elle est écrite. Uniquement en papier : ce
module n'a aucun moyen de passer un ordre.
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd

from . import fonds
from . import formats as fmt
from .match import ROOT
from .sources import download_fx, download_yahoo
from .state import file_lock

DAY = pd.Timedelta(days=1)
CAPITAL = 1000.0
COST = 0.0010           # par ordre : moitié de l'écart achat/vente et glissement, sans commission
MONTHS = 12             # recul du frein
FUNDS = {"XEQT": "XEQT.TO", "VFV": "VFV.TO", "FBTC": "FBTC.TO"}
INDEX, RATE = "^SP500TR", "^IRX"   # S&P 500 dividendes compris, taux à 3 mois : le signal, en $ US
NAMES = {"monde": "Monde gardé (XEQT)", "monde_btc": "Monde + 5 % de bitcoin (XEQT, FBTC)",
         "sp500": "S&P 500 gardé (VFV)", "frein": "S&P 500 avec frein (VFV)"}
ORDER_FIELDS = ["seance", "compte", "fonds", "sens", "montant", "cout", "raison"]
ACCOUNT_FIELDS = ["seance", *NAMES, "part_frein"]
BTC_TARGET = 2.0        # le bitcoin a doublé depuis l'achat : la moitié est vendue, une seule fois

# Cours de clôture d'un symbole Yahoo depuis une date, dividendes compris.
Closes = Callable[[str, str], pd.Series]


class Book(fonds.Book):
    """etat.json, ordres.csv et comptes.csv, dans essai-papier/bourse."""

    orders_file = ("ordres.csv", ORDER_FIELDS, ("seance", "compte", "fonds"))
    accounts_file = ("comptes.csv", ACCOUNT_FIELDS, ("seance",))


def yahoo_closes(symbol: str, start: str) -> pd.Series:
    for wait in (3, 10, 0):
        try:
            return download_yahoo(symbol, start)["close"]
        except Exception as exc:
            if not wait:
                raise fonds.FundError(f"cours de {symbol} introuvables chez Yahoo ({exc}). "
                                      "Rien n'est perdu : le prochain passage rattrape les séances manquées.") from exc
            time.sleep(wait)
    raise AssertionError


# --------------------------------------------------------------------------- #
# Le frein
# --------------------------------------------------------------------------- #

def month_ends(closes: pd.Series, shift: int = 0) -> pd.DatetimeIndex:
    """Dernière séance de chaque mois, décalée de `shift` séances. Le dernier
    mois de la série, peut-être incomplet, n'y est pas."""
    index = closes.index
    last = pd.Series(np.arange(len(index)), index=index).groupby([index.year, index.month]).last().to_numpy()[:-1]
    return index[[i for i in last + shift if i < len(index)]]


def brake(closes: pd.Series, rates: pd.Series, dates: pd.DatetimeIndex) -> pd.Series:
    """Part à investir (0, 0,5 ou 1) à chacune des `dates`, une par mois."""
    bills = (1 + rates.reindex(closes.index, method="ffill").fillna(0.0) / 100 / 252).cumprod()[dates]
    price = closes[dates]
    share = 0.5 * (price / price.shift(MONTHS) > bills / bills.shift(MONTHS)) \
        + 0.5 * (price > price.rolling(MONTHS).mean())
    return share[price.shift(MONTHS).notna()]


def brake_on(closes: pd.Series, rates: pd.Series, day: pd.Timestamp) -> float:
    """La part à investir, décidée le soir du `day`, dernière séance d'un mois."""
    known = closes[:day]
    dates = month_ends(known).append(known.index[-1:])[-MONTHS - 1:]
    if len(dates) <= MONTHS:
        raise fonds.FundError("il faut 13 fins de mois du S&P 500 pour décider.")
    return float(brake(known, rates[:day], dates).iloc[-1])


def last_session_of_month(day: pd.Timestamp) -> bool:
    end = day + pd.offsets.MonthEnd(0)
    return not any(fonds.is_open(d) for d in pd.date_range(day + DAY, end))


def next_review(day: pd.Timestamp) -> pd.Timestamp:
    """La prochaine dernière séance d'un mois, après `day`."""
    while True:
        day += DAY
        if fonds.is_open(day) and last_session_of_month(day):
            return day


# --------------------------------------------------------------------------- #
# Les comptes
# --------------------------------------------------------------------------- #

def new_state(seen: pd.Timestamp, share: float) -> dict[str, Any]:
    """Tout est en argent ; les premiers achats attendent la séance suivante."""
    targets = {"monde": {"XEQT": 1.0}, "monde_btc": {"XEQT": 0.95, "FBTC": 0.05}, "sp500": {"VFV": 1.0},
               "frein": {"VFV": share}}
    return {"debut": None, "seance": f"{seen:%Y-%m-%d}", "frein": share, "btc_x": None,
            "comptes": {a: {"argent": CAPITAL, "fonds": {}} for a in NAMES},
            "ordres": {a: {"cibles": t, "apres": f"{seen:%Y-%m-%d}", "raison": "départ"} for a, t in targets.items()}}


def worth(account: dict[str, Any]) -> float:
    return account["argent"] + sum(account["fonds"].values())


def rebalance(account: dict[str, Any], targets: dict[str, float], cost: float = COST) -> list[dict[str, Any]]:
    """Amène le compte aux parts visées. Le coût, `cost` fois ce qui est échangé, sort du compte."""
    value, held = worth(account), account["fonds"]
    moves = {f: targets.get(f, 0.0) * value - held.get(f, 0.0) for f in {*held, *targets}}
    fees = cost * sum(abs(m) for m in moves.values())
    account["fonds"] = {f: share * (value - fees) for f, share in targets.items() if share > 0}
    account["argent"] = (value - fees) * max(0.0, 1 - sum(targets.values()))
    return [{"fonds": f, "sens": "achat" if m > 0 else "vente", "montant": abs(m), "cout": cost * abs(m)}
            for f, m in sorted(moves.items()) if abs(m) > 0.005]


def play_session(state: dict[str, Any], day: pd.Timestamp, moves: dict[str, float]) -> list[dict[str, Any]]:
    """La séance `day` : les fonds bougent, puis les ordres écrits avant elle passent à la clôture."""
    for account in state["comptes"].values():
        account["fonds"] = {f: v * moves[f] for f, v in account["fonds"].items()}
    if state["btc_x"] is not None:
        state["btc_x"] *= moves["FBTC"]
    done = []
    for name, order in list(state["ordres"].items()):
        if day <= pd.Timestamp(order["apres"], tz="UTC"):
            continue
        targets = order["cibles"]
        if targets is None:                    # vendre la moitié du bitcoin, au poids du jour
            account = state["comptes"][name]
            half = account["fonds"]["FBTC"] / worth(account) / 2
            targets = {"XEQT": 1 - half, "FBTC": half}
        elif name == "monde_btc":
            state["btc_x"] = 1.0
        done += [{"seance": f"{day:%Y-%m-%d}", "compte": name, **t, "raison": order["raison"]}
                 for t in rebalance(state["comptes"][name], targets)]
        del state["ordres"][name]
    state["debut"] = state["debut"] or f"{day:%Y-%m-%d}"
    state["seance"] = f"{day:%Y-%m-%d}"
    return done


def account_row(state: dict[str, Any], day: pd.Timestamp) -> dict[str, Any]:
    values = {a: worth(c) for a, c in state["comptes"].items()}
    invested = 1 - state["comptes"]["frein"]["argent"] / values["frein"]
    return {"seance": f"{day:%Y-%m-%d}", **{a: f"{v:.4f}" for a, v in values.items()}, "part_frein": f"{invested:.4f}"}


def evening(book: Book, closes: Closes, now: datetime) -> list[str]:
    start = f"{pd.Timestamp(now) - pd.Timedelta(days=600):%Y-%m-%d}"
    prices = {f: closes(symbol, start) for f, symbol in FUNDS.items()}
    index, rates = closes(INDEX, start), closes(RATE, start)
    # Seules les séances que les trois fonds connaissent déjà ; un cours manquant au milieu vaut celui de la veille.
    seen = min(s.index[-1] for s in prices.values())
    table = pd.DataFrame(prices)[:seen].ffill()
    state, orders, accounts, notes = book.load(), [], [], []
    if state is None:
        state = new_state(seen, brake_on(index, rates, month_ends(index)[-1]))
        book.save(state, [], [])
        return ["Départ : les premiers achats passent à la prochaine séance.", *advice(state, seen)]
    last = pd.Timestamp(state["seance"], tz="UTC")
    if last not in table.index:
        raise fonds.FundError(f"la séance du {fmt.date(last)} manque chez Yahoo : relancez plus tard.")
    for day in table.index[table.index > last]:
        if last_session_of_month(day) and index.index[-1] < day:
            notes.append(f"S&P 500 du {fmt.date(day)} pas encore là : la revue du mois attend le prochain passage.")
            break
        orders += play_session(state, day, (table.loc[day] / table.loc[last]).to_dict())
        if state["btc_x"] is not None and state["btc_x"] > BTC_TARGET - 1e-9:
            state["ordres"]["monde_btc"] = {"cibles": None, "apres": f"{seen:%Y-%m-%d}", "raison": "bitcoin doublé"}
            state["btc_x"] = None
        if last_session_of_month(day):
            share = brake_on(index, rates, day)
            if share != state["frein"]:
                state["ordres"]["frein"] = {"cibles": {"VFV": share}, "apres": f"{seen:%Y-%m-%d}",
                                            "raison": f"frein à {fmt.pct(share, 0, signed=False)}"}
                state["frein"] = share
        accounts.append(account_row(state, day))
        last = day
    if accounts:
        book.save(state, orders, accounts)
    return [*[order_line(o) for o in orders], *notes, *advice(state, last)]


# --------------------------------------------------------------------------- #
# Textes
# --------------------------------------------------------------------------- #

def order_line(o: dict[str, Any]) -> str:
    verb = "acheté" if o["sens"] == "achat" else "vendu"
    return (f"Séance du {fmt.date(o['seance'])}, {NAMES[o['compte']]} : {verb} pour "
            f"{fmt.money(o['montant'], 'CAD')} de {o['fonds']} ({o['raison']})")


def advice(state: dict[str, Any], day: pd.Timestamp) -> list[str]:
    word = {0.0: "tout en argent", 0.5: "moitié investi", 1.0: "tout investi"}[state["frein"]]
    lines = [f"Bourse (argent fictif), après la séance du {fmt.date(day)}. Frein du S&P 500 : {word}. "
             f"Prochaine revue le {fmt.date(next_review(day))}."]
    if state["debut"] and state["ordres"]:
        lines += [f"• {NAMES[a]} : ordre à la prochaine séance ({o['raison']})" for a, o in state["ordres"].items()]
    return lines


def report(book: Book, crypto: Path) -> list[str]:
    rows = book.rows(book.accounts_path)
    if not rows:
        return ["Aucun compte pour l'instant : les premiers achats attendent une séance."]
    first, last = rows[0]["seance"], rows[-1]["seance"]
    lines = [f"Bourse, argent fictif : du {fmt.date(first)} au {fmt.date(last)}, départ {fmt.money(CAPITAL, 'CAD')} chacun"]
    for a, name in NAMES.items():
        value, peak, fall = float(rows[-1][a]), CAPITAL, 0.0
        for r in rows:
            peak = max(peak, float(r[a]))
            fall = max(fall, 1 - float(r[a]) / peak)
        lines.append(f"• {name} : {fmt.money(value, 'CAD')} ({fmt.pct(value / CAPITAL - 1)}, "
                     f"pire baisse {fmt.pct(fall, signed=False)})")
    # Le bot crypto sur les mêmes dates, en % seulement : son compte est en dollars américains.
    days = {r["bougie"][:10]: float(r["bot"]) for r in Book.rows(crypto) if r.get("bot")}
    known = [d for d in sorted(days) if d <= last]
    base = [d for d in known if d <= first]
    if base:
        lines.append(f"• Pour comparer, le bot crypto : {fmt.pct(days[known[-1]] / days[base[-1]] - 1)} (en $ US)")
    return lines


# --------------------------------------------------------------------------- #
# Rejeu sur le passé
# --------------------------------------------------------------------------- #

def simulate(returns: pd.Series, targets: pd.Series, start: pd.Timestamp, cost: float = COST) -> pd.Series:
    """Valeur du compte : chaque part de `targets` est prise à la clôture de la
    séance suivante ; celle déjà en vigueur au départ est achetée le premier jour."""
    position = returns.index.get_indexer(targets.index) + 1
    orders = {returns.index[p]: t for p, t in zip(position, targets) if p < len(returns)}
    before = [d for d in orders if d < start]
    if not before:
        raise fonds.FundError("--debut trop tôt : il faut 13 fins de mois avant.")
    days = returns.index[returns.index >= start]
    orders[days[0]] = orders.get(days[0], orders[max(before)])
    value, share, values = 1.0, 0.0, []
    for i, day in enumerate(days):
        if i:
            growth = 1 + share * returns[day]
            share, value = share * (1 + returns[day]) / growth, value * growth
        if day in orders:
            value *= 1 - cost * abs(orders[day] - share)
            share = orders[day]
        values.append(value)
    return pd.Series(values, index=days)


def figures(values: pd.Series) -> tuple[float, float, float]:
    """Gain par an, perte maximale, Sharpe (252 séances par an)."""
    years = (values.index[-1] - values.index[0]).days / 365.25
    daily = values.pct_change().dropna()
    return (float((values.iloc[-1] / values.iloc[0]) ** (1 / years) - 1), float(1 - (values / values.cummax()).min()),
            float(daily.mean() / daily.std() * 252 ** 0.5))


def replay_lines(closes: Closes, usdcad: pd.Series, start: pd.Timestamp, end: pd.Timestamp | None) -> list[str]:
    index, rates = closes(INDEX, "1987-12-31")[:end], closes(RATE, "1987-12-31")[:end]
    returns = (index * usdcad.reindex(index.index.union(usdcad.index)).ffill()[index.index]).pct_change()
    keep = simulate(returns, pd.Series(1.0, index=index.index[:1]), start)
    runs = [figures(simulate(returns, brake(index, rates, month_ends(index, k)), start)) for k in range(21)]

    def line(name: str, f) -> str:
        return (f"• {name} : {fmt.pct(f[0])} par an, perte maximale {fmt.pct(f[1], signed=False)}, "
                f"Sharpe {fmt.number(f[2])}")
    falls = [f[1] for f in runs]
    return [f"Rejeu du {fmt.date(keep.index[0])} au {fmt.date(keep.index[-1])} (S&P 500 en $ CA, dividendes compris, "
            "avant impôt et frais du fonds)",
            line("Garder", figures(keep)), line("Frein revu à la fin du mois", runs[0]),
            line("Frein, jour de revue moyen (médiane des 21)", np.median(runs, axis=0)),
            f"Selon le jour de revue, la perte maximale du frein va de {fmt.pct(min(falls), signed=False)} "
            f"à {fmt.pct(max(falls), signed=False)}."]


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m tradebot.bourse", description=__doc__.split("\n")[0])
    parser.add_argument("--dossier", default=str(ROOT / "essai-papier" / "bourse"), help="dossier des comptes")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("jour", help="séances passées depuis la veille, et position du frein")
    sub.add_parser("bilan", help="les quatre comptes, à côté du bot crypto")
    r = sub.add_parser("rejouer", help="le frein sur le passé, depuis 1989")
    r.add_argument("--debut", type=fonds._date, default=fonds._date("2013-01-02"))
    r.add_argument("--fin", type=fonds._date)
    return parser


def main(argv: list[str] | None = None, closes: Closes = yahoo_closes, now: datetime | None = None) -> int:
    args = build_parser().parse_args(argv)
    book = Book(Path(args.dossier))
    try:
        if args.command == "bilan":
            lines = report(book, ROOT / "essai-papier" / "match" / "comptes.csv")
        elif args.command == "rejouer":
            lines = replay_lines(closes, download_fx("USDCAD")["close"], args.debut, args.fin)
        else:
            book.dir.mkdir(parents=True, exist_ok=True)
            with file_lock(book.dir / "bourse.lock", str(book.dir)):
                lines = evening(book, closes, now or datetime.now(timezone.utc))
        print("\n".join(lines))
        return 0
    except Exception as exc:  # une ligne claire : le passage quotidien la montre telle quelle
        print(f"Erreur de l'essai bourse : {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
