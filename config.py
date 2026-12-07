"""Konfigurasi bot. Semua nilai bisa diatur lewat file .env."""
import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent


def _env(name: str, default: str = "") -> str:
    """Ambil env var; nilai kosong dianggap tidak diisi."""
    value = os.getenv(name)
    if value is None or value.strip() == "":
        return default
    return value.strip()


def _env_bool(name: str, default: bool) -> bool:
    return _env(name, "true" if default else "false").lower() in ("1", "true", "yes", "on")


def _env_list(name: str, default: str) -> tuple[str, ...]:
    return tuple(s.strip().upper() for s in _env(name, default).split(",") if s.strip())


@dataclass(frozen=True)
class Settings:
    # Telegram
    telegram_bot_token: str = _env("TELEGRAM_BOT_TOKEN")
    telegram_chat_id: str = _env("TELEGRAM_CHAT_ID")

    # Penyimpanan SQLite
    db_path: str = _env("DB_PATH", str(BASE_DIR / "bot.db"))

    # Jadwal scan
    scheduler_enabled: bool = _env_bool("SCHEDULER_ENABLED", True)
    scan_interval_minutes: int = int(_env("SCAN_INTERVAL_MINUTES", "5"))
    bar_interval: str = _env("BAR_INTERVAL", "5m")
    lookback_period: str = _env("LOOKBACK_PERIOD", "5d")
    signal_cooldown_minutes: int = int(_env("SIGNAL_COOLDOWN_MINUTES", "60"))

    # Watchlist awal (hanya dipakai saat tabel watchlist masih kosong)
    default_watchlist: tuple[str, ...] = _env_list(
        "DEFAULT_WATCHLIST", "BBCA,BBRI,BMRI,TLKM,ASII,ANTM,ADRO"
    )

    # Dashboard: kosongkan jika hanya dipakai di localhost
    dashboard_token: str = _env("DASHBOARD_TOKEN")

    # Libur bursa tambahan, format YYYY-MM-DD dipisah koma
    extra_holidays: tuple[str, ...] = tuple(
        s.strip() for s in _env("EXTRA_HOLIDAYS").split(",") if s.strip()
    )

    # Parameter strategi
    ema_fast: int = 9
    ema_slow: int = 21
    rsi_period: int = 14
    rsi_min: float = 40.0
    rsi_max: float = 70.0
    volume_lookback: int = 20
    volume_multiplier: float = 1.5

    # Rencana trading (range beli, CL, TP), semuanya berbasis ATR
    atr_period: int = 14
    entry_below_atr: float = 0.3  # batas bawah range beli = harga sinyal - 0,3 ATR
    entry_above_atr: float = 0.2  # batas atas range beli  = harga sinyal + 0,2 ATR
    stop_atr_mult: float = 1.5    # CL = harga sinyal - 1,5 ATR
    tp1_rr: float = 1.5           # TP1 = harga sinyal + 1,5 x risiko
    tp2_rr: float = 3.0           # TP2 = harga sinyal + 3 x risiko (risiko = harga - CL)


settings = Settings()
