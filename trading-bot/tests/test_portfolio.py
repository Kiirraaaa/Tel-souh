"""Portefeuille de bots : plusieurs cryptos sur un même compte, une seule commande."""

import json
import logging
import re

import pytest

from tradebot.notify import NullNotifier
from tradebot.portfolio import build_portfolio, check_lines, load_portfolio, status_lines, summary_text
from tradebot.state import file_lock
from tradebot.strategies import build_strategy
from tradebot.virtual import VirtualExchange

from conftest import close_time, make_candles

YAML = """
mode: {mode}
exchange: {{id: virtuel, timeframe: 1d}}
state_dir: etat
defaults:
  strategy: {{name: donchian, params: {{entry: 20, exit: 10}}}}
  risk: {{max_drawdown_halt: 1.0, min_order_value: 10}}
  costs: {{fee_rate: 0.001, slippage: 0.0}}
bots:
  - {{symbol: BTC/USD, capital: 6000}}
  - {{symbol: ETH/USD, capital: 4000, risk: {{rebalance_threshold: 0.3}}}}
"""


class Recorder(NullNotifier):
    def __init__(self) -> None:
        super().__init__()
        self.sent: list[str] = []

    def send(self, text: str, level: int = logging.INFO) -> None:
        self.sent.append(text)


def write(tmp_path, text: str):
    path = tmp_path / "portefeuille.yaml"
    path.write_text(text, encoding="utf-8")
    return path


def setup(tmp_path, mode="live", cash=10_000.0, n=400):
    cfg = load_portfolio(write(tmp_path, YAML.format(mode=mode)))
    btc = make_candles(n, seed=1)
    eth = make_candles(n, seed=2, price=50.0)
    ex = VirtualExchange({"BTC/USD": btc, "ETH/USD": eth}, "1d", cash=cash, fee_rate=0.001, slippage=0.0,
                         min_cost=5.0, min_amount=1e-6, kraken_like=True)
    notifier = Recorder()
    pf = build_portfolio(cfg, exchange=ex, notifier=notifier)
    for t in pf.traders:
        t.broker.sleep = lambda s: None
        t.broker.fill_timeout = 1
        t.broker.resolve_delays = (0.0,)
    warmup = build_strategy("donchian", "1d", {"entry": 20, "exit": 10}).warmup
    return cfg, pf, ex, btc, notifier, warmup


def run(pf, ex, candles, start, end):
    reports = []
    for i in range(start, end):
        now = close_time(candles, i)
        ex.set_time(now)
        reports.append(pf.run_once(now))
    return reports


def test_load_portfolio_merges_defaults_and_separates_states(tmp_path):
    cfg = load_portfolio(write(tmp_path, YAML.format(mode="paper")))
    btc, eth = cfg.bots
    assert (btc.exchange.symbol, eth.exchange.symbol) == ("BTC/USD", "ETH/USD")
    assert eth.risk.rebalance_threshold == 0.3 and eth.risk.min_order_value == 10  # défaut complété
    assert btc.strategy.params == {"entry": 20, "exit": 10}
    assert cfg.quote == "USD" and cfg.total_capital == 10_000
    # Un dossier d'état par bot, rangé à côté du fichier (et non du dossier courant).
    assert btc.state_dir == str(tmp_path / "etat" / "btc-usd")
    assert eth.state_dir == str(tmp_path / "etat" / "eth-usd")
    assert not btc.notify.heartbeat  # le résumé vient du portefeuille


@pytest.mark.parametrize("bots, message", [
    ("[{symbol: BTC/USD, capital: 100}, {symbol: BTC/USD, capital: 100}]", "Une crypto = un bot"),
    ("[{symbol: BTC/USD, capital: 100}, {symbol: ETH/EUR, capital: 100}]", "même devise de cotation"),
    ("[{symbol: BTC/USD, capital: 100, levier: 2}]", "inconnue"),
    ("[{symbol: BTC/USD}]", "obligatoires"),
    ("[]", "Aucun bot"),
    ("[{symbol: BTC/USD:USD, capital: 100}]", "dérivé"),
])
def test_load_portfolio_rejects_dangerous_configs(tmp_path, bots, message):
    text = f"mode: paper\nexchange: {{id: virtuel}}\nbots: {bots}\n"
    with pytest.raises(ValueError, match=message):
        load_portfolio(write(tmp_path, text))


def test_load_portfolio_rejects_a_shared_symbol_and_unknown_keys(tmp_path):
    with pytest.raises(ValueError, match="chaque bot indique sa propre paire"):
        load_portfolio(write(tmp_path, "exchange: {id: virtuel, symbol: BTC/USD}\nbots: [{symbol: BTC/USD, capital: 1}]"))
    with pytest.raises(ValueError, match="inconnue"):
        load_portfolio(write(tmp_path, "capitale: 3\nbots: [{symbol: BTC/USD, capital: 1}]"))


def test_bots_share_one_account_and_their_ledgers_match_it(tmp_path):
    """Deux bots, deux cryptos, un compte : chacun pose et déplace son propre
    stop, et la somme des grands livres est exactement le solde du compte."""
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path)
    reports = run(pf, ex, candles, warmup - 1, len(candles) - 1)
    assert not [o for r in reports for o in r.errors]
    for t in pf.traders:
        assert t.store.journal_path.exists(), f"{t.cfg.exchange.symbol} n'a jamais tradé"
        state = t.store.load()
        assert not state.halted and state.pending is None
        base = t.cfg.base
        held = ex.free[base] + ex.used[base]
        assert held == pytest.approx(state.qty, rel=1e-9, abs=1e-9)
        open_orders = ex.fetch_open_orders(t.cfg.exchange.symbol)
        if state.qty > 0:
            assert [o["id"] for o in open_orders] == [state.stop_order_id]
        else:
            assert open_orders == []
    cash = sum(t.store.load().cash for t in pf.traders)
    assert ex.free["USD"] + ex.used["USD"] == pytest.approx(cash, rel=1e-9)
    total = reports[-1].total_equity
    assert total == pytest.approx(sum(t.last_equity() for t in pf.traders))
    assert "Total" in summary_text(cfg, reports[-1])


def test_a_failing_bot_does_not_stop_the_others_and_is_reported_once(tmp_path):
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path)
    start = warmup - 1
    run(pf, ex, candles, start, start + 5)
    btc, eth = pf.traders
    real = btc.broker.fetch_candles

    def broken(limit):
        raise RuntimeError("panne de la plateforme")

    btc.broker.fetch_candles = broken
    notifier.sent.clear()
    first, second = run(pf, ex, candles, start + 5, start + 7)
    for rep in (first, second):
        assert rep.outcomes[0].error and "panne" in rep.outcomes[0].error
        assert rep.outcomes[1].error is None and rep.outcomes[1].action != "erreur"
    errors = [m for m in notifier.sent if "panne" in m]
    assert len(errors) == 1  # signalée une fois, pas à chaque passage de cron
    assert json.loads((pf.dir / "erreurs.json").read_text()) == {"BTC/USD": first.outcomes[0].error}
    assert "panne" in (pf.dir / "passages.csv").read_text()
    # Retour à la normale : rattrapage et message de rétablissement.
    btc.broker.fetch_candles = real
    rep = run(pf, ex, candles, start + 7, start + 8)[0]
    assert not rep.errors
    assert any("rétabli" in m for m in notifier.sent)
    assert json.loads((pf.dir / "erreurs.json").read_text()) == {}


def test_live_bots_start_only_if_the_account_has_their_cash(tmp_path):
    """En réel, un nouveau bot ne démarre qu'avec sa part entière : le premier
    trouve la sienne, le second attend (« non lancé ») sans bloquer l'autre,
    puis démarre quand l'argent arrive."""
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path, cash=9_000.0)
    btc, eth = pf.traders
    out = run(pf, ex, candles, warmup - 1, warmup)[0].outcomes
    assert btc.store.exists() and out[0].error is None
    assert not eth.store.exists()  # aucun bot démarré avec une part incomplète
    assert out[1].action == "non lancé" and "liquidités insuffisantes" in out[1].note
    ok, lines = check_lines(cfg, ex)
    assert not ok and any("Liquidités" in line for line in lines)
    ex.free["USD"] += 1_000.0  # l'argent manquant arrive sur le compte
    run(pf, ex, candles, warmup, warmup + 1)
    assert eth.store.exists() and eth.store.load().initial_capital == 4_000.0


def test_two_passes_cannot_run_at_the_same_time(tmp_path):
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path)
    with file_lock(pf.dir / "portefeuille.lock", "test"):
        with pytest.raises(RuntimeError, match="Une autre instance"):
            pf.run_once(close_time(candles, warmup - 1))


def test_cleanup_never_cancels_another_bots_stop(tmp_path):
    """Même si la plateforme renvoie les ordres de tout le compte, le ménage
    d'un bot ne touche pas au stop d'un autre marché."""
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path)
    holding = []
    for i in range(warmup - 1, len(candles) - 1):
        run(pf, ex, candles, i, i + 1)
        holding = [t for t in pf.traders if t.store.load().qty > 0 and t.store.load().stop_order_id]
        if holding:
            break
    assert holding, "scénario : au moins un bot doit être investi"
    owner = holding[0]
    other = next(t for t in pf.traders if t is not owner)
    stop_id = owner.store.load().stop_order_id
    every = ex.fetch_open_orders
    ex.fetch_open_orders = lambda symbol=None, since=None, limit=None, params=None: every(None, since, limit, params)
    other.broker._cancel_orphans()
    assert ex.fetch_order(stop_id)["status"] == "open"


def test_status_and_paper_mode(tmp_path):
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path, mode="paper")
    assert status_lines(cfg)[1].endswith("(part 6,000.00 USD)")  # pas encore démarré
    reports = run(pf, ex, candles, warmup - 1, warmup + 60)
    assert not [o for r in reports for o in r.errors]
    lines = status_lines(cfg)
    assert any(line.startswith("• BTC/USD (donchian)") for line in lines)
    assert lines[-1].startswith("Total :")
    ok, lines = check_lines(cfg, ex)
    assert ok and len(lines) == 3


def test_a_blocking_error_in_a_scheduled_pass_is_reported_once(tmp_path):
    """Cron relance le portefeuille tous les quarts d'heure : une erreur qui
    bloque tout le passage (ici, le passage précédent pas encore fini) n'est
    signalée qu'une fois, puis son rétablissement."""
    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path)
    with file_lock(pf.dir / "portefeuille.lock", "test"):
        for i in (warmup - 1, warmup):
            now = close_time(candles, i)
            ex.set_time(now)
            assert pf.run_scheduled(now) is None
    assert sum("Passage en échec" in m for m in notifier.sent) == 1
    now = close_time(candles, warmup + 1)
    ex.set_time(now)
    report = pf.run_scheduled(now)
    assert report is not None and not report.errors
    assert any("Passage rétabli" in m for m in notifier.sent)
    assert not (pf.dir / "erreur-passage.txt").exists()


def test_report_page_and_commands(tmp_path, capsys):
    from tradebot.cli import main
    from tradebot.portfolio_report import equity_curves, render_portfolio, total_curve

    cfg, pf, ex, candles, notifier, warmup = setup(tmp_path, mode="paper")
    path = str(tmp_path / "portefeuille.yaml")
    assert "Pas encore de relevé" in render_portfolio(cfg)
    run(pf, ex, candles, warmup - 1, warmup + 80)
    curves = equity_curves(cfg)
    assert set(curves) == {"BTC/USD", "ETH/USD"} and all(len(s) == 81 for s in curves.values())
    total = total_curve(cfg, curves)
    assert total.iloc[-1] == pytest.approx(sum(t.last_equity() for t in pf.traders))
    page = render_portfolio(cfg)
    assert "Portefeuille de 2 bots" in page and "papier" in page
    assert not re.search(r"\bnan\b", page, re.IGNORECASE)  # aucune valeur manquante affichée

    out = tmp_path / "pages" / "pf.html"
    assert main(["portfolio", "report", "--config", path, "--report", str(out)]) == 0
    assert out.read_text(encoding="utf-8").startswith("<!DOCTYPE html>")
    assert main(["portfolio", "status", "--config", path]) == 0
    assert "Total :" in capsys.readouterr().out
    assert main(["portfolio", "reset-halt", "--config", path, "--symbol", "SOL/USD"]) == 1
    assert "BTC/USD, ETH/USD" in capsys.readouterr().err
    assert main(["portfolio", "reset-halt", "--config", path, "--symbol", "btc/usd"]) == 0
    assert "pas arrêté" in capsys.readouterr().out
