"""Moteur de backtest bougie par bougie.

Déroulé de chaque bougie i, dans l'ordre où les choses arrivent vraiment :

1. ouverture : exécution de l'ordre décidé à la clôture de i-1, au prix
   d'ouverture, plus le glissement (« slippage ») et les frais ; un achat ne
   dépasse pas `max_order_value`, comme dans le bot réel (qui complète alors
   sa position aux bougies suivantes) ;
2. pendant la bougie : si le stop est touché (plus bas pour une position
   acheteuse, plus haut pour une vente à découvert), sortie au stop, ou à
   l'ouverture si le marché a déjà sauté par-dessus : un stop ne protège pas
   d'un trou de cotation ;
3. clôture : frais de financement éventuels, valorisation du portefeuille,
   puis la stratégie décide pour i+1 en ne voyant que la ligne i.

Aucune décision n'utilise donc un prix qu'elle n'aurait pas connu.

Séries de clôtures seules (forex de la Réserve fédérale, voir
`sources.fx_from_closes`) : l'ouverture n'y est que la clôture précédente et
les plus haut et plus bas ne sont que le max et le min des deux. On ignore
tout du chemin entre deux cours : un stop franchi est donc exécuté au pire de
l'ouverture, du stop et de la clôture, c'est-à-dire au cours du jour s'il est
passé par-dessus le stop (hypothèse prudente). Ces séries sont reconnues à
leurs prix (`is_close_only`), pas à une étiquette que l'enregistrement en
CSV perdrait.

Les positions courtes (vente à découvert) ne servent qu'au labo et au
backtest, pour le forex et les contrats où c'est l'usage ; le bot réel reste
acheteur uniquement.

Ordres limites (`entry_orders="limit"`, pour étudier les frais « maker » ;
le bot réel ne passe que des ordres au marché) : l'ordre décidé à la clôture
de i-1 devient un ordre limite à ce cours de clôture, valable pendant la
bougie i seulement. Il n'est exécuté que si la bougie passe nettement au
travers (achat : plus bas ≤ limite × (1 − marge) ; vente : plus haut ≥
limite × (1 + marge)), au prix limite, aux frais « maker » et sans
glissement. Sinon, rien ne se passe et la stratégie décide de nouveau à la
clôture : elle repose l'ordre au nouveau cours tant qu'elle le demande. Les
stops restent des ordres stop au marché (frais « taker » et glissement). Si
le stop est touché pendant la bougie d'une vente limite, on suppose qu'il
passe avant elle (hypothèse prudente). Tant qu'une sortie ou un retournement
n'est pas exécuté, la position garde le stop déjà en place. Variante
`unfilled="market"` : un ordre limite non exécuté passe au marché à
l'ouverture suivante, à la place de la nouvelle décision (même exposition
visée, même stop), sauf si le stop s'est déclenché entre-temps.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import numpy as np
import pandas as pd

from .risk import RiskLimits, cap_order, plan_rebalance
from .strategies.base import Context, Signal, Strategy


@dataclass
class Costs:
    fee_rate: float = 0.008   # frais par ordre, en fraction du montant (0,80 % : Kraken, ordre au marché)
    slippage: float = 0.0005  # écart défavorable moyen entre prix visé et prix obtenu
    # Coûts annuels de portage, en fraction de la valeur de la position :
    # emprunt des titres vendus à découvert, ou « swap » du forex.
    short_rate: float = 0.0
    long_rate: float = 0.0


# Hypothèses de coûts prudentes par classe d'actifs (à ajuster à votre courtier).
COST_PRESETS: dict[str, Costs] = {
    # Plateforme crypto, premier palier de frais, ordres au marché : Kraken
    # facture 0,80 % depuis juillet 2026 (0,40 % pour un ordre limite).
    "crypto": Costs(fee_rate=0.008, slippage=0.0005),
    # ETF américains très liquides : courtage ~0,02 %, demi-écart ~0,03 %,
    # emprunt des titres ~1 %/an.
    "etf": Costs(fee_rate=0.0002, slippage=0.0003, short_rate=0.01),
    # Forex, paires majeures : écart de ~1 pip, commission, et un « swap »
    # forfaitaire de 1 %/an dans les deux sens (en réalité il dépend du
    # différentiel de taux et peut même rapporter).
    "forex": Costs(fee_rate=0.00005, slippage=0.0001, short_rate=0.01, long_rate=0.01),
}


# Types d'ordre du backtest, et sort d'un ordre limite non exécuté.
ENTRY_ORDERS = ("market", "limit")
UNFILLED = ("wait", "market")
# Frais « maker » (ordre limite qui attend dans le carnet) : Kraken, premier palier.
MAKER_FEE = 0.004
# Marge de franchissement exigée pour qu'un ordre limite soit exécuté.
LIMIT_MARGIN = 0.0005


def check_order_options(entry_orders: str = "market", maker_fee: float = MAKER_FEE,
                        limit_margin: float = LIMIT_MARGIN, unfilled: str = "wait",
                        labels: dict[str, str] | None = None) -> None:
    """Vérifie les réglages des ordres limites (`labels` : noms affichés,
    ex. les options de la ligne de commande)."""
    labels = labels or {}
    if entry_orders not in ENTRY_ORDERS:
        raise ValueError(f"{labels.get('entry_orders', 'entry_orders')} : « market » ou « limit », "
                         f"pas {entry_orders!r}")
    if unfilled not in UNFILLED:
        raise ValueError(f"{labels.get('unfilled', 'unfilled')} : « wait » ou « market », pas {unfilled!r}")
    checks = (("maker_fee", maker_fee, "0.004 pour 0,40 %"), ("limit_margin", limit_margin, "0.0005 pour 0,05 %"))
    for name, value, example in checks:
        if not 0 <= value < 0.05:
            raise ValueError(f"{labels.get(name, name)} doit être positif ou nul et inférieur à 0.05 "
                             f"(ex. {example}), pas {value!r}")


@dataclass
class Fill:
    side: str
    qty: float
    price: float
    fee: float

    @property
    def value(self) -> float:
        return self.qty * self.price


def simulate_buy(value: float, ref_price: float, costs: Costs) -> Fill:
    """Achat pour un montant total `value`, frais compris."""
    price = ref_price * (1 + costs.slippage)
    qty = value / (price * (1 + costs.fee_rate))
    return Fill("buy", qty, price, qty * price * costs.fee_rate)


def simulate_buy_qty(qty: float, ref_price: float, costs: Costs) -> Fill:
    """Achat d'une quantité donnée (rachat d'une vente à découvert)."""
    price = ref_price * (1 + costs.slippage)
    return Fill("buy", qty, price, qty * price * costs.fee_rate)


def simulate_sell(qty: float, ref_price: float, costs: Costs) -> Fill:
    price = ref_price * (1 - costs.slippage)
    return Fill("sell", qty, price, qty * price * costs.fee_rate)


@dataclass
class BacktestResult:
    equity: pd.Series
    exposure: pd.Series
    trades: pd.DataFrame
    benchmark: pd.Series
    start_index: int
    strategy: str
    timeframe: str
    costs: Costs
    signals: list[Signal] = field(default_factory=list, repr=False)
    # Ordres limites seulement (None au marché) : un ordre voulu par ligne,
    # voir `limit_order_summary`.
    limit_orders: pd.DataFrame | None = None

    @property
    def active_equity(self) -> pd.Series:
        """Capital à partir de la première bougie où la stratégie peut agir."""
        return self.equity.iloc[self.start_index:]

    @property
    def active_benchmark(self) -> pd.Series:
        return self.benchmark.iloc[self.start_index:]


def is_close_only(df: pd.DataFrame) -> bool:
    """Vrai pour une série de clôtures seules (voir `sources.fx_from_closes`) :
    au moins 3 bougies et, après la première, chaque ouverture égale à la
    clôture précédente, chaque plus haut au max(ouverture, clôture) et chaque
    plus bas au min(ouverture, clôture). De vraies bougies ne remplissent pas
    ces conditions à chaque bougie."""
    if len(df) < 3:
        return False
    o = df["open"].to_numpy(float)
    h = df["high"].to_numpy(float)
    lo = df["low"].to_numpy(float)
    c = df["close"].to_numpy(float)

    def same(a: np.ndarray, b: np.ndarray) -> bool:
        return bool(np.isclose(a, b, rtol=1e-9, atol=0.0).all())

    return (same(o[1:], c[:-1]) and same(h[1:], np.maximum(o[1:], c[1:]))
            and same(lo[1:], np.minimum(o[1:], c[1:])))


def run_backtest(
    df: pd.DataFrame,
    strategy: Strategy,
    costs: Costs | None = None,
    limits: RiskLimits | None = None,
    starting_cash: float = 10_000.0,
    keep_signals: bool = False,
    start_at: pd.Timestamp | None = None,
    close_only: bool | None = None,
    entry_orders: str = "market",
    maker_fee: float = MAKER_FEE,
    limit_margin: float = LIMIT_MARGIN,
    unfilled: str = "wait",
) -> BacktestResult:
    """`start_at` : première date où la stratégie a le droit d'agir (les
    bougies précédentes ne servent qu'à calculer ses indicateurs).

    `close_only` : série de clôtures seules, dont les stops franchis sont
    exécutés au pire de l'ouverture, du stop et de la clôture (None : déduit
    des prix par `is_close_only`).

    `entry_orders` : « market » (ordres au marché, comme le bot réel) ou
    « limit » (ordres limites, voir l'en-tête du module), avec les frais
    `maker_fee`, la marge de franchissement `limit_margin` et, pour un ordre
    limite non exécuté, `unfilled` : « wait » (la stratégie redécide à la
    clôture) ou « market » (ordre au marché à l'ouverture suivante)."""
    costs = costs or Costs()
    limits = limits or RiskLimits()
    check_order_options(entry_orders, maker_fee, limit_margin, unfilled)
    data = strategy.prepare(df)
    n = len(data)
    if n <= strategy.warmup + 1:
        raise ValueError(
            f"Trop peu de bougies ({n}) : il en faut au moins {strategy.warmup + 2} (période de chauffe de "
            f"{strategy.warmup}, puis deux clôtures)"
        )
    if close_only is None:
        close_only = is_close_only(data)

    opens = data["open"].to_numpy()
    highs = data["high"].to_numpy()
    lows = data["low"].to_numpy()
    closes = data["close"].to_numpy()
    rows = data.to_dict("records")
    index = data.index
    # Durée de chaque bougie en années, pour le portage (un week-end compte
    # trois jours, comme le « rollover » du forex).
    # (Calcul en secondes : pandas 3 ne stocke plus forcément les dates en ns.)
    elapsed = (index - index[0]).total_seconds().to_numpy()
    years = np.diff(elapsed, prepend=0.0) / (365.25 * 86_400)

    cash, qty = float(starting_cash), 0.0
    stop: float | None = None
    pending: Signal | None = None
    memory: dict = {}
    equity = np.empty(n)
    exposure = np.empty(n)
    trades: list[dict] = []
    signals: list[Signal] = []
    start = strategy.warmup - 1  # première clôture où l'on décide
    if start_at is not None:
        start = max(start, int(np.searchsorted(index, pd.Timestamp(start_at))))
    if start >= n - 1:
        raise ValueError("Aucune bougie après la date de départ demandée")

    # Ordres limites : frais « maker », sans glissement (le prix est celui de
    # l'ordre). Un « ordre voulu » regroupe les ordres limites successifs de
    # même sens, reposés à chaque clôture jusqu'à exécution ou abandon.
    limit_mode = entry_orders == "limit"
    maker = replace(costs, fee_rate=maker_fee, slippage=0.0)
    wanted: list[dict] = []
    intent: dict | None = None
    retry: Signal | None = None  # ordre limite manqué, à passer au marché (unfilled="market")

    def record(i: int, fill: Fill, reason: str) -> None:
        trades.append(
            {
                "time": index[i],
                "side": fill.side,
                "qty": fill.qty,
                "price": fill.price,
                "value": fill.value,
                "fee": fill.fee,
                "reason": reason,
            }
        )

    def dust(q: float, price: float, eq: float) -> bool:
        return abs(q) * price < 1e-9 * max(eq, 1.0)

    def plan(signal: Signal, px: float) -> tuple[float, float]:
        """Capital au prix `px`, et montant à acheter (> 0) ou à vendre (< 0)."""
        eq = cash + qty * px
        return eq, plan_rebalance(signal.target_exposure, eq, qty * px, limits)

    def execute(i: int, signal: Signal, px: float, eq: float, delta: float, fill_costs: Costs,
                reason: str) -> None:
        """Rééquilibrage vers `signal` au prix de référence `px`."""
        nonlocal cash, qty
        target = signal.target_exposure
        if delta > 0 and qty < 0:
            # Rachat d'une vente à découvert (en totalité si l'on sort ou
            # si l'on se retourne à l'achat).
            cover = -qty if target >= 0 else min(-qty, delta / px)
            fill = simulate_buy_qty(cover, px, fill_costs)
            cash -= fill.value + fill.fee
            qty += fill.qty
            if dust(qty, px, eq):
                qty = 0.0
            record(i, fill, reason)
            if target > 0 and qty == 0.0:
                value = min(cap_order(target * cash, limits), cash)
                if value >= limits.min_order_value:
                    fill = simulate_buy(value, px, fill_costs)
                    cash -= fill.value + fill.fee
                    qty += fill.qty
                    record(i, fill, reason)
        elif delta > 0:
            # Plafond d'ordre, comme le bot réel : l'achat est limité à
            # `max_order_value`, la position se complète aux bougies
            # suivantes (un rachat de vente à découvert n'est pas plafonné).
            # Plafond sous le minimum d'ordre : achat ignoré, comme en réel.
            value = min(cap_order(delta, limits), cash)
            if value >= limits.min_order_value:
                fill = simulate_buy(value, px, fill_costs)
                cash -= fill.value + fill.fee
                qty += fill.qty
                record(i, fill, reason)
        elif delta < 0 and qty > 0:
            sell_qty = qty if target <= 0 else min(qty, -delta / px)
            fill = simulate_sell(sell_qty, px, fill_costs)
            cash += fill.value - fill.fee
            qty -= fill.qty
            if dust(qty, px, eq):
                qty = 0.0
            record(i, fill, reason)
            if target < 0 and qty == 0.0:
                short_value = -target * cash
                if short_value >= limits.min_order_value:
                    fill = simulate_sell(short_value / px, px, fill_costs)
                    cash += fill.value - fill.fee
                    qty -= fill.qty
                    record(i, fill, reason)
        elif delta < 0:
            # Ouverture ou renforcement d'une vente à découvert.
            fill = simulate_sell(-delta / px, px, fill_costs)
            cash += fill.value - fill.fee
            qty -= fill.qty
            record(i, fill, reason)

    def close_intent(outcome: str, price: float = math.nan) -> None:
        nonlocal intent
        if intent is not None:
            wanted.append({**intent, "outcome": outcome, "price": price})
            intent = None

    def place_limit(i: int, signal: Signal, guard: float | None, hi: float, lo: float) -> None:
        """Ordre limite au cours de la clôture de la décision, valable pendant
        la bougie i, où le stop `guard` protège la position."""
        nonlocal intent, retry
        px = closes[i - 1]
        eq, delta = plan(signal, px)
        side = "buy" if delta > 0 else "sell"
        if intent is not None and (delta == 0 or intent["side"] != side):
            close_intent("missed")  # la stratégie ne le demande plus
        if delta == 0:
            return
        if intent is None:
            kind = "entry" if qty == 0 else "exit" if signal.target_exposure == 0 else "adjust"
            market = opens[i] * (1 + costs.slippage if side == "buy" else 1 - costs.slippage)
            intent = {"time": index[i], "side": side, "kind": kind, "candles": 0, "limit": px, "market": market}
        intent["candles"] += 1
        if side == "buy":
            touched = lo <= px * (1 - limit_margin)
            # Rachat d'une vente à découvert : un stop touché passe avant.
            stop_first = qty < 0 and guard is not None and hi >= guard
        else:
            touched = hi >= px * (1 + limit_margin)
            # Vente d'une position acheteuse : un stop touché passe avant.
            stop_first = qty > 0 and guard is not None and lo <= guard
        if touched and not stop_first:
            done = len(trades)
            execute(i, signal, px, eq, delta, maker, f"{signal.reason} (ordre limite)")
            if len(trades) > done:
                close_intent("maker", px)
            else:  # rien d'exécutable (ex. ordre sous le minimum) : pas un ordre voulu
                intent = None
        elif unfilled == "market" and not stop_first:
            retry = signal

    for i in range(n):
        o, hi, lo, c = opens[i], highs[i], lows[i], closes[i]
        stopped = False

        # 1. Ordre décidé à la clôture précédente : au marché, exécuté à
        # l'ouverture ; ordre limite, exécuté ou non pendant la bougie.
        if pending is not None and not limit_mode:
            eq, delta = plan(pending, o)
            execute(i, pending, o, eq, delta, costs, pending.reason)
            stop = pending.stop_price if qty != 0 else None
        elif pending is not None:
            fallback = retry is not None
            if fallback:
                # Ordre limite non exécuté à la bougie précédente : au marché,
                # à la place de la nouvelle décision.
                pending, retry = retry, None
            # Stop de la position détenue pendant la bougie : celui de la
            # stratégie si elle garde le même sens (et en donne un), sinon le
            # stop en place. Une sortie ou un retournement pas encore exécutés
            # gardent donc la protection de la position actuelle ; le stop
            # d'une position courte visée ne s'applique pas à une position
            # acheteuse (ni l'inverse).
            same_side = qty != 0 and np.sign(pending.target_exposure) == np.sign(qty)
            guard = pending.stop_price if same_side and pending.stop_price is not None else stop
            if fallback:
                eq, delta = plan(pending, o)
                done = len(trades)
                execute(i, pending, o, eq, delta, costs, f"{pending.reason} (au marché, ordre limite non exécuté)")
                if len(trades) > done:
                    intent["candles"] += 1
                    close_intent("market", trades[-1]["price"])
                else:
                    close_intent("missed")
            else:
                place_limit(i, pending, guard, hi, lo)
            # Position ouverte ou retournée pendant la bougie : stop de la stratégie.
            if qty == 0:
                stop = None
            elif np.sign(qty) == np.sign(pending.target_exposure) and pending.stop_price is not None:
                stop = pending.stop_price
            else:
                stop = guard

        # 2. Stop touché pendant la bougie. Clôtures seules : le seul cours
        # observé après le franchissement est celui du jour, s'il est passé
        # par-dessus le stop.
        if qty > 0 and stop is not None and lo <= stop:
            fill = simulate_sell(qty, min(o, stop, c) if close_only else min(o, stop), costs)
            cash += fill.value - fill.fee
            qty = 0.0
            stop = None
            stopped = True
            record(i, fill, "stop déclenché")
        elif qty < 0 and stop is not None and hi >= stop:
            fill = simulate_buy_qty(-qty, max(o, stop, c) if close_only else max(o, stop), costs)
            cash -= fill.value + fill.fee
            qty = 0.0
            stop = None
            stopped = True
            record(i, fill, "stop déclenché")
        if stopped and intent is not None:
            # Le stop a changé la position : l'ordre limite en attente n'a plus lieu d'être.
            close_intent("stopped")
            retry = None

        # 3. Portage, valorisation, puis décision pour la bougie suivante.
        if qty > 0 and costs.long_rate:
            cash -= qty * c * costs.long_rate * years[i]
        elif qty < 0 and costs.short_rate:
            cash -= -qty * c * costs.short_rate * years[i]
        equity[i] = cash + qty * c
        exposure[i] = (qty * c) / equity[i] if equity[i] > 0 else 0.0
        if i >= start:
            ctx = Context(qty != 0, stopped, memory, position=int(np.sign(qty)))
            pending = strategy.decide(rows[i], ctx)
            if keep_signals:
                signals.append(pending)
        else:
            pending = None
    close_intent("open")  # encore en attente à la fin des données

    # Référence : achat-conservation à la même date de départ, mêmes coûts.
    first = min(start + 1, n - 1)
    entry = opens[first] * (1 + costs.slippage) * (1 + costs.fee_rate)
    bench = np.full(n, float(starting_cash))
    bench[first:] = starting_cash * closes[first:] / entry

    trades_df = pd.DataFrame(trades, columns=["time", "side", "qty", "price", "value", "fee", "reason"])
    limit_orders = None
    if limit_mode:
        limit_orders = pd.DataFrame(wanted, columns=["time", "side", "kind", "candles", "limit", "market",
                                                     "outcome", "price"])
    return BacktestResult(
        equity=pd.Series(equity, index=index, name="equity"),
        exposure=pd.Series(exposure, index=index, name="exposure"),
        trades=trades_df,
        benchmark=pd.Series(bench, index=index, name="buy_hold"),
        start_index=start,
        strategy=strategy.describe(),
        timeframe=strategy.timeframe,
        costs=costs,
        signals=signals,
        limit_orders=limit_orders,
    )


def limit_order_summary(orders: pd.DataFrame, since: pd.Timestamp | None = None) -> dict[str, float]:
    """Bilan des ordres limites voulus (`BacktestResult.limit_orders`), à
    partir de `since` : combien ont été exécutés comme ordre limite
    (« maker »), au marché après un échec (`unfilled="market"`), abandonnés
    parce que la stratégie ne les demandait plus (« missed »), rendus inutiles
    par un stop déclenché (« stopped »), ou encore en attente à la fin.

    `candles` : nombre de bougies d'attente, 1 = exécuté pendant la bougie qui
    suit la décision (celle où l'ordre au marché l'aurait été, à
    l'ouverture). `price_gap` : écart moyen du prix obtenu avec celui de
    l'ordre au marché à la première bougie (glissement compris, hors frais),
    positif quand il est défavorable."""
    if since is not None:
        orders = orders[orders["time"] >= since]
    count = orders["outcome"].value_counts()
    closed = len(orders) - int(count.get("open", 0))
    filled = orders[orders["outcome"].isin(["maker", "market"])]
    maker = orders[orders["outcome"] == "maker"]
    sign = np.where(filled["side"] == "buy", 1.0, -1.0)
    entries = orders[(orders["kind"] == "entry") & (orders["outcome"] != "open")]
    return {
        "wanted": closed,
        "maker": int(count.get("maker", 0)),
        "market": int(count.get("market", 0)),
        "missed": int(count.get("missed", 0)),
        "stopped": int(count.get("stopped", 0)),
        "open": int(count.get("open", 0)),
        "maker_share": len(maker) / closed if closed else math.nan,
        "first_candle_share": float((maker["candles"] == 1).sum() / closed) if closed else math.nan,
        "avg_candles": float(maker["candles"].mean()) if len(maker) else math.nan,
        "price_gap": float((sign * (filled["price"] / filled["market"] - 1)).mean()) if len(filled) else math.nan,
        "entries": len(entries),
        "missed_entries": int((entries["outcome"] == "missed").sum()),
    }
