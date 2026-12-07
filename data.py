"""Ambil data harga intraday saham BEI dari Yahoo Finance (kode saham berakhiran .JK).

Catatan: data Yahoo untuk BEI tidak real-time dan kadang bolong.
Untuk data real-time, perlu vendor data berlisensi.
"""
import pandas as pd
import yfinance as yf

OHLCV = ["Open", "High", "Low", "Close", "Volume"]


def yahoo_ticker(symbol: str) -> str:
    s = symbol.strip().upper()
    return s if s.endswith(".JK") else f"{s}.JK"


def fetch_bars(symbol: str, interval: str, period: str) -> pd.DataFrame:
    hist = yf.Ticker(yahoo_ticker(symbol)).history(
        period=period, interval=interval, auto_adjust=False
    )
    if hist is None or hist.empty:
        return pd.DataFrame(columns=OHLCV)
    return hist[OHLCV].dropna(subset=["Close"])
