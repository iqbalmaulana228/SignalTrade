"""Entry point: dashboard (FastAPI) + scheduler scan tiap N menit.

Jalankan:  uvicorn main:app --host 127.0.0.1 --port 8000
Jangan pakai --reload dan jangan jalankan dengan banyak worker, karena scheduler
hanya boleh hidup di satu proses.
"""
import hmac
import logging
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

import db
from config import settings
from market import is_market_open, now_wib
from notifier import send_telegram, telegram_configured
from scanner import close_session, run_scan

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
BASE_DIR = Path(__file__).resolve().parent
SYMBOL_RE = re.compile(r"^[A-Z]{3,5}$")
scheduler = BackgroundScheduler(timezone="Asia/Jakarta")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    if settings.scheduler_enabled:
        scheduler.add_job(
            run_scan,
            "interval",
            minutes=settings.scan_interval_minutes,
            id="scan",
            max_instances=1,
            coalesce=True,
            next_run_time=now_wib(),
        )
        # penutupan sesi: setelah bursa tutup, sinyal terbuka ditutup sesuai aturan akhir sesi
        scheduler.add_job(
            close_session,
            "cron",
            day_of_week="mon-fri",
            hour=16,
            minute=1,
            id="close",
            max_instances=1,
            coalesce=True,
        )
        scheduler.start()
        logging.getLogger("bot").info(
            "Scheduler aktif: scan tiap %d menit (di luar jam bursa dilewati)",
            settings.scan_interval_minutes,
        )
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


def require_token(
    x_dashboard_token: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
) -> None:
    if not settings.dashboard_token:
        return  # tanpa token: hanya aman dipakai di localhost
    supplied = x_dashboard_token or token or ""
    if not hmac.compare_digest(supplied, settings.dashboard_token):
        raise HTTPException(status_code=401, detail="Token dashboard salah atau belum diisi")


class WatchlistIn(BaseModel):
    symbol: str = Field(min_length=3, max_length=12)


class WatchlistPatch(BaseModel):
    active: bool


api = APIRouter(prefix="/api", dependencies=[Depends(require_token)])


@api.get("/status")
def status():
    job = scheduler.get_job("scan") if scheduler.running else None
    return {
        "now": now_wib().isoformat(timespec="seconds"),
        "market_open": is_market_open(),
        "scheduler_enabled": settings.scheduler_enabled,
        "scan_interval_minutes": settings.scan_interval_minutes,
        "next_scan": job.next_run_time.isoformat(timespec="seconds") if job and job.next_run_time else None,
        "telegram_configured": telegram_configured(),
        "last_scan": db.last_scan_run(),
    }


@api.get("/watchlist")
def get_watchlist():
    snapshots = db.all_snapshots()
    return [{**item, "snapshot": snapshots.get(item["symbol"])} for item in db.list_watchlist()]


@api.post("/watchlist", status_code=201)
def add_watchlist(body: WatchlistIn):
    symbol = body.symbol.strip().upper().removesuffix(".JK")
    if not SYMBOL_RE.match(symbol):
        raise HTTPException(status_code=400, detail="Kode saham tidak valid, contoh: BBCA")
    db.add_symbol(symbol)
    return {"symbol": symbol}


@api.patch("/watchlist/{symbol}")
def patch_watchlist(symbol: str, body: WatchlistPatch):
    symbol = symbol.upper()
    if not db.set_active(symbol, body.active):
        raise HTTPException(status_code=404, detail="Saham tidak ada di watchlist")
    return {"symbol": symbol, "active": body.active}


@api.delete("/watchlist/{symbol}")
def delete_watchlist(symbol: str):
    db.remove_symbol(symbol.upper())
    return {"ok": True}


@api.get("/signals")
def get_signals(limit: int = Query(50, ge=1, le=500)):
    return db.recent_signals(limit)


@api.post("/scan")
def scan_now(force: bool = False):
    return run_scan(force=force)


@api.post("/telegram/test")
def telegram_test():
    if not telegram_configured():
        raise HTTPException(status_code=400, detail="TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diisi di .env")
    if not send_telegram("Tes koneksi dari Bot Sinyal Saham. Jika pesan ini masuk, konfigurasi Telegram sudah benar."):
        raise HTTPException(status_code=502, detail="Gagal kirim ke Telegram, cek token dan chat ID")
    return {"ok": True}


app = FastAPI(title="Bot Sinyal Saham BEI", lifespan=lifespan)
app.include_router(api)


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(BASE_DIR / "static" / "index.html")
