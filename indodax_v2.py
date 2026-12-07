"""Minimal, fail-closed client for the official Indodax Trade API 2.0.

Only account-read and spot-order endpoints are exposed. Withdrawal endpoints are
intentionally not implemented.
"""
from __future__ import annotations

import hashlib
import hmac
import time
from decimal import Decimal
from typing import Any
from urllib.parse import urlencode

import requests


class IndodaxApiError(RuntimeError):
    """Sanitized exchange/API failure."""


class IndodaxClient:
    BASE_URL = "https://api.indodax.com"

    def __init__(
        self,
        api_key: str,
        secret_key: str,
        *,
        base_url: str = BASE_URL,
        timeout: float = 10.0,
        session: requests.Session | None = None,
    ) -> None:
        if not api_key or not secret_key:
            raise ValueError("Indodax API key dan secret wajib diisi.")
        if timeout <= 0:
            raise ValueError("Timeout harus lebih besar dari nol.")
        self._api_key = api_key
        self._secret_key = secret_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._session = session or requests.Session()

    @staticmethod
    def _value(value: Any) -> str:
        if isinstance(value, Decimal):
            return format(value, "f")
        return str(value)

    def _request(self, method: str, path: str, params: dict[str, Any] | None = None) -> Any:
        values = dict(params or {})
        values.setdefault("timestamp", int(time.time() * 1000))
        values.setdefault("recvWindow", 5000)
        encoded = urlencode([(key, self._value(value)) for key, value in values.items()])
        signature = hmac.new(
            self._secret_key.encode("utf-8"),
            encoded.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        headers = {
            "Accept": "application/json",
            "X-APIKEY": self._api_key,
            "Sign": signature,
        }
        url = f"{self._base_url}{path}"
        try:
            if method == "POST":
                headers["Content-Type"] = "application/x-www-form-urlencoded"
                response = self._session.request(
                    method, url, data=encoded, headers=headers, timeout=self._timeout
                )
            else:
                response = self._session.request(
                    method, f"{url}?{encoded}", headers=headers, timeout=self._timeout
                )
            response.raise_for_status()
            payload = response.json()
        except requests.Timeout as exc:
            raise IndodaxApiError(
                "Request timeout. Status order belum diketahui; jangan kirim ulang order "
                "sebelum melakukan rekonsiliasi menggunakan client order ID."
            ) from exc
        except requests.RequestException as exc:
            raise IndodaxApiError("Koneksi ke Indodax gagal.") from exc
        except ValueError as exc:
            raise IndodaxApiError("Respons Indodax bukan JSON yang valid.") from exc

        if isinstance(payload, dict) and payload.get("code") is not None:
            message = str(payload.get("msg", "Exchange menolak request."))
            raise IndodaxApiError(f"Indodax API error {payload['code']}: {message}")
        return payload

    def get_account(self) -> dict[str, Any]:
        payload = self._request("GET", "/api/v2/account", {"omitZeroBalances": "true"})
        if not isinstance(payload, dict):
            raise IndodaxApiError("Format respons account tidak valid.")
        return payload

    def get_open_orders(self, symbol: str | None = None) -> list[dict[str, Any]]:
        params = {"symbol": symbol.upper()} if symbol else {}
        payload = self._request("GET", "/api/v2/openOrders", params)
        if not isinstance(payload, list):
            raise IndodaxApiError("Format respons open orders tidak valid.")
        return payload

    def get_order(
        self,
        symbol: str,
        *,
        order_id: int | str | None = None,
        client_order_id: str | None = None,
    ) -> dict[str, Any]:
        if (order_id is None) == (client_order_id is None):
            raise ValueError("Isi tepat satu dari order_id atau client_order_id.")
        params: dict[str, Any] = {"symbol": symbol.upper()}
        if order_id is not None:
            params["orderId"] = order_id
        else:
            params["origClientOrderId"] = client_order_id
        payload = self._request("GET", "/api/v2/order", params)
        if not isinstance(payload, dict):
            raise IndodaxApiError("Format respons order tidak valid.")
        return payload

    def create_order(
        self,
        *,
        symbol: str,
        side: str,
        order_type: str,
        client_order_id: str,
        quantity: Decimal | str | None = None,
        price: Decimal | str | None = None,
        quote_order_qty: int | str | None = None,
    ) -> dict[str, Any]:
        side = side.upper()
        order_type = order_type.upper()
        if side not in {"BUY", "SELL"}:
            raise ValueError("Side hanya boleh BUY atau SELL.")
        if order_type not in {"LIMIT", "MARKET"}:
            raise ValueError("Order type hanya LIMIT atau MARKET.")
        if not client_order_id or len(client_order_id) > 36:
            raise ValueError("Client order ID wajib diisi dan maksimal 36 karakter.")
        if not all(ch.isalnum() or ch in "_-" for ch in client_order_id):
            raise ValueError("Client order ID hanya boleh alfanumerik, underscore, dan hyphen.")

        params: dict[str, Any] = {
            "symbol": symbol.upper(),
            "side": side,
            "type": order_type,
            "newClientOrderId": client_order_id,
            "selfTradePreventionMode": "EXPIRE_MAKER",
        }
        if order_type == "LIMIT":
            if price is None or quantity is None:
                raise ValueError("LIMIT order memerlukan price dan quantity.")
            if Decimal(str(price)) <= 0 or Decimal(str(quantity)) <= 0:
                raise ValueError("Price dan quantity harus lebih besar dari nol.")
            params["price"] = price
            params["quantity"] = quantity
            params["timeInForce"] = "GTC"
        elif side == "BUY":
            if quote_order_qty is None or quantity is not None:
                raise ValueError("MARKET BUY memerlukan quote_order_qty IDR.")
            if int(quote_order_qty) <= 0:
                raise ValueError("quote_order_qty harus lebih besar dari nol.")
            params["quoteOrderQty"] = int(quote_order_qty)
        else:
            if quantity is None or Decimal(str(quantity)) <= 0:
                raise ValueError("MARKET SELL memerlukan quantity positif.")
            params["quantity"] = quantity

        payload = self._request("POST", "/api/v2/order", params)
        if not isinstance(payload, dict) or not payload.get("orderId"):
            raise IndodaxApiError(
                "Respons create order tidak memuat orderId. Rekonsiliasi wajib dilakukan "
                "menggunakan client order ID sebelum mencoba order baru."
            )
        return payload

    def cancel_order(
        self,
        symbol: str,
        *,
        order_id: int | str | None = None,
        client_order_id: str | None = None,
    ) -> dict[str, Any]:
        if (order_id is None) == (client_order_id is None):
            raise ValueError("Isi tepat satu dari order_id atau client_order_id.")
        params: dict[str, Any] = {"symbol": symbol.upper()}
        if order_id is not None:
            params["orderId"] = order_id
        else:
            params["origClientOrderId"] = client_order_id
        payload = self._request("DELETE", "/api/v2/order", params)
        if not isinstance(payload, dict):
            raise IndodaxApiError("Format respons cancel order tidak valid.")
        return payload
