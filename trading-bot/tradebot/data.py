"""Chargement des bougies (OHLCV).

Deux sources :

* les archives publiques de Binance (data.binance.vision) : des années
  d'historique gratuit, sans compte, idéales pour le backtest ;
* n'importe quelle plateforme prise en charge par ccxt : pour le trading papier
  et réel, et pour un historique récent (Kraken ne renvoie que les 720
  dernières bougies, d'où l'intérêt de l'archive Binance pour le backtest).

Format commun : DataFrame indexé par l'heure d'OUVERTURE de la bougie (UTC),
colonnes open, high, low, close, volume.
"""

from __future__ import annotations

import io
import logging
import time
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import requests

from .timeframes import timeframe_ms

log = logging.getLogger(__name__)

COLUMNS = ["open", "high", "low", "close", "volume"]

# Le domaine officiel, puis le même stockage en accès direct S3, utile quand un
# pare-feu ou un proxy ne laisse passer que les domaines amazonaws.com.
BINANCE_BASE_URLS = (
    "https://data.binance.vision",
    "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision",
)


# --------------------------------------------------------------------------- #
# Utilitaires communs
# --------------------------------------------------------------------------- #

def _to_frame(rows: list[list[float]]) -> pd.DataFrame:
    df = pd.DataFrame(rows, columns=["timestamp", *COLUMNS])
    df["time"] = pd.to_datetime(df["timestamp"].astype("int64"), unit="ms", utc=True)
    df = df.drop(columns="timestamp").set_index("time")
    df = df.astype(float)
    return clean(df)


def clean(df: pd.DataFrame) -> pd.DataFrame:
    """Trie, retire les doublons et les bougies invalides."""
    df = df[~df.index.duplicated(keep="last")].sort_index()
    valid = (
        (df["low"] > 0)
        & (df["high"] >= df["low"])
        & df[COLUMNS].notna().all(axis=1)
    )
    dropped = int((~valid).sum())
    if dropped:
        log.warning("%d bougie(s) invalide(s) écartée(s)", dropped)
    return df[valid]


def drop_incomplete(df: pd.DataFrame, timeframe: str, now: datetime | None = None) -> pd.DataFrame:
    """Retire la bougie en cours, pas encore clôturée.

    Une plateforme renvoie toujours la bougie en cours de formation : décider
    sur elle reviendrait à utiliser un prix de clôture qui n'existe pas encore.
    """
    now = now or datetime.now(timezone.utc)
    close_times = df.index + pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    return df[close_times <= pd.Timestamp(now)]


def save_csv(df: pd.DataFrame, path: str | Path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(path, index_label="time", date_format="%Y-%m-%dT%H:%M:%SZ")


def load_csv(path: str | Path) -> pd.DataFrame:
    df = pd.read_csv(path)
    df["time"] = pd.to_datetime(df["time"], utc=True)
    df = df.set_index("time")[COLUMNS].astype(float)
    return clean(df)


def check_gaps(df: pd.DataFrame, timeframe: str) -> int:
    """Nombre de bougies manquantes dans la série (trous dans les données)."""
    if len(df) < 2:
        return 0
    step = pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    expected = int((df.index[-1] - df.index[0]) / step) + 1
    return expected - len(df)


# --------------------------------------------------------------------------- #
# Archives publiques Binance
# --------------------------------------------------------------------------- #

def _parse_binance_csv(raw: bytes) -> list[list[float]]:
    rows: list[list[float]] = []
    for line in raw.decode().splitlines():
        parts = line.split(",")
        if not parts or not parts[0].strip().isdigit():
            continue  # en-tête éventuel
        ts = int(parts[0])
        # Depuis janvier 2025, les fichiers spot sont horodatés en microsecondes.
        if ts > 10**14:
            ts //= 1000
        rows.append([ts, *(float(x) for x in parts[1:6])])
    return rows


def _months(start: date, end: date):
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def _fetch(session: requests.Session, path: str, cache: Path | None) -> bytes | None:
    """Télécharge un fichier de l'archive ; None s'il n'existe pas (404)."""
    if cache is not None and cache.exists():
        return cache.read_bytes()
    last_error: Exception | None = None
    for base in BINANCE_BASE_URLS:
        try:
            resp = session.get(f"{base}/{path}", timeout=30)
        except requests.RequestException as exc:
            last_error = exc
            continue
        if resp.status_code == 404:
            return None
        if resp.ok:
            if cache is not None:
                cache.parent.mkdir(parents=True, exist_ok=True)
                cache.write_bytes(resp.content)
            return resp.content
        last_error = RuntimeError(f"HTTP {resp.status_code} pour {base}/{path}")
    raise RuntimeError(f"Téléchargement impossible : {path}") from last_error


def _unzip(content: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        return zf.read(zf.namelist()[0])


def download_binance(
    symbol: str = "BTCUSDT",
    timeframe: str = "1d",
    start: str = "2018-01",
    end: str | None = None,
    cache_dir: str | Path | None = "data/raw",
) -> pd.DataFrame:
    """Historique spot Binance, mois par mois, puis jour par jour pour le mois en cours.

    `start` et `end` au format AAAA-MM. Les fichiers déjà téléchargés sont
    gardés dans `cache_dir` : les mois passés ne changent plus.
    """
    symbol = symbol.replace("/", "").upper()
    start_d = datetime.strptime(start, "%Y-%m").date()
    today = datetime.now(timezone.utc).date()
    end_d = datetime.strptime(end, "%Y-%m").date() if end else today
    cache_root = Path(cache_dir) if cache_dir else None

    rows: list[list[float]] = []
    with requests.Session() as session:
        for y, m in _months(start_d, end_d):
            current_month = (y, m) == (today.year, today.month)
            if not current_month:
                name = f"{symbol}-{timeframe}-{y}-{m:02d}.zip"
                path = f"data/spot/monthly/klines/{symbol}/{timeframe}/{name}"
                content = _fetch(session, path, cache_root / name if cache_root else None)
                if content is not None:
                    rows += _parse_binance_csv(_unzip(content))
                continue
            # Mois en cours : fichiers quotidiens jusqu'à hier (pas de cache,
            # le fichier du jour peut ne pas encore exister).
            day = date(y, m, 1)
            while day < today:
                name = f"{symbol}-{timeframe}-{day.isoformat()}.zip"
                path = f"data/spot/daily/klines/{symbol}/{timeframe}/{name}"
                content = _fetch(session, path, None)
                if content is not None:
                    rows += _parse_binance_csv(_unzip(content))
                day += timedelta(days=1)
    if not rows:
        raise RuntimeError(f"Aucune donnée Binance pour {symbol} {timeframe} depuis {start}")
    return _to_frame(rows)


# --------------------------------------------------------------------------- #
# Plateformes via ccxt
# --------------------------------------------------------------------------- #

def fetch_ccxt(
    exchange,
    symbol: str,
    timeframe: str,
    since: datetime | None = None,
    limit: int | None = None,
    page_size: int = 720,
) -> pd.DataFrame:
    """Bougies d'une plateforme ccxt.

    Avec `since`, pagine jusqu'à aujourd'hui ; sans, renvoie les `limit`
    dernières bougies (une seule requête).
    """
    if since is None:
        rows = exchange.fetch_ohlcv(symbol, timeframe, limit=limit)
        return _to_frame(rows)

    tf_ms = timeframe_ms(timeframe)
    cursor = int(since.timestamp() * 1000)
    rows: list[list[float]] = []
    while True:
        batch = exchange.fetch_ohlcv(symbol, timeframe, since=cursor, limit=page_size)
        if not batch:
            break
        rows += batch
        last = batch[-1][0]
        if last + tf_ms <= cursor or len(batch) < 2:
            break
        cursor = last + tf_ms
        if cursor > time.time() * 1000:
            break
    if not rows:
        raise RuntimeError(f"Aucune bougie reçue pour {symbol} {timeframe}")
    return _to_frame(rows)
