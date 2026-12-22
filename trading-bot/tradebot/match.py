"""Match en argent fictif : une IA qui lit les nouvelles contre des règles simples.

    python -m tradebot.match jour       un passage par jour, après la clôture de 0 h UTC
    python -m tradebot.match avis       le choix de l'IA avant de lire les nouvelles
    python -m tradebot.match decider    son choix après les nouvelles ; applique les deux
    python -m tradebot.match bilan      les comptes, la note de l'IA et le jugement

L'IA ne passe aucun ordre : elle donne une part à investir (0, 25, 50, 75 ou
100 %) par crypto. Les montants, les prix, les frais et les limites sont
calculés ici. Le règlement complet, fixé avant le premier jour, est dans
essai-papier/MATCH.md : toute règle changée remet les compteurs à zéro.

Uniquement en papier : le programme refuse une configuration « live », et il
n'a aucun moyen de passer un ordre réel.
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pandas as pd

from . import formats as fmt
from . import indicators as ind
from .backtest import Costs, simulate_buy, simulate_sell
from .broker import connect
from .data import drop_incomplete, fetch_ccxt
from .portfolio import PortfolioConfig, bot_dirname, load_portfolio
from .state import StateStore, file_lock

ROOT = Path(__file__).resolve().parents[1]
SYMBOLS = {"btc": "BTC/USD", "eth": "ETH/USD"}
CAPITAL = 500.0                      # par crypto, comme les bots de l'essai
START = CAPITAL * len(SYMBOLS)
STEPS = (0, 25, 50, 75, 100)         # parts permises, en %
AI, BLIND, SLOW, HOLD = "ia", "ia_sans_nouvelles", "moyenne_200", "garder"
PLAYERS = (AI, BLIND, SLOW, HOLD)
NAMES = {"bot": "Bot actuel", AI: "IA avec nouvelles", BLIND: "IA sans nouvelles",
         SLOW: "Moyenne 200 jours", HOLD: "Garder"}

# Limites de l'IA (les deux versions)
TARGET_VOL = 0.5                     # même plafond que le bot : 50 % / volatilité
DAYS_BETWEEN_INCREASES = 7
FEE_BUDGET = 0.05                    # du capital de départ, sur 365 jours
MIN_SOURCES = 2                      # sites différents pour investir plus que l'IA sans nouvelles
MAX_DRAWDOWN = 0.45                  # tout est vendu et l'IA s'arrête

# Jugement : (mois, jours depuis le départ, z à dépasser), fixé avant le départ
CHECKPOINTS = ((12, 365, 3.47), (24, 730, 2.45), (36, 1095, 2.00))
FORECAST_DELAY = pd.Timedelta(hours=2)  # une prévision plus tardive a déjà vu une partie de la journée

HISTORY = 420
ACCOUNT_FIELDS = ["bougie", "heure", "cloture_btc", "cloture_eth", "prix_btc", "prix_eth", "bot", *PLAYERS,
                  "exposition_ia"]


class MatchError(RuntimeError):
    """Erreur à montrer telle quelle."""


# --------------------------------------------------------------------------- #
# Fichiers
# --------------------------------------------------------------------------- #

class Book:
    """etat.json (comptes), decisions.jsonl (journal de l'IA), comptes.csv (courbes)."""

    def __init__(self, directory: Path) -> None:
        self.dir = directory
        self.state_path = directory / "etat.json"
        self.decisions_path = directory / "decisions.jsonl"
        self.accounts_path = directory / "comptes.csv"

    def load(self) -> dict[str, Any] | None:
        if not self.state_path.exists():
            return None
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    def save(self, state: dict[str, Any]) -> None:
        self._replace(self.state_path, json.dumps(state, indent=2, ensure_ascii=False) + "\n")

    def decisions(self) -> list[dict[str, Any]]:
        if not self.decisions_path.exists():
            return []
        return [json.loads(line) for line in self.decisions_path.read_text(encoding="utf-8").splitlines() if line]

    def today(self, kind: str, candle: str) -> dict[str, Any] | None:
        return next((d for d in self.decisions() if d["type"] == kind and d["bougie"] == candle), None)

    def add_decision(self, row: dict[str, Any]) -> None:
        with self.decisions_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
            f.flush()
            os.fsync(f.fileno())

    def accounts(self) -> list[dict[str, str]]:
        if not self.accounts_path.exists():
            return []
        with self.accounts_path.open(newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    def record(self, row: dict[str, Any]) -> None:
        """Une ligne par bougie : un deuxième relevé remplace le premier."""
        rows = [r for r in self.accounts() if r["bougie"] != row["bougie"]] + [row]
        lines = [",".join(ACCOUNT_FIELDS)]
        lines += [",".join(str(r.get(k, "")) for k in ACCOUNT_FIELDS) for r in rows]
        self._replace(self.accounts_path, "\n".join(lines) + "\n")

    @staticmethod
    def _replace(path: Path, text: str) -> None:
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)


def new_state(candle: str) -> dict[str, Any]:
    def account() -> dict[str, Any]:
        return {"parts": {c: {"cash": CAPITAL, "qty": 0.0, "cible": 0, "derniere_hausse": None} for c in SYMBOLS},
                "ordres": [], "sommet": START, "arret": None}
    return {"debut": candle, "bougie": None, "decision": None, "bot_depart": None,
            "comptes": {p: account() for p in PLAYERS}}


# --------------------------------------------------------------------------- #
# Marché
# --------------------------------------------------------------------------- #

def read_market(exchange, now: datetime) -> tuple[str, dict[str, pd.DataFrame]]:
    """Bougies journalières clôturées des deux cryptos, à la même date."""
    candles = {c: drop_incomplete(fetch_ccxt(exchange, s, "1d", limit=HISTORY), "1d", now)
               for c, s in SYMBOLS.items()}
    last = {c: df.index[-1] if len(df) else None for c, df in candles.items()}
    expected = pd.Timestamp(now).tz_convert("UTC").normalize() - pd.Timedelta(days=1)
    if any(t != expected for t in last.values()):
        raise MatchError(f"La clôture du {expected:%d/%m/%Y} n'est pas encore publiée pour les deux cryptos : "
                         "relancez dans quelques minutes.")
    if any(len(df) < 366 for df in candles.values()):
        raise MatchError("Il faut au moins 366 jours d'historique pour la fiche de l'IA.")
    return expected.isoformat(), candles


def signals(df: pd.DataFrame) -> dict[str, Any]:
    """Les chiffres de la fiche, tous calculés sur des clôtures passées."""
    close = df["close"]
    last = float(close.iloc[-1])

    def change(days: int) -> float:
        return last / float(close.iloc[-1 - days]) - 1

    sma = {n: float(ind.sma(close, n).iloc[-1]) for n in (20, 100, 150, 200)}
    vol = float(ind.realized_vol(close, 30, 365.0).iloc[-1])
    return {
        "close": last, "sma200": sma[200], "vol": vol,
        "high55": float(ind.highest(df["high"], 55).iloc[-1]), "low20": float(ind.lowest(df["low"], 20).iloc[-1]),
        "changes": {d: change(d) for d in (1, 7, 28, 365)},
        "trend": {
            "prix au-dessus de la moyenne 200 jours": last > sma[200],
            "prix au-dessus de la moyenne 150 jours": last > sma[150],
            "moyenne 20 jours au-dessus de la 100 jours": sma[20] > sma[100],
            "hausse sur 365 jours": change(365) > 0,
            "hausse sur 28 jours": change(28) > 0,
        },
    }


def vol_ceiling(vol: float) -> int:
    """Plus grande part permise par la volatilité, arrondie au palier inférieur."""
    if not math.isfinite(vol) or vol <= 0:
        return 0
    return max(s for s in STEPS if s <= 100 * TARGET_VOL / vol + 1e-9)


class Quotes:
    """Prix instantanés, lus une seule fois par passage : les mêmes pour tous."""

    def __init__(self, exchange) -> None:
        self.exchange = exchange
        self.cache: dict[str, dict[str, Any]] = {}

    def price(self, crypto: str, side: str) -> float:
        """Prix d'achat (« buy »), de vente (« sell »), ou milieu des deux (« mid »)."""
        if crypto not in self.cache:
            self.cache[crypto] = self.exchange.fetch_ticker(SYMBOLS[crypto])
        ticker = self.cache[crypto]
        ask, bid = (ticker.get(k) or ticker.get("last") for k in ("ask", "bid"))
        for px in (ask, bid):
            if not px or not math.isfinite(float(px)) or float(px) <= 0:
                raise MatchError(f"Prix de {SYMBOLS[crypto]} indisponible : aucun ordre passé, relancez.")
        return {"buy": float(ask), "sell": float(bid), "mid": (float(ask) + float(bid)) / 2}[side]

    def marks(self) -> dict[str, float]:
        return {c: self.price(c, "mid") for c in SYMBOLS}


# --------------------------------------------------------------------------- #
# Comptes
# --------------------------------------------------------------------------- #

def equity(account: dict[str, Any], marks: dict[str, float]) -> float:
    return sum(p["cash"] + p["qty"] * marks[c] for c, p in account["parts"].items())


def move_to(account: dict[str, Any], crypto: str, target: int, quotes: Quotes, costs: Costs, now: datetime) -> None:
    """Amène une moitié de compte à `target` % investis, frais compris. Un
    ordre seulement si la cible change : jamais de petit rééquilibrage."""
    part = account["parts"][crypto]
    if target == part["cible"]:
        return
    side = "buy" if target > part["cible"] else "sell"
    px = quotes.price(crypto, side)
    held = part["qty"] * px
    wanted = (part["cash"] + held) * target / 100
    if side == "buy":
        value = min(part["cash"], wanted - held)
        if value > 0:
            fill = simulate_buy(value, px, costs)
            part["cash"] = part["cash"] - fill.value - fill.fee if target < 100 else 0.0
            part["qty"] += fill.qty
            part["derniere_hausse"] = now.isoformat()
        else:
            fill = None  # la hausse du prix a déjà fait le travail
    else:
        qty = part["qty"] if target == 0 else min(part["qty"], (held - wanted) / px)
        if qty > 0:
            fill = simulate_sell(qty, px, costs)
            part["cash"] += fill.value - fill.fee
            part["qty"] = 0.0 if target == 0 else part["qty"] - qty
        else:
            fill = None
    part["cible"] = target
    if fill:
        account["ordres"].append({"heure": now.isoformat(), "crypto": crypto, "sens": side, "cible": target,
                                  "quantite": fill.qty, "prix": fill.price, "frais": fill.fee})


def recent_fees(account: dict[str, Any], now: datetime) -> float:
    start = pd.Timestamp(now) - pd.Timedelta(days=365)
    return sum(o["frais"] for o in account["ordres"] if pd.Timestamp(o["heure"]) > start)


def allowed_target(account: dict[str, Any], crypto: str, asked: int, vol: float, now: datetime,
                   sites: int | None = None) -> tuple[int, str]:
    """(part réellement appliquée, raison si elle diffère de la demande). Les
    limites ne bloquent jamais une baisse. `sites` : None si aucune source n'est
    exigée (l'IA ne demande pas plus que son choix sans nouvelles)."""
    part = account["parts"][crypto]
    current = part["cible"]
    if account["arret"]:
        return current, "IA arrêtée"
    if asked <= current:
        return asked, ""
    if sites is not None and sites < MIN_SOURCES:
        return current, f"hausse refusée : il faut {MIN_SOURCES} sites différents"
    if recent_fees(account, now) >= FEE_BUDGET * START:
        return current, "hausse refusée : budget de frais de l'année dépensé"
    if part["derniere_hausse"]:
        wait = pd.Timestamp(part["derniere_hausse"]) + pd.Timedelta(days=DAYS_BETWEEN_INCREASES) - pd.Timestamp(now)
        if wait > pd.Timedelta(hours=1):  # les passages n'ont pas lieu à la minute près
            return current, f"hausse refusée : moins de {DAYS_BETWEEN_INCREASES} jours depuis la précédente"
    ceiling = vol_ceiling(vol)
    if asked > ceiling:
        return max(current, ceiling), f"plafonnée à {max(current, ceiling)} % : marché trop agité"
    return asked, ""


def bot_equity(cfg: PortfolioConfig, marks: dict[str, float]) -> float | None:
    """Capital des vrais bots de l'essai (lecture seule), valorisé aux mêmes prix."""
    total = 0.0
    for crypto, symbol in SYMBOLS.items():
        directory = Path(cfg.state_dir) / bot_dirname(symbol)
        if not (directory / "state.json").exists():
            return None
        s = StateStore(directory).load()
        total += s.cash + s.qty * marks[crypto]
    return total


def record_accounts(book: Book, state: dict[str, Any], cfg: PortfolioConfig, candle: str,
                    closes: dict[str, float], quotes: Quotes, now: datetime) -> None:
    """Relevé du jour, tous les comptes aux mêmes prix instantanés : un achat
    fait longtemps après la clôture ne crée ni gain ni perte fictifs."""
    marks = quotes.marks()
    row: dict[str, Any] = {"bougie": candle, "heure": now.isoformat(timespec="seconds"), "bot": ""}
    for c in SYMBOLS:
        row[f"cloture_{c}"], row[f"prix_{c}"] = closes[c], marks[c]
    bot = bot_equity(cfg, marks)
    if bot is not None:
        if state["bot_depart"] is None:  # ramené au même départ que les autres
            state["bot_depart"] = bot
            book.save(state)
        row["bot"] = f"{START * bot / state['bot_depart']:.4f}"
    for p in PLAYERS:
        row[p] = f"{equity(state['comptes'][p], marks):.4f}"
    row["exposition_ia"] = f"{exposure(state['comptes'][AI], marks):.4f}"
    book.record(row)


def exposure(account: dict[str, Any], marks: dict[str, float]) -> float:
    return sum(p["qty"] * marks[c] for c, p in account["parts"].items()) / equity(account, marks)


# --------------------------------------------------------------------------- #
# Commandes
# --------------------------------------------------------------------------- #

def play_day(book: Book, cfg: PortfolioConfig, exchange, now: datetime) -> list[str]:
    """Règles mécaniques et arrêt d'urgence, une seule fois par bougie."""
    candle, candles = read_market(exchange, now)
    facts = {c: signals(df) for c, df in candles.items()}
    closes = {c: f["close"] for c, f in facts.items()}
    state = book.load() or new_state(candle)
    costs, quotes = cfg.bots[0].costs, Quotes(exchange)
    marks = quotes.marks()
    if state["bougie"] != candle:
        for c in SYMBOLS:
            move_to(state["comptes"][HOLD], c, 100, quotes, costs, now)
            move_to(state["comptes"][SLOW], c, 100 if closes[c] > facts[c]["sma200"] else 0, quotes, costs, now)
        for p in (AI, BLIND):
            account = state["comptes"][p]
            value = equity(account, marks)
            account["sommet"] = max(account["sommet"], value)
            if not account["arret"] and value <= account["sommet"] * (1 - MAX_DRAWDOWN):
                for c in SYMBOLS:
                    move_to(account, c, 0, quotes, costs, now)
                account["arret"] = candle
        state["bougie"] = candle
        book.save(state)
    if not any(r["bougie"] == candle for r in book.accounts()):
        record_accounts(book, state, cfg, candle, closes, quotes, now)
    return sheet_lines(book, state, candle, facts, marks)


def sheet_lines(book: Book, state: dict[str, Any], candle: str, facts: dict[str, dict[str, Any]],
                marks: dict[str, float]) -> list[str]:
    """La fiche que l'IA lit avant de décider."""
    lines = [f"Fiche du match, clôture du {fmt.date(candle)}"]
    for c, f in facts.items():
        ups = sum(f["trend"].values())
        changes = ", ".join(f"{fmt.pct(v)} sur {d} j" for d, v in f["changes"].items())
        lines += [f"{c.upper()} : {fmt.price(f['close'], 'USD')} ({changes})",
                  f"  Tendance : {ups} signaux de hausse sur {len(f['trend'])}"
                  + (" (" + " ; ".join(k for k, v in f["trend"].items() if v) + ")" if ups else ""),
                  f"  Moyenne 200 jours {fmt.price(f['sma200'])} ; plus haut 55 jours {fmt.price(f['high55'])} ; "
                  f"plus bas 20 jours {fmt.price(f['low20'])}",
                  f"  Volatilité {fmt.pct(f['vol'], 0, signed=False)} par an : part de l'IA limitée à "
                  f"{vol_ceiling(f['vol'])} %"]
    for p in (AI, BLIND):
        account = state["comptes"][p]
        now_at = ", ".join(
            f"{c.upper()} {part['cible']} %"
            + (f" (vaut {fmt.pct(part['qty'] * marks[c] / (part['cash'] + part['qty'] * marks[c]), 0, signed=False)})"
               if part["qty"] else "") for c, part in account["parts"].items())
        lines.append(f"{NAMES[p]} : {now_at}" + (f" ; ARRÊTÉE le {fmt.date(account['arret'])}" if account["arret"] else ""))
    if state["decision"] == candle:
        lines.append("Décision du jour déjà appliquée.")
    elif book.today("decision", candle):
        lines.append("Décision du jour enregistrée mais PAS appliquée (panne) : relancez « decider », "
                     "elle sera appliquée telle quelle.")
    elif book.today("avis", candle):
        lines.append("Choix sans nouvelles enregistré ; décision après nouvelles attendue.")
    else:
        lines.append("Choix sans nouvelles attendu, puis décision après nouvelles.")
    return lines


def count_sites(sources: list[str]) -> int:
    """Nombre de sites différents : « www.a.com » et « m.a.com » comptent pour
    un, « bbc.co.uk » et « ft.co.uk » pour deux. L'existence des pages n'est
    pas vérifiée : les adresses restent au journal pour un contrôle humain."""
    sites = set()
    for url in sources:
        parts = urlsplit(url)
        labels = [x for x in (parts.hostname or "").lower().split(".") if x]
        if parts.scheme not in ("http", "https") or len(labels) < 2:
            raise MatchError(f"Source invalide : {url!r} (il faut une adresse complète, https://...)")
        while len(labels) > 2 and labels[0] in ("www", "m", "amp"):
            labels.pop(0)
        two_level = len(labels) > 2 and len(labels[-1]) == 2 and len(labels[-2]) <= 3  # co.uk, qc.ca
        sites.add(".".join(labels[-3 if two_level else -2:]))
    return len(sites)


def blind_choice(book: Book, exchange, now: datetime, asked: dict[str, int]) -> list[str]:
    """Enregistre le choix de l'IA d'après la fiche seule, avant toute nouvelle.
    Il est appliqué par `decide`, au même prix que l'autre."""
    candle, _ = read_market(exchange, now)
    state = book.load()
    if state is None or state["bougie"] != candle:
        raise MatchError("Lancez d'abord « jour » : la fiche de cette clôture n'est pas faite.")
    if book.today("avis", candle):
        raise MatchError("Le choix sans nouvelles du jour est déjà enregistré : un seul par jour.")
    book.add_decision({"type": "avis", "bougie": candle, "heure": now.isoformat(), **asked})
    return ["Choix sans nouvelles enregistré : " + ", ".join(f"{c.upper()} {asked[c]} %" for c in SYMBOLS)
            + ". Vous pouvez lire les nouvelles."]


def decide(book: Book, cfg: PortfolioConfig, exchange, now: datetime, asked: dict[str, Any]) -> list[str]:
    """Enregistre la décision du jour AVANT de lire le prix, puis l'applique."""
    candle, candles = read_market(exchange, now)
    state = book.load()
    if state is None or state["bougie"] != candle:
        raise MatchError("Lancez d'abord « jour » : la fiche de cette clôture n'est pas faite.")
    if state["decision"] == candle:
        raise MatchError("La décision du jour est déjà appliquée : une seule par jour.")
    blind = book.today("avis", candle)
    if blind is None:
        raise MatchError("Enregistrez d'abord le choix sans nouvelles (« avis »), avant de les lire.")
    count_sites(asked["sources"])
    lines = []
    logged = book.today("decision", candle)
    if logged:  # enregistrée, mais pas appliquée (panne) : elle ne se change plus
        asked = logged
        lines.append("Décision déjà enregistrée aujourd'hui, appliquée telle quelle : la nouvelle demande est ignorée.")
    else:
        asked = {"type": "decision", "bougie": candle, "heure": now.isoformat(), **asked}
        book.add_decision(asked)

    quotes, costs = Quotes(exchange), cfg.bots[0].costs
    sites = count_sites(asked["sources"])
    for player, choice in ((BLIND, blind), (AI, asked)):
        account = state["comptes"][player]
        for c in SYMBOLS:
            before, vol = account["parts"][c]["cible"], signals(candles[c])["vol"]
            needed = sites if choice[c] > blind[c] else None
            target, why = allowed_target(account, c, choice[c], vol, now, needed)
            move_to(account, c, target, quotes, costs, now)
            change = f"{before} % → {target} %" if target != before else f"reste à {target} %"
            lines.append(f"{NAMES[player]}, {c.upper()} : {change}" + (f" ({why})" if why else ""))
    state["decision"] = candle
    book.save(state)
    record_accounts(book, state, cfg, candle, {c: float(df["close"].iloc[-1]) for c, df in candles.items()},
                    quotes, now)
    return lines


def max_loss(values: list[float]) -> float:
    peak, worst = -math.inf, 0.0
    for v in values:
        peak = max(peak, v)
        worst = max(worst, 1 - v / peak)
    return worst


def returns(values: list[float]) -> list[float]:
    return [b / a - 1 for a, b in zip(values, values[1:])]


def same_exposure(rows: list[dict[str, str]]) -> list[float]:
    """Gains quotidiens d'un compte sans talent, investi en permanence, moitié
    BTC, moitié ETH, à l'exposition moyenne de l'IA : la référence qui sépare
    la prudence du talent (sans frais, donc un peu plus dure à battre)."""
    mean = sum(float(r["exposition_ia"]) for r in rows) / len(rows)
    daily = [returns([float(r[f"prix_{c}"]) for r in rows]) for c in SYMBOLS]
    return [mean * sum(moves) / len(moves) for moves in zip(*daily)]


def t_value(moves: list[float]) -> float:
    """Moyenne divisée par son incertitude : moyenne x √n / écart-type."""
    n = len(moves)
    if n < 2:
        return 0.0
    mean = sum(moves) / n
    spread = math.sqrt(sum((m - mean) ** 2 for m in moves) / (n - 1))
    return mean * math.sqrt(n) / spread if spread > 0 else 0.0


def sharpe(values: list[float]) -> float:
    moves = returns(values)
    return t_value(moves) * math.sqrt(365 / len(moves)) if moves else 0.0


def advantage(rows: list[dict[str, str]]) -> float:
    """z du règlement : écarts quotidiens entre l'IA (frais compris) et le
    compte sans talent, moyenne divisée par son incertitude."""
    ai = returns([float(r[AI]) for r in rows])
    return t_value([a - b for a, b in zip(ai, same_exposure(rows))])


def verdicts(rows: list[dict[str, str]]) -> list[str]:
    """Le jugement de chaque date atteinte, sur les relevés jusqu'à cette date
    seulement : il ne change plus ensuite."""
    lines = []
    first, last = pd.Timestamp(rows[0]["bougie"]), pd.Timestamp(rows[-1]["bougie"])
    for months, days, threshold in CHECKPOINTS:
        end = first + pd.Timedelta(days=days)
        if last < end:
            break
        seen = [r for r in rows if pd.Timestamp(r["bougie"]) <= end]
        z = advantage(seen)
        bot = [float(r["bot"]) for r in seen if r["bot"]]
        ai = [float(r[AI]) for r in seen]
        tests = {f"z {fmt.number(z)} contre {fmt.number(threshold)} demandé": z >= threshold,
                 "Sharpe meilleur que le bot": sharpe(ai) > sharpe(bot),
                 "mieux que l'IA sans nouvelles": ai[-1] > float(seen[-1][BLIND])}
        lines.append(f"Jugement à {months} mois : {'RÉUSSITE' if all(tests.values()) else 'non concluant'} ("
                     + " ; ".join(f"{k} : {'oui' if ok else 'non'}" for k, ok in tests.items()) + ")")
    return lines


def brier(rows: list[dict[str, str]], decisions: list[dict[str, Any]]) -> tuple[float, int] | None:
    """Note des probabilités de hausse à un jour : 0 parfait, 0,25 au hasard.
    Les prévisions faites trop longtemps après la clôture ne comptent pas."""
    closes = {pd.Timestamp(r["bougie"]): r for r in rows}
    day_long = pd.Timedelta(days=1)
    errors = []
    for d in decisions:
        day = pd.Timestamp(d["bougie"])
        today, after = closes.get(day), closes.get(day + day_long)
        if d["type"] == "decision" and today and after and pd.Timestamp(d["heure"]) <= day + day_long + FORECAST_DELAY:
            errors += [(d["proba_hausse"][c] - (float(after[f"cloture_{c}"]) > float(today[f"cloture_{c}"]))) ** 2
                       for c in SYMBOLS]
    return (sum(errors) / len(errors), len(errors)) if errors else None


def report_lines(book: Book) -> list[str]:
    state, rows = book.load(), book.accounts()
    if state is None or not rows:
        return ["Le match n'a pas encore commencé."]
    lines = [f"Match en argent fictif : {len(rows)} jour(s) relevé(s), du {fmt.date(rows[0]['bougie'])} "
             f"au {fmt.date(rows[-1]['bougie'])}, départ {fmt.money(START, 'USD')} chacun"]
    for p in ("bot", *PLAYERS):
        values = [float(r[p]) for r in rows if r[p]]
        if not values:
            lines.append(f"• {NAMES[p]} : pas encore de compte")
            continue
        text = f"• {NAMES[p]} : {fmt.money(values[-1], 'USD')} ({fmt.pct(values[-1] / START - 1)})"
        text += f", perte maximale {fmt.pct(max_loss([START, *values]), signed=False)}"
        if p != "bot":
            account = state["comptes"][p]
            fees = sum(o["frais"] for o in account["ordres"])
            text += f", {len(account['ordres'])} ordre(s), {fmt.money(fees, 'USD')} de frais"
        lines.append(text)
    if len(rows) > 1:
        reference = math.prod(1 + m for m in same_exposure(rows)) - 1
        lines.append(f"• Compte sans talent, aussi investi que l'IA : {fmt.pct(reference)}")
    score = brier(rows, book.decisions())
    if score:
        lines.append(f"Prévisions de l'IA à un jour : note {fmt.number(score[0], 3)} sur {score[1]} "
                     "(0 parfait, 0,25 au hasard)")
    lines += verdicts(rows) or ["Trop court pour conclure : jugement à 12, 24 et 36 mois (essai-papier/MATCH.md)."]
    return lines


# --------------------------------------------------------------------------- #
# Ligne de commande
# --------------------------------------------------------------------------- #

def _probability(text: str) -> float:
    value = float(text.replace(",", "."))
    if not 0 <= value <= 1:
        raise argparse.ArgumentTypeError("une probabilité va de 0 à 1")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m tradebot.match", description=__doc__.split("\n")[0])
    parser.add_argument("--essai", default=str(ROOT / "essai-papier" / "essai.yaml"), help="configuration de l'essai")
    parser.add_argument("--dossier", default=str(ROOT / "essai-papier" / "match"), help="dossier des comptes du match")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("jour", help="règles mécaniques et fiche du jour")
    sub.add_parser("bilan", help="comptes, note de l'IA et jugement")
    a = sub.add_parser("avis", help="choix de l'IA d'après la fiche seule, AVANT de lire les nouvelles")
    d = sub.add_parser("decider", help="choix de l'IA après les nouvelles ; applique les deux choix")
    for c in SYMBOLS:
        for command in (a, d):
            command.add_argument(f"--{c}", type=int, choices=STEPS, required=True, help=f"part de {c.upper()}, en %%")
        d.add_argument(f"--proba-{c}", type=_probability, required=True,
                       help=f"probabilité que {c.upper()} clôture plus haut demain (0 à 1)")
    d.add_argument("--raison", required=True, help="une ou deux phrases")
    d.add_argument("--source", action="append", default=[], help="adresse d'une page lue (à répéter)")
    return parser


def main(argv: list[str] | None = None, exchange=None, now: datetime | None = None) -> int:
    args = build_parser().parse_args(argv)
    now = now or datetime.now(timezone.utc)
    book = Book(Path(args.dossier))
    try:
        if args.command == "bilan":
            print("\n".join(report_lines(book)))
            return 0
        cfg = load_portfolio(args.essai)
        if cfg.mode != "paper":
            raise MatchError("Le match n'existe qu'en argent fictif : la configuration doit être en « mode: paper ».")
        exchange = exchange if exchange is not None else connect(cfg.bots[0])
        book.dir.mkdir(parents=True, exist_ok=True)
        with file_lock(book.dir / "match.lock", str(book.dir)):
            if args.command == "jour":
                lines = play_day(book, cfg, exchange, now)
            elif args.command == "avis":
                lines = blind_choice(book, exchange, now, {c: getattr(args, c) for c in SYMBOLS})
            else:
                lines = decide(book, cfg, exchange, now, {
                    **{c: getattr(args, c) for c in SYMBOLS},
                    "proba_hausse": {c: getattr(args, f"proba_{c}") for c in SYMBOLS},
                    "raison": " ".join(args.raison.split())[:300], "sources": args.source})
        print("\n".join(lines))
        return 0
    except Exception as exc:  # une ligne claire : le passage quotidien la montre telle quelle
        print(f"Erreur du match : {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
