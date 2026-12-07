"""Deterministic risk checks for future automated spot execution."""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, ROUND_DOWN
from typing import Any


@dataclass(frozen=True)
class OrderSize:
    quantity: Decimal
    notional_idr: Decimal
    planned_loss_idr: Decimal


def _positive(value: Any, field: str) -> Decimal:
    try:
        result = Decimal(str(value))
    except Exception as exc:
        raise ValueError(f"{field} harus berupa angka.") from exc
    if not result.is_finite() or result <= 0:
        raise ValueError(f"{field} harus lebih besar dari nol.")
    return result


def validate_signal(signal: dict[str, Any], allowed_pairs: tuple[str, ...]) -> None:
    symbol = str(signal.get("symbol", "")).upper()
    if symbol not in {pair.upper() for pair in allowed_pairs}:
        raise ValueError("Pair tidak termasuk ALLOWED_PAIRS.")
    if not signal.get("is_buy"):
        raise ValueError("Sinyal belum memenuhi seluruh aturan strategi.")

    low = _positive(signal.get("entry_low"), "entry_low")
    high = _positive(signal.get("entry_high"), "entry_high")
    stop = _positive(signal.get("stop_loss"), "stop_loss")
    tp1 = _positive(signal.get("tp1"), "tp1")
    tp2 = _positive(signal.get("tp2"), "tp2")
    if not stop < low <= high < tp1 < tp2:
        raise ValueError("Urutan level trading tidak valid: CL < entry range < TP1 < TP2.")


def size_spot_order(
    *,
    entry_price: Any,
    stop_loss: Any,
    max_order_idr: Any,
    risk_budget_idr: Any,
    quantity_increment: Any,
    minimum_quantity: Any = "0",
    minimum_notional_idr: Any = "0",
) -> OrderSize:
    entry = _positive(entry_price, "entry_price")
    stop = _positive(stop_loss, "stop_loss")
    max_notional = _positive(max_order_idr, "max_order_idr")
    risk_budget = _positive(risk_budget_idr, "risk_budget_idr")
    increment = _positive(quantity_increment, "quantity_increment")
    min_qty = Decimal(str(minimum_quantity))
    min_notional = Decimal(str(minimum_notional_idr))

    if stop >= entry:
        raise ValueError("Stop loss harus di bawah harga entry.")
    if min_qty < 0 or min_notional < 0:
        raise ValueError("Minimum quantity/notional tidak boleh negatif.")

    by_notional = max_notional / entry
    by_risk = risk_budget / (entry - stop)
    raw_quantity = min(by_notional, by_risk)
    quantity = (raw_quantity / increment).to_integral_value(rounding=ROUND_DOWN) * increment

    if quantity <= 0 or quantity < min_qty:
        raise ValueError("Ukuran order berada di bawah minimum quantity pair.")
    notional = quantity * entry
    if notional < min_notional:
        raise ValueError("Ukuran order berada di bawah minimum notional pair.")

    planned_loss = quantity * (entry - stop)
    if notional > max_notional or planned_loss > risk_budget:
        raise ValueError("Ukuran order melampaui batas risiko.")
    return OrderSize(quantity, notional, planned_loss)


def live_trading_blockers(
    *,
    api_key_configured: bool,
    secret_configured: bool,
    dashboard_token_configured: bool,
    exchange_connection_tested: bool,
    can_trade: bool,
    can_withdraw: bool,
    can_withdraw_fiat: bool,
    max_order_idr: Any,
    risk_budget_idr: Any,
    max_daily_loss_idr: Any,
    max_open_positions: int,
    end_to_end_executor_ready: bool = False,
) -> list[str]:
    blockers: list[str] = []
    if not api_key_configured:
        blockers.append("Indodax API key belum dikonfigurasi.")
    if not secret_configured:
        blockers.append("Indodax API secret belum dikonfigurasi.")
    if not dashboard_token_configured:
        blockers.append("DASHBOARD_TOKEN wajib diisi sebelum kontrol trading live dibuka.")
    if not exchange_connection_tested:
        blockers.append("Koneksi dan permission API belum berhasil diverifikasi.")
    if not can_trade:
        blockers.append("API key Indodax belum memiliki permission Spot Trading.")
    if can_withdraw or can_withdraw_fiat:
        blockers.append("API key memiliki permission withdrawal; gunakan key tanpa izin penarikan.")
    for name, value in (
        ("MAX_ORDER_IDR", max_order_idr),
        ("RISK_BUDGET_IDR", risk_budget_idr),
        ("MAX_DAILY_LOSS_IDR", max_daily_loss_idr),
    ):
        try:
            _positive(value, name)
        except ValueError:
            blockers.append(f"{name} belum valid.")
    if not isinstance(max_open_positions, int) or max_open_positions < 1:
        blockers.append("MAX_OPEN_POSITIONS minimal 1.")
    if not end_to_end_executor_ready:
        blockers.append("Siklus live entry, partial fill, TP, cut loss, dan rekonsiliasi belum dinyatakan siap.")
    return blockers
