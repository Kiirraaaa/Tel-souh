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
"""

from __future__ import annotations

from dataclasses import dataclass, field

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
) -> BacktestResult:
    """`start_at` : première date où la stratégie a le droit d'agir (les
    bougies précédentes ne servent qu'à calculer ses indicateurs).

    `close_only` : série de clôtures seules, dont les stops franchis sont
    exécutés au pire de l'ouverture, du stop et de la clôture (None : déduit
    des prix par `is_close_only`)."""
    costs = costs or Costs()
    limits = limits or RiskLimits()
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

    for i in range(n):
        o, hi, lo, c = opens[i], highs[i], lows[i], closes[i]
        stopped = False

        # 1. Ordre décidé à la clôture précédente, exécuté à l'ouverture.
        if pending is not None:
            target = pending.target_exposure
            eq_open = cash + qty * o
            delta = plan_rebalance(target, eq_open, qty * o, limits)
            if delta > 0 and qty < 0:
                # Rachat d'une vente à découvert (en totalité si l'on sort ou
                # si l'on se retourne à l'achat).
                cover = -qty if target >= 0 else min(-qty, delta / o)
                fill = simulate_buy_qty(cover, o, costs)
                cash -= fill.value + fill.fee
                qty += fill.qty
                if dust(qty, o, eq_open):
                    qty = 0.0
                record(i, fill, pending.reason)
                if target > 0 and qty == 0.0:
                    value = min(cap_order(target * cash, limits), cash)
                    if value >= limits.min_order_value:
                        fill = simulate_buy(value, o, costs)
                        cash -= fill.value + fill.fee
                        qty += fill.qty
                        record(i, fill, pending.reason)
            elif delta > 0:
                # Plafond d'ordre, comme le bot réel : l'achat est limité à
                # `max_order_value`, la position se complète aux bougies
                # suivantes (un rachat de vente à découvert n'est pas plafonné).
                # Plafond sous le minimum d'ordre : achat ignoré, comme en réel.
                value = min(cap_order(delta, limits), cash)
                if value >= limits.min_order_value:
                    fill = simulate_buy(value, o, costs)
                    cash -= fill.value + fill.fee
                    qty += fill.qty
                    record(i, fill, pending.reason)
            elif delta < 0 and qty > 0:
                sell_qty = qty if target <= 0 else min(qty, -delta / o)
                fill = simulate_sell(sell_qty, o, costs)
                cash += fill.value - fill.fee
                qty -= fill.qty
                if dust(qty, o, eq_open):
                    qty = 0.0
                record(i, fill, pending.reason)
                if target < 0 and qty == 0.0:
                    short_value = -target * cash
                    if short_value >= limits.min_order_value:
                        fill = simulate_sell(short_value / o, o, costs)
                        cash += fill.value - fill.fee
                        qty -= fill.qty
                        record(i, fill, pending.reason)
            elif delta < 0:
                # Ouverture ou renforcement d'une vente à découvert.
                fill = simulate_sell(-delta / o, o, costs)
                cash += fill.value - fill.fee
                qty -= fill.qty
                record(i, fill, pending.reason)
            stop = pending.stop_price if qty != 0 else None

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

    # Référence : achat-conservation à la même date de départ, mêmes coûts.
    first = min(start + 1, n - 1)
    entry = opens[first] * (1 + costs.slippage) * (1 + costs.fee_rate)
    bench = np.full(n, float(starting_cash))
    bench[first:] = starting_cash * closes[first:] / entry

    trades_df = pd.DataFrame(trades, columns=["time", "side", "qty", "price", "value", "fee", "reason"])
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
    )
