"""Indikator teknikal, aturan sinyal beli, dan rencana trading (range beli, CL, TP).

Sinyal dihitung dari bar yang SUDAH SELESAI, bukan bar terakhir yang masih berjalan,
supaya sinyal tidak berkedip-kedip di tengah periode 5 menit.

Aturan sinyal beli (semua harus terpenuhi di bar tertutup):
  1. EMA cepat (9) memotong ke atas EMA lambat (21)  -> golden cross
  2. RSI(14) berada di rentang rsi_min..rsi_max       -> belum overbought
  3. Volume bar >= volume_multiplier x rata-rata 20 bar sebelumnya
  4. Rencana valid: CL < range beli < TP1 < TP2 setelah dibulatkan ke tick BEI

Rencana (berbasis ATR, lalu dibulatkan ke tick size BEI):
  Range beli = harga sinyal - 0,3 ATR  s.d.  harga sinyal + 0,2 ATR
  CL         = harga sinyal - 1,5 ATR
  TP1        = harga sinyal + 1,5 x risiko   (risiko = harga sinyal - CL)
  TP2        = harga sinyal + 3 x risiko
"""
from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

from config import settings


def rsi(close: pd.Series, period: int) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1 / period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1 / period, adjust=False).mean()
    rs = avg_gain / avg_loss  # avg_loss 0 -> inf -> RSI 100
    return 100 - (100 / (1 + rs))


def atr(df: pd.DataFrame, period: int) -> pd.Series:
    """Average True Range (Wilder)."""
    prev_close = df["Close"].shift(1)
    true_range = pd.concat(
        [
            df["High"] - df["Low"],
            (df["High"] - prev_close).abs(),
            (df["Low"] - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)
    return true_range.ewm(alpha=1 / period, adjust=False).mean()


def add_indicators(df: pd.DataFrame) -> pd.DataFrame:
    """Semua indikator bersifat kausal: nilai di bar ke-i hanya memakai data sampai bar i."""
    out = df.copy()
    out["ema_fast"] = out["Close"].ewm(span=settings.ema_fast, adjust=False).mean()
    out["ema_slow"] = out["Close"].ewm(span=settings.ema_slow, adjust=False).mean()
    out["rsi"] = rsi(out["Close"], settings.rsi_period)
    out["atr"] = atr(out, settings.atr_period)
    # rata-rata volume 20 bar SEBELUM bar ini (shift agar bar sendiri tidak ikut)
    avg_volume = out["Volume"].rolling(settings.volume_lookback).mean().shift(1)
    out["volume_ratio"] = out["Volume"] / avg_volume
    return out


MIN_BARS = max(settings.ema_slow, settings.rsi_period, settings.volume_lookback, settings.atr_period) + 5


# ---------- tick size BEI ----------

def idx_tick(price: float) -> int:
    """Fraksi harga (tick size) saham BEI."""
    if price < 200:
        return 1
    if price < 500:
        return 2
    if price < 2000:
        return 5
    if price < 5000:
        return 10
    return 25


def snap_to_tick(price: float) -> float:
    tick = idx_tick(price)
    return float(round(price / tick) * tick)


# ---------- rencana trading ----------

def build_plan(close: float, atr_value: float) -> dict | None:
    """Range beli, CL, TP1, dan TP2 untuk harga sinyal tertentu.

    Mengembalikan None jika ATR tidak valid atau level hasil pembulatan
    tidak berurutan (misalnya ATR terlalu kecil dibanding tick size).
    """
    if not (np.isfinite(close) and np.isfinite(atr_value)) or atr_value <= 0:
        return None

    entry_low = snap_to_tick(close - settings.entry_below_atr * atr_value)
    entry_high = snap_to_tick(close + settings.entry_above_atr * atr_value)
    stop = snap_to_tick(close - settings.stop_atr_mult * atr_value)
    risk = close - stop
    tp1 = snap_to_tick(close + settings.tp1_rr * risk)
    tp2 = snap_to_tick(close + settings.tp2_rr * risk)

    if risk <= 0 or not (stop < entry_low <= entry_high < tp1 < tp2):
        return None
    return {
        "entry_low": entry_low,
        "entry_high": entry_high,
        "stop_loss": stop,
        "tp1": tp1,
        "tp2": tp2,
    }


@dataclass
class Evaluation:
    symbol: str
    bar_time: str
    price: float
    rsi: float
    ema_fast: float
    ema_slow: float
    volume_ratio: float
    atr: float
    crossed_up: bool
    rsi_ok: bool
    volume_ok: bool
    entry_low: float | None = None
    entry_high: float | None = None
    stop_loss: float | None = None
    tp1: float | None = None
    tp2: float | None = None
    plan_ok: bool = False

    @property
    def is_buy(self) -> bool:
        return self.crossed_up and self.rsi_ok and self.volume_ok and self.plan_ok

    def reasons(self) -> list[str]:
        items = []
        if self.crossed_up:
            items.append(f"EMA{settings.ema_fast} memotong ke atas EMA{settings.ema_slow}")
        items.append(f"RSI {self.rsi:.1f} (rentang {settings.rsi_min:.0f}-{settings.rsi_max:.0f})")
        items.append(f"volume {self.volume_ratio:.1f}x rata-rata")
        return items

    def to_dict(self) -> dict:
        return {**asdict(self), "reasons": self.reasons(), "is_buy": self.is_buy}


def evaluate_at(symbol: str, ind: pd.DataFrame, pos: int) -> Evaluation | None:
    """Nilai bar ke-pos sebagai bar tertutup. `ind` adalah hasil add_indicators.

    Karena indikator kausal, fungsi ini aman dipakai untuk backtest tanpa look-ahead.
    """
    if pos < 1 or pos >= len(ind):
        return None

    cur = ind.iloc[pos]
    prev = ind.iloc[pos - 1]

    needed_now = ["ema_fast", "ema_slow", "rsi", "volume_ratio", "atr", "Close"]
    if cur[needed_now].isna().any() or prev[["ema_fast", "ema_slow"]].isna().any():
        return None

    price = float(cur["Close"])
    atr_value = float(cur["atr"])
    plan = build_plan(price, atr_value)
    crossed = bool(prev["ema_fast"] <= prev["ema_slow"] and cur["ema_fast"] > cur["ema_slow"])

    return Evaluation(
        symbol=symbol,
        bar_time=ind.index[pos].isoformat(timespec="minutes"),
        price=price,
        rsi=float(cur["rsi"]),
        ema_fast=float(cur["ema_fast"]),
        ema_slow=float(cur["ema_slow"]),
        volume_ratio=float(cur["volume_ratio"]),
        atr=atr_value,
        crossed_up=crossed,
        rsi_ok=bool(settings.rsi_min <= cur["rsi"] <= settings.rsi_max),
        volume_ok=bool(cur["volume_ratio"] >= settings.volume_multiplier),
        entry_low=plan["entry_low"] if plan else None,
        entry_high=plan["entry_high"] if plan else None,
        stop_loss=plan["stop_loss"] if plan else None,
        tp1=plan["tp1"] if plan else None,
        tp2=plan["tp2"] if plan else None,
        plan_ok=plan is not None,
    )


def evaluate(symbol: str, df: pd.DataFrame) -> Evaluation | None:
    """Hitung indikator dan nilai bar tertutup terakhir. None jika data belum cukup."""
    if df is None or len(df) < MIN_BARS :
        return None
    ind = add_indicators(df)
    return evaluate_at(symbol, ind, len(ind) - 2)  # iloc[-2] = bar tertutup terakhir
