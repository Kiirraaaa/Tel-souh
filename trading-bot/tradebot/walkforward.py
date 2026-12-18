"""Balayage de paramètres et validation « walk-forward ».

Le walk-forward répond à la seule question qui compte : si l'on avait choisi
les paramètres avec les données disponibles à l'époque, qu'aurait-on gagné
ensuite ? On optimise sur une fenêtre d'apprentissage, on mesure sur la
période suivante, jamais vue, puis on décale d'un cran. Seules les périodes de
test entrent dans le résultat.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass
from typing import Any

import pandas as pd

from .backtest import Costs, run_backtest
from .metrics import summarize
from .risk import RiskLimits
from .strategies import REGISTRY, build_strategy


def param_grid(grid: dict[str, list[Any]], strategy: str = "trend") -> list[dict[str, Any]]:
    """Toutes les combinaisons valides de la grille."""
    keys = list(grid)
    combos = []
    for values in itertools.product(*(grid[k] for k in keys)):
        params = dict(zip(keys, values))
        try:
            REGISTRY[strategy](**params)
        except ValueError:
            continue  # ex. fast >= slow
        combos.append(params)
    return combos


def sweep(
    df: pd.DataFrame,
    strategy: str,
    timeframe: str,
    grid: dict[str, list[Any]],
    costs: Costs | None = None,
    limits: RiskLimits | None = None,
    base_params: dict[str, Any] | None = None,
) -> pd.DataFrame:
    """Résultats de chaque combinaison sur tout l'historique (sensibilité)."""
    rows = []
    for params in param_grid(grid, strategy):
        full = {**(base_params or {}), **params}
        res = run_backtest(df, build_strategy(strategy, timeframe, full), costs, limits)
        stats = summarize(res.active_equity, timeframe, res.trades, res.exposure)
        rows.append({**params, **stats})
    return pd.DataFrame(rows)


@dataclass
class WalkForwardResult:
    oos_equity: pd.Series        # stratégie, paramètres choisis à chaque fenêtre
    fixed_equity: pd.Series      # mêmes périodes, paramètres fixes par défaut
    benchmark_equity: pd.Series  # mêmes périodes, achat-conservation
    windows: pd.DataFrame        # paramètres retenus et résultats par fenêtre


def _objective(stats: dict[str, float], name: str) -> float:
    value = stats.get(name, float("nan"))
    if value is None or math.isnan(value):
        return -math.inf
    return value


def _chain(returns: list[pd.Series], start_value: float) -> pd.Series:
    r = pd.concat(returns)
    return start_value * (1 + r).cumprod()


def walk_forward(
    df: pd.DataFrame,
    strategy: str,
    timeframe: str,
    grid: dict[str, list[Any]],
    train_bars: int,
    test_bars: int,
    costs: Costs | None = None,
    limits: RiskLimits | None = None,
    objective: str = "sharpe",
    base_params: dict[str, Any] | None = None,
    starting_cash: float = 10_000.0,
) -> WalkForwardResult:
    combos = param_grid(grid, strategy)
    if not combos:
        raise ValueError("Grille de paramètres vide ou entièrement invalide")
    base_params = base_params or {}
    # Historique de chauffe nécessaire au plus exigeant des jeux de paramètres.
    warm = max(build_strategy(strategy, timeframe, {**base_params, **p}).warmup for p in combos) + 1
    if len(df) < warm + train_bars + test_bars:
        raise ValueError("Historique trop court pour une seule fenêtre d'apprentissage + test")

    fixed = run_backtest(df, build_strategy(strategy, timeframe, base_params), costs, limits)
    fixed_rets = fixed.equity.pct_change()
    bench_rets = fixed.benchmark.pct_change()

    oos, fixed_parts, bench_parts, windows = [], [], [], []
    start = warm
    while start + train_bars + test_bars <= len(df):
        train_lo, test_lo = start, start + train_bars
        test_hi = test_lo + test_bars
        train_df = df.iloc[train_lo - warm: test_lo]
        best, best_score = None, -math.inf
        for params in combos:
            res = run_backtest(train_df, build_strategy(strategy, timeframe, {**base_params, **params}), costs, limits)
            score = _objective(summarize(res.equity.iloc[warm:], timeframe), objective)
            if score > best_score:
                best, best_score = params, score

        test_df = df.iloc[test_lo - warm: test_hi]
        res = run_backtest(test_df, build_strategy(strategy, timeframe, {**base_params, **best}), costs, limits)
        rets = res.equity.pct_change().iloc[warm:]
        oos.append(rets)
        fixed_parts.append(fixed_rets.loc[rets.index])
        bench_parts.append(bench_rets.loc[rets.index])
        test_stats = summarize(starting_cash * (1 + rets).cumprod(), timeframe)
        windows.append(
            {
                "train_start": df.index[train_lo].date(),
                "test_start": df.index[test_lo].date(),
                "test_end": df.index[test_hi - 1].date(),
                **best,
                f"train_{objective}": best_score,
                "test_return": test_stats.get("total_return"),
                "test_max_drawdown": test_stats.get("max_drawdown"),
                "fixed_return": float((1 + fixed_parts[-1]).prod() - 1),
                "buy_hold_return": float((1 + bench_parts[-1]).prod() - 1),
            }
        )
        start += test_bars

    return WalkForwardResult(
        oos_equity=_chain(oos, starting_cash),
        fixed_equity=_chain(fixed_parts, starting_cash),
        benchmark_equity=_chain(bench_parts, starting_cash),
        windows=pd.DataFrame(windows),
    )
