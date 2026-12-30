"""Données de la page « Productivité » : PIB et population par pays (Banque mondiale).

Seules les séries brutes sont téléchargées et écrites ; tous les ratios (productivité, taux
d'activité, personnes à charge) sont calculés dans le navigateur (docs/productivity-engine.js).
Une valeur absente à la source reste absente (null) : rien n'est interpolé ni corrigé.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from .longhistory import fetch_text
from .providers import DataError

API_URL = "https://api.worldbank.org/v2/country/{countries}/indicator/{indicator}?format=json&per_page=20000"

# clé dans le JSON -> indicateur de la Banque mondiale
INDICATORS = {
    "gdp": "NY.GDP.MKTP.KD",           # PIB en dollars constants de 2015
    "population": "SP.POP.TOTL",       # population totale
    "labor_force": "SL.TLF.TOTL.IN",   # population active (en emploi + chômeurs), depuis 1990 environ
    "working_age": "SP.POP.1564.TO",   # population de 15 à 64 ans, depuis 1960
}

COUNTRIES = {
    "FRA": "France", "DEU": "Allemagne", "ITA": "Italie", "ESP": "Espagne", "PRT": "Portugal",
    "GBR": "Royaume-Uni", "IRL": "Irlande", "NLD": "Pays-Bas", "BEL": "Belgique", "CHE": "Suisse",
    "AUT": "Autriche", "SWE": "Suède", "NOR": "Norvège", "DNK": "Danemark", "FIN": "Finlande",
    "POL": "Pologne", "GRC": "Grèce", "TUR": "Turquie", "USA": "États-Unis", "CAN": "Canada",
    "MEX": "Mexique", "BRA": "Brésil", "ARG": "Argentine", "JPN": "Japon", "KOR": "Corée du Sud",
    "CHN": "Chine", "IND": "Inde", "IDN": "Indonésie", "AUS": "Australie", "ZAF": "Afrique du Sud",
    "EMU": "Zone euro", "WLD": "Monde",
}


def parse_world_bank(text: str, indicator: str) -> tuple[dict[str, dict[int, float]], str]:
    """Réponse de l'API -> ({pays: {année: valeur}}, date de mise à jour à la source)."""
    try:
        payload = json.loads(text)
        header, records = payload
        if header["pages"] > 1:
            raise DataError(f"Banque mondiale : réponse incomplète pour {indicator} ({header['pages']} pages).")
        values: dict[str, dict[int, float]] = {}
        for r in records:
            if r["value"] is not None:
                values.setdefault(r["countryiso3code"], {})[int(r["date"])] = r["value"]
    # une erreur de l'API est renvoyée en HTTP 200, sous la forme [{"message": [...]}]
    except (ValueError, KeyError, TypeError) as exc:
        raise DataError(f"Banque mondiale : réponse inattendue pour {indicator} : {text[:200]}") from exc
    if not values:
        raise DataError(f"Banque mondiale : aucune donnée pour {indicator}.")
    return values, header.get("lastupdated", "")


def export_productivity(out: str | Path, *, countries: dict[str, str] | None = None,
                        retries: int = 3, pause: float = 2.0) -> dict:
    """Télécharge toutes les séries et écrit `out`. N'écrit rien si un indicateur est indisponible.

    Un pays sans aucune donnée pour un indicateur est écarté et signalé dans payload["warnings"].
    """
    countries = COUNTRIES if countries is None else countries
    data: dict[str, dict[str, dict[int, float]]] = {}
    updated = ""
    for key, indicator in INDICATORS.items():
        url = API_URL.format(countries=";".join(countries), indicator=indicator)
        data[key], updated = parse_world_bank(fetch_text(url, retries=retries, pause=pause), indicator)

    entries: dict[str, dict] = {}
    warnings: list[str] = []
    for code, label in countries.items():
        missing = [INDICATORS[k] for k in INDICATORS if code not in data[k]]
        if missing:
            warnings.append(f"Pays ignoré : {label}, aucune donnée pour {', '.join(missing)}.")
            continue
        years = sorted(set().union(*(data[k][code] for k in INDICATORS)))
        entries[code] = {"label": label, "years": years}
        for k in INDICATORS:
            entries[code][k] = [None if (v := data[k][code].get(y)) is None else round(v) for y in years]
    if not entries:
        raise DataError("Banque mondiale : aucun pays exploitable.")

    payload = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Banque mondiale",
        "source_updated": updated,
        "indicators": INDICATORS,
        "countries": entries,
        "warnings": warnings,
    }
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return payload
