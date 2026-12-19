from __future__ import annotations

from typing import Any

from .base import Context, Signal, Strategy
from .buy_hold import BuyHoldStrategy
from .donchian import DonchianStrategy
from .rsi2 import Rsi2Strategy
from .sma_filter import SmaFilterStrategy
from .trend import TrendStrategy
from .tsmom import TsmomStrategy

REGISTRY: dict[str, type[Strategy]] = {
    cls.name: cls
    for cls in (DonchianStrategy, TrendStrategy, TsmomStrategy, SmaFilterStrategy, Rsi2Strategy, BuyHoldStrategy)
}


def build_strategy(name: str, timeframe: str = "1d", params: dict[str, Any] | None = None) -> Strategy:
    try:
        cls = REGISTRY[name]
    except KeyError:
        raise ValueError(f"Stratégie inconnue : {name!r} (disponibles : {sorted(REGISTRY)})") from None
    return cls(timeframe=timeframe, **(params or {}))


__all__ = ["Context", "Signal", "Strategy", "REGISTRY", "build_strategy"]
