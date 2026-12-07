import hashlib
import hmac
from urllib.parse import parse_qs

import pytest
import requests

from indodax_v2 import IndodaxApiError, IndodaxClient


class FakeResponse:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError("HTTP error")

    def json(self):
        return self._payload


class FakeSession:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def request(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        return FakeResponse(self.payload)


def test_trade_api_v2_signs_post_body_and_uses_expected_headers():
    session = FakeSession({"orderId": 123, "symbol": "BTCIDR"})
    client = IndodaxClient("api-key", "secret", session=session)

    result = client.create_order(
        symbol="BTCIDR",
        side="BUY",
        order_type="LIMIT",
        client_order_id="signaltrade_123",
        price="100000000",
        quantity="0.001",
    )

    assert result["orderId"] == 123
    args, kwargs = session.calls[0]
    assert args[0] == "POST"
    assert args[1].endswith("/api/v2/order")
    body = kwargs["data"]
    expected = hmac.new(b"secret", body.encode(), hashlib.sha256).hexdigest()
    assert kwargs["headers"]["Sign"] == expected
    assert kwargs["headers"]["X-APIKEY"] == "api-key"
    parsed = parse_qs(body)
    assert parsed["symbol"] == ["BTCIDR"]
    assert parsed["side"] == ["BUY"]
    assert parsed["type"] == ["LIMIT"]
    assert parsed["newClientOrderId"] == ["signaltrade_123"]


def test_market_buy_requires_quote_order_quantity():
    client = IndodaxClient("api-key", "secret", session=FakeSession({"orderId": 1}))
    with pytest.raises(ValueError):
        client.create_order(
            symbol="BTCIDR",
            side="BUY",
            order_type="MARKET",
            client_order_id="buy_1",
            quantity="0.01",
        )


def test_market_sell_requires_base_quantity():
    client = IndodaxClient("api-key", "secret", session=FakeSession({"orderId": 1}))
    result = client.create_order(
        symbol="BTCIDR",
        side="SELL",
        order_type="MARKET",
        client_order_id="sell_1",
        quantity="0.001",
    )
    assert result["orderId"] == 1


def test_error_payload_is_not_treated_as_success():
    client = IndodaxClient("api-key", "secret", session=FakeSession({"code": -1121, "msg": "Invalid symbol"}))
    with pytest.raises(IndodaxApiError, match="Invalid symbol"):
        client.get_account()


def test_ambiguous_timeout_is_not_suggested_for_retry():
    class TimeoutSession:
        def request(self, *args, **kwargs):
            raise requests.Timeout()

    client = IndodaxClient("api-key", "secret", session=TimeoutSession())
    with pytest.raises(IndodaxApiError, match="jangan kirim ulang"):
        client.create_order(
            symbol="BTCIDR",
            side="BUY",
            order_type="LIMIT",
            client_order_id="unique_buy_1",
            price="100000000",
            quantity="0.001",
        )


def test_cancel_requires_exactly_one_order_reference():
    client = IndodaxClient("api-key", "secret", session=FakeSession({}))
    with pytest.raises(ValueError):
        client.cancel_order("BTCIDR")
