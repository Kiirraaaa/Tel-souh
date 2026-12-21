"""Résumé envoyé au téléphone à chaque nouvelle bougie (Telegram, texte brut).

Un bot seul : quelques lignes courtes (prix, position, stop, capital, recul,
prochaine condition de la stratégie). Un portefeuille : le total, puis deux
ou trois lignes par bot. Un ordre ou un stop exécuté passe en tête. Telegram
refuse les messages de plus de 4 096 caractères : un grand portefeuille est
résumé d'une ligne par bot, puis coupé proprement.
"""

from __future__ import annotations

import math
from typing import Iterable

from . import formats as fmt
from .risk import drawdown
from .state import BotState

# Notifier.send coupe à 4 000 caractères (Telegram : 4 096 au plus).
LIMIT = 4000
# Messages du cycle déjà repris par le résumé (signal, niveau du stop, arrêt).
_COVERED = ("Signal :", "Stop à ", "Stop déplacé ", "Bot arrêté :")
MAX_NOTES = 5
MAX_EVENTS = 10


def plain_reason(reason: str) -> str:
    """Motif d'un ordre pour le téléphone. La stratégie dit « maintien » quand
    la position continue : l'ordre ne fait alors qu'en ajuster la taille."""
    if not reason.startswith("maintien"):
        return reason
    # La suite du motif reste : « (retrouvé après une coupure) ».
    return "ajustement de la taille de la position" + reason[len("maintien"):]


def event_line(side: str, qty: float, price: float, value: float, reason: str, base: str, quote: str) -> str:
    """Ordre ou stop exécuté pendant le passage, en une ligne."""
    reason = plain_reason(reason)
    deal = f"{fmt.quantity(qty, base)} à {fmt.price(price, quote)} ({fmt.money(value, quote)})"
    if side == "buy":
        return f"ACHAT : {deal} — {reason}"
    if reason.startswith("stop"):
        return f"STOP DÉCLENCHÉ : vente de {deal}" + ("" if reason == "stop déclenché" else f" — {reason}")
    return f"VENTE : {deal} — {reason}"


def worst_drawdown(rows: Iterable[dict], start: float) -> float:
    """Plus forte baisse depuis un sommet, d'après le relevé du capital
    (equity.csv) ; le capital de départ compte comme premier sommet."""
    peak, worst = max(start, 0.0), 0.0
    for r in rows:
        try:
            equity = float(r.get("equity") or "nan")
        except (TypeError, ValueError):
            continue
        if not math.isfinite(equity):
            continue
        peak = max(peak, equity)
        worst = max(worst, drawdown(equity, peak))
    return worst


def start_of(state: BotState, capital: float) -> float:
    """Capital de départ : celui enregistré au démarrage (sinon la configuration)."""
    return state.initial_capital if state.initial_capital > 0 else capital


def stop_place(state: BotState, compact: bool = False) -> str:
    """Où vit le stop : chez la plateforme (il protège même bot arrêté ou
    hors ligne), ou vérifié par le bot sur les bougies."""
    if state.stop_order_id not in (None, "papier"):
        return "chez la plateforme" if compact else "posé chez la plateforme"
    if state.mode == "paper":
        return "simulé en papier" if compact else "vérifié par le bot (papier)"
    if state.halted:
        # Bot arrêté sans stop chez la plateforme : il prévient, mais ne vend
        # pas tout seul (voir Trader._soft_stop).
        return ("non exécuté : bot arrêté" if compact
                else "NON exécuté tant que le bot est arrêté : vendez à la main si nécessaire")
    return "vérifié par le bot" if compact else "vérifié par le bot à chaque bougie"


def stop_level(state: BotState) -> float | None:
    """Niveau du stop qui protège vraiment la position : celui posé chez la
    plateforme (arrondi à son pas de prix), sinon celui vérifié par le bot."""
    if state.stop_order_id not in (None, "papier") and state.stop_order_price:
        return state.stop_order_price
    return state.stop_price


def loss(dd: float) -> str:
    """Baisse depuis un sommet (fraction positive) : « −8,4 % », ou « 0,0 % »
    sans signe quand il n'y en a pas."""
    return fmt.pct(-dd) if round(dd * 100, 1) else fmt.pct(0.0, signed=False)


def _lower_first(text: str) -> str:
    return text[:1].lower() + text[1:]


class BotView:
    """Les chiffres d'un bot pour le résumé, lus dans son grand livre."""

    def __init__(self, cfg, state: BotState, price: float | None) -> None:
        self.cfg, self.state = cfg, state
        self.price = price if price is not None else state.last_price
        self.base, self.quote = cfg.base, cfg.quote

    @property
    def equity(self) -> float | None:
        if self.price is None:
            return self.state.cash if self.state.qty == 0 else None
        return self.state.equity(self.price)

    @property
    def start(self) -> float:
        return start_of(self.state, self.cfg.capital)

    def position(self, compact: bool = False) -> str:
        s, equity = self.state, self.equity
        if s.qty <= 0:
            return "hors marché" if compact else "Position : hors marché (tout en liquidités)"
        value = s.qty * self.price if self.price is not None else None
        share = value / equity if value is not None and equity else None
        text = f"{fmt.quantity(s.qty, self.base)} = {fmt.money(value, self.quote)}"
        if compact:
            return f"{text} ({fmt.pct(share, 0, signed=False)})"
        return f"Position : {text} ({fmt.pct(share, 0, signed=False)} du capital)"

    def stop(self, compact: bool = False) -> str | None:
        s = self.state
        if s.qty <= 0:
            return None
        level = stop_level(s)
        if level is None:
            return None if compact else "Stop : aucun (la stratégie décide de la sortie à la clôture)"
        gap = fmt.pct(level / self.price - 1) if self.price else fmt.DASH
        if compact:
            return f"stop {fmt.price(level, self.quote)} ({gap}, {stop_place(s, compact=True)})"
        return f"Stop : {fmt.price(level, self.quote)} ({gap}), {stop_place(s)}"

    def capital(self, compact: bool = False) -> str:
        equity, start = self.equity, self.start
        change = equity / start - 1 if equity is not None and start > 0 else None
        if compact:
            return f"capital {fmt.money(equity, self.quote)} ({fmt.pct(change)})"
        gain = equity - start if equity is not None else None
        return (f"Capital : {fmt.money(equity, self.quote)}, {fmt.money(gain, self.quote, signed=True)} "
                f"({fmt.pct(change)}) depuis le {fmt.date(self.state.created)}")

    def recul(self) -> float | None:
        """Baisse depuis le sommet : celui du coupe-circuit, ou celui atteint
        pendant l'arrêt s'il est plus haut."""
        equity, s = self.equity, self.state
        peak = max(s.peak_equity, s.halt_peak or 0.0) if s.halted else s.peak_equity
        return None if equity is None else drawdown(equity, peak)

    def drawdown_line(self) -> str:
        now = self.recul()
        worst = max(self.state.max_drawdown or 0.0, now or 0.0)
        limit = self.cfg.risk.max_drawdown_halt
        head = "Au sommet" if now == 0 else f"Recul depuis le sommet : {loss(now) if now is not None else fmt.DASH}"
        return f"{head} (pire : {loss(worst)} ; coupe-circuit à {fmt.pct(-limit, 0)})"

    def pending(self) -> str | None:
        p = self.state.pending
        if not p:
            return None
        side = "achat" if p.get("side") == "buy" else "vente"
        return f"ORDRE EN SUSPENS ({side}) : recherché au prochain passage, aucun autre ordre d'ici là"


def bot_text(cfg, state: BotState, *, price: float, candle: str, outlook: str | None = None,
             events: list[str] | None = None, notes: list[str] | None = None,
             reset_command: str = "python -m tradebot reset-halt --config config.yaml") -> str:
    """Message d'un bot seul, après le traitement d'une bougie."""
    v = BotView(cfg, state, price)
    lines = [f"[{cfg.mode}] {cfg.exchange.symbol} — clôture {fmt.candle(candle, cfg.exchange.timeframe)} : "
             f"{fmt.price(price, cfg.quote)}"]
    lines += _events(events or [])
    if state.halted:
        lines.append(f"ARRÊTÉ : {state.halt_reason}")
        lines.append(f"Le bot ne passe plus d'ordre. Après vérification, pour reprendre : {reset_command}")
    lines.append(v.position())
    stop = v.stop()
    if stop:
        lines.append(stop)
    pending = v.pending()
    if pending:
        lines.append(pending)
    lines += [v.capital(), v.drawdown_line()]
    if outlook and not state.halted:
        lines.append(f"Prochain signal : {_lower_first(outlook)}")
    lines += note_lines(notes or [])
    return "\n".join(lines)[:LIMIT]


def note_lines(notes: list[str]) -> list[str]:
    """Messages du cycle que le reste du résumé ne dit pas déjà."""
    return [f"Note : {n[:300]}" for n in notes if not n.startswith(_COVERED)][:MAX_NOTES]


def _events(events: list[str]) -> list[str]:
    if len(events) <= MAX_EVENTS:
        return list(events)
    return events[:MAX_EVENTS - 1] + [f"… et {len(events) - MAX_EVENTS + 1} autres ordres (journal trades.csv)"]


def bot_block(cfg, state: BotState, *, outlook: str | None, reset_command: str,
              notes: list[str] | None = None) -> tuple[list[str], str]:
    """Deux ou trois lignes pour un bot du portefeuille, et leur version en
    une ligne pour un message trop long."""
    v = BotView(cfg, state, None)
    symbol = cfg.exchange.symbol
    price = fmt.price(v.price, cfg.quote) if v.price is not None else "prix inconnu"
    now = v.recul()
    facts = " ; ".join(x for x in (v.stop(compact=True), v.capital(compact=True)) if x)
    if now and round(now * 100, 1):
        facts += f", recul {loss(now)}"
    if state.pending:
        facts += " ; ORDRE EN SUSPENS"
    if state.halted:
        lines = [f"• {symbol} : ARRÊTÉ : {state.halt_reason}",
                 f"  Pour reprendre : {reset_command}",
                 f"  {price} ; {v.position(compact=True)} ; {facts}"] + [f"  {n}" for n in note_lines(notes or [])]
        short = f"• {symbol} : ARRÊTÉ ; {v.capital(compact=True)}"
        return lines, short
    lines = [f"• {symbol} : {price} ; {v.position(compact=True)}", f"  {facts[:1].upper()}{facts[1:]}"]
    if outlook:
        lines.append(f"  {outlook}")
    lines += [f"  {n}" for n in note_lines(notes or [])]
    held = "hors marché" if state.qty <= 0 else "en position"
    short = f"• {symbol} : {v.capital(compact=True)} ; {held}" + (" ; ORDRE EN SUSPENS" if state.pending else "")
    return lines, short


def fit(head: list[str], blocks: list[tuple[list[str], str]], limit: int = LIMIT,
        more: str = "python -m tradebot portfolio status", keep: list[bool] | None = None) -> str:
    """Le message complet s'il tient ; sinon le détail des seuls bots
    signalés par `keep` (ordre, arrêt, erreur) et une ligne pour les autres ;
    sinon une ligne par bot ; sinon les premières lignes et le nombre de
    bots omis. Jamais une ligne coupée."""
    full = "\n".join(head + [line for lines, _ in blocks for line in lines])
    if len(full) <= limit:
        return full
    note = f"(détails : {more})"
    tries = []
    if keep and any(keep) and not all(keep):
        tries.append([line for (lines, short), k in zip(blocks, keep) for line in (lines if k else [short])])
    tries.append([short for _, short in blocks])
    for body in tries:
        text = "\n".join(head + body + [note])
        if len(text) <= limit:
            return text
    shorts = tries[-1]
    out = list(head)
    for i, line in enumerate(shorts):
        left = len(shorts) - i
        tail = f"… et {left} autre{'s' if left > 1 else ''} bot{'s' if left > 1 else ''} : {more}"
        if len("\n".join(out + [line, tail])) > limit:
            out.append(tail)
            break
        out.append(line)
    return "\n".join(out)[:limit]
