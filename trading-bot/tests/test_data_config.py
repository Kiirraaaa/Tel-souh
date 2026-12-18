import io
import zipfile
from datetime import datetime, timezone

import pandas as pd
import pytest

from tradebot.cli import infer_timeframe, parse_grid, parse_params
from tradebot.config import load_config
from tradebot.data import _parse_binance_csv, _unzip, check_gaps, drop_incomplete, load_csv, save_csv

from conftest import make_candles


def test_binance_csv_handles_ms_and_us_timestamps():
    raw = (
        "1704067200000,42283.58,44184.10,42180.77,44179.55,27174.3,1704153599999,0,0,0,0,0\n"
        "1735689600000000,93576.00,95151.15,92888.00,94591.79,10373.3,1735775999999999,0,0,0,0,0\n"
    ).encode()
    rows = _parse_binance_csv(raw)
    assert rows[0][0] == 1704067200000
    assert rows[1][0] == 1735689600000  # microsecondes ramenées en millisecondes
    assert rows[1][4] == pytest.approx(94591.79)


def test_binance_csv_skips_header():
    raw = b"open_time,open,high,low,close,volume\n1704067200000,1,2,0.5,1.5,10\n"
    assert len(_parse_binance_csv(raw)) == 1


def test_unzip_reads_first_member():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("x.csv", "abc")
    assert _unzip(buf.getvalue()) == b"abc"


def test_drop_incomplete_and_gaps():
    df = make_candles(10)
    now = (df.index[-1] + pd.Timedelta(hours=12)).to_pydatetime()
    assert len(drop_incomplete(df, "1d", now)) == 9
    assert check_gaps(df.drop(df.index[4]), "1d") == 1


def test_csv_roundtrip(tmp_path):
    df = make_candles(20)
    save_csv(df, tmp_path / "x.csv")
    back = load_csv(tmp_path / "x.csv")
    pd.testing.assert_frame_equal(df, back, check_freq=False)
    assert infer_timeframe(back) == "1d"


def test_example_config_is_valid():
    cfg = load_config("config.example.yaml")
    assert cfg.mode == "paper"
    assert cfg.build_strategy().name == "donchian"


def test_config_rejects_unknown_keys(tmp_path):
    p = tmp_path / "c.yaml"
    p.write_text("mode: paper\nrisk:\n  max_drawdon_halt: 0.3\n")
    with pytest.raises(ValueError, match="inconnue"):
        load_config(p)


def test_param_parsing():
    assert parse_params(["entry=55", "target_vol=0.4"]) == {"entry": 55, "target_vol": 0.4}
    assert parse_grid(["entry=20,55"]) == {"entry": [20, 55]}
