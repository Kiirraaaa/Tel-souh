"""Résumé quotidien envoyé au téléphone : formats français, prochaine
condition annoncée par chaque stratégie (exactement celle de la clôture
suivante, sans regard vers l'avant), messages du bot seul et du portefeuille."""

import copy
import logging
import math
import re
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

from tradebot import formats as fmt
from tradebot.backtest import Costs, run_backtest
from tradebot.config import Config, ExchangeConfig, NotifyConfig, StrategyConfig
from tradebot.notify import NullNotifier
from tradebot.portfolio import BotOutcome, PortfolioReport, load_portfolio, reset_command, summary_text
from tradebot.risk import RiskLimits
from tradebot.state import BotState, StateStore
from tradebot.strategies import REGISTRY, build_strategy
from tradebot.strategies.base import Context
from tradebot.summary import LIMIT, bot_text, event_line, fit, worst_drawdown

from conftest import close_time, make_candles
from test_live import make_trader
from test_portfolio_runtime import BOTS, SOL, WARMUP, market, portfolio, write
from test_portfolio_runtime import run as run_portfolio

EPS = 1e-6  # « juste au-dessus / juste en dessous » d'un niveau annoncé


def plain(text: str) -> str:
    """Espaces insécables et signe moins remplacés, pour comparer simplement."""
    return text.replace(fmt.THIN, " ").replace(fmt.NBSP, " ").replace(fmt.MINUS, "-")


# --------------------------------------------------------------------------- #
# Formats
# --------------------------------------------------------------------------- #

def test_french_formats():
    assert plain(fmt.money(1234567.891, "USD")) == "1 234 567,89 USD"
    assert plain(fmt.money(-34.2, "USD", signed=True)) == "-34,20 USD"
    assert plain(fmt.money(34.2, signed=True)) == "+34,20"
    assert plain(fmt.price(95400.7, "USD")) == "95 400,70 USD"
    assert plain(fmt.price(0.45213)) == "0,4521"
    assert plain(fmt.price(0.0000123456)) == "0,00001235"
    assert plain(fmt.pct(0.093)) == "+9,3 %" and plain(fmt.pct(-0.068)) == "-6,8 %"
    assert fmt.pct(-0.068) == f"{fmt.MINUS}6,8{fmt.NBSP}%"
    assert plain(fmt.pct(0.98, digits=0, signed=False)) == "98 %"
    assert plain(fmt.quantity(0.012340000)) == "0,01234" and plain(fmt.quantity(1523.4, "ADA")) == "1 523,4 ADA"
    assert plain(fmt.level(81300.0, 87250.0, "USD")) == "81 300,00 USD (-6,8 %)"
    assert fmt.money(float("nan")) == fmt.money(None) == "—"
    # Jamais de « −0 » : une valeur arrondie à zéro n'a pas de signe moins.
    assert plain(fmt.pct(-0.0)) == "+0,0 %" and plain(fmt.pct(-0.00001, signed=False)) == "0,0 %"
    assert plain(fmt.money(-0.001, "USD", signed=True)) == "+0,00 USD" and plain(fmt.number(-0.004)) == "0,00"
    assert plain(fmt.money(-0.006, "USD", signed=True)) == "-0,01 USD"
    assert fmt.date("2026-12-01T10:20:30+00:00") == "01/12/2026"
    assert fmt.date(pd.Timestamp("2026-12-31 23:00", tz="UTC").value // 10**6) == "31/12/2026"
    assert fmt.candle("2026-12-20T00:00:00+00:00", "1d") == "du 20/12/2026"
    assert fmt.candle("2026-12-14T00:00:00+00:00", "1w") == "de la semaine du 14/12/2026"
    assert fmt.candle("2026-12-20T16:00:00+00:00", "4h") == "du 20/12/2026 à 20:00 UTC"


# --------------------------------------------------------------------------- #
# Prochaine condition : exactement celle que la stratégie appliquera
# --------------------------------------------------------------------------- #

VARIANTS = [
    ("donchian", {"allow_short": True}),
    ("donchian", {"entry": 20, "exit": 10}),
    ("tsmom", {"allow_short": True, "lookback": 120}),
    ("tsmom", {"monthly": False, "lookback": 120}),
    ("sma_filter", {"monthly": False}),
    ("sma_filter", {"sma": 50}),
    ("rsi2", {"trend_sma": 50}),
]
CASES = [pytest.param(name, params, id=name + "".join(f"-{k}={v}" for k, v in params.items()))
         for name, params in [(name, {}) for name in sorted(REGISTRY)] + VARIANTS]


def sign(x: float) -> int:
    return 0 if x == 0 else (1 if x > 0 else -1)


class Replay:
    """Le moteur du backtest réduit au sens de la position : stop touché
    pendant la bougie (plus bas, ou plus haut pour une vente à découvert),
    puis décision à la clôture. Garde la mémoire de la stratégie à chaque
    clôture."""

    def __init__(self, strategy, df: pd.DataFrame) -> None:
        self.strategy, self.df = strategy, df
        self.states: dict[int, tuple[dict, int, float | None]] = {}
        prepared = strategy.prepare(df)
        mem, pos, stop = {}, 0, None
        for i in range(strategy.warmup - 1, len(df)):
            row = prepared.iloc[i]
            pos, stop, stopped = self.touch(pos, stop, row)
            signal = strategy.decide(row.to_dict(), Context(pos != 0, stopped, mem, position=pos))
            pos = sign(signal.target_exposure)
            stop = signal.stop_price if pos else None
            self.states[i] = (copy.deepcopy(mem), pos, stop)
        self.prepared = prepared

    @staticmethod
    def touch(pos: int, stop: float | None, row) -> tuple[int, float | None, bool]:
        if pos > 0 and stop is not None and row["low"] <= stop:
            return 0, None, True
        if pos < 0 and stop is not None and row["high"] >= stop:
            return 0, None, True
        return pos, stop, False

    def outlook(self, t: int):
        mem, pos, _ = self.states[t]
        return self.strategy.outlook(self.prepared.iloc[t].to_dict(), Context(pos != 0, False, copy.deepcopy(mem),
                                                                              position=pos), "USD")

    def step(self, t: int, bars: list[dict]) -> list[tuple[int, bool]]:
        """Bougies ajoutées après la clôture t : (position après la décision,
        stop touché) à chaque nouvelle clôture."""
        mem, pos, stop = copy.deepcopy(self.states[t][0]), self.states[t][1], self.states[t][2]
        step = self.df.index[1] - self.df.index[0]
        index = pd.DatetimeIndex([self.df.index[t] + step * (j + 1) for j in range(len(bars))], name="time")
        extra = pd.DataFrame([{"volume": 1.0, **b} for b in bars], index=index)
        prepared = self.strategy.prepare(pd.concat([self.df.iloc[:t + 1], extra]))
        out = []
        for j in range(len(bars)):
            row = prepared.iloc[t + 1 + j]
            pos, stop, stopped = self.touch(pos, stop, row)
            signal = self.strategy.decide(row.to_dict(), Context(pos != 0, stopped, mem, position=pos))
            pos = sign(signal.target_exposure)
            stop = signal.stop_price if pos else None
            out.append((pos, stopped))
        return out


def bar(prev_close: float, close: float, low: float | None = None, span: float = 0.0) -> dict:
    """Bougie qui ouvre à la clôture précédente et clôture à `close`, de
    plus bas `low` (par défaut juste sous l'ouverture et la clôture) et
    d'amplitude au moins `span`."""
    lo = min(prev_close, close) * (1 - 1e-4) if low is None else low
    hi = max(prev_close, close, lo + span) * (1 + 1e-4)
    return {"open": prev_close, "high": hi, "low": lo, "close": close}


def samples(rep: Replay, per_state: int = 6) -> list[int]:
    """Quelques clôtures de chaque situation (hors marché, acheteur, vendeur),
    réparties sur l'historique."""
    by_state: dict[int, list[int]] = {}
    for t, (_, pos, _) in rep.states.items():
        if t < len(rep.df) - 40:  # de quoi ajouter les bougies d'une revue mensuelle
            by_state.setdefault(pos, []).append(t)
    picked = []
    for ts in by_state.values():
        picked += [ts[int(k)] for k in np.linspace(0, len(ts) - 1, min(per_state, len(ts)))]
    return sorted(set(picked))


def check_levels(rep: Replay, t: int) -> int:
    """Clôtures juste au-dessus et juste en dessous de chaque niveau annoncé :
    la décision suivante est celle que dit le texte. Renvoie le nombre de
    vérifications."""
    strategy, name = rep.strategy, rep.strategy.name
    mem, pos, stop = rep.states[t]
    row = rep.prepared.iloc[t]
    close = float(row["close"])
    o = rep.outlook(t)
    if o is None:
        return 0
    for value in o.levels.values():
        assert fmt.price(value, "USD") in o.text, (o.text, value)
    # Le texte annonce le bon sens : sortie en position, achat hors marché.
    words = o.text.lower()
    if pos > 0:
        assert any(w in words for w in ("sortie", "passage à la vente", "aucune vente")), o.text
    elif pos < 0:
        assert any(w in words for w in ("rachat", "passage à l'achat")), o.text
    else:
        assert "achat" in words and "sortie" not in words and "vente prévue" not in words, o.text
    checks = 0

    def after(c: float, **kw) -> tuple[int, bool]:
        return rep.step(t, [bar(close, c, **kw)])[0]

    if name == "donchian" and pos == 0:
        assert after(o.levels["entry"] * (1 + EPS)) == (1, False)
        assert after(o.levels["entry"] * (1 - EPS))[0] in (0, -1)
        checks += 2
        if "short_entry" in o.levels:
            assert after(o.levels["short_entry"] * (1 - EPS)) == (-1, False)
            assert after(o.levels["short_entry"] * (1 + EPS)) == (0, False)
            checks += 2
    elif name in ("donchian", "trend") and pos != 0:
        level = o.levels["stop"]
        assert level == stop
        if pos > 0:
            # Touché : vendu pendant la bougie ; frôlé sans être touché : rien.
            assert after(close, low=level * (1 - EPS))[1] is True
            safe = max(close, o.levels.get("trend", 0.0)) * 1.01
            assert after(safe, low=level * (1 + EPS), span=row["atr"] if name == "trend" else 0.0) == (1, False)
        else:
            assert rep.step(t, [{"open": close, "high": level * (1 + EPS), "low": close * 0.999,
                                 "close": close}])[0][1] is True
            assert rep.step(t, [{"open": close, "high": level * (1 - EPS), "low": close * 0.999,
                                 "close": close}])[0] == (-1, False)
        checks += 2
        if "trend" in o.levels:
            level, low = o.levels["trend"], stop * (1 + EPS)
            assert after(level * (1 - EPS), low=low, span=row["atr"]) == (0, False)
            assert after(level * (1 + EPS), low=low, span=row["atr"]) == (1, False)
            checks += 2
    elif name == "trend":
        # Le texte dit laquelle des deux conditions fixe le niveau.
        if "reprise" not in o.text:
            fast_above = row["ema_fast"] > row["ema_slow"]
            assert ("retour au-dessus de la moyenne 100 jours" in o.text) == fast_above, o.text
            assert ("moyenne 20 jours repasserait alors au-dessus" in o.text) == (not fast_above), o.text
            if fast_above:
                assert o.levels["entry"] == row["ema_slow"]
        assert after(o.levels["entry"] * (1 + EPS)) == (1, False)
        assert after(o.levels["entry"] * (1 - EPS)) == (0, False)
        checks += 2
    elif name in ("tsmom", "sma_filter"):
        monthly = strategy.params["monthly"]
        bars = 1 if not monthly else int(row["review_in"])
        flat = [bar(close, close)] * (bars - 1)
        if o.levels:
            level = o.levels["review"]
            up = rep.step(t, flat + [bar(close, level * (1 + EPS))])
            down = rep.step(t, flat + [bar(close, level * (1 - EPS))])
            assert all(p == pos for p, _ in up[:-1] + down[:-1]), "décision avant la revue annoncée"
            assert up[-1][0] == 1
            assert down[-1][0] == (-1 if strategy.allows_short else 0)
            checks += 2
        else:
            # Niveau inconnu d'ici la revue : aucune décision ne change avant.
            assert monthly and bars > 1
            for move in (1.3, 0.7):
                assert rep.step(t, [bar(close, close * move)])[0][0] == pos
            checks += 2
    elif name == "rsi2" and pos == 0:
        lo, hi = o.levels["floor"], o.levels["ceiling"]
        assert after(hi * (1 + EPS))[0] == 0 and after(lo * (1 - EPS))[0] == 0
        checks += 2
        if lo < hi:
            assert after(hi * (1 - EPS))[0] == 1 and after(lo * (1 + EPS))[0] == 1
            assert after((lo + hi) / 2)[0] == 1
            checks += 3
        else:
            assert "Pas d'achat possible" in o.text
            assert after((lo + hi) / 2)[0] == 0
            checks += 1
    elif name == "rsi2":
        assert after(o.levels["exit"] * (1 + EPS))[0] == 0
        assert after(o.levels["exit"] * (1 - EPS))[0] == 1
        checks += 2
    elif name == "buy_hold":
        for move in (1.3, 0.7):
            assert after(close * move)[0] == 1
        checks += 2
    return checks


@pytest.mark.parametrize("name,params", CASES)
def test_outlook_levels_are_exactly_the_next_decision(name, params):
    """Propriété, pour chaque stratégie : une clôture juste au-delà du niveau
    annoncé déclenche la décision annoncée, une clôture juste en deçà non."""
    strategy = build_strategy(name, "1d", params)
    rep = Replay(strategy, make_candles(800, seed=5))
    checks, states, windows = 0, set(), 0
    # rsi2 : assez de clôtures pour croiser des fenêtres d'achat possibles.
    for t in samples(rep, per_state=40 if name == "rsi2" else 6):
        done = check_levels(rep, t)
        if done:
            states.add(rep.states[t][1])
            o = rep.outlook(t)
            windows += name == "rsi2" and o.levels.get("floor", math.inf) < o.levels.get("ceiling", -math.inf)
        checks += done
    assert checks >= 10
    if name == "rsi2":
        assert windows >= 3
    # Chaque situation vérifiée : hors marché et acheteur (acheteur et vendeur
    # avec la vente à découvert ; achat-conservation : toujours investi).
    assert states >= ({1} if name == "buy_hold" else {-1, 1} if strategy.allows_short else {0, 1})


def test_trend_outlook_says_which_condition_sets_the_level():
    """Tendance, hors marché : moyenne rapide déjà au-dessus de la lente, il
    suffit de clôturer au-dessus de la lente ; sinon le niveau (souvent très
    loin) est celui du croisement des moyennes en une clôture. Les deux cas,
    vérifiés comme les autres niveaux."""
    rep = Replay(build_strategy("trend", "1d"), make_candles(800, seed=5))
    seen = {True: 0, False: 0}
    for t, (_, pos, _) in rep.states.items():
        o = rep.outlook(t)
        if pos != 0 or o is None or "reprise" in o.text or t >= len(rep.df) - 2:
            continue
        fast_above = bool(rep.prepared["ema_fast"].iloc[t] > rep.prepared["ema_slow"].iloc[t])
        if seen[fast_above] < 5:
            assert check_levels(rep, t) == 2
            seen[fast_above] += 1
    assert seen == {True: 5, False: 5}


def test_replay_follows_the_backtest_engine():
    """Le moteur réduit des tests prend les mêmes positions que le backtest."""
    df = make_candles(800, seed=7)
    for name, params in [(n, {}) for n in sorted(REGISTRY)] + VARIANTS:
        strategy = build_strategy(name, "1d", params)
        rep = Replay(strategy, df)
        bt = run_backtest(df, build_strategy(name, "1d", params), Costs(fee_rate=0.0, slippage=0.0))
        # Position décidée à la clôture i : détenue pendant la bougie i + 1
        # (sauf stop touché dans cette bougie).
        held = np.sign(bt.exposure.to_numpy())
        for i, (_, pos, _) in rep.states.items():
            if i + 1 < len(df) and held[i + 1] != 0:
                assert held[i + 1] == pos, (name, params, i)


@pytest.mark.parametrize("name,params", CASES)
def test_outlook_never_looks_ahead(name, params):
    """Même texte et mêmes niveaux, que l'historique s'arrête à la clôture ou
    continue au-delà : l'annonce ne dépend que de ce que la décision a vu."""
    df = make_candles(700, seed=11)
    strategy = build_strategy(name, "1d", params)
    full = Replay(strategy, df)
    for t in samples(full, per_state=3):
        cut = Replay(build_strategy(name, "1d", params), df.iloc[:t + 1])
        a, b = full.outlook(t), cut.outlook(t)
        assert (a is None) == (b is None)
        if a is not None:
            assert a.text == b.text and a.levels == pytest.approx(b.levels, rel=1e-12)


def test_monthly_review_date_is_the_first_candle_of_next_month():
    df = make_candles(400, seed=2)
    rep = Replay(build_strategy("tsmom", "1d", {"lookback": 120}), df)
    t = int(np.flatnonzero(df.index == pd.Timestamp("2020-09-14", tz="UTC"))[0])
    text = rep.outlook(t).text
    assert text.startswith("Revue mensuelle à la clôture du 01/10/2020 : ")
    # Référence : la clôture 120 bougies avant la bougie de revue.
    ref = df["close"].iloc[t + 17 - 120]
    assert rep.outlook(t).levels["review"] == ref
    assert f"son cours du {df.index[t + 17 - 120]:%d/%m/%Y}" in text


@pytest.mark.parametrize("freq,timeframe", [("1D", "1d"), ("4h", "4h"), ("W-MON", "1w")])
def test_review_schedule_points_to_the_next_new_month(freq, timeframe):
    """La revue annoncée est la première bougie du mois suivant, celle où la
    stratégie revoit vraiment sa position (new_month)."""
    from tradebot.strategies.tsmom import new_month_flags, review_schedule

    df = make_candles(400, freq=freq)
    bars, review = review_schedule(df.index, timeframe, monthly=True)
    flags = new_month_flags(df.index).to_numpy()
    ms = df.index.tz_convert(None).to_numpy().astype("datetime64[ms]").astype(np.int64)
    for t in range(len(df) - 200):
        k = int(bars[t])
        assert k >= 1 and flags[t + k] and not flags[t + 1:t + k].any(), t
        assert review[t] == ms[t + k]


def test_every_registered_strategy_has_an_outlook():
    df = make_candles(700, seed=3)
    for name in REGISTRY:
        rep = Replay(build_strategy(name, "1d"), df)
        assert rep.outlook(len(df) - 1) is not None, name


# --------------------------------------------------------------------------- #
# Message d'un bot seul
# --------------------------------------------------------------------------- #

class Recorder(NullNotifier):
    def __init__(self) -> None:
        super().__init__()
        self.sent: list[tuple[int, str]] = []

    def send(self, text: str, level: int = logging.INFO) -> None:
        self.sent.append((level, text))

    def texts(self, part: str = "") -> list[str]:
        return [t for _, t in self.sent if part in t]


def cfg_for(mode="live", symbol="BTC/USD", capital=1000.0, timeframe="1d") -> Config:
    return Config(mode=mode, capital=capital, exchange=ExchangeConfig(id="kraken", symbol=symbol, timeframe=timeframe),
                  strategy=StrategyConfig(name="donchian"), risk=RiskLimits(max_drawdown_halt=0.45))


def held_state(**kw) -> BotState:
    base = dict(mode="live", symbol="BTC/USD", cash=20.0, qty=0.0124, peak_equity=1111.9, initial_capital=1000.0,
                created="2026-12-01T09:30:00+00:00", stop_price=81300.0, stop_order_id="OSTOP1",
                stop_order_price=81300.0, max_drawdown=0.084)
    return BotState(**{**base, **kw})


def test_bot_message_in_position_with_an_exchange_stop():
    text = bot_text(cfg_for(), held_state(), price=87250.0, candle="2026-12-20T00:00:00+00:00",
                    outlook="Sortie si le prix passe sous le stop 81 300,00 USD (−6,8 %)",
                    notes=["Signal : exposition 100 % — maintien", "Stop à 81,300.00 (inchangé)",
                           "2 bougie(s) manquée(s) rejouée(s) pour la stratégie"])
    assert plain(text).splitlines() == [
        "[live] BTC/USD — clôture du 20/12/2026 : 87 250,00 USD",
        "Position : 0,0124 BTC = 1 081,90 USD (98 % du capital)",
        "Stop : 81 300,00 USD (-6,8 %), posé chez la plateforme",
        "Capital : 1 101,90 USD, +101,90 USD (+10,2 %) depuis le 01/12/2026",
        "Recul depuis le sommet : -0,9 % (pire : -8,4 % ; coupe-circuit à -45 %)",
        "Prochain signal : sortie si le prix passe sous le stop 81 300,00 USD (-6,8 %)",
        "Note : 2 bougie(s) manquée(s) rejouée(s) pour la stratégie",
    ]


def test_bot_message_flat_and_where_the_stop_lives():
    flat = held_state(cash=1034.2, qty=0.0, stop_price=None, stop_order_id=None, stop_order_price=None,
                      peak_equity=1034.2)
    text = plain(bot_text(cfg_for(), flat, price=87250.0, candle="2026-12-20T00:00:00+00:00",
                          outlook="Achat si une clôture dépasse 95 400,00 USD (+9,3 %)"))
    assert "Position : hors marché (tout en liquidités)" in text and "Stop" not in text
    assert "Au sommet (pire : -8,4 %" in text
    fresh = flat.__class__(**{**flat.__dict__, "max_drawdown": 0.0})
    assert "Au sommet (pire : 0,0 % ; coupe-circuit à -45 %)" in plain(bot_text(
        cfg_for(), fresh, price=87250.0, candle="2026-12-20T00:00:00+00:00"))
    assert text.endswith("Prochain signal : achat si une clôture dépasse 95 400,00 USD (+9,3 %)")
    soft = plain(bot_text(cfg_for(), held_state(stop_order_id=None, stop_order_price=None), price=87250.0,
                          candle="2026-12-20T00:00:00+00:00"))
    assert "Stop : 81 300,00 USD (-6,8 %), vérifié par le bot à chaque bougie" in soft
    paper = plain(bot_text(cfg_for("paper"), held_state(mode="paper", stop_order_id="papier"), price=87250.0,
                           candle="2026-12-20T16:00:00+00:00"))
    assert paper.startswith("[paper] BTC/USD — clôture du 20/12/2026 : ")
    assert "vérifié par le bot (papier)" in paper
    four_hours = plain(bot_text(cfg_for(timeframe="4h"), held_state(), price=87250.0,
                                candle="2026-12-20T16:00:00+00:00"))
    assert four_hours.startswith("[live] BTC/USD — clôture du 20/12/2026 à 20:00 UTC : 87 250,00 USD")
    no_stop = plain(bot_text(cfg_for(), held_state(stop_price=None, stop_order_id=None, stop_order_price=None),
                             price=87250.0, candle="2026-12-20T00:00:00+00:00"))
    assert "Stop : aucun (la stratégie décide de la sortie à la clôture)" in no_stop


def test_event_comes_first_and_a_halted_bot_says_what_to_do():
    event = "ACHAT : 0,0123 BTC à 87 250,00 USD (1 073,18 USD) — entrée : cassure du canal"
    lines = bot_text(cfg_for(), held_state(), price=87250.0, candle="2026-12-20T00:00:00+00:00",
                     outlook="Sortie si...", events=[event]).splitlines()
    assert lines[1] == event and lines[2].startswith("Position : ")
    halted = held_state(halted=True, halt_reason="perte de 45,3 % depuis le sommet (limite 45 %)",
                        pending={"side": "sell", "client_id": "tb1"})
    text = plain(bot_text(cfg_for(), halted, price=87250.0, candle="2026-12-20T00:00:00+00:00",
                          outlook="Sortie si...", notes=["Bot arrêté : perte... Commande reset-halt pour reprendre."],
                          reset_command="python -m tradebot reset-halt --config config-live.yaml"))
    lines = text.splitlines()
    assert lines[1] == "ARRÊTÉ : perte de 45,3 % depuis le sommet (limite 45 %)"
    assert lines[2] == ("Le bot ne passe plus d'ordre. Après vérification, pour reprendre : "
                        "python -m tradebot reset-halt --config config-live.yaml")
    assert "ORDRE EN SUSPENS (vente)" in text
    assert "Stop : 81 300,00 USD (-6,8 %), posé chez la plateforme" in text  # il protège encore
    # Sans stop chez la plateforme, un bot réel arrêté ne vend pas sur son
    # stop (il prévient seulement) : le message ne doit pas laisser croire le contraire.
    soft = plain(bot_text(cfg_for(), held_state(halted=True, halt_reason="anomalie", stop_order_id=None,
                                                stop_order_price=None),
                          price=87250.0, candle="2026-12-20T00:00:00+00:00"))
    assert ("Stop : 81 300,00 USD (-6,8 %), NON exécuté tant que le bot est arrêté : vendez à la main si "
            "nécessaire") in soft
    paper = plain(bot_text(cfg_for("paper"), held_state(mode="paper", halted=True, halt_reason="anomalie",
                                                        stop_order_id="papier"),
                           price=87250.0, candle="2026-12-20T00:00:00+00:00"))
    assert "vérifié par le bot (papier)" in paper  # en papier, le stop simulé part même bot arrêté
    assert "Prochain signal" not in text and "Note" not in text  # il ne décide plus rien


def test_worst_drawdown_from_the_equity_curve():
    rows = [{"equity": "1000"}, {"equity": "1200"}, {"equity": "900"}, {"equity": ""}, {"equity": "1300"},
            {"equity": "1170"}]
    assert worst_drawdown(rows, 1000.0) == pytest.approx(0.25)
    assert worst_drawdown([], 1000.0) == 0.0
    assert worst_drawdown([{"equity": "800"}], 1000.0) == pytest.approx(0.2)  # sous le départ


# --------------------------------------------------------------------------- #
# Bot seul en marche (papier, réel)
# --------------------------------------------------------------------------- #

def run_bot(trader, ex, candles, start, end, passes=1):
    reports = []
    for i in range(start, end):
        for m in range(passes):  # passages de cron sur la même bougie
            now = close_time(candles, i) + pd.Timedelta(minutes=15 * m)
            ex.set_time(now)
            rep = trader.run_cycle(now)
            if m == 0:
                reports.append(rep)
    return reports


NUMBER = r"(\d[\d\u202f]*,\d+)"


def french(text: str) -> float:
    return float(text.replace(fmt.THIN, "").replace(",", "."))


def test_heartbeat_sends_one_summary_per_candle_with_the_next_condition(tmp_path):
    candles = make_candles(400, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles)
    trader.notifier, trader.cfg.notify = Recorder(), NotifyConfig(heartbeat=True)
    start, end = strat.warmup - 1, 330
    reports = run_bot(trader, ex, candles, start, end, passes=3)
    summaries = trader.notifier.texts("— clôture du ")
    assert len(summaries) == end - start  # une par bougie, rien aux passages suivants de cron
    for rep, text in zip(reports, summaries):
        assert rep.outlook and text.splitlines()[-1].startswith("Prochain signal : ")
        assert len(text) < LIMIT
    # Les ordres passent en tête, juste après la bougie.
    trades = [t for t in summaries if "ACHAT : " in t or "STOP DÉCLENCHÉ : " in t or "VENTE : " in t]
    assert trades and all(re.match(r"(ACHAT|VENTE|STOP DÉCLENCHÉ) : ", t.splitlines()[1]) for t in trades)
    state = trader.store.load()
    assert state.max_drawdown == pytest.approx(worst_drawdown(trader.store.equity_curve(), 10_000.0), abs=0.01)


def test_without_heartbeat_only_orders_and_stops_are_summarized(tmp_path):
    candles = make_candles(400, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles)
    trader.notifier = Recorder()
    reports = run_bot(trader, ex, candles, strat.warmup - 1, 330)
    summaries = trader.notifier.texts("— clôture du ")
    acted = [r for r in reports if r.action != "aucune"]
    assert acted and len(summaries) == len(acted)
    assert all(t.splitlines()[1].startswith(("ACHAT", "VENTE", "STOP")) for t in summaries)


def test_announced_level_matches_what_the_paper_bot_does_next(tmp_path):
    """De bout en bout, en papier : le niveau du message est celui que le bot
    applique à la bougie suivante (achat au-dessus, stop touché en dessous)."""
    candles = make_candles(500, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles)
    reports = run_bot(trader, ex, candles, strat.warmup - 1, 480)
    checked = {"achat": 0, "stop": 0}
    for i, (rep, nxt) in enumerate(zip(reports, reports[1:]), start=strat.warmup):
        text = rep.outlook.replace(fmt.NBSP, " ")
        entry = re.match(rf"Achat si une clôture dépasse {NUMBER} USD", text)
        stop = re.match(rf"Sortie si le prix passe sous le stop {NUMBER} USD", text)
        if entry:
            level, close = french(entry.group(1)), candles["close"].iloc[i]
            if abs(close - level) > 0.01:
                assert (nxt.action == "achat") == (close > level), (i, level, close)
                checked["achat"] += 1
        elif stop:
            level, low = french(stop.group(1)), candles["low"].iloc[i]
            if abs(low - level) > 0.01:
                assert (nxt.action == "stop") == (low < level), (i, level, low)
                checked["stop"] += 1
    assert checked["achat"] > 50 and checked["stop"] > 20


def test_a_stop_executed_between_two_closes_is_summarized_at_once(tmp_path):
    """Stop posé chez la plateforme, exécuté pendant la bougie (le cas normal
    en réel) : le passage de cron qui le découvre, sur une bougie déjà
    traitée, envoie le résumé, stop en tête, même sans heartbeat. Pas de
    « Prochain signal » : la stratégie ne verra le stop qu'à la clôture."""
    candles = make_candles(400, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")
    trader.notifier = Recorder()
    i = strat.warmup - 1
    while not (trader.store.exists() and trader.store.load().stop_order_id):
        run_bot(trader, ex, candles, i, i + 1)
        i += 1
    now = close_time(candles, i - 1) + pd.Timedelta(minutes=15)
    ex.set_time(now)
    stop = next(o for o in ex.orders.values() if o["type"] == "stop" and o["status"] == "open")
    ex._fill(stop, stop["stopPrice"])  # la plateforme exécute le stop entre deux clôtures
    before = len(trader.notifier.texts("— clôture du "))
    rep = trader.run_cycle(now)
    assert rep.action == "stop" and trader.store.load().qty == 0
    summaries = trader.notifier.texts("— clôture du ")
    assert len(summaries) == before + 1
    lines = summaries[-1].splitlines()
    assert lines[1].startswith("STOP DÉCLENCHÉ : vente de ") and "Position : hors marché" in lines[2]
    assert "Prochain signal" not in summaries[-1]
    # Passage suivant, même bougie : rien de plus.
    trader.run_cycle(now + pd.Timedelta(minutes=15))
    assert len(trader.notifier.texts("— clôture du ")) == before + 1


def test_the_announced_stop_is_the_one_placed_at_the_exchange(tmp_path):
    """En réel, le stop posé chez la plateforme est arrondi à son pas de prix :
    c'est lui qui part, et le prochain signal cite le même niveau que la ligne
    « Stop » (pas celui, non arrondi, de la stratégie)."""
    candles = make_candles(400, seed=5, price=60_000.0)
    trader, ex, strat = make_trader(tmp_path, candles, mode="live")
    trader.notifier, trader.cfg.notify = Recorder(), NotifyConfig(heartbeat=True)
    pairs = rounded = 0
    for i in range(strat.warmup - 1, 300):
        run_bot(trader, ex, candles, i, i + 1)
        state, text = trader.store.load(), trader.notifier.texts("— clôture du ")[-1]
        placed = re.search(rf"^Stop : {NUMBER}\xa0USD", text, re.M)
        announced = re.search(rf"^Prochain signal : sortie si le prix passe sous le stop {NUMBER}\xa0USD", text, re.M)
        if placed and announced and "posé chez la plateforme" in text:
            assert placed.group(1) == announced.group(1), text
            assert french(placed.group(1)) == pytest.approx(state.stop_order_price, abs=0.005)
            pairs += 1
            rounded += abs(state.memory["stop"] - state.stop_order_price) >= 0.005
    assert pairs > 20 and rounded > 10


def test_a_halted_bot_reports_once_per_candle_even_without_heartbeat(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    trader.notifier = Recorder()
    trader.reset_command = "python -m tradebot reset-halt --config reel.yaml"
    run_bot(trader, ex, candles, 100, 101)
    ex.free["BTC"] = 0.0  # vendu à la main : anomalie, le bot s'arrête
    run_bot(trader, ex, candles, 101, 102)
    assert trader.store.load().halted
    before = len(trader.notifier.texts("ARRÊTÉ : "))
    reports = run_bot(trader, ex, candles, 102, 105, passes=4)
    assert [r.action for r in reports] == ["arrêté"] * 3
    halted = trader.notifier.texts("ARRÊTÉ : ")
    assert len(halted) == before + 3  # une par nouvelle bougie, pas à chaque passage de cron
    lines = halted[-1].splitlines()
    assert lines[0].startswith("[live] BTC/USD — clôture du ")
    assert lines[1].startswith("ARRÊTÉ : ") and "pense en avoir" in lines[1]
    assert lines[2].endswith("pour reprendre : python -m tradebot reset-halt --config reel.yaml")


def test_a_failing_outlook_never_breaks_the_cycle(tmp_path, monkeypatch):
    candles = make_candles(300, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles)
    trader.notifier, trader.cfg.notify = Recorder(), NotifyConfig(heartbeat=True)

    def broken(*args, **kwargs):
        raise ZeroDivisionError("bogue")

    monkeypatch.setattr(strat, "outlook", broken)
    reports = run_bot(trader, ex, candles, strat.warmup - 1, strat.warmup + 30)
    assert all(r.outlook is None for r in reports) and trader.store.load().last_candle == reports[-1].candle
    assert len(trader.notifier.texts("— clôture du ")) == len(reports)
    assert not trader.notifier.texts("Prochain signal")


def test_an_old_state_finds_its_worst_drawdown_in_equity_csv(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, strat = make_trader(tmp_path, candles, strategy="buy_hold")
    run_bot(trader, ex, candles, 100, 200)
    worst = worst_drawdown(trader.store.equity_curve(), 10_000.0)
    assert worst > 0.05
    state = trader.store.load()
    state.max_drawdown = None  # état d'avant ce suivi
    trader.store.save(state)
    run_bot(trader, ex, candles, 200, 201)
    assert trader.store.load().max_drawdown >= worst - 1e-9


# --------------------------------------------------------------------------- #
# Portefeuille
# --------------------------------------------------------------------------- #

def with_heartbeat(path):
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("state_dir: etat", "state_dir: etat\nnotify: {heartbeat: true}"), encoding="utf-8")
    return path


def test_portfolio_summary_total_first_then_each_bot(tmp_path):
    ex, btc = market()
    notifier = Recorder()
    cfg, pf = portfolio(with_heartbeat(write(tmp_path, mode="live", bots=BOTS + SOL)), ex, notifier)
    reports = run_portfolio(pf, ex, btc, WARMUP - 1, WARMUP + 60)
    summaries = notifier.texts("Portefeuille de 3 bots")
    assert len(summaries) == len(reports)  # heartbeat : un résumé par bougie
    for rep, text in zip(reports, summaries):
        lines = plain(text).splitlines()
        when = rep.outcomes[0].candle
        assert lines[0] == f"[live] Portefeuille de 3 bots — clôture du {pd.Timestamp(when):%d/%m/%Y}"
        events = [e for o in rep.outcomes for e in o.events]
        assert len(lines[1:1 + len(events)]) == len(events)
        assert all(re.match(r"(ACHAT|VENTE|STOP DÉCLENCHÉ) (BTC|ETH)/USD : ", e) for e in lines[1:1 + len(events)])
        total = lines[1 + len(events)]
        assert total.startswith("Total : ") and total.endswith("depuis le départ (10 300,00 USD)")
        assert "• SOL/USD : non lancé — liquidités insuffisantes pour sa part de 300.00 USD" in lines
        for symbol in ("BTC/USD", "ETH/USD"):
            i = next(k for k, line in enumerate(lines) if line.startswith(f"• {symbol} : "))
            assert lines[i + 1].startswith(("  Capital ", "  Stop ")) and lines[i + 2].startswith(
                ("  Achat si", "  Sortie si"))
    assert any(re.search(r"^(ACHAT|STOP DÉCLENCHÉ) ", t.splitlines()[1]) for t in summaries)
    # Ordres signalés un par un (message de l'ordre), mais pas de résumé par bot.
    assert notifier.texts("] BTC/USD Achat ") or notifier.texts("] ETH/USD Achat ")
    assert not notifier.texts("/USD — clôture du ")
    # Total : celui de status (parts de départ, bot non lancé compté pour sa part).
    equity = sum(t.last_equity() for t in pf.traders[:2]) + 300.0
    assert f"Total : {fmt.money(equity, 'USD')}," in summaries[-1]


def test_portfolio_summary_marks_errors_and_halted_bots(tmp_path):
    ex, btc = market()
    notifier = Recorder()
    cfg, pf = portfolio(write(tmp_path), ex, notifier)
    k = WARMUP + 5
    run_portfolio(pf, ex, btc, WARMUP - 1, k)
    ex.free["BTC"] += 0.5  # achat à la main : le bot BTC s'arrête
    eth = pf.traders[1]
    real = eth.broker.fetch_candles

    def broken(limit):
        raise RuntimeError("panne de la plateforme")

    eth.broker.fetch_candles = broken
    rep = run_portfolio(pf, ex, btc, k, k + 1)[0]
    eth.broker.fetch_candles = real
    assert rep.outcomes[0].action == "arrêté" and rep.outcomes[1].error
    text = plain(summary_text(cfg, rep))
    lines = text.splitlines()
    i = lines.index(next(line for line in lines if line.startswith("• BTC/USD : ARRÊTÉ : ")))
    assert lines[i + 1] == ("  Pour reprendre : python -m tradebot portfolio reset-halt --config portefeuille.yaml "
                            "--symbol BTC/USD")
    assert "• ETH/USD : erreur — RuntimeError: panne de la plateforme" in lines
    assert any(line.startswith("  Dernier état connu : ") for line in lines)
    assert "Total : " in text  # dernier capital connu de chaque bot
    # Le bot arrêté fait partie du résumé à chaque nouvelle bougie, une seule
    # fois, et n'envoie pas le sien en plus.
    sent = len(notifier.texts("Portefeuille de 2 bots"))
    run_portfolio(pf, ex, btc, k + 1, k + 2)
    assert len(notifier.texts("Portefeuille de 2 bots")) == sent + 1
    assert "ARRÊTÉ : " in notifier.texts("Portefeuille de 2 bots")[-1]
    assert not notifier.texts("] BTC/USD — clôture du ") and not notifier.texts("] ETH/USD — clôture du ")


def big_portfolio(tmp_path, n: int):
    """n bots, chacun avec un grand livre en position et un stop."""
    bots = "".join(f"  - {{symbol: C{i:02d}/USD, capital: 1000}}\n" for i in range(n))
    cfg = load_portfolio(write(tmp_path, mode="paper", bots=bots))
    outcomes = []
    for b in cfg.bots:
        store = StateStore(b.state_dir)
        state = store.init("paper", b.exchange.symbol, 1000.0)
        state.cash, state.qty, state.last_price, state.stop_price = 20.0, 9.8, 100.0, 92.5
        state.stop_order_id, state.last_candle = "papier", "2026-12-20T00:00:00+00:00"
        store.save(state)
        outcomes.append(BotOutcome(b.exchange.symbol, action="aucune", candle=state.last_candle, equity=1000.0,
                                   news=True, outlook="Sortie si le prix passe sous le stop 92,50 USD (−7,5 %)"))
    outcomes[1].events = ["ACHAT : 9,8 C01 à 100,00 USD (980,00 USD) — entrée : cassure du canal"]
    return cfg, PortfolioReport(outcomes)


@pytest.mark.parametrize("n", [3, 30, 200])
def test_a_big_portfolio_fits_in_one_telegram_message(tmp_path, n):
    cfg, report = big_portfolio(tmp_path, n)
    text = summary_text(cfg, report)
    lines = plain(text).splitlines()
    assert len(text) <= LIMIT < 4096
    assert lines[0] == f"[paper] Portefeuille de {n} bots — clôture du 20/12/2026"
    assert lines[1] == "ACHAT C01/USD : 9,8 C01 à 100,00 USD (980,00 USD) — entrée : cassure du canal"
    assert lines[2] == f"Total : {plain(fmt.money(n * 1000.0, 'USD'))}, +0,00 USD (+0,0 %) depuis le départ " \
                       f"({plain(fmt.money(n * 1000.0, 'USD'))})"
    if n == 3:  # tout le détail
        assert lines[3] == "• C00/USD : 100,00 USD ; 9,8 C00 = 980,00 USD (98 %)"
        assert lines[4] == "  Stop 92,50 USD (-7,5 %, simulé en papier) ; capital 1 000,00 USD (+0,0 %)"
        assert lines[5] == "  Sortie si le prix passe sous le stop 92,50 USD (-7,5 %)"
    elif n == 30:  # une ligne par bot, sauf le détail de celui qui vient d'acheter
        assert lines[3] == "• C00/USD : capital 1 000,00 USD (+0,0 %) ; en position"
        assert lines[4] == "• C01/USD : 100,00 USD ; 9,8 C01 = 980,00 USD (98 %)"
        assert lines[7] == "• C02/USD : capital 1 000,00 USD (+0,0 %) ; en position"
        assert len(lines) == 3 + n + 2 + 1 and lines[-1].startswith("(détails : python -m tradebot portfolio status")
    else:  # coupé : le nombre de bots omis et où tout voir
        assert re.fullmatch(r"… et \d+ autres bots : python -m tradebot portfolio status --config portefeuille.yaml",
                            lines[-1])
        shown = sum(line.startswith("• ") for line in lines)
        assert shown + int(lines[-1].split()[2]) == n


def test_portfolio_summary_repeats_the_notes_of_each_bot(tmp_path):
    """Une remarque du cycle (bougies rejouées, ordre trop petit...) reste
    visible dans le résumé du portefeuille ; ce que les autres lignes disent
    déjà (signal, stop) n'est pas répété."""
    cfg, report = big_portfolio(tmp_path, 30)
    report.outcomes[2].messages = ["Signal : exposition 62% — en position", "Stop à 92.50",
                                   "2 bougie(s) manquée(s) rejouée(s) pour la stratégie"]
    lines = plain(summary_text(cfg, report)).splitlines()
    i = lines.index("• C02/USD : 100,00 USD ; 9,8 C02 = 980,00 USD (98 %)")  # détail gardé, même abrégé
    assert lines[i + 3] == "  Note : 2 bougie(s) manquée(s) rejouée(s) pour la stratégie"
    assert sum("Note : " in line for line in lines) == 1
    assert not any("Signal : " in line for line in lines)


def test_portfolio_summary_shows_the_sale_of_the_circuit_breaker(tmp_path):
    """Le jour où le coupe-circuit vend tout, la vente est en tête du résumé
    du portefeuille, avec le bot arrêté."""
    ex, btc = market()
    notifier = Recorder()
    path = write(tmp_path)
    path.write_text(path.read_text(encoding="utf-8").replace("max_drawdown_halt: 1.0", "max_drawdown_halt: 0.05"),
                    encoding="utf-8")
    cfg, pf = portfolio(path, ex, notifier)
    run_portfolio(pf, ex, btc, WARMUP - 1, WARMUP + 120)
    sold = [t for t in map(plain, notifier.texts("Portefeuille de 2 bots")) if "coupe-circuit" in t]
    assert sold
    for text in sold:
        lines = text.splitlines()
        event = re.fullmatch(r"VENTE (BTC|ETH)/USD : .* — coupe-circuit", lines[1])
        assert event and any(line.startswith(f"• {event[1]}/USD : ARRÊTÉ : perte de ") for line in lines)


@pytest.mark.parametrize("cause", ["coupe-circuit", "anomalie"])
def test_the_day_a_bot_halts_its_price_is_the_one_of_the_day(tmp_path, cause):
    """Le jour de l'arrêt, prix et capital sont ceux du jour, pas de la veille."""
    candles = make_candles(300, seed=5)
    candles.loc[candles.index[101], ["low", "close"]] = candles["close"].iloc[100] * 0.7
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold",
                                max_drawdown_halt=0.2 if cause == "coupe-circuit" else 1.0)
    run_bot(trader, ex, candles, 100, 101)
    if cause == "anomalie":
        ex.free["BTC"] = 0.0
    report, = run_bot(trader, ex, candles, 101, 102)
    state = trader.store.load()
    assert state.halted and report.action == "arrêté"
    assert state.last_price == pytest.approx(candles["close"].iloc[101])
    assert report.equity == pytest.approx(trader.last_equity())


def test_the_worst_drawdown_of_a_halted_bot_never_improves(tmp_path):
    """Arrêté avec sa position : une baisse suivie d'une reprise reste la
    pire baisse, comme dans equity.csv."""
    candles = make_candles(300, seed=5)
    prices = ["open", "high", "low", "close"]
    candles.loc[candles.index[105:110], prices] *= 0.6
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    run_bot(trader, ex, candles, 100, 101)
    ex.free["BTC"] += 1.0  # dépôt à la main : arrêt, position intacte
    worst = []
    for i in range(101, 115):
        run_bot(trader, ex, candles, i, i + 1)
        worst.append(trader.store.load().max_drawdown or 0.0)
    assert trader.store.load().halted and worst == sorted(worst) and worst[-1] > 0.3
    assert worst[-1] == pytest.approx(worst_drawdown(trader.store.equity_curve(), 10_000.0), abs=2e-3)


def test_a_position_sold_by_hand_adds_nothing_to_the_worst_drawdown(tmp_path):
    """Arrêté parce que sa crypto n'est plus sur le compte : la baisse qui
    suit n'est pas la sienne."""
    candles = make_candles(300, seed=5)
    candles.loc[candles.index[105:], ["open", "high", "low", "close"]] *= 0.6
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold")
    run_bot(trader, ex, candles, 100, 101)
    ex.free["BTC"] = 0.0
    run_bot(trader, ex, candles, 101, 102)
    before = trader.store.load().max_drawdown
    run_bot(trader, ex, candles, 102, 110)
    state = trader.store.load()
    assert state.halted and state.max_drawdown == before < 0.05


def test_a_new_high_during_a_halt_counts_in_the_summary_not_in_the_circuit_breaker(tmp_path):
    """Arrêté, position intacte : le prix double puis retombe. Le résumé
    montre cette baisse ; le coupe-circuit garde son sommet, et ne vend pas
    tout dès la reprise."""
    candles = make_candles(300, seed=5)
    prices = ["open", "high", "low", "close"]
    candles.loc[candles.index[101:], prices] = float(candles["close"].iloc[100])
    candles.loc[candles.index[103:106], prices] *= 2.0
    trader, ex, _ = make_trader(tmp_path, candles, mode="live", strategy="buy_hold", max_drawdown_halt=0.45)
    trader.notifier = Recorder()
    run_bot(trader, ex, candles, 100, 101)
    ex.free["BTC"] += 1.0
    run_bot(trader, ex, candles, 101, 108)
    state = trader.store.load()
    assert state.halted and state.max_drawdown == pytest.approx(0.5, abs=0.01)
    assert state.max_drawdown == pytest.approx(worst_drawdown(trader.store.equity_curve(), 10_000.0), abs=2e-3)
    line = re.search(r"Recul depuis le sommet : (-[\d,]+ %) \(pire : (-[\d,]+ %)",
                     plain(trader.notifier.texts("ARRÊTÉ : ")[-1]))
    assert line and line[1] == line[2] and line[1][:3] in ("-49", "-50")
    ex.free["BTC"] -= 1.0
    state.halted, state.halt_reason, qty = False, None, state.qty
    trader.store.save(state)
    report, = run_bot(trader, ex, candles, 108, 109)
    state = trader.store.load()
    assert not state.halted and state.qty == pytest.approx(qty) and state.halt_peak is None


def test_a_resize_is_not_called_a_hold():
    for side, head in (("sell", "VENTE : "), ("buy", "ACHAT : ")):
        text = event_line(side, 0.5, 100.0, 50.0, "maintien", "SOL", "USD")
        assert text.startswith(head) and text.endswith(" — ajustement de la taille de la position")
        found = event_line(side, 0.5, 100.0, 50.0, "maintien (retrouvé après une coupure)", "SOL", "USD")
        assert found.endswith(" — ajustement de la taille de la position (retrouvé après une coupure)")


def test_the_order_alert_uses_the_same_numbers_as_the_summary(tmp_path):
    candles = make_candles(300, seed=5)
    trader, ex, _ = make_trader(tmp_path, candles, strategy="buy_hold")
    trader.notifier, trader.cfg.notify = Recorder(), NotifyConfig(heartbeat=True)
    run_bot(trader, ex, candles, 100, 101)
    alert, = trader.notifier.texts("] BTC/USD Achat ")
    summary, = trader.notifier.texts("ACHAT : ")
    amount = re.search(rf"[\d\u202f,]+\xa0BTC à {NUMBER}\xa0\w+", alert)
    assert amount and amount[0] in summary
    first = trader.notifier.texts("Bot initialisé")[0]
    assert "10 000,00 " in plain(first)


def test_a_long_error_page_keeps_the_detail_of_the_other_bots(tmp_path):
    """ccxt joint à l'erreur la page HTML entière : une ligne courte dans le
    résumé, et les autres bots gardent leur prix et leur prochain signal."""
    cfg, report = big_portfolio(tmp_path, 3)
    report.outcomes[2] = BotOutcome("C02/USD", action="erreur", error="kraken GET\n" + "<html>\n<p>502</p>\n" * 600)
    lines = plain(summary_text(cfg, report)).splitlines()
    assert "  Sortie si le prix passe sous le stop 92,50 USD (-7,5 %)" in lines
    error = [line for line in lines if line.startswith("• C02/USD : erreur — kraken GET <html> <p>502</p>")]
    assert len(error) == 1 and len(error[0]) < 330 and not any(line.startswith("<") for line in lines)


def test_reset_command_is_quoted_when_the_file_name_has_a_space(tmp_path):
    cfg, _ = big_portfolio(tmp_path, 2)
    cfg = replace(cfg, path=cfg.path.with_name("mon portefeuille.yaml"))
    assert reset_command(cfg, "BTC/USD") == (
        "python -m tradebot portfolio reset-halt --config 'mon portefeuille.yaml' --symbol BTC/USD")


def test_fit_keeps_whole_lines():
    head = ["en-tête"]
    blocks = [([f"• bot {i} " + "x" * 80, "  détail " + "y" * 80], f"• bot {i}") for i in range(100)]
    text = fit(head, blocks, limit=500, more="status", keep=[i == 1 for i in range(100)])
    assert len(text) <= 500 and text.splitlines()[0] == "en-tête"
    assert all(line.startswith(("• bot ", "… et ")) for line in text.splitlines()[1:])
    # Tout le détail tient : rien d'abrégé.
    assert fit(head, blocks[:3], limit=600) == "\n".join(head + [line for lines, _ in blocks[:3] for line in lines])
    few = fit(head, blocks[:5], limit=600, more="status", keep=[False, True, False, False, False])
    # Un seul bot omis : singulier.
    one = fit(head, [([f"• bot {i} " + "x" * 80], f"• bot {i} " + "z" * 60) for i in range(3)], limit=185,
              more="status")
    assert one.splitlines()[-1] == "… et 1 autre bot : status", one
    assert few.splitlines()[1:5] == ["• bot 0", blocks[1][0][0], blocks[1][0][1], "• bot 2"]
