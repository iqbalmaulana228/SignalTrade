from fastapi.testclient import TestClient

from main import app


def test_status_and_watchlist_flow():
    with TestClient(app) as client:
        r = client.get("/api/status")
        assert r.status_code == 200
        assert "market_open" in r.json()

        r = client.post("/api/watchlist", json={"symbol": "BBCA.JK"})
        assert r.status_code == 201
        assert r.json()["symbol"] == "BBCA"

        r = client.post("/api/watchlist", json={"symbol": "B1-X!"})
        assert r.status_code == 400

        r = client.patch("/api/watchlist/BBCA", json={"active": False})
        assert r.status_code == 200
        assert r.json()["active"] is False

        r = client.patch("/api/watchlist/NOTEXIST", json={"active": True})
        assert r.status_code == 404

        r = client.delete("/api/watchlist/BBCA")
        assert r.status_code == 200


def test_index_page_served():
    with TestClient(app) as client:
        r = client.get("/")
        assert r.status_code == 200
        assert "Bot Sinyal Saham BEI" in r.text
