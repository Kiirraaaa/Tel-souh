"""Labo virtuel : plusieurs bots, plusieurs classes d'actifs, un tournoi honnête.

Pour chaque bot (un marché : bitcoin, S&P 500, EUR/USD...) :

1. chaque stratégie candidate est testée sur tout l'historique, avec les
   coûts de sa classe d'actifs ;
2. on retient celle qui a le meilleur ratio de Sharpe sur la période de
   sélection (avant `holdout_start`) — ou le choix a priori si l'historique
   est trop court, ou rien (liquidités) si aucune n'est assez bonne ;
3. on la juge sur la période de test, jamais vue pendant la sélection.

Les bots retenus forment ensuite un portefeuille (parité de risque, revu
chaque mois), comparé à des références simples. Enfin, le vrai bot
(`Trader`) est rejoué sur la plateforme virtuelle pour les bots acheteurs.
"""

from __future__ import annotations

import logging
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import yaml

from .backtest import COST_PRESETS, BacktestResult, Costs, run_backtest
from .data import load_csv
from .metrics import summarize
from .risk import RiskLimits
from .strategies import build_strategy
from .strategies.tsmom import new_month_flags
from .timeframes import infer_periods_per_year

log = logging.getLogger(__name__)

CLASS_LABELS = {"crypto": "Crypto", "etf": "Actions et ETF", "forex": "Forex"}

STRATEGY_LABELS = {
    "donchian": "Canal de Donchian 55/20",
    "tsmom": "Momentum 12 mois",
    "sma_filter": "Moyenne 200 jours (Faber)",
    "rsi2": "RSI(2) de Connors",
    "buy_hold": "Achat-conservation",
    "trend": "Croisement de moyennes",
}


def strategy_label(name: str, params: dict[str, Any]) -> str:
    label = STRATEGY_LABELS.get(name, name)
    if params.get("allow_short"):
        label += " (achat/vente)"
    return label


# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #

@dataclass
class Candidate:
    name: str
    params: dict[str, Any] = field(default_factory=dict)

    @property
    def label(self) -> str:
        return strategy_label(self.name, self.params)


@dataclass
class BotSpec:
    name: str
    symbol: str
    asset_class: str
    file: str
    start: str | None = None
    default: Candidate | None = None


@dataclass
class LabConfig:
    bots: list[BotSpec]
    candidates: dict[str, list[Candidate]]
    costs: dict[str, Costs]
    limits: RiskLimits
    holdout_start: pd.Timestamp
    starting_cash: float = 10_000.0
    min_selection_years: float = 3.0
    min_sharpe: float = 0.3
    report: str = "reports/labo.html"
    portfolio: dict[str, Any] = field(default_factory=dict)
    benchmarks: list[dict[str, Any]] = field(default_factory=list)
    simulate: dict[str, Any] = field(default_factory=dict)
    base_dir: Path = Path(".")


def _candidate(d: dict[str, Any]) -> Candidate:
    c = Candidate(d["name"], dict(d.get("params") or {}))
    build_strategy(c.name, "1d", c.params)  # nom et paramètres valides ?
    return c


def load_lab(path: str | Path) -> LabConfig:
    path = Path(path)
    raw = yaml.safe_load(path.read_text()) or {}
    costs = {k: Costs(**v) for k, v in (raw.get("costs") or {}).items()}
    for k, v in COST_PRESETS.items():
        costs.setdefault(k, v)
    candidates = {k: [_candidate(c) for c in v] for k, v in (raw.get("candidates") or {}).items()}
    bots = []
    for b in raw.get("bots") or []:
        spec = BotSpec(
            name=b["name"], symbol=b["symbol"], asset_class=b["class"], file=b["file"],
            start=b.get("start"), default=_candidate(b["default"]) if b.get("default") else None,
        )
        if spec.asset_class not in candidates:
            raise ValueError(f"{spec.name} : aucune stratégie candidate pour la classe {spec.asset_class!r}")
        if spec.asset_class not in costs:
            raise ValueError(f"{spec.name} : coûts inconnus pour la classe {spec.asset_class!r}")
        bots.append(spec)
    if not bots:
        raise ValueError("Aucun bot dans le labo")
    limits = RiskLimits(**(raw.get("risk") or {}))
    limits.validate()
    return LabConfig(
        bots=bots,
        candidates=candidates,
        costs=costs,
        limits=limits,
        holdout_start=pd.Timestamp(str(raw.get("holdout_start", "2019-01-01")), tz="UTC"),
        starting_cash=float(raw.get("starting_cash", 10_000)),
        min_selection_years=float(raw.get("min_selection_years", 3)),
        min_sharpe=float(raw.get("min_sharpe", 0.3)),
        report=raw.get("report", "reports/labo.html"),
        portfolio=raw.get("portfolio") or {},
        benchmarks=raw.get("benchmarks") or [],
        simulate=raw.get("simulate") or {},
        base_dir=path.resolve().parent,
    )


# --------------------------------------------------------------------------- #
# Tournoi
# --------------------------------------------------------------------------- #

def split_periods(equity: pd.Series, holdout: pd.Timestamp) -> tuple[pd.Series, pd.Series]:
    """Sélection (avant holdout) et test (à partir du dernier point avant holdout,
    pour compter le rendement du premier jour de test)."""
    sel = equity[equity.index < holdout]
    test = equity[equity.index >= holdout]
    if len(sel) and len(test):
        test = pd.concat([sel.iloc[-1:], test])
    return sel, test


def period_stats(res: BacktestResult, equity: pd.Series) -> dict[str, float]:
    if len(equity) < 20:
        return {}
    return summarize(equity, "1d", res.trades, res.exposure)


@dataclass
class Entry:
    candidate: Candidate
    result: BacktestResult
    selection: dict[str, float]
    test: dict[str, float]


@dataclass
class BotResult:
    spec: BotSpec
    data: pd.DataFrame
    entries: list[Entry]
    chosen: Entry | None
    reason: str
    buy_hold: pd.Series  # cours normalisé (référence « ne rien faire de malin »)
    simulation: Any = None

    @property
    def active(self) -> bool:
        return self.chosen is not None

    @property
    def equity(self) -> pd.Series:
        return self.chosen.result.active_equity if self.chosen else pd.Series(dtype=float)

    @property
    def best_in_test(self) -> Entry | None:
        scored = [e for e in self.entries if e.test]
        return max(scored, key=lambda e: e.test["sharpe"]) if scored else None


def run_bot(spec: BotSpec, lab: LabConfig) -> BotResult:
    df = load_csv(lab.base_dir / spec.file)
    if spec.start:
        df = df[df.index >= pd.Timestamp(spec.start, tz="UTC")]
    costs = lab.costs[spec.asset_class]
    entries = []
    for cand in lab.candidates[spec.asset_class]:
        strat = build_strategy(cand.name, "1d", cand.params)
        res = run_backtest(df, strat, costs, lab.limits, starting_cash=lab.starting_cash)
        sel, test = split_periods(res.active_equity, lab.holdout_start)
        entries.append(Entry(cand, res, period_stats(res, sel), period_stats(res, test)))

    # Chaque candidate doit avoir assez d'historique actif avant le test.
    sel_years = min((e.selection.get("years", 0.0) for e in entries), default=0.0)
    data_years = max(0.0, (lab.holdout_start - df.index[0]).total_seconds() / (365.25 * 86400))
    chosen, reason = None, ""
    if sel_years < lab.min_selection_years:
        if spec.default is None:
            reason = f"seulement {_fr(data_years, 1)} an de données avant le test et pas de choix a priori : liquidités"
        else:
            chosen = next((e for e in entries if e.candidate == spec.default), None)
            if chosen is None:  # choix a priori hors de la liste des candidates
                strat = build_strategy(spec.default.name, "1d", spec.default.params)
                res = run_backtest(df, strat, costs, lab.limits, starting_cash=lab.starting_cash)
                sel, test = split_periods(res.active_equity, lab.holdout_start)
                chosen = Entry(spec.default, res, period_stats(res, sel), period_stats(res, test))
                entries.append(chosen)
            reason = f"choix a priori : seulement {_fr(data_years, 1)} an de données avant le test, trop peu pour un tournoi"
    else:
        best = max(entries, key=lambda e: e.selection.get("sharpe", -math.inf))
        if best.selection.get("sharpe", -math.inf) < lab.min_sharpe:
            reason = (f"la meilleure candidate n'a fait que {_fr(best.selection.get('sharpe', float('nan')), 2)} "
                      f"de Sharpe en sélection (minimum {_fr(lab.min_sharpe, 1)}) : liquidités")
        else:
            chosen = best
            reason = f"meilleur Sharpe en sélection ({_fr(best.selection['sharpe'], 2)})"
    close = df["close"]
    return BotResult(spec, df, entries, chosen, reason, close / close.iloc[0] * lab.starting_cash)


# --------------------------------------------------------------------------- #
# Portefeuille de bots
# --------------------------------------------------------------------------- #

def cap_weights(raw: pd.Series, max_weight: float) -> pd.Series:
    """Normalise des poids positifs à 1, aucun au-dessus de `max_weight` (le
    surplus est redistribué aux autres)."""
    w = raw / raw.sum()
    if max_weight <= 0 or max_weight * len(w) < 1:
        return w
    for _ in range(len(w)):
        over = w > max_weight + 1e-12
        if not over.any():
            break
        excess = (w[over] - max_weight).sum()
        w[over] = max_weight
        free = ~over & (w < max_weight)
        w[free] += excess * w[free] / w[free].sum()
    return w


@dataclass
class Portfolio:
    equity: pd.Series
    weights: pd.DataFrame  # poids retenus à chaque révision mensuelle
    costs_paid: float


def combine(
    curves: dict[str, pd.Series],
    start: pd.Timestamp,
    starting_cash: float,
    trade_cost: dict[str, float] | None = None,
    fixed: dict[str, float] | None = None,
    vol_window: int = 126,
    max_weight: float = 0.0,
    vol_floor: float = 0.02,
) -> Portfolio:
    """Combine des courbes de capital, revues le premier jour de chaque mois.

    * `fixed` : poids fixes (références) ; sinon parité de risque : poids
      inversement proportionnels à la volatilité des `vol_window` dernières
      séances de chaque courbe, connue à la date de révision (causal) ;
    * une courbe ne reçoit de poids qu'entre sa première et sa dernière
      date ; après la fin de ses données, elle est en liquidités jusqu'à la
      révision suivante, qui redistribue son capital ;
    * `trade_cost` : coût proportionnel des montants déplacés entre courbes.
    """
    trade_cost = trade_cost or {}
    calendar = pd.DatetimeIndex(sorted(set().union(*(c.index for c in curves.values()))))
    calendar = calendar[calendar >= start]
    prices = pd.DataFrame({k: c.reindex(calendar).ffill() for k, c in curves.items()})
    rets = prices.pct_change(fill_method=None).fillna(0.0)
    first = {k: c.index[0] for k, c in curves.items()}
    last = {k: c.index[-1] for k, c in curves.items()}
    vols = {}
    for k, c in curves.items():
        own = c.pct_change().dropna()
        ppy = infer_periods_per_year(c.index, "1d")
        vols[k] = (own.rolling(vol_window, min_periods=vol_window // 2).std() * math.sqrt(ppy)).reindex(
            calendar, method="ffill"
        )
    rebalance = new_month_flags(calendar)

    names = list(curves)
    hold = pd.Series(0.0, index=names)
    cash = float(starting_cash)  # capital non alloué (aucune courbe disponible)
    values, weight_rows = np.empty(len(calendar)), []
    paid = 0.0
    for t_i, t in enumerate(calendar):
        hold = hold * (1 + rets.loc[t])
        total = hold.sum() + cash
        if t_i == 0 or rebalance.iloc[t_i]:
            alive = [k for k in names if first[k] <= t <= last[k] and not math.isnan(prices.at[t, k])]
            if fixed is not None:
                alive = [k for k in alive if fixed.get(k, 0) > 0]
                raw = pd.Series({k: fixed[k] for k in alive}, dtype=float)
            else:
                alive = [k for k in alive if not math.isnan(vols[k].get(t, np.nan))]
                raw = pd.Series({k: 1 / max(vols[k][t], vol_floor) for k in alive}, dtype=float)
            if len(raw):
                w = cap_weights(raw, max_weight if fixed is None else 0.0)
                target = (w * total).reindex(names, fill_value=0.0)
                cost = float(sum(abs(target[k] - hold[k]) * trade_cost.get(k, 0.0) for k in names))
                paid += cost
                total -= cost
                hold = (w * total).reindex(names, fill_value=0.0)
                cash = 0.0
                weight_rows.append(w.rename(t))
            else:
                cash, hold = total, hold * 0.0
        values[t_i] = hold.sum() + cash
    weights = pd.DataFrame(weight_rows).fillna(0.0) if weight_rows else pd.DataFrame()
    return Portfolio(pd.Series(values, index=calendar, name="equity"), weights, paid)


# --------------------------------------------------------------------------- #
# Labo complet
# --------------------------------------------------------------------------- #

@dataclass
class LabResult:
    config: LabConfig
    bots: list[BotResult]
    portfolio: Portfolio | None
    equal_weight: Portfolio | None
    benchmarks: dict[str, Portfolio]

    def active_bots(self) -> list[BotResult]:
        return [b for b in self.bots if b.active]


def run_lab(lab: LabConfig, simulate: bool | None = None, progress=print) -> LabResult:
    bots = []
    for spec in lab.bots:
        progress(f"  {CLASS_LABELS.get(spec.asset_class, spec.asset_class)} · {spec.name} : "
                 f"{len(lab.candidates[spec.asset_class])} stratégies")
        bots.append(run_bot(spec, lab))

    pcfg = lab.portfolio
    start = pd.Timestamp(str(pcfg.get("start", "2006-01-01")), tz="UTC")
    active = [b for b in bots if b.active]
    portfolio = equal = None
    if active:
        curves = {b.spec.symbol: b.equity for b in active}
        tcost = {b.spec.symbol: (lab.costs[b.spec.asset_class].fee_rate + lab.costs[b.spec.asset_class].slippage)
                 if pcfg.get("rebalance_cost", True) else 0.0 for b in active}
        portfolio = combine(curves, start, lab.starting_cash, tcost, vol_window=int(pcfg.get("vol_window", 126)),
                            max_weight=float(pcfg.get("max_weight", 0.25)))
        equal = combine(curves, start, lab.starting_cash, tcost, fixed={k: 1.0 for k in curves})

    by_symbol = {b.spec.symbol: b for b in bots}
    benchmarks = {}
    for bench in lab.benchmarks:
        weights = bench["weights"]
        missing = [s for s in weights if s not in by_symbol]
        if missing:
            log.warning("Référence %s ignorée : %s absent du labo", bench["name"], missing)
            continue
        curves = {s: by_symbol[s].buy_hold for s in weights}
        tcost = {s: lab.costs[by_symbol[s].spec.asset_class].fee_rate + lab.costs[by_symbol[s].spec.asset_class].slippage
                 for s in weights}
        benchmarks[bench["name"]] = combine(curves, start, lab.starting_cash, tcost, fixed=weights)

    do_sim = lab.simulate.get("enabled", True) if simulate is None else simulate
    if do_sim:
        from .virtual import simulate as run_sim

        root = lab.base_dir / lab.simulate.get("state_dir", "state/labo")
        for b in active:
            if b.chosen.result.exposure.min() < 0 or b.spec.asset_class == "forex":
                continue  # le bot réel n'achète qu'au comptant
            if b.data.index[-1] < lab.holdout_start + pd.Timedelta(days=30):
                continue  # pas assez de données après la date de test
            progress(f"  Plateforme virtuelle · {b.spec.name} : le vrai bot rejoue la période de test")
            c = b.chosen.candidate
            costs = lab.costs[b.spec.asset_class]
            sim = run_sim(b.data, c.name, c.params, costs, lab.limits, root / _slug(b.spec.symbol),
                          capital=lab.starting_cash, symbol=b.spec.symbol, start=lab.holdout_start)
            twin = run_backtest(b.data, build_strategy(c.name, "1d", c.params), costs, lab.limits,
                                starting_cash=lab.starting_cash, start_at=lab.holdout_start)
            b.simulation = (sim, twin)
    return LabResult(lab, bots, portfolio, equal, benchmarks)


def _fr(v: float, digits: int) -> str:
    return f"{v:.{digits}f}".replace(".", ",").replace("-", "−")


def _slug(symbol: str) -> str:
    return "".join(ch if ch.isalnum() else "-" for ch in symbol).strip("-").lower()


def holdout_window(series: pd.Series, holdout: pd.Timestamp) -> pd.Series:
    return split_periods(series, holdout)[1]


def text_summary(res: LabResult) -> str:
    """Tableau texte pour le terminal."""
    lab = res.config
    lines = [f"Période de test : à partir du {lab.holdout_start:%Y-%m-%d} (jamais vue lors de la sélection)\n"]
    head = f"{'Bot':<32}{'Stratégie retenue':<38}{'Sharpe sél.':>12}{'Sharpe test':>12}{'Rdt/an test':>12}{'Perte max':>11}"
    lines.append(head)
    lines.append("-" * len(head))
    for b in res.bots:
        name = f"{b.spec.name} ({b.spec.asset_class})"
        if not b.active:
            lines.append(f"{name:<32}{'— liquidités —':<38}   {b.reason}")
            continue
        e = b.chosen
        lines.append(
            f"{name:<32}{e.candidate.label:<38}{e.selection.get('sharpe', float('nan')):>12.2f}"
            f"{e.test.get('sharpe', float('nan')):>12.2f}{e.test.get('cagr', float('nan')) * 100:>11.1f}%"
            f"{e.test.get('max_drawdown', float('nan')) * 100:>10.1f}%"
        )
    if res.portfolio is not None:
        lines.append("")
        lines.append(f"{'Portefeuille / référence':<40}{'Sharpe test':>12}{'Rdt/an test':>12}{'Perte max':>11}")
        rows = {"Portefeuille des bots (parité de risque)": res.portfolio,
                "Portefeuille des bots (poids égaux)": res.equal_weight, **res.benchmarks}
        for name, p in rows.items():
            s = summarize(holdout_window(p.equity, lab.holdout_start), "1d")
            lines.append(f"{name:<40}{s['sharpe']:>12.2f}{s['cagr'] * 100:>11.1f}%{s['max_drawdown'] * 100:>10.1f}%")
    return "\n".join(lines)
