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
