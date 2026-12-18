"""Achat-conservation : la référence que toute stratégie doit battre."""

from __future__ import annotations

from typing import Mapping

import pandas as pd

from .base import Context, Signal, Strategy


class BuyHoldStrategy(Strategy):
    name = "buy_hold"
    defaults = {"exposure": 1.0}

    @property
    def warmup(self) -> int:
        return 1

    def prepare(self, df: pd.DataFrame) -> pd.DataFrame:
        return df.copy()

    def decide(self, row: Mapping[str, float], ctx: Context) -> Signal:
        return Signal(self.params["exposure"], None, "achat-conservation")
