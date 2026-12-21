"""Labo virtuel : plusieurs bots, plusieurs classes d'actifs, un tournoi honnête.

Pour chaque bot (un marché : bitcoin, S&P 500, EUR/USD...) :

1. chaque stratégie candidate est testée sur tout l'historique, avec les
   coûts de sa classe d'actifs ;
2. on retient celle qui a le meilleur ratio de Sharpe sur la période de
   sélection (avant `holdout_start`, la même pour toutes les candidates) —
   ou le choix a priori si l'historique est trop court, ou rien
   (liquidités) si aucune n'est assez bonne ;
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
from .config import _typed, typed_params, validate_costs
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


# Clés admises dans lab.yaml, section par section : une faute de frappe
# (« min_sharp ») changerait les règles du tournoi sans que rien ne se voie.
LAB_KEYS = ("starting_cash", "holdout_start", "min_selection_years", "min_sharpe", "report", "costs", "risk",
            "candidates", "bots", "portfolio", "benchmarks", "simulate")
BOT_KEYS = ("name", "symbol", "class", "file", "start", "default")
CANDIDATE_KEYS = ("name", "params")
PORTFOLIO_KEYS = ("start", "vol_window", "max_weight", "rebalance_cost")
BENCHMARK_KEYS = ("name", "weights")
SIMULATE_KEYS = ("enabled", "state_dir")


def _mapping(data: Any, where: str) -> dict[Any, Any]:
    """Un dictionnaire de lab.yaml (vide s'il est absent)."""
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ValueError(f"« {where} » : un dictionnaire (clé: valeur) est attendu, pas {data!r}")
    return data


def _section(data: Any, where: str, allowed: tuple[str, ...], required: tuple[str, ...] = ()) -> dict[str, Any]:
    """Une section de lab.yaml : un dictionnaire sans clé inconnue ni manquante."""
    data = _mapping(data, where)
    unknown = [str(k) for k in data if k not in allowed]
    if unknown:
        raise ValueError(f"Clé(s) inconnue(s) dans « {where} » : {', '.join(unknown)} "
                         f"(clés possibles : {', '.join(allowed)})")
    missing = [k for k in required if k not in data]
    if missing:
        raise ValueError(f"Clé(s) manquante(s) dans « {where} » : {', '.join(missing)}")
    return data


def _items(data: Any, where: str) -> list[tuple[str, Any]]:
    """Éléments d'une liste de lab.yaml, chacun avec son emplacement (nom, sinon rang)."""
    if data is None:
        return []
    if not isinstance(data, list):
        raise ValueError(f"« {where} » : une liste est attendue, pas {data!r}")
    out = []
    for i, item in enumerate(data, 1):
        name = item.get("name") if isinstance(item, dict) else None
        out.append((f"{where} › {name if name is not None else f'n° {i}'}", item))
    return out


def _candidate(d: Any, where: str = "stratégie") -> Candidate:
    d = _section(d, where, CANDIDATE_KEYS, required=("name",))
    if not isinstance(d["name"], str):  # sinon, pour une liste : « unhashable type: 'list' »
        raise ValueError(f"« {where} » › name : un nom de stratégie est attendu, pas {d['name']!r}")
    # Comme dans config.yaml : « allow_short: "false" » ou « non » serait vrai,
    # « sma: "200" » un message obscur.
    params = typed_params(d["name"], dict(_mapping(d.get("params"), f"{where} › params")), f"« {where} » › params › ")
    c = Candidate(d["name"], params)
    try:
        build_strategy(c.name, "1d", c.params)  # nom et paramètres valides ?
    except (ValueError, TypeError) as exc:  # stratégie ou paramètre inconnu : dire où
        raise ValueError(f"« {where} » : {exc}") from None
    return c


def _typed_section(cls, data: Any, where: str):
    """Section de coûts ou de limites, chaque valeur vérifiée d'après le type
    de sa valeur par défaut, comme dans config.yaml (« "0.2" » ou « 0,004 » :
    message clair, pas une erreur de comparaison)."""
    data = _section(data, where, tuple(cls.__dataclass_fields__))
    return cls(**{k: _typed(f"« {where} » › {k}", v, getattr(cls, k)) for k, v in data.items()})


def _costs(data: Any, where: str) -> Costs:
    """Coûts d'une classe d'actifs, vérifiés comme ceux de config.yaml (une
    faute de frappe comme « fee_rate: 0.8 », 80 % par ordre, serait acceptée)."""
    costs = _typed_section(Costs, data, where)
    validate_costs(costs, {k: f"« {where} » › {k}" for k in Costs.__dataclass_fields__})
    return costs


def _weights(data: Any, where: str, symbols: list[str]) -> dict[str, float]:
    """Poids d'une référence : des marchés du labo, avec des poids positifs."""
    weights = _mapping(data, where)
    unknown = [str(s) for s in weights if s not in symbols]
    if unknown:
        raise ValueError(f"Marché(s) inconnu(s) dans « {where} » : {', '.join(unknown)} "
                         f"(marchés du labo : {', '.join(symbols)})")
    bad = [f"{s} : {v!r}" for s, v in weights.items()
           if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0]
    if bad or not weights:
        raise ValueError(f"« {where} » : un poids positif par marché est attendu"
                         + (f" ({', '.join(bad)})" if bad else ""))
    return weights


def load_lab(path: str | Path) -> LabConfig:
    path = Path(path)
    top = path.name
    raw = _section(yaml.safe_load(path.read_text(encoding="utf-8")), top, LAB_KEYS)
    costs = {k: _costs(v, f"{top} › costs › {k}") for k, v in _mapping(raw.get("costs"), f"{top} › costs").items()}
    for k, v in COST_PRESETS.items():
        costs.setdefault(k, v)
    candidates = {
        k: [_candidate(c, where) for where, c in _items(v, f"{top} › candidates › {k}")]
        for k, v in _mapping(raw.get("candidates"), f"{top} › candidates").items()
    }
    bots = []
    for where, b in _items(raw.get("bots"), f"{top} › bots"):
        b = _section(b, where, BOT_KEYS, required=("name", "symbol", "class", "file"))
        spec = BotSpec(
            name=b["name"], symbol=b["symbol"], asset_class=b["class"], file=b["file"],
            start=b.get("start"), default=_candidate(b["default"], f"{where} › default") if b.get("default") else None,
        )
        if not candidates.get(spec.asset_class):
            raise ValueError(f"{spec.name} : aucune stratégie candidate pour la classe {spec.asset_class!r}")
        if spec.asset_class not in costs:
            raise ValueError(f"{spec.name} : coûts inconnus pour la classe {spec.asset_class!r}")
        bots.append(spec)
    if not bots:
        raise ValueError("Aucun bot dans le labo")
    limits = _typed_section(RiskLimits, raw.get("risk"), f"{top} › risk")
    limits.validate()
    starting_cash = _typed(f"« {top} » › starting_cash", raw.get("starting_cash", 10_000), 10_000.0)
    if not 0 < starting_cash < math.inf:
        raise ValueError(f"« {top} » › starting_cash doit être un montant positif, pas {starting_cash:g}")
    benchmarks = []
    symbols = [b.symbol for b in bots]
    for where, bench in _items(raw.get("benchmarks"), f"{top} › benchmarks"):
        bench = _section(bench, where, BENCHMARK_KEYS, required=("name", "weights"))
        # Une faute de frappe dans un marché ferait disparaître la référence.
        _weights(bench["weights"], f"{where} › weights", symbols)
        benchmarks.append(bench)
    return LabConfig(
        bots=bots,
        candidates=candidates,
        costs=costs,
        limits=limits,
        holdout_start=pd.Timestamp(str(raw.get("holdout_start", "2019-01-01")), tz="UTC"),
        starting_cash=starting_cash,
        min_selection_years=_typed(f"« {top} » › min_selection_years", raw.get("min_selection_years", 3), 3.0),
        min_sharpe=_typed(f"« {top} » › min_sharpe", raw.get("min_sharpe", 0.3), 0.3),
        report=raw.get("report", "reports/labo.html"),
        portfolio=_section(raw.get("portfolio"), f"{top} › portfolio", PORTFOLIO_KEYS),
        benchmarks=benchmarks,
        simulate=_section(raw.get("simulate"), f"{top} › simulate", SIMULATE_KEYS),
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
    # Début de la fenêtre de sélection, commune à toutes les candidates.
    selection_start: pd.Timestamp | None = None
    # Stratégie fixée d'avance (trop peu d'historique pour un tournoi) : son
    # Sharpe de sélection n'a rien décidé.
    a_priori: bool = False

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


def _entry(cand: Candidate, res: BacktestResult, sel_start: pd.Timestamp, holdout: pd.Timestamp) -> Entry:
    """Statistiques de sélection à partir de `sel_start` ; celles du test ne changent pas."""
    sel, test = split_periods(res.active_equity, holdout)
    return Entry(cand, res, period_stats(res, sel[sel.index >= sel_start]), period_stats(res, test))


def run_bot(spec: BotSpec, lab: LabConfig) -> BotResult:
    df = load_csv(lab.base_dir / spec.file)
    if spec.start:
        df = df[df.index >= pd.Timestamp(spec.start, tz="UTC")]
    costs = lab.costs[spec.asset_class]
    runs = []
    for cand in lab.candidates[spec.asset_class]:
        strat = build_strategy(cand.name, "1d", cand.params)
        runs.append((cand, run_backtest(df, strat, costs, lab.limits, starting_cash=lab.starting_cash)))
    # Toutes les candidates sont jugées sur la même fenêtre de sélection : à
    # partir du jour où la plus lente (la plus longue chauffe) peut agir. Des
    # Sharpe mesurés sur des périodes différentes ne se comparent pas.
    sel_start = max((res.active_equity.index[0] for _, res in runs), default=df.index[0])
    entries = [_entry(cand, res, sel_start, lab.holdout_start) for cand, res in runs]

    # Chaque candidate doit avoir assez d'historique actif avant le test.
    sel_years = min((e.selection.get("years", 0.0) for e in entries), default=0.0)
    data_years = max(0.0, (lab.holdout_start - df.index[0]).total_seconds() / (365.25 * 86400))
    chosen, reason, a_priori = None, "", False
    if sel_years < lab.min_selection_years:
        if spec.default is None:
            reason = f"seulement {_fr(data_years, 1)} an de données avant le test et pas de choix a priori : liquidités"
        else:
            chosen = next((e for e in entries if e.candidate == spec.default), None)
            if chosen is None:  # choix a priori hors de la liste des candidates
                strat = build_strategy(spec.default.name, "1d", spec.default.params)
                res = run_backtest(df, strat, costs, lab.limits, starting_cash=lab.starting_cash)
                chosen = _entry(spec.default, res, max(sel_start, res.active_equity.index[0]), lab.holdout_start)
                entries.append(chosen)
            reason = f"choix a priori : seulement {_fr(data_years, 1)} an de données avant le test, trop peu pour un tournoi"
            a_priori = True
    else:
        best = max(entries, key=lambda e: e.selection.get("sharpe", -math.inf))
        if best.selection.get("sharpe", -math.inf) < lab.min_sharpe:
            reason = (f"la meilleure candidate n'a fait que {_fr(best.selection.get('sharpe', float('nan')), 2)} "
                      f"de Sharpe en sélection (minimum {_fr(lab.min_sharpe, 1)}) : liquidités")
        else:
            chosen = best
            reason = f"meilleur Sharpe en sélection ({_fr(best.selection['sharpe'], 2)})"
    close = df["close"]
    return BotResult(spec, df, entries, chosen, reason, close / close.iloc[0] * lab.starting_cash,
                     selection_start=sel_start, a_priori=a_priori)


# --------------------------------------------------------------------------- #
# Portefeuille de bots
# --------------------------------------------------------------------------- #

def cap_weights(raw: pd.Series, max_weight: float) -> pd.Series:
    """Normalise des poids positifs à 1, aucun au-dessus de `max_weight` (le
    surplus est redistribué aux autres). Avec trop peu de courbes pour tout
    placer (moins de 1 / `max_weight`), chacune est plafonnée et le reste
    demeure en liquidités : la somme des poids est alors inférieure à 1."""
    w = raw / raw.sum()
    if max_weight <= 0:
        return w
    for _ in range(len(w) + 1):
        over = w > max_weight + 1e-12
        if not over.any():
            break
        excess = (w[over] - max_weight).sum()
        w[over] = max_weight
        free = ~over & (w < max_weight - 1e-12)
        if not free.any():
            break  # toutes au plafond : le surplus reste en liquidités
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
    charge_initial: bool = True,
    vol_source: dict[str, pd.Series] | None = None,
) -> Portfolio:
    """Combine des courbes de capital, revues le premier jour de chaque mois.

    * `fixed` : poids fixes (références) ; sinon parité de risque : poids
      inversement proportionnels à la volatilité des `vol_window` dernières
      séances de chaque courbe, connue à la date de révision (causal) ;
    * une courbe ne reçoit de poids qu'entre sa première et sa dernière
      date ; après la fin de ses données, elle est en liquidités jusqu'à la
      révision suivante, qui redistribue son capital ;
    * `max_weight` : plafond par courbe ; ce que le plafond empêche de placer
      reste en liquidités ;
    * `trade_cost` : coût proportionnel des montants déplacés entre courbes ;
    * `charge_initial` : faux quand chaque courbe paie elle-même ses frais
      d'entrée (capital d'une stratégie, achat-conservation frais compris) :
      la première répartition des liquidités est alors gratuite pour les
      courbes qui commencent ce jour-là, encore en liquidités (sinon ces
      frais seraient comptés deux fois). Une courbe déjà en route a payé son
      entrée avant la répartition : sa part paie le coût ;
    * `vol_source` : séries dont la volatilité fixe les poids de la parité
      de risque (le cours de chaque crypto, par exemple), à la place des
      courbes elles-mêmes.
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
        src = vol_source[k] if vol_source is not None else c
        own = src.pct_change().dropna()
        ppy = infer_periods_per_year(src.index, "1d")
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
                cost = float(sum(abs(target[k] - hold[k]) * trade_cost.get(k, 0.0) for k in names
                                 if charge_initial or weight_rows or first[k] < t))
                paid += cost
                total -= cost
                hold = (w * total).reindex(names, fill_value=0.0)
                # Part que le plafond laisse hors des courbes ; aucune quand les
                # poids font 1 (pas de reliquat d'arrondi gardé en liquidités).
                idle = 1.0 - float(w.sum())
                cash = total * idle if idle > 1e-9 else 0.0
                weight_rows.append(w.rename(t))
            else:
                cash, hold = total, hold * 0.0
        values[t_i] = hold.sum() + cash
    weights = pd.DataFrame(weight_rows).fillna(0.0) if weight_rows else pd.DataFrame()
    return Portfolio(pd.Series(values, index=calendar, name="equity"), weights, paid)


# --------------------------------------------------------------------------- #
# Labo complet
# --------------------------------------------------------------------------- #

# Écart de fin de données au-delà duquel une série est signalée : un mois,
# soit au moins une révision mensuelle du portefeuille manquée.
EARLY_END = pd.Timedelta(days=31)


@dataclass
class LabResult:
    config: LabConfig
    bots: list[BotResult]
    portfolio: Portfolio | None
    equal_weight: Portfolio | None
    benchmarks: dict[str, Portfolio]
    # Références de lab.yaml qui n'ont pas pu être calculées, avec la raison
    # (à dire là où les autres sont montrées, plutôt que de les taire).
    skipped: dict[str, str] = field(default_factory=dict)

    def active_bots(self) -> list[BotResult]:
        return [b for b in self.bots if b.active]

    @property
    def end(self) -> pd.Timestamp:
        """Dernière date du labo, tous marchés confondus."""
        return max(b.data.index[-1] for b in self.bots)

    def early_end(self, series: pd.Series) -> pd.Timestamp | None:
        """Dernière date d'une série qui s'arrête nettement avant les autres
        (plus de `EARLY_END`), sinon None : ses résultats ne couvrent pas
        toute la période annoncée, il faut le dire là où ils sont montrés."""
        if not len(series):
            return None
        last = series.index[-1]
        return last if self.end - last > EARLY_END else None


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
        # Un bot qui démarre le jour de la première répartition paie lui-même
        # son entrée ; un bot déjà en route l'a payée avant : elle est due ici.
        portfolio = combine(curves, start, lab.starting_cash, tcost, vol_window=int(pcfg.get("vol_window", 126)),
                            max_weight=float(pcfg.get("max_weight", 0.25)), charge_initial=False)
        equal = combine(curves, start, lab.starting_cash, tcost, fixed={k: 1.0 for k in curves},
                        charge_initial=False)

    by_symbol = {b.spec.symbol: b for b in bots}
    benchmarks, skipped = {}, {}
    for bench in lab.benchmarks:
        weights = bench["weights"]
        missing = [s for s in weights if s not in by_symbol]
        if missing:
            log.warning("Référence %s ignorée : %s absent du labo", bench["name"], missing)
            skipped[bench["name"]] = f"{', '.join(map(str, missing))} absent du labo"
            continue
        curves = {s: by_symbol[s].buy_hold for s in weights}
        # Une référence à poids fixes ne vaut que là où toutes ses composantes
        # ont des données : un « 60/40 » dont les obligations s'arrêtent
        # deviendrait sinon 100 % actions sans changer de nom.
        first = max(c.index[0] for c in curves.values())
        last = min(c.index[-1] for c in curves.values())
        if last <= max(start, first, lab.holdout_start):
            log.warning("Référence %s ignorée : ses composantes n'ont pas de période commune pendant le test",
                        bench["name"])
            skipped[bench["name"]] = "ses composantes n'ont pas de période commune pendant le test"
            continue
        curves = {s: c[c.index <= last] for s, c in curves.items()}
        tcost = {s: lab.costs[by_symbol[s].spec.asset_class].fee_rate + lab.costs[by_symbol[s].spec.asset_class].slippage
                 for s in weights}
        # Cours normalisés, sans frais : la première répartition paie l'entrée.
        benchmarks[bench["name"]] = combine(curves, max(start, first), lab.starting_cash, tcost, fixed=weights)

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
    return LabResult(lab, bots, portfolio, equal, benchmarks, skipped)


# --------------------------------------------------------------------------- #
# Le vrai bot comparé à son backtest
# --------------------------------------------------------------------------- #

# Tolérances : montant d'un ordre à 1 % du capital près (marge de frais du vrai
# bot, arrondis de quantité), prix à 0,1 % près (niveau du stop arrondi par
# la plateforme : quelques millionièmes), courbes de capital à 1 % près.
SIM_SIZE_TOL = 0.01
SIM_PRICE_TOL = 0.001
SIM_EQUITY_TOL = 0.01


@dataclass
class SimulationCheck:
    """Le vrai bot rejoué sur la plateforme virtuelle, comparé ordre par
    ordre à son jumeau en backtest."""

    bot_orders: int
    backtest_orders: int
    matching: int                    # ordres retrouvés à l'identique de part et d'autre
    first_gap: pd.Timestamp | None   # date du premier ordre sans équivalent
    equity_gap: float                # plus grand écart relatif entre les deux courbes de capital
    final_gap: float                 # écart relatif du capital final (bot / backtest - 1)
    errors: list[str]                # cycles du bot en erreur
    halted: str | None               # raison de l'arrêt du bot (coupe-circuit...)

    @property
    def identical(self) -> bool:
        """Mêmes ordres (nombre, sens, jour, quantité, prix) et même capital, aux tolérances près."""
        return self.matching == self.bot_orders == self.backtest_orders and self.equity_gap <= SIM_EQUITY_TOL

    def verdict(self, date_format: str = "%d/%m/%Y") -> str:
        if self.halted:
            text = f"coupe-circuit : {self.halted}"
        elif self.identical:
            text = "identiques"
        else:
            parts = []
            missing = max(self.bot_orders, self.backtest_orders) - self.matching
            if missing:
                parts.append(f"{missing} ordre(s) sans équivalent"
                             + (f", le premier le {self.first_gap.strftime(date_format)}"
                                if self.first_gap is not None else ""))
            if math.isnan(self.equity_gap):
                parts.append("courbes de capital sans date commune")
            elif self.equity_gap > SIM_EQUITY_TOL:
                parts.append(f"capital jusqu'à {_fr(self.equity_gap * 100, 1)} % d'écart")
            text = "différents : " + " ; ".join(parts)
        if self.errors:
            text += f" ; {len(self.errors)} cycle(s) en erreur"
        return text


def _journal_orders(journal: pd.DataFrame, index: pd.DatetimeIndex) -> list[tuple]:
    """Ordres du journal du bot, datés comme dans le backtest : un ordre au
    marché décidé à la clôture d'une bougie part à l'ouverture de la
    suivante ; un stop s'exécute pendant la bougie même."""
    out = []
    if not len(journal):
        return out
    for candle, side, qty, price, reason in zip(journal["candle"], journal["side"], journal["qty"],
                                                journal["price"], journal["reason"]):
        t = pd.Timestamp(candle) if isinstance(candle, str) and candle else pd.NaT
        stop = str(reason).startswith("stop déclenché")
        if not stop and not pd.isna(t):
            pos = int(index.searchsorted(t, side="right"))
            t = index[pos] if pos < len(index) else pd.NaT
        out.append((t, str(side), float(qty), float(price), stop))
    return out


def check_simulation(sim, twin: BacktestResult, index: pd.DatetimeIndex) -> SimulationCheck:
    """Compare le journal du vrai bot aux ordres du backtest : même nombre,
    et pour chacun même sens, même jour d'exécution, même nature (stop ou
    ordre au marché), montant et prix aux tolérances près ; puis le plus
    grand écart entre les deux courbes de capital."""
    bot = _journal_orders(sim.journal, index)
    t = twin.trades
    capital = twin.equity.reindex(t["time"]).to_numpy(float)  # capital du backtest le jour de chaque ordre
    bt = [(pd.Timestamp(time), str(side), float(qty), float(price), reason == "stop déclenché", float(eq))
          for time, side, qty, price, reason, eq in zip(t["time"], t["side"], t["qty"], t["price"], t["reason"],
                                                         capital)]
    used = [False] * len(bt)
    gaps, matching = [], 0
    for when, side, qty, price, stop in bot:
        hit = next((k for k, (when2, side2, qty2, price2, stop2, eq) in enumerate(bt)
                    if not used[k] and when2 == when and side2 == side and stop2 == stop
                    and abs(qty - qty2) * price2 <= SIM_SIZE_TOL * eq
                    and math.isclose(price, price2, rel_tol=SIM_PRICE_TOL)), None)
        if hit is None:
            gaps.append(when)
        else:
            used[hit] = True
            matching += 1
    gaps += [order[0] for order, u in zip(bt, used) if not u]
    dated = [g for g in gaps if not pd.isna(g)]
    a, b = sim.equity, twin.active_equity
    common = a.index.intersection(b.index)
    if len(common):
        equity_gap = float((a.loc[common] / b.loc[common] - 1).abs().max())
        final_gap = float(a.loc[common[-1]] / b.loc[common[-1]] - 1)
    else:
        equity_gap = final_gap = math.nan
    return SimulationCheck(len(bot), len(bt), matching, min(dated) if dated else None, equity_gap, final_gap,
                           list(sim.errors), sim.halted)


def _fr(v: float, digits: int) -> str:
    return f"{v:.{digits}f}".replace(".", ",").replace("-", "−")


def _slug(symbol: str) -> str:
    return "".join(ch if ch.isalnum() else "-" for ch in symbol).strip("-").lower()


def holdout_window(series: pd.Series, holdout: pd.Timestamp) -> pd.Series:
    return split_periods(series, holdout)[1]


def text_summary(res: LabResult) -> str:
    """Tableau texte pour le terminal."""
    lab = res.config
    lines = [f"Période de test : du {lab.holdout_start:%Y-%m-%d} au {res.end:%Y-%m-%d} "
             "(jamais vue lors de la sélection)\n"]
    head = f"{'Bot':<32}{'Stratégie retenue':<38}{'Sharpe sél.':>12}{'Sharpe test':>12}{'Rdt/an test':>12}{'Perte max':>11}"
    lines.append(head)
    lines.append("-" * len(head))
    for b in res.bots:
        name = f"{b.spec.name} ({b.spec.asset_class})"
        if not b.active:
            lines.append(f"{name:<32}{'— liquidités —':<38}   {b.reason}")
            continue
        e = b.chosen
        end = res.early_end(b.equity)
        sel = "—" if b.a_priori else f"{e.selection.get('sharpe', float('nan')):.2f}"
        lines.append(
            f"{name:<32}{e.candidate.label + (' (a priori)' if b.a_priori else ''):<38}{sel:>12}"
            f"{e.test.get('sharpe', float('nan')):>12.2f}{e.test.get('cagr', float('nan')) * 100:>11.1f}%"
            f"{e.test.get('max_drawdown', float('nan')) * 100:>10.1f}%"
            + (f"   test jusqu'au {end:%Y-%m-%d} (fin des données)" if end is not None else "")
        )
    if res.portfolio is not None:
        lines.append("")
        lines.append(f"{'Portefeuille / référence':<40}{'Sharpe test':>12}{'Rdt/an test':>12}{'Perte max':>11}")
        rows = {"Portefeuille des bots (parité de risque)": res.portfolio,
                "Portefeuille des bots (poids égaux)": res.equal_weight, **res.benchmarks}
        for name, p in rows.items():
            s = summarize(holdout_window(p.equity, lab.holdout_start), "1d")
            end = res.early_end(p.equity)
            lines.append(f"{name:<40}{s['sharpe']:>12.2f}{s['cagr'] * 100:>11.1f}%{s['max_drawdown'] * 100:>10.1f}%"
                         + (f"   jusqu'au {end:%Y-%m-%d}" if end is not None else ""))
        ended: dict[pd.Timestamp, list[str]] = {}
        for b in res.active_bots():
            stop = res.early_end(b.equity)
            if stop is not None:
                ended.setdefault(stop, []).append(b.spec.name)
        for stop, names in sorted(ended.items()):
            lines.append(f"{', '.join(names)} : plus de données après le {stop:%Y-%m-%d} ; dans les portefeuilles "
                         f"de bots, {'sa' if len(names) == 1 else 'leur'} part va aux autres bots à la révision suivante.")
    if res.skipped:
        if res.portfolio is None:
            lines.append("")
        lines += [f"Référence « {name} » non calculée : {why}." for name, why in res.skipped.items()]
    checks = [(b, check_simulation(*b.simulation, b.data.index)) for b in res.bots if b.simulation]
    if checks:
        lines.append("")
        lines.append("Le vrai bot sur la plateforme virtuelle, comparé à son backtest sur la période de test :")
        lines.append(f"{'Bot':<32}{'Ordres bot/backtest':>20}{'Identiques':>12}{'Écart de capital max':>22}   Verdict")
        for b, chk in checks:
            gap = "—" if math.isnan(chk.equity_gap) else f"{chk.equity_gap * 100:.1f}%"
            end = res.early_end(b.simulation[1].active_equity)
            lines.append(f"{b.spec.name:<32}{f'{chk.bot_orders}/{chk.backtest_orders}':>20}{chk.matching:>12}"
                         f"{gap:>22}   {chk.verdict('%Y-%m-%d')}"
                         + (f"   (jusqu'au {end:%Y-%m-%d}, fin des données)" if end is not None else ""))
    return "\n".join(lines)
