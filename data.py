"""Market data OHLCV dari public Indodax TradingView History API."""
from __future__ import annotations

import re
import time

import pandas as pd
import requests

BASE_URL = "https://indodax.com"
OHLCV = ["Open", "High", "Low", "Close", "Volume"]
INTERVALS = {
    "1m": ("1", None),
    "5m": ("1", "5min"),
    "15m": ("15", None),
    "30m": ("30", None),
    "1h": ("60", None),
    "4h": ("240", None),
    "1d": ("1D", None),
}
PERIOD_UNITS = {"m": 60, "h": 3600, "d": 86400, "w": 604800}


def normalize_pair(symbol: str) -> str:
    pair = re.sub(r"[/_\-\s]", "", str(symbol)).upper()
    if not re.fullmatch(r"[A-Z0-9]{5,20}", pair):
        raise ValueError("Pair Indodax tidak valid.")
    return pair


def _period_seconds(period: str) -> int:
    match = re.fullmatch(r"(\d+)([mhdw])", str(period).lower().strip())
    if not match:
        raise ValueError("LOOKBACK_PERIOD harus memakai format seperti 5d, 12h, atau 2w.")
    amount, unit = match.groups()
    seconds = int(amount) * PERIOD_UNITS[unit]
    if seconds <= 0 or seconds > 90 * 86400:
        raise ValueError("Rentang market data harus berada di antara 1 detik dan 90 hari.")
    return seconds


def _history_rows(payload) -> list[dict]:
    if isinstance(payload, list):
        return payload
    if isinstance(payload, dict) and isinstance(payload.get("t"), list):
        return [
            {
                "Time": payload["t"][i],
                "Open": payload["o"][i],
                "High": payload["h"][i],
                "Low": payload["l"][i],
                "Close": payload["c"][i],
                "Volume": payload.get("v", [0] * len(payload["t"]))[i],
            }
            for i in range(len(payload["t"]))
        ]
    if isinstance(payload, dict) and payload.get("s") in {"no_data", "error"}:
        return []
    raise ValueError("Format respons candle Indodax tidak dikenali.")


def fetch_bars(
    symbol: str,
    interval: str,
    period: str,
    *,
    since: str | None = None,
    session: requests.Session | None = None,
) -> pd.DataFrame:
    """Ambil OHLCV dan resample 1m menjadi 5m bila timeframe 5m dipakai."""
    try:
        timeframe, resample_rule = INTERVALS[interval.lower()]
    except KeyError as exc:
        raise ValueError(f"Timeframe tidak didukung: {interval}") from exc

    pair = normalize_pair(symbol)
    end = int(time.time())
    if since:
        start = int(pd.Timestamp(since).timestamp())
    else:
        start = end - _period_seconds(period)
    if start >= end:
        return pd.DataFrame(columns=OHLCV)

    client = session or requests
    try:
        response = client.get(
            f"{BASE_URL}/tradingview/history_v2",
            params={"from": start, "to": end, "tf": timeframe, "symbol": pair},
            timeout=15,
        )
        response.raise_for_status()
        payload = response.json()
    except requests.RequestException as exc:
        raise RuntimeError("Gagal mengambil market data dari Indodax.") from exc
    except ValueError as exc:
        raise RuntimeError("Respons market data Indodax bukan JSON yang valid.") from exc

    rows = _history_rows(payload)
    if not rows:
        return pd.DataFrame(columns=OHLCV)

    frame = pd.DataFrame(rows)
    required = {"Time", *OHLCV}
    if not required.issubset(frame.columns):
        raise ValueError("Kolom candle Indodax tidak lengkap.")

    for column in OHLCV:
        frame[column] = pd.to_numeric(frame[column], errors="coerce")
    timestamps = pd.to_numeric(frame["Time"], errors="coerce")
    unit = "ms" if timestamps.dropna().median() > 10_000_000_000 else "s"
    frame.index = pd.to_datetime(timestamps, unit=unit, utc=True, errors="coerce")
    frame = frame[OHLCV].dropna(subset=["Open", "High", "Low", "Close"])
    frame = frame[~frame.index.isna()].sort_index()
    frame = frame[~frame.index.duplicated(keep="last")]
    frame.index = frame.index.tz_convert("Asia/Jakarta")
    if frame.empty or not resample_rule:
        return frame

    return (
        frame.resample(resample_rule, label="left", closed="left")
        .agg({
            "Open": "first",
            "High": "max",
            "Low": "min",
            "Close": "last",
            "Volume": "sum",
        })
        .dropna(subset=["Open", "High", "Low", "Close"])
    )
