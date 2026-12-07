"""Cek jam bursa BEI: Senin-Jumat, sesi 09.00-12.00 dan 13.30-16.00 WIB, di luar libur."""
from datetime import datetime, time
from zoneinfo import ZoneInfo

from config import settings

WIB = ZoneInfo("Asia/Jakarta")
SESSIONS = ((time(9, 0), time(12, 0)), (time(13, 30), time(16, 0)))


def now_wib() -> datetime:
    return datetime.now(WIB)


def is_market_open(now: datetime | None = None) -> bool:
    if now is None:
        now = now_wib()
    now = now.replace(tzinfo=WIB) if now.tzinfo is None else now.astimezone(WIB)

    if now.weekday() >= 5:  # Sabtu dan Minggu
        return False
    if now.strftime("%Y-%m-%d") in settings.extra_holidays:
        return False
    current = now.time()
    return any(start <= current < end for start, end in SESSIONS)
