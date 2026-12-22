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

from .data import COLUMNS, business_days_missing, clean

log = logging.getLogger(__name__)

ETF_MIRROR_LONG = (
    "https://raw.githubusercontent.com/Vansh8803/purged-cv-etf/main/data/raw/"
    "{symbol}_2005-01-01_2025-12-31_dl2026-10-16.csv"
)
ETF_MIRROR_RECENT = "https://raw.githubusercontent.com/jiaren19/market-data/main/data/{symbol}.csv"
# Heure de la dernière mise à jour de la copie récente (ligne « updated_utc: »).
ETF_MIRROR_RECENT_STAMP = "https://raw.githubusercontent.com/jiaren19/market-data/main/data/_updated.txt"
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

# Une série qui a plus d'une semaine de bourse de retard n'est plus à jour
# (ETF et forex, toutes sources ; la série H.10 du forex paraît chaque semaine).
STALE_BUSINESS_DAYS = 5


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


def _fill_adj_close(df: pd.DataFrame, symbol: str = "") -> pd.DataFrame:
    """Cours ajusté manquant : on reprend le facteur d'ajustement (cours ajusté
    / cours brut) du jour suivant, ou de la veille après le dernier cours
    ajusté connu. Ce facteur ne change qu'aux dates de détachement d'un
    dividende : l'erreur reste au plus d'un dividende, alors que le cours brut
    ferait un faux saut de la taille de tout l'ajustement (+24 % puis -19 %
    pour un facteur de 0,8). Aucun cours ajusté : prix bruts (facteur 1)."""
    missing = int(df["adj_close"].isna().sum())
    if missing:
        log.warning("%s : %d cours ajusté(s) manquant(s), facteur d'ajustement repris d'un jour voisin",
                    symbol or "copie récente", missing)
        factor = (df["adj_close"].astype(float) / df["close"]).bfill().ffill().fillna(1.0)
        df = df.assign(adj_close=df["close"] * factor)
    return df


def _read_recent_mirror(raw: bytes, symbol: str = "") -> pd.DataFrame:
    df = pd.read_csv(io.BytesIO(raw))
    df["time"] = pd.to_datetime(df["date"], utc=True)
    df = df.set_index("time").dropna(subset=["close"])
    return _adjusted(_fill_adj_close(df, symbol), "close", "adj_close")


def _us_session_close(day: pd.Timestamp) -> pd.Timestamp:
    """Fin de la séance de la bourse américaine du jour `day` : 16 h à New York."""
    return pd.Timestamp(f"{day:%Y-%m-%d} 16:00", tz="America/New_York").tz_convert("UTC")


def _mirror_updated() -> pd.Timestamp | None:
    """Heure de la dernière mise à jour complète de la copie récente (None si inconnue)."""
    try:
        raw = _get(ETF_MIRROR_RECENT_STAMP)
    except requests.RequestException:
        return None
    for line in (raw or b"").decode(errors="replace").splitlines():
        key, _, value = line.partition(":")
        if key.strip() == "updated_utc":
            try:
                return pd.Timestamp(value.strip().removesuffix("UTC").strip(), tz="UTC")
            except ValueError:
                return None
    return None


def _drop_unfinished_session(df: pd.DataFrame, symbol: str, captured: pd.Timestamp) -> pd.DataFrame:
    """Retire la dernière bougie si elle a été relevée (`captured`) avant la fin
    de sa séance : son cours de clôture n'était alors que provisoire."""
    if len(df) and captured < _us_session_close(df.index[-1]):
        log.warning("%s : bougie du %s relevée pendant la séance (cours provisoire), écartée",
                    symbol, f"{df.index[-1]:%Y-%m-%d}")
        return df.iloc[:-1]
    return df


def _warn_if_stale(df: pd.DataFrame, symbol: str, copy: str) -> None:
    """Avertit quand la série s'arrête plus de STALE_BUSINESS_DAYS jours ouvrés avant aujourd'hui."""
    if df.empty:
        return
    last = df.index[-1].date()
    late = business_days_missing(df, now=datetime.now(timezone.utc))
    if late > STALE_BUSINESS_DAYS:
        log.warning("%s : la série s'arrête le %s, %d jours ouvrés avant aujourd'hui (%s) ; "
                    "pour des données à jour : --source yahoo", symbol, last, late, copy)


def download_etf_mirror(symbol: str) -> pd.DataFrame:
    """ETF ajusté : copie longue (2005-2025) + copie récente (2015-), vérifiées.

    Avertit quand la série a plus d'une semaine de bourse de retard, en
    précisant la copie utilisée : TLT et GLD manquent à la copie récente et
    s'arrêtent fin 2025.
    """
    symbol = symbol.upper()
    long_raw = _get(ETF_MIRROR_LONG.format(symbol=symbol))
    recent_raw = _get(ETF_MIRROR_RECENT.format(symbol=symbol))
    if long_raw is None and recent_raw is None:
        raise RuntimeError(f"{symbol} introuvable dans les copies GitHub (essayez --source yahoo)")
    if recent_raw is None:
        df = clean(_read_long_mirror(long_raw))
        _warn_if_stale(df, symbol, "copie longue 2005-2025 seulement : la copie récente n'a pas ce symbole")
        return df
    # La copie récente est mise à jour après la clôture de New York ; une
    # bougie relevée avant la fin de sa séance serait provisoire.
    captured = _mirror_updated() or pd.Timestamp(datetime.now(timezone.utc))
    recent = _drop_unfinished_session(_read_recent_mirror(recent_raw, symbol), symbol, captured)
    if long_raw is None:
        df = clean(recent)
        _warn_if_stale(df, symbol, "copie récente seulement")
        return df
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
    merged = clean(pd.concat([old[old.index < recent.index[0]], recent]))
    _warn_if_stale(merged, symbol, "fin donnée par la copie récente")
    return merged


def _exchange_days(stamps: pd.DatetimeIndex, meta: dict) -> pd.DatetimeIndex:
    """Jour de séance de chaque horodatage Yahoo, dans le fuseau de la bourse,
    à minuit UTC comme les autres sources."""
    local = None
    tz = meta.get("exchangeTimezoneName")
    if tz:
        try:
            local = stamps.tz_convert(tz)
        except (KeyError, ValueError):  # fuseau inconnu : décalage fixe ci-dessous
            local = None
    if local is None:
        local = stamps + pd.Timedelta(seconds=meta.get("gmtoffset") or 0)
    return local.tz_localize(None).normalize().tz_localize("UTC")


def _session_over(meta: dict, day: pd.Timestamp, now: datetime) -> bool:
    """La séance du jour `day` est-elle finie ? (meta.currentTradingPeriod.regular de Yahoo)"""
    end = ((meta.get("currentTradingPeriod") or {}).get("regular") or {}).get("end")
    if not end:
        return False
    end = pd.Timestamp(end, unit="s", tz="UTC")
    return _exchange_days(pd.DatetimeIndex([end]), meta)[0] == day and pd.Timestamp(now) >= end


def download_yahoo(symbol: str, start: str = "2000-01-01") -> pd.DataFrame:
    """Historique ajusté depuis l'API de Yahoo Finance (sur votre machine).

    Chaque bougie est datée de son jour de séance dans le fuseau de sa bourse
    (en UTC, une bougie de Londres ou de Sydney tomberait la veille, parfois
    un dimanche), à minuit UTC comme les autres sources. La bougie de la
    séance en cours, provisoire, est écartée.
    """
    now = datetime.now(timezone.utc)
    p1 = int(pd.Timestamp(start, tz="UTC").timestamp())
    p2 = int(now.timestamp())
    resp = requests.get(
        YAHOO_URL.format(symbol=symbol),
        params={"period1": p1, "period2": p2, "interval": "1d", "events": "div,split"},
        headers={"User-Agent": "Mozilla/5.0"},
        timeout=60,
    )
    resp.raise_for_status()
    result = resp.json()["chart"]["result"][0]
    meta = result.get("meta") or {}
    quote = result["indicators"]["quote"][0]
    adj = result["indicators"].get("adjclose", [{}])[0].get("adjclose") or quote["close"]
    df = pd.DataFrame(
        {
            "time": _exchange_days(pd.to_datetime(result["timestamp"], unit="s", utc=True), meta),
            "open": quote["open"], "high": quote["high"], "low": quote["low"],
            "close": quote["close"], "adj_close": adj, "volume": quote["volume"],
        }
    ).dropna(subset=["close"]).set_index("time")
    df = clean(_adjusted(_fill_adj_close(df, symbol), "close", "adj_close"))
    today = _exchange_days(pd.DatetimeIndex([pd.Timestamp(now)]), meta)[0]
    if len(df) and df.index[-1] >= today and not _session_over(meta, today, now):
        log.info("%s : séance du %s en cours, bougie provisoire écartée", symbol, f"{today:%Y-%m-%d}")
        df = df.iloc[:-1]
    return df


def fx_from_closes(closes: pd.Series) -> pd.DataFrame:
    """Bougies approximatives à partir des seules clôtures."""
    closes = closes.dropna().astype(float)
    # Ordre chronologique et un seul cours par jour AVANT le décalage : sinon
    # l'ouverture serait la clôture d'un autre jour (le lendemain si la source
    # est à l'envers), et le plus haut ou le plus bas un cours du futur.
    closes = closes[~closes.index.duplicated(keep="last")].sort_index()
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


def download(source: str, symbol: str, start: str | None = "2000-01-01") -> pd.DataFrame:
    """`start` ne sert qu'à Yahoo : les copies des ETF et le forex donnent tout l'historique."""
    if source == "etf":
        return download_etf_mirror(symbol)
    if source == "yahoo":
        return download_yahoo(symbol, start or "2000-01-01")
    if source == "fx":
        return download_fx(symbol)
    raise ValueError(f"Source inconnue : {source}")


__all__ = ["download", "download_etf_mirror", "download_yahoo", "download_fx", "fx_from_closes", "FX_PAIRS", "COLUMNS"]
