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
* en réel, les bots déjà lancés passent d'abord : leurs stops exécutés et
  leurs ordres en suspens sont enregistrés avant qu'un nouveau bot prenne sa
  part. Chaque nouveau bot démarre ensuite, s'il trouve sa part entière parmi
  les liquidités qui n'appartiennent à aucun autre bot ; sinon il attend
  (« non lancé »), sans bloquer les autres.
"""

from __future__ import annotations

import csv
import json
import logging
import shlex
import time
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import yaml

from .backtest import Costs
from .broker import OrderUncertain, build_broker, connect, stop_support, with_retry
from .checks import capital_note
from .config import Config, ExchangeConfig, NotifyConfig, StrategyConfig, _section
from .live import Trader, seconds_until_next_close
from . import formats as fmt
from .notify import Notifier, notify_once
from .risk import RiskLimits
from .state import BotState, StateStore, file_lock
from .summary import MAX_EVENTS, BotView, bot_block, fit, note_lines

log = logging.getLogger("tradebot")

TOP_KEYS = {"mode", "exchange", "notify", "state_dir", "candle_delay_seconds", "defaults", "bots"}
BOT_KEYS = {"symbol", "capital", "strategy", "risk", "costs"}
DEFAULT_KEYS = {"strategy", "risk", "costs"}
# Après une erreur, nouvel essai au bout de 5 minutes (pas à la bougie suivante).
RETRY_SECONDS = 300
# Témoin d'un passage impossible déjà signalé (voir notify_once).
PASS_MARKER = "erreur-passage.txt"
# Nouveau bot qui attend ses liquidités (réel).
NOT_STARTED = "non lancé"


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
    # Erreur déjà signalée par le bot lui-même (ordre incertain) : le
    # portefeuille ne la renvoie pas.
    notified: bool = False
    # Du nouveau pour ce bot (voir CycleReport.news).
    news: bool = False
    # Raison pour laquelle un nouveau bot n'est pas lancé (même texte d'un
    # passage à l'autre : signalée une fois).
    note: str | None = None
    # Pour le résumé : prochaine condition de la stratégie, ordres et stops
    # exécutés pendant ce passage (voir CycleReport).
    outlook: str | None = None
    events: list[str] = field(default_factory=list)

    @property
    def new_candle(self) -> bool:
        """Nouvelle bougie traitée ou événement (stop exécuté, ordre retrouvé) :
        une ligne dans passages.csv, et un résumé s'il s'est passé quelque
        chose (ordre, stop, arrêt). Un bot arrêté qui revoit la même bougie
        n'a rien de nouveau."""
        return self.news and self.error is None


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
    def waiting(self) -> list[BotOutcome]:
        """Nouveaux bots qui n'ont pas pu démarrer (réel)."""
        return [o for o in self.outcomes if o.action == NOT_STARTED]

    @property
    def new_candle(self) -> bool:
        return any(o.new_candle for o in self.outcomes)


class Portfolio:
    """Fait tourner les bots d'un portefeuille l'un après l'autre."""

    def __init__(self, cfg: PortfolioConfig, traders: list[Trader], notifier: Notifier | None = None,
                 unavailable: dict[str, str] | None = None) -> None:
        self.cfg = cfg
        self.traders = traders
        # Bots impossibles à préparer (marché introuvable...) : symbole -> erreur.
        self.unavailable = unavailable or {}
        self.notifier = notifier or Notifier()
        self.dir = Path(cfg.state_dir)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.passages_path = self.dir / "passages.csv"
        self.errors_path = self.dir / "erreurs.json"
        self.marker = self.dir / PASS_MARKER

    @property
    def tag(self) -> str:
        return f"[{self.cfg.mode}] Portefeuille"

    @contextmanager
    def lock(self) -> Iterator[None]:
        with file_lock(self.dir / "portefeuille.lock", f"le portefeuille {self.dir}"):
            yield

    def _start_refused(self, trader: Trader, outcomes: dict[str, BotOutcome]) -> tuple[str, str] | None:
        """En réel, un nouveau bot démarre-t-il ? Il lui faut sa part entière
        parmi les liquidités libres du compte qui n'appartiennent à aucun bot
        déjà lancé, et des grands livres sûrs : aucun ordre en suspens, aucun
        bot lancé en erreur à ce passage alors qu'il détient une position ou
        un stop (un stop exécuté pourrait ne pas y être enregistré ; un bot
        en erreur qui n'a que des liquidités ne bloque personne). None : il
        démarre ; sinon (raison, détail).

        Les liquidités sont vérifiées avant les doutes : un bot qui attend un
        dépôt garde la même raison quand un autre bot a une erreur passagère
        (sinon chaque panne de l'autre le ferait signaler à nouveau)."""
        reserved, doubt = 0.0, None
        for b in self.cfg.bots:
            symbol = b.exchange.symbol
            if symbol == trader.cfg.exchange.symbol:
                continue
            try:
                state = _ledger(b)
            except Exception:
                return f"état de {symbol} illisible : liquidités du compte incertaines", ""
            if state is None:
                continue
            if doubt is None and state.pending:
                doubt = f"ordre en suspens chez {symbol} : liquidités du compte incertaines"
            elif (doubt is None and outcomes[symbol].error
                  and (state.qty > 0 or state.stop_order_id or state.stop_client_id)):
                doubt = f"{symbol} en erreur : ses liquidités ne sont peut-être pas à jour"
            reserved += state.cash
        try:
            free = trader.broker.free_quote() or 0.0
        except Exception:
            if doubt:  # plateforme injoignable : les bots lancés sont sans doute en erreur aussi
                return doubt, ""
            raise
        capital, quote = trader.cfg.capital, self.cfg.quote
        if free - reserved + 1e-9 < capital:
            return (f"liquidités insuffisantes pour sa part de {capital:,.2f} {quote}",
                    f"{max(free - reserved, 0.0):,.2f} {quote} libres sur le compte, hors des liquidités des bots lancés")
        return (doubt, "") if doubt else None

    def run_once(self, now: datetime | None = None) -> PortfolioReport:
        now = now or datetime.now(timezone.utc)
        traders = {t.cfg.exchange.symbol: t for t in self.traders}
        outcomes = {b.exchange.symbol: BotOutcome(b.exchange.symbol) for b in self.cfg.bots}
        with self.lock():
            new: list[Trader] = []
            for b in self.cfg.bots:
                out = outcomes[b.exchange.symbol]
                trader = traders.get(out.symbol)
                if trader is None:
                    # Même texte à chaque passage : l'erreur n'est signalée qu'une fois.
                    out.action, out.error = "erreur", self.unavailable.get(out.symbol, "bot non préparé")
                    out.equity = _equity(_saved_state(b))
                elif self.cfg.mode == "live" and not trader.store.exists():
                    new.append(trader)  # après les bots lancés, dont les grands livres seront à jour
                else:
                    self._run_bot(trader, out, now)
            for trader in new:  # un à un : chacun réduit les liquidités libres du suivant
                self._run_bot(trader, outcomes[trader.cfg.exchange.symbol], now, outcomes)
        report = PortfolioReport(list(outcomes.values()))
        self._log(report, now)
        self._notify(report)
        return report

    def _run_bot(self, trader: Trader, out: BotOutcome, now: datetime,
                 outcomes: dict[str, BotOutcome] | None = None) -> None:
        """Un bot ; `outcomes` : nouveau bot, qui ne démarre que si _start_refused le permet."""
        try:
            refused = self._start_refused(trader, outcomes) if outcomes is not None else None
            if refused:
                out.action, out.note = NOT_STARTED, refused[0]
                out.messages = [refused[1]] if refused[1] else []
                log.warning("%s non lancé : %s%s", out.symbol, refused[0], f" ({refused[1]})" if refused[1] else "")
                return
            rep = trader.run_cycle(now)
            out.action, out.candle, out.equity, out.messages = rep.action, rep.candle, rep.equity, rep.messages
            out.news, out.outlook, out.events = rep.news, rep.outlook, rep.events
        except OrderUncertain as exc:  # déjà signalé par le bot ; ses sécurités restent actives
            out.action, out.error, out.notified = "ordre en suspens", str(exc), True
        except Exception as exc:  # un bot en panne n'arrête pas les autres
            out.action, out.error = "erreur", f"{type(exc).__name__}: {exc}"
            log.exception("%s : erreur pendant le cycle", out.symbol)
        if out.equity is None:
            try:
                out.equity = trader.last_equity()
            except Exception:  # état illisible : le résumé l'indiquera par un tiret
                out.equity = None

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
        # Erreurs et bots non lancés : signalés une fois, puis le retour à la
        # normale (cron relance le portefeuille toutes les 15 minutes : pas de rafale).
        previous = last_problems(self.cfg)
        current = {o.symbol: o.error if o.error else f"{NOT_STARTED} : {o.note}"
                   for o in report.outcomes if o.error or o.action == NOT_STARTED}
        for o in report.outcomes:
            if o.symbol not in current or previous.get(o.symbol) == current[o.symbol] or o.notified:
                continue
            if o.error:
                self.notifier.send(f"{self.tag} {o.symbol} : erreur pendant le cycle : {o.error}", logging.ERROR)
            else:
                detail = "".join(f" ({m})" for m in o.messages)
                self.notifier.send(f"{self.tag} {o.symbol} {current[o.symbol]}{detail}", logging.WARNING)
        for symbol, text in previous.items():
            # Un bot qui finit par démarrer l'annonce lui-même (« Bot initialisé... »).
            if symbol not in current and not text.startswith(NOT_STARTED):
                self.notifier.send(f"{self.tag} {symbol} : cycle rétabli")
        try:
            self.errors_path.write_text(json.dumps(current, ensure_ascii=False), encoding="utf-8")
        except OSError as exc:
            log.warning("Écriture de %s impossible : %s", self.errors_path, exc)
        trading = any(o.new_candle and o.action not in ("aucune", "déjà traitée") for o in report.outcomes)
        if report.new_candle and (self.cfg.notify.heartbeat or trading):
            self.notifier.send(summary_text(self.cfg, report))

    def run_scheduled(self, now: datetime | None = None) -> PortfolioReport | None:
        """Un passage lancé par le planificateur (cron, systemd, launchd...).

        Une erreur qui empêche tout le passage (passage précédent pas encore
        fini...) n'est signalée qu'une fois, pas tous les quarts d'heure,
        puis le retour à la normale. None : passage en échec."""
        try:
            report = self.run_once(now)
        except Exception as exc:
            log.exception("Passage du portefeuille en échec")
            pass_failed(self.cfg, self.notifier, exc)
            return None
        notify_once(self.notifier, self.marker, None, recovered=f"{self.tag} Passage rétabli")
        return report

    def run_forever(self) -> None:
        # Échec au démarrage déjà signalé (service relancé) : le message de
        # démarrage tient lieu de rétablissement.
        self.marker.unlink(missing_ok=True)
        self.notifier.send(f"{self.tag} Démarrage : {len(self.cfg.bots)} bots ({self.cfg.timeframe})")
        failing = False
        while True:
            retry = False
            try:
                report = self.run_once()
                retry = bool(report.errors or report.waiting)  # un dépôt est vu dans les 5 minutes
                log.info(summary_text(self.cfg, report))
                if failing:
                    self.notifier.send(f"{self.tag} Passage rétabli")
                failing = False
            except Exception as exc:  # verrou pris...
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


def pass_failed(cfg: PortfolioConfig, notifier: Notifier, exc: BaseException) -> None:
    """Aucun bot n'a pu tourner (démarrage impossible, verrou pris...) :
    signalé une fois tant que l'erreur ne change pas, puis « Passage rétabli »
    au premier passage réussi (Portfolio.run_scheduled)."""
    notify_once(notifier, Path(cfg.state_dir) / PASS_MARKER, f"{type(exc).__name__}: {exc}",
                f"[{cfg.mode}] Portefeuille Passage en échec : {exc}")


def last_problems(cfg: PortfolioConfig) -> dict[str, str]:
    """Erreurs et bots non lancés au dernier passage (erreurs.json), par bot."""
    try:
        data = json.loads((Path(cfg.state_dir) / "erreurs.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}


def build_portfolio(cfg: PortfolioConfig, exchange=None, notifier: Notifier | None = None) -> Portfolio:
    """Les bots du portefeuille, sur une seule connexion à la plateforme.

    Clés manquantes ou plateforme injoignable : rien ne peut tourner, l'erreur
    remonte. Un bot impossible à préparer (paire retirée ou renommée par la
    plateforme, faute de frappe) est mis de côté : les autres tournent, et
    son erreur figure dans chaque passage."""
    notifier = notifier or Notifier(cfg.notify.telegram)
    exchange = exchange if exchange is not None else connect(cfg.bots[0])
    if cfg.mode == "live":
        with_retry(exchange.load_markets, "chargement des marchés")
    traders, unavailable = [], {}
    for b in cfg.bots:
        try:
            trader = Trader(b, build_broker(b, exchange), b.build_strategy(), StateStore(b.state_dir), notifier)
            trader.send_summaries = False  # le résumé du portefeuille reprend celui de chaque bot
            traders.append(trader)
        except Exception as exc:
            log.exception("%s : bot impossible à préparer", b.exchange.symbol)
            unavailable[b.exchange.symbol] = f"{type(exc).__name__}: {exc}"
    return Portfolio(cfg, traders, notifier, unavailable)


# --------------------------------------------------------------------------- #
# Résumés
# --------------------------------------------------------------------------- #

def _money(v: float | None) -> str:
    return "—" if v is None else f"{v:,.2f}"


def _ledger(b: Config) -> BotState | None:
    """État enregistré d'un bot (None : pas encore démarré)."""
    store = StateStore(b.state_dir)
    return store.load() if store.exists() else None


def _saved_state(b: Config) -> BotState | None:
    """Comme _ledger, mais None aussi pour un état illisible."""
    try:
        return _ledger(b)
    except Exception:
        return None


def start_capital(b: Config, state: BotState | None) -> float:
    """Part de départ d'un bot : celle enregistrée à son démarrage (le bot ne
    lit `capital` qu'à ce moment-là : une part modifiée ensuite dans
    portefeuille.yaml est ignorée), sinon celle de la configuration."""
    return state.initial_capital if state is not None and state.initial_capital > 0 else b.capital


def start_capitals(cfg: PortfolioConfig) -> dict[str, float]:
    """Part de départ de chaque bot (voir start_capital)."""
    return {b.exchange.symbol: start_capital(b, _saved_state(b)) for b in cfg.bots}


def _total_line(cfg: PortfolioConfig, total: float, start: float) -> str:
    return f"Total : {total:,.2f} {cfg.quote} (départ {start:,.2f}, {total / start - 1:+.2%})"


def _equity(s: BotState | None) -> float | None:
    """Capital à la clôture de la dernière bougie traitée (None : inconnu)."""
    if s is None:
        return None
    if s.last_price is None:
        return s.cash if s.qty == 0 else None
    return s.equity(s.last_price)


def reset_command(cfg: PortfolioConfig, symbol: str) -> str:
    return f"python -m tradebot portfolio reset-halt --config {shlex.quote(cfg.path.name)} --symbol {symbol}"


def summary_text(cfg: PortfolioConfig, report: PortfolioReport) -> str:
    """Résumé du passage pour le téléphone : le total en tête (parts de
    départ, comme status), les ordres et stops exécutés, puis deux ou trois
    lignes par bot ; « non lancé » et « erreur » marqués."""
    bots = {b.exchange.symbol: b for b in cfg.bots}
    candles = [o.candle for o in report.outcomes if o.candle]
    n = len(report.outcomes)
    head = f"[{cfg.mode}] Portefeuille de {n} bot{'s' if n > 1 else ''}"
    if candles:
        head += f" — clôture {fmt.candle(max(candles), cfg.timeframe)}"
    events = [f"{e.split(' : ', 1)[0]} {o.symbol} : {e.split(' : ', 1)[1]}" if " : " in e else f"{o.symbol} : {e}"
              for o in report.outcomes for e in o.events]
    if len(events) > MAX_EVENTS:
        events = events[:MAX_EVENTS - 1] + [f"… et {len(events) - MAX_EVENTS + 1} autres ordres (journaux trades.csv)"]
    # Un bot pas encore démarré compte pour sa part, au départ comme à l'arrivée.
    total, start, complete = 0.0, 0.0, True
    blocks: list[tuple[list[str], str]] = []
    keep: list[bool] = []  # détail gardé dans un message trop long : ordre, arrêt, erreur
    for o in report.outcomes:
        b = bots[o.symbol]
        try:
            state = _ledger(b)
        except Exception:  # état illisible
            state, complete = None, False
            blocks.append(([f"• {o.symbol} : état illisible — {o.error or b.state_dir}"],
                           f"• {o.symbol} : état illisible"))
            keep.append(True)
            continue
        keep.append(bool(o.events or o.error or note_lines(o.messages)
                         or (state is not None and (state.halted or state.pending))))
        if state is not None and o.equity is None:
            complete = False
        elif state is None:
            total, start = total + b.capital, start + b.capital
        else:
            total, start = total + o.equity, start + start_capital(b, state)
        if o.action == NOT_STARTED:
            blocks.append(([f"• {o.symbol} : {NOT_STARTED} — {o.note}"], f"• {o.symbol} : {NOT_STARTED}"))
        elif o.error:
            # Une page d'erreur HTML entière remplirait le résumé ; le texte
            # complet part dans l'alerte du bot et dans le journal.
            line = f"• {o.symbol} : {o.action} — {' '.join(o.error.split())[:300]}"
            blocks.append(([line] + ([f"  Dernier état connu : {_brief(b, state)}"] if state else []),
                           f"• {o.symbol} : {o.action}"))
        elif state is None:
            blocks.append(([f"• {o.symbol} : pas encore démarré"], f"• {o.symbol} : pas encore démarré"))
        else:
            blocks.append(bot_block(b, state, outlook=o.outlook, notes=o.messages,
                                    reset_command=reset_command(cfg, o.symbol)))
    lines = [head] + events
    if complete and start > 0:
        lines.append(f"Total : {fmt.money(total, cfg.quote)}, {fmt.money(total - start, cfg.quote, signed=True)} "
                     f"({fmt.pct(total / start - 1)}) depuis le départ ({fmt.money(start, cfg.quote)})")
    return fit(lines, blocks, more=f"python -m tradebot portfolio status --config {cfg.path.name}", keep=keep)


def _brief(b: Config, state: BotState) -> str:
    """Position et capital d'un bot en erreur, d'après son grand livre."""
    v = BotView(b, state, None)
    return f"{v.position(compact=True)} ; {v.capital(compact=True)}"


def status_lines(cfg: PortfolioConfig) -> list[str]:
    """État de chaque bot, lu dans son dossier (aucun accès à la plateforme)."""
    lines = [f"Portefeuille [{cfg.mode}] : {len(cfg.bots)} bots, état dans {cfg.state_dir}"]
    problems = last_problems(cfg)
    total, start, complete = 0.0, 0.0, True
    for b in cfg.bots:
        store = StateStore(b.state_dir)
        if not store.exists():
            why = problems.get(b.exchange.symbol)
            lines.append(f"• {b.exchange.symbol} : pas encore démarré (part {b.capital:,.2f} {b.quote})"
                         + (f" — {why}" if why else ""))
            total, start = total + b.capital, start + b.capital
            continue
        s = store.load()
        equity = _equity(s)
        start += start_capital(b, s)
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
        note = capital_note(s, b, cfg.path.name)
        if note:
            lines.append(f"  Attention : {note}.")
    if complete:
        lines.append(_total_line(cfg, total, start))
    return lines


def check_lines(cfg: PortfolioConfig, exchange, now: datetime | None = None) -> tuple[bool, list[str]]:
    """Vérifications avant de lancer le portefeuille : paires, historique, états déjà
    enregistrés, stops et, en réel, droits de la clé API et liquidités. Mêmes
    contrôles que « check » pour un bot seul (module checks)."""
    from .checks import (closed_candles, history_error, order_rights_error, saved_state,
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
        changed = capital_note(state, b, cfg.path.name) if state is not None else None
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
