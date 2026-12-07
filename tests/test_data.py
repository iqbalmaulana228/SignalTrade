import pandas as pd

from data import fetch_bars, normalize_pair


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


class FakeSession:
    def __init__(self, payload):
        self.payload = payload
        self.request = None

    def get(self, url, *, params, timeout):
        self.request = (url, params, timeout)
        return FakeResponse(self.payload)


def test_pair_normalization():
    assert normalize_pair("btc/idr") == "BTCIDR"
    assert normalize_pair("ETH_IDR") == "ETHIDR"


def test_fetch_bars_resamples_one_minute_candles_to_five_minutes():
    start = pd.Timestamp("2026-12-07 00:00:00", tz="UTC")
    payload = [
        {
            "Time": int((start + pd.Timedelta(minutes=i)).timestamp()),
            "Open": i + 1,
            "High": i + 2,
            "Low": i,
            "Close": i + 1.5,
            "Volume": "10",
        }
        for i in range(7)
    ]
    client = FakeSession(payload)

    frame = fetch_bars("BTC/IDR", "5m", "5d", session=client)

    assert client.request[1]["symbol"] == "BTCIDR"
    assert client.request[1]["tf"] == "1"
    assert list(frame.columns) == ["Open", "High", "Low", "Close", "Volume"]
    assert len(frame) == 2
    assert frame.iloc[0]["Open"] == 1
    assert frame.iloc[0]["High"] == 6
    assert frame.iloc[0]["Low"] == 0
    assert frame.iloc[0]["Close"] == 5.5
    assert frame.iloc[0]["Volume"] == 50
    assert str(frame.index.tz) == "Asia/Jakarta"


def test_fetch_bars_returns_empty_when_indodax_has_no_history():
    client = FakeSession({"s": "no_data"})
    frame = fetch_bars("ETHIDR", "15m", "5d", session=client)
    assert frame.empty
