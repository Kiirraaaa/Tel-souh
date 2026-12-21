"""Portefeuille et bot seul en marche : pannes au démarrage, nouveaux bots,
notifications envoyées une seule fois, parts de départ."""

import json
import logging
import time
from datetime import datetime, timezone

import ccxt
import pandas as pd
import pytest

from tradebot.broker import OrderUncertain
from tradebot.notify import NullNotifier
from tradebot.portfolio import build_portfolio, load_portfolio
from tradebot.strategies import build_strategy
from tradebot.virtual import VirtualExchange

from conftest import close_time, make_candles
from test_live import make_trader

HEAD = """
mode: {mode}
exchange: {{id: virtuel, timeframe: 1d}}
state_dir: etat
defaults:
  strategy: {{name: donchian, params: {{entry: 20, exit: 10}}}}
  risk: {{max_drawdown_halt: 1.0, min_order_value: 10}}
  costs: {{fee_rate: 0.001, slippage: 0.0}}
bots:
"""
BOTS = "  - {symbol: BTC/USD, capital: 6000}\n  - {symbol: ETH/USD, capital: 4000, risk: {rebalance_threshold: 0.3}}\n"
WARMUP = build_strategy("donchian", "1d", {"entry": 20, "exit": 10}).warmup


class Recorder(NullNotifier):
    def __init__(self) -> None:
        super().__init__()
        self.sent: list[tuple[int, str]] = []

    def send(self, text: str, level: int = logging.INFO) -> None:
        self.sent.append((level, text))

    def texts(self, part: str, level: int | None = None) -> list[str]:
        return [t for lvl, t in self.sent if part in t and (level is None or lvl == level)]


def write(tmp_path, mode="live", bots=BOTS):
    path = tmp_path / "portefeuille.yaml"
    path.write_text(HEAD.format(mode=mode) + bots, encoding="utf-8")
    return path


def market(n=400, cash=10_000.0):
    candles = {"BTC/USD": make_candles(n, seed=1), "ETH/USD": make_candles(n, seed=2, price=50.0),
               "SOL/USD": make_candles(n, seed=3, price=20.0)}
    ex = VirtualExchange(candles, "1d", cash=cash, fee_rate=0.001, slippage=0.0, min_cost=5.0, min_amount=1e-6,
                         kraken_like=True)
    return ex, candles["BTC/USD"]


def fast(pf):
    for t in pf.traders:
        t.broker.sleep = lambda s: None
        t.broker.fill_timeout = 1
        t.broker.resolve_delays = (0.0,)
    return pf


def portfolio(path, ex, notifier=None):
    cfg = load_portfolio(path)
    return cfg, fast(build_portfolio(cfg, exchange=ex, notifier=notifier or Recorder()))


def run(pf, ex, candles, start, end, scheduled=False):
    reports = []
    for i in range(start, end):
        now = close_time(candles, i)
        ex.set_time(now)
        reports.append(pf.run_scheduled(now) if scheduled else pf.run_once(now))
    return reports


# --------------------------------------------------------------------------- #
# Erreurs signalées une seule fois
# --------------------------------------------------------------------------- #

def test_stale_data_error_has_a_stable_text(tmp_path):
    """L'erreur « données périmées » donne l'heure de clôture de la dernière
    bougie, pas son âge : même texte d'un passage à l'autre."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    t = close_time(candles, 299)
    ex.set_time(t)
    trader.run_cycle(t)
    texts = []
    for minutes in (0, 15, 90):
        now = t + pd.Timedelta(days=3, minutes=minutes)
        ex.set_time(now)
        with pytest.raises(RuntimeError, match="périmées") as err:
            trader.run_cycle(now)
        texts.append(str(err.value))
    closed = candles.index[299] + pd.Timedelta(days=1)
    assert texts == [f"Données périmées : dernière bougie clôturée le {closed:%Y-%m-%d %H:%M} UTC"] * 3


def test_a_frozen_candle_feed_is_reported_once_by_the_portfolio(tmp_path):
    ex, btc = market()
    cfg, pf = portfolio(write(tmp_path), ex)
    k = WARMUP + 10
    run(pf, ex, btc, WARMUP - 1, k)
    real, frozen = ex.fetch_ohlcv, int(btc.index[k].value // 1_000_000)

    def stuck(symbol, timeframe=None, since=None, limit=None, params=None):
        rows = real(symbol, timeframe, since, limit, params)
        return [r for r in rows if r[0] <= frozen] if symbol == "BTC/USD" else rows

    ex.fetch_ohlcv = stuck
    pf.notifier.sent.clear()
    errors = []
    for m in range(6):  # six passages de cron, un quart d'heure d'écart
        now = close_time(btc, k + 3) + pd.Timedelta(minutes=15 * m)
        ex.set_time(now)
        errors.append(pf.run_scheduled(now).outcomes[0].error)
    assert len(set(errors)) == 1 and "périmées" in errors[0]
    assert len(pf.notifier.texts("BTC/USD : erreur pendant le cycle", logging.ERROR)) == 1


@pytest.mark.parametrize("message", [
    "l'ordre tb0123 est encore en cours sur la plateforme : nouvel essai plus tard",
    "La clé API ne peut pas consulter les ordres (refus) : donnez-lui le droit de lecture des ordres",
    "Ordre 42 exécuté sans prix lisible",
])
def test_uncertain_orders_are_left_to_the_bot_whatever_their_text(tmp_path, message):
    """Un ordre incertain est déjà signalé par le bot : le portefeuille ne le
    renvoie pas, quel que soit le début du message."""
    ex, btc = market()
    cfg, pf = portfolio(write(tmp_path), ex)
    run(pf, ex, btc, WARMUP - 1, WARMUP + 1)

    def uncertain(now=None):
        raise OrderUncertain(message)

    pf.traders[0].run_cycle = uncertain
    pf.notifier.sent.clear()
    out = run(pf, ex, btc, WARMUP + 1, WARMUP + 2)[0].outcomes[0]
    assert out.error == message and out.notified
    assert not pf.notifier.texts("erreur pendant le cycle")


# --------------------------------------------------------------------------- #
# Bot arrêté : rien de nouveau tant qu'aucune bougie n'est clôturée
# --------------------------------------------------------------------------- #

def passages(pf) -> int:
    path = pf.dir / "passages.csv"
    return len(path.read_text(encoding="utf-8").splitlines()) if path.exists() else 0


def summaries(notifier) -> int:
    return len(notifier.texts("Portefeuille de 2 bots"))


def test_a_halted_bot_is_not_news_on_every_cron_pass(tmp_path):
    ex, btc = market()
    cfg, pf = portfolio(write(tmp_path), ex)
    k = WARMUP + 5
    run(pf, ex, btc, WARMUP - 1, k)
    ex.free["BTC"] += 0.5  # achat à la main : anomalie, le bot s'arrête à la bougie suivante
    for halted in run(pf, ex, btc, k, k + 2):
        assert halted.outcomes[0].action == "arrêté" and halted.outcomes[0].new_candle
    assert pf.traders[0].store.load().halted
    rows, sent = passages(pf), summaries(pf.notifier)
    for m in range(1, 7):  # six passages de cron sur la même bougie
        now = close_time(btc, k + 1) + pd.Timedelta(minutes=15 * m)
        ex.set_time(now)
        out = pf.run_scheduled(now).outcomes[0]
        assert out.action == "arrêté" and not out.new_candle
    assert passages(pf) == rows and summaries(pf.notifier) == sent
    # Bougie suivante : une ligne par bot et un résumé, une seule fois.
    run(pf, ex, btc, k + 2, k + 3, scheduled=True)
    assert passages(pf) == rows + 2 and summaries(pf.notifier) == sent + 1


def test_a_stop_filled_between_two_candles_is_news(tmp_path):
    """Stop exécuté chez la plateforme entre deux clôtures : enregistré au
    passage suivant, journalisé et résumé, même sans nouvelle bougie."""
    ex, btc = market()
    cfg, pf = portfolio(write(tmp_path), ex)
    btc_bot = pf.traders[0]
    for i in range(WARMUP - 1, len(btc) - 2):
        run(pf, ex, btc, i, i + 1)
        state = btc_bot.store.load()
        if state.qty > 0 and state.stop_order_id:
            break
    order = ex.orders[state.stop_order_id]
    ex._fill(order, order["stopPrice"])  # la plateforme exécute le stop
    rows, sent = passages(pf), summaries(pf.notifier)
    now = close_time(btc, i) + pd.Timedelta(minutes=15)
    ex.set_time(now)
    out = pf.run_once(now).outcomes[0]
    assert out.action == "stop" and out.new_candle
    assert btc_bot.store.load().qty == 0
    assert passages(pf) == rows + 1 and summaries(pf.notifier) == sent + 1


def test_a_halt_for_an_uncertain_order_is_notified_once(tmp_path):
    """Clé API sans droit de lecture des ordres : le bot s'arrête et le dit
    une fois, pas à chaque passage de cron."""
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    trader.notifier = Recorder()
    now = close_time(candles, 100)
    ex.set_time(now)
    trader.run_cycle(now)
    state = trader.store.load()
    state.pending = {"client_id": "tb0123", "side": "sell", "amount": 1.0, "value": 100.0, "reason": "test",
                     "candle": state.last_candle, "sent_at": pd.Timestamp(now).isoformat(), "base_before": 0.0}
    trader.store.save(state)

    def refused(client_id, order_id=None, since=None):
        raise OrderUncertain("La clé API ne peut pas consulter les ordres (refus)", halt=True)

    trader.broker.find_order = refused
    for m in range(1, 5):
        later = now + pd.Timedelta(minutes=15 * m)
        ex.set_time(later)
        with pytest.raises(OrderUncertain):
            trader.run_cycle(later)
    assert trader.store.load().halted
    assert len(trader.notifier.texts("BOT ARRÊTÉ", logging.ERROR)) == 1


# --------------------------------------------------------------------------- #
# Pannes au démarrage
# --------------------------------------------------------------------------- #

def without(ex, symbol):
    """La plateforme ne propose plus `symbol` (paire retirée ou renommée)."""
    real = ex.load_markets

    def load_markets():
        markets = real()
        markets.pop(symbol, None)
        return markets

    ex.load_markets = load_markets
    return real


def test_a_bot_whose_market_is_gone_does_not_stop_the_others(tmp_path):
    ex, btc = market()
    path = write(tmp_path)
    cfg, pf = portfolio(path, ex)
    k = WARMUP + 30
    run(pf, ex, btc, WARMUP - 1, k)
    eth_equity = pf.traders[1].last_equity()
    real = without(ex, "ETH/USD")
    notifier = Recorder()
    cfg, pf = portfolio(path, ex, notifier)  # passage suivant de cron : nouvelle connexion
    assert [t.cfg.exchange.symbol for t in pf.traders] == ["BTC/USD"]
    reports = run(pf, ex, btc, k, k + 3, scheduled=True)
    for i, rep in enumerate(reports, start=k):
        btc_out, eth_out = rep.outcomes
        assert btc_out.error is None and btc_out.candle == btc.index[i].isoformat()
        assert eth_out.action == "erreur" and eth_out.equity == pytest.approx(eth_equity)
    assert {r.outcomes[1].error for r in reports} == {"ValueError: ETH/USD n'existe pas sur virtuel"}
    assert len(notifier.texts("ETH/USD : erreur pendant le cycle", logging.ERROR)) == 1
    assert pf.traders[0].store.load().last_candle == btc.index[k + 2].isoformat()
    # La paire revient : le bot reprend, et son rétablissement est signalé.
    ex.load_markets = real
    cfg, pf = portfolio(path, ex, notifier)
    rep = run(pf, ex, btc, k + 3, k + 4, scheduled=True)[0]
    assert not rep.errors and notifier.texts("ETH/USD : cycle rétabli")
    assert json.loads((pf.dir / "erreurs.json").read_text(encoding="utf-8")) == {}


def market_until_today(n=150):
    """Bougies jusqu'à aujourd'hui : pour la ligne de commande, qui lit l'horloge."""
    today = pd.Timestamp.now(tz="UTC").normalize()
    start = (today - pd.Timedelta(days=n - 1)).strftime("%Y-%m-%d")
    candles = {"BTC/USD": make_candles(n, seed=1, start=start), "ETH/USD": make_candles(n, seed=2, price=50.0, start=start)}
    ex = VirtualExchange(candles, "1d", cash=10_000.0, fee_rate=0.001, slippage=0.0, min_cost=5.0, min_amount=1e-6,
                         kraken_like=True)
    ex.set_time(datetime.now(timezone.utc))
    return ex


@pytest.fixture
def cli_env(monkeypatch):
    """Ligne de commande en réel, sans clés ni confirmation, notifications enregistrées."""
    for name in ("TRADEBOT_CONFIRM_LIVE", "TRADEBOT_API_KEY", "TRADEBOT_API_SECRET"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(time, "sleep", lambda s: None)
    notifier = Recorder()
    monkeypatch.setattr("tradebot.notify.Notifier", lambda telegram=False: notifier)
    return notifier


def test_a_portfolio_that_cannot_start_is_logged_and_reported_once(tmp_path, monkeypatch, cli_env):
    from tradebot.cli import main

    notifier = cli_env
    path = str(write(tmp_path))
    args = ["portfolio", "run", "--config", path, "--once"]
    state = tmp_path / "etat"
    assert main(args) == 1 and main(args) == 1  # confirmation du mode réel absente
    failures = notifier.texts("Passage en échec", logging.ERROR)
    assert len(failures) == 1 and "TRADEBOT_CONFIRM_LIVE" in failures[0]
    log = (state / "portefeuille.log").read_text(encoding="utf-8")
    assert "Démarrage du portefeuille impossible" in log and "TRADEBOT_CONFIRM_LIVE" in log
    assert (state / "erreur-passage.txt").exists()
    monkeypatch.setenv("TRADEBOT_CONFIRM_LIVE", "oui")
    assert main(args) == 1 and main(args) == 1  # clés API absentes : autre erreur, signalée une fois
    failures = notifier.texts("Passage en échec", logging.ERROR)
    assert len(failures) == 2 and "Clés API manquantes" in failures[1]
    assert not notifier.texts("Passage rétabli")
    ex = market_until_today()
    monkeypatch.setattr("tradebot.portfolio.connect", lambda cfg: ex)
    assert main(args) == 0
    assert len(notifier.texts("Passage rétabli")) == 1
    assert not (state / "erreur-passage.txt").exists()


SINGLE = """
mode: live
capital: 1000
exchange: {id: virtuel, symbol: BTC/USD, timeframe: 1d}
strategy: {name: buy_hold}
risk: {max_drawdown_halt: 1.0}
state_dir: state
"""


def test_single_bot_errors_are_logged_and_reported_once(tmp_path, monkeypatch, cli_env):
    from tradebot.cli import main

    notifier = cli_env
    path = tmp_path / "config.yaml"
    path.write_text(SINGLE, encoding="utf-8")
    args = ["run", "--config", str(path), "--once"]
    assert main(args) == 1 and main(args) == 1  # démarrage impossible : confirmation absente
    assert len(notifier.texts("Démarrage impossible", logging.ERROR)) == 1
    log = (tmp_path / "state" / "bot.log").read_text(encoding="utf-8")
    assert "Démarrage du bot impossible" in log and "TRADEBOT_CONFIRM_LIVE" in log
    monkeypatch.setenv("TRADEBOT_CONFIRM_LIVE", "oui")
    ex = market_until_today()
    monkeypatch.setattr("tradebot.broker.connect", lambda cfg: ex)
    real = ex.fetch_ohlcv

    def broken(*a, **k):
        raise ccxt.ExchangeError("bougies indisponibles")

    ex.fetch_ohlcv = broken
    assert main(args) == 2 and main(args) == 2  # erreur pendant le cycle, deux passages de cron
    assert len(notifier.texts("Erreur pendant le cycle", logging.ERROR)) == 1
    ex.fetch_ohlcv = real
    assert main(args) == 0 and main(args) == 0
    assert len(notifier.texts("Cycle rétabli")) == 1
    assert not (tmp_path / "state" / "erreur-cycle.txt").exists()
