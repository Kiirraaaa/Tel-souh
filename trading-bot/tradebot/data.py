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
import os
import time
import zipfile
import zlib
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from .timeframes import timeframe_ms, weekdays_only

log = logging.getLogger(__name__)

COLUMNS = ["open", "high", "low", "close", "volume"]

# Le domaine officiel, puis le même stockage en accès direct S3, utile quand un
# pare-feu ou un proxy ne laisse passer que les domaines amazonaws.com.
BINANCE_BASE_URLS = (
    "https://data.binance.vision",
    "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision",
)

# Binance publie l'archive d'un mois quelques jours après sa fin (jusqu'au 12
# du mois suivant, d'après les archives de 2024 à 2026) : un mois fini depuis
# moins longtemps que ce délai est repris jour par jour si elle manque encore.
MONTHLY_ARCHIVE_DELAY = timedelta(days=45)

# Une crypto sans aucune bougie pendant au moins une semaine n'est plus la même
# cotation : retrait de la cote, longue suspension, ou symbole repris par un
# autre actif. La plus longue panne de Binance depuis 2017 : 28 heures sans
# bougie (février 2018, bitcoin et ether en bougies de 4 heures).
LISTING_GAP = pd.Timedelta(days=7)

# Marchés fermés le week-end : jusqu'à 2 jours ouvrés sans séance, c'est un
# jour férié, Noël et la veille, ou une fermeture exceptionnelle (ouragan
# Sandy en 2012). Au-delà, il manque des données, ou le marché est resté fermé
# plus longtemps (4 séances après le 11 septembre 2001, une semaine pour le
# forex en août 1971) : à vérifier.
MAX_CLOSED_WEEKDAYS = 2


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


def listing_segments(df: pd.DataFrame, timeframe: str, max_gap: pd.Timedelta = LISTING_GAP) -> list[pd.DataFrame]:
    """Périodes de cotation continues d'un marché ouvert 7 j/7 (crypto).

    La série est coupée à chaque interruption d'au moins `max_gap` sans aucune
    bougie. Binance réutilise des symboles : LUNAUSDT est Terra Classic
    jusqu'au 13 mai 2022, puis Terra 2.0 à partir du 31 mai ; recoller les deux
    donnerait un faux bond de x177 000. Plus d'une période : la série recolle
    des cotations distinctes, peut-être deux actifs différents.
    """
    if len(df) < 2:
        return [df]
    step = pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    idle = (df.index[1:] - df.index[:-1]) - step  # durée sans bougie avant chaque bougie
    cuts = (np.flatnonzero(idle >= max_gap) + 1).tolist()
    bounds = [0, *cuts, len(df)]
    return [df.iloc[a:b] for a, b in zip(bounds, bounds[1:])]


def _ratio(r: float) -> str:
    """Facteur entre deux cours : « x20,000 », « x1.42 » ou « /3,000 »."""
    return f"x{r:,.0f}" if r >= 100 else (f"/{1 / r:,.0f}" if r <= 0.01 else f"x{r:.2f}")


def _listing_gap_message(before: pd.DataFrame, after: pd.DataFrame, timeframe: str, symbol: str = "") -> str:
    last, first = before.index[-1], after.index[0]
    idle = first - last - pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    close, reopen = before["close"].iloc[-1], after["open"].iloc[0]
    return (f"{symbol + ' : ' if symbol else ''}aucune bougie pendant {idle / pd.Timedelta(days=1):.0f} jours, "
            f"du {last:%Y-%m-%d} au {first:%Y-%m-%d} (dernière clôture {close:.6g}, reprise à {reopen:.6g} : "
            f"{_ratio(reopen / close)}) : retrait de la cote, longue suspension, ou symbole repris par un autre actif")


def keep_last_listing(df: pd.DataFrame, timeframe: str, symbol: str = "", all_listings: bool = False) -> pd.DataFrame:
    """Dernière période de cotation continue (voir `listing_segments`), avec un
    avertissement par interruption ; tout l'historique avec `all_listings`."""
    segments = listing_segments(df, timeframe)
    if len(segments) < 2:
        return df
    for before, after in zip(segments, segments[1:]):
        log.warning("%s", _listing_gap_message(before, after, timeframe, symbol))
    if all_listings:
        log.warning("%s : toutes les périodes de cotation sont gardées (--all-listings) : vérifiez qu'il "
                    "s'agit bien du même actif avant de vous servir de la série", symbol)
        return df
    kept = segments[-1]
    log.warning("%s : seule la dernière période de cotation est gardée (%d bougie%s depuis le %s) ; "
                "--all-listings pour tout garder", symbol, len(kept), "s" if len(kept) > 1 else "",
                f"{kept.index[0]:%Y-%m-%d}")
    return kept


def gap_report(df: pd.DataFrame, timeframe: str, weekdays: bool | None = None) -> list[str]:
    """Trous de la série, en clair (un message par problème ; liste vide sinon).

    * marché fermé le week-end (actions, ETF, forex ; déduit des données si
      `weekdays` vaut None) : séances manquantes, au-delà de
      MAX_CLOSED_WEEKDAYS jours ouvrés d'affilée (un jour férié n'est pas un
      trou) ;
    * marché ouvert 7 j/7 (crypto) : toute bougie manquante, le plus long trou,
      et chaque interruption de cotation (voir `listing_segments`).
    """
    if len(df) < 2:
        return []
    step = pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    if weekdays is None:
        weekdays = weekdays_only(df.index)
    if weekdays and step <= pd.Timedelta(days=1):
        utc = df.index.tz_convert(None) if df.index.tz is not None else df.index
        days = np.unique(utc.to_numpy().astype("datetime64[D]"))
        missing = np.busday_count(days[:-1] + np.timedelta64(1, "D"), days[1:])
        holes = missing > MAX_CLOSED_WEEKDAYS
        if not holes.any():
            return []
        k = int(np.argmax(missing))
        return [f"{int(holes.sum())} trou(s) de plus de {MAX_CLOSED_WEEKDAYS} jours ouvrés "
                f"({int(missing[holes].sum())} jours ouvrés sans données) ; le plus long : {int(missing[k])} "
                f"jours ouvrés entre le {days[k]} et le {days[k + 1]}"]
    messages = []
    lost = check_gaps(df, timeframe)
    if lost > 0:
        fmt = "%Y-%m-%d" if step >= pd.Timedelta(days=1) else "%Y-%m-%d %H:%M"
        spans = df.index[1:] - df.index[:-1]
        k = int(np.argmax(spans))
        messages.append(f"{lost} bougie(s) manquante(s) ; le plus long trou : {int(spans[k] / step) - 1} "
                        f"bougie(s) entre le {df.index[k]:{fmt}} et le {df.index[k + 1]:{fmt}}")
    segments = listing_segments(df, timeframe)
    messages += [_listing_gap_message(a, b, timeframe) for a, b in zip(segments, segments[1:])]
    return messages


def missing_at_end(df: pd.DataFrame, timeframe: str, until: datetime | None = None,
                   now: datetime | None = None, whole_days: bool = False) -> int:
    """Bougies déjà clôturées qui manquent après la dernière de la série, jusqu'à
    `until` (exclu : la fin de la période demandée) ou jusqu'à maintenant ;
    `whole_days` : jusqu'à minuit UTC seulement (les archives quotidiennes de
    Binance s'arrêtent à la veille)."""
    if df.empty:
        return 0
    limit = pd.Timestamp(now or datetime.now(timezone.utc))
    if whole_days:
        limit = limit.floor("D")
    if until is not None:
        limit = min(limit, pd.Timestamp(until))
    step = pd.Timedelta(milliseconds=timeframe_ms(timeframe))
    return max(0, int((limit - (df.index[-1] + step)) / step))


def business_days_missing(df: pd.DataFrame, until: datetime | None = None, now: datetime | None = None) -> int:
    """Marché fermé le week-end (ETF, forex) : jours ouvrés sans séance après la
    dernière bougie, jusqu'à `until` (exclu : la fin de la période demandée) ou
    jusqu'à aujourd'hui (exclu : sa séance n'est peut-être pas finie)."""
    if df.empty:
        return 0
    limit = pd.Timestamp(now or datetime.now(timezone.utc))
    if until is not None:
        limit = min(limit, pd.Timestamp(until))
    last = df.index[-1].date()
    return max(0, int(np.busday_count(last + timedelta(days=1), limit.date())))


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


def _valid_zip(content: bytes, thorough: bool = True) -> bool:
    """Vraie archive zip, pas une page d'erreur renvoyée avec le code 200 ;
    `thorough` : lisible jusqu'au bout (sommes de contrôle vérifiées)."""
    try:
        with zipfile.ZipFile(io.BytesIO(content)) as zf:
            return bool(zf.namelist()) and (not thorough or zf.testzip() is None)
    except (zipfile.BadZipFile, zlib.error, EOFError, OSError, ValueError):
        return False


def _fetch(session: requests.Session, path: str, cache: Path | None) -> bytes | None:
    """Télécharge une archive zip ; None si elle n'existe pas (404).

    Seule une archive vérifiée est gardée dans le cache : une page d'erreur
    (proxy, portail captif) reçue avec le code 200 y bloquerait sinon tous les
    téléchargements suivants. Une archive illisible déjà en cache (écrite par
    une version précédente) est supprimée, puis téléchargée à nouveau.
    """
    if cache is not None and cache.exists():
        content = cache.read_bytes()
        if _valid_zip(content, thorough=False):  # vérifiée en entier avant d'entrer dans le cache
            return content
        log.warning("Archive illisible dans le cache, supprimée puis téléchargée à nouveau : %s", cache)
        cache.unlink()
    last_error: Exception | None = None
    for base in BINANCE_BASE_URLS:
        url = f"{base}/{path}"
        try:
            resp = session.get(url, timeout=30)
        except requests.RequestException as exc:
            last_error = exc
            continue
        if resp.status_code == 404:
            return None
        if not resp.ok:
            last_error = RuntimeError(f"HTTP {resp.status_code} pour {url}")
            continue
        if not _valid_zip(resp.content):
            last_error = RuntimeError(f"{url} : la réponse n'est pas une archive zip (page d'erreur d'un proxy ?)")
            continue
        if cache is not None:
            # Fichier temporaire puis renommage : jamais d'archive à moitié écrite.
            cache.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache.with_name(f".{cache.name}.{os.getpid()}.part")
            tmp.write_bytes(resp.content)
            os.replace(tmp, cache)
        return resp.content
    raise RuntimeError(f"Téléchargement impossible : {path} ({last_error})") from last_error


def _unzip(content: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(content)) as zf:
        return zf.read(zf.namelist()[0])


def _daily_rows(session: requests.Session, symbol: str, timeframe: str, first: date, stop: date) -> list[list[float]]:
    """Fichiers quotidiens du jour `first` (inclus) au jour `stop` (exclu).

    Pas de cache : le fichier d'un jour peut ne pas encore exister, et
    l'archive du mois les remplacera une fois publiée."""
    rows: list[list[float]] = []
    day = first
    while day < stop:
        name = f"{symbol}-{timeframe}-{day.isoformat()}.zip"
        content = _fetch(session, f"data/spot/daily/klines/{symbol}/{timeframe}/{name}", None)
        if content is not None:
            rows += _parse_binance_csv(_unzip(content))
        day += timedelta(days=1)
    return rows


def download_binance(
    symbol: str = "BTCUSDT",
    timeframe: str = "1d",
    start: str = "2018-01",
    end: str | None = None,
    cache_dir: str | Path | None = "data/raw",
    all_listings: bool = False,
) -> pd.DataFrame:
    """Historique spot Binance, mois par mois, puis jour par jour pour le mois
    en cours et pour un mois fini dont l'archive n'est pas encore publiée.

    `start` et `end` au format AAAA-MM. Les archives mensuelles sont gardées
    dans `cache_dir` : les mois passés ne changent plus. Seules les bougies
    clôturées sont renvoyées. Après une interruption de cotation d'au moins
    une semaine (symbole retiré puis repris par un autre actif ?), seule la
    dernière période est gardée, sauf avec `all_listings` (voir
    `keep_last_listing`).
    """
    symbol = symbol.replace("/", "").upper()
    start_d = datetime.strptime(start, "%Y-%m").date()
    now = datetime.now(timezone.utc)
    today = now.date()
    end_d = datetime.strptime(end, "%Y-%m").date() if end else today
    cache_root = Path(cache_dir) if cache_dir else None

    rows: list[list[float]] = []
    with requests.Session() as session:
        for y, m in _months(start_d, end_d):
            first = date(y, m, 1)
            following = date(y + 1, 1, 1) if m == 12 else date(y, m + 1, 1)
            if (y, m) != (today.year, today.month):
                name = f"{symbol}-{timeframe}-{y}-{m:02d}.zip"
                path = f"data/spot/monthly/klines/{symbol}/{timeframe}/{name}"
                content = _fetch(session, path, cache_root / name if cache_root else None)
                if content is not None:
                    rows += _parse_binance_csv(_unzip(content))
                    continue
                if today - following > MONTHLY_ARCHIVE_DELAY:
                    continue  # mois ancien sans archive : symbole pas (ou plus) coté
            # Mois en cours, ou mois tout juste fini dont l'archive mensuelle
            # n'est pas encore publiée : fichiers quotidiens jusqu'à hier.
            daily = _daily_rows(session, symbol, timeframe, first, min(following, today))
            if not daily and rows and following <= today:
                log.warning("%s : aucune archive pour %d-%02d, ni mensuelle ni quotidienne", symbol, y, m)
            rows += daily
    if not rows:
        raise RuntimeError(f"Aucune donnée Binance pour {symbol} {timeframe} depuis {start}")
    df = drop_incomplete(_to_frame(rows), timeframe, now)
    return keep_last_listing(df, timeframe, symbol, all_listings)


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
