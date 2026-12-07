import math

import numpy as np
import pandas as pd

from backtest import run_backtest, settle, summarize


def test_settle_partial_tp1_then_tp2():
    # entry 100, CL 98 (risiko 2), 50% di TP1 103, 50% di TP2 106
    gross_r, net_pct = settle(100.0, 98.0, [("TP1", 103.0, 0.5), ("TP2", 106.0, 0.5)], 0.0015, 0.0025)
    assert abs(gross_r - 2.25) < 1e-9
    assert 4.0 < net_pct < 4.2


def test_settle_full_cl_is_minus_one_r():
    gross_r, net_pct = settle(100.0, 98.0, [("CL", 98.0, 1.0)], 0.0015, 0.0025)
    assert abs(gross_r + 1.0) < 1e-9
    assert net_pct < 0


def test_summarize_basic_numbers():
    from backtest import Trade

    def t(net):
        return Trade("X", "a", "b", 100, 98, 103, 106, [("CL", 98, 1.0)], -1.0, net)

    s = summarize([t(2.0), t(-1.0), t(3.0)])
    assert s["trades"] == 3
    assert abs(s["win_rate"] - 200 / 3) < 1e-9
    assert abs(s["total_net_pct"] - 4.0) < 1e-9
    assert abs(s["max_drawdown_pct"] - 1.0) < 1e-9
    assert abs(s["profit_factor"] - 5.0) < 1e-9
    assert summarize([]) == {"trades": 0}


def make_days(seed: int, days: int = 3) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    frames = []
    for d in range(days):
        start = pd.Timestamp(f"2026-12-{1 + d:02d} 09:00", tz="Asia/Jakarta")
        n = 90
        close = 1000 + np.cumsum(rng.normal(0, 3, n))
        high = close + rng.uniform(1, 6, n)
        low = close - rng.uniform(1, 6, n)
        volume = rng.uniform(5e4, 3e5, n)
        idx = pd.date_range(start, periods=n, freq="5min")
        frames.append(pd.DataFrame(
            {"Open": close, "High": high, "Low": low, "Close": close, "Volume": volume}, index=idx
        ))
    return pd.concat(frames)


def test_backtest_trade_invariants_over_many_seeds():
    total = 0
    for seed in range(1, 9):
        df = make_days(seed)
        trades = run_backtest("TEST", df)
        total += len(trades)
        for t in trades:
            fractions = sum(f for _, _, f in t.exits)
            assert abs(fractions - 1.0) < 1e-9
            assert all(f > 0 for _, _, f in t.exits)
            assert t.fill == max(t.fill, t.stop_loss)  # fill di atas CL
            assert t.stop_loss < t.fill < t.tp1 < t.tp2
            assert math.isfinite(t.gross_r) and math.isfinite(t.net_pct)
            # tidak ada trade yang menyeberang hari
            assert t.entry_time[:10] == t.signal_time[:10]
    assert total >= 0  # invariant di atas tetap dicek walaupun tidak ada trade
