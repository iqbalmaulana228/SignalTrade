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
from indodax_v2 import IndodaxApiError, IndodaxClient
from execution_policy import live_trading_blockers
from scanner import close_session, run_scan

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
BASE_DIR = Path(__file__).resolve().parent
SYMBOL_RE = re.compile(r"^[A-Z]{3,5}$")
scheduler = BackgroundScheduler(timezone="Asia/Jakarta")
indodax_last_test: dict | None = None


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



def _require_dashboard_secret_for_trading() -> None:
    if not settings.dashboard_token:
        raise HTTPException(
            status_code=503,
            detail="Atur DASHBOARD_TOKEN sebelum menggunakan endpoint akun trading.",
        )


@api.get("/trading/preflight")
def trading_preflight():
    last = indodax_last_test or {}
    blockers = live_trading_blockers(
        api_key_configured=bool(settings.indodax_api_key),
        secret_configured=bool(settings.indodax_secret_key),
        dashboard_token_configured=bool(settings.dashboard_token),
        exchange_connection_tested=bool(last.get("connected")),
        can_trade=bool(last.get("can_trade")),
        can_withdraw=bool(last.get("can_withdraw")),
        can_withdraw_fiat=bool(last.get("can_withdraw_fiat")),
        max_order_idr=settings.max_order_idr,
        risk_budget_idr=settings.risk_budget_idr,
        max_daily_loss_idr=settings.max_daily_loss_idr,
        max_open_positions=settings.max_open_positions,
        end_to_end_executor_ready=False,
    )
    return {
        "exchange": "Indodax",
        "mode": settings.trading_mode,
        "auto_trade_enabled": False,
        "api_credentials_configured": bool(settings.indodax_api_key and settings.indodax_secret_key),
        "exchange_connection_tested": bool(last.get("connected")),
        "live_execution_ready": False,
        "blockers": blockers,
    }


@api.post("/trading/test-connection")
def trading_test_connection():
    global indodax_last_test
    _require_dashboard_secret_for_trading()
    if not settings.indodax_api_key or not settings.indodax_secret_key:
        raise HTTPException(
            status_code=400,
            detail="Isi INDODAX_API_KEY dan INDODAX_SECRET_KEY pada .env terlebih dahulu.",
        )
    try:
        account = IndodaxClient(
            settings.indodax_api_key,
            settings.indodax_secret_key,
            base_url=settings.indodax_base_url,
        ).get_account()
    except (IndodaxApiError, ValueError):
        indodax_last_test = None
        logging.getLogger("trading").exception("Tes koneksi Indodax gagal")
        raise HTTPException(
            status_code=502,
            detail="Koneksi Indodax gagal. Periksa API key, secret, dan permission.",
        )

    indodax_last_test = {
        "connected": True,
        "can_trade": bool(account.get("canTrade", False)),
        "can_withdraw": bool(account.get("canWithdraw", False)),
        "can_withdraw_fiat": bool(account.get("canWithdrawFiat", False)),
    }
    balances = [
        {
            "asset": str(item.get("asset", "")),
            "free": str(item.get("free", "0")),
            "locked": str(item.get("locked", "0")),
        }
        for item in account.get("balances", [])
        if isinstance(item, dict)
    ]
    return {
        **indodax_last_test,
        "balances": balances,
        "live_execution_ready": False,
        "message": "Koneksi berhasil. Belum ada order yang dibuat dan live execution masih terkunci.",
    }


@api.post("/telegram/test")

def telegram_test():
    if not telegram_configured():
        raise HTTPException(status_code=400, detail="TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diisi di .env")
    if not send_telegram("Tes koneksi dari Bot Sinyal Saham. Jika pesan ini masuk, konfigurasi Telegram sudah benar."):
        raise HTTPException(status_code=502, detail="Gagal kirim ke Telegram, cek token dan chat ID")
    return {"ok": True}


app = FastAPI(title="SignalTrade", lifespan=lifespan)
app.include_router(api)


@app.get("/", include_in_schema=False)
def index():
    return FileResponse(BASE_DIR / "static" / "index.html")
