"""Export des données par pays (Banque mondiale), sur des réponses simulées."""
import json

import pytest

from portfolio_sim import productivity
from portfolio_sim.cli import main
from portfolio_sim.productivity import (
    INDICATORS,
    OECD_URL,
    PWT_URL,
    export_productivity,
    parse_oecd,
    parse_pwt,
    parse_world_bank,
)
from portfolio_sim.providers import DataError

PAYS = {"FRA": "France", "DEU": "Allemagne"}


def reponse(valeurs, pages=1):
    records = [{"countryiso3code": c, "date": str(y), "value": v} for (c, y), v in valeurs.items()]
    return json.dumps([{"page": 1, "pages": pages, "lastupdated": "2026-12-16"}, records])


def csv_ocde(*lignes):
    return "\n".join(["DATAFLOW,REF_AREA,MEASURE,TIME_PERIOD,OBS_VALUE,OBS_STATUS,UNIT_MULT",
                      *(f"X,{pays},{mesure},{an},{valeur},A,3" for pays, mesure, an, valeur in lignes)])


OCDE = csv_ocde(("FRA", "LF", 2000, 4.5), ("FRA", "UNE", 2000, 0.5), ("NZL", "LF", 2000, 1))


PWT = 'countrycode,country,year,labsh\nFRA,France,2000,0.6401652098\nFRA,France,2001,\nHKG,"China, Hong Kong SAR",2000,0.5\n'


def simuler(monkeypatch, reponses, ocde=OCDE, pwt=PWT):
    urls = []

    def fetch(url, **_):
        urls.append(url)
        if url in (OECD_URL, PWT_URL):
            texte = ocde if url == OECD_URL else pwt
            if isinstance(texte, Exception):
                raise texte
            return texte
        return reponses[url.split("/indicator/")[1].split("?")[0]]

    monkeypatch.setattr(productivity, "fetch_text", fetch)
    return urls


COMPLET = {("FRA", 2001): 11.4, ("FRA", 2000): 10, ("DEU", 2000): 20, ("DEU", 2001): None}


def test_export_garde_les_series_brutes_et_les_trous(monkeypatch, tmp_path):
    out = tmp_path / "p.json"
    reponses = {i: reponse(COMPLET) for i in INDICATORS.values()}
    reponses[INDICATORS["labor_force"]] = reponse({("FRA", 2001): 5, ("DEU", 2000): 9})
    reponses[INDICATORS["unemployment"]] = reponse({("FRA", 2001): 9.13449, ("DEU", 2000): 7})
    urls = simuler(monkeypatch, reponses)
    payload = export_productivity(out, countries=PAYS)
    assert json.loads(out.read_text(encoding="utf-8")) == payload
    assert "/country/FRA;DEU/" in urls[0]
    fra = payload["countries"]["FRA"]
    assert fra["years"] == [2000, 2001]
    assert fra["gdp"] == [10, 11]
    assert fra["labor_force"] == [None, 5]
    assert payload["countries"]["DEU"]["years"] == [2000]
    assert fra["labor_force_oecd"] == [4500, None]  # brute, sans mise à l'échelle
    assert fra["unemployed_oecd"] == [500, None]
    assert fra["unemployment"] == [None, 9.134]
    assert "labor_force_oecd" not in payload["countries"]["DEU"]
    assert fra["labor_share"] == [0.640165, None]
    assert "labor_share" not in payload["countries"]["DEU"]
    assert payload["source"] == "Banque mondiale, OCDE, Penn World Table 11.0"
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


def test_sources_facultatives_indisponibles_n_empeche_pas_l_export(monkeypatch, tmp_path):
    out = tmp_path / "p.json"
    simuler(monkeypatch, {i: reponse({("FRA", 2000): 1}) for i in INDICATORS.values()}, ocde=DataError("coupure"),
            pwt=DataError("panne"))
    payload = export_productivity(out, countries={"FRA": "France"})
    assert out.exists()
    assert "labor_force_oecd" not in payload["countries"]["FRA"]
    assert payload["source"] == "Banque mondiale"
    assert payload["warnings"] == ["Emploi avant 1991 ignoré : coupure", "Part du travail ignorée : panne"]


def test_parse_oecd_zero_vide_et_doublons():
    texte = "\ufeff" + csv_ocde(("GBR", "LF", 1955, 0), ("GBR", "LF", 1956, 23.5), ("GBR", "LF", 1956, 23.5),
                                 ("GBR", "UNE", 1956, 0.5), ("USA", "LF", 1956, ""))
    assert parse_oecd(texte) == {"LF": {"GBR": {1956: 23500}}, "UNE": {"GBR": {1956: 500}}}


@pytest.mark.parametrize("texte", ["<html>", "", csv_ocde(), csv_ocde(("FRA", "LF", 1960, "x")),
                                   csv_ocde(("FRA", "LF", 1960, 1), ("FRA", "LF", 1960, 2)),
                                   csv_ocde(("FRA", "LF", 1960, 1))])
def test_parse_oecd_inexploitable(texte):
    with pytest.raises(DataError, match="OCDE"):
        parse_oecd(texte)


@pytest.mark.parametrize("texte", ["<html>", "", "countrycode,year,labsh\nFRA,2000,\n", "countrycode,year,labsh\nFRA,2000,x\n"])
def test_parse_pwt_inexploitable(texte):
    with pytest.raises(DataError, match="Penn World Table"):
        parse_pwt(texte)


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
