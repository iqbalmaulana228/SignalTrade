import numpy as np
import pandas as pd

from strategy import add_indicators, evaluate, rsi


def make_bars(closes, volumes=None):
    n = len(closes)
    idx = pd.date_range("2026-12-07 09:00", periods=n, freq="5min", tz="Asia/Jakarta")
    vol = volumes if volumes is not None else np.full(n, 1000.0)
    return pd.DataFrame(
        {"Open": closes, "High": closes, "Low": closes, "Close": closes, "Volume": vol},
        index=idx,
    )


def test_rsi_extremes():
    up = pd.Series(np.linspace(1, 100, 60))
    down = pd.Series(np.linspace(100, 1, 60))
    assert rsi(up, 14).iloc[-1] > 95
    assert rsi(down, 14).iloc[-1] < 5


def test_golden_cross_on_closed_bar_with_volume_spike():
    # turun lalu naik: EMA cepat akan memotong EMA lambat ke atas di suatu titik
    closes = np.concatenate([np.linspace(120, 100, 60), np.linspace(100, 115, 30)])
    df = make_bars(closes)
    ind = add_indicators(df)
    cross = (ind["ema_fast"].shift(1) <= ind["ema_slow"].shift(1)) & (ind["ema_fast"] > ind["ema_slow"])
    k = int(np.flatnonzero(cross.values)[0])

    # potong data supaya bar tertutup terakhir (iloc[-2]) adalah bar k
    sub = df.iloc[: k + 2].copy()
    sub.iloc[k, sub.columns.get_loc("Volume")] = 5000  # lonjakan volume di bar k

    ev = evaluate("TEST", sub)
    assert ev is not None
    assert ev.crossed_up
    assert ev.volume_ok
    assert ev.is_buy == ev.rsi_ok


def test_no_signal_without_volume_spike():
    closes = np.concatenate([np.linspace(120, 100, 60), np.linspace(100, 115, 30)])
    df = make_bars(closes)  # volume rata, tidak ada lonjakan
    ev = evaluate("TEST", df)
    assert ev is not None
    assert not ev.volume_ok
    assert not ev.is_buy


def test_not_enough_bars_returns_none():
    df = make_bars(np.linspace(100, 101, 10))
    assert evaluate("TEST", df) is None


def test_empty_dataframe_returns_none():
    assert evaluate("TEST", pd.DataFrame()) is None
