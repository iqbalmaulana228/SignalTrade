from fastapi.testclient import TestClient

from main import app


def test_status_and_watchlist_flow():
    with TestClient(app) as client:
        r = client.get("/api/status")
        assert r.status_code == 200
        assert r.json()["market_24_7"] is True\n        assert r.json()["exchange"] == "Indodax"

        r = client.post("/api/watchlist", json={"symbol": "BTC/IDR"})
        assert r.status_code == 201
        assert r.json()["symbol"] == "BTCIDR"

        r = client.post("/api/watchlist", json={"symbol": "B1-X!"})
        assert r.status_code == 400

        r = client.patch("/api/watchlist/BTCIDR", json={"active": False})
        assert r.status_code == 200
        assert r.json()["active"] is False

        r = client.patch("/api/watchlist/NOTEXIST", json={"active": True})
        assert r.status_code == 404

        r = client.delete("/api/watchlist/BTCIDR")
        assert r.status_code == 200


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
        r = client.get("/")
        assert r.status_code == 200
        assert "SignalTrade" in r.text
        assert "Crypto Dashboard" in r.text and "Watchlist saham BEI" not in r.text
