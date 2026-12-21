"""Ligne de commande : python -m tradebot <commande> --help."""

from __future__ import annotations

import argparse
import logging
import math
import re
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import pandas as pd
import yaml

from .backtest import (COST_PRESETS, LIMIT_MARGIN, MAKER_FEE, Costs, check_order_options, is_close_only,
                       limit_order_summary, run_backtest)
from .config import (Config, live_confirmed, load_config, load_dotenv, typed_params, validate_costs,
                     LIVE_CONFIRM_ENV)
from .data import download_binance, fetch_ccxt, load_csv, save_csv
from .metrics import LABELS, comparison_table, summarize
from .risk import RiskLimits
from .strategies import REGISTRY, build_strategy
from .walkforward import OBJECTIVES

log = logging.getLogger("tradebot")

TIMEFRAMES = {60_000: "1m", 300_000: "5m", 900_000: "15m", 1_800_000: "30m", 3_600_000: "1h",
              14_400_000: "4h", 86_400_000: "1d", 604_800_000: "1w"}


def setup_logging(log_file: Path | None = None, verbose: bool = False) -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stdout)]
    if log_file:
        log_file.parent.mkdir(parents=True, exist_ok=True)
        handlers.append(logging.FileHandler(log_file, encoding="utf-8"))
    logging.basicConfig(
        level=logging.DEBUG if verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        handlers=handlers,
        force=True,
    )
    logging.getLogger("urllib3").setLevel(logging.WARNING)
    # Même avec -v : en débogage, ccxt écrit chaque requête en clair (clé API,
    # signature, soldes du compte), donc dans bot.log.
    logging.getLogger("ccxt").setLevel(logging.INFO)


def infer_timeframe(df: pd.DataFrame) -> str:
    step = int(pd.Series(df.index).diff().median().total_seconds() * 1000)
    try:
        return TIMEFRAMES[step]
    except KeyError:
        raise ValueError("Unité de temps des données non reconnue : précisez --timeframe") from None


def parse_params(items: list[str] | None) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for item in items or []:
        key, sep, value = item.partition("=")
        if not sep:
            raise ValueError(f"Paramètre mal formé : {item!r} (attendu clé=valeur)")
        out[key.strip()] = yaml.safe_load(value)
    return out


def parse_grid(items: list[str] | None) -> dict[str, list[Any]]:
    grid: dict[str, list[Any]] = {}
    for item in items or []:
        key, sep, values = item.partition("=")
        if not sep:
            raise ValueError(f"Grille mal formée : {item!r} (attendu clé=v1,v2,v3)")
        grid[key.strip()] = [yaml.safe_load(v) for v in values.split(",")]
    return grid


def _load_data(args) -> tuple[pd.DataFrame, str]:
    from .data import gap_report

    full = df = load_csv(args.data)
    if args.start:
        df = df[df.index >= pd.Timestamp(args.start, tz="UTC")]
    if args.end:
        df = df[df.index <= pd.Timestamp(args.end, tz="UTC")]
    if len(df) < 2:  # sinon : « cannot convert float NaN to integer »
        span = f"données du {full.index[0]:%Y-%m-%d} au {full.index[-1]:%Y-%m-%d}" if len(full) else "fichier vide"
        raise ValueError(f"Pas assez de bougies entre --start et --end ({span})")
    tf = args.timeframe or infer_timeframe(df)
    # Crypto : toute bougie manquante, et les interruptions de cotation ;
    # actions et forex : plus de deux jours ouvrés d'affilée sans séance.
    for message in gap_report(df, tf):
        log.warning("%s : %s", Path(args.data).name, message)
    return df, tf


def _settings(args) -> tuple[str, dict[str, Any], Costs, RiskLimits, float]:
    """Stratégie, coûts et limites : config.yaml si fourni, puis options de la commande."""
    cfg = load_config(args.config) if getattr(args, "config", None) else Config()
    name = args.strategy or cfg.strategy.name
    params = dict(cfg.strategy.params) if name == cfg.strategy.name else {}
    params.update(parse_params(getattr(args, "param", None)))
    # Comme dans config.yaml : « allow_short=non » serait vrai, « entry=abc » un message obscur.
    params = typed_params(name, params, "--param ")
    base = COST_PRESETS[args.costs] if getattr(args, "costs", None) else cfg.costs
    costs = replace(
        base,
        fee_rate=args.fee if args.fee is not None else base.fee_rate,
        slippage=args.slippage if args.slippage is not None else base.slippage,
    )
    validate_costs(costs, {"fee_rate": "--fee", "slippage": "--slippage"})
    # Avec --config : le capital du bot, comme le plafond d'ordre et l'ordre
    # minimal qui en dépendent ; sinon 10 000.
    capital = getattr(args, "capital", None)
    if capital is None:
        capital = cfg.capital if getattr(args, "config", None) else 10_000.0
    if not 0 < capital < math.inf:
        raise ValueError(f"--capital doit être un montant positif, pas {capital:g}")
    return name, params, costs, cfg.risk, capital


# --------------------------------------------------------------------------- #

def cmd_download(args) -> int:
    from .data import business_days_missing, drop_incomplete, gap_report, keep_last_listing, missing_at_end
    from .sources import STALE_BUSINESS_DAYS

    crypto = args.source in ("binance", "ccxt")  # marchés ouverts 7 j/7
    # ETF et forex : fermés le week-end ; Yahoo : selon le symbole (déduit des données).
    weekdays = False if crypto else (None if args.source == "yahoo" else True)
    tf = args.timeframe if crypto else "1d"  # les autres sources sont journalières
    # --start : 2005-01 par défaut pour la crypto et Yahoo ; les copies des ETF
    # et le forex gardent alors tout leur historique (1971 pour la livre).
    start = args.start or ("2005-01" if args.source in ("binance", "ccxt", "yahoo") else None)
    if args.end and not re.fullmatch(r"\d{4}-\d{2}", args.end):
        # Sinon « --end 2019 » garderait en silence janvier 2019 seulement.
        raise ValueError(f"--end {args.end!r} : un mois au format AAAA-MM est attendu, ex. 2019-12")
    since = pd.Timestamp(start + "-01" if len(start) == 7 else start, tz="UTC") if start else None
    until = pd.Timestamp(args.end + "-01", tz="UTC") + pd.offsets.MonthBegin() if args.end else None
    if args.source == "binance":
        df = download_binance(args.symbol, tf, start, args.end, cache_dir=args.cache,
                              all_listings=args.all_listings)
    elif args.source == "ccxt":
        from .broker import make_exchange

        exchange = make_exchange(args.exchange)
        # La plateforme renvoie aussi la bougie en cours : seules les clôturées sont gardées.
        df = drop_incomplete(fetch_ccxt(exchange, args.symbol, tf, since=since.to_pydatetime()), tf)
        df = keep_last_listing(df, tf, args.symbol, args.all_listings)
    else:
        from .sources import download

        df = download(args.source, args.symbol, start=f"{since:%Y-%m-%d}" if since is not None else None)
    # Toutes les sources : seulement la période demandée (les copies des ETF et
    # le forex donnent tout l'historique, Yahoo et ccxt vont jusqu'à aujourd'hui).
    if since is not None:
        df = df[df.index >= since]
    if until is not None:
        df = df[df.index < until]
    if df.empty:
        raise RuntimeError(f"Aucune bougie clôturée pour {args.symbol}"
                           + (" dans la période demandée (--start, --end)" if args.start or args.end else ""))
    save_csv(df, args.out)
    print(f"{len(df)} bougies, du {df.index[0]:%Y-%m-%d} au {df.index[-1]:%Y-%m-%d} -> {args.out}")
    for message in gap_report(df, tf, weekdays=weekdays):
        print(f"Attention : {message}")
    if crypto:  # la série doit aller jusqu'à la dernière bougie clôturée (ou la fin de --end)
        # Archives Binance : fichiers quotidiens jusqu'à hier, jamais les bougies du jour.
        late = missing_at_end(df, tf, until, whole_days=args.source == "binance")
        if late:
            print(f"Attention : il manque {late} bougie(s) clôturée(s) après la dernière (archive pas encore "
                  "publiée, ou marché retiré de la cote ?)")
    elif args.source != "etf":  # copies GitHub des ETF : déjà signalé par sources.py, avec la copie en cause
        late = business_days_missing(df, until)
        if late > STALE_BUSINESS_DAYS:
            print(f"Attention : {late} jours ouvrés sans données après la dernière séance "
                  f"({df.index[-1]:%Y-%m-%d}) : source pas encore à jour, ou cotation arrêtée ?")
    return 0


def _order_options(args) -> dict[str, Any]:
    """Type d'ordre du backtest : au marché (par défaut, comme le bot réel) ou
    ordres limites (--entry-orders limit), avec leurs réglages."""
    given = {k: getattr(args, k) for k in ("maker_fee", "limit_margin", "unfilled")
             if getattr(args, k) is not None}
    if args.entry_orders != "limit":
        if given:
            raise ValueError("--maker-fee, --limit-margin et --unfilled ne servent qu'avec --entry-orders limit")
        return {}
    options = {"entry_orders": "limit", "maker_fee": MAKER_FEE, "limit_margin": LIMIT_MARGIN, "unfilled": "wait",
               **given}
    check_order_options(**options, labels={"maker_fee": "--maker-fee", "limit_margin": "--limit-margin",
                                           "entry_orders": "--entry-orders", "unfilled": "--unfilled"})
    return options


def limit_order_lines(summary: dict[str, float], unfilled: str = "wait") -> list[str]:
    """Bilan des ordres limites d'un backtest (voir `limit_order_summary`)."""
    s = summary
    wanted = "ordre voulu" if s["wanted"] <= 1 else "ordres voulus"
    lines = [f"Ordres limites : {s['wanted']} {wanted} (entrées, ajustements, sorties hors stop)"]
    waiting = [f"  encore en attente à la fin des données : {s['open']}"] if s["open"] else []
    if not s["wanted"]:
        return lines + waiting
    # Attente moyenne et écart de prix : seulement s'il y a eu des exécutions.
    wait = (f" ; attente moyenne {s['avg_candles']:.2f} bougie (1 = la bougie qui suit la décision)"
            if s["maker"] else "")
    lines.append(f"  exécutés en ordre limite : {s['maker']} ({s['maker_share']:.0%}), dont {s['first_candle_share']:.0%} "
                 f"des ordres voulus dès la première bougie{wait}")
    if unfilled == "market":
        lines.append(f"  au marché après un ordre limite non exécuté : {s['market']}")
    lines.append(f"  abandonnés, la stratégie ne les demandant plus : {s['missed']}, dont {s['missed_entries']} "
                 f"entrée(s) sur {s['entries']}")
    lines.append(f"  devenus inutiles, le stop s'étant déclenché avant : {s['stopped']}")
    if s["maker"] or s["market"]:
        lines.append(f"  prix obtenu, comparé à un ordre au marché à la première bougie : {s['price_gap']:+.2%} (hors frais ; "
                     "positif = moins bon)")
    return lines + waiting


def cmd_backtest(args) -> int:
    df, tf = _load_data(args)
    name, params, costs, limits, capital = _settings(args)
    orders = _order_options(args)
    strategy = build_strategy(name, tf, params)
    res = run_backtest(df, strategy, costs, limits, starting_cash=capital, **orders)
    stats = summarize(res.active_equity, tf, res.trades, res.exposure)
    bench = summarize(res.active_benchmark, tf)
    eq = res.active_equity
    print(f"{strategy.describe()} — {Path(args.data).name} {tf}, du {eq.index[0]:%Y-%m-%d} au {eq.index[-1]:%Y-%m-%d}")
    if orders:
        retry = ("ordre au marché à l'ouverture suivante" if orders["unfilled"] == "market"
                 else "la stratégie redécide à la clôture suivante")
        print(f"Ordres limites au cours de clôture, valables une bougie : frais {orders['maker_fee']:.2%}, sans "
              f"glissement, exécutés si la bougie passe {orders['limit_margin']:.2%} au-delà ; non exécutés : {retry}")
        print(f"Stops au marché : frais {costs.fee_rate:.2%}, glissement {costs.slippage:.2%}\n")
    else:
        print(f"Frais {costs.fee_rate:.2%} par ordre, glissement {costs.slippage:.2%}\n")
    print(comparison_table({"stratégie": stats, "achat-conserv.": bench}))
    if orders:
        print()
        print("\n".join(limit_order_lines(limit_order_summary(res.limit_orders), orders["unfilled"])))
    if args.trades:
        save_csv_trades = Path(args.trades)
        save_csv_trades.parent.mkdir(parents=True, exist_ok=True)
        res.trades.to_csv(save_csv_trades, index=False)
        print(f"\nOrdres -> {save_csv_trades}")
    if args.report:
        from .lab_report import pct
        from .report import render_report, strategy_title, write_report

        fills = ("au pire du prix de stop, de l'ouverture et de la clôture (un seul cours par jour)"
                 if is_close_only(df) else "au pire du prix de stop et de l'ouverture")
        notes = [
            "Résultats passés : ils ne garantissent rien pour l'avenir.",
            f"Décision à la clôture, exécution à l'ouverture suivante ; stops exécutés {fills}.",
        ]
        order_costs = f"frais {pct(costs.fee_rate, digits=2)} et glissement {pct(costs.slippage, digits=2)} par ordre"
        if orders:
            retry = ("il passe au marché à l'ouverture suivante" if orders["unfilled"] == "market"
                     else "la stratégie redécide à la clôture suivante")
            notes[1] = (f"Décision à la clôture, ordre limite à ce cours, valable pendant la bougie suivante et exécuté "
                        f"si elle passe {pct(orders['limit_margin'], digits=2)} au-delà (frais "
                        f"{pct(orders['maker_fee'], digits=2)}, sans glissement) ; s'il ne l'est pas, {retry}. "
                        f"Stops au marché, exécutés {fills}.")
            order_costs = (f"ordres limites : frais {pct(orders['maker_fee'], digits=2)} · stops : {order_costs}")
        settings = ", ".join(f"{k}={v}" for k, v in strategy.params.items())
        page = render_report(
            f"Backtest : {strategy_title(name, strategy.params)}",
            f"{Path(args.data).stem}, bougies {tf}, du {eq.index[0]:%d/%m/%Y} au {eq.index[-1]:%d/%m/%Y} · "
            f"{order_costs} · réglages : {settings}",
            eq, res.active_benchmark, {"Stratégie": stats, "Achat-conservation": bench}, res.trades, notes,
        )
        print(f"Rapport -> {write_report(args.report, page)}")
    return 0


def _typed_grid(name: str, grid: dict[str, list[Any]]) -> dict[str, list[Any]]:
    """Valeurs de --grid vérifiées comme celles de --param (« entry=abc » : message clair)."""
    return {k: [typed_params(name, {k: v}, "--grid ")[k] for v in values] for k, values in grid.items()}


def cmd_sweep(args) -> int:
    from .walkforward import sweep

    df, tf = _load_data(args)
    name, params, costs, limits, capital = _settings(args)
    grid = _typed_grid(name, parse_grid(args.grid))
    if not grid:
        raise ValueError("Précisez au moins une grille, ex. --grid entry=20,55,100")
    columns = [*grid, *LABELS]
    if args.sort not in columns:
        raise ValueError(f"--sort {args.sort!r} : colonne inconnue (au choix : {', '.join(columns)})")
    table = sweep(df, name, tf, grid, costs, limits, base_params=params, starting_cash=capital)
    if table.empty:
        # Toutes les combinaisons refusées par la stratégie : la première dit pourquoi.
        try:
            build_strategy(name, tf, {k: v[0] for k, v in grid.items()})
            reason = ""
        except (TypeError, ValueError) as exc:
            reason = f" ({exc})"
        raise ValueError(f"Grille de paramètres vide ou entièrement invalide{reason}")
    cols = list(grid) + ["cagr", "sharpe", "max_drawdown", "round_trips", "time_in_market"]
    if args.sort not in cols:
        cols.append(args.sort)
    table = table.sort_values(args.sort, ascending=False)[cols]
    with pd.option_context("display.width", 200, "display.max_rows", 500):
        print(table.round(3).to_string(index=False))
    return 0


def cmd_walkforward(args) -> int:
    from .walkforward import walk_forward

    df, tf = _load_data(args)
    name, params, costs, limits, capital = _settings(args)
    grid = _typed_grid(name, parse_grid(args.grid))
    if not grid:
        raise ValueError("Précisez au moins une grille, ex. --grid entry=20,55,100")
    wf = walk_forward(df, name, tf, grid, args.train, args.test, costs, limits, args.objective, params,
                      starting_cash=capital)
    with pd.option_context("display.width", 250, "display.max_columns", 50):
        print(wf.windows.round(3).to_string(index=False))
    print()
    print(comparison_table({
        "optimisé (WF)": summarize(wf.oos_equity, tf),
        "params fixes": summarize(wf.fixed_equity, tf),
        "achat-conserv.": summarize(wf.benchmark_equity, tf),
    }))
    print("\nSeules les périodes de test (jamais vues lors du choix des paramètres) sont comptées.")
    return 0


def cmd_lab(args) -> int:
    from .lab import load_lab, run_lab, text_summary

    lab = load_lab(args.config)
    print(f"Labo virtuel : {len(lab.bots)} bots")
    res = run_lab(lab, simulate=False if args.no_simulate else None)
    print()
    print(text_summary(res))
    from .lab_report import render_lab
    from .report import write_report

    path = write_report(args.report or lab.base_dir / lab.report, render_lab(res))
    print(f"\nTableau de bord -> {path}")
    return 0


def cmd_simulate(args) -> int:
    from .virtual import simulate

    # Avant toute écriture sur le disque.
    if not re.fullmatch(r"[^/:\s]+/[^/:\s]+", args.symbol):
        raise ValueError(f"--symbol {args.symbol!r} : paire au comptant au format BASE/COTATION attendue, "
                         "ex. BTC/USD ou QQQ/USD")
    df, tf = _load_data(args)
    name, params, costs, limits, capital = _settings(args)
    start = pd.Timestamp(args.from_date, tz="UTC") if args.from_date else None
    sim = simulate(df, name, params, costs, limits, args.state_dir, capital=capital,
                   symbol=args.symbol, timeframe=tf, start=start)
    eq = sim.equity
    stats = summarize(eq, tf)
    print(f"Le vrai bot ({name}) sur la plateforme virtuelle : {args.symbol}, "
          f"du {eq.index[0]:%Y-%m-%d} au {eq.index[-1]:%Y-%m-%d}")
    print(f"{len(sim.journal)} ordres exécutés, {sim.stops_placed} stops posés chez la plateforme")
    if sim.halted:
        print(f"Bot arrêté par sécurité : {sim.halted}")
    print()
    print(comparison_table({"bot virtuel": stats}))
    print(f"\nJournal des ordres et état -> {args.state_dir}")
    return 0


def _trader(cfg: Config, notifier):
    from .broker import build_broker
    from .live import Trader
    from .state import StateStore

    if cfg.mode == "live" and not live_confirmed():
        raise RuntimeError(
            f"Mode réel demandé : définissez {LIVE_CONFIRM_ENV}=oui pour confirmer que de l'argent réel sera engagé."
        )
    broker = build_broker(cfg)
    return Trader(cfg, broker, cfg.build_strategy(), StateStore(cfg.state_dir), notifier)


# Témoin d'une erreur du bot déjà signalée (voir notify_once), dans son dossier d'état.
CYCLE_MARKER = "erreur-cycle.txt"


def cmd_run(args) -> int:
    from .broker import OrderUncertain
    from .notify import Notifier, notify_once

    cfg = load_config(args.config)
    setup_logging(cfg.state_path / "bot.log", args.verbose)
    notifier = Notifier(cfg.notify.telegram)
    tag = f"[{cfg.mode}] {cfg.exchange.symbol}"
    # Mode cron : une erreur doit laisser une trace (bot.log, Telegram) et un
    # code de sortie non nul ; tant qu'elle dure, elle n'est signalée qu'une fois.
    marker = cfg.state_path / CYCLE_MARKER
    try:
        trader = _trader(cfg, notifier)
    except Exception as exc:  # clés manquantes, plateforme injoignable, paire inconnue...
        log.exception("Démarrage du bot impossible")
        notify_once(notifier, marker, f"{type(exc).__name__}: {exc}", f"{tag} Démarrage impossible : {exc}")
        raise
    if args.once:
        try:
            report = trader.run_cycle()
        except Exception as exc:
            log.exception("Cycle en échec")
            if not isinstance(exc, OrderUncertain):  # déjà signalé par le bot
                notify_once(notifier, marker, f"{type(exc).__name__}: {exc}", f"{tag} Erreur pendant le cycle : {exc}")
            return 2
        notify_once(notifier, marker, None, recovered=f"{tag} Cycle rétabli")
        print(f"Bougie {report.candle} — action : {report.action}")
        for m in report.messages:
            print(" ", m)
        return 0
    marker.unlink(missing_ok=True)  # le message de démarrage tient lieu de rétablissement
    trader.run_forever()
    return 1


def cmd_status(args) -> int:
    from .checks import capital_note
    from .state import StateStore

    cfg = load_config(args.config)
    store = StateStore(cfg.state_dir)
    if not store.exists():
        print("Aucun état : le bot n'a pas encore tourné.")
        return 0
    s = store.load()
    print(f"Mode {s.mode}, {s.symbol}, créé le {s.created[:10]}")
    note = capital_note(s, cfg, Path(args.config).name)
    if note:
        print(f"Attention : {note}.")
    print(f"Liquidités : {s.cash:,.2f} {cfg.quote}   Position : {s.qty:.8f} {cfg.base}")
    if s.stop_price:
        if s.stop_order_id and s.stop_order_id != "papier":
            where = f"posé chez la plateforme, ordre {s.stop_order_id} à {s.stop_order_price or s.stop_price:,.2f}"
        else:
            where = "simulé" if s.mode == "paper" else "vérifié à chaque bougie (aucun stop posé chez la plateforme)"
        print(f"Stop : {s.stop_price:,.2f} ({where})")
    if s.pending:
        p = s.pending
        print(f"ORDRE EN SUSPENS : {p.get('side')} {p.get('amount')} {cfg.base}, identifiant client "
              f"{p.get('client_id')}, envoyé le {p.get('sent_at')} : il sera recherché au prochain cycle")
    print(f"Dernière bougie traitée : {s.last_candle or '—'}")
    if not args.offline:
        from .broker import make_exchange

        try:
            price = float(make_exchange(cfg.exchange.id).fetch_ticker(cfg.exchange.symbol)["last"])
            eq = s.equity(price)
            print(f"Prix : {price:,.2f}   Capital : {eq:,.2f} {cfg.quote} "
                  f"({eq / s.initial_capital - 1:+.2%} depuis le départ, sommet {s.peak_equity:,.2f})")
        except Exception as exc:
            print(f"Prix indisponible : {exc}")
    if s.halted:
        print(f"ARRÊTÉ : {s.halt_reason}")
    return 0


def cmd_check(args) -> int:
    """Vérifications en lecture seule avant de passer en réel."""
    import os

    from .broker import make_exchange, stop_support
    from .checks import capital_note, closed_candles, history_error, order_rights_error, saved_state, state_mismatch

    cfg = load_config(args.config)
    ex = cfg.exchange
    strategy = cfg.build_strategy()
    print(f"Configuration valide : mode {cfg.mode}, {ex.id} {ex.symbol} {ex.timeframe}, {strategy.describe()}")
    state = saved_state(cfg.state_dir)
    if state is not None:
        problem = state_mismatch(state, cfg)
        if problem:
            print(f"ERREUR : {problem}")
            return 1
        changed = capital_note(state, cfg, Path(args.config).name)
        if changed:
            print(f"Attention : {changed}.")
    key, secret = os.environ.get(ex.api_key_env), os.environ.get(ex.api_secret_env)
    exchange = make_exchange(ex.id, key, secret, ex.sandbox, ex.options)
    exchange.load_markets()
    if ex.symbol not in exchange.markets:
        print(f"ERREUR : {ex.symbol} introuvable sur {ex.id}")
        return 1
    market = exchange.market(ex.symbol)
    if market.get("spot") is False:
        print(f"ERREUR : {ex.symbol} n'est pas un marché au comptant")
        return 1
    limits = market.get("limits") or {}
    print(f"Marché trouvé. Minimums : quantité {(limits.get('amount') or {}).get('min')}, "
          f"montant {(limits.get('cost') or {}).get('min')}")
    on, note = stop_support(exchange, ex.exchange_stops)
    print(f"Stops posés chez la plateforme : {note}")
    candles = closed_candles(exchange, ex.symbol, ex.timeframe, strategy)
    print(f"Bougies clôturées reçues : {len(candles)} (dernière : {candles.index[-1] if len(candles) else '—'})")
    problem = history_error(candles, strategy)
    if problem:
        print(f"ERREUR : {problem}")
        return 1
    if key and secret:
        bal = exchange.fetch_balance()
        free = bal.get("free") or {}
        print(f"Clés API valides. Disponible : {free.get(cfg.quote, 0)} {cfg.quote}, {free.get(cfg.base, 0)} {cfg.base}")
        # Le bot doit pouvoir relire ses ordres : c'est ce qui lui évite de
        # renvoyer un ordre dont la réponse s'est perdue.
        problem = order_rights_error(exchange, ex.symbol)
        if problem:
            print(f"ERREUR : {problem}")
            return 1
        print("Lecture des ordres : autorisée")
        available = float(free.get(cfg.quote) or 0)
        if cfg.mode == "live" and state is None and available < cfg.capital:
            print(f"Attention : capital configuré ({cfg.capital}) supérieur au disponible en {cfg.quote}")
        elif cfg.mode == "live" and state is not None and available + 1e-9 < state.cash:
            # Bot lancé : son capital configuré est ignoré, ce sont ses liquidités qui doivent être là.
            print(f"Attention : liquidités du bot ({state.cash:,.2f} {cfg.quote}) supérieures au disponible "
                  f"({available:,.2f})")
    else:
        print("Pas de clés API : seules les données publiques ont été vérifiées (suffisant pour le papier).")
    return 0


def cmd_reset_halt(args) -> int:
    return _reset_halt(load_config(args.config), args)


def _reset_halt(cfg: Config, args) -> int:
    from .state import StateStore

    store = StateStore(cfg.state_dir)
    if not store.exists():
        print(f"Aucun état dans {cfg.state_dir} : le bot n'a pas encore tourné.")
        return 1
    # Verrou du bot, comme pendant un passage : sinon l'un des deux écrase ce
    # que l'autre vient d'enregistrer (stop exécuté, ordre retrouvé...).
    with store.lock():
        return _reset_halt_locked(cfg, args, store)


def _reset_halt_locked(cfg: Config, args, store) -> int:
    import os

    s = store.load()
    if s.pending and not args.clear_pending:
        p = s.pending
        print(f"Un ordre est encore en suspens ({p.get('side')} {p.get('amount')} {cfg.base}, identifiant client "
              f"{p.get('client_id')}, envoyé le {p.get('sent_at')}).")
        print("Lancez d'abord « run --once » : le bot le recherchera chez la plateforme et l'enregistrera.")
        print("Si vous avez vérifié vous-même l'historique des ordres : reset-halt --clear-pending, après avoir "
              "corrigé cash et qty dans state.json si l'ordre a été exécuté.")
        return 1
    changed = False
    if args.rebase:
        if cfg.mode != "live":
            print("--rebase ne sert qu'en mode réel.")
            return 1
        from .broker import make_exchange

        ex = cfg.exchange
        exchange = make_exchange(ex.id, os.environ.get(ex.api_key_env), os.environ.get(ex.api_secret_env),
                                 ex.sandbox, ex.options)
        from .checks import stop_error

        moved = stop_error(exchange, s, ex.symbol)
        if moved:
            # Le solde a déjà bougé, pas encore qty : la mesure serait fausse.
            print(f"{moved[0].upper()}{moved[1:]}. Lancez d'abord un passage (run --once, ou portfolio run "
                  "--once pour un portefeuille) : il l'enregistre. Relancez ensuite reset-halt --rebase.")
            print("Rien n'a été modifié" + (" : le bot reste arrêté." if s.halted else "."))
            return 1
        total = float((exchange.fetch_balance().get("total") or {}).get(cfg.base) or 0.0)
        if total < s.qty - max(s.qty * 0.005, 1e-12):  # même tolérance que le contrôle du compte
            # --rebase ne compte que l'actif ajouté à la main : il ne peut pas
            # retirer au bot une crypto qui a quitté le compte.
            print(f"Le compte détient {total:.8f} {cfg.base}, moins que les {s.qty:.8f} du bot : --rebase ne sert "
                  "qu'après un ajout de crypto à la main. Après un retrait ou une vente de la crypto du bot, "
                  "corrigez qty dans state.json (et cash si elle a été vendue), comme l'indique le message "
                  "d'arrêt, puis relancez reset-halt.")
            print("Rien n'a été modifié" + (" : le bot reste arrêté." if s.halted else "."))
            return 1
        s.outside_base = max(0.0, total - s.qty)
        changed = True
        print(f"{cfg.base} détenus hors du bot : {s.outside_base:.8f} (solde {total:.8f}, bot {s.qty:.8f})")
    # Après --rebase, qui peut encore tout refuser : l'oubli n'est annoncé
    # que s'il sera enregistré.
    if args.clear_pending and s.pending:
        print(f"Ordre en suspens oublié : {s.pending.get('client_id')}")
        s.pending = None
        changed = True
    if not s.halted:
        if changed:
            store.save(s)
        print("Le bot n'est pas arrêté.")
        return 0
    print(f"Arrêt levé (motif : {s.halt_reason}).")
    breaker = (s.halt_reason or "").startswith("perte de")
    s.halted, s.halt_reason = False, None
    if args.reset_peak or (breaker and s.qty == 0):
        s.peak_equity = s.cash  # nouveau point de départ du coupe-circuit
        print("Sommet du coupe-circuit remis au capital actuel (liquidités) : sinon il se redéclencherait.")
    store.save(s)
    return 0


def cmd_portfolio(args) -> int:
    from .portfolio import load_portfolio

    pcfg = load_portfolio(args.config)
    if args.action == "status":
        from .portfolio import status_lines

        print("\n".join(status_lines(pcfg)))
        return 0
    if args.action == "report":
        from .portfolio_report import render_portfolio
        from .report import write_report

        path = write_report(args.report or pcfg.path.resolve().parent / "reports" / "portefeuille.html",
                            render_portfolio(pcfg))
        print(f"Tableau de bord -> {path}")
        return 0
    if args.action == "check":
        from .broker import connect
        from .portfolio import check_lines

        ok, lines = check_lines(pcfg, connect(pcfg.bots[0]))
        print("\n".join(lines))
        print("Tout est prêt." if ok else "À corriger avant de lancer le portefeuille.")
        return 0 if ok else 1
    if args.action == "reset-halt":
        wanted = (args.symbol or "").upper()
        bot = next((b for b in pcfg.bots if b.exchange.symbol.upper() == wanted), None)
        if bot is None:
            raise ValueError(f"--symbol : un des bots du portefeuille ({', '.join(b.exchange.symbol for b in pcfg.bots)})")
        from .state import file_lock

        # Verrou du portefeuille (le même que Portfolio.lock), puis celui du bot.
        with file_lock(pcfg.state_dir / "portefeuille.lock", f"le portefeuille {pcfg.state_dir}"):
            return _reset_halt(bot, args)

    from .notify import Notifier
    from .portfolio import build_portfolio, pass_failed, summary_text

    pcfg.state_dir.mkdir(parents=True, exist_ok=True)
    setup_logging(pcfg.state_dir / "portefeuille.log", args.verbose)
    notifier = Notifier(pcfg.notify.telegram)
    try:
        if pcfg.mode == "live" and not live_confirmed():
            raise RuntimeError(
                f"Mode réel demandé : définissez {LIVE_CONFIRM_ENV}=oui pour confirmer que de l'argent réel sera engagé."
            )
        portfolio = build_portfolio(pcfg, notifier=notifier)
    except Exception as exc:  # clés manquantes, plateforme injoignable... : aucun bot ne tourne
        log.exception("Démarrage du portefeuille impossible")
        pass_failed(pcfg, notifier, exc)
        raise
    if args.once:
        report = portfolio.run_scheduled()
        if report is None:
            return 2
        print(summary_text(pcfg, report))
        return 2 if report.errors or report.waiting else 0
    portfolio.run_forever()
    return 1


def cmd_universe(args) -> int:
    from .report import write_report
    from .universe import load_universe_config, prepare_data, run_universes, text_summary
    from .universe_report import render_universe

    cfg = load_universe_config(args.config)
    if args.download or args.refresh:
        prepare_data(cfg, refresh=args.refresh)
    print(f"Test multi-cryptos : {len(cfg.vintages)} départ{'s' if len(cfg.vintages) > 1 else ''}, "
          f"jusqu'à {cfg.size} cryptos chacun, "
          f"{len(cfg.strategies)} stratégies, coûts {cfg.costs.fee_rate + cfg.costs.slippage:.2%} par ordre")
    results = run_universes(cfg)
    print(text_summary(results, cfg))
    path = write_report(args.report or cfg.base_dir / cfg.report, render_universe(results, cfg))
    print(f"\nTableau de bord -> {path}")
    return 0


# --------------------------------------------------------------------------- #

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tradebot", description="Bot de trading : crypto au comptant (papier ou réel), plus un labo virtuel multi-actifs.")
    p.add_argument("-v", "--verbose", action="store_true",
                   help="messages de débogage, sauf ceux de ccxt (clé API, soldes) ; pour voir les requêtes "
                        "à la plateforme : verbose: true dans exchange.options, plutôt en papier (elles "
                        "s'affichent à l'écran, clé API comprise)")
    sub = p.add_subparsers(dest="command", required=True)

    d = sub.add_parser("download", help="télécharger un historique de bougies")
    d.add_argument("--source", choices=["binance", "ccxt", "etf", "yahoo", "fx"], default="binance",
                   help="binance/ccxt : crypto ; etf/yahoo : actions et ETF ; fx : forex (Réserve fédérale)")
    d.add_argument("--symbol", default="BTCUSDT", help="BTCUSDT (binance), BTC/USD (ccxt), SPY (etf/yahoo), EURUSD (fx)")
    d.add_argument("--timeframe", default="1d")
    d.add_argument("--start", help="premier mois gardé, AAAA-MM (par défaut : 2005-01 pour binance, ccxt et yahoo ; "
                                   "tout l'historique pour etf et fx)")
    d.add_argument("--end", help="dernier mois gardé, AAAA-MM (par défaut : jusqu'à la dernière bougie clôturée)")
    d.add_argument("--exchange", default="kraken", help="plateforme ccxt (source ccxt)")
    d.add_argument("--cache", default="data/raw")
    d.add_argument("--all-listings", action="store_true",
                   help="crypto : tout garder malgré une interruption de cotation d'au moins 7 jours "
                        "(par défaut, seule la dernière période : le symbole a pu être repris par un autre actif)")
    d.add_argument("--out", required=True)
    d.set_defaults(func=cmd_download)

    def data_args(sp):
        sp.add_argument("--data", required=True, help="fichier CSV de bougies")
        sp.add_argument("--config", help="config.yaml (stratégie, frais, limites)")
        sp.add_argument("--strategy", choices=sorted(REGISTRY))
        sp.add_argument("--param", action="append", help="paramètre de stratégie, ex. entry=55")
        sp.add_argument("--timeframe", help="déduite des données par défaut")
        sp.add_argument("--fee", type=float, help="frais par ordre, ex. 0.008 pour 0,80 %%")
        sp.add_argument("--slippage", type=float)
        sp.add_argument("--costs", choices=sorted(COST_PRESETS),
                        help="modèle de coûts d'une classe d'actifs (frais, glissement, portage)")
        sp.add_argument("--start", help="date de début AAAA-MM-JJ")
        sp.add_argument("--end", help="date de fin AAAA-MM-JJ")

    b = sub.add_parser("backtest", help="tester une stratégie sur l'historique")
    data_args(b)
    b.add_argument("--capital", type=float, help="capital de départ (par défaut : celui de --config, sinon 10 000)")
    b.add_argument("--report", help="fichier HTML de rapport")
    b.add_argument("--trades", help="fichier CSV des ordres simulés")
    b.add_argument("--entry-orders", choices=["market", "limit"], default="market",
                   help="market : ordres au marché, comme le bot réel (par défaut) ; limit : étude d'ordres "
                        "limites au cours de clôture, valables une bougie (les stops restent au marché)")
    b.add_argument("--maker-fee", type=float,
                   help=f"frais d'un ordre limite, ex. {MAKER_FEE} pour 0,40 %% (par défaut), avec --entry-orders limit")
    b.add_argument("--limit-margin", type=float,
                   help=f"marge que la bougie doit franchir pour exécuter l'ordre limite (par défaut {LIMIT_MARGIN}, "
                        "soit 0,05 %%)")
    b.add_argument("--unfilled", choices=["wait", "market"],
                   help="ordre limite non exécuté : wait, la stratégie redécide à la clôture (par défaut) ; "
                        "market, ordre au marché à l'ouverture suivante")
    b.set_defaults(func=cmd_backtest)

    s = sub.add_parser("sweep", help="sensibilité aux paramètres")
    data_args(s)
    s.add_argument("--capital", type=float, help="capital de départ (par défaut : celui de --config, sinon 10 000)")
    s.add_argument("--grid", action="append", help="ex. entry=20,55,100 (répétable)")
    s.add_argument("--sort", default="sharpe")
    s.set_defaults(func=cmd_sweep)

    w = sub.add_parser("walkforward", help="validation walk-forward")
    data_args(w)
    w.add_argument("--capital", type=float, help="capital de départ (par défaut : celui de --config, sinon 10 000)")
    w.add_argument("--grid", action="append", help="ex. entry=20,55,100 (répétable)")
    w.add_argument("--train", type=int, default=1095, help="bougies d'apprentissage")
    w.add_argument("--test", type=int, default=365, help="bougies de test")
    w.add_argument("--objective", default="sharpe", choices=OBJECTIVES)
    w.set_defaults(func=cmd_walkforward)

    lb = sub.add_parser("lab", help="labo virtuel : plusieurs bots, tournoi de stratégies, portefeuille")
    lb.add_argument("--config", default="lab.yaml")
    lb.add_argument("--report", help="fichier HTML du tableau de bord")
    lb.add_argument("--no-simulate", action="store_true", help="sans rejouer le vrai bot sur la plateforme virtuelle")
    lb.set_defaults(func=cmd_lab)

    sm = sub.add_parser("simulate", help="faire tourner le vrai bot sur une plateforme virtuelle (historique rejoué)")
    data_args(sm)
    sm.add_argument("--symbol", default="BTC/USD", help="paire au format BASE/COTATION")
    sm.add_argument("--capital", type=float, help="capital de départ (par défaut : celui de --config, sinon 10 000)")
    sm.add_argument("--from", dest="from_date", help="date à laquelle le bot démarre (AAAA-MM-JJ)")
    sm.add_argument("--state-dir", default="state/virtuel", help="dossier de l'état et du journal simulés")
    sm.set_defaults(func=cmd_simulate)

    r = sub.add_parser("run", help="lancer le bot (papier ou réel selon config.yaml)")
    r.add_argument("--config", required=True)
    r.add_argument("--once", action="store_true", help="un seul cycle (pour cron)")
    r.set_defaults(func=cmd_run)

    st = sub.add_parser("status", help="état du bot")
    st.add_argument("--config", required=True)
    st.add_argument("--offline", action="store_true", help="sans lire le prix actuel")
    st.set_defaults(func=cmd_status)

    c = sub.add_parser("check", help="vérifier configuration, marché et clés API (lecture seule)")
    c.add_argument("--config", required=True)
    c.set_defaults(func=cmd_check)

    h = sub.add_parser("reset-halt", help="lever l'arrêt du bot après vérification")
    h.add_argument("--config", required=True)
    h.add_argument("--reset-peak", action="store_true", help="repartir du capital actuel pour le coupe-circuit")
    h.add_argument("--clear-pending", action="store_true",
                   help="oublier un ordre en suspens que vous avez vérifié vous-même sur la plateforme")
    h.add_argument("--rebase", action="store_true",
                   help="réel : relire le solde et compter comme « hors bot » l'actif ajouté à la main")
    h.set_defaults(func=cmd_reset_halt)

    pf = sub.add_parser("portfolio", help="plusieurs cryptos sur un même compte : un bot par crypto")
    pf.add_argument("action", choices=["run", "status", "check", "report", "reset-halt"],
                    help="run : faire tourner ; status : état (sans connexion) ; check : vérifier avant de lancer ; "
                         "report : tableau de bord HTML ; reset-halt : lever l'arrêt d'un bot")
    pf.add_argument("--config", default="portefeuille.yaml")
    pf.add_argument("--once", action="store_true", help="run : un seul passage (cron, systemd, launchd...)")
    pf.add_argument("--report", help="report : fichier HTML (par défaut reports/portefeuille.html)")
    pf.add_argument("--symbol", help="reset-halt : le bot concerné, ex. BTC/USD")
    pf.add_argument("--reset-peak", action="store_true", help="reset-halt : repartir du capital actuel")
    pf.add_argument("--clear-pending", action="store_true", help="reset-halt : oublier un ordre en suspens vérifié")
    pf.add_argument("--rebase", action="store_true", help="reset-halt : relire le solde (réel)")
    pf.set_defaults(func=cmd_portfolio)

    u = sub.add_parser("universe", help="test sans biais du survivant : les stratégies sur les cryptos de chaque année")
    u.add_argument("--config", default="univers.yaml")
    u.add_argument("--download", action="store_true", help="choisir les univers et télécharger ce qui manque")
    u.add_argument("--refresh", action="store_true", help="tout rechoisir et tout retélécharger")
    u.add_argument("--report", help="fichier HTML du tableau de bord")
    u.set_defaults(func=cmd_universe)
    return p


def load_env_files(config: str | None) -> None:
    """Fichiers .env, sans écraser une variable déjà définie : d'abord celui du
    dossier du fichier de configuration (comme state_dir, utile avec cron),
    puis celui du dossier courant."""
    paths = [Path(config).resolve().parent / ".env"] if config else []
    paths.append(Path(".env").resolve())
    for path in dict.fromkeys(paths):
        load_dotenv(path)


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command not in ("run",):
        setup_logging(verbose=args.verbose)
    try:
        load_env_files(getattr(args, "config", None))
        return args.func(args)
    except KeyboardInterrupt:
        print("\nInterrompu.")
        return 130
    except Exception as exc:
        if args.verbose:
            raise
        print(f"Erreur : {exc}", file=sys.stderr)
        return 1
