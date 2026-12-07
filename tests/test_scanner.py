import numpy as np
import pandas as pd

import db
import scanner
from notifier import format_idr, format_signal


def golden_cross_df():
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
    return sub


def test_scan_sends_signal_once_then_cooldown(monkeypatch):
    db.init_db()
    symbol = "SCTST"
    db.add_symbol(symbol)
    df = golden_cross_df()

    sent = []
    monkeypatch.setattr(scanner, "fetch_bars", lambda *a, **k: df)
    monkeypatch.setattr(scanner, "send_telegram", lambda text: sent.append(text) or True)

    first = scanner.run_scan(force=True)
    assert first["status"] == "ok"
    assert [m for m in sent if f"SINYAL BUY: {symbol}" in m]

    sent.clear()
    scanner.run_scan(force=True)  # masih dalam cooldown, tidak boleh kirim lagi
    assert not [m for m in sent if f"SINYAL BUY: {symbol}" in m]

    snap = db.all_snapshots()[symbol]
    assert snap["is_buy"] is True

    db.remove_symbol(symbol)


def test_scanner_uses_crypto_pair_counts(monkeypatch):
    monkeypatch.setattr(scanner, "_scan", lambda: {"status": "ok", "pairs_scanned": 2})
    result = scanner.run_scan(force=False)
    assert result == {"status": "ok", "pairs_scanned": 2}


def test_fetch_error_does_not_stop_scan(monkeypatch):
    db.init_db()
    db.add_symbol("ERRTST")

    def flaky(symbol, *a, **k):
        if symbol == "ERRTST":
            raise RuntimeError("koneksi putus")
        return pd.DataFrame()

    monkeypatch.setattr(scanner, "fetch_bars", flaky)
    monkeypatch.setattr(scanner, "send_telegram", lambda text: True)
    result = scanner.run_scan(force=True)
    assert result["status"] == "ok"
    assert any("ERRTST" in e for e in result["errors"])
    db.remove_symbol("ERRTST")


def test_format_helpers():
    assert format_idr(9875) == "Rp 9.875"
    assert format_idr(1.25) == "Rp 1,25"
    assert format_idr(0.00000012) == "Rp 0,00000012"
    text = format_signal(
        {
            "symbol": "BTCIDR",
            "price": 9875,
            "bar_time": "2026-12-07T10:05+07:00",
            "reasons": ["EMA9 memotong ke atas EMA21"],
        }
    )
    assert "SINYAL BUY: BTC/IDR" in text
    assert "(bar 2026-12-07 10:05 WIB)" in text
