"""Pannes réseau : elles doivent devenir des DataError, être retentées, et ne bloquer que l'indispensable."""
import http.client
import io
import json
import urllib.error
import urllib.request
from datetime import date

import pandas as pd
import pytest

from portfolio_sim import longhistory
from portfolio_sim.export import export_prices
from portfolio_sim.models import AssetSpec
from portfolio_sim.providers import DataError
from portfolio_sim.providers.fred import FredProvider
from portfolio_sim.providers.yahoo import YahooProvider

START, END = pd.Timestamp("2024-01-01"), pd.Timestamp("2024-03-31")
FRED_CSV = "observation_date,CPI\n2024-01-01,100\n2024-02-01,101\n2024-03-01,102\n"
YAHOO_JSON = json.dumps({"chart": {"error": None, "result": [{
    "meta": {"gmtoffset": 0},
    "timestamp": [1704153600, 1704240000],
    "indicators": {"adjclose": [{"adjclose": [10.0, 11.0]}]},
}]}})


class SlowResponse(io.BytesIO):
    """Connexion établie, puis délai dépassé à la lecture (la panne vue dans GitHub Actions)."""

    def read(self, *_):
        raise TimeoutError("The read operation timed out")


def fake_network(monkeypatch, *outcomes):
    """Chaque appel réseau consomme un élément : exception à lever, réponse, ou texte à renvoyer."""
    queue, urls = list(outcomes), []

    def urlopen(req, timeout=None):
        urls.append(req.full_url)
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return io.BytesIO(item.encode()) if isinstance(item, str) else item

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    return urls


FAILURES = [
    lambda: TimeoutError("The read operation timed out"),
    SlowResponse,
    lambda: ConnectionResetError("reset"),
    lambda: http.client.RemoteDisconnected("closed"),
    lambda: http.client.IncompleteRead(b""),
    lambda: urllib.error.URLError("dns"),
    lambda: urllib.error.HTTPError("http://x", 503, "Unavailable", None, None),
]


@pytest.mark.parametrize("provider", [FredProvider, YahooProvider])
@pytest.mark.parametrize("failure", FAILURES)
def test_network_failure_becomes_data_error(monkeypatch, provider, failure):
    fake_network(monkeypatch, failure())
    with pytest.raises(DataError):
        provider().get_prices("X", START, END)


def test_providers_read_a_normal_response(monkeypatch):
    urls = fake_network(monkeypatch, FRED_CSV, YAHOO_JSON)
    assert list(FredProvider().get_prices("CPI", START, END)) == [100.0, 101.0, 102.0]
    assert list(YahooProvider().get_prices("^GSPC", START, END)) == [10.0, 11.0]
    assert "id=CPI" in urls[0]
    assert "%5EGSPC" in urls[1]


def test_long_history_download_retries_then_gives_up(monkeypatch):
    fake_network(monkeypatch, SlowResponse(), ConnectionResetError("reset"), "ok")
    assert longhistory.fetch_text("http://x", pause=0) == "ok"
    urls = fake_network(monkeypatch, SlowResponse(), SlowResponse())
    with pytest.raises(DataError, match="Téléchargement impossible"):
        longhistory.fetch_text("http://x", retries=2, pause=0)
    assert len(urls) == 2


def export(out, **kwargs):
    return export_prices(out, end=date(2024, 3, 31), pause=0, long_history=False, **kwargs)


ASSET = {"x": AssetSpec("x", "Actif", "yahoo", "SPY")}
INFLATION = {"us": AssetSpec("us", "CPI", "fred", "CPI")}


def test_export_retries_after_a_timeout(monkeypatch, tmp_path):
    urls = fake_network(monkeypatch, SlowResponse(), YAHOO_JSON, SlowResponse(), FRED_CSV)
    payload = export(tmp_path / "p.json", assets=ASSET, inflation=INFLATION, retries=2)
    assert len(urls) == 4
    assert payload["inflation"]["us"]["prices"] == [100.0, 101.0, 102.0]
    assert payload["warnings"] == []


def test_export_is_published_without_inflation_when_fred_is_down(monkeypatch, tmp_path):
    out = tmp_path / "p.json"
    fake_network(monkeypatch, YAHOO_JSON, SlowResponse(), SlowResponse())
    payload = export(out, assets=ASSET, inflation=INFLATION, retries=2)
    assert out.exists()
    assert payload["inflation"] == {}
    assert len(payload["warnings"]) == 1
    assert "FRED injoignable" in payload["warnings"][0]


def test_export_writes_nothing_when_yahoo_is_down(monkeypatch, tmp_path):
    out = tmp_path / "p.json"
    fake_network(monkeypatch, SlowResponse(), SlowResponse())
    with pytest.raises(DataError, match="Yahoo Finance injoignable"):
        export(out, assets=ASSET, inflation={}, retries=2)
    assert not out.exists()
