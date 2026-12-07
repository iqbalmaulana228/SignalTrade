"""Pantau sinyal yang masih terbuka dan kirim notifikasi saat TP1, TP2, atau CL tercapai.

Aturan pemantauan:
- Hanya bar yang sudah tertutup dan terjadi SETELAH bar sinyal di hari yang sama yang dicek.
  Bar yang masih berjalan dan bar sinyal itu sendiri dilewati.
- Sinyal berakhir otomatis di akhir sesi bursa (16.00 WIB) di hari sinyal dibuat.
- Setiap event hanya dikirim sekali, karena statusnya disimpan di database.
"""
import logging
from datetime import datetime

import pandas as pd

import db
from exit_rules import process_bar
from market import SESSIONS, now_wib
from notifier import format_idr, send_telegram

log = logging.getLogger("tracker")
SESSION_END = SESSIONS[-1][1]


def _session_end(created: datetime) -> datetime:
    return created.replace(hour=SESSION_END.hour, minute=SESSION_END.minute, second=0, microsecond=0)


def _hm(ts) -> str:
    return pd.Timestamp(ts).strftime("%H:%M")


def check_open_signals(get_bars, notify=send_telegram, now: datetime | None = None) -> list[dict]:
    """Cek semua sinyal terbuka. get_bars(symbol) harus mengembalikan DataFrame OHLC."""
    now = now or now_wib()
    events: list[dict] = []
    for sig in db.open_tracked_signals():
        try:
            events += _check_one(sig, get_bars(sig["symbol"]), notify, now)
        except Exception:  # satu sinyal gagal tidak menghentikan pemantauan lain
            log.exception("Gagal memantau sinyal %s", sig["symbol"])
    return events


def _check_one(sig: dict, df: pd.DataFrame, notify, now: datetime) -> list[dict]:
    symbol = sig["symbol"]
    stop, tp1, tp2 = sig["stop_loss"], sig["tp1"], sig["tp2"]
    created = datetime.fromisoformat(sig["created_at"])
    signal_bar = pd.Timestamp(sig["bar_time"])
    tp1_hit = sig["tp1_hit"]
    events: list[dict] = []

    if df is not None and len(df) > 1:
        closed = df.iloc[:-1]  # bar terakhir masih berjalan, lewati
        later = closed[(closed.index > signal_bar) & (closed.index.date == signal_bar.date())]

        for ts, bar in later.iterrows():
            for ev in process_bar(stop, tp1, tp2, tp1_hit, float(bar["Low"]), float(bar["High"])):
                if ev == "TP1":
                    tp1_hit = True
                    db.set_signal_status(sig["id"], "tp1", tp1_hit=True)
                    notify(_msg_tp1(sig, ts))
                    events.append({"symbol": symbol, "event": "TP1"})

                elif ev == "TP2":
                    db.set_signal_status(
                        sig["id"], "tp2", tp1_hit=tp1_hit,
                        closed_at=ts.isoformat(timespec="minutes"), exit_reason="TP2 tercapai",
                    )
                    notify(_msg_tp2(sig, ts))
                    events.append({"symbol": symbol, "event": "TP2"})
                    return events

                elif ev == "CL":
                    reason = "CL kena setelah TP1" if tp1_hit else "CL kena"
                    db.set_signal_status(
                        sig["id"], "cl", tp1_hit=tp1_hit,
                        closed_at=ts.isoformat(timespec="minutes"), exit_reason=reason,
                    )
                    notify(_msg_cl(sig, ts, tp1_hit))
                    events.append({"symbol": symbol, "event": "CL"})
                    return events

    if now >= _session_end(created):
        db.set_signal_status(
            sig["id"], "expired", tp1_hit=tp1_hit,
            closed_at=now.isoformat(timespec="minutes"), exit_reason="akhir sesi",
        )
        notify(_msg_expired(sig, tp1_hit))
        events.append({"symbol": symbol, "event": "EXPIRED"})
    return events


def _msg_tp1(sig: dict, ts) -> str:
    return (
        f"TP1 TERCAPAI: {sig['symbol']}\n"
        f"Harga menyentuh {format_idr(sig['tp1'])} pada bar {_hm(ts)} WIB.\n"
        f"Rencana: jual 50% posisi.\n"
        f"Sisa 50% dipantau menuju TP2 {format_idr(sig['tp2'])} atau CL {format_idr(sig['stop_loss'])}."
    )


def _msg_tp2(sig: dict, ts) -> str:
    return (
        f"TP2 TERCAPAI: {sig['symbol']}\n"
        f"Harga menyentuh {format_idr(sig['tp2'])} pada bar {_hm(ts)} WIB.\n"
        f"Sinyal ditutup. Jual sisa posisi sesuai rencana."
    )


def _msg_cl(sig: dict, ts, tp1_hit: bool) -> str:
    lines = [
        f"CL KENA: {sig['symbol']}",
        f"Harga menyentuh CL {format_idr(sig['stop_loss'])} pada bar {_hm(ts)} WIB.",
    ]
    if tp1_hit:
        lines.append("Posisi 50% sudah terjual di TP1, sisanya keluar di CL.")
    lines.append("Sinyal ditutup. Cut loss sesuai rencana.")
    return "\n".join(lines)


def _msg_expired(sig: dict, tp1_hit: bool) -> str:
    lines = [
        f"{sig['symbol']}: sinyal ditutup otomatis di akhir sesi (16.00 WIB) tanpa TP2 atau CL.",
    ]
    if tp1_hit:
        lines.append("TP1 sudah tercapai sebelumnya.")
    lines.append("Bot berhenti memantau sinyal ini. Jika masih memegang saham, pantau manual.")
    return "\n".join(lines)
