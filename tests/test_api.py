from fastapi.testclient import TestClient

from main import app


def test_status_and_watchlist_flow():
    with TestClient(app) as client:
        response = client.get("/api/status")
        assert response.status_code == 200
        assert response.json()["market_24_7"] is True
        assert response.json()["exchange"] == "Indodax"

        market = client.get("/api/market")
        assert market.status_code == 200
        assert "BTCIDR" in market.json()["allowed_pairs"]
        assert market.json()["data_source"] == "Indodax Public Market API"

        response = client.post("/api/watchlist", json={"symbol": "BTC/IDR"})
        assert response.status_code == 201
        assert response.json()["symbol"] == "BTCIDR"

        response = client.post("/api/watchlist", json={"symbol": "B1-X!"})
        assert response.status_code == 400

        response = client.patch("/api/watchlist/BTCIDR", json={"active": False})
        assert response.status_code == 200
        assert response.json()["active"] is False

        response = client.patch("/api/watchlist/NOTEXIST", json={"active": True})
        assert response.status_code == 400

        response = client.delete("/api/watchlist/BTCIDR")
        assert response.status_code == 200


def test_trading_preflight_fails_closed_without_live_executor():
    with TestClient(app) as client:
        response = client.get("/api/trading/preflight")
        assert response.status_code == 200
        body = response.json()
        assert body["live_execution_ready"] is False
        assert body["auto_trade_enabled"] is False
        assert any("executor" in item.lower() or "siklus live" in item.lower()
                   for item in body["blockers"])


def test_trading_connection_requires_dashboard_token_configuration():
    with TestClient(app) as client:
        response = client.post("/api/trading/test-connection")
        assert response.status_code == 503


def test_index_page_served():
    with TestClient(app) as client:
        response = client.get("/")
        assert response.status_code == 200
        assert "SignalTrade" in response.text
        assert "Crypto Dashboard" in response.text
        assert "BTC/IDR" in response.text


def test_market_candles_endpoint_returns_ohlcv(monkeypatch):
    import pandas as pd
    import main

    index = pd.date_range("2026-12-07 08:00:00", periods=2, freq="5min", tz="Asia/Jakarta")
    frame = pd.DataFrame(
        [
            {"Open": 100.0, "High": 110.0, "Low": 95.0, "Close": 105.0, "Volume": 12.0},
            {"Open": 105.0, "High": 115.0, "Low": 101.0, "Close": 112.0, "Volume": 18.0},
        ],
        index=index,
    )
    monkeypatch.setattr(main, "fetch_bars", lambda *args, **kwargs: frame)

    with TestClient(app) as client:
        response = client.get("/api/market/candles?pair=BTCIDR&interval=5m&limit=120")

    assert response.status_code == 200
    body = response.json()
    assert body["exchange"] == "Indodax"
    assert body["pair"] == "BTCIDR"
    assert body["interval"] == "5m"
    assert len(body["candles"]) == 2
    assert body["candles"][0]["open"] == 100.0
    assert body["candles"][1]["close"] == 112.0
    assert body["candles"][1]["volume"] == 18.0


def test_market_candles_rejects_unavailable_pair_and_timeframe():
    with TestClient(app) as client:
        bad_pair = client.get("/api/market/candles?pair=NOTPAIR&interval=5m")
        bad_timeframe = client.get("/api/market/candles?pair=BTCIDR&interval=2m")

    assert bad_pair.status_code == 400
    assert bad_timeframe.status_code == 400
