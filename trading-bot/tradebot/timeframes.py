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


def weekdays_only(index) -> bool:
    """Marché fermé le week-end (actions, forex) : moins de 1 % des bougies un
    samedi ou un dimanche ; la crypto, ouverte tous les jours, en a 2 sur 7."""
    return len(index) > 0 and float((index.day_of_week >= 5).mean()) < 0.01


def infer_periods_per_year(index, timeframe: str = "1d") -> float:
    """Bougies par an d'après les données : 252 pour des bougies journalières
    sans week-end (actions, forex), 365 pour la crypto ouverte tous les jours.

    Ne dépend que des jours de la semaine présents, pas des prix : la valeur
    ne change pas quand on tronque l'historique (pas de regard vers l'avant).
    """
    base = periods_per_year(timeframe)
    if timeframe_ms(timeframe) == 86_400_000 and len(index) > 10 and weekdays_only(index):
        return 252.0
    return base
