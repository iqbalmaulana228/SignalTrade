from datetime import datetime

import db
from market import WIB, is_market_open


def test_market_hours():
    assert is_market_open(datetime(2026, 12, 7, 10, 0, tzinfo=WIB))      # Senin, sesi 1
    assert not is_market_open(datetime(2026, 12, 7, 12, 30, tzinfo=WIB)) # jeda siang
    assert is_market_open(datetime(2026, 12, 7, 13, 30, tzinfo=WIB))     # sesi 2 mulai
    assert not is_market_open(datetime(2026, 12, 7, 16, 0, tzinfo=WIB))  # tutup
    assert not is_market_open(datetime(2026, 12, 7, 8, 59, tzinfo=WIB))  # belum buka
    assert not is_market_open(datetime(2026, 12, 5, 10, 0, tzinfo=WIB))  # Sabtu


def test_watchlist_crud():
    db.init_db()
    db.add_symbol("ZZZZ")
    assert "ZZZZ" in db.active_symbols()

    assert db.set_active("ZZZZ", False)
    assert "ZZZZ" not in db.active_symbols()

    db.remove_symbol("ZZZZ")
    assert not db.set_active("ZZZZ", True)


def test_cooldown_blocks_repeat_signal():
    db.init_db()
    signal = {
        "symbol": "CDTEST",
        "bar_time": "2026-12-07T10:05+07:00",
        "price": 1000.0,
        "rsi": 55.0,
        "volume_ratio": 2.0,
        "ema_fast": 1.0,
        "ema_slow": 0.9,
        "reasons": ["tes"],
    }
    assert not db.in_cooldow("CDTEST", 60)
    signal_id = db.save_signal(signal)
    assert signal_id > 0
    assert db.in_cooldown("CDTEST", 60)
    assert not db.in_cooldow("CDTEST", 0)
