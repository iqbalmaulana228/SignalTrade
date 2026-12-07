"""Logika scan: ambil data, hitung indikator, simpan, kirim sinyal, dan pantau TP/CL."""
import logging
import threading
from collections.abc import Callable

import pandas as pd

import db
import tracker
from config import settings
from data import fetch_bars
from market import is_market_open, now_wib
from notifier import format_signal, send_telegram
from strategy import evaluate

log = logging.getLogger("scanner")
_lock = threading.Lock()  # cegah dua scan jalan bersamaan (jadwal + tombol dashboard)


def _bar_getter() -> Callable[[str], pd.DataFrame]:
    """Kembalikan fungsi yang mengambil data per saham dan menyimpannya dalam cache,
    supaya satu saham tidak diambil dua kali dalam satu scan."""
    cache: dict[str, pd.DataFrame] = {}

    def get_bars(symbol: str) -> pd.DataFrame:
        if symbol not in cache:
            cache[symbol] = fetch_bars(symbol, settings.bar_interval, settings.lookback_period)
        return cache[symbol]

    return get_bars


def run_scan(force: bool = False) -> dict:
    """Scan semua saham aktif di watchlist dan pantau sinyal yang masih terbuka.

    force=True melewati pengecekan jam bursa (berguna untuk tes).
    """
    if not force and not is_market_open():
        return {"status": "skipped", "reason": "Bursa sedang tutup"}
    if not _lock.acquire(blocking=False):
        return {"status": "skipped", "reason": "Scan lain sedang berjalan"}
    try:
        return _scan()
    finally:
        _lock.release()


def _scan() -> dict:
    started = now_wib()
    symbols = db.active_symbols()
    found = 0
    errors: list[str] = []
    get_bars = _bar_getter()

    for symbol in symbols:
        try:
            df = get_bars(symbol)
            ev = evaluate(symbol, df)
            if ev is None:
                msg = "data kosong atau belum cukup"
                db.upsert_snapshot(symbol, {"symbol": symbol, "error": msg})
                errors.append(f"{symbol}: {msg}")
                continue

            db.upsert_snapshot(symbol, ev.to_dict())

            if ev.is_buy and not db.in_cooldown(symbol, settings.signal_cooldown_minutes):
                signal_id = db.save_signal(ev.to_dict())
                found += 1
                log.info("SINYAL BELI %s @ %.0f", symbol, ev.price)
                if send_telegram(format_signal(ev.to_dict())):
                    db.mark_signal_sent(signal_id)
        except Exception as exc:  # satu saham gagal tidak menghentikan scan lain
            log.exception("Scan %s gagal", symbol)
            errors.append(f"{symbol}: {exc}")

    tracked = _track(get_bars)

    finished = now_wib()
    db.log_scan_run(started, finished, len(symbols), found, errors)
    log.info("Scan selesai: %d saham, %d sinyal baru, %d event TP/CL, %d error",
             len(symbols), found, len(tracked), len(errors))
    return {
        "status": "ok",
        "symbols_scanned": len(symbols),
        "signals_found": found,
        "tracker_events": len(tracked),
        "errors": errors,
    }


def _track(get_bars) -> list[dict]:
    try:
        return tracker.check_open_signals(get_bars, notify=send_telegram)
    except Exception:
        log.exception("Pemantauan sinyal gagal")
        return []


def close_session() -> dict:
    """Dijalankan sekali setelah bursa tutup (16.01 WIB). Menutup sinyal yang masih terbuka
    sesuai aturan akhir sesi, lalu mengirim notifikasinya."""
    events = _track(_bar_getter())
    log.info("Penutupan sesi: %d event", len(events))
    return {"status": "ok", "events": events}
