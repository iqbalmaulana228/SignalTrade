import dataclasses
from datetime import datetime

import pandas as pd
import pytest

import db
import tracker
from exit_rules import process_bar
from market import WIB


@pytest.fixture
def tmp_db(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "settings", dataclasses.replace(db.settings, db_path=str(tmp_path / "track.db"), allowed_pairs=("TRKTST",) + db.settings.allowed_pairs))
    db.init_db()
    yield


def create_signal(symbol="TRKTST") -> int:
    sid = db.save_signal({
        "symbol": symbol,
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
    })
    with db.connect() as conn:
        conn.execute("UPDATE signals SET created_at = ? WHERE id = ?", ("2026-12-07T10:05:30+07:00", sid))
    return sid


def make_bars(rows):
    """rows: daftar (jam, low, high). Bar terakhir dianggap masih berjalan."""
    index = pd.DatetimeIndex([pd.Timestamp(f"2026-12-07 {t}", tz="Asia/Jakarta") for t, _, _ in rows])
    lows = [lo for _, lo, _ in rows]
    highs = [hi for _, _, hi in rows]
    closes = [(lo + hi) / 2 for _, lo, hi in rows]
    return pd.DataFrame(
        {"Open": closes, "High": highs, "Low": lows, "Close": closes, "Volume": [1000.0] * len(rows)},
        index=index,
    )


def test_process_bar_order():
    assert process_bar(98, 103, 106, False, 97, 110) == ["CL"]  # CL dicek dulu
    assert process_bar(98, 103, 106, False, 99, 103.5) == ["TP1"]
    assert process_bar(98, 103, 106, False, 99, 106.5) == ["TP1", "TP2"]
    assert process_bar(98, 103, 106, True, 99, 106.5) == ["TP2"]
    assert process_bar(98, 103, 106, True, 99, 102) == []
    assert process_bar(98, 103, 106, False, 99, 102) == []


def test_tp1_then_tp2_notifies_once_each(tmp_db):
    create_signal()
    df = make_bars([
        ("10:05", 9000, 11000),  # bar sinyal itu sendiri, harus dilewati
        ("10:10", 9900, 10100),
        ("10:15", 9950, 10230),  # menyentuh TP1
        ("10:20", 10100, 10460),  # menyentuh TP2
        ("10:25", 10100, 99999),  # bar yang masih berjalan, harus diabaikan
    ])
    msgs: list[str] = []
    now = datetime(2026, 12, 7, 11, 0, tzinfo=WIB)

    events = tracker.check_open_signals(lambda s: df, notify=msgs.append, now=now)
    assert [e["event"] for e in events] == ["TP1", "TP2"]
    assert "TP1 TERCAPAI" in msgs[0]
    assert "TP2 TERCAPAI" in msgs[1]

    statuses = db.recent_signals(5)
    assert statuses[0]["status"] == "tp2"

    # pemantauan berikutnya tidak boleh mengirim ulang
    msgs.clear()
    assert tracker.check_open_signals(lambda s: df, notify=msgs.append, now=now) == []
    assert msgs == []


def test_cl_after_tp1(tmp_db):
    create_signal()
    df = make_bars([
        ("10:10", 9900, 10230),  # TP1
        ("10:15", 9800, 10100),  # CL setelah TP1
        ("10:20", 9800, 10100),
    ])
    msgs: list[str] = []
    events = tracker.check_open_signals(
        lambda s: df, notify=msgs.append, now=datetime(2026, 12, 7, 11, 0, tzinfo=WIB)
    )
    assert [e["event"] for e in events] == ["TP1", "CL"]
    assert "Level TP1 sebelumnya sudah tersentuh." in msgs[-1]
    assert db.recent_signals(1)[0]["status"] == "cl"


def test_cl_before_tp1(tmp_db):
    create_signal()
    df = make_bars([
        ("10:10", 9840, 10000),  # CL
        ("10:15", 9900, 10000),  # bar berjalan, diabaikan
    ])
    msgs: list[str] = []
    events = tracker.check_open_signals(
        lambda s: df, notify=msgs.append, now=datetime(2026, 12, 7, 11, 0, tzinfo=WIB)
    )
    assert [e["event"] for e in events] == ["CL"]
    row = db.recent_signals(1)[0]
    assert row["status"] == "cl"
    assert row["exit_reason"] == "CL kena"


def test_signal_remains_open_without_tp_or_stop_trigger(tmp_db):
    create_signal()
    msgs: list[str] = []
    events = tracker.check_open_signals(
        lambda s: pd.DataFrame(), notify=msgs.append, now=datetime(2026, 12, 8, 10, 0, tzinfo=WIB)
    )
    assert events == []
    assert msgs == []
    assert db.recent_signals(1)[0]["status"] == "open"


def test_bars_from_later_days_are_tracked(tmp_db):
    create_signal()
    index = pd.DatetimeIndex([pd.Timestamp("2026-12-08 10:10", tz="Asia/Jakarta"),
                              pd.Timestamp("2026-12-08 10:15", tz="Asia/Jakarta")])
    df = pd.DataFrame({"Open": [1.0, 1.0], "High": [99999.0, 99999.0], "Low": [1.0, 1.0],
                       "Close": [1.0, 1.0], "Volume": [1.0, 1.0]}, index=index)
    msgs: list[str] = []
    events = tracker.check_open_signals(
        lambda s: df, notify=msgs.append, now=datetime(2026, 12, 7, 11, 0, tzinfo=WIB)
    )
    assert [event["event"] for event in events] == ["CL"]
    assert db.recent_signals(1)[0]["status"] == "cl"
