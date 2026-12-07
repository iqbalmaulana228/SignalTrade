import dataclasses
import sqlite3

import numpy as np
import pandas as pd

import db
from notifier import format_signal
from strategy import build_plan, evaluate, normalize_price


def test_price_normalization_preserves_crypto_precision():
    assert normalize_price(0.0000123456789) == 0.00001235
    assert normalize_price(9970.123456789) == 9970.12345679


def test_plan_matches_documented_example():
    # contoh di README: harga 10.000, ATR 100
    plan = build_plan(10000.0, 100.0)
    assert plan == {
        "entry_low": 9970.0,
        "entry_high": 10020.0,
        "stop_loss": 9850.0,
        "tp1": 10225.0,
        "tp2": 10450.0,
    }


def test_plan_levels_are_ordered_without_equity_tick_rules():
    for close, atr in [(150, 3), (450, 8), (1800, 25), (7200, 140)]:
        plan = build_plan(float(close), float(atr))
        assert plan is not None
        assert plan["stop_loss"] < plan["entry_low"] <= plan["entry_high"] < plan["tp1"] < plan["tp2"]
        assert all(round(value, 8) == value for value in plan.values())


def test_plan_rejected_when_atr_invalid_or_too_small_for_precision():
    assert build_plan(10000.0, 0.0) is None
    assert build_plan(10000.0, float("nan")) is None
    assert build_plan(0.000000001, 0.0000000001) is None


def test_evaluate_attaches_plan_on_golden_cross():
    closes = np.concatenate([np.linspace(120, 100, 60), np.linspace(100, 115, 30)])
    n = len(closes)
    idx = pd.date_range("2026-12-07 09:00", periods=n, freq="5min", tz="Asia/Jakarta")
    df = pd.DataFrame(
        {"Open": closes, "High": closes, "Low": closes, "Close": closes, "Volume": np.full(n, 1000.0)},
        index=idx,
    )
    from strategy import add_indicators

    ind = add_indicators(df)
    cross = (ind["ema_fast"].shift(1) <= ind["ema_slow"].shift(1)) & (ind["ema_fast"] > ind["ema_slow"])
    k = int(np.flatnonzero(cross.values)[0])
    sub = df.iloc[: k + 2].copy()
    sub.iloc[k, sub.columns.get_loc("Volume")] = 5000

    ev = evaluate("TEST", sub)
    assert ev is not None
    assert ev.plan_ok
    assert ev.entry_low is not None
    assert ev.stop_loss < ev.entry_low <= ev.entry_high < ev.tp1 < ev.tp2
    assert ev.atr > 0


def test_signal_message_contains_levels():
    text = format_signal(
        {
            "symbol": "BTCIDR",
            "price": 10000.0,
            "bar_time": "2026-12-07T10:05+07:00",
            "entry_low": 9970.0,
            "entry_high": 10020.0,
            "stop_loss": 9850.0,
            "tp1": 10225.0,
            "tp2": 10450.0,
            "reasons": ["EMA9 memotong ke atas EMA21"],
        }
    )
    assert "SINYAL BUY: BTC/IDR" in text
    assert "Range beli : Rp 9.970 - Rp 10.020" in text
    assert "TP1" in text and "TP2" in text and "CL" in text
    assert "R/R 1:1,5" in text
    assert "R/R 1:3,0" in text
    assert "Rp 9.850" in text


def test_signal_with_plan_is_stored_and_read_back():
    db.init_db()
    signal = {
        "symbol": "PLANTST",
        "bar_time": "2026-12-07T10:05+07:00",
        "price": 10000.0,
        "rsi": 55.0,
        "volume_ratio": 2.0,
        "ema_fast": 1.0,
        "ema_slow": 0.9,
        "atr": 100.0,
        "entry_low": 9975.0,
        "entry_high": 10025.0,
        "stop_loss": 9850.0,
        "tp1": 10225.0,
        "tp2": 10450.0,
        "reasons": ["tes"],
    }
    db.save_signal(signal)
    row = next(s for s in db.recent_signals(20) if s["symbol"] == "PLANTST")
    assert row["tp1"] == 10225.0
    assert row["stop_loss"] == 9850.0
    assert row["entry_low"] == 9975.0


def test_old_database_gets_plan_columns(tmp_path, monkeypatch):
    old_path = tmp_path / "old.db"
    conn = sqlite3.connect(old_path)
    conn.executescript(
        """CREATE TABLE signals (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            symbol TEXT NOT NULL,
            created_at TEXT NOT NULL,
            bar_time TEXT NOT NULL,
            price REAL NOT NULL,
            rsi REAL,
            volume_ratio REAL,
            ema_fast REAL,
            ema_slow REAL,
            reasons TEXT,
            sent INTEGER NOT NULL DEFAULT 0
        );"""
    )
    conn.commit()
    conn.close()

    monkeypatch.setattr(db, "settings", dataclasses.replace(db.settings, db_path=str(old_path)))
    db.init_db()
    with db.connect() as c:
        cols = {r["name"] for r in c.execute("PRAGMA table_info(signals)")}
    assert {"entry_low", "entry_high", "stop_loss", "tp1", "tp2", "atr"} <= cols
