"""Durées des unités de temps des bougies (marché crypto ouvert 24 h/24, 7 j/7)."""

from __future__ import annotations

_UNITS_MS = {"m": 60_000, "h": 3_600_000, "d": 86_400_000, "w": 604_800_000}

YEAR_MS = 365 * 86_400_000


def timeframe_ms(timeframe: str) -> int:
    """« 4h » -> 14 400 000 ms."""
    try:
        amount, unit = int(timeframe[:-1]), timeframe[-1]
        return amount * _UNITS_MS[unit]
    except (ValueError, KeyError):
        raise ValueError(f"Unité de temps inconnue : {timeframe!r} (ex. 1h, 4h, 1d)") from None


def periods_per_year(timeframe: str) -> float:
    """Nombre de bougies par an, pour annualiser rendement et volatilité."""
    return YEAR_MS / timeframe_ms(timeframe)
