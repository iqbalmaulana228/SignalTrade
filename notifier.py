"""Kirim sinyal ke Telegram lewat Bot API."""
import logging

import requests

from config import settings

log = logging.getLogger(__name__)


def telegram_configured() -> bool:
    return bool(settings.telegram_bot_token and settings.telegram_chat_id)


def send_telegram(text: str) -> bool:
    if not telegram_configured():
        log.warning("Telegram belum dikonfigurasi (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).")
        return False
    url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage"
    try:
        resp = requests.post(
            url,
            json={"chat_id": settings.telegram_chat_id, "text": text},
            timeout=10,
        )
    except requests.RequestException as exc:
        log.error("Gagal menghubungi Telegram: %s", type(exc).__name__)
        return False
    if not resp.ok:
        # jangan log isi URL karena memuat token
        log.error("Telegram menolak pesan: HTTP %s", resp.status_code)
        return False
    return True


def format_idr(value: float) -> str:
    amount = float(value)
    if abs(amount) >= 1:
        rendered = f"{amount:,.0f}"
    else:
        rendered = f"{amount:.8f}".rstrip("0").rstrip(".")
    return "Rp " + rendered.replace(",", "X").replace(".", ",").replace("X", ".")


def _pair_label(symbol: str) -> str:
    value = str(symbol).upper()
    return f"{value[:-3]}/IDR" if value.endswith("IDR") else value


def _num(value: float, digits: int = 1) -> str:
    return f"{value:.{digits}f}".replace(".", ",")


def _signed_pct(value: float) -> str:
    return f"{value:+.1f}".replace(".", ",") + "%"


def format_signal(d: dict) -> str:
    price = d["price"]
    lines = [
        f"SINYAL BUY: {_pair_label(d['symbol'])}",
        f"Harga referensi: {format_idr(price)} (bar {d['bar_time'][:16].replace('T', ' ')} WIB)",
        "",
    ]

    if d.get("entry_low") is not None:
        risk = price - d["stop_loss"]
        rr1 = (d["tp1"] - price) / risk
        rr2 = (d["tp2"] - price) / risk
        lines += [
            f"Range beli : {format_idr(d['entry_low'])} - {format_idr(d['entry_high'])}",
            f"TP1        : {format_idr(d['tp1'])} ({_signed_pct((d['tp1'] - price) / price * 100)}, R/R 1:{_num(rr1)})",
            f"TP2        : {format_idr(d['tp2'])} ({_signed_pct((d['tp2'] - price) / price * 100)}, R/R 1:{_num(rr2)})",
            f"CL         : {format_idr(d['stop_loss'])} ({_signed_pct((d['stop_loss'] - price) / price * 100)})",
            "",
        ]

    lines += [f"- {reason}" for reason in d.get("reasons", [])]

    if d.get("entry_low") is not None:
        lines += [
            "",
            f"Hindari mengejar harga di atas {format_idr(d['entry_high'])}.",
            f"Batalkan sinyal jika harga turun ke CL {format_idr(d['stop_loss'])}.",
        ]

    lines += [
        "",
        "Sinyal teknikal otomatis, bukan jaminan profit. Periksa spread, likuiditas, dan risiko sebelum mengambil keputusan.",
    ]
    return "\n".join(lines)
