"""Données actions (ETF) et forex, en plus de la crypto (data.py).

* **ETF américains** (SPY, QQQ, IWM, TLT, GLD, secteurs XL*) :
  - `yahoo` : l'API publique de Yahoo Finance, la source normale sur votre
    machine ;
  - `etf` : deux copies publiques des données Yahoo hébergées sur GitHub
    (2005-2025 et 2015 à aujourd'hui), recousues et vérifiées l'une contre
    l'autre. Utile quand Yahoo n'est pas joignable.
  Les prix sont ajustés des dividendes et divisions : le rendement d'un ETF
  inclut ses dividendes, comme pour un investisseur réel.
* **Forex** : taux de change quotidiens de la Réserve fédérale américaine
  (série H.10, recopiée sur GitHub par le projet « datasets »), depuis 1971
  (1999 pour l'euro). Ce sont des cours de clôture seulement : ouverture =
  clôture précédente, plus haut/plus bas = max/min des deux. Les stops y sont
  donc vérifiés d'une clôture à l'autre, pas en séance.
"""

from __future__ import annotations

import io
import logging
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import requests

from .data import COLUMNS, clean

log = logging.getLogger(__name__)

ETF_MIRROR_LONG = (
    "https://raw.githubusercontent.com/Vansh8803/purged-cv-etf/main/data/raw/"
    "{symbol}_2005-01-01_2025-12-31_dl2026-10-16.csv"
)
ETF_MIRROR_RECENT = "https://raw.githubusercontent.com/jiaren19/market-data/main/data/{symbol}.csv"
FRED_FX_URL = "https://raw.githubusercontent.com/datasets/exchange-rates/main/data/daily.csv"
YAHOO_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"

# La série H.10 donne toutes les devises en unités par dollar américain.
# (pays dans le fichier, True s'il faut inverser pour obtenir la paire usuelle)
FX_PAIRS = {
    "EURUSD": ("Euro", True),
    "GBPUSD": ("United Kingdom", True),
    "AUDUSD": ("Australia", True),
    "NZDUSD": ("New Zealand", True),
    "USDJPY": ("Japan", False),
    "USDCAD": ("Canada", False),
    "USDCHF": ("Switzerland", False),
    "USDSEK": ("Sweden", False),
    "USDNOK": ("Norway", False),
}


def _get(url: str, timeout: int = 60) -> bytes | None:
    resp = requests.get(url, timeout=timeout, headers={"User-Agent": "Mozilla/5.0"})
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.content


def _adjusted(df: pd.DataFrame, close_col: str, adj_col: str) -> pd.DataFrame:
    """OHLC multipliés par adj_close / close : prix ajustés, dividendes réinvestis."""
    factor = df[adj_col] / df[close_col]
    out = pd.DataFrame(index=df.index)
    for c in ("open", "high", "low", "close"):
        out[c] = df[c] * factor
    out["volume"] = df["volume"].fillna(0.0) if "volume" in df else 0.0
    return out


def _read_long_mirror(raw: bytes) -> pd.DataFrame:
    df = pd.read_csv(io.BytesIO(raw))
    df = df.rename(columns={"Date": "time", "Open": "open", "High": "high", "Low": "low",
                            "Close": "close", "Adj Close": "adj_close", "Volume": "volume"})
    df["time"] = pd.to_datetime(df["time"], utc=True)
    return _adjusted(df.set_index("time"), "close", "adj_close")


def _read_recent_mirror(raw: bytes) -> pd.DataFrame:
    df = pd.read_csv(io.BytesIO(raw))
    df["time"] = pd.to_datetime(df["date"], utc=True)
    df = df.set_index("time").dropna(subset=["close"])
    df["adj_close"] = df["adj_close"].fillna(df["close"])
    return _adjusted(df, "close", "adj_close")


def download_etf_mirror(symbol: str) -> pd.DataFrame:
    """ETF ajusté : copie longue (2005-2025) + copie récente (2015-), vérifiées."""
    symbol = symbol.upper()
    long_raw = _get(ETF_MIRROR_LONG.format(symbol=symbol))
    recent_raw = _get(ETF_MIRROR_RECENT.format(symbol=symbol))
    if long_raw is None and recent_raw is None:
        raise RuntimeError(f"{symbol} introuvable dans les copies GitHub (essayez --source yahoo)")
    if recent_raw is None:
        return clean(_read_long_mirror(long_raw))
    recent = _read_recent_mirror(recent_raw)
    if long_raw is None:
        return clean(recent)
    old = _read_long_mirror(long_raw)
    common = old.index.intersection(recent.index)
    if len(common) > 20:
        # Les deux copies doivent donner les mêmes rendements quotidiens.
        diff = (old.loc[common, "close"].pct_change() - recent.loc[common, "close"].pct_change()).abs().max()
        if diff > 1e-3:
            raise RuntimeError(f"{symbol} : les deux copies divergent (écart de rendement {diff:.2%})")
        # Même échelle d'ajustement : on recale l'ancienne sur la récente.
        first = recent.index[0]
        scale = recent.loc[first, "close"] / old.loc[first, "close"]
        old[["open", "high", "low", "close"]] *= scale
    merged = pd.concat([old[old.index < recent.index[0]], recent])
    return clean(merged)


def download_yahoo(symbol: str, start: str = "2000-01-01") -> pd.DataFrame:
    """Historique ajusté depuis l'API de Yahoo Finance (sur votre machine)."""
    p1 = int(pd.Timestamp(start, tz="UTC").timestamp())
    p2 = int(datetime.now(timezone.utc).timestamp())
    resp = requests.get(
        YAHOO_URL.format(symbol=symbol),
        params={"period1": p1, "period2": p2, "interval": "1d", "events": "div,split"},
        headers={"User-Agent": "Mozilla/5.0"},
        timeout=60,
    )
    resp.raise_for_status()
    result = resp.json()["chart"]["result"][0]
    quote = result["indicators"]["quote"][0]
    adj = result["indicators"].get("adjclose", [{}])[0].get("adjclose") or quote["close"]
    df = pd.DataFrame(
        {
            "time": pd.to_datetime(result["timestamp"], unit="s", utc=True).normalize(),
            "open": quote["open"], "high": quote["high"], "low": quote["low"],
            "close": quote["close"], "adj_close": adj, "volume": quote["volume"],
        }
    ).dropna(subset=["close"]).set_index("time")
    return clean(_adjusted(df, "close", "adj_close"))


def fx_from_closes(closes: pd.Series) -> pd.DataFrame:
    """Bougies approximatives à partir des seules clôtures."""
    closes = closes.dropna().astype(float)
    opens = closes.shift(1).fillna(closes.iloc[0])
    df = pd.DataFrame(
        {
            "open": opens,
            "high": np.maximum(opens, closes),
            "low": np.minimum(opens, closes),
            "close": closes,
            "volume": 0.0,
        }
    )
    df.index.name = "time"
    return clean(df)


def download_fx(pair: str) -> pd.DataFrame:
    pair = pair.upper().replace("/", "")
    try:
        country, invert = FX_PAIRS[pair]
    except KeyError:
        raise ValueError(f"Paire inconnue : {pair} (disponibles : {', '.join(FX_PAIRS)})") from None
    raw = _get(FRED_FX_URL)
    if raw is None:
        raise RuntimeError("Fichier des taux de change introuvable")
    df = pd.read_csv(io.BytesIO(raw))
    df = df[df["Country"] == country]
    s = pd.Series(df["Exchange rate"].to_numpy(dtype=float), index=pd.to_datetime(df["Date"], utc=True))
    s = s[s > 0]
    if invert:
        s = 1.0 / s
    return fx_from_closes(s)


def download(source: str, symbol: str, start: str = "2000-01-01") -> pd.DataFrame:
    if source == "etf":
        return download_etf_mirror(symbol)
    if source == "yahoo":
        return download_yahoo(symbol, start)
    if source == "fx":
        return download_fx(symbol)
    raise ValueError(f"Source inconnue : {source}")


__all__ = ["download", "download_etf_mirror", "download_yahoo", "download_fx", "fx_from_closes", "FX_PAIRS", "COLUMNS"]
