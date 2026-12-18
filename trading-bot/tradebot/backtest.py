"""Moteur de backtest bougie par bougie.

Déroulé de chaque bougie i, dans l'ordre où les choses arrivent vraiment :

1. ouverture : exécution de l'ordre décidé à la clôture de i-1, au prix
   d'ouverture, plus le glissement (« slippage ») et les frais ;
2. pendant la bougie : si le plus bas touche le stop, vente au stop (ou à
   l'ouverture si le marché a ouvert en dessous : un stop ne protège pas d'un
   trou de cotation) ;
3. clôture : valorisation du portefeuille, puis la stratégie décide pour i+1
   en ne voyant que la ligne i.

Aucune décision n'utilise donc un prix qu'elle n'aurait pas connu.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from .risk import RiskLimits, plan_rebalance
from .strategies.base import Context, Signal, Strategy


@dataclass
class Costs:
    fee_rate: float = 0.004   # frais par ordre, en fraction du montant (0,40 %)
    slippage: float = 0.0005  # écart défavorable moyen entre prix visé et prix obtenu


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


def run_backtest(
    df: pd.DataFrame,
    strategy: Strategy,
    costs: Costs | None = None,
    limits: RiskLimits | None = None,
    starting_cash: float = 10_000.0,
    keep_signals: bool = False,
) -> BacktestResult:
    costs = costs or Costs()
    limits = limits or RiskLimits()
    data = strategy.prepare(df)
    n = len(data)
    if n <= strategy.warmup + 1:
        raise ValueError(
            f"Trop peu de bougies ({n}) : il en faut plus que la période de chauffe ({strategy.warmup})"
        )

    opens = data["open"].to_numpy()
    lows = data["low"].to_numpy()
    closes = data["close"].to_numpy()
    rows = data.to_dict("records")
    index = data.index

    cash, qty = float(starting_cash), 0.0
    stop: float | None = None
    pending: Signal | None = None
    memory: dict = {}
    equity = np.empty(n)
    exposure = np.empty(n)
    trades: list[dict] = []
    signals: list[Signal] = []
    start = strategy.warmup - 1  # première clôture où l'on décide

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

    for i in range(n):
        o, lo, c = opens[i], lows[i], closes[i]
        stopped = False

        # 1. Ordre décidé à la clôture précédente, exécuté à l'ouverture.
        if pending is not None:
            eq_open = cash + qty * o
            delta = plan_rebalance(pending.target_exposure, eq_open, qty * o, limits)
            if delta > 0:
                fill = simulate_buy(min(delta, cash), o, costs)
                cash -= fill.value + fill.fee
                qty += fill.qty
                record(i, fill, pending.reason)
            elif delta < 0:
                sell_qty = qty if pending.target_exposure == 0 else min(qty, -delta / o)
                fill = simulate_sell(sell_qty, o, costs)
                cash += fill.value - fill.fee
                qty -= fill.qty
                if qty * o < 1e-9 * max(eq_open, 1.0):
                    qty = 0.0
                record(i, fill, pending.reason)
            stop = pending.stop_price if qty > 0 else None

        # 2. Stop touché pendant la bougie.
        if qty > 0 and stop is not None and lo <= stop:
            fill = simulate_sell(qty, min(o, stop), costs)
            cash += fill.value - fill.fee
            qty = 0.0
            stop = None
            stopped = True
            record(i, fill, "stop déclenché")

        # 3. Clôture : valorisation puis décision pour la bougie suivante.
        equity[i] = cash + qty * c
        exposure[i] = (qty * c) / equity[i] if equity[i] > 0 else 0.0
        if i >= start:
            pending = strategy.decide(rows[i], Context(qty > 0, stopped, memory))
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
