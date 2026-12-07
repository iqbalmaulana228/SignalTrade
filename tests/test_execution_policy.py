from decimal import Decimal

import pytest

from execution_policy import live_trading_blockers, size_spot_order, validate_signal


def test_validate_signal_requires_allowed_pair_and_ordered_levels():
    signal = {
        "symbol": "BTCIDR",
        "is_buy": True,
        "entry_low": 98,
        "entry_high": 100,
        "stop_loss": 95,
        "tp1": 105,
        "tp2": 110,
    }
    validate_signal(signal, ("BTCIDR", "ETHIDR"))

    signal["symbol"] = "DOGEIDR"
    with pytest.raises(ValueError, match="ALLOWED_PAIRS"):
        validate_signal(signal, ("BTCIDR", "ETHIDR"))


def test_validate_signal_rejects_invalid_level_order():
    signal = {
        "symbol": "BTCIDR",
        "is_buy": True,
        "entry_low": 98,
        "entry_high": 100,
        "stop_loss": 99,
        "tp1": 105,
        "tp2": 110,
    }
    with pytest.raises(ValueError, match="Urutan level"):
        validate_signal(signal, ("BTCIDR",))


def test_size_spot_order_respects_both_position_cap_and_risk_budget():
    sized = size_spot_order(
        entry_price="100000000",
        stop_loss="95000000",
        max_order_idr="1000000",
        risk_budget_idr="25000",
        quantity_increment="0.00000001",
        minimum_quantity="0.0001",
        minimum_notional_idr="50000",
    )
    assert sized.quantity == Decimal("0.005")
    assert sized.notional_idr == Decimal("500000.00000000")
    assert sized.planned_loss_idr == Decimal("25000.00000000")


def test_size_spot_order_rounds_down_to_exchange_increment():
    sized = size_spot_order(
        entry_price="1000",
        stop_loss="900",
        max_order_idr="10000",
        risk_budget_idr="999",
        quantity_increment="0.1",
        minimum_quantity="0.1",
        minimum_notional_idr="100",
    )
    assert sized.quantity == Decimal("9.9")


def test_size_spot_order_rejects_invalid_risk_and_minimums():
    with pytest.raises(ValueError):
        size_spot_order(
            entry_price=100,
            stop_loss=100,
            max_order_idr=1000,
            risk_budget_idr=100,
            quantity_increment=0.01,
        )


def test_live_trading_never_ready_without_executor_and_no_withdraw_permission():
    blockers = live_trading_blockers(
        api_key_configured=True,
        secret_configured=True,
        dashboard_token_configured=True,
        exchange_connection_tested=True,
        can_trade=True,
        can_withdraw=False,
        can_withdraw_fiat=False,
        max_order_idr=100000,
        risk_budget_idr=5000,
        max_daily_loss_idr=20000,
        max_open_positions=2,
    )
    assert any("belum dinyatakan siap" in item for item in blockers)
