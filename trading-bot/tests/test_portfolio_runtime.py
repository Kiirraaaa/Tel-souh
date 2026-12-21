"""Portefeuille et bot seul en marche : pannes au démarrage, nouveaux bots,
notifications envoyées une seule fois, parts de départ."""

import logging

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
