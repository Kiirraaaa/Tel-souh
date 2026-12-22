"""Test de robustesse : les stratégies crypto du labo, réglages FIXES, sur tout
un univers de cryptos tel qu'on pouvait le voir à une date passée.

Pourquoi : le labo n'a testé la stratégie que sur le bitcoin et l'ether, les
deux survivants les plus connus. Juger une stratégie sur les gagnants que l'on
connaît aujourd'hui gonfle les résultats : c'est le biais du survivant.

Ici, l'univers est choisi par une règle mécanique, sans le recul : à chaque
date de départ (un premier du mois ; le 1er janvier dans univers.yaml), les
`size` paires en USDT les plus échangées sur Binance pendant le mois
précédent (volume en USDT), hors stablecoins, devises, jetons à effet de
levier et jetons « enveloppés ». Les perdantes restent dans le test : retirées
de la cote, renommées, suspendues ou effondrées (Terra/LUNA, FTX/FTT...).

Règles, fixées avant de regarder les résultats :

* la première stratégie de la liste est celle du bot ; les autres sont là pour
  comparaison, avec les réglages du labo, et les mêmes coûts ;
* une crypto quitte le test à sa dernière cotation avant une interruption de
  plus de `max_gap_days` jours (retrait de la cote, suspension, changement de
  nom) : on la suppose vendue à ce dernier cours, hypothèse optimiste quand
  l'arrêt est brutal ;
* panier : parts égales entre les cryptos encore cotées, revues chaque mois,
  frais des montants déplacés inclus ;
* deux repères sans stratégie, sur les mêmes cryptos : l'achat-conservation
  (parts égales au départ, jamais rééquilibrées ; une crypto retirée de la
  cote est vendue une fois, à son dernier cours, puis reste en liquidités) et
  les parts égales revues chaque mois.
"""

from __future__ import annotations

import io
import json
import logging
import math
import re
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import requests
import yaml

from .backtest import COST_PRESETS, BacktestResult, Costs, run_backtest
from .config import _section as config_section
from .config import validate_costs
from .data import BINANCE_BASE_URLS, _parse_binance_csv, _to_frame, load_csv, save_csv
from .lab import Candidate, Portfolio, _candidate, _fr, combine
from .metrics import summarize
from .risk import RiskLimits
from .strategies import build_strategy

log = logging.getLogger(__name__)

# Liste publique de l'archive (API S3) : le site data.binance.vision s'en sert.
LISTING_URL = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision"

# Ce qui n'est pas une « crypto à suivre » : stablecoins et devises (un dollar
# reste un dollar), jetons enveloppés (copie d'une autre crypto).
DEFAULT_EXCLUDE = [
    "USDC", "BUSD", "TUSD", "PAX", "USDP", "USDS", "USDSB", "DAI", "FDUSD", "UST", "USTC", "USDE",
    "PYUSD", "XUSD", "USD1", "RLUSD", "BFUSD", "AEUR", "EURI", "EUR", "GBP", "AUD", "BRL", "TRY",
    "RUB", "UAH", "NGN", "ZAR", "IDRT", "BIDR", "BVND", "SUSD", "WBTC", "WBETH", "BETH", "STETH",
]
LEVERAGED = ("UP", "DOWN", "BULL", "BEAR")
MONTHS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre",
          "novembre", "décembre")


# --------------------------------------------------------------------------- #
# Configuration
# --------------------------------------------------------------------------- #

@dataclass
class UniverseConfig:
    strategies: list[Candidate]
    costs: Costs
    limits: RiskLimits
    vintages: list[pd.Timestamp]
    size: int = 20
    quote: str = "USDT"
    exclude: list[str] = field(default_factory=lambda: list(DEFAULT_EXCLUDE))
    max_gap_days: int = 7
    starting_cash: float = 10_000.0
    end: pd.Timestamp | None = None
    data_dir: Path = Path("data/univers")
    report: str = "reports/univers.html"
    base_dir: Path = Path(".")
    # « Combien de cryptos ? » : tailles de panier à comparer (vide : pas
    # d'étude), et fenêtre de la volatilité de la pondération inverse.
    basket_sizes: list[int] = field(default_factory=list)
    inverse_vol_days: int = 90

    @property
    def selection_path(self) -> Path:
        return self.data_dir / "univers.json"


def load_universe_config(path: str | Path) -> UniverseConfig:
    path = Path(path)
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    strategies = [_candidate(s) for s in raw.get("strategies") or []]
    if not strategies:
        raise ValueError("Aucune stratégie dans la configuration de l'univers")
    vintages = [pd.Timestamp(str(v), tz="UTC") for v in raw.get("vintages") or []]
    if not vintages:
        raise ValueError("Aucune date de départ (vintages) dans la configuration")
    if any(v.day != 1 for v in vintages):
        raise ValueError("Chaque date de départ doit être un premier du mois (classement sur le mois précédent)")
    limits = RiskLimits(**(raw.get("risk") or {}))
    limits.validate()
    base = path.resolve().parent
    size = int(raw.get("size", 20))
    if size < 2:
        raise ValueError("size : au moins 2 cryptos par univers")
    sizes = raw.get("basket_sizes") or []
    if not isinstance(sizes, list) or any(isinstance(n, bool) or not isinstance(n, int) or n < 1 for n in sizes):
        raise ValueError("basket_sizes : une liste de nombres de cryptos (entiers, 1 ou plus), "
                         "par exemple [1, 2, 3, 5, 10, 20]")
    if any(n > size for n in sizes):
        raise ValueError(f"basket_sizes : au plus size ({size}) cryptos par panier")
    inverse_vol_days = raw.get("inverse_vol_days", 90)
    if isinstance(inverse_vol_days, bool) or not isinstance(inverse_vol_days, int) or inverse_vol_days < 10:
        raise ValueError("inverse_vol_days : un nombre entier de jours, 10 ou plus (90 par exemple)")
    costs = COST_PRESETS["crypto"]
    if raw.get("costs"):
        # Vérifiés comme dans config.yaml : clés connues, nombres, et frais
        # plausibles (« fee_rate: 0.8 » ferait 80 % par ordre).
        costs = config_section(Costs, raw["costs"], "costs")
        validate_costs(costs)
    return UniverseConfig(
        strategies=strategies,
        costs=costs,
        limits=limits,
        vintages=sorted(vintages),
        size=size,
        quote=str(raw.get("quote", "USDT")),
        exclude=[str(x).upper() for x in raw.get("exclude", DEFAULT_EXCLUDE)],
        max_gap_days=int(raw.get("max_gap_days", 7)),
        starting_cash=float(raw.get("starting_cash", 10_000)),
        end=pd.Timestamp(str(raw["end"]), tz="UTC") if raw.get("end") else None,
        data_dir=base / raw.get("data_dir", "data/univers"),
        report=raw.get("report", "reports/univers.html"),
        base_dir=base,
        basket_sizes=sorted(set(sizes)),
        inverse_vol_days=inverse_vol_days,
    )


# --------------------------------------------------------------------------- #
# Archive Binance : liste des paires, volumes mensuels, historiques
# --------------------------------------------------------------------------- #

def _s3_list(session: requests.Session, prefix: str, pattern: str) -> list[str]:
    """Liste paginée de l'archive (API S3 publique)."""
    out, marker = [], None
    while True:
        params = {"prefix": prefix, "delimiter": "/"}
        if marker:
            params["marker"] = marker
        resp = session.get(LISTING_URL, params=params, timeout=60)
        resp.raise_for_status()
        text = resp.text
        found = re.findall(pattern, text)
        out += found
        if "<IsTruncated>true</IsTruncated>" not in text or not found:
            return out
        nxt = re.search(r"<NextMarker>([^<]+)</NextMarker>", text)
        marker = nxt.group(1) if nxt else prefix + found[-1] + ("/" if pattern.endswith("/</Prefix>") else "")


def list_symbols(session: requests.Session) -> list[str]:
    prefix = "data/spot/monthly/klines/"
    return _s3_list(session, prefix, rf"<Prefix>{prefix}([^<]+)/</Prefix>")


def list_months(session: requests.Session, symbol: str, timeframe: str = "1d") -> list[str]:
    prefix = f"data/spot/monthly/klines/{symbol}/{timeframe}/"
    keys = _s3_list(session, prefix, rf"<Key>{re.escape(prefix)}([^<]+\.zip)</Key>")
    return sorted(m.group(1) for k in keys if (m := re.search(r"-(\d{4}-\d{2})\.zip$", k)))


def _get(session: requests.Session, path: str, cache: Path) -> bytes | None:
    """Fichier de l'archive, avec cache disque ; None s'il n'existe pas."""
    if cache.exists():
        data = cache.read_bytes()
        return data or None  # fichier vide : « n'existe pas », déjà vérifié
    last: Exception | None = None
    for attempt in range(3):
        # Adresse officielle d'abord, puis le même stockage en accès direct.
        for base in BINANCE_BASE_URLS:
            try:
                resp = session.get(f"{base}/{path}", timeout=30)
            except requests.RequestException as exc:
                last = exc
                continue
            if resp.status_code == 404:
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_bytes(b"")
                return None
            if resp.ok and resp.content[:4] == b"PK\x03\x04":
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_bytes(resp.content)
                return resp.content
            # Page d'erreur ou réponse tronquée : jamais mise en cache.
            last = RuntimeError(f"HTTP {resp.status_code}" if not resp.ok else "la réponse n'est pas un fichier zip")
        time.sleep(1 + attempt)
    raise RuntimeError(f"Téléchargement impossible : {path}") from last


def _unzip_text(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        return zf.read(zf.namelist()[0]).decode()


def month_quote_volume(content: bytes) -> float:
    """Volume en devise de cotation (8e colonne des fichiers Binance)."""
    total = 0.0
    for line in _unzip_text(content).splitlines():
        parts = line.split(",")
        if len(parts) > 7 and parts[0].strip().isdigit():
            total += float(parts[7])
    return total


def ranking_month(date: pd.Timestamp) -> str:
    """Mois du classement d'un départ, en toutes lettres : celui qui le précède."""
    prev = date - pd.Timedelta(days=1)
    return f"{MONTHS[prev.month - 1]} {prev.year}"


def eligible(symbol: str, quote: str, bases: set[str], exclude: set[str]) -> bool:
    if not symbol.endswith(quote):
        return False
    base = symbol[: -len(quote)]
    if not base or base in exclude:
        return False
    # Jetons à effet de levier (BTCUP, ETHDOWN...) : le suffixe accolé à une
    # crypto existante, ou seul (BULL et BEAR, jetons 3x sur le bitcoin). JUP,
    # par exemple, reste éligible.
    for suffix in LEVERAGED:
        if base.endswith(suffix) and (base == suffix or base[: -len(suffix)] in bases):
            return False
    return True


def select_universe(date: pd.Timestamp, cfg: UniverseConfig, session: requests.Session,
                    symbols: list[str], progress=print) -> list[dict[str, Any]]:
    """Les `size` paires les plus échangées le mois précédant `date`."""
    prev = (date - pd.Timedelta(days=1)).strftime("%Y-%m")
    quote = cfg.quote
    bases = {s[: -len(quote)] for s in symbols if s.endswith(quote)}
    exclude = set(cfg.exclude)
    candidates = [s for s in symbols if eligible(s, quote, bases, exclude)]
    cache = cfg.data_dir / "raw"

    def volume(sym: str) -> tuple[str, float | None]:
        name = f"{sym}-1d-{prev}.zip"
        content = _get(session, f"data/spot/monthly/klines/{sym}/1d/{name}", cache / name)
        return sym, month_quote_volume(content) if content else None

    progress(f"  {date:%Y-%m-%d} : volumes de {prev} pour {len(candidates)} paires en {quote}...")
    with ThreadPoolExecutor(8) as pool:
        vols = [(s, v) for s, v in pool.map(volume, candidates) if v]
    vols.sort(key=lambda x: -x[1])
    return [{"symbol": s, "volume": v} for s, v in vols[: cfg.size]]


def download_history(symbol: str, cfg: UniverseConfig, session: requests.Session) -> Path:
    months = list_months(session, symbol)
    if not months:
        raise RuntimeError(f"Aucun historique pour {symbol}")
    cache = cfg.data_dir / "raw"
    paths = [(f"data/spot/monthly/klines/{symbol}/1d/{symbol}-1d-{m}.zip", cache / f"{symbol}-1d-{m}.zip")
             for m in months]
    with ThreadPoolExecutor(8) as pool:
        contents = list(pool.map(lambda p: _get(session, *p), paths))
    rows: list[list[float]] = []
    for content in contents:
        if content:
            rows += _parse_binance_csv(_unzip_text(content).encode())
    out = cfg.data_dir / f"{symbol}-1d.csv"
    save_csv(_to_frame(rows), out)
    return out


def rank_universe(date: pd.Timestamp, cfg: UniverseConfig, progress=print) -> list[dict[str, Any]]:
    """Classement d'un départ à venir (le 1er janvier prochain, par exemple) :
    les `size` paires les plus échangées le mois précédent, mêmes règles que
    le test. Sert à revoir la liste du portefeuille, sans rien calculer."""
    if date.day != 1:
        raise ValueError("La date du classement doit être un premier du mois (classement sur le mois précédent)")
    prev = (date - pd.Timedelta(days=1)).strftime("%Y-%m")
    with requests.Session() as session:
        # Mois pas encore publié (ou pas fini) : arrêt avant tout
        # téléchargement, car un fichier absent est mis en cache comme
        # « n'existe pas » et fausserait le classement pour de bon.
        months = list_months(session, f"BTC{cfg.quote}")
        if months and prev not in months:
            raise ValueError(f"L'archive Binance de {ranking_month(date)} n'est pas encore publiée : "
                             "réessayez dans quelques jours")
        progress("Liste des paires de l'archive Binance...")
        return select_universe(date, cfg, session, list_symbols(session), progress)


def rank_text(date: pd.Timestamp, coins: list[dict[str, Any]], cfg: UniverseConfig) -> str:
    lines = [f"Les {len(coins)} paires en {cfg.quote} les plus échangées en {ranking_month(date)} "
             "(Binance, hors stablecoins, devises, jetons enveloppés et à effet de levier) :"]
    for k, c in enumerate(coins, start=1):
        sym = c["symbol"]
        name = sym[: -len(cfg.quote)] if sym.endswith(cfg.quote) else sym
        vol = f"{c['volume'] / 1e6:,.0f}".replace(",", " ")
        lines.append(f"{k:>3}. {name:<10}{vol:>12} M {cfg.quote}")
    lines.append("Les N premières forment le portefeuille (N : voir « Combien de cryptos ? »). Avant de changer de "
                 "bots, « portfolio check » confirme que chaque paire existe sur la plateforme : certaines ne sont "
                 "pas offertes partout. Ce classement peut aussi contenir des jetons absents de la liste "
                 "d'exclusion, à écarter : actions ou or « tokenisés », stablecoins récents.")
    return "\n".join(lines)


def selection_rules(cfg: UniverseConfig) -> dict[str, Any]:
    """Les réglages de univers.yaml qui décident du choix d'un univers,
    enregistrés avec lui dans `univers.json`."""
    return {"size": cfg.size, "quote": cfg.quote, "exclude": sorted(set(cfg.exclude))}


# Un choix enregistré sans ses règles (univers.json d'avant leur
# enregistrement) a été fait avec les règles par défaut : 20 paires en USDT,
# liste d'exclusion DEFAULT_EXCLUDE (inchangée depuis la création du test).
# Ce sont celles de univers.yaml, qui n'a pas de clé « exclude » : un tel
# fichier reste valable sans nouveau téléchargement.
LEGACY_RULES: dict[str, Any] = {"size": 20, "quote": "USDT", "exclude": sorted(set(DEFAULT_EXCLUDE))}


def prepare_data(cfg: UniverseConfig, refresh: bool = False, progress=print) -> dict[str, dict[str, Any]]:
    """Choisit les univers puis télécharge l'historique de leurs cryptos.

    Le choix est enregistré dans `univers.json`, avec ses règles : relancer
    l'analyse ne télécharge plus rien. Un départ dont les règles ont changé
    dans univers.yaml (size, quote, exclude) est choisi de nouveau, lui seul
    (les volumes mensuels déjà lus restent en cache)."""
    selection = load_selection(cfg)
    rules = selection_rules(cfg)
    with requests.Session() as session:
        missing = [v for v in cfg.vintages
                   if f"{v:%Y-%m-%d}" not in selection or selection[f"{v:%Y-%m-%d}"]["rules"] != rules]
        if missing or refresh:
            progress("Liste des paires de l'archive Binance...")
            symbols = list_symbols(session)
            for v in (cfg.vintages if refresh else missing):
                selection[f"{v:%Y-%m-%d}"] = {"rules": rules,
                                              "coins": select_universe(v, cfg, session, symbols, progress)}
            cfg.data_dir.mkdir(parents=True, exist_ok=True)
            cfg.selection_path.write_text(json.dumps(selection, indent=1))
        wanted = sorted({c["symbol"] for v in cfg.vintages for c in selection[f"{v:%Y-%m-%d}"]["coins"]})
        todo = [s for s in wanted if refresh or not (cfg.data_dir / f"{s}-1d.csv").exists()]
        for k, sym in enumerate(todo, start=1):
            progress(f"  historique {k}/{len(todo)} : {sym}")
            download_history(sym, cfg, session)
    return selection


def load_selection(cfg: UniverseConfig) -> dict[str, dict[str, Any]]:
    """Départ -> {"rules": règles du choix, "coins": cryptos choisies}."""
    if not cfg.selection_path.exists():
        return {}
    raw = json.loads(cfg.selection_path.read_text(encoding="utf-8"))
    return {date: {"rules": LEGACY_RULES, "coins": entry} if isinstance(entry, list) else entry
            for date, entry in raw.items()}


def listed_segment(df: pd.DataFrame, start: pd.Timestamp, max_gap_days: int) -> pd.DataFrame:
    """Cotation continue autour de `start` : s'arrête à la première
    interruption de plus de `max_gap_days` jours (retrait, suspension, nom
    repris par un autre actif)."""
    gaps = df.index.to_series().diff() > pd.Timedelta(days=max_gap_days)
    seg_id = gaps.cumsum()
    # Segment en cours au départ : celui de la dernière bougie avant `start`
    # (ou de la première après, si la crypto est cotée pendant le mois).
    before = seg_id[df.index < start]
    sid = before.iloc[-1] if len(before) else seg_id.iloc[0]
    return df[seg_id == sid]


# --------------------------------------------------------------------------- #
# Calcul
# --------------------------------------------------------------------------- #

@dataclass
class CoinRun:
    candidate: Candidate
    result: BacktestResult
    equity: pd.Series
    stats: dict[str, float]
    # Achat-conservation de la même crypto sur la période de cette stratégie
    # (chaque stratégie a sa propre période de chauffe).
    bh_stats: dict[str, float] = field(default_factory=dict)


@dataclass
class CoinResult:
    symbol: str
    volume: float
    data: pd.DataFrame
    runs: list[CoinRun | None]  # une par stratégie (None : historique trop court)
    buy_hold: pd.Series
    buy_hold_stats: dict[str, float]
    delisted: bool = False
    skipped: str = ""

    @property
    def name(self) -> str:
        return self.symbol[:-4] if self.symbol.endswith("USDT") else self.symbol

    @property
    def start(self) -> pd.Timestamp | None:
        return self.buy_hold.index[0] if len(self.buy_hold) else None

    @property
    def end(self) -> pd.Timestamp | None:
        return self.buy_hold.index[-1] if len(self.buy_hold) else None


@dataclass
class VintageResult:
    date: pd.Timestamp
    coins: list[CoinResult]
    baskets: dict[str, Portfolio]  # libellé -> panier (stratégies, puis les deux repères sans stratégie)
    end: pd.Timestamp

    def tested(self) -> list[CoinResult]:
        return [c for c in self.coins if not c.skipped]


BUY_HOLD = "Achat-conservation"
EQUAL_WEIGHT = "Parts égales sans stratégie (revues chaque mois)"


def run_coin(symbol: str, volume: float, cfg: UniverseConfig, start: pd.Timestamp,
             data_end: pd.Timestamp) -> CoinResult:
    full = load_csv(cfg.data_dir / f"{symbol}-1d.csv")
    if cfg.end is not None:
        full = full[full.index <= cfg.end]
    df = listed_segment(full, start, cfg.max_gap_days)
    empty = pd.Series(dtype=float)
    delisted = len(df) > 0 and df.index[-1] < data_end - pd.Timedelta(days=cfg.max_gap_days)
    if len(df) == 0 or df.index[-1] < start:
        return CoinResult(symbol, volume, df, [], empty, {}, delisted, "plus cotée à la date de départ")
    runs: list[CoinRun | None] = []
    for cand in cfg.strategies:
        strat = build_strategy(cand.name, "1d", cand.params)
        # Les bougies d'avant le départ servent aux indicateurs, pas aux
        # décisions ; une crypto cotée depuis peu attend la fin de la
        # période de chauffe de chaque stratégie.
        try:
            res = run_backtest(df, strat, cfg.costs, cfg.limits, starting_cash=cfg.starting_cash,
                               start_at=start if df.index[0] < start else None)
        except ValueError as exc:  # trop peu de bougies
            if not runs:
                return CoinResult(symbol, volume, df, [], empty, {}, delisted, f"trop peu d'historique ({exc})")
            runs.append(None)
            continue
        eq = res.active_equity
        runs.append(CoinRun(cand, res, eq, summarize(eq, "1d", res.trades, res.exposure),
                            summarize(res.active_benchmark, "1d")))
    bh = runs[0].result.active_benchmark  # même départ que la stratégie du bot
    return CoinResult(symbol, volume, df, runs, bh, runs[0].bh_stats, delisted)


def hold_basket(curves: dict[str, pd.Series], start: pd.Timestamp, starting_cash: float,
                exit_cost: dict[str, float] | None = None) -> Portfolio:
    """Achat-conservation d'un panier : le capital est partagé à parts égales
    au départ, puis jamais rééquilibré. La part d'une courbe qui commence plus
    tard attend en liquidités ; après la fin d'une courbe, sa part reste à sa
    dernière valeur, moins `exit_cost` (coût proportionnel d'une seule vente,
    pour une crypto retirée de la cote)."""
    exit_cost = exit_cost or {}
    curves = {k: c[c.index >= start] for k, c in curves.items()}
    curves = {k: c for k, c in curves.items() if len(c)}
    calendar = pd.DatetimeIndex(sorted(set().union(*(c.index for c in curves.values()))))
    share = starting_cash / len(curves)
    total = pd.Series(0.0, index=calendar)
    paid = 0.0
    for name, c in curves.items():
        value = (c / c.iloc[0] * share).reindex(calendar).ffill().fillna(share)
        after = calendar > c.index[-1]
        if after.any() and exit_cost.get(name):
            fee = float(value[~after].iloc[-1]) * exit_cost[name]
            value[after] -= fee
            paid += fee
        total += value
    weights = pd.DataFrame([pd.Series(1 / len(curves), index=list(curves), name=calendar[0])])
    return Portfolio(total.rename("equity"), weights, paid)


def run_vintage(date: pd.Timestamp, chosen: list[dict[str, Any]], cfg: UniverseConfig,
                data_end: pd.Timestamp) -> VintageResult:
    coins = [run_coin(c["symbol"], c["volume"], cfg, date, data_end) for c in chosen]
    tested = [c for c in coins if not c.skipped]
    if not tested:
        raise ValueError(f"Départ {date:%Y-%m-%d} : aucune crypto testable")
    cost = cfg.costs.fee_rate + cfg.costs.slippage
    baskets: dict[str, Portfolio] = {}
    # Chaque courbe (stratégie, ou achat-conservation frais compris) commence
    # en liquidités et paie elle-même son entrée : la première répartition
    # des liquidités est gratuite.
    for k, cand in enumerate(cfg.strategies):
        curves = {c.name: c.runs[k].equity for c in tested if c.runs[k] is not None}
        baskets[cand.label] = combine(curves, date, cfg.starting_cash, trade_cost={n: cost for n in curves},
                                      fixed={n: 1.0 for n in curves}, charge_initial=False)
    curves = {c.name: c.buy_hold for c in tested}
    baskets[BUY_HOLD] = hold_basket(curves, date, cfg.starting_cash, {c.name: cost for c in tested if c.delisted})
    baskets[EQUAL_WEIGHT] = combine(curves, date, cfg.starting_cash, trade_cost={n: cost for n in curves},
                                    fixed={n: 1.0 for n in curves}, charge_initial=False)
    end = max(p.equity.index[-1] for p in baskets.values())
    return VintageResult(date, coins, baskets, end)


def run_universes(cfg: UniverseConfig, progress=print) -> list[VintageResult]:
    selection = load_selection(cfg)
    missing = [f"{v:%Y-%m-%d}" for v in cfg.vintages if f"{v:%Y-%m-%d}" not in selection]
    if missing:
        raise FileNotFoundError(f"Univers non choisis pour {', '.join(missing)} : lancez la commande avec --download")
    rules = selection_rules(cfg)
    changed = [f"{v:%Y-%m-%d}" for v in cfg.vintages if selection[f"{v:%Y-%m-%d}"]["rules"] != rules]
    if changed:
        raise ValueError(f"Règles de l'univers modifiées (size, quote ou exclude) depuis le choix enregistré pour "
                         f"{', '.join(changed)} : relancez avec --download")
    # Dernière date des données : sert à distinguer une crypto retirée de la
    # cote d'une crypto simplement à jour.
    ends = []
    for v in cfg.vintages:
        for c in selection[f"{v:%Y-%m-%d}"]["coins"]:
            path = cfg.data_dir / f"{c['symbol']}-1d.csv"
            if not path.exists():
                raise FileNotFoundError(f"{path} introuvable : lancez la commande avec --download")
            ends.append(load_csv(path).index[-1])
    data_end = min(max(ends), cfg.end) if cfg.end is not None else max(ends)
    out = []
    for v in cfg.vintages:
        chosen = selection[f"{v:%Y-%m-%d}"]["coins"]
        progress(f"  départ {v:%Y-%m-%d} : {len(chosen)} cryptos, {len(cfg.strategies)} stratégies")
        out.append(run_vintage(v, chosen, cfg, data_end))
    return out


# --------------------------------------------------------------------------- #
# Synthèse
# --------------------------------------------------------------------------- #

def scoreboard(res: VintageResult, k: int = 0) -> dict[str, Any]:
    """Pour combien de cryptos la stratégie n°k fait-elle mieux que
    l'achat-conservation de la même crypto, sur la même période (celle de la
    stratégie n°k, après sa propre période de chauffe) ?"""
    pairs = [(c.runs[k].stats, c.runs[k].bh_stats) for c in res.tested()
             if c.runs[k] is not None and c.runs[k].stats and c.runs[k].bh_stats]
    n = len(pairs)
    return {
        "n": n,
        "better_sharpe": sum(s["sharpe"] > b["sharpe"] for s, b in pairs),
        "smaller_drawdown": sum(s["max_drawdown"] < b["max_drawdown"] for s, b in pairs),
        "better_return": sum(s["total_return"] > b["total_return"] for s, b in pairs),
        "median_dd_strategy": float(np.median([s["max_drawdown"] for s, _ in pairs])) if n else math.nan,
        "median_dd_buy_hold": float(np.median([b["max_drawdown"] for _, b in pairs])) if n else math.nan,
        "lost_strategy": sum(s["total_return"] < 0 for s, _ in pairs),
        "lost_buy_hold": sum(b["total_return"] < 0 for _, b in pairs),
        "symbols": sorted(c.symbol for c in res.tested()
                          if c.runs[k] is not None and c.runs[k].stats and c.runs[k].bh_stats),
    }


def basket_stats(res: VintageResult) -> dict[str, dict[str, float]]:
    return {name: summarize(p.equity, "1d") for name, p in res.baskets.items()}


# --------------------------------------------------------------------------- #
# Combien de cryptos ?
# --------------------------------------------------------------------------- #
#
# Règles fixées avant de mesurer (voir univers.yaml) :
# * pour chaque départ et chaque taille N de `basket_sizes` : les N premières
#   cryptos du classement du départ (volume du mois précédent, donc choisies
#   sans le recul), chacune tradée par le bot (première stratégie). Une crypto
#   du classement qui n'est plus cotée au départ n'est pas remplacée ; une
#   crypto retirée de la cote ensuite est traitée comme dans le panier complet ;
# * deux pondérations, revues chaque mois comme le panier complet, frais des
#   montants déplacés compris : parts égales, ou parts inversement
#   proportionnelles à la volatilité du cours de chaque crypto sur les
#   `inverse_vol_days` jours précédant la révision (rien d'ultérieur) ;
# * repère : l'achat-conservation des mêmes N cryptos (parts égales au
#   départ, jamais rééquilibrées) ;
# * N retenu, pour chaque pondération : le plus petit N dont le Sharpe médian
#   (sur les départs) est à SHARPE_TOLERANCE au plus de celui du meilleur N,
#   et dont la pire perte maximale ne dépasse pas celle du meilleur N de plus
#   de DRAWDOWN_TOLERANCE. Même règle entre les deux pondérations (chacune à
#   son N retenu), parts égales préférées.
#
# Ajouté après la première mesure : le vrai portefeuille ne remet jamais les
# parts à niveau (chaque bot garde celle reçue à son lancement). Les mêmes
# paniers « parts jamais revues » montrent ce que la même règle retient alors ;
# c'est cette mesure, la plus proche du vrai bot, que suit
# portefeuille.recommande.yaml.

EQUAL_SHARES = "Parts égales"
INVERSE_VOL = "Inverse de la volatilité"
WEIGHTINGS = (EQUAL_SHARES, INVERSE_VOL)
KEPT_SHARES = "Parts jamais revues"
SIZE_BASKETS = (*WEIGHTINGS, KEPT_SHARES, BUY_HOLD)
SHARPE_TOLERANCE = 0.05
DRAWDOWN_TOLERANCE = 0.05
# Un ordre typique du bot doit valoir au moins ORDER_MARGIN fois l'ordre minimal.
ORDER_MARGIN = 3


def weighting_label(name: str, cfg: UniverseConfig) -> str:
    """« Inverse de la volatilité (90 jours) », « Parts égales »."""
    return f"{name} ({cfg.inverse_vol_days} jours)" if name == INVERSE_VOL else name


def top_coins(res: VintageResult, n: int) -> list[CoinResult]:
    """Les cryptos testées parmi les `n` premières du classement du départ."""
    return [c for c in res.coins[:n] if not c.skipped]


def size_baskets(res: VintageResult, n: int, cfg: UniverseConfig) -> dict[str, Portfolio]:
    """Les paniers des `n` premières cryptos du départ : le bot à parts
    égales, le bot à l'inverse de la volatilité, le bot à parts jamais revues
    (comme le vrai portefeuille), l'achat-conservation."""
    coins = top_coins(res, n)
    if not coins:
        # Aucune des `n` premières n'est encore cotée au départ (pas
        # remplacées, règle 5) : le capital reste en liquidités.
        idx = pd.date_range(res.date, res.end, freq="D")
        cash = Portfolio(pd.Series(float(cfg.starting_cash), index=idx, name="equity"), pd.DataFrame(), 0.0)
        return {name: cash for name in SIZE_BASKETS}
    cost = cfg.costs.fee_rate + cfg.costs.slippage
    curves = {c.name: c.runs[0].equity for c in coins}
    common = dict(trade_cost={k: cost for k in curves}, charge_initial=False)
    return {
        EQUAL_SHARES: combine(curves, res.date, cfg.starting_cash, fixed={k: 1.0 for k in curves}, **common),
        INVERSE_VOL: combine(curves, res.date, cfg.starting_cash, vol_window=cfg.inverse_vol_days,
                             vol_source={c.name: c.data["close"] for c in coins}, **common),
        KEPT_SHARES: hold_basket(curves, res.date, cfg.starting_cash,
                                 {c.name: cost for c in coins if c.delisted}),
        BUY_HOLD: hold_basket({c.name: c.buy_hold for c in coins}, res.date, cfg.starting_cash,
                              {c.name: cost for c in coins if c.delisted}),
    }


def spread(stats: list[dict[str, float]]) -> dict[str, float]:
    """Médiane et pire cas, sur les départs, d'un même panier."""
    cagr = [s["cagr"] for s in stats]
    sharpe = [s["sharpe"] for s in stats]
    dd = [s["max_drawdown"] for s in stats]
    return {"median_cagr": float(np.median(cagr)), "worst_cagr": float(min(cagr)),
            "median_sharpe": float(np.median(sharpe)), "worst_sharpe": float(min(sharpe)),
            "median_dd": float(np.median(dd)), "worst_dd": float(max(dd))}


def pick(options: list[tuple[Any, dict[str, float]]]) -> tuple[Any, Any]:
    """Règle de choix : (meilleur, retenu). `options` va du choix préféré
    (moins de cryptos, parts égales) au moins préféré ; le retenu est le
    premier dont le Sharpe médian est à SHARPE_TOLERANCE du meilleur et la
    pire perte maximale au plus DRAWDOWN_TOLERANCE au-dessus de la sienne."""
    best_key, best = max(options, key=lambda o: o[1]["median_sharpe"])  # le premier en cas d'égalité
    for key, s in options:
        if (s["median_sharpe"] >= best["median_sharpe"] - SHARPE_TOLERANCE - 1e-9
                and s["worst_dd"] <= best["worst_dd"] + DRAWDOWN_TOLERANCE + 1e-9):
            return best_key, key
    return best_key, best_key  # inatteignable : le meilleur remplit toujours la règle


@dataclass
class SizeChoice:
    weighting: str
    size: int
    best: dict[str, int]      # pondération -> N au meilleur Sharpe médian
    retained: dict[str, int]  # pondération -> N retenu par la règle


def choose_size(summaries: dict[tuple[str, int], dict[str, float]], sizes: list[int]) -> SizeChoice:
    best, retained = {}, {}
    for w in WEIGHTINGS:
        best[w], retained[w] = pick([(n, summaries[(w, n)]) for n in sizes])
    _, weighting = pick([(w, summaries[(w, retained[w])]) for w in WEIGHTINGS])
    return SizeChoice(weighting, retained[weighting], best, retained)


@dataclass
class OrderSizing:
    """Ordres du bot en part de son capital (avant l'ordre), sur les cryptos
    d'un panier, tous départs confondus : de quoi fixer la part minimale d'un
    bot pour que l'ordre médian vaille au moins ORDER_MARGIN fois l'ordre
    minimal."""
    orders: int
    median_fraction: float
    low_fraction: float  # premier décile : les petits ordres (ajustements)
    min_order_value: float
    capital_per_bot: float  # arrondi à la dizaine au-dessus
    total: float  # pour le panier retenu
    # Part des ordres qui, avec ce capital minimal, resteraient sous l'ordre
    # minimal : de petits ajustements, que le bot ignore.
    ignored: float = math.nan


def order_fractions(results: list[VintageResult], n: int, cfg: UniverseConfig) -> np.ndarray:
    out: list[float] = []
    for res in results:
        for c in top_coins(res, n):
            r = c.runs[0].result
            if r.trades.empty:
                continue
            before = r.equity.shift(1).fillna(cfg.starting_cash)
            equity = before.reindex(pd.DatetimeIndex(r.trades["time"])).to_numpy(float)
            out += list(r.trades["value"].to_numpy(float) / equity)
    return np.array(out)


def ignored_text(z: OrderSizing) -> str:
    """Ce que le minimum laisse de côté : les petits ajustements sous
    l'ordre minimal ("" : aucun)."""
    if not z.ignored >= 0.005:  # aussi pour nan
        return ""
    return (f" À ce minimum, {_fr(z.ignored * 100, 0)} % des ordres (de petits ajustements) resteraient sous "
            "l'ordre minimal et seraient ignorés : prévoir davantage.")


def order_sizing(results: list[VintageResult], choice: SizeChoice, weights: pd.Series,
                 cfg: UniverseConfig) -> OrderSizing:
    """`weights` : parts du panier retenu à sa dernière révision (la plus
    petite fixe le capital total quand elles ne sont pas égales)."""
    f = order_fractions(results, choice.size, cfg)
    if not len(f):
        return OrderSizing(0, math.nan, math.nan, cfg.limits.min_order_value, math.nan, math.nan)
    median = float(np.median(f))
    per_bot = math.ceil(ORDER_MARGIN * cfg.limits.min_order_value / median / 10 - 1e-9) * 10
    weights = weights[weights > 0]
    if choice.weighting == EQUAL_SHARES or not len(weights):
        total = per_bot * choice.size
    else:
        total = math.ceil(per_bot / float(weights.min()) / 10 - 1e-9) * 10
    ignored = float(np.mean(f * per_bot < cfg.limits.min_order_value))
    return OrderSizing(len(f), median, float(np.quantile(f, 0.1)), cfg.limits.min_order_value, per_bot, total,
                       ignored)


@dataclass
class SizeStudy:
    sizes: list[int]
    dates: list[pd.Timestamp]
    stats: dict[tuple[str, int], list[dict[str, float]]]  # (panier, N) -> un résumé par départ
    names: dict[int, list[list[str]]]  # N -> cryptos testées, départ par départ
    choice: SizeChoice
    sizing: OrderSizing
    # Bots du panier retenu dont la perte maximale atteint le coupe-circuit
    # du vrai bot (max_drawdown_halt), que le test ne simule pas :
    # (année du départ, crypto, perte maximale).
    halts: list[tuple[str, str, float]] = field(default_factory=list)
    halt_limit: float = math.nan
    # (meilleur N, N retenu par la même règle) avec des parts jamais revues.
    kept: tuple[int, int] | None = None

    def summary(self, name: str, n: int) -> dict[str, float]:
        return spread(self.stats[(name, n)])

    def wins(self, name: str, n: int, ref: int) -> int:
        """Nombre de départs où le panier de `n` cryptos a un meilleur Sharpe
        que celui de `ref` cryptos (même pondération)."""
        return sum(a["sharpe"] > b["sharpe"] for a, b in zip(self.stats[(name, n)], self.stats[(name, ref)]))

    def leaders(self, n: int) -> list[str] | None:
        """Les `n` premières cryptos si elles sont les mêmes à chaque départ
        (BTC, puis BTC et ETH...), sinon None."""
        first = self.names[n][0]
        return first if all(x == first for x in self.names[n]) and len(first) == n else None


def size_study(results: list[VintageResult], cfg: UniverseConfig) -> SizeStudy:
    """« Combien de cryptos ? » : les paniers de chaque taille de
    `basket_sizes`, à chaque départ, puis le choix selon la règle fixée."""
    sizes = list(cfg.basket_sizes)
    stats: dict[tuple[str, int], list[dict[str, float]]] = {}
    names: dict[int, list[list[str]]] = {}
    last: dict[tuple[str, int], Portfolio] = {}
    for n in sizes:
        names[n] = [[c.name for c in top_coins(r, n)] for r in results]
        for res in results:
            for name, p in size_baskets(res, n, cfg).items():
                stats.setdefault((name, n), []).append(summarize(p.equity, "1d"))
                last[(name, n)] = p  # départ le plus récent, à la fin de la boucle
    summaries = {key: spread(v) for key, v in stats.items()}
    choice = choose_size(summaries, sizes)
    w = last[(choice.weighting, choice.size)].weights
    weights = w.iloc[-1] if len(w) else pd.Series(dtype=float)
    limit = cfg.limits.max_drawdown_halt
    halts = [(f"{r.date:%Y}", c.name, c.runs[0].stats["max_drawdown"]) for r in results
             for c in top_coins(r, choice.size) if c.runs[0].stats.get("max_drawdown", 0.0) >= limit]
    return SizeStudy(sizes, [r.date for r in results], stats, names, choice,
                     order_sizing(results, choice, weights, cfg), halts, limit,
                     pick([(n, summaries[(KEPT_SHARES, n)]) for n in sizes]))


def halt_text(study: SizeStudy) -> str:
    """Le coupe-circuit du vrai bot, absent du test : quels bots du panier
    retenu l'auraient déclenché ("" : aucun)."""
    if not study.halts:
        return ""
    cases = ", ".join(f"{coin} (départ {year}, {_fr(dd * 100, 0)} %)" for year, coin, dd in study.halts)
    limit = _fr(study.halt_limit * 100, 0)
    k = len(study.halts)
    bots = f"{k} bots ont perdu" if k > 1 else "1 bot a perdu"
    return (f"Coupe-circuit non simulé : dans le panier retenu, {bots} au moins {limit} % depuis "
            f"{'leur' if k > 1 else 'son'} sommet : {cases}. Le vrai bot (max_drawdown_halt) aurait alors tout "
            "vendu et se serait arrêté jusqu'à une intervention ; le test le laisse continuer.")


def kept_text(study: SizeStudy) -> str:
    """Ce que la même règle retient quand les parts ne sont jamais revues,
    comme dans le vrai portefeuille de bots."""
    if study.kept is None:
        return ""
    best, n = study.kept
    a = {k: study.summary(KEPT_SHARES, k)["median_sharpe"] for k in (best, n)}
    text = (f"Comme le vrai portefeuille, où chaque bot garde la part reçue à son lancement (parts jamais revues) : "
            f"la même règle retient N = {n} (Sharpe médian {_fr(a[n], 2)}")
    if best != n:
        wins = study.wins(KEPT_SHARES, best, n)
        text += (f", contre {_fr(a[best], 2)} au mieux avec {best} crypto{'s' if best > 1 else ''}, qui ne fait mieux "
                 f"qu'à {wins} départ{'s' if wins > 1 else ''} sur {len(study.dates)}")
    return text + "). Mesure ajoutée après la première ; c'est la plus proche du vrai bot."


def diversification(study: SizeStudy) -> tuple[str, str]:
    """A-t-il servi de diversifier au-delà du bitcoin et de l'ether ? Réponse
    courte (« Oui », « Oui, de peu », « Pas nettement », « Non »), puis
    explication chiffrée. Le nombre retenu vient de la règle (Sharpe médian) ;
    la réponse dit aussi, départ par départ, combien de fois ce panier a fait
    mieux que BTC et ETH : « Pas nettement » s'il n'a pas fait mieux à plus
    de la moitié des départs."""
    n, w = study.choice.size, study.choice.weighting
    agg = {k: study.summary(w, k) for k in study.sizes}
    sharpe = {k: a["median_sharpe"] for k, a in agg.items()}
    best = study.choice.best[w]
    one = study.leaders(1) if 1 in study.sizes else None
    two = study.leaders(2) if 2 in study.sizes else None
    if one is None:
        return "—", f"Selon la règle : {n} crypto{'s' if n > 1 else ''} (pas de comparaison avec une seule crypto)."
    first = one[0]
    figures = f"Sharpe médian ({w.lower()}) : {_fr(sharpe[1], 2)} avec {first} seul"
    if two is not None:
        figures += f", {_fr(sharpe[2], 2)} avec {' et '.join(two)}"
    if best not in (1, 2):
        figures += f", {_fr(sharpe[best], 2)} au mieux ({best} cryptos)"
    if n == 1:
        return "Non", f"selon la règle, {first} seul suffit : ajouter d'autres cryptos n'a pas aidé. {figures}."
    if n == 2 and two is not None:
        return "Non", (f"pas au-delà de {' et '.join(two)} : selon la règle, ces deux-là suffisent ; en ajouter "
                       f"d'autres n'a pas aidé. {figures}.")
    ref, ref_names = (2, " et ".join(two)) if two is not None else (1, first)
    text = f"selon la règle (Sharpe médian), {n} cryptos font mieux que {first} seul" + (
        f" ou {ref_names}" if two is not None else "") + f". {figures}."
    bigger = [k for k in study.sizes if k > n]
    if bigger and all(sharpe[k] < sharpe[n] for k in bigger):
        lo, hi = min(sharpe[k] for k in bigger), max(sharpe[k] for k in bigger)
        span = _fr(lo, 2) if abs(hi - lo) < 5e-3 else f"{_fr(lo, 2)} à {_fr(hi, 2)}"
        text += (f" Au-delà de {n}, plus de cryptos n'ajoute rien (Sharpe médian de {span} avec "
                 f"{bigger[0] if len(bigger) == 1 else f'{bigger[0]} à {bigger[-1]}'} cryptos).")
    wins, total = study.wins(w, n, ref), len(study.dates)
    split = 2 * wins <= total
    text += (f" Départ par départ, le Sharpe de {n} cryptos dépasse celui de {ref_names} à {wins} départ"
             f"{'s' if wins > 1 else ''} sur {total}{' seulement' if split else ''}.")
    fragile = agg[n]["worst_sharpe"] < agg[ref]["worst_sharpe"]
    if fragile:
        text += (f" Gain fragile : au plus mauvais départ, Sharpe {_fr(agg[n]['worst_sharpe'], 2)} contre "
                 f"{_fr(agg[ref]['worst_sharpe'], 2)} avec {ref_names}.")
    if split:
        return "Pas nettement", text
    return ("Oui, de peu" if fragile else "Oui"), text


def size_text(study: SizeStudy, cfg: UniverseConfig) -> str:
    """« Combien de cryptos ? » dans le résumé de la commande."""
    years = [f"{d:%Y}" for d in study.dates]
    lines = [f"\nCombien de cryptos ? Le bot sur les N premières du classement de chaque départ "
             f"({len(study.dates)} départs, paniers revus chaque mois)"]
    width = max(len(weighting_label(w, cfg)) for w in SIZE_BASKETS) + 2
    head = (f"{'Panier':<{width}}{'N':>3}{'Testées':>9}{'Rdt/an méd.':>13}{'Pire rdt/an':>13}"
            f"{'Sharpe méd.':>13}{'Pire Sharpe':>13}{'Perte max méd.':>16}{'Pire perte max':>16}")
    lines += [head, "-" * len(head)]
    for name in SIZE_BASKETS:
        for n in study.sizes:
            a = study.summary(name, n)
            counts = [len(x) for x in study.names[n]]
            tested = str(min(counts)) if min(counts) == max(counts) else f"{min(counts)}-{max(counts)}"
            lines.append(f"{weighting_label(name, cfg):<{width}}{n:>3}{tested:>9}"
                         f"{a['median_cagr'] * 100:>12.1f}%{a['worst_cagr'] * 100:>12.1f}%"
                         f"{a['median_sharpe']:>13.2f}{a['worst_sharpe']:>13.2f}"
                         f"{a['median_dd'] * 100:>15.1f}%{a['worst_dd'] * 100:>15.1f}%")
    lines.append("Départ par départ (rendement par an / perte max / Sharpe) :")
    for name in SIZE_BASKETS:
        for n in study.sizes:
            cells = [f"{y} {s['cagr'] * 100:+.1f}% / {s['max_drawdown'] * 100:.1f}% / {s['sharpe']:.2f}"
                     for y, s in zip(years, study.stats[(name, n)])]
            lines.append(f"  {weighting_label(name, cfg)}, N = {n} : " + " · ".join(cells))
    c = study.choice
    lines.append(
        f"Règle fixée d'avance (Sharpe médian à {_fr(SHARPE_TOLERANCE, 2)} près du meilleur, pire perte max "
        f"au plus {DRAWDOWN_TOLERANCE * 100:.0f} points au-dessus ; le moins de cryptos, puis les parts égales) : "
        f"N = {c.size}, {weighting_label(c.weighting, cfg).lower()}. Meilleur Sharpe médian : "
        + ", ".join(f"N = {c.best[w]} en {weighting_label(w, cfg).lower()}" for w in WEIGHTINGS) + ".")
    if kept := kept_text(study):
        lines.append(kept)
    answer, why = diversification(study)
    lines.append(f"Diversifier a-t-il aidé ? {answer} : {why}")
    z = study.sizing
    if z.orders:
        lines.append(
            f"Taille des ordres : médiane {z.median_fraction * 100:.0f} % du capital du bot (petits ordres, "
            f"1er décile : {z.low_fraction * 100:.0f} %), sur {z.orders} ordres. Pour un ordre typique d'au "
            f"moins {ORDER_MARGIN} × {z.min_order_value:.0f} USD (min_order_value) : au moins "
            f"{z.capital_per_bot:.0f} USD par bot, soit {z.total:.0f} USD au total pour {c.size} "
            f"bot{'s' if c.size > 1 else ''}." + ignored_text(z))
    if halts := halt_text(study):
        lines.append(halts)
    return "\n".join(lines)


def text_summary(results: list[VintageResult], cfg: UniverseConfig, study: SizeStudy | None = None) -> str:
    main = cfg.strategies[0].label
    lines = []
    for res in results:
        lines.append(f"\nDépart le {res.date:%Y-%m-%d} (jusqu'au {res.end:%Y-%m-%d}) : "
                     f"les {len(res.coins)} paires les plus échangées en {ranking_month(res.date)}")
        head = (f"{'Crypto':<10}{'Période':<26}{'Sharpe bot':>11}{'Sharpe A-C':>11}"
                f"{'Perte max bot':>14}{'Perte max A-C':>14}{'Total bot':>11}{'Total A-C':>11}")
        lines.append(head)
        lines.append("-" * len(head))
        for c in res.coins:
            if c.skipped:
                lines.append(f"{c.name:<10}— {c.skipped}")
                continue
            s, b = c.runs[0].stats, c.buy_hold_stats
            period = f"{c.start:%Y-%m-%d} → {c.end:%Y-%m-%d}{' †' if c.delisted else ''}"
            lines.append(
                f"{c.name:<10}{period:<26}{s['sharpe']:>11.2f}{b['sharpe']:>11.2f}"
                f"{s['max_drawdown'] * 100:>13.0f}%{b['max_drawdown'] * 100:>13.0f}%"
                f"{s['total_return'] * 100:>10.0f}%{b['total_return'] * 100:>10.0f}%"
            )
        sb = scoreboard(res)
        lines.append(
            f"{main} : meilleur Sharpe que l'achat-conservation pour {sb['better_sharpe']}/{sb['n']} cryptos, "
            f"perte maximale plus faible pour {sb['smaller_drawdown']}/{sb['n']} "
            f"(médiane {sb['median_dd_strategy'] * 100:.0f} % contre {sb['median_dd_buy_hold'] * 100:.0f} %) ; "
            f"capital en baisse à la fin : {sb['lost_strategy']} contre {sb['lost_buy_hold']}. † : plus cotée."
        )
        stats = basket_stats(res)
        width = max(len(name) for name in stats) + 2
        lines.append(f"{'Panier':<{width}}{'Rdt/an':>9}{'Volatilité':>12}{'Sharpe':>9}{'Perte max':>11}")
        for name, s in stats.items():
            lines.append(f"{name:<{width}}{s['cagr'] * 100:>8.1f}%{s['volatility'] * 100:>11.1f}%"
                         f"{s['sharpe']:>9.2f}{s['max_drawdown'] * 100:>10.1f}%")
    if study is not None:
        lines.append(size_text(study, cfg))
    return "\n".join(lines)
