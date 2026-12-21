"""Résumé quotidien envoyé au téléphone : formats français, prochaine
condition annoncée par chaque stratégie (exactement celle de la clôture
suivante, sans regard vers l'avant), messages du bot seul et du portefeuille."""

import copy
import math

import numpy as np
import pandas as pd
import pytest

from tradebot import formats as fmt
from tradebot.backtest import Costs, run_backtest
from tradebot.strategies import REGISTRY, build_strategy
from tradebot.strategies.base import Context

from conftest import make_candles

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
