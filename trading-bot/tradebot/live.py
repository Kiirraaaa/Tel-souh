"""Boucle de trading papier et réel.

Un « cycle » s'exécute juste après la clôture de chaque bougie :

1. lecture des bougies, en écartant celle qui n'est pas encore clôturée ;
2. comptabilité : le stop posé chez la plateforme a-t-il été exécuté ? un
   ordre resté sans réponse au cycle précédent (coupure, plantage) est
   recherché par son identifiant client, jamais renvoyé ;
3. contrôles : données à jour, cohérence avec le compte, coupe-circuit ;
4. décision de la stratégie, exactement comme dans le backtest. Les bougies
   manquées pendant une panne sont rejouées pour sa mémoire (changement de
   mois, plus haut atteint...) ;
5. ordre éventuel. Le stop n'est retiré que juste avant une vente ;
6. stop chez la plateforme : posé, ou déplacé si son niveau change. Il reste
   en place entre deux cycles et protège la position même si le bot s'arrête,
   plante ou perd le réseau.

Un cycle est idempotent : relancé sur la même bougie, il ne refait rien. On
peut donc le lancer par cron (`run --once`), par exemple toutes les 15 minutes.
Un bot arrêté (coupe-circuit, anomalie) ne passe plus d'ordre au marché, mais
garde son stop posé et continue d'alerter.
"""

from __future__ import annotations

import copy
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

import pandas as pd

from . import formats as fmt
from .backtest import Fill
from .broker import (FINAL_STATUSES, Broker, OrderNotFilled, OrderUncertain, StopExecuted, StopGone, StopRef,
                     is_rejection, new_client_id)
from .data import drop_incomplete
from .notify import Notifier
from .risk import cap_order, drawdown, plan_rebalance
from .state import BotState, StateStore
from .strategies.base import Context, Strategy
from .summary import bot_text, event_line, plain_reason, stop_level, worst_drawdown
from .timeframes import timeframe_ms

log = logging.getLogger("tradebot")

WEEK_MS = 604_800_000
# Le 1er janvier 1970 était un jeudi ; les bougies hebdomadaires des
# plateformes commencent le lundi à 0 h UTC, quatre jours plus tard.
WEEK_OFFSET_MS = 4 * 86_400_000
# Délai avant de conclure qu'un ordre introuvable n'a jamais été reçu.
PENDING_GRACE_S = 60


@dataclass
class CycleReport:
    candle: str | None = None
    action: str = "aucune"
    equity: float | None = None
    messages: list[str] = field(default_factory=list)
    # Du nouveau à ce passage : bougie traitée, stop exécuté, ordre en suspens
    # éclairci. Un passage sans nouveauté (bougie déjà traitée, bot arrêté)
    # n'est ni journalisé ni résumé par le portefeuille.
    news: bool = False
    # Pour le résumé : prochaine condition de la stratégie, ordres et stops
    # exécutés pendant ce passage.
    outlook: str | None = None
    events: list[str] = field(default_factory=list)


def history_limit(strategy: Strategy) -> int:
    """Bougies à charger : assez pour que les moyennes exponentielles aient
    convergé vers les valeurs du backtest (720 = maximum renvoyé par Kraken)."""
    return min(720, max(3 * strategy.warmup, strategy.warmup + 100))


def candle_offset_ms(timeframe: str) -> int:
    return WEEK_OFFSET_MS if timeframe_ms(timeframe) % WEEK_MS == 0 else 0


def seconds_until_next_close(timeframe: str, now: datetime, delay: float) -> float:
    tf = timeframe_ms(timeframe)
    offset = candle_offset_ms(timeframe)
    now_ms = int(now.timestamp() * 1000)
    next_close = ((now_ms - offset) // tf + 1) * tf + offset
    return (next_close - now_ms) / 1000 + delay


class Trader:
    def __init__(self, cfg, broker: Broker, strategy: Strategy, store: StateStore,
                 notifier: Notifier | None = None) -> None:
        self.cfg = cfg
        self.broker = broker
        self.strategy = strategy
        self.store = store
        self.notifier = notifier or Notifier()
        self.limits = cfg.risk
        # Après une erreur, nouvel essai au bout de 5 minutes (pas à la bougie suivante).
        self.retry_seconds = 300
        self._warned: set[str] = set()
        # Commande indiquée par le résumé d'un bot arrêté.
        self.reset_command = "python -m tradebot reset-halt --config config.yaml"
        # Résumé de chaque bougie envoyé par le bot lui-même (non : un
        # portefeuille envoie le sien, qui reprend celui de chaque bot).
        self.send_summaries = True
        self._events: list[str] = []  # exécutions du passage en cours, pour le résumé

    @property
    def tag(self) -> str:
        return f"[{self.cfg.mode}] {self.cfg.exchange.symbol}"

    # ------------------------------------------------------------------ #

    def load_state(self) -> BotState:
        if not self.store.exists():
            outside = 0.0 if self.broker.paper else self.broker.base_total()
            state = self.store.init(self.cfg.mode, self.cfg.exchange.symbol, self.cfg.capital, outside_base=outside)
            msg = (f"Bot initialisé en mode {self.cfg.mode} sur {self.cfg.exchange.symbol} "
                   f"avec {fmt.money(self.cfg.capital, self.cfg.quote)}")
            if outside > 0:
                msg += f" ({fmt.quantity(outside, self.cfg.base)} déjà sur le compte : le bot n'y touchera pas)"
            self.notifier.send(msg)
            return state
        from .checks import state_mismatch  # même refus que check et portfolio check

        state = self.store.load()
        problem = state_mismatch(state, self.cfg)
        if problem:
            raise RuntimeError(problem)
        return state

    def _apply(self, state: BotState, fill: Fill, reason: str, candle: str | None, price: float, **updates) -> None:
        """Enregistre une exécution dans le grand livre et le journal."""
        quote_fee = getattr(fill, "quote_fee", None)
        if quote_fee is None:
            quote_fee = fill.fee  # exécution simulée : frais en devise de cotation
        base_fee = getattr(fill, "base_fee", 0.0) or 0.0
        if fill.side == "buy":
            state.cash -= fill.value + quote_fee
            state.qty += fill.qty - base_fee
        else:
            state.cash += fill.value - quote_fee
            state.qty = max(0.0, state.qty - fill.qty - base_fee)
            # Un reliquat (arrondi de la plateforme, frais prélevés sur l'actif)
            # trop petit pour être vendu n'est plus une position : sinon la
            # stratégie se croirait encore investie.
            if self.broker.is_dust(state.qty, price, self.limits.min_order_value):
                state.qty = 0.0
        if state.qty == 0:
            state.stop_price = None
        for key, value in updates.items():
            setattr(state, key, value)
        # Enregistrement immédiat : un plantage juste après un ordre ne doit
        # pas faire oublier cet ordre.
        self.store.save(state)
        native = getattr(fill, "fee_native", None)
        self.store.journal(
            {
                "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "candle": candle or "",
                "mode": self.cfg.mode,
                "symbol": self.cfg.exchange.symbol,
                "side": fill.side,
                "qty": f"{fill.qty:.10f}",
                "price": f"{fill.price:.10f}",
                "value": f"{fill.value:.10f}",
                "fee": f"{fill.fee:.10f}",
                "fee_currency": getattr(fill, "fee_currency", None) or self.cfg.quote,
                "fee_native": f"{(fill.fee if native is None else native):.10f}",
                "quote": self.cfg.quote,
                "order_id": getattr(fill, "order_id", None) or "",
                "client_id": getattr(fill, "client_id", None) or "",
                "reason": reason,
                "cash_after": f"{state.cash:.10f}",
                "qty_after": f"{state.qty:.10f}",
                "equity_after": f"{state.equity(price):.10f}",
            }
        )
        self._events.append(event_line(fill.side, fill.qty, fill.price, fill.value, reason, self.cfg.base,
                                       self.cfg.quote))
        verb = "Achat" if fill.side == "buy" else "Vente"
        self.notifier.send(
            f"{self.tag} {verb} {fmt.quantity(fill.qty, self.cfg.base)} à {fmt.price(fill.price, self.cfg.quote)} "
            f"({fmt.money(fill.value, self.cfg.quote)}, frais {fmt.money(fill.fee, self.cfg.quote)}) — "
            f"{plain_reason(reason)}"
        )

    def _halt(self, state: BotState, reason: str) -> None:
        state.halted = True
        state.halt_reason = reason
        self.store.save(state)
        self.notifier.send(f"{self.tag} BOT ARRÊTÉ : {reason}", logging.ERROR)

    def _warn_once(self, key: str, text: str) -> None:
        if key in self._warned:
            log.warning(text)
        else:
            self._warned.add(key)
            self.notifier.send(f"{self.tag} {text}", logging.WARNING)

    @staticmethod
    def _exchange_stop(state: BotState) -> bool:
        return state.stop_order_id not in (None, "papier")

    def last_equity(self) -> float | None:
        """Capital à la clôture de la dernière bougie traitée (None : rien de traité)."""
        if not self.store.exists():
            return None
        state = self.store.load()
        if state.last_price is None:
            return state.cash if state.qty == 0 else None
        return state.equity(state.last_price)

    def _record_equity(self, state: BotState, candle: str, price: float, action: str, now: datetime) -> None:
        try:
            self.store.record_equity({
                "time": now.isoformat(timespec="seconds"),
                "candle": candle,
                "price": f"{price:.10f}",
                "cash": f"{state.cash:.10f}",
                "qty": f"{state.qty:.10f}",
                "equity": f"{state.equity(price):.10f}",
                "action": action,
            })
        except OSError as exc:  # le relevé est un confort : jamais une raison d'échouer
            log.warning("Relevé du capital impossible : %s", exc)

    def _dust_qty(self, price: float) -> float:
        try:
            min_qty, min_cost = self.broker.min_order()
        except Exception:
            min_qty, min_cost = 0.0, 0.0
        floor = max(min_cost, self.limits.min_order_value)
        return max(min_qty, floor / price if price > 0 else 0.0)

    # ------------------------------------------------------------------ #

    def run_cycle(self, now: datetime | None = None) -> CycleReport:
        now = now or datetime.now(timezone.utc)
        self._events = []
        with self.store.lock():
            state = self.load_state()
            try:
                return self._cycle(state, now)
            except OrderUncertain as exc:
                if exc.halt:
                    reason = f"ordre incertain, vérifiez le compte : {exc}"
                    if not (state.halted and state.halt_reason == reason):  # sinon déjà signalé
                        self._halt(state, reason)
                    self._protect(state, None)
                else:
                    self.notifier.send(f"{self.tag} Ordre en suspens : {exc}", logging.WARNING)
                raise

    def _cycle(self, state: BotState, now: datetime) -> CycleReport:
        report = CycleReport()
        tf = self.cfg.exchange.timeframe
        step = pd.Timedelta(milliseconds=timeframe_ms(tf))

        # 1. Bougies clôturées uniquement.
        candles = drop_incomplete(self.broker.fetch_candles(history_limit(self.strategy)), tf, now)
        if len(candles) < self.strategy.warmup:
            raise RuntimeError(f"Historique insuffisant : {len(candles)} bougies pour {self.strategy.warmup} nécessaires")
        last_time = candles.index[-1]
        report.candle = candle = last_time.isoformat()
        price = float(candles["close"].iloc[-1])

        # 2. Comptabilité : stop exécuté chez la plateforme, ordre en suspens.
        self._sync_stop(state, candle, price, report)
        if state.pending:
            self._resolve_pending(state, now, report)

        # 3. Données à jour, même si la bougie a déjà été traitée : un flux
        #    de bougies figé doit se voir.
        closed = last_time + step
        if pd.Timestamp(now) - closed > step * self.limits.stale_bars:
            # Heure fixe plutôt que l'âge : le texte ne change pas d'un passage
            # à l'autre, et l'erreur n'est donc signalée qu'une fois.
            raise RuntimeError(f"Données périmées : dernière bougie clôturée le {closed:%Y-%m-%d %H:%M} UTC")
        if state.last_candle and pd.Timestamp(state.last_candle) >= last_time:
            if state.halted:
                self._protect(state, price)
                report.action = "arrêté"
            elif report.action == "aucune":
                report.action = "déjà traitée"
            report.equity = state.equity(price)
            if self._events:
                # Stop exécuté chez la plateforme pendant la bougie, ou ordre
                # retrouvé : résumé tout de suite, sans prochain signal (la
                # stratégie ne verra le stop qu'à la prochaine clôture).
                report.events = list(self._events)
                self._summarize(state, candle, price, report, send=True)
            return report
        report.news = True
        new = candles[candles.index > pd.Timestamp(state.last_candle)] if state.last_candle else candles.iloc[-1:]
        held_before = state.qty

        # Stop logiciel (aucun stop posé chez la plateforme) touché ?
        self._soft_stop(state, new, candle, price, now, report)

        if state.halted:
            self._protect(state, price)
            state.last_candle = candle
            state.last_price = price
            # La « pire » baisse se mesure aussi à l'arrêt, tant que la crypto
            # du bot est sur le compte : vendue ou retirée à la main, ce serait
            # la baisse d'une position qui n'existe plus.
            if self._position_present(state, price):
                equity = state.equity(price)
                state.halt_peak = max(state.halt_peak or state.peak_equity, equity)
                self._track_drawdown(state, drawdown(equity, state.halt_peak))
            self.store.save(state)
            report.action = "arrêté"
            report.equity = state.equity(price)
            self._record_equity(state, candle, price, report.action, now)
            report.messages.append(f"Bot arrêté : {state.halt_reason}. Commande reset-halt pour reprendre.")
            # Un résumé à chaque nouvelle bougie tant que l'arrêt dure, même
            # sans heartbeat : l'arrêt attend une intervention.
            report.events = list(self._events)
            self._summarize(state, candle, price, report, send=True)
            return report

        # Cohérence avec le compte. En cas d'anomalie, le bot s'arrête mais
        # son stop reste posé chez la plateforme.
        anomaly, state.outside_base = self.broker.reconcile(state.qty, state.outside_base, self._dust_qty(price))
        if anomaly:
            state.last_price = price  # résumé et « status » : le prix du jour, pas celui de la veille
            self._halt(state, anomaly)
            report.action = "arrêté"
            report.equity = state.equity(price)
            report.events = list(self._events)
            return report

        desired = state.stop_price
        try:
            # Coupe-circuit.
            equity = state.equity(price)
            state.peak_equity = max(state.peak_equity, equity)
            state.halt_peak = None
            dd = drawdown(equity, state.peak_equity)
            self._track_drawdown(state, dd)
            if dd >= self.limits.max_drawdown_halt:
                if state.qty > 0:
                    self._sell(state, state.qty, "coupe-circuit", candle, price, now)
                desired = state.stop_price if state.qty > 0 else None
                loss = f"{dd * 100:.1f}".replace(".", ",")
                limit = f"{self.limits.max_drawdown_halt * 100:.0f}"
                state.last_price = price
                self._halt(state, f"perte de {loss} % depuis le sommet (limite {limit} %)")
                report.action = "arrêté"
                report.equity = state.equity(price)
                report.events = list(self._events)  # la vente, pour le résumé du portefeuille
                return report

            # 4. Décision. Les bougies manquées sont rejouées, sans ordre, pour
            #    que la mémoire de la stratégie évolue comme dans le backtest.
            memory = copy.deepcopy(state.memory)
            prepared = self.strategy.prepare(candles)
            rows = prepared.iloc[-len(new):]
            pos_before = 1 if held_before > 0 else 0
            for _, r in rows.iloc[:-1].iterrows():
                self.strategy.decide(r.to_dict(), Context(pos_before > 0, False, memory, position=pos_before))
            signal = self.strategy.decide(
                rows.iloc[-1].to_dict(),
                Context(state.qty > 0, state.stopped, memory, position=1 if state.qty > 0 else 0),
            )
            if len(rows) > 1:
                report.messages.append(f"{len(rows) - 1} bougie(s) manquée(s) rejouée(s) pour la stratégie")
            report.messages.append(f"Signal : exposition {signal.target_exposure:.0%} — {signal.reason}")

            # 5. Ordre.
            self._trade(state, signal, equity, candle, price, now, report)
            desired = signal.stop_price if state.qty > 0 else None
        finally:
            # 6. Stop chez la plateforme, même si l'ordre a échoué.
            self._ensure_stop(state, desired, price, candle, report)

        state.memory = memory
        state.stopped = False
        state.last_candle = candle
        state.last_price = price
        self.store.save(state)
        report.equity = state.equity(price)
        self._record_equity(state, candle, price, report.action, now)
        report.outlook = self._outlook(rows.iloc[-1], state, memory)
        report.events = list(self._events)
        self._summarize(state, candle, price, report,
                        send=report.action != "aucune" or self.cfg.notify.heartbeat)
        return report

    # -- résumé -----------------------------------------------------------

    def _position_present(self, state: BotState, price: float) -> bool:
        """Le compte détient-il encore la position du bot ? Même tolérance que
        reconcile ; solde illisible : non, rien n'est mesuré pour cette bougie."""
        if self.broker.paper or state.qty <= 0:
            return True
        try:
            total = self.broker.base_total()
        except Exception as exc:
            log.warning("Solde illisible (%s) : pire baisse non mesurée pour cette bougie", exc)
            return False
        return total >= state.qty - max(state.qty * 0.005, self._dust_qty(price))

    def _track_drawdown(self, state: BotState, dd: float) -> None:
        """Plus forte baisse depuis un sommet, pour le résumé. Un état
        antérieur à ce suivi la retrouve une fois dans equity.csv."""
        if state.max_drawdown is None:
            try:
                state.max_drawdown = worst_drawdown(self.store.equity_curve(), state.initial_capital)
            except Exception as exc:  # relevé illisible : jamais une raison d'échouer
                log.warning("Relevé du capital illisible (%s) : pire baisse mesurée à partir de maintenant", exc)
                state.max_drawdown = 0.0
        state.max_drawdown = max(state.max_drawdown, dd)

    def _outlook(self, row: pd.Series, state: BotState, memory: dict) -> str | None:
        """Prochaine condition de la stratégie, avec la position réellement
        détenue après l'ordre (copie de la mémoire : rien n'est modifié)."""
        held = 1 if state.qty > 0 else 0
        memory = copy.deepcopy(memory)
        level = stop_level(state)
        if held and level is not None and "stop" in memory:
            # Le stop annoncé est celui qui part vraiment : chez la plateforme,
            # arrondi à son pas de prix (ou pas encore déplacé), le même que la
            # ligne « Stop » du résumé.
            memory["stop"] = level
        ctx = Context(held > 0, False, memory, position=held)
        try:
            outlook = self.strategy.outlook(row.to_dict(), ctx, self.cfg.quote)
        except Exception:  # un confort : jamais une raison d'échouer
            log.exception("Prochaine condition de la stratégie impossible à calculer")
            return None
        return None if outlook is None else str(outlook)

    def _summarize(self, state: BotState, candle: str, price: float, report: CycleReport, send: bool) -> None:
        """Résumé de la bougie : envoyé (ordre, stop, arrêt, ou notify.heartbeat), sinon journalisé."""
        try:
            text = bot_text(self.cfg, state, price=price, candle=candle, outlook=report.outlook,
                            events=report.events, notes=report.messages, reset_command=self.reset_command)
        except Exception:  # jamais une raison d'échouer : le résumé de secours suffit
            log.exception("Résumé de la bougie impossible")
            text = f"{self.tag} bougie {candle}, action : {report.action}\n" + "\n".join(report.messages)
        if send and self.send_summaries:
            self.notifier.send(text)
        else:
            log.info("%s", text.replace("\n", " | "))

    # -- ordres -----------------------------------------------------------

    def _trade(self, state: BotState, signal, equity: float, candle: str, price: float, now: datetime,
               report: CycleReport) -> None:
        delta = cap_order(plan_rebalance(signal.target_exposure, equity, state.qty * price, self.limits), self.limits)
        min_qty, min_cost = self._exchange_minimums()
        if delta > 0:
            value = min(delta, state.cash)
            if value >= max(self.limits.min_order_value, min_cost) and value / price >= min_qty:
                if self._order(state, "buy", value, signal.reason, candle, price, now) is not None:
                    report.action = "achat"
                    return
            report.messages.append(f"Achat de {value:.2f} {self.cfg.quote} sous le minimum : ignoré")
        elif delta < 0 and state.qty > 0:
            qty = state.qty if signal.target_exposure == 0 else min(state.qty, -delta / price)
            if qty >= min_qty and self._sell(state, qty, signal.reason, candle, price, now) is not None:
                report.action = "vente"
                return
            if state.qty > 0:
                report.messages.append(f"Vente de {qty:.8f} {self.cfg.base} sous le minimum : ignorée")

    def _sell(self, state: BotState, qty: float, reason: str, candle: str, price: float,
              now: datetime) -> Fill | None:
        # Le stop réserve l'actif chez la plateforme : on le retire juste avant
        # de vendre (il est reposé en fin de cycle s'il reste une position).
        self._remove_stop(state, candle, price)
        if state.qty <= 0:
            return None  # le stop a été exécuté entre-temps
        return self._order(state, "sell", min(qty, state.qty), reason, candle, price, now)

    def _order(self, state: BotState, side: str, size: float, reason: str, candle: str, price: float,
               now: datetime) -> Fill | None:
        """Ordre au marché, noté dans state.json avant l'envoi."""
        plan = self.broker.plan(side, size, price)
        if plan is None:
            return None
        cid = new_client_id()
        state.pending = {"client_id": cid, "side": side, "amount": plan.amount, "value": plan.value,
                         "reason": reason, "candle": candle, "sent_at": pd.Timestamp(now).isoformat(),
                         "base_before": plan.base_total}
        self.store.save(state)
        try:
            fill = self.broker.execute(plan, cid)
        except OrderUncertain as exc:
            if exc.order_id:
                state.pending["order_id"] = str(exc.order_id)
                self.store.save(state)
            raise
        except OrderNotFilled as exc:
            state.pending = None
            self.store.save(state)
            raise RuntimeError(str(exc)) from exc
        except Exception as exc:
            if is_rejection(exc):
                state.pending = None  # refus explicite : l'ordre n'existe pas
                self.store.save(state)
            raise
        self._apply(state, fill, reason, candle, price, pending=None)
        return fill

    def _resolve_pending(self, state: BotState, now: datetime, report: CycleReport) -> None:
        """Retrouve l'ordre resté sans réponse, au lieu de le renvoyer."""
        p = state.pending
        cid = p["client_id"]
        since = int(pd.Timestamp(p["sent_at"]).timestamp() * 1000) - 60_000
        order = self.broker.find_order(cid, p.get("order_id"), since)
        report.news = True  # sauf erreur ci-dessous, l'ordre en suspens est éclairci
        if order is not None:
            if order.get("status") not in FINAL_STATUSES:
                raise OrderUncertain(f"l'ordre {cid} est encore en cours sur la plateforme : nouvel essai plus tard",
                                     order_id=order.get("id"))
            fill = self.broker.order_fill(order, p["side"], cid)
            if fill is None:
                state.pending = None
                self.store.save(state)
                report.messages.append(f"Ordre {cid} clos sans exécution : rien à enregistrer")
                return
            self._apply(state, fill, f"{p['reason']} (retrouvé après une coupure)", p.get("candle"), fill.price,
                        pending=None)
            report.action = "ordre retrouvé"
            return
        if not self.broker.paper:
            elapsed = (pd.Timestamp(now) - pd.Timestamp(p["sent_at"])).total_seconds()
            if elapsed < PENDING_GRACE_S:
                raise OrderUncertain(f"l'ordre {cid} n'est pas encore visible sur la plateforme : nouvel essai plus tard")
            moved = self.broker.base_total() - float(p.get("base_before") or 0.0)
            amount = float(p.get("amount") or 0.0)
            sign = 1.0 if p["side"] == "buy" else -1.0
            if amount > 0 and moved * sign > 0.5 * amount:
                raise OrderUncertain(
                    f"l'ordre {cid} est introuvable, mais le solde en {self.cfg.base} a changé de {moved:+.8f} "
                    "depuis son envoi : vérifiez l'historique des ordres, puis corrigez state.json", halt=True)
        state.pending = None
        self.store.save(state)
        msg = f"L'ordre {p['side']} {cid} n'est jamais arrivé à la plateforme : rien n'a été exécuté"
        report.messages.append(msg)
        self.notifier.send(f"{self.tag} {msg}", logging.WARNING)

    def _exchange_minimums(self) -> tuple[float, float]:
        try:
            return self.broker.min_order()
        except Exception as exc:
            log.warning("Minimums de la plateforme inconnus (%s)", exc)
            return 0.0, 0.0

    # -- stops ------------------------------------------------------------

    def _apply_stop_order(self, state: BotState, order: dict, candle: str | None, price: float,
                          report: CycleReport | None, reason: str = "stop déclenché") -> None:
        """Enregistre ce qu'un stop lu chez la plateforme a exécuté."""
        done = order.get("status") in FINAL_STATUSES
        fill = self.broker.order_fill(order, "sell", state.stop_client_id, already=state.stop_filled)
        if fill is not None:
            if state.pending:
                state.pending["base_before"] = float(state.pending.get("base_before") or 0.0) - fill.qty
            if done:
                state.clear_stop_order()
                state.stop_client_id = None
            else:
                state.stop_filled += fill.qty
            self._apply(state, fill, reason, candle, price)
            if state.qty == 0:
                state.stopped = True
                state.stop_price = None
                self.store.save(state)
            if report is not None:
                report.action, report.news = "stop", True
        elif done:
            sid = state.stop_order_id
            status = order.get("status")
            state.clear_stop_order()
            state.stop_client_id = None
            self.store.save(state)
            msg = f"Stop {sid} {status} hors du bot : stop vérifié sur les bougies jusqu'à ce qu'il soit reposé"
            if report is not None:
                report.messages.append(msg)
            self.notifier.send(f"{self.tag} {msg}", logging.WARNING)

    def _sync_stop(self, state: BotState, candle: str | None, price: float, report: CycleReport | None) -> None:
        if self.broker.paper:
            return
        if not self._exchange_stop(state) and state.stop_client_id:
            # Stop envoyé dont la réponse s'était perdue : est-il posé ?
            try:
                found = self.broker.find_open_stop(state.stop_client_id) if state.qty > 0 else None
            except Exception as exc:
                log.warning("Recherche du stop %s impossible : %s", state.stop_client_id, exc)
                return
            if found is None:
                state.stop_client_id = None
            else:
                state.stop_order_id = str(found["id"])
                level = found.get("stopLossPrice") or found.get("triggerPrice") or found.get("stopPrice")
                state.stop_order_price = float(level) if level else state.stop_price
                state.stop_qty = float(found.get("amount") or state.qty)
                state.stop_filled = float(found.get("filled") or 0.0)
                log.warning("Stop %s retrouvé chez la plateforme", state.stop_order_id)
            self.store.save(state)
        if not self._exchange_stop(state):
            return
        order = self.broker.fetch_stop(state.stop_order_id)
        self._apply_stop_order(state, order, candle, price, report)

    def _soft_stop(self, state: BotState, new: pd.DataFrame, candle: str, price: float, now: datetime,
                   report: CycleReport) -> None:
        """Stop vérifié sur les bougies quand aucun stop n'attend chez la plateforme."""
        if state.qty <= 0 or state.stop_price is None or self._exchange_stop(state):
            return
        if self.broker.paper:
            fill = self.broker.simulated_stop(state.qty, state.stop_price, new)
            if fill is None:
                return
            self._apply(state, fill, "stop déclenché", candle, price, stop_order_id=None)
        else:
            if not (new["low"] <= state.stop_price).any():
                return
            if state.halted:
                self.notifier.send(
                    f"{self.tag} Le prix est passé sous le stop {fmt.price(state.stop_price, self.cfg.quote)}, "
                    "mais le bot est arrêté et ne vend pas tout seul : vendez à la main si nécessaire.", logging.ERROR)
                return
            if self._order(state, "sell", state.qty, "stop déclenché", candle, price, now) is None:
                return
        if state.qty == 0:
            state.stopped = True
            state.stop_price = None
            self.store.save(state)
        report.action = "stop"

    def _remove_stop(self, state: BotState, candle: str | None, price: float) -> None:
        if self._exchange_stop(state):
            final = self.broker.cancel_stop(state.stop_order_id)
            fill = self.broker.order_fill(final, "sell", state.stop_client_id, already=state.stop_filled)
            state.clear_stop_order()
            state.stop_client_id = None
            if fill is not None:
                self._apply(state, fill, "stop déclenché", candle, price)
                if state.qty == 0:
                    state.stopped = True
            self.store.save(state)
        elif state.stop_order_id == "papier":
            state.stop_order_id = None

    def _protect(self, state: BotState, price: float | None) -> None:
        """Bot arrêté : la position garde un stop chez la plateforme."""
        if state.qty > 0 and state.stop_price is not None and not self._exchange_stop(state):
            self._ensure_stop(state, state.stop_price, price, state.last_candle, None)

    def _ensure_stop(self, state: BotState, desired: float | None, price: float | None, candle: str | None,
                     report: CycleReport | None) -> None:
        try:
            self._ensure_stop_inner(state, desired, price, candle, report)
        except Exception as exc:  # ne jamais masquer l'erreur d'origine du cycle
            log.exception("Mise à jour du stop impossible")
            self._warn_once("stop-error", f"Mise à jour du stop impossible ({exc}) : nouvel essai au prochain cycle")

    def _ensure_stop_inner(self, state: BotState, desired: float | None, price: float | None,
                           candle: str | None, report: CycleReport | None) -> None:
        if state.pending:
            if state.pending.get("side") != "sell" or self._exchange_stop(state) or state.qty <= 0:
                return  # achat en suspens : le stop en place couvre la quantité connue
            # Vente en suspens : si elle n'a pas eu lieu, l'actif est libre et un
            # stop de protection est reposé ; si elle a eu lieu, la plateforme
            # le refuse (actif insuffisant), sans conséquence.
            desired = desired if desired is not None else state.stop_price
            if desired is None:
                return
        if state.qty <= 0 or desired is None:
            if self._exchange_stop(state):
                self._remove_stop(state, candle, price or 0.0)
            state.stop_order_id = None if state.stop_order_id == "papier" else state.stop_order_id
            state.stop_price = None
            self.store.save(state)
            return
        state.stop_price = desired
        if price is not None and desired >= price:
            # Ne devrait pas arriver (les stratégies sortent dans ce cas) :
            # vérifié sur la prochaine bougie, comme un stop logiciel.
            self.store.save(state)
            if report is not None:
                report.messages.append("Stop au-dessus du prix : vérifié à la prochaine bougie")
            return
        if self.broker.paper or not self.broker.exchange_stops:
            state.stop_order_id = "papier" if self.broker.paper else None
            self.store.save(state)
            if report is not None:
                report.messages.append(f"Stop à {desired:,.2f}")
            if not self.broker.paper:
                self._warn_once("soft-stop", f"Stop vérifié à chaque bougie seulement ({self.broker.stop_note})")
            return
        if self._exchange_stop(state):
            remaining = state.stop_qty - state.stop_filled
            if self.broker.same_stop(state.stop_order_price, remaining, desired, state.qty):
                if report is not None:
                    report.messages.append(f"Stop à {desired:,.2f} (inchangé)")
                return
            ref = StopRef(state.stop_order_id, remaining, state.stop_order_price or desired, state.stop_client_id)
            try:
                moved = self.broker.move_stop(ref, state.qty, desired, new_client_id())
            except StopGone:
                self._sync_stop(state, candle, price or desired, report)
                if state.qty <= 0 or self._exchange_stop(state):
                    return
                moved = None
            if moved is not None:
                state.stop_order_id, state.stop_order_price = moved.id, moved.price
                state.stop_qty, state.stop_filled, state.stop_client_id = moved.qty, 0.0, moved.client_id
                self.store.save(state)
                if report is not None:
                    report.messages.append(f"Stop déplacé à {moved.price:,.2f} chez la plateforme")
                return
        cid = new_client_id()
        state.stop_client_id = cid
        self.store.save(state)
        try:
            ref = self.broker.place_stop(state.qty, desired, cid)
        except StopExecuted as exc:
            self._warn_once("stop-executed", str(exc))
            state.stop_order_id, state.stop_qty, state.stop_filled = str(exc.order.get("id")), state.qty, 0.0
            self._apply_stop_order(state, {**exc.order, "status": "closed"}, candle, price or desired, report,
                                   reason="stop exécuté immédiatement par la plateforme")
            return
        except OrderUncertain as exc:
            # Réponse perdue : le stop est recherché par son identifiant client
            # au prochain cycle ; d'ici là, stop vérifié sur les bougies.
            self._warn_once("stop-uncertain", f"{exc} : recherché au prochain cycle")
            return
        except Exception as exc:
            if not is_rejection(exc):
                raise
            state.stop_client_id = None
            self.store.save(state)
            self._warn_once("stop-refused", f"Stop non posé chez la plateforme ({exc}) : vérifié à chaque bougie")
            return
        state.stop_order_id, state.stop_order_price = ref.id, ref.price
        state.stop_qty, state.stop_filled, state.stop_client_id = ref.qty, 0.0, ref.client_id
        self.store.save(state)
        if report is not None:
            report.messages.append(f"Stop à {ref.price:,.2f} posé chez la plateforme")

    # ------------------------------------------------------------------ #

    def run_forever(self) -> None:
        tf = self.cfg.exchange.timeframe
        self.notifier.send(f"{self.tag} Démarrage : {self.strategy.describe()} ({tf})")
        failing = False
        while True:
            retry = False
            try:
                report = self.run_cycle()
                for m in report.messages:
                    log.info(m)
                if failing:
                    self.notifier.send(f"{self.tag} Cycle rétabli")
                failing = False
            except OrderUncertain:
                retry = True  # déjà signalé ; le prochain cycle recherche l'ordre
            except Exception as exc:
                retry = True
                if failing:
                    log.exception("Nouvelle erreur pendant le cycle")
                else:
                    log.exception("Erreur pendant le cycle")
                    self.notifier.send(
                        f"{self.tag} Erreur pendant le cycle : {exc} (nouvel essai dans "
                        f"{self.retry_seconds // 60} min)", logging.ERROR)
                failing = True
            wait = seconds_until_next_close(tf, datetime.now(timezone.utc), self.cfg.candle_delay_seconds)
            if retry:
                wait = min(wait, self.retry_seconds)
            log.info("Prochain cycle dans %.0f s", wait)
            time.sleep(max(0.0, wait))  # jamais négatif : time.sleep lèverait une erreur hors du try
