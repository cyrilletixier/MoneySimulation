"""Export des données par pays (Banque mondiale), sur des réponses simulées."""
import json

import pytest

from portfolio_sim import productivity
from portfolio_sim.cli import main
from portfolio_sim.productivity import INDICATORS, export_productivity, parse_world_bank
from portfolio_sim.providers import DataError

PAYS = {"FRA": "France", "DEU": "Allemagne"}


def reponse(valeurs, pages=1):
    records = [{"countryiso3code": c, "date": str(y), "value": v} for (c, y), v in valeurs.items()]
    return json.dumps([{"page": 1, "pages": pages, "lastupdated": "2026-12-16"}, records])


def simuler(monkeypatch, reponses):
    urls = []

    def fetch(url, **_):
        urls.append(url)
        return reponses[url.split("/indicator/")[1].split("?")[0]]

    monkeypatch.setattr(productivity, "fetch_text", fetch)
    return urls


COMPLET = {("FRA", 2001): 11.4, ("FRA", 2000): 10, ("DEU", 2000): 20, ("DEU", 2001): None}


def test_export_garde_les_series_brutes_et_les_trous(monkeypatch, tmp_path):
    out = tmp_path / "p.json"
    reponses = {i: reponse(COMPLET) for i in INDICATORS.values()}
    reponses[INDICATORS["labor_force"]] = reponse({("FRA", 2001): 5, ("DEU", 2000): 9})
    urls = simuler(monkeypatch, reponses)
    payload = export_productivity(out, countries=PAYS)
    assert json.loads(out.read_text(encoding="utf-8")) == payload
    assert "/country/FRA;DEU/" in urls[0]
    fra = payload["countries"]["FRA"]
    assert fra["years"] == [2000, 2001]
    assert fra["gdp"] == [10, 11]
    assert fra["labor_force"] == [None, 5]
    assert payload["countries"]["DEU"]["years"] == [2000]
    assert payload["source_updated"] == "2026-12-16"
    assert payload["warnings"] == []


def test_pays_sans_donnees_ecarte_avec_avertissement(monkeypatch, tmp_path):
    simuler(monkeypatch, {i: reponse({("FRA", 2000): 1}) for i in INDICATORS.values()})
    payload = export_productivity(tmp_path / "p.json", countries=PAYS)
    assert list(payload["countries"]) == ["FRA"]
    assert "Allemagne" in payload["warnings"][0]


@pytest.mark.parametrize("texte", [
    '[{"message":[{"id":"120","value":"Invalid value"}]}]', "<html>", "null",
    reponse({}), reponse({("FRA", 2000): 1}, pages=2),
])
def test_reponse_inexploitable(texte):
    with pytest.raises(DataError, match="Banque mondiale"):
        parse_world_bank(texte, "X")


def test_cli(monkeypatch, tmp_path, capsys):
    out = tmp_path / "p.json"
    simuler(monkeypatch, {i: reponse({("FRA", 2000): 1}) for i in INDICATORS.values()})
    assert main(["export-productivity", "--out", str(out)]) == 0
    assert "1 pays écrits" in capsys.readouterr().out

    def panne(*_, **__):
        raise DataError("coupure")

    out.unlink()
    monkeypatch.setattr(productivity, "fetch_text", panne)
    assert main(["export-productivity", "--out", str(out)]) == 1
    assert "coupure" in capsys.readouterr().err
    assert not out.exists()
