"""Balayage de paramètres et validation « walk-forward ».

Le walk-forward répond à la seule question qui compte : si l'on avait choisi
les paramètres avec les données disponibles à l'époque, qu'aurait-on gagné
ensuite ? On optimise sur une fenêtre d'apprentissage, on mesure sur la
période suivante, jamais vue, puis on décale d'un cran. Seules les périodes de
test entrent dans le résultat.

Les périodes de test forment un seul compte, comme un bot dont on changerait
les réglages à la clôture qui précède chaque période : la position passe
d'une période à l'autre, et chaque ordre (entrée, rééquilibrage au changement
de réglages) est payé dans la période de test où il a lieu.
"""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass
from typing import Any, Mapping

import numpy as np
import pandas as pd

from .backtest import Costs, run_backtest
from .config import typed_params
from .metrics import summarize
from .risk import RiskLimits
from .strategies import REGISTRY, build_strategy
from .strategies.base import Context, Signal, Strategy


def param_grid(grid: dict[str, list[Any]], strategy: str = "trend", base_params: dict[str, Any] | None = None,
               timeframe: str = "1d") -> list[dict[str, Any]]:
    """Toutes les combinaisons de la grille valides une fois complétées par
    `base_params` (les autres réglages, ceux qui serviront vraiment).

    Une stratégie, un nom de paramètre inconnus ou une valeur du mauvais type
    (faute de frappe dans la grille ou dans les réglages de base, « entry='abc' »)
    sont des erreurs, pas des combinaisons à sauter."""
    base_params = base_params or {}
    if strategy not in REGISTRY:
        build_strategy(strategy, timeframe)  # lève « Stratégie inconnue »
    unknown = (set(grid) | set(base_params)) - set(REGISTRY[strategy].defaults)
    if unknown:
        raise ValueError(f"Paramètre(s) inconnu(s) pour {strategy} : {sorted(unknown)}")
    base_params = typed_params(strategy, base_params, "réglage ")
    grid = {k: [typed_params(strategy, {k: v}, "grille ")[k] for v in values] for k, values in grid.items()}
    keys = list(grid)
    combos = []
    for values in itertools.product(*(grid[k] for k in keys)):
        params = dict(zip(keys, values))
        try:
            build_strategy(strategy, timeframe, {**base_params, **params})
        except ValueError:
            continue  # ex. fast >= slow
        combos.append(params)
    return combos


def _valid_combos(grid: dict[str, list[Any]], strategy: str, base_params: dict[str, Any],
                  timeframe: str) -> list[dict[str, Any]]:
    """`param_grid` ; si aucune combinaison n'est valide, l'erreur dit pourquoi
    (raison du rejet de la première, ex. un réglage de base invalide)."""
    combos = param_grid(grid, strategy, base_params, timeframe)
    if combos:
        return combos
    reason = ""
    for values in itertools.product(*grid.values()):
        try:
            build_strategy(strategy, timeframe, {**base_params, **dict(zip(grid, values))})
        except ValueError as exc:
            reason = f" ({exc})"
        break
    raise ValueError(f"Grille de paramètres vide ou entièrement invalide{reason}")


def sweep(
    df: pd.DataFrame,
    strategy: str,
    timeframe: str,
    grid: dict[str, list[Any]],
    costs: Costs | None = None,
    limits: RiskLimits | None = None,
    base_params: dict[str, Any] | None = None,
    starting_cash: float = 10_000.0,
) -> pd.DataFrame:
    """Résultats de chaque combinaison sur tout l'historique (sensibilité).

    Toutes sont mesurées sur la même période : à partir de la première clôture
    où la plus exigeante (la plus longue chauffe) peut décider. Chacune y
    démarre en liquidités ; sinon, une chauffe courte serait jugée sur des mois
    de plus, et donc sur un autre marché. Même compte (`starting_cash`) que le
    backtest : avec un plafond d'ordre, le résultat dépend de sa taille."""
    base_params = base_params or {}
    combos = _valid_combos(grid, strategy, base_params, timeframe)
    strategies = [build_strategy(strategy, timeframe, {**base_params, **p}) for p in combos]
    warm = max(s.warmup for s in strategies)
    start = df.index[warm - 1] if warm <= len(df) else None  # sinon run_backtest signale le manque
    rows = []
    for params, strat in zip(combos, strategies):
        res = run_backtest(df, strat, costs, limits, starting_cash=starting_cash, start_at=start)
        stats = summarize(res.active_equity, timeframe, res.trades, res.exposure)
        rows.append({**params, **stats})
    return pd.DataFrame(rows)


class ParameterSwitch(Strategy):
    """Stratégie qui change de réglages à des dates données (walk-forward).

    `plan` : liste de (date de la première décision, stratégie). Chaque jeu de
    paramètres garde sa propre mémoire, tenue à jour à CHAQUE clôture face au
    même compte, même quand il n'a pas la main : celui qui la reprend connaît
    l'état réel de la position (stop remonté, plus haut atteint, sens...),
    jamais un état figé depuis la dernière fois qu'il a servi."""

    name = "walk_forward"
    defaults: dict[str, Any] = {}

    def __init__(self, plan: list[tuple[pd.Timestamp, Strategy]], timeframe: str = "1d") -> None:
        if not plan:
            raise ValueError("Aucun jeu de paramètres à enchaîner")
        super().__init__(timeframe)
        self.plan = plan
        # Une instance (et une mémoire) par jeu de paramètres distinct.
        self.strategies: dict[str, Strategy] = {}
        for _, strat in plan:
            self.strategies.setdefault(strat.describe(), strat)

    @property
    def warmup(self) -> int:
        return max(s.warmup for s in self.strategies.values())

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        self._rows = {k: s.prepare(df).to_dict("records") for k, s in self.strategies.items()}
        self._memory: dict[str, dict] = {k: {} for k in self.strategies}
        # Réglages qui ont la main à chaque clôture : ceux de la dernière bascule passée.
        switches = pd.DatetimeIndex([t for t, _ in self.plan])
        which = np.searchsorted(switches, df.index, side="right") - 1
        self._active = [self.plan[max(int(j), 0)][1].describe() for j in which]
        out = df.copy()
        out["_bar"] = np.arange(len(df))
        return out

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        i = int(row["_bar"])
        chosen = None
        for key, strat in self.strategies.items():
            # Une stratégie acheteuse seulement ne connaît pas la vente à
            # découvert : face à une position courte, elle se voit sans
            # position (son signal, positif ou nul, fera racheter).
            position = ctx.position if ctx.position >= 0 or strat.allows_short else 0
            signal = strat.decide(self._rows[key][i],
                                  Context(position != 0, ctx.stopped_out, self._memory[key], position=position))
            if key == self._active[i]:
                chosen = signal
        return chosen

    def describe(self) -> str:
        return f"{self.name}({len(self.plan)} périodes)"


@dataclass
class WalkForwardResult:
    oos_equity: pd.Series        # stratégie, paramètres choisis à chaque fenêtre
    fixed_equity: pd.Series      # mêmes périodes, paramètres fixes par défaut
    benchmark_equity: pd.Series  # mêmes périodes, achat-conservation
    windows: pd.DataFrame        # paramètres retenus et résultats par fenêtre


# Mesures qu'on peut chercher à maximiser sur la période d'apprentissage.
OBJECTIVES = ("sharpe", "sortino", "calmar", "cagr")


def _objective(stats: dict[str, float], name: str) -> float:
    value = stats.get(name, float("nan"))
    if value is None or math.isnan(value):
        return -math.inf
    return value


def _window_return(curve: pd.Series, lo: int, hi: int) -> float:
    """Rendement des bougies lo à hi-1, depuis la clôture qui précède lo."""
    return float(curve.iloc[hi - 1] / curve.iloc[lo - 1] - 1)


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
    """Les trois courbes partent du même capital, en liquidités, à la clôture
    qui précède la première bougie de test : le premier jour de test et les
    frais d'entrée y sont comptés. Apprentissage et test simulent le même
    compte (`starting_cash`) : avec un plafond d'ordre, le résultat dépend de
    la taille du compte."""
    base_params = base_params or {}
    if objective not in OBJECTIVES:
        raise ValueError(f"Objectif inconnu : {objective!r} (au choix : {', '.join(OBJECTIVES)})")
    if train_bars < 2 or test_bars < 1:
        raise ValueError(f"Fenêtres trop courtes : il faut au moins 2 bougies d'apprentissage et 1 de test, "
                         f"pas {train_bars} et {test_bars}")
    combos = _valid_combos(grid, strategy, base_params, timeframe)
    # Référence à paramètres fixes : les réglages de base seuls, ceux qu'on
    # garderait sans optimiser. Vérifiée avant les longs calculs.
    try:
        fixed_strategy = build_strategy(strategy, timeframe, base_params)
    except ValueError as exc:
        raise ValueError(f"Les réglages de base servent de référence à paramètres fixes, et ils sont invalides "
                         f"({exc}) : complétez-les (--param ou config.yaml) ; la grille ne les remplace que "
                         f"pendant l'optimisation") from None
    # Historique de chauffe nécessaire au plus exigeant des jeux de paramètres.
    warm = max(build_strategy(strategy, timeframe, {**base_params, **p}).warmup for p in combos) + 1
    if len(df) < warm + train_bars + test_bars:
        raise ValueError("Historique trop court pour une seule fenêtre d'apprentissage + test")

    # 1. Choix des paramètres de chaque période de test, sur le seul passé.
    picks = []
    start = warm
    while start + train_bars + test_bars <= len(df):
        train_lo, test_lo = start, start + train_bars
        test_hi = test_lo + test_bars
        train_df = df.iloc[train_lo - warm: test_lo]
        best, best_score = None, -math.inf
        for params in combos:
            res = run_backtest(train_df, build_strategy(strategy, timeframe, {**base_params, **params}), costs, limits,
                               starting_cash=starting_cash)
            score = _objective(summarize(res.equity.iloc[warm:], timeframe), objective)
            if score > best_score:
                best, best_score = params, score
        if best is None:
            raise ValueError(f"Apprentissage du {df.index[train_lo]:%Y-%m-%d} au {df.index[test_lo - 1]:%Y-%m-%d} : "
                             f"aucun jeu de paramètres n'a de {objective} mesurable")
        picks.append((train_lo, test_lo, test_hi, best, best_score))
        start += test_bars

    # 2. Un seul compte pour toutes les périodes de test : les réglages changent
    #    à la clôture qui précède chaque période, l'éventuel rééquilibrage se
    #    fait (et se paie) à l'ouverture de sa première bougie.
    first_lo, last_hi = picks[0][1], picks[-1][2]
    span = df.iloc[:last_hi]
    t0 = df.index[first_lo - 1]
    switch = ParameterSwitch(
        [(df.index[lo - 1], build_strategy(strategy, timeframe, {**base_params, **best}))
         for _, lo, _, best, _ in picks],
        timeframe,
    )
    oos = run_backtest(span, switch, costs, limits, starting_cash=starting_cash, start_at=t0)
    fixed = run_backtest(span, fixed_strategy, costs, limits, starting_cash=starting_cash, start_at=t0)
    # Achat-conservation : entrée (et frais) à l'ouverture de la première bougie de test.
    bench = oos.benchmark

    windows = []
    for train_lo, test_lo, test_hi, best, best_score in picks:
        # La clôture qui précède la période sert de point de départ : son
        # premier jour est compté.
        test_stats = summarize(oos.equity.iloc[test_lo - 1: test_hi], timeframe)
        windows.append(
            {
                "train_start": df.index[train_lo].date(),
                "test_start": df.index[test_lo].date(),
                "test_end": df.index[test_hi - 1].date(),
                **best,
                f"train_{objective}": best_score,
                "test_return": test_stats.get("total_return"),
                "test_max_drawdown": test_stats.get("max_drawdown"),
                "fixed_return": _window_return(fixed.equity, test_lo, test_hi),
                "buy_hold_return": _window_return(bench, test_lo, test_hi),
            }
        )

    return WalkForwardResult(
        oos_equity=oos.equity.iloc[first_lo - 1:],
        fixed_equity=fixed.equity.iloc[first_lo - 1:],
        benchmark_equity=bench.iloc[first_lo - 1:],
        windows=pd.DataFrame(windows),
    )
