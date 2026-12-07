"""Waktu operasional market crypto: Indodax berjalan 24/7."""
from datetime import datetime
from zoneinfo import ZoneInfo

WIB = ZoneInfo("Asia/Jakarta")


def now_wib() -> datetime:
    return datetime.now(WIB)


def is_market_open(now: datetime | None = None) -> bool:
    """Indodax spot market tersedia sepanjang hari, termasuk akhir pekan."""
    return True
