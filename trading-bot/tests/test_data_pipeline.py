"""Chaîne de données : archives Binance, copies GitHub, Yahoo, forex, trous (aucun accès réseau)."""

import io
import logging
import zipfile
from datetime import datetime, timezone
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
import requests

from tradebot import broker, cli, data, sources
from tradebot.data import load_csv, save_csv

from conftest import FakeExchange, make_candles


def _freeze(module, monkeypatch, when: datetime) -> None:
    """Horloge arrêtée à `when` pour `module` (datetime.now)."""

    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return when if tz is None else when.astimezone(tz)

    monkeypatch.setattr(module, "datetime", FrozenDatetime)


# --------------------------------------------------------------------------- #
# Archives Binance factices
# --------------------------------------------------------------------------- #

def _zip(name: str, text: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(name, text)
    return buf.getvalue()


def _klines(days, prices) -> str:
    """Lignes d'archive Binance, une bougie journalière par jour (ouverture = clôture)."""
    lines = []
    for day, p in zip(days, prices):
        ts = int(pd.Timestamp(day, tz="UTC").timestamp() * 1000)
        lines.append(f"{ts},{p},{p * 1.01},{p * 0.99},{p},100,{ts + 86_399_999},0,0,0,0,0")
    return "\n".join(lines) + "\n"


def _monthly(symbol: str, month: str, days, prices) -> tuple[str, bytes]:
    name = f"{symbol}-1d-{month}"
    return f"data/spot/monthly/klines/{symbol}/1d/{name}.zip", _zip(f"{name}.csv", _klines(days, prices))


def _daily(symbol: str, day: pd.Timestamp, price: float = 100.0) -> tuple[str, bytes]:
    name = f"{symbol}-1d-{day:%Y-%m-%d}"
    return f"data/spot/daily/klines/{symbol}/1d/{name}.zip", _zip(f"{name}.csv", _klines([day], [price]))


class _Resp:
    def __init__(self, status: int, content: bytes = b"") -> None:
        self.status_code, self.content, self.ok = status, content, status < 400


class FakeArchive:
    """data.binance.vision factice : {chemin : contenu}, 404 pour le reste."""

    def __init__(self, files: dict[str, bytes]) -> None:
        self.files = dict(files)
        self.calls: list[str] = []

    def install(self, monkeypatch) -> "FakeArchive":
        monkeypatch.setattr(requests.Session, "get", lambda session, url, **kw: self.get(url))
        return self

    def get(self, url: str) -> _Resp:
        self.calls.append(url)
        content = self.files.get(url.split("data.binance.vision/", 1)[1])
        return _Resp(404) if content is None else _Resp(200, content)


# --------------------------------------------------------------------------- #
# binance-ticker-reuse-splice : un symbole repris par un autre actif
# --------------------------------------------------------------------------- #

def _luna_archive() -> dict[str, bytes]:
    """LUNAUSDT : Terra Classic jusqu'au 13 mai 2022 (effondrée), Terra 2.0 dès le 31 mai."""
    april = pd.date_range("2022-04-01", "2022-04-30")
    may_old = pd.date_range("2022-05-01", "2022-05-13")
    june = pd.date_range("2022-06-01", "2022-06-30")
    may_prices = list(np.geomspace(80.0, 0.00005, len(may_old))) + [1.0]
    return dict([
        _monthly("LUNAUSDT", "2022-04", april, np.full(len(april), 80.0)),
        _monthly("LUNAUSDT", "2022-05", [*may_old, pd.Timestamp("2022-05-31")], may_prices),
        _monthly("LUNAUSDT", "2022-06", june, np.full(len(june), 8.87)),
    ])


def test_reused_ticker_is_not_spliced(monkeypatch, tmp_path, caplog):
    FakeArchive(_luna_archive()).install(monkeypatch)
    with caplog.at_level(logging.WARNING):
        df = data.download_binance("LUNAUSDT", "1d", "2022-04", "2022-06", cache_dir=tmp_path)
    # Par défaut : la dernière cotation seulement, jamais un raccord x20 000.
    assert df.index[0] == pd.Timestamp("2022-05-31", tz="UTC")
    assert len(df) == 31
    assert "aucune bougie pendant 17 jours, du 2022-05-13 au 2022-05-31" in caplog.text
    assert "x20,000" in caplog.text and "--all-listings" in caplog.text
    # Sur demande : tout l'historique, découpable avec listing_segments.
    full = data.download_binance("LUNAUSDT", "1d", "2022-04", "2022-06", cache_dir=tmp_path, all_listings=True)
    segments = data.listing_segments(full, "1d")
    assert [len(s) for s in segments] == [43, 31]
    assert segments[0].index[-1] == pd.Timestamp("2022-05-13", tz="UTC")


def test_cli_download_keeps_last_listing_unless_asked(monkeypatch, tmp_path, capsys):
    FakeArchive(_luna_archive()).install(monkeypatch)
    out = tmp_path / "LUNAUSDT-1d.csv"
    base = ["download", "--symbol", "LUNAUSDT", "--start", "2022-04", "--end", "2022-06",
            "--cache", str(tmp_path / "raw"), "--out", str(out)]
    assert cli.cmd_download(cli.build_parser().parse_args(base)) == 0
    assert load_csv(out).index[0] == pd.Timestamp("2022-05-31", tz="UTC")
    assert cli.cmd_download(cli.build_parser().parse_args(base + ["--all-listings"])) == 0
    assert load_csv(out).index[0] == pd.Timestamp("2022-04-01", tz="UTC")
    printed = capsys.readouterr().out
    assert "Attention : aucune bougie pendant 17 jours" in printed


def test_listing_segments_ignore_exchange_outages():
    df = make_candles(400, freq="4h", start="2018-01-01")
    # Panne de Binance de février 2018 : 7 bougies de 4 heures manquantes.
    assert len(data.listing_segments(df.drop(df.index[200:207]), "4h")) == 1
    # Une semaine entière sans bougie : deux périodes de cotation.
    assert len(data.listing_segments(df.drop(df.index[200:242]), "4h")) == 2
    assert len(data.listing_segments(df, "4h")) == 1


def test_load_data_warns_about_long_crypto_hole(tmp_path, caplog):
    # Comme FTTUSDT (2022-11-15 -> 2023-09-22) : plus de 5 % des lignes manquent.
    df = make_candles(700, start="2021-01-01")
    path = tmp_path / "FTTUSDT-1d.csv"
    save_csv(df.drop(df.index[300:611]), path)
    with caplog.at_level(logging.WARNING):
        cli._load_data(SimpleNamespace(data=str(path), start=None, end=None, timeframe=None))
    assert "311 bougie(s) manquante(s)" in caplog.text
    assert "aucune bougie pendant 311 jours" in caplog.text
    # Série complète : rien à signaler.
    save_csv(df, path)
    caplog.clear()
    with caplog.at_level(logging.WARNING):
        cli._load_data(SimpleNamespace(data=str(path), start=None, end=None, timeframe=None))
    assert caplog.text == ""


# --------------------------------------------------------------------------- #
# binance-monthly-archive-lag : archive mensuelle publiée quelques jours après le mois
# --------------------------------------------------------------------------- #

def _lag_archive(last_daily: str) -> FakeArchive:
    """Octobre 2026 en archive mensuelle ; novembre pas encore publié, seulement jour par jour."""
    october = pd.date_range("2026-10-01", "2026-10-31")
    files = dict([_monthly("BTCUSDT", "2026-10", october, np.full(len(october), 90_000.0))])
    files.update(_daily("BTCUSDT", d) for d in pd.date_range("2026-11-01", last_daily))
    return FakeArchive(files)


def test_previous_month_comes_from_daily_files_until_published(monkeypatch, tmp_path):
    archive = _lag_archive("2026-12-04").install(monkeypatch)
    _freeze(data, monkeypatch, datetime(2026, 12, 5, 10, tzinfo=timezone.utc))
    df = data.download_binance("BTCUSDT", "1d", "2026-06", cache_dir=tmp_path)
    november = df[(df.index >= "2026-11-01") & (df.index < "2026-12-01")]
    assert len(november) == 30
    assert df.index[-1] == pd.Timestamp("2026-12-04", tz="UTC")
    assert data.check_gaps(df, "1d") == 0
    # Les mois anciens sans archive (avant la cotation) ne sont pas demandés jour par jour.
    assert not [u for u in archive.calls if "/daily/" in u and u.rsplit("-1d-", 1)[1] < "2026-11"]
    # Le 1er décembre, novembre entier vient des fichiers quotidiens.
    _freeze(data, monkeypatch, datetime(2026, 12, 1, 3, tzinfo=timezone.utc))
    df = data.download_binance("BTCUSDT", "1d", "2026-10", "2026-11", cache_dir=tmp_path)
    assert df.index[-1] == pd.Timestamp("2026-11-30", tz="UTC")
    assert data.check_gaps(df, "1d") == 0


def test_download_warns_when_series_stops_early(monkeypatch, tmp_path, capsys):
    _lag_archive("2026-11-28").install(monkeypatch)
    _freeze(data, monkeypatch, datetime(2026, 12, 5, 10, tzinfo=timezone.utc))
    args = cli.build_parser().parse_args(["download", "--symbol", "BTCUSDT", "--start", "2026-10", "--end", "2026-11",
                                          "--cache", str(tmp_path / "raw"), "--out", str(tmp_path / "btc.csv")])
    assert cli.cmd_download(args) == 0
    assert "Attention : il manque 2 bougie(s) clôturée(s) après la dernière" in capsys.readouterr().out


def _archive_4h(last_daily: str) -> FakeArchive:
    """Bougies de 4 heures : novembre 2026 en archive mensuelle, puis un fichier par jour."""
    november = pd.date_range("2026-11-01", "2026-11-30 20:00", freq="4h")
    name = "BTCUSDT-4h-2026-11"
    files = {f"data/spot/monthly/klines/BTCUSDT/4h/{name}.zip":
             _zip(f"{name}.csv", _klines(november, np.full(len(november), 90_000.0)))}
    for day in pd.date_range("2026-12-01", last_daily):
        name = f"BTCUSDT-4h-{day:%Y-%m-%d}"
        candles = pd.date_range(day, periods=6, freq="4h")
        files[f"data/spot/daily/klines/BTCUSDT/4h/{name}.zip"] = _zip(f"{name}.csv", _klines(candles, np.full(6, 90_000.0)))
    return FakeArchive(files)


def test_intraday_download_expects_archives_up_to_yesterday(monkeypatch, tmp_path, capsys):
    # 10 h UTC : les bougies de 0 h et 4 h sont closes, mais aucune archive ne les contient encore.
    _freeze(data, monkeypatch, datetime(2026, 12, 5, 10, tzinfo=timezone.utc))
    args = cli.build_parser().parse_args(["download", "--symbol", "BTCUSDT", "--timeframe", "4h", "--start", "2026-11",
                                          "--cache", str(tmp_path / "raw"), "--out", str(tmp_path / "btc.csv")])
    _archive_4h("2026-12-04").install(monkeypatch)
    assert cli.cmd_download(args) == 0
    printed = capsys.readouterr().out
    assert load_csv(tmp_path / "btc.csv").index[-1] == pd.Timestamp("2026-12-04 20:00", tz="UTC")
    assert "Attention" not in printed
    # Le fichier d'hier n'est pas encore publié : ses 6 bougies sont signalées.
    _archive_4h("2026-12-03").install(monkeypatch)
    assert cli.cmd_download(args) == 0
    assert "Attention : il manque 6 bougie(s) clôturée(s) après la dernière" in capsys.readouterr().out


# --------------------------------------------------------------------------- #
# fetch-caches-non-zip : une page d'erreur n'entre jamais dans le cache
# --------------------------------------------------------------------------- #

_JANUARY = pd.date_range("2020-01-01", "2020-01-31")
_GOOD_ZIP = _zip("BTCUSDT-1d-2020-01.csv", _klines(_JANUARY, np.full(len(_JANUARY), 7200.0)))


def test_error_page_is_never_cached(monkeypatch, tmp_path):
    body = {"content": b"<html>Access denied</html>"}
    monkeypatch.setattr(requests.Session, "get", lambda session, url, **kw: _Resp(200, body["content"]))
    with pytest.raises(RuntimeError, match="BTCUSDT-1d-2020-01.zip"):
        data.download_binance("BTCUSDT", "1d", "2020-01", "2020-01", cache_dir=tmp_path)
    assert list(tmp_path.iterdir()) == []
    # Le réseau remarche : le téléchargement suivant réussit.
    body["content"] = _GOOD_ZIP
    assert len(data.download_binance("BTCUSDT", "1d", "2020-01", "2020-01", cache_dir=tmp_path)) == 31
    assert (tmp_path / "BTCUSDT-1d-2020-01.zip").read_bytes() == _GOOD_ZIP


def test_error_page_from_main_host_falls_back_to_mirror(monkeypatch, tmp_path):
    # Portail captif devant data.binance.vision, mais le miroir S3 répond : l'archive vient du miroir.
    def fake_get(session, url, **kw):
        if url.startswith(data.BINANCE_BASE_URLS[0] + "/"):
            return _Resp(200, b"<html>Portail captif</html>")
        return _Resp(200, _GOOD_ZIP)

    monkeypatch.setattr(requests.Session, "get", fake_get)
    assert len(data.download_binance("BTCUSDT", "1d", "2020-01", "2020-01", cache_dir=tmp_path)) == 31
    assert [p.name for p in tmp_path.iterdir()] == ["BTCUSDT-1d-2020-01.zip"]
    assert (tmp_path / "BTCUSDT-1d-2020-01.zip").read_bytes() == _GOOD_ZIP


def test_unreadable_cached_archive_is_downloaded_again(monkeypatch, tmp_path, caplog):
    (tmp_path / "BTCUSDT-1d-2020-01.zip").write_bytes(b"<html>Access denied</html>")
    monkeypatch.setattr(requests.Session, "get", lambda session, url, **kw: _Resp(200, _GOOD_ZIP))
    with caplog.at_level(logging.WARNING):
        df = data.download_binance("BTCUSDT", "1d", "2020-01", "2020-01", cache_dir=tmp_path)
    assert len(df) == 31
    assert "BTCUSDT-1d-2020-01.zip" in caplog.text
    assert (tmp_path / "BTCUSDT-1d-2020-01.zip").read_bytes() == _GOOD_ZIP


# --------------------------------------------------------------------------- #
# incomplete-candle-downloads / in-progress-candle-check-download
# --------------------------------------------------------------------------- #

def test_ccxt_download_saves_only_closed_candles(monkeypatch, tmp_path):
    now = datetime(2026, 12, 17, 9, 30, tzinfo=timezone.utc)
    exchange = FakeExchange(make_candles(60, start="2026-11-01"))
    exchange.set_time(now)  # comme une vraie plateforme : la bougie du 17 est en cours
    monkeypatch.setattr(broker, "make_exchange", lambda *a, **k: exchange)
    _freeze(data, monkeypatch, now)
    out = tmp_path / "btc.csv"
    args = cli.build_parser().parse_args(["download", "--source", "ccxt", "--symbol", "BTC/USD",
                                          "--start", "2026-12", "--out", str(out)])
    assert cli.cmd_download(args) == 0
    saved = load_csv(out)
    assert saved.index[-1] == pd.Timestamp("2026-12-16", tz="UTC")
    assert (saved.index + pd.Timedelta(days=1) <= pd.Timestamp(now)).all()


def _chart(dates, local_time: str, tz: str, regular_end: int | None = None) -> dict:
    """Réponse « chart » de Yahoo : bougies horodatées à l'heure locale de la séance."""
    stamps = [int(pd.Timestamp(f"{d} {local_time}", tz=tz).timestamp()) for d in dates]
    n = len(stamps)
    meta = {"exchangeTimezoneName": tz}
    if regular_end:
        meta["currentTradingPeriod"] = {"regular": {"start": regular_end - 23_400, "end": regular_end}}
    quote = {"open": [1.0] * n, "high": [1.1] * n, "low": [0.9] * n, "close": [1.05] * n, "volume": [0] * n}
    return {"chart": {"result": [{"meta": meta, "timestamp": stamps,
                                  "indicators": {"quote": [quote], "adjclose": [{"adjclose": [1.05] * n}]}}]}}


class _Json:
    def __init__(self, payload: dict) -> None:
        self.payload, self.status_code = payload, 200

    def raise_for_status(self) -> None:
        pass

    def json(self) -> dict:
        return self.payload


def test_yahoo_drops_bar_of_session_in_progress(monkeypatch):
    end = int(pd.Timestamp("2024-07-10 16:00", tz="America/New_York").timestamp())
    payload = _chart(["2024-07-08", "2024-07-09", "2024-07-10"], "09:30", "America/New_York", end)
    monkeypatch.setattr(sources.requests, "get", lambda *a, **k: _Json(payload))
    _freeze(sources, monkeypatch, datetime(2024, 7, 10, 15, tzinfo=timezone.utc))  # 11 h à New York
    assert sources.download_yahoo("SPY", "2024-07-01").index[-1] == pd.Timestamp("2024-07-09", tz="UTC")
    _freeze(sources, monkeypatch, datetime(2024, 7, 10, 20, 30, tzinfo=timezone.utc))  # séance finie
    assert sources.download_yahoo("SPY", "2024-07-01").index[-1] == pd.Timestamp("2024-07-10", tz="UTC")


def _recent_csv(days) -> bytes:
    p = np.linspace(100.0, 110.0, len(days))
    return pd.DataFrame({"date": days.strftime("%Y-%m-%d"), "open": p, "high": p * 1.01, "low": p * 0.99,
                         "close": p, "adj_close": p, "volume": 1}).to_csv(index=False).encode()


def test_recent_mirror_bar_captured_during_its_session_is_dropped(monkeypatch):
    recent = _recent_csv(pd.bdate_range("2026-11-02", "2026-12-18"))
    stamp = {"txt": b"updated_utc: 2026-12-18 18:00:00 UTC\n"}  # 13 h à New York : séance en cours

    def fake_get(url):
        if "purged" in url:
            return None
        return stamp["txt"] if url.endswith("_updated.txt") else recent

    monkeypatch.setattr(sources, "_get", fake_get)
    assert sources.download_etf_mirror("XLE").index[-1] == pd.Timestamp("2026-12-17", tz="UTC")
    # Mise à jour après la clôture (17 h 45 à New York) : la bougie est définitive, on la garde.
    stamp["txt"] = b"updated_utc: 2026-12-18 22:45:53 UTC\n"
    assert sources.download_etf_mirror("XLE").index[-1] == pd.Timestamp("2026-12-18", tz="UTC")


# --------------------------------------------------------------------------- #
# yahoo-utc-normalize
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize("dates, local_time, tz", [
    (["2024-03-28", "2024-03-29", "2024-04-01", "2024-04-02"], "00:00", "Europe/London"),   # EURUSD=X
    (["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"], "10:00", "Australia/Sydney"),  # ASX
    (["2024-07-01", "2024-07-02", "2024-07-03", "2024-07-05"], "09:30", "America/New_York"),  # SPY
])
def test_yahoo_bars_keep_their_exchange_trading_date(monkeypatch, dates, local_time, tz):
    monkeypatch.setattr(sources.requests, "get", lambda *a, **k: _Json(_chart(dates, local_time, tz)))
    df = sources.download_yahoo("X", "2024-01-01")
    assert [f"{d:%Y-%m-%d}" for d in df.index] == dates
    assert (df.index.day_of_week < 5).all()
    assert (df.index == df.index.normalize()).all()


@pytest.mark.parametrize("meta", [
    {"exchangeTimezoneName": "UTC+11", "gmtoffset": 39_600},  # nom de fuseau inconnu
    {"gmtoffset": 39_600},                                     # pas de nom de fuseau
])
def test_yahoo_dates_fall_back_on_exchange_offset(monkeypatch, meta):
    # Bourse de Sydney en janvier (UTC+11) : séances à 10 h, la veille en UTC.
    payload = _chart(["2024-01-02", "2024-01-03", "2024-01-04"], "10:00", "Australia/Sydney")
    payload["chart"]["result"][0]["meta"] = meta
    monkeypatch.setattr(sources.requests, "get", lambda *a, **k: _Json(payload))
    df = sources.download_yahoo("BHP.AX", "2024-01-01")
    assert [f"{d:%Y-%m-%d}" for d in df.index] == ["2024-01-02", "2024-01-03", "2024-01-04"]


# --------------------------------------------------------------------------- #
# fx-from-closes-order
# --------------------------------------------------------------------------- #

def test_fx_candles_do_not_depend_on_source_order():
    idx = pd.to_datetime(["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05"], utc=True)
    closes = pd.Series([1.10, 1.12, 1.11, 1.13, 1.14], index=idx)
    reference = sources.fx_from_closes(closes)
    assert reference["open"].tolist() == [1.10, 1.10, 1.12, 1.11, 1.13]
    # Source à l'envers : mêmes bougies, pas de cours du lendemain dans l'ouverture.
    pd.testing.assert_frame_equal(sources.fx_from_closes(closes[::-1]), reference)
    # 2024-01-03 en double : la dernière valeur compte, et l'ouverture vient bien du 2024-01-02.
    dup = pd.concat([closes.iloc[:3], pd.Series([1.30], index=idx[2:3]), closes.iloc[3:]])
    expected = sources.fx_from_closes(pd.Series([1.10, 1.12, 1.30, 1.13, 1.14], index=idx))
    pd.testing.assert_frame_equal(sources.fx_from_closes(dup), expected)


# --------------------------------------------------------------------------- #
# recent-mirror-adjclose-fill
# --------------------------------------------------------------------------- #

def test_missing_adjusted_close_keeps_adjustment_factor():
    csv = "date,open,high,low,close,adj_close,volume\n" + "\n".join([
        "2024-01-02,40.0,40.5,39.8,40.40,32.32,100",
        "2024-01-03,40.4,40.6,40.0,40.20,,100",
        "2024-01-04,40.2,40.7,40.1,40.50,32.40,100",
        "2024-01-05,40.5,40.9,40.3,40.60,32.48,100",
        "2024-01-08,40.6,40.9,40.3,40.70,,100",
    ])
    df = sources._read_recent_mirror(csv.encode())
    assert len(df) == 5
    assert df["close"].pct_change().abs().max() < 0.01  # pas de faux saut de +24 %
    assert df["close"].iloc[1] == pytest.approx(40.20 * 0.8)  # facteur du jour suivant
    assert df["close"].iloc[-1] == pytest.approx(40.70 * 0.8)  # après le dernier connu : celui de la veille


# --------------------------------------------------------------------------- #
# etf-mirror-stale-tlt-gld
# --------------------------------------------------------------------------- #

def _long_csv(days) -> bytes:
    p = np.linspace(90.0, 95.0, len(days))
    return pd.DataFrame({"Date": days.strftime("%Y-%m-%d"), "Open": p, "High": p * 1.01, "Low": p * 0.99,
                         "Close": p, "Adj Close": p * 0.97, "Volume": 1}).to_csv(index=False).encode()


def test_etf_mirror_warns_when_series_is_stale(monkeypatch, caplog):
    long_csv = _long_csv(pd.bdate_range("2025-06-02", "2025-12-30"))
    monkeypatch.setattr(sources, "_get", lambda url: long_csv if "purged" in url else None)
    _freeze(sources, monkeypatch, datetime(2026, 12, 20, 12, tzinfo=timezone.utc))
    with caplog.at_level(logging.WARNING):
        df = sources.download_etf_mirror("TLT")
    assert df.index[-1] == pd.Timestamp("2025-12-30", tz="UTC")
    assert "TLT : la série s'arrête le 2025-12-30" in caplog.text
    assert "copie longue" in caplog.text
    # Moins d'une semaine de bourse de retard : rien à signaler.
    caplog.clear()
    _freeze(sources, monkeypatch, datetime(2026, 1, 5, 12, tzinfo=timezone.utc))
    with caplog.at_level(logging.WARNING):
        sources.download_etf_mirror("TLT")
    assert "s'arrête" not in caplog.text


def test_etf_mirror_warns_when_recent_copy_stalls(monkeypatch, caplog):
    long_csv = _long_csv(pd.bdate_range("2025-06-02", "2025-12-30"))
    recent = _recent_csv(pd.bdate_range("2025-09-01", "2026-11-27"))  # plus mise à jour depuis 3 semaines
    monkeypatch.setattr(sources, "_get", lambda url: long_csv if "purged" in url else
                        (None if url.endswith("_updated.txt") else recent))
    _freeze(sources, monkeypatch, datetime(2026, 12, 18, 23, tzinfo=timezone.utc))
    with caplog.at_level(logging.WARNING):
        df = sources.download_etf_mirror("SPY")
    assert df.index[-1] == pd.Timestamp("2026-11-27", tz="UTC")
    assert "SPY : la série s'arrête le 2026-11-27, 14 jours ouvrés avant aujourd'hui" in caplog.text
    assert "copie récente" in caplog.text


# --------------------------------------------------------------------------- #
# weekday-gaps-unreported
# --------------------------------------------------------------------------- #

def _sessions() -> pd.DataFrame:
    """Séances de bourse 2019-2021 avec leurs jours fériés, Noël et la veille, et deux jours
    de fermeture d'affilée (comme l'ouragan Sandy) : rien de tout cela n'est un trou."""
    days = pd.bdate_range("2019-01-02", "2021-12-31", tz="UTC", name="time")
    df = make_candles(len(days))
    df.index = days
    closed = pd.to_datetime(["2019-07-04", "2019-11-28", "2020-01-01", "2020-10-26", "2020-10-27",
                             "2020-12-24", "2020-12-25"], utc=True)
    return df.drop(closed)


def test_missing_sessions_are_reported_but_not_holidays(tmp_path, caplog):
    path = tmp_path / "SPY-1d.csv"
    args = SimpleNamespace(data=str(path), start=None, end=None, timeframe=None)
    save_csv(_sessions(), path)
    with caplog.at_level(logging.WARNING):
        cli._load_data(args)
    assert caplog.text == ""
    df = _sessions()
    save_csv(df[(df.index < "2020-03-01") | (df.index >= "2020-04-01")], path)  # mars 2020 absent
    with caplog.at_level(logging.WARNING):
        cli._load_data(args)
    assert "1 trou(s) de plus de 2 jours ouvrés" in caplog.text
    assert "22 jours ouvrés entre le 2020-02-28 et le 2020-04-01" in caplog.text


def test_download_reports_missing_sessions_for_weekday_sources(monkeypatch, tmp_path, capsys):
    df = _sessions()
    holed = df[(df.index < "2020-03-01") | (df.index >= "2020-04-01")]
    monkeypatch.setattr(sources, "download", lambda source, symbol, start: holed)
    args = cli.build_parser().parse_args(["download", "--source", "etf", "--symbol", "SPY",
                                          "--out", str(tmp_path / "SPY-1d.csv")])
    assert cli.cmd_download(args) == 0
    printed = capsys.readouterr().out
    assert "Attention : 1 trou(s) de plus de 2 jours ouvrés" in printed
    assert "bougie(s) clôturée(s) après la dernière" not in printed  # contrôle réservé à la crypto
