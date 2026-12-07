"""Pantau level TP1, TP2, dan stop loss pada candle Indodax yang sudah tertutup."""
import logging
from datetime import datetime

import pandas as pd

import db
from exit_rules import process_bar
from market import now_wib
from notifier import format_idr, send_telegram

log = logging.getLogger("tracker")


def _hm(ts) -> str:
    return pd.Timestamp(ts).strftime("%Y-%m-%d %H:%M")


def check_open_signals(get_bars, notify=send_telegram, now: datetime | None = None) -> list[dict]:
    """Periksa candle setelah waktu sinyal tanpa batasan pergantian hari atau sesi."""
    _ = now or now_wib()
    events: list[dict] = []
    for sig in db.open_tracked_signals():
        try:
            events += _check_one(sig, get_bars(sig["symbol"]), notify)
        except Exception:
            log.exception("Gagal memantau sinyal %s", sig["symbol"])
    return events


def _check_one(sig: dict, df: pd.DataFrame, notify) -> list[dict]:
    symbol = sig["symbol"]
    stop, tp1, tp2 = sig["stop_loss"], sig["tp1"], sig["tp2"]
    signal_bar = pd.Timestamp(sig["bar_time"])
    tp1_hit = sig["tp1_hit"]
    events: list[dict] = []

    if df is None or len(df) <= 1:
        return events

    closed = df.iloc[:-1]
    later = closed[closed.index > signal_bar]
    for ts, bar in later.iterrows():
        transitions = process_bar(
            stop, tp1, tp2, tp1_hit, float(bar["Low"]), float(bar["High"])
        )
        for event in transitions:
            if event == "TP1":
                tp1_hit = True
                db.set_signal_status(sig["id"], "tp1", tp1_hit=True)
                notify(_msg_tp1(sig, ts))
                events.append({"symbol": symbol, "event": "TP1"})
            elif event == "TP2":
                db.set_signal_status(
                    sig["id"], "tp2", tp1_hit=tp1_hit,
                    closed_at=ts.isoformat(timespec="minutes"), exit_reason="TP2 tercapai",
                )
                notify(_msg_tp2(sig, ts))
                events.append({"symbol": symbol, "event": "TP2"})
                return events
            elif event == "CL":
                reason = "CL kena setelah TP1" if tp1_hit else "CL kena"
                db.set_signal_status(
                    sig["id"], "cl", tp1_hit=tp1_hit,
                    closed_at=ts.isoformat(timespec="minutes"), exit_reason=reason,
                )
                notify(_msg_cl(sig, ts, tp1_hit))
                events.append({"symbol": symbol, "event": "CL"})
                return events
    return events


def _msg_tp1(sig: dict, ts) -> str:
    return (
        f"TP1 TERCAPAI: {sig['symbol']}\n"
        f"Harga menyentuh {format_idr(sig['tp1'])} pada candle {_hm(ts)} WIB.\n"
        f"Rencana sinyal: realisasi 50% posisi.\n"
        f"Sisa dipantau menuju TP2 {format_idr(sig['tp2'])} atau CL {format_idr(sig['stop_loss'])}."
    )


def _msg_tp2(sig: dict, ts) -> str:
    return (
        f"TP2 TERCAPAI: {sig['symbol']}\n"
        f"Harga menyentuh {format_idr(sig['tp2'])} pada candle {_hm(ts)} WIB.\n"
        "Sinyal ditutup. Ini notifikasi level, bukan order jual otomatis."
    )


def _msg_cl(sig: dict, ts, tp1_hit: bool) -> str:
    lines = [
        f"STOP LOSS TERSENTUH: {sig['symbol']}",
        f"Harga menyentuh CL {format_idr(sig['stop_loss'])} pada candle {_hm(ts)} WIB.",
    ]
    if tp1_hit:
        lines.append("Level TP1 sebelumnya sudah tersentuh.")
    lines.append("Sinyal ditutup. Ini notifikasi level, bukan order jual otomatis.")
    return "\n".join(lines)
