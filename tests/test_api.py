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
        assert "Watchlist saham BEI" not in response.text
