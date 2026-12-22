"""Essai en argent fictif : acheter les krachs éclairs avec l'argent qui dort.

    python -m tradebot.krach jour       un passage par soir, après celui du bot
    python -m tradebot.krach bilan      les comptes : bot seul, et bot + krachs
    python -m tradebot.krach rejouer    les mêmes règles sur le passé (bougies en CSV)

Le bot de l'essai n'est investi qu'une partie du temps. Quand le prix s'effondre
en deux heures avec un volume énorme, on achète avec l'argent libre et on revend
4 heures plus tard. Le règlement est dans essai-papier/KRACH.md.

Un vrai robot surveillerait le marché sans arrêt. Ici, un passage par soir relit
les bougies de 5 minutes parues depuis la veille, dans l'ordre, et décide à
chacune sans regarder la suite. Le prix de chaque ordre est celui des vrais
échanges de Kraken, une minute après la décision, du même côté : ce qu'un autre
acheteur a réellement payé, en pleine panique. Le résultat est donc celui d'un
robot qui aurait veillé. Uniquement en papier : ce module n'a aucun moyen de
passer un ordre.
"""

from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import pandas as pd

from . import formats as fmt
from . import fonds
from .backtest import BacktestResult, Costs, run_backtest, simulate_buy, simulate_sell
from .broker import connect
from .data import drop_incomplete, fetch_ccxt, load_csv
from .match import ROOT, SYMBOLS, Quotes
from .metrics import summarize
from .portfolio import PortfolioConfig, bot_dirname, load_portfolio
from .state import StateStore, file_lock

STEP = pd.Timedelta(minutes=5)
WINDOW = 24            # bougies : la chute se mesure sur 2 heures
DROP = 0.08            # prix 8 % sous le plus haut de ces 2 heures
VOLUME = 5.0           # et volume de ces 2 heures 5 fois plus fort que d'habitude
USUAL_HOURS = 720      # « d'habitude » : médiane des 30 derniers jours
MIN_HOURS = 480        # il en faut au moins 20
HOLD = 48              # bougies : revente 4 heures après le dernier signal
REACTION = pd.Timedelta(minutes=1)  # entre la décision et l'ordre
MIN_SHARE = 0.20       # pas d'achat si l'argent libre fait moins de 20 % du compte
MAX_LOSS = 0.25        # une crypto s'arrête quand ses krachs ont coûté 25 % du compte
CRASH_DAYS = 20        # jours de krach à attendre avant de juger
SLIPPAGE = 0.002       # rejeu seulement : 4 fois l'écart compté pour le bot, car c'est la panique
CANDLES = 720          # Kraken ne donne que les 720 dernières bougies : 60 heures
PAGES = 10             # pages de 1 000 échanges à lire, au plus, pour trouver un prix
NAMES = {"btc": "Bitcoin", "eth": "Ether"}

# Prix d'un ordre : (début de la bougie, son ouverture, « buy » ou « sell », montant).
Pricer = Callable[[pd.Timestamp, float, str, float], float]

TRADE_FIELDS = ["crypto", "signal", "chute", "achat", "prix_achat", "vente", "prix_vente", "mise", "gain", "gain_pct"]
ACCOUNT_FIELDS = ["bougie", "heure", "btc", "eth", "bot", "krachs", "total"]


class Book(fonds.Book):
    """etat.json, krachs.csv (un achat-revente par ligne) et comptes.csv."""

    orders_file = ("krachs.csv", TRADE_FIELDS, ("crypto", "signal"))
    accounts_file = ("comptes.csv", ACCOUNT_FIELDS, ("bougie",))


# --------------------------------------------------------------------------- #
# Le signal
# --------------------------------------------------------------------------- #

def usual_volume(hourly: pd.DataFrame, index: pd.DatetimeIndex) -> pd.Series:
    """Volume habituel de 2 heures, connu à la clôture de chaque bougie de 5 min
    de `index` : seules comptent les heures déjà finies."""
    volume = hourly["volume"].resample("1h").sum()
    usual = volume.rolling(2).sum().rolling(USUAL_HOURS, min_periods=MIN_HOURS).median()
    usual.index = usual.index + pd.Timedelta(hours=1) - STEP
    return usual.reindex(index, method="ffill")


def watch(bars: pd.DataFrame, hourly: pd.DataFrame) -> pd.DataFrame:
    """Une ligne par tranche de 5 minutes : ouverture (vide si aucun échange),
    chute depuis le plus haut des 2 heures, et signal, connus à la clôture."""
    grid = bars.reindex(pd.date_range(bars.index[0], bars.index[-1], freq=STEP))
    close = grid["close"].ffill()
    drop = close / grid["high"].fillna(close).rolling(WINDOW).max() - 1
    volume = grid["volume"].fillna(0.0).rolling(WINDOW).sum()
    signal = (drop < -DROP) & (volume > VOLUME * usual_volume(hourly, grid.index))
    return pd.DataFrame({"open": grid["open"], "drop": drop, "signal": signal})


# --------------------------------------------------------------------------- #
# Le compte d'une crypto (la même fonction pour l'essai et le rejeu)
# --------------------------------------------------------------------------- #

def new_part(capital: float) -> dict[str, Any]:
    """`libre` et `total` : liquidités et capital du bot au dernier passage.
    `facteur` : ce que les krachs déjà revendus ont fait du compte (1,05 = 5 % de
    plus). Il n'y a qu'un seul compte : le bot en investit toujours la même part,
    donc ce qu'un krach a perdu n'est plus là pour ses achats suivants."""
    return {"libre": capital, "total": capital, "facteur": 1.0, "signaux": [], "essaye": False, "achat": None}


def stopped(part: dict[str, Any]) -> bool:
    return part["facteur"] <= 1 - MAX_LOSS


def wanted(part: dict[str, Any], decided: pd.Timestamp) -> bool:
    """À la clôture de la bougie `decided`, fallait-il être acheteur ?"""
    return any(pd.Timedelta(0) <= decided - pd.Timestamp(s["heure"]) < HOLD * STEP for s in part["signaux"])


def play(part: dict[str, Any], crypto: str, seen: pd.DataFrame, fee: float,
         price_at: Pricer) -> tuple[list[dict[str, Any]], list[str]]:
    """Fait vivre à `part` les bougies de `seen`, dans l'ordre : une décision à
    chaque clôture, l'ordre pendant la bougie suivante. Renvoie les
    achats-reventes finis et ce qu'il y a à raconter."""
    trades, story, costs = [], [], Costs(fee_rate=fee, slippage=0.0)
    for t, open_, drop, signal in zip(seen.index, seen["open"], seen["drop"], seen["signal"]):
        busy = part["signaux"] or part["essaye"] or part["achat"]
        if busy and open_ == open_:  # ouverture vide : aucun échange pendant 5 minutes, aucun ordre ne passe
            want = wanted(part, t - STEP)
            if want and not part["essaye"]:
                part["essaye"] = True
                stake = part["libre"] * part["facteur"]
                if stopped(part):
                    story.append(f"krach le {moment(t)}, pas d'achat : arrêté, trop de pertes")
                elif stake > 0 and part["libre"] >= MIN_SHARE * part["total"]:
                    first = part["signaux"][0]
                    fill = simulate_buy(stake, price_at(t, open_, "buy", stake), costs)
                    part["achat"] = {"signal": first["heure"], "chute": first["chute"], "heure": t.isoformat(),
                                     "prix": fill.price, "quantite": fill.qty, "mise": stake,
                                     "compte": part["total"] * part["facteur"]}
                    story.append(f"acheté pour {fmt.money(stake, 'USD')} à {fmt.price(fill.price, 'USD')} le {moment(t)}, "
                                 f"après une chute de {fmt.pct(-first['chute'], signed=False)} en 2 heures")
                else:
                    story.append(f"krach le {moment(t)}, mais l'argent était déjà investi par le bot : pas d'achat")
            elif not want:
                part["essaye"] = False
                if part["achat"]:
                    trade = close_trade(part, crypto, t, price_at(t, open_, "sell", part["achat"]["mise"]), costs)
                    trades.append(trade)
                    story.append(f"revendu à {fmt.price(trade['prix_vente'], 'USD')} le {moment(t)} : "
                                 f"{fmt.pct(trade['gain_pct'] / 100)}, soit {fmt.money(trade['gain'], 'USD', signed=True)}")
        part["signaux"] = [s for s in part["signaux"] if t - pd.Timestamp(s["heure"]) <= HOLD * STEP]
        if signal:
            part["signaux"].append({"heure": t.isoformat(), "chute": round(float(drop), 4)})
    return trades, story


def close_trade(part: dict[str, Any], crypto: str, t: pd.Timestamp, price: float, costs: Costs) -> dict[str, Any]:
    bought, part["achat"] = part["achat"], None
    fill = simulate_sell(bought["quantite"], price, costs)
    gain = fill.value - fill.fee - bought["mise"]
    part["facteur"] *= 1 + gain / bought["compte"]
    return {"crypto": crypto, "signal": bought["signal"], "chute": bought["chute"], "achat": bought["heure"],
            "prix_achat": bought["prix"], "vente": t.isoformat(), "prix_vente": fill.price, "mise": bought["mise"],
            "gain": gain, "gain_pct": 100 * gain / bought["mise"]}


def real_prices(exchange, crypto: str) -> Pricer:
    """Vrais échanges de la plateforme, une minute après la décision : prix moyen
    des premiers dollars échangés du même côté, à hauteur du montant voulu."""
    def price_at(t: pd.Timestamp, _open: float, side: str, value: float) -> float:
        since, spent, qty = int((t + REACTION).timestamp() * 1000), 0.0, 0.0
        for _ in range(PAGES):
            rows = exchange.fetch_trades(SYMBOLS[crypto], since=since, limit=1000)
            for r in rows:
                if r["side"] == side and r["timestamp"] >= since and spent < value * (1 - 1e-9):
                    part = min(r["amount"], (value - spent) / r["price"])
                    spent, qty = spent + part * r["price"], qty + part
            if spent >= value * (1 - 1e-9) or len(rows) < 1000:
                break
            since = rows[-1]["timestamp"] + 1
        if qty <= 0:
            raise fonds.FundError(f"Aucun échange trouvé pour {SYMBOLS[crypto]} le {moment(t + REACTION)} : relancez plus tard.")
        return spent / qty
    return price_at


def assumed_price(_t: pd.Timestamp, open_: float, side: str, _value: float) -> float:
    """Rejeu : l'ouverture de la bougie, plus un écart défavorable."""
    return open_ * (1 + SLIPPAGE if side == "buy" else 1 - SLIPPAGE)


def profit(part: dict[str, Any], price: float) -> float:
    """Ce que les krachs ajoutent au compte du bot, achat en cours compris."""
    bought = part["achat"]
    return part["total"] * (part["facteur"] - 1) + (bought["quantite"] * price - bought["mise"] if bought else 0.0)


def moment(t: pd.Timestamp) -> str:
    return f"{t:%d/%m à %H:%M} UTC"


# --------------------------------------------------------------------------- #
# Le passage du soir
# --------------------------------------------------------------------------- #

def note_bot(state: dict[str, Any], cfg: PortfolioConfig, marks: dict[str, float]) -> float | None:
    """Relit les comptes du bot (lecture seule) : l'argent libre d'ici au
    prochain passage. Renvoie leur capital, ou None si le bot n'a pas tourné."""
    total = 0.0
    for c, part in state["parts"].items():
        directory = Path(cfg.state_dir) / bot_dirname(SYMBOLS[c])
        if not (directory / "state.json").exists():
            return None
        bot = StateStore(directory).load()
        part["libre"], part["total"] = bot.cash, bot.equity(marks[c])
        total += part["total"]
    return total


def evening(book: Book, cfg: PortfolioConfig, exchange, now: datetime) -> list[str]:
    bots = fonds.settings(cfg)
    bars = {c: drop_incomplete(fetch_ccxt(exchange, s, "5m", limit=CANDLES), "5m", now) for c, s in SYMBOLS.items()}
    last = min(df.index[-1] for df in bars.values())
    if pd.Timestamp(now) - last > pd.Timedelta(hours=1):
        raise fonds.FundError(f"Les bougies de 5 minutes s'arrêtent le {moment(last)} : relancez plus tard.")
    state, lines = book.load(), ["Krachs éclairs (argent fictif)"]
    first = state is None
    if first:
        state = {"debut": last.isoformat(), "vu": last.isoformat(),
                 "parts": {c: new_part(b.capital) for c, b in bots.items()}}
        lines.append("• Premier passage : la surveillance commence maintenant.")
    seen, trades = pd.Timestamp(state["vu"]), []
    if not first and last <= seen:
        lines.append("• Rien de nouveau depuis le dernier passage.")
    for c, part in state["parts"].items():
        hourly = drop_incomplete(fetch_ccxt(exchange, SYMBOLS[c], "1h", limit=CANDLES), "1h", now)
        table = watch(bars[c], hourly)
        new = table[(table.index > seen) & (table.index <= last)]
        start = bars[c].index[0] + (WINDOW - 1) * STEP
        if not first and start > seen + STEP:
            lines.append(f"• {NAMES[c]} : pas surveillé du {moment(seen)} au {moment(start)} (passages manqués).")
        done, story = play(part, c, new, bots[c].costs.fee_rate, real_prices(exchange, c))
        trades += done
        lines += [f"• {NAMES[c]} : {text}." for text in story]
        if not story and len(new):
            holding = "achat en cours, " if part["achat"] else "rien à faire, "
            lines.append(f"• {NAMES[c]} : {holding}plus forte chute en 2 heures {fmt.pct(new['drop'].min(), signed=False)} "
                         f"(il faut {fmt.pct(-DROP, 0)} et un volume énorme).")
    state["vu"] = max(last, seen).isoformat()  # jamais en arrière : une bougie n'est jouée qu'une fois
    marks = Quotes(exchange).marks()
    bot = note_bot(state, cfg, marks)
    crashes = sum(profit(p, marks[c]) for c, p in state["parts"].items())
    row = {"bougie": f"{pd.Timestamp(now).normalize() - fonds.DAY:%Y-%m-%d}", "heure": now.isoformat(timespec="seconds"),
           **marks, "bot": "", "krachs": f"{crashes:.4f}", "total": ""}
    if bot is not None:
        row["bot"], row["total"] = f"{bot:.4f}", f"{bot + crashes:.4f}"
    book.save(state, trades, [row])
    return lines


def report(book: Book) -> list[str]:
    rows, trades = book.rows(book.accounts_path), book.rows(book.orders_path)
    if not rows:
        return ["Aucun compte pour l'instant : lancez « jour »."]
    last = rows[-1]
    lines = [f"Krachs éclairs, argent fictif : du {fmt.date(rows[0]['bougie'])} au {fmt.date(last['bougie'])}"]
    if last["bot"]:
        lines.append(f"• Bot seul : {fmt.money(float(last['bot']), 'USD')} ; bot + krachs : "
                     f"{fmt.money(float(last['total']), 'USD')} ({fmt.money(float(last['krachs']), 'USD', signed=True)})")
    if trades:
        gains, days = [float(t["gain_pct"]) for t in trades], len({t["signal"][:10] for t in trades})
        lines.append(f"• {len(trades)} achat(s) revendu(s), {sum(g > 0 for g in gains)} gagnant(s), "
                     f"{fmt.pct(sum(gains) / len(gains) / 100)} en moyenne, frais compris")
        lines.append(f"• {days} jour(s) de krach sur les {CRASH_DAYS} à attendre avant de juger")
    else:
        lines.append("• Aucun krach revendu pour l'instant : comptez environ 5 achats par an.")
    return lines


# --------------------------------------------------------------------------- #
# Rejeu sur le passé
# --------------------------------------------------------------------------- #

def idle_cash(result: BacktestResult) -> pd.Series:
    """Argent libre du bot pendant chaque journée, comme le soir : après son
    ordre de minuit, sans savoir si son stop sera touché plus tard."""
    free = (result.equity * (1 - result.exposure)).shift(1)
    orders = result.trades[result.trades["reason"] != "stop déclenché"]
    paid = orders["value"].where(orders["side"] == "buy", -orders["value"]) + orders["fee"]
    return free.sub(paid.groupby(orders["time"]).sum(), fill_value=0.0)


def replay(part: dict[str, Any], crypto: str, table: pd.DataFrame, equity: pd.Series, free: pd.Series,
           fee: float) -> tuple[pd.Series, list[dict[str, Any]]]:
    """Ce que les krachs ajoutent au compte à la fin de chaque jour de `equity`.
    `free` : argent libre du bot pendant chaque jour."""
    out, trades = {}, []
    days = dict(tuple(table.groupby(table.index.normalize())))
    for before, day in zip(equity.index[:-1], equity.index[1:]):
        part["libre"], part["total"] = float(free[day]), float(equity[before])
        if day in days:
            trades += play(part, crypto, days[day], fee, assumed_price)[0]
            price = days[day]["open"].ffill().iloc[-1]
        part["total"] = float(equity[day])
        out[day] = profit(part, price if part["achat"] else 0.0)
    return pd.Series(out), trades


def replay_lines(cfg: PortfolioConfig, data_dir: Path, start: pd.Timestamp, end: pd.Timestamp | None) -> list[str]:
    bots, bot, extra, trades = fonds.settings(cfg), 0.0, 0.0, []
    for c, b in bots.items():
        daily, hourly, bars = (load_csv(data_dir / f"{c.upper()}USDT-{tf}.csv") for tf in ("1d", "1h", "5m"))
        stop = end or daily.index[-1]
        result = run_backtest(daily[daily.index <= stop], fonds.make_strategy(b), b.costs, b.risk, b.capital,
                              start_at=start)
        equity = result.active_equity
        gains, done = replay(new_part(b.capital), c, watch(bars[bars.index < stop + fonds.DAY], hourly), equity,
                             idle_cash(result), b.costs.fee_rate)
        bot, extra, trades = bot + equity.iloc[1:], extra + gains, trades + done
    lines = [f"Rejeu du {fmt.date(bot.index[0])} au {fmt.date(bot.index[-1])} (prix Binance, avant impôt)"]
    for name, curve in (("Bot seul", bot), ("Bot + krachs", bot + extra)):
        m = summarize(curve, "1d")
        lines.append(f"• {name} : {fmt.pct(m['cagr'])} par an, perte maximale "
                     f"{fmt.pct(m['max_drawdown'], signed=False)}, Sharpe {fmt.number(m['sharpe'])}")
    if trades:
        gains, days = [t["gain_pct"] for t in trades], len({t["signal"][:10] for t in trades})
        won = fmt.pct(sum(g > 0 for g in gains) / len(gains), 0, signed=False)
        lines.append(f"{len(trades)} achats en {days} jour(s) de krach, {won} gagnants, "
                     f"{fmt.pct(sum(gains) / len(gains) / 100)} en moyenne, pire {fmt.pct(min(gains) / 100)}, frais compris")
    return lines


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

def _date(text: str) -> pd.Timestamp:
    return pd.Timestamp(text, tz="UTC")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m tradebot.krach", description=__doc__.split("\n")[0])
    parser.add_argument("--essai", default=str(ROOT / "essai-papier" / "essai.yaml"), help="configuration de l'essai")
    parser.add_argument("--dossier", default=str(ROOT / "essai-papier" / "krach"), help="dossier des comptes")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("jour", help="relit les bougies de 5 minutes parues depuis le dernier passage")
    sub.add_parser("bilan", help="comptes : bot seul, et bot + krachs")
    r = sub.add_parser("rejouer", help="les mêmes règles sur le passé")
    r.add_argument("--donnees", default=str(ROOT / "data"), help="dossier des bougies 1d, 1h et 5m en CSV")
    r.add_argument("--debut", type=_date, default=_date("2022-01-01"))
    r.add_argument("--fin", type=_date)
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
                lines = replay_lines(cfg, Path(args.donnees), args.debut, args.fin)
            else:
                fonds.settings(cfg)
                exchange = exchange if exchange is not None else connect(cfg.bots[0])
                book.dir.mkdir(parents=True, exist_ok=True)
                with file_lock(book.dir / "krach.lock", str(book.dir)):
                    lines = evening(book, cfg, exchange, now or datetime.now(timezone.utc))
        print("\n".join(lines))
        return 0
    except Exception as exc:  # une ligne claire : le passage quotidien la montre telle quelle
        print(f"Erreur de l'essai des krachs : {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
