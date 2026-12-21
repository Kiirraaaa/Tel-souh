"""Portefeuille de bots : plusieurs cryptos sur un même compte, une seule commande.

Chaque bot est le bot habituel (`Trader`) : sa crypto, sa part du capital, son
dossier d'état, son journal, son stop chez la plateforme. Le portefeuille les
fait tourner l'un après l'autre et résume le tout.

Règles propres au portefeuille :

* une crypto = un bot. Deux bots sur la même crypto se partageraient le même
  solde et se gêneraient (stops, contrôle du compte) ;
* une seule connexion à la plateforme, et des bots appelés l'un après
  l'autre : une même clé API utilisée en parallèle provoque des refus
  (« nonce » désordonné chez Kraken) ;
* la panne d'un bot n'empêche pas les autres de tourner. Chaque bot garde ses
  propres sécurités (ordre en suspens, stop, coupe-circuit) et ne dépense que
  sa part : un ordre incertain chez l'un ne touche pas le solde des autres ;
* en réel, un nouveau bot ne démarre que si le compte a assez de liquidités
  disponibles pour sa part, en plus de celles des bots déjà lancés.
"""

from __future__ import annotations

import csv
import json
import logging
import time
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import yaml

from .backtest import Costs
from .broker import OrderUncertain, build_broker, connect, stop_support
from .config import Config, ExchangeConfig, NotifyConfig, StrategyConfig, _section
from .live import Trader, seconds_until_next_close
from .notify import Notifier
from .risk import RiskLimits
from .state import StateStore, file_lock

log = logging.getLogger("tradebot")

TOP_KEYS = {"mode", "exchange", "notify", "state_dir", "candle_delay_seconds", "defaults", "bots"}
BOT_KEYS = {"symbol", "capital", "strategy", "risk", "costs"}
DEFAULT_KEYS = {"strategy", "risk", "costs"}
# Après une erreur, nouvel essai au bout de 5 minutes (pas à la bougie suivante).
RETRY_SECONDS = 300


# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #

@dataclass
class PortfolioConfig:
    path: Path
    mode: str
    exchange: ExchangeConfig
    notify: NotifyConfig
    state_dir: Path
    candle_delay_seconds: int
    bots: list[Config]

    @property
    def quote(self) -> str:
        return self.bots[0].quote

    @property
    def timeframe(self) -> str:
        return self.exchange.timeframe

    @property
    def total_capital(self) -> float:
        return sum(b.capital for b in self.bots)


def bot_dirname(symbol: str) -> str:
    """Nom du dossier d'état d'un bot : « BTC/CAD » -> « btc-cad »."""
    return "".join(ch if ch.isalnum() else "-" for ch in symbol).strip("-").lower()


def _mapping(value: Any, name: str) -> dict[str, Any]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ValueError(f"« {name} » doit être une liste de réglages clé: valeur")
    return value


def _unknown(data: dict[str, Any], allowed: set[str], where: str) -> None:
    unknown = set(data) - allowed
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans {where} : {sorted(unknown)}")


def load_portfolio(path: str | Path) -> PortfolioConfig:
    path = Path(path)
    raw = _mapping(yaml.safe_load(path.read_text(encoding="utf-8")), "portefeuille")
    _unknown(raw, TOP_KEYS, "le portefeuille")
    mode = raw.get("mode", "paper")
    if mode not in ("paper", "live"):
        raise ValueError("mode doit valoir « paper » ou « live »")
    ex_raw = _mapping(raw.get("exchange"), "exchange")
    if "symbol" in ex_raw:
        raise ValueError("exchange.symbol : chaque bot indique sa propre paire (bots[].symbol)")
    exchange = _section(ExchangeConfig, ex_raw, "exchange")
    notify = _section(NotifyConfig, _mapping(raw.get("notify"), "notify"), "notify")
    state_dir = Path(str(raw.get("state_dir", "state-portefeuille")))
    if not state_dir.is_absolute():
        # Relatif au fichier, pas au dossier d'où l'on lance la commande (cron).
        state_dir = path.resolve().parent / state_dir
    delay = int(raw.get("candle_delay_seconds", 60))
    defaults = _mapping(raw.get("defaults"), "defaults")
    _unknown(defaults, DEFAULT_KEYS, "« defaults »")

    entries = raw.get("bots") or []
    if not isinstance(entries, list) or not entries:
        raise ValueError("Aucun bot dans le portefeuille (liste « bots »)")
    bots: list[Config] = []
    for i, b in enumerate(entries, start=1):
        b = _mapping(b, f"bot n°{i}")
        _unknown(b, BOT_KEYS, f"le bot n°{i}")
        if "symbol" not in b or "capital" not in b:
            raise ValueError(f"Bot n°{i} : « symbol » et « capital » sont obligatoires")
        symbol = str(b["symbol"])
        where = f"bot {symbol}"
        # La stratégie d'un bot remplace celle par défaut ; risque et coûts
        # complètent les réglages par défaut.
        strategy = b.get("strategy") if b.get("strategy") is not None else defaults.get("strategy")
        risk = {**_mapping(defaults.get("risk"), "defaults.risk"), **_mapping(b.get("risk"), f"{where} risk")}
        costs = {**_mapping(defaults.get("costs"), "defaults.costs"), **_mapping(b.get("costs"), f"{where} costs")}
        cfg = Config(
            mode=mode,
            capital=float(b["capital"]),
            exchange=replace(exchange, symbol=symbol),
            strategy=_section(StrategyConfig, _mapping(strategy, f"{where} strategy"), f"{where} strategy"),
            risk=_section(RiskLimits, risk, f"{where} risk"),
            costs=_section(Costs, costs, f"{where} costs"),
            # Pas de message par bot à chaque bougie : le portefeuille envoie un résumé.
            notify=NotifyConfig(telegram=notify.telegram, heartbeat=False),
            state_dir=str(state_dir / bot_dirname(symbol)),
            candle_delay_seconds=delay,
        )
        try:
            cfg.validate()
        except ValueError as exc:
            raise ValueError(f"Bot {symbol} : {exc}") from None
        bots.append(cfg)

    bases = [b.base for b in bots]
    dupes = sorted({x for x in bases if bases.count(x) > 1})
    if dupes:
        raise ValueError(f"Une crypto = un bot : {', '.join(dupes)} apparaît plusieurs fois")
    quotes = sorted({b.quote for b in bots})
    if len(quotes) > 1:
        raise ValueError(f"Tous les bots doivent utiliser la même devise de cotation (trouvé : {', '.join(quotes)})")
    if quotes[0] in bases:
        raise ValueError(f"{quotes[0]} sert de devise de cotation : il ne peut pas être aussi traité par un bot")
    return PortfolioConfig(path, mode, exchange, notify, state_dir, delay, bots)


# --------------------------------------------------------------------------- #
# Exécution
# --------------------------------------------------------------------------- #

@dataclass
class BotOutcome:
    symbol: str
    action: str = "aucune"
    candle: str | None = None
    equity: float | None = None
    error: str | None = None
    messages: list[str] = field(default_factory=list)

    @property
    def new_candle(self) -> bool:
        return self.error is None and self.action not in ("déjà traitée", "non lancé")


@dataclass
class PortfolioReport:
    outcomes: list[BotOutcome]

    @property
    def total_equity(self) -> float | None:
        values = [o.equity for o in self.outcomes]
        return None if any(v is None for v in values) else sum(values)

    @property
    def errors(self) -> list[BotOutcome]:
        return [o for o in self.outcomes if o.error]

    @property
    def new_candle(self) -> bool:
        return any(o.new_candle for o in self.outcomes)


class Portfolio:
    """Fait tourner les bots d'un portefeuille l'un après l'autre."""

    def __init__(self, cfg: PortfolioConfig, traders: list[Trader], notifier: Notifier | None = None) -> None:
        self.cfg = cfg
        self.traders = traders
        self.notifier = notifier or Notifier()
        self.dir = Path(cfg.state_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.passages_path = self.dir / "passages.csv"
        self.errors_path = self.dir / "erreurs.json"

    @property
    def tag(self) -> str:
        return f"[{self.cfg.mode}] Portefeuille"

    @contextmanager
    def lock(self) -> Iterator[None]:
        with file_lock(self.dir / "portefeuille.lock", f"le portefeuille {self.dir}"):
            yield

    def check_new_capital(self) -> None:
        """En réel : les bots qui démarrent ont-ils de quoi le faire sur le compte ?"""
        if self.cfg.mode != "live":
            return
        new = [t for t in self.traders if not t.store.exists()]
        if not new:
            return
        reserved = sum(t.store.load().cash for t in self.traders if t.store.exists())
        needed = reserved + sum(t.cfg.capital for t in new)
        free = new[0].broker.free_quote() or 0.0
        if free + 1e-9 < needed:
            names = ", ".join(t.cfg.exchange.symbol for t in new)
            raise RuntimeError(
                f"Liquidités insuffisantes pour démarrer {names} : {needed:,.2f} {self.cfg.quote} nécessaires "
                f"(parts des nouveaux bots + liquidités des bots déjà lancés), {free:,.2f} disponibles"
            )

    def run_once(self, now: datetime | None = None) -> PortfolioReport:
        now = now or datetime.now(timezone.utc)
        outcomes: list[BotOutcome] = []
        with self.lock():
            self.check_new_capital()
            for trader in self.traders:
                out = BotOutcome(trader.cfg.exchange.symbol)
                outcomes.append(out)
                try:
                    rep = trader.run_cycle(now)
                    out.action, out.candle, out.equity, out.messages = rep.action, rep.candle, rep.equity, rep.messages
                except OrderUncertain as exc:  # déjà signalé par le bot ; ses sécurités restent actives
                    out.action, out.error = "ordre en suspens", str(exc)
                except Exception as exc:  # un bot en panne n'arrête pas les autres
                    out.action, out.error = "erreur", f"{type(exc).__name__}: {exc}"
                    log.exception("%s : erreur pendant le cycle", out.symbol)
                if out.equity is None:
                    try:
                        out.equity = trader.last_equity()
                    except Exception:  # état illisible : le résumé l'indiquera par un tiret
                        out.equity = None
        report = PortfolioReport(outcomes)
        self._log(report, now)
        self._notify(report)
        return report

    def _log(self, report: PortfolioReport, now: datetime) -> None:
        """Une ligne par bot à chaque nouvelle bougie ou erreur (pas à chaque passage de cron)."""
        rows = [o for o in report.outcomes if o.new_candle or o.error]
        if not rows:
            return
        new = not self.passages_path.exists()
        with self.passages_path.open("a", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            if new:
                w.writerow(["time", "symbol", "candle", "action", "equity", "error"])
            for o in rows:
                w.writerow([now.isoformat(timespec="seconds"), o.symbol, o.candle or "", o.action,
                            "" if o.equity is None else f"{o.equity:.2f}", o.error or ""])

    def _notify(self, report: PortfolioReport) -> None:
        # Erreurs : signalées une fois, puis le retour à la normale (cron
        # relance le portefeuille toutes les 15 minutes : pas de rafale).
        try:
            previous = json.loads(self.errors_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            previous = {}
        current = {o.symbol: o.error for o in report.outcomes if o.error}
        for symbol, error in current.items():
            if previous.get(symbol) != error and not error.startswith("ordre"):
                self.notifier.send(f"{self.tag} {symbol} : erreur pendant le cycle : {error}", logging.ERROR)
        for symbol in previous:
            if symbol not in current:
                self.notifier.send(f"{self.tag} {symbol} : cycle rétabli")
        try:
            self.errors_path.write_text(json.dumps(current, ensure_ascii=False), encoding="utf-8")
        except OSError as exc:
            log.warning("Écriture de %s impossible : %s", self.errors_path, exc)
        trading = any(o.action not in ("aucune", "déjà traitée", "non lancé") and not o.error
                      for o in report.outcomes)
        if report.new_candle and (self.cfg.notify.heartbeat or trading):
            self.notifier.send(summary_text(self.cfg, report))

    def run_scheduled(self, now: datetime | None = None) -> PortfolioReport | None:
        """Un passage lancé par le planificateur (cron, systemd, launchd...).

        Une erreur qui empêche tout le passage (verrou pris, liquidités
        insuffisantes...) n'est signalée qu'une fois, pas tous les quarts
        d'heure, puis le retour à la normale. None : passage en échec."""
        marker = self.dir / "erreur-passage.txt"
        try:
            report = self.run_once(now)
        except Exception as exc:
            log.exception("Passage du portefeuille en échec")
            text = f"{type(exc).__name__}: {exc}"
            try:
                previous = marker.read_text(encoding="utf-8")
            except OSError:
                previous = ""
            if text != previous:
                self.notifier.send(f"{self.tag} Passage en échec : {exc}", logging.ERROR)
                try:
                    marker.write_text(text, encoding="utf-8")
                except OSError as err:
                    log.warning("Écriture de %s impossible : %s", marker, err)
            return None
        if marker.exists():
            marker.unlink(missing_ok=True)
            self.notifier.send(f"{self.tag} Passage rétabli")
        return report

    def run_forever(self) -> None:
        self.notifier.send(f"{self.tag} Démarrage : {len(self.traders)} bots ({self.cfg.timeframe})")
        failing = False
        while True:
            retry = False
            try:
                report = self.run_once()
                retry = bool(report.errors)
                log.info(summary_text(self.cfg, report))
                if failing:
                    self.notifier.send(f"{self.tag} Passage rétabli")
                failing = False
            except Exception as exc:  # verrou pris, liquidités insuffisantes...
                retry = True
                log.exception("Erreur pendant le passage du portefeuille")
                if not failing:
                    self.notifier.send(f"{self.tag} Erreur : {exc} (nouvel essai dans "
                                       f"{RETRY_SECONDS // 60} min)", logging.ERROR)
                failing = True
            wait = seconds_until_next_close(self.cfg.timeframe, datetime.now(timezone.utc),
                                            self.cfg.candle_delay_seconds)
            if retry:
                wait = min(wait, RETRY_SECONDS)
            log.info("Prochain passage dans %.0f s", wait)
            time.sleep(max(0.0, wait))


def build_portfolio(cfg: PortfolioConfig, exchange=None, notifier: Notifier | None = None) -> Portfolio:
    """Les bots du portefeuille, sur une seule connexion à la plateforme."""
    notifier = notifier or Notifier(cfg.notify.telegram)
    exchange = exchange if exchange is not None else connect(cfg.bots[0])
    traders = [Trader(b, build_broker(b, exchange), b.build_strategy(), StateStore(b.state_dir), notifier)
               for b in cfg.bots]
    return Portfolio(cfg, traders, notifier)


# --------------------------------------------------------------------------- #
# Résumés
# --------------------------------------------------------------------------- #

def _money(v: float | None) -> str:
    return "—" if v is None else f"{v:,.2f}"


def summary_text(cfg: PortfolioConfig, report: PortfolioReport) -> str:
    lines = [f"[{cfg.mode}] Portefeuille de {len(report.outcomes)} bots"]
    for o in report.outcomes:
        extra = f" — {o.error}" if o.error else ""
        lines.append(f"• {o.symbol} : {o.action}, capital {_money(o.equity)} {cfg.quote}{extra}")
    total = report.total_equity
    if total is not None:
        lines.append(f"Total : {total:,.2f} {cfg.quote} (départ {cfg.total_capital:,.2f}, "
                     f"{total / cfg.total_capital - 1:+.2%})")
    return "\n".join(lines)


def status_lines(cfg: PortfolioConfig) -> list[str]:
    """État de chaque bot, lu dans son dossier (aucun accès à la plateforme)."""
    lines = [f"Portefeuille [{cfg.mode}] : {len(cfg.bots)} bots, état dans {cfg.state_dir}"]
    total, complete = 0.0, True
    for b in cfg.bots:
        store = StateStore(b.state_dir)
        if not store.exists():
            lines.append(f"• {b.exchange.symbol} : pas encore démarré (part {b.capital:,.2f} {b.quote})")
            total += b.capital
            continue
        s = store.load()
        equity = s.equity(s.last_price) if s.last_price is not None else (s.cash if s.qty == 0 else None)
        if equity is None:
            complete = False
        else:
            total += equity
        line = (f"• {b.exchange.symbol} ({b.strategy.name}) : capital {_money(equity)} {b.quote}, "
                f"{s.qty:.8f} {b.base}, liquidités {s.cash:,.2f}, dernière bougie {s.last_candle or '—'}")
        if s.stop_order_price or s.stop_price:
            where = "chez la plateforme" if s.stop_order_id not in (None, "papier") else "vérifié à chaque bougie"
            line += f", stop {s.stop_order_price or s.stop_price:,.2f} ({where})"
        if s.pending:
            line += f", ORDRE EN SUSPENS ({s.pending.get('side')})"
        if s.halted:
            line += f", ARRÊTÉ : {s.halt_reason}"
        lines.append(line)
    if complete:
        lines.append(f"Total : {total:,.2f} {cfg.quote} (départ {cfg.total_capital:,.2f}, "
                     f"{total / cfg.total_capital - 1:+.2%})")
    return lines


def check_lines(cfg: PortfolioConfig, exchange, now: datetime | None = None) -> tuple[bool, list[str]]:
    """Vérifications avant de lancer le portefeuille : paires, historique, états déjà
    enregistrés, stops et, en réel, droits de la clé API et liquidités. Mêmes
    contrôles que « check » pour un bot seul (module checks)."""
    from .checks import (capital_note, closed_candles, history_error, order_rights_error, saved_state,
                         state_mismatch, unsynced_error)

    ok, lines = True, []
    exchange.load_markets()
    ok_stops, note = stop_support(exchange, cfg.exchange.exchange_stops)
    lines.append(f"Plateforme {cfg.exchange.id} : stops chez la plateforme {'oui' if ok_stops else 'non'} ({note})")
    states: dict[str, Any] = {}  # bots déjà lancés, avec un état conforme à la configuration
    for b in cfg.bots:
        symbol = b.exchange.symbol
        try:
            state = saved_state(b.state_dir)
            problem = state_mismatch(state, b) if state is not None else None
        except Exception as exc:  # état illisible, dossier d'une simulation...
            state, problem = None, f"état illisible dans {b.state_dir} : {exc}"
        if state is not None and problem is None:
            states[symbol] = state
        market = exchange.markets.get(symbol)
        if not market:
            ok = False
            lines.append(f"✗ {symbol} : paire inconnue sur {cfg.exchange.id}")
            continue
        if market.get("spot") is False:
            ok = False
            lines.append(f"✗ {symbol} : ce n'est pas un marché au comptant")
            continue
        if problem:
            ok = False
            lines.append(f"✗ {symbol} : {problem}")
            continue
        strategy = b.build_strategy()
        try:
            problem = history_error(closed_candles(exchange, symbol, b.exchange.timeframe, strategy, now), strategy)
        except Exception as exc:
            problem = f"bougies illisibles ({type(exc).__name__}: {exc})"
        if problem:
            ok = False
            lines.append(f"✗ {symbol} : {problem}")
            continue
        limits = market.get("limits") or {}
        min_cost = float((limits.get("cost") or {}).get("min") or 0.0)
        floor = max(min_cost, b.risk.min_order_value)
        warn = ""
        if b.capital < 3 * floor:
            warn = f" — part faible : un ordre minimal vaut {floor:,.2f} {b.quote}"
        lines.append(f"✓ {symbol} : stratégie {b.strategy.name}, part {b.capital:,.2f} {b.quote}{warn}")
        changed = capital_note(state, b) if state is not None else None
        if changed:
            lines.append(f"⚠ {symbol} : {changed}")
    if cfg.mode == "live":
        # Droits de la clé : une seule réponse pour tout le compte, lue sur
        # la première paire connue (chaque lecture d'ordres coûte quelques
        # secondes de la limite de requêtes de Kraken).
        known = [b.exchange.symbol for b in cfg.bots if b.exchange.symbol in exchange.markets]
        if known:
            problem = order_rights_error(exchange, known[0])
            lines.append(f"✗ Lecture des ordres : {problem}" if problem else "✓ Lecture des ordres : autorisée")
        else:
            problem = "aucune paire connue"
            lines.append("✗ Lecture des ordres : non vérifiée (aucune paire connue sur la plateforme)")
        ok = ok and problem is None
        # Stop exécuté ou ordre en suspens depuis le dernier passage : le
        # compte a déjà bougé, pas encore le grand livre du bot. Les
        # liquidités ci-dessous seraient fausses (un nouveau bot prendrait
        # l'argent d'un autre) : un passage doit d'abord tout enregistrer.
        unsynced = False
        for symbol, state in states.items():
            if symbol not in exchange.markets:
                continue  # paire inconnue, déjà signalée : un passage n'y changerait rien
            problem = unsynced_error(exchange, state, symbol)
            if problem:
                ok, unsynced = False, True
                lines.append(f"✗ {symbol} : {problem}. Lancez d'abord un passage (portfolio run --once) avant "
                             "d'ajouter un bot : les liquidités ci-dessous n'en tiennent pas compte.")
        free = float((exchange.fetch_balance().get("free") or {}).get(cfg.quote) or 0.0)
        # Bots lancés : leurs liquidités ; les autres (état d'un autre mode à
        # remplacer compris) : leur part.
        needed = sum(states[b.exchange.symbol].cash if b.exchange.symbol in states else b.capital
                     for b in cfg.bots)
        mark = "✓" if free + 1e-9 >= needed and not unsynced else "✗"
        ok = ok and mark == "✓"
        lines.append(f"{mark} Liquidités : {free:,.2f} {cfg.quote} disponibles, {needed:,.2f} nécessaires"
                     + (" (à revérifier après un passage)" if unsynced else ""))
    return ok, lines
