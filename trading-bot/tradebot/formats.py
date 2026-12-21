"""Nombres, prix et dates en français pour les messages en texte brut
(Telegram, journal, console).

Espace fine insécable pour les milliers, virgule décimale, signe moins
typographique, espace insécable avant « % » et l'unité (une ligne ne se coupe
pas au milieu d'un montant sur un téléphone), dates jj/mm/aaaa en UTC.
"""

from __future__ import annotations

import math
import pandas as pd

from .timeframes import timeframe_ms

THIN = "\u202f"   # espace fine insécable : séparateur des milliers
NBSP = "\u00a0"   # espace insécable : avant « % » et l'unité
MINUS = "\u2212"  # signe moins
DASH = "—"        # valeur inconnue

DAY_MS = 86_400_000
WEEK_MS = 7 * DAY_MS


def _finite(v) -> bool:
    try:
        return v is not None and math.isfinite(float(v))
    except (TypeError, ValueError):
        return False


def number(v: float | None, digits: int = 2, signed: bool = False) -> str:
    """1234567.891 -> « 1 234 567,89 » ; signed : « +1,5 » / « −1,5 »."""
    if not _finite(v):
        return DASH
    v = float(v)
    if round(v, digits) == 0:
        v = 0.0  # jamais « −0,00 » pour une valeur arrondie à zéro
    text = f"{v:+,.{digits}f}" if signed else f"{v:,.{digits}f}"
    return text.replace(",", THIN).replace(".", ",").replace("-", MINUS)


def price_digits(v: float) -> int:
    """Décimales d'un prix : 2 à partir de 1, sinon 4 chiffres significatifs
    (0,4521 ; 0,00001234)."""
    a = abs(float(v))
    if a >= 1 or a == 0 or not math.isfinite(a):
        return 2
    return min(12, 3 - math.floor(math.log10(a)))


def _unit(text: str, unit: str) -> str:
    return f"{text}{NBSP}{unit}" if unit and text != DASH else text


def price(v: float | None, unit: str = "") -> str:
    """Prix, avec assez de décimales pour une petite crypto."""
    return _unit(number(v, price_digits(v) if _finite(v) else 2), unit)


def level(v: float, ref: float, unit: str = "") -> str:
    """Prix et écart avec `ref` (la dernière clôture) : « 95 400,00 USD (+9,3 %) »."""
    return f"{price(v, unit)} ({pct(v / ref - 1)})"


def money(v: float | None, unit: str = "", signed: bool = False) -> str:
    """Montant au centime : « 1 034,20 USD », « +34,20 USD »."""
    return _unit(number(v, 2, signed), unit)


def quantity(v: float | None, unit: str = "") -> str:
    """Quantité d'actif, jusqu'à 8 décimales, sans zéros inutiles."""
    if not _finite(v):
        return _unit(DASH, unit)
    v = float(v)
    digits = 8 if abs(v) < 1000 else 2
    text = f"{v:,.{digits}f}".rstrip("0").rstrip(".")
    return _unit(text.replace(",", THIN).replace(".", ",").replace("-", MINUS), unit)


def pct(v: float | None, digits: int = 1, signed: bool = True) -> str:
    """Fraction en pourcentage : 0.093 -> « +9,3 % » ; −0.068 -> « −6,8 % »."""
    if not _finite(v):
        return DASH
    return f"{number(v * 100, digits, signed)}{NBSP}%"


def timestamp(value) -> pd.Timestamp:
    """Texte ISO, millisecondes depuis 1970 ou date : instant en UTC."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return pd.Timestamp(int(value), unit="ms", tz="UTC")
    ts = pd.Timestamp(value)
    return ts.tz_localize("UTC") if ts.tzinfo is None else ts.tz_convert("UTC")


def date(value) -> str:
    """« 21/12/2026 » (UTC)."""
    if value is None or (isinstance(value, float) and math.isnan(value)) or value == "":
        return DASH
    return f"{timestamp(value):%d/%m/%Y}"


def candle(open_time, timeframe: str) -> str:
    """Bougie désignée par sa clôture, pour « clôture du ... » : le jour pour
    une bougie journalière (« 20/12/2026 »), la semaine pour une bougie
    hebdomadaire, l'heure de clôture UTC pour une bougie plus courte."""
    ts = timestamp(open_time)
    tf = timeframe_ms(timeframe)
    if tf % WEEK_MS == 0:
        return f"de la semaine du {ts:%d/%m/%Y}"
    if tf % DAY_MS == 0:
        return f"du {ts:%d/%m/%Y}"
    close = ts + pd.Timedelta(milliseconds=tf)
    return f"du {close:%d/%m/%Y} à {close:%H:%M} UTC"
