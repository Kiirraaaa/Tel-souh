"""Essai en argent fictif : le même bot, avec des fonds en bourse au lieu de Kraken.

    python -m tradebot.fonds jour       un passage par soir, après la clôture de 0 h UTC
    python -m tradebot.fonds bilan      les comptes, à côté du bot sur Kraken
    python -m tradebot.fonds rejouer    les mêmes règles sur le passé (bougies en CSV)

Le signal est celui du bot (mêmes réglages, lus dans essai.yaml), calculé sur
le cours de la crypto, jour et nuit. Seule l'exécution change : on achète un
fonds coté à Toronto, qui détient la crypto, chez un courtier sans commission.
Moins cher que Kraken (0,80 % par ordre), mais la bourse est fermée la nuit et
la fin de semaine, et nous n'avons trouvé aucun courtier qui laisse à coup sûr
le robot d'un particulier acheter ces fonds : le programme écrit la consigne du
soir, une personne passe l'ordre le lendemain.

Une journée (la bougie D va de 0 h à 24 h UTC et finit vers 19 h ou 20 h à
Toronto) :

1. l'ordre écrit la veille au soir est passé à 10 h, heure de Toronto ;
2. le soir, si le cours a touché le stop dans la journée, le signal s'éteint ;
3. la stratégie décide à la clôture, et la consigne du lendemain est écrite.
   Bourse fermée le lendemain : pas de consigne, tout est revu le soir suivant.

Le stop n'est donc vérifié qu'une fois par jour, et la vente a lieu à la séance
suivante : une chute brutale pendant la nuit ou la fin de semaine n'est pas
arrêtée. Uniquement en papier : ce module n'a aucun moyen de passer un ordre.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

import pandas as pd
from pandas.tseries.holiday import MO, AbstractHolidayCalendar, GoodFriday, Holiday, next_monday, next_monday_or_tuesday

from . import formats as fmt
from .backtest import Costs, run_backtest, simulate_buy, simulate_sell
from .broker import connect
from .data import fetch_ccxt, load_csv
from .match import ROOT, SYMBOLS, Quotes, bot_equity, read_market
from .metrics import summarize
from .portfolio import PortfolioConfig, load_portfolio
from .risk import RiskLimits, drawdown, plan_rebalance
from .state import file_lock
from .strategies import build_strategy
from .strategies.base import Context, Strategy

CITY = "America/Toronto"
ORDER_HOUR = 10                      # heure de Toronto : une demi-heure après l'ouverture
LAST_HOUR = 15.5                     # pas de bougie à 10 h (panne) : la suivante, jusqu'à 15 h 30
DAY = pd.Timedelta(days=1)
ACCOUNT_FIELDS = ["bougie", "heure", "btc", "eth", "fonds", "bot_kraken", "exposition"]
ORDER_FIELDS = ["seance", "fonds", "sens", "quantite", "cours", "montant", "cout", "raison"]


@dataclass(frozen=True)
class Fund:
    ticker: str
    crypto: str
    cost: float   # par ordre : moitié de l'écart entre prix d'achat et de vente
    fee: float    # frais du fonds, par an


# Les fonds de Toronto en dollars canadiens (les fonds américains de même symbole
# sont d'autres produits). Coûts supposés, à revoir aux heures de bourse.
# FBTC : écart de 0,46 % vu une fois, le 17 décembre 2026 (0,13 % à la mi-2025).
# FETH : 0,55 % en moyenne sur un an à la mi-2025, arrondi à 0,60 % ; rien de récent.
FUNDS = {"btc": Fund("FBTC", "bitcoin", 0.0023, 0.0035), "eth": Fund("FETH", "ether", 0.0030, 0.0044)}


class FundError(RuntimeError):
    """Erreur à montrer telle quelle."""


# --------------------------------------------------------------------------- #
# Bourse de Toronto
# --------------------------------------------------------------------------- #

class TorontoHolidays(AbstractHolidayCalendar):
    rules = [
        Holiday("Jour de l'an", month=1, day=1, observance=next_monday),
        Holiday("Fête de la famille", month=2, day=1, offset=pd.DateOffset(weekday=MO(3))),
        GoodFriday,
        Holiday("Fête de la Reine", month=5, day=24, offset=pd.DateOffset(weekday=MO(-1))),
        Holiday("Fête du Canada", month=7, day=1, observance=next_monday),
        Holiday("Congé civique", month=8, day=1, offset=pd.DateOffset(weekday=MO(1))),
        Holiday("Fête du Travail", month=9, day=1, offset=pd.DateOffset(weekday=MO(1))),
        Holiday("Action de grâce", month=10, day=1, offset=pd.DateOffset(weekday=MO(2))),
        Holiday("Noël", month=12, day=25, observance=next_monday),
        Holiday("Lendemain de Noël", month=12, day=26, observance=next_monday_or_tuesday),
    ]


_HOLIDAYS = {t.date() for t in TorontoHolidays().holidays("2017-01-01", "2060-12-31")}


def is_open(day: pd.Timestamp) -> bool:
    """La bourse de Toronto ouvre-t-elle ce jour-là ?"""
    return day.weekday() < 5 and day.date() not in _HOLIDAYS


def order_time(day: pd.Timestamp) -> pd.Timestamp:
    """10 h à Toronto ce jour-là, en UTC."""
    return pd.Timestamp(day.date()).tz_localize(CITY).replace(hour=ORDER_HOUR).tz_convert("UTC")


def session_price(intraday: pd.DataFrame, day: pd.Timestamp) -> float | None:
    """Cours de la crypto à 10 h (ouverture de la première bougie de la séance
    à partir de cette heure), ou None sans séance ou sans bougie pour la couvrir."""
    if not is_open(day):
        return None
    start = order_time(day)
    i = intraday.index.searchsorted(start)
    if i == len(intraday) or intraday.index[i] > start + pd.Timedelta(hours=LAST_HOUR - ORDER_HOUR):
        return None
    return float(intraday["open"].iloc[i])


# --------------------------------------------------------------------------- #
# Une journée, pour une crypto (la même fonction pour l'essai et le rejeu)
# --------------------------------------------------------------------------- #

def new_part(capital: float) -> dict[str, Any]:
    return {"cash": capital, "qty": 0.0, "sommet": capital, "arret": None,
            "signal": False, "stop": None, "memoire": {}, "ordre": None}


def fill_order(part: dict[str, Any], fund: Fund, price: float, day: pd.Timestamp) -> dict[str, Any]:
    order, costs = part["ordre"], Costs(fee_rate=0.0, slippage=fund.cost)
    if order["sens"] == "achat":
        fill = simulate_buy(order["montant"], price, costs)
        part["cash"] -= fill.value
        part["qty"] += fill.qty
    else:
        fill = simulate_sell(order["quantite"], price, costs)
        part["cash"] += fill.value
        part["qty"] -= fill.qty
        if part["qty"] * price < 1e-6:
            part["qty"] = 0.0
    return {"seance": f"{day:%Y-%m-%d}", "fonds": fund.ticker, "sens": order["sens"], "quantite": fill.qty,
            "cours": fill.price, "montant": fill.value, "cout": fill.qty * price * fund.cost, "raison": order["raison"]}


def play_day(part: dict[str, Any], fund: Fund, strategy: Strategy, limits: RiskLimits, day: pd.Timestamp,
             row: Mapping[str, float], price: float | None, send: bool = True,
             missed: bool = False) -> dict[str, Any] | None:
    """Fait vivre à `part` la bougie `day` et renvoie l'ordre passé, s'il y en a un.

    `row` : la bougie et ses indicateurs ; `price` : cours à 10 h ce jour-là ;
    `send` : faux si le passage est trop tardif pour la séance du lendemain ;
    `missed` : soirée manquée, rejouée après coup. Aucune consigne n'est écrite et
    une entrée n'y est pas prise : comme le bot, on attend la cassure suivante."""
    done = None
    if part["ordre"] and price is not None:
        done = fill_order(part, fund, price, day)
    part["ordre"] = None
    part["qty"] *= math.exp(-fund.fee / 365)

    close = float(row["close"])
    stopped = bool(part["signal"] and part["stop"] is not None and row["low"] <= part["stop"])
    if stopped:
        part["signal"] = False
    signal = strategy.decide(row, Context(part["signal"], stopped, part["memoire"]))
    part["signal"] = signal.target_exposure > 0 and (part["signal"] or not missed)
    part["stop"] = signal.stop_price if part["signal"] else None

    value = part["cash"] + part["qty"] * close
    part["sommet"] = max(part["sommet"], value)
    if not part["arret"] and drawdown(value, part["sommet"]) >= limits.max_drawdown_halt:
        part["arret"] = f"{day:%Y-%m-%d}"
    target = 0.0 if part["arret"] else signal.target_exposure
    reason = "coupe-circuit" if part["arret"] else "stop touché" if target == 0 else signal.reason

    if send and not missed and is_open(day + DAY):
        delta = plan_rebalance(target, value, part["qty"] * close, limits)
        if delta > 0:
            part["ordre"] = {"sens": "achat", "montant": min(delta, part["cash"]), "raison": reason}
        elif delta < 0:
            part["ordre"] = {"sens": "vente", "raison": reason,
                             "quantite": part["qty"] if target == 0 else min(part["qty"], -delta / close)}
    return done


# --------------------------------------------------------------------------- #
# L'essai : fichiers et passage du soir
# --------------------------------------------------------------------------- #

class Book:
    """etat.json, ordres.csv et comptes.csv, dans essai-papier/fonds."""

    # Nom du fichier, colonnes, et colonnes qui désignent une ligne.
    orders_file = ("ordres.csv", ORDER_FIELDS, ("seance", "fonds"))
    accounts_file = ("comptes.csv", ACCOUNT_FIELDS, ("bougie",))

    def __init__(self, directory: Path) -> None:
        self.dir = directory
        self.state_path = directory / "etat.json"
        self.orders_path = directory / self.orders_file[0]
        self.accounts_path = directory / self.accounts_file[0]

    def load(self) -> dict[str, Any] | None:
        return json.loads(self.state_path.read_text(encoding="utf-8")) if self.state_path.exists() else None

    @staticmethod
    def rows(path: Path) -> list[dict[str, str]]:
        if not path.exists():
            return []
        with path.open(newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    def save(self, state: dict[str, Any], orders: list[dict[str, Any]], accounts: list[dict[str, Any]]) -> None:
        """L'état en dernier : après une panne, la soirée est refaite sans
        doublon, car une ligne de même date remplace l'ancienne."""
        self._merge(self.orders_path, *self.orders_file[1:], orders)
        self._merge(self.accounts_path, *self.accounts_file[1:], accounts)
        self._replace(self.state_path, json.dumps(state, indent=2, ensure_ascii=False) + "\n")

    def _merge(self, path: Path, fields: list[str], key: tuple[str, ...], new: list[dict[str, Any]]) -> None:
        if not new and path.exists():
            return
        rows = {tuple(str(r[k]) for k in key): r for r in [*self.rows(path), *new]}
        tmp = path.with_name(path.name + ".tmp")
        with tmp.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fields, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows.values())
        os.replace(tmp, path)

    @staticmethod
    def _replace(path: Path, text: str) -> None:
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)


def settings(cfg: PortfolioConfig) -> dict[str, Any]:
    """Réglages du bot de l'essai, par crypto."""
    bots = {b.exchange.symbol: b for b in cfg.bots}
    if cfg.mode != "paper":
        raise FundError("Cet essai n'existe qu'en argent fictif : la configuration doit être en « mode: paper ».")
    if set(bots) != set(SYMBOLS.values()):
        raise FundError("L'essai des fonds suit exactement deux bots : BTC/USD et ETH/USD.")
    return {c: bots[s] for c, s in SYMBOLS.items()}


def make_strategy(bot) -> Strategy:
    return build_strategy(bot.strategy.name, bot.exchange.timeframe, bot.strategy.params)


def evening(book: Book, cfg: PortfolioConfig, exchange, now: datetime) -> list[str]:
    bots = settings(cfg)
    candle, candles = read_market(exchange, now)
    today = pd.Timestamp(candle)
    in_time = pd.Timestamp(now) < order_time(today + DAY)
    strategies = {c: make_strategy(b) for c, b in bots.items()}
    prepared = {c: strategies[c].prepare(df) for c, df in candles.items()}
    state = book.load()
    if state is None:
        state = {"debut": candle, "bougie": None, "bot_depart": None,
                 "parts": {c: new_part(b.capital) for c, b in bots.items()}}
    days = [today] if state["bougie"] is None else list(pd.date_range(pd.Timestamp(state["bougie"]) + DAY, today))
    for c, df in prepared.items():
        missing = [d for d in days if d not in df.index]
        if missing:
            raise FundError(f"Bougie du {missing[0]:%d/%m/%Y} absente pour {SYMBOLS[c]} : relancez plus tard.")

    notes, orders, accounts = [], [], []
    for c, part in state["parts"].items():
        price = None
        if days and part["ordre"]:
            price = session_price(fetch_ccxt(exchange, SYMBOLS[c], "30m", limit=720), days[0])
            if price is None:
                notes.append(f"{FUNDS[c].ticker} : cours du {days[0]:%d/%m} introuvable, ordre abandonné et recalculé.")
        for day in days:
            done = play_day(part, FUNDS[c], strategies[c], bots[c].risk, day, prepared[c].loc[day].to_dict(),
                            price, send=in_time, missed=day != today)
            if done:
                orders.append(done)
    if days:
        # Les deux comptes aux mêmes prix, ceux du passage : le bot de Kraken
        # vient d'acheter à ce prix, pas à celui de la clôture.
        marks = Quotes(exchange).marks()
        value = sum(p["cash"] + p["qty"] * marks[c] for c, p in state["parts"].items())
        row = {"bougie": candle, "heure": now.isoformat(timespec="seconds"), **marks, "fonds": f"{value:.4f}", "bot_kraken": "",
               "exposition": f"{sum(p['qty'] * marks[c] for c, p in state['parts'].items()) / value:.4f}"}
        kraken = bot_equity(cfg, marks)
        if kraken is not None:
            state["bot_depart"] = state["bot_depart"] or kraken
            row["bot_kraken"] = f"{capital(bots) * kraken / state['bot_depart']:.4f}"
        accounts.append(row)
        state["bougie"] = candle
        book.save(state, orders, accounts)
    if not in_time and is_open(today + DAY):
        notes.append("Passage après 10 h : " + (
            "trop tard pour écrire un ordre pour cette séance, tout est revu ce soir." if days
            else "la consigne de la veille reste la même."))
    return [*[order_line(o) for o in orders], *notes, *instructions(state, strategies, prepared, today)]


def capital(bots: dict[str, Any]) -> float:
    return sum(b.capital for b in bots.values())


def order_line(o: dict[str, Any]) -> str:
    verb = "acheté" if o["sens"] == "achat" else "vendu"
    return (f"Séance du {fmt.date(o['seance'])} : {verb} pour {fmt.money(o['montant'], 'USD')} de {o['fonds']} "
            f"({o['raison']}, coût {fmt.money(o['cout'], 'USD')})")


def instructions(state: dict[str, Any], strategies: dict[str, Strategy], prepared: dict[str, pd.DataFrame],
                 today: pd.Timestamp) -> list[str]:
    """La consigne du soir, à passer le lendemain (en argent fictif)."""
    tomorrow = today + DAY
    lines = [f"Fonds de Toronto (argent fictif), consigne pour le {fmt.date(tomorrow)}"
             + ("" if is_open(tomorrow) else " : bourse fermée, rien à faire")]
    for c, part in state["parts"].items():
        fund, order, row = FUNDS[c], part["ordre"], prepared[c].loc[today].to_dict()
        value = part["cash"] + part["qty"] * row["close"]
        held = f"{fmt.pct(part['qty'] * row['close'] / value, 0, signed=False)} investi"
        if order and order["sens"] == "achat":
            text = f"ACHETER pour {fmt.money(order['montant'], 'USD')} à partir de 10 h ({order['raison']})"
        elif order:
            share = order["quantite"] / part["qty"]
            what = "TOUT VENDRE" if share > 0.999 else f"VENDRE {fmt.pct(share, 0, signed=False)} des parts"
            text = f"{what} à partir de 10 h ({order['raison']})"
        elif part["qty"] > 0 and (part["arret"] or not part["signal"]):
            text = "vente à la prochaine séance, consigne la veille au soir"
        elif part["arret"]:
            text = f"arrêté le {fmt.date(part['arret'])} (coupe-circuit)"
        elif part["qty"] == 0 and part["signal"]:
            text = "achat à la prochaine séance, consigne la veille au soir"
        else:
            text = "rien à faire"
            ahead = strategies[c].outlook(row, Context(part["signal"], memory=part["memoire"]), "USD")
            text += f". {ahead}" if ahead else ""
        lines.append(f"• {fund.ticker} ({fund.crypto}, {held}) : {text}")
    return lines


def report(book: Book) -> list[str]:
    rows, orders = book.rows(book.accounts_path), book.rows(book.orders_path)
    state = book.load()
    if not rows or state is None:
        return ["Aucun compte pour l'instant : lancez « jour »."]
    last = rows[-1]
    start = float(rows[0]["fonds"])
    paid = sum(float(o["cout"]) for o in orders)
    lines = [f"Fonds en bourse contre Kraken, argent fictif : du {fmt.date(rows[0]['bougie'])} au "
             f"{fmt.date(last['bougie'])}, départ {fmt.money(start, 'USD')} chacun",
             f"• Fonds (FBTC, FETH) : {fmt.money(float(last['fonds']), 'USD')} "
             f"({fmt.pct(float(last['fonds']) / start - 1)}), {len(orders)} ordre(s), "
             f"{fmt.money(paid, 'USD')} de coûts"]
    if last["bot_kraken"]:
        lines.append(f"• Même bot sur Kraken : {fmt.money(float(last['bot_kraken']), 'USD')} "
                     f"({fmt.pct(float(last['bot_kraken']) / start - 1)})")
    return lines


# --------------------------------------------------------------------------- #
# Rejeu sur le passé
# --------------------------------------------------------------------------- #

def replay(daily: pd.DataFrame, intraday: pd.DataFrame, fund: Fund, strategy: Strategy, limits: RiskLimits,
           money: float, start: pd.Timestamp, end: pd.Timestamp) -> tuple[pd.Series, list[dict[str, Any]]]:
    """Capital à chaque clôture et ordres passés, avec les règles de `play_day`."""
    data = strategy.prepare(daily)
    data = data[(data.index >= start) & (data.index <= end)]
    part, equity, orders = new_part(money), {}, []
    for day, row in zip(data.index, data.to_dict("records")):
        price = session_price(intraday, day) if part["ordre"] else None
        done = play_day(part, fund, strategy, limits, day, row, price)
        if done:
            orders.append(done)
        equity[day] = part["cash"] + part["qty"] * row["close"]
    return pd.Series(equity), orders


def replay_lines(cfg: PortfolioConfig, data_dir: Path, start: pd.Timestamp, end: pd.Timestamp | None,
                 cost: float | None = None) -> list[str]:
    bots, funds, kraken, count = settings(cfg), 0.0, 0.0, 0
    for c, bot in bots.items():
        daily, intraday = (load_csv(data_dir / f"{c.upper()}USDT-{tf}.csv") for tf in ("1d", "30m"))
        last, first = end or daily.index[-1], daily.index[min(make_strategy(bot).warmup, len(daily)) - 1]
        if start < first:
            raise FundError(f"--debut trop tôt pour {c.upper()} : les indicateurs sont prêts le {fmt.date(first)}.")
        fund = FUNDS[c] if cost is None else Fund(FUNDS[c].ticker, FUNDS[c].crypto, cost, FUNDS[c].fee)
        equity, orders = replay(daily, intraday, fund, make_strategy(bot), bot.risk, bot.capital, start, last)
        old = run_backtest(daily[daily.index <= last], make_strategy(bot), bot.costs, bot.risk, bot.capital,
                           start_at=start)
        funds, kraken, count = funds + equity, kraken + old.active_equity, count + len(orders)
    lines = [f"Rejeu du {fmt.date(funds.index[0])} au {fmt.date(funds.index[-1])} (prix Binance, avant impôt)"]
    for name, equity in (("Fonds en bourse", funds), ("Kraken", kraken)):
        m = summarize(equity, "1d")
        lines.append(f"• {name} : {fmt.pct(m['cagr'])} par an, perte maximale "
                     f"{fmt.pct(m['max_drawdown'], signed=False)}, Sharpe {fmt.number(m['sharpe'])}")
    lines.append(f"{count} ordres à passer à la main, soit {count / (len(funds) / 365.25):.0f} par an")
    return lines


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

def _date(text: str) -> pd.Timestamp:
    return pd.Timestamp(text, tz="UTC")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m tradebot.fonds", description=__doc__.split("\n")[0])
    parser.add_argument("--essai", default=str(ROOT / "essai-papier" / "essai.yaml"), help="configuration de l'essai")
    parser.add_argument("--dossier", default=str(ROOT / "essai-papier" / "fonds"), help="dossier des comptes")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("jour", help="ordres de la séance passée et consigne du lendemain")
    sub.add_parser("bilan", help="comptes, à côté du bot sur Kraken")
    r = sub.add_parser("rejouer", help="les mêmes règles sur le passé")
    r.add_argument("--donnees", default=str(ROOT / "data"), help="dossier des bougies 1d et 30m en CSV")
    r.add_argument("--debut", type=_date, default=_date("2022-01-01"))
    r.add_argument("--fin", type=_date)
    r.add_argument("--cout", type=float, help="coût par ordre, en fraction (0.001 = 0,10 %%), pour les deux fonds")
    return parser


def main(argv: list[str] | None = None, exchange=None, now: datetime | None = None) -> int:
    args = build_parser().parse_args(argv)
    book = Book(Path(args.dossier))
    try:
        if args.command == "bilan":
            lines = report(book)
        else:
            cfg = load_portfolio(args.essai)
            if args.command == "rejouer":
                lines = replay_lines(cfg, Path(args.donnees), args.debut, args.fin, args.cout)
            else:
                settings(cfg)
                exchange = exchange if exchange is not None else connect(cfg.bots[0])
                book.dir.mkdir(parents=True, exist_ok=True)
                with file_lock(book.dir / "fonds.lock", str(book.dir)):
                    lines = evening(book, cfg, exchange, now or datetime.now(timezone.utc))
        print("\n".join(lines))
        return 0
    except Exception as exc:  # une ligne claire : le passage quotidien la montre telle quelle
        print(f"Erreur de l'essai des fonds : {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
