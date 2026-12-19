"""Boucle de trading papier et réel.

Un « cycle » s'exécute juste après la clôture de chaque bougie :

1. lecture des bougies, en écartant celle qui n'est pas encore clôturée ;
2. si un stop était posé : a-t-il été exécuté ? sinon on l'annule (il sera
   reposé, plus haut, à l'étape 6) ;
3. contrôles : cohérence avec le compte, données à jour, coupe-circuit ;
4. décision de la stratégie, exactement comme dans le backtest ;
5. ordre éventuel ;
6. pose du nouveau stop chez la plateforme, qui protège la position même si
   le bot s'arrête.

Un cycle est idempotent : relancé deux fois sur la même bougie, il ne fait
rien la seconde fois. On peut donc le lancer par cron (`run --once`).
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone

import ccxt
import pandas as pd

from .backtest import Fill
from .broker import Broker, OrderUncertain
from .data import drop_incomplete
from .notify import Notifier
from .risk import cap_order, drawdown, plan_rebalance
from .state import BotState, StateStore
from .strategies.base import Context, Strategy
from .timeframes import timeframe_ms

log = logging.getLogger("tradebot")


@dataclass
class CycleReport:
    candle: str | None = None
    action: str = "aucune"
    equity: float | None = None
    messages: list[str] = field(default_factory=list)


def history_limit(strategy: Strategy) -> int:
    """Bougies à charger : assez pour que les moyennes exponentielles aient
    convergé vers les valeurs du backtest (720 = maximum renvoyé par Kraken)."""
    return min(720, max(3 * strategy.warmup, strategy.warmup + 100))


def seconds_until_next_close(timeframe: str, now: datetime, delay: float) -> float:
    tf = timeframe_ms(timeframe)
    now_ms = int(now.timestamp() * 1000)
    next_close = (now_ms // tf + 1) * tf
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

    # ------------------------------------------------------------------ #

    def load_state(self) -> BotState:
        if not self.store.exists():
            state = self.store.init(self.cfg.mode, self.cfg.exchange.symbol, self.cfg.capital)
            self.notifier.send(
                f"Bot initialisé en mode {self.cfg.mode} sur {self.cfg.exchange.symbol} "
                f"avec {self.cfg.capital:,.2f} {self.cfg.quote}"
            )
            return state
        state = self.store.load()
        if state.mode != self.cfg.mode or state.symbol != self.cfg.exchange.symbol:
            raise RuntimeError(
                f"L'état enregistré ({state.mode}, {state.symbol}) ne correspond pas à la configuration "
                f"({self.cfg.mode}, {self.cfg.exchange.symbol}). Utilisez un autre state_dir."
            )
        return state

    def _apply(self, state: BotState, fill: Fill, reason: str, candle: str, price: float) -> None:
        if fill.side == "buy":
            state.cash -= fill.value + fill.fee
            state.qty += fill.qty
        else:
            state.cash += fill.value - fill.fee
            state.qty = max(0.0, state.qty - fill.qty)
            # Un reliquat (arrondi de la plateforme, frais prélevés sur l'actif)
            # trop petit pour être vendu n'est plus une position : sinon la
            # stratégie se croirait encore investie.
            if state.qty * price < max(self.limits.min_order_value, 1e-6):
                state.qty = 0.0
        # Enregistrement immédiat : un plantage juste après un ordre ne doit
        # pas faire oublier cet ordre.
        self.store.save(state)
        self.store.journal(
            {
                "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "candle": candle,
                "mode": self.cfg.mode,
                "symbol": self.cfg.exchange.symbol,
                "side": fill.side,
                "qty": f"{fill.qty:.10f}",
                "price": f"{fill.price:.10f}",
                "value": f"{fill.value:.10f}",
                "fee": f"{fill.fee:.10f}",
                "reason": reason,
                "cash_after": f"{state.cash:.10f}",
                "qty_after": f"{state.qty:.10f}",
                "equity_after": f"{state.equity(price):.10f}",
            }
        )
        verb = "Achat" if fill.side == "buy" else "Vente"
        self.notifier.send(
            f"[{self.cfg.mode}] {verb} {fill.qty:.6f} {self.cfg.base} à {fill.price:,.2f} "
            f"({fill.value:,.2f} {self.cfg.quote}, frais {fill.fee:.2f}) — {reason}"
        )

    def _halt(self, state: BotState, reason: str) -> None:
        state.halted = True
        state.halt_reason = reason
        self.store.save(state)
        self.notifier.send(f"[{self.cfg.mode}] BOT ARRÊTÉ : {reason}", logging.ERROR)

    # ------------------------------------------------------------------ #

    def run_cycle(self, now: datetime | None = None) -> CycleReport:
        with self.store.lock():
            state = self.load_state()
            try:
                return self._cycle(state, now or datetime.now(timezone.utc))
            except OrderUncertain as exc:
                self._halt(state, f"ordre incertain, vérifiez le compte : {exc}")
                raise

    def _cycle(self, state: BotState, now: datetime) -> CycleReport:
        report = CycleReport()
        tf = self.cfg.exchange.timeframe
        if state.halted:
            report.action = "arrêté"
            report.messages.append(f"Bot arrêté : {state.halt_reason}. Commande reset-halt pour reprendre.")
            return report

        # 1. Bougies clôturées uniquement.
        candles = drop_incomplete(self.broker.fetch_candles(history_limit(self.strategy)), tf, now)
        if len(candles) < self.strategy.warmup:
            raise RuntimeError(f"Historique insuffisant : {len(candles)} bougies pour {self.strategy.warmup} nécessaires")
        last_time = candles.index[-1]
        report.candle = last_time.isoformat()
        if state.last_candle and pd.Timestamp(state.last_candle) >= last_time:
            report.action = "déjà traitée"
            return report
        age = (pd.Timestamp(now) - (last_time + pd.Timedelta(milliseconds=timeframe_ms(tf))))
        if age > pd.Timedelta(milliseconds=timeframe_ms(tf) * self.limits.stale_bars):
            raise RuntimeError(f"Données périmées : dernière bougie clôturée il y a {age}")
        new = candles[candles.index > pd.Timestamp(state.last_candle)] if state.last_candle else candles.iloc[-1:]
        price = float(candles["close"].iloc[-1])
        candle = report.candle

        # 2. Le stop précédent a-t-il été exécuté ?
        stopped = False
        if state.qty > 0 and state.stop_price is not None:
            fill = self.broker.resolve_stop(state.stop_order_id, state.stop_price, state.qty, new)
            if fill is not None:
                self._apply(state, fill, "stop déclenché", candle, price)
                stopped = state.qty == 0
                report.action = "stop"
        # Le stop chez la plateforme est exécuté ou annulé. On garde son prix :
        # si le cycle échoue avant d'en poser un nouveau, le suivant le
        # vérifiera quand même sur les bougies (stop « logiciel »).
        state.stop_order_id = None
        if state.qty == 0:
            state.stop_price = None
        self.store.save(state)

        # 3. Contrôles.
        anomaly = self.broker.reconcile(state.qty)
        if anomaly:
            self._halt(state, anomaly)
            report.action = "arrêté"
            return report
        equity = state.equity(price)
        state.peak_equity = max(state.peak_equity, equity)
        dd = drawdown(equity, state.peak_equity)
        if dd >= self.limits.max_drawdown_halt:
            if state.qty > 0:
                self._apply(state, self.broker.sell(state.qty, price), "coupe-circuit", candle, price)
            self._halt(state, f"perte de {dd:.1%} depuis le sommet (limite {self.limits.max_drawdown_halt:.0%})")
            report.action = "arrêté"
            report.equity = state.equity(price)
            return report

        # 4. Décision.
        prepared = self.strategy.prepare(candles)
        row = prepared.iloc[-1].to_dict()
        signal = self.strategy.decide(row, Context(state.qty > 0, stopped, state.memory,
                                                    position=1 if state.qty > 0 else 0))
        report.messages.append(f"Signal : exposition {signal.target_exposure:.0%} — {signal.reason}")

        # 5. Ordre.
        delta = cap_order(plan_rebalance(signal.target_exposure, equity, state.qty * price, self.limits), self.limits)
        min_qty, min_cost = self._exchange_minimums()
        if delta > 0:
            value = min(delta, state.cash)
            if value >= max(self.limits.min_order_value, min_cost) and value / price >= min_qty:
                self._apply(state, self.broker.buy(value, price), signal.reason, candle, price)
                report.action = "achat"
            else:
                report.messages.append(f"Achat de {value:.2f} {self.cfg.quote} sous le minimum : ignoré")
        elif delta < 0 and state.qty > 0:
            qty = state.qty if signal.target_exposure == 0 else min(state.qty, -delta / price)
            if qty >= min_qty:
                self._apply(state, self.broker.sell(qty, price), signal.reason, candle, price)
                report.action = "vente"
            else:
                report.messages.append(f"Vente de {qty:.8f} {self.cfg.base} sous le minimum : ignorée")

        # 6. Nouveau stop.
        if state.qty > 0 and signal.stop_price is not None:
            if signal.stop_price < price:
                try:
                    state.stop_order_id = self.broker.place_stop(state.qty, signal.stop_price)
                except (ccxt.InvalidOrder, ccxt.InsufficientFunds, ccxt.ExchangeError) as exc:
                    state.stop_order_id = None
                    self.notifier.send(f"Stop non posé chez la plateforme ({exc}) : vérifié à chaque bougie", logging.WARNING)
                state.stop_price = signal.stop_price
                report.messages.append(f"Stop à {signal.stop_price:,.2f}")
            else:
                # Ne devrait pas arriver (les stratégies sortent dans ce cas) :
                # vérifié sur la prochaine bougie, comme un stop logiciel.
                state.stop_price = signal.stop_price
                report.messages.append("Stop au-dessus du prix : vérifié à la prochaine bougie")
        else:
            state.stop_price, state.stop_order_id = None, None

        state.last_candle = last_time.isoformat()
        self.store.save(state)
        report.equity = state.equity(price)
        summary = (
            f"[{self.cfg.mode}] {self.cfg.exchange.symbol} bougie {last_time:%Y-%m-%d %H:%M} — "
            f"capital {report.equity:,.2f} {self.cfg.quote}, position {state.qty:.6f} {self.cfg.base}, "
            f"action : {report.action}"
        )
        if report.action != "aucune" or self.cfg.notify.heartbeat:
            self.notifier.send(summary + "\n" + "\n".join(report.messages))
        else:
            log.info("%s | %s", summary, " | ".join(report.messages))
        return report

    def _exchange_minimums(self) -> tuple[float, float]:
        try:
            return self.broker.min_order()
        except Exception as exc:
            log.warning("Minimums de la plateforme inconnus (%s)", exc)
            return 0.0, 0.0

    # ------------------------------------------------------------------ #

    def run_forever(self) -> None:
        tf = self.cfg.exchange.timeframe
        self.notifier.send(f"[{self.cfg.mode}] Démarrage : {self.strategy.describe()} sur {self.cfg.exchange.symbol} {tf}")
        while True:
            try:
                report = self.run_cycle()
                for m in report.messages:
                    log.info(m)
            except OrderUncertain:
                log.exception("Ordre incertain : arrêt")
                return
            except Exception as exc:  # on journalise et on réessaie à la bougie suivante
                self.notifier.send(f"[{self.cfg.mode}] Erreur pendant le cycle : {exc}", logging.ERROR)
            wait = seconds_until_next_close(tf, datetime.now(timezone.utc), self.cfg.candle_delay_seconds)
            log.info("Prochain cycle dans %.0f s", wait)
            time.sleep(wait)
