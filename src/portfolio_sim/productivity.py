"""Données de la page « Productivité » : PIB et population par pays (Banque mondiale, OCDE).

Seules les séries brutes sont téléchargées et écrites ; tous les ratios (productivité, taux
d'activité, personnes à charge) et le raccord entre les deux sources sont calculés dans le navigateur (docs/productivity-engine.js).
Une valeur absente à la source reste absente (null) : rien n'est interpolé ni corrigé.
"""
from __future__ import annotations

import csv
import io
import json
from datetime import datetime, timezone
from pathlib import Path

from .longhistory import fetch_text
from .providers import DataError

API_URL = "https://api.worldbank.org/v2/country/{countries}/indicator/{indicator}?format=json&per_page=20000"

# Population active de 15 ans ou plus (ALFS), annuelle, tous pays : depuis 1955-1956 pour les plus
# anciens. Sert à remonter avant le début de la série de la Banque mondiale (1990).
OECD_DATASET = "OECD.SDD.TPS,DSD_ALFS@DF_SUMTAB,1.0"
OECD_URL = (f"https://sdmx.oecd.org/public/rest/data/{OECD_DATASET}/.LF.PS._Z._T.Y_GE15._Z._Z.A"
            "?endPeriod=1995&dimensionAtObservation=AllDimensions&format=csvfile")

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


def parse_oecd(text: str) -> dict[str, dict[int, float]]:
    """CSV de l'OCDE -> {pays: {année: personnes}}. Les zéros (valeur non renseignée) sont ignorés."""
    values: dict[str, dict[int, float]] = {}
    try:
        for r in csv.DictReader(io.StringIO(text.lstrip("\ufeff"))):
            persons = float(r["OBS_VALUE"] or 0) * 10 ** int(r["UNIT_MULT"])
            if persons <= 0:
                continue
            years = values.setdefault(r["REF_AREA"], {})
            if years.setdefault(int(r["TIME_PERIOD"]), persons) != persons:
                raise DataError(f"OCDE : deux valeurs pour {r['REF_AREA']} en {r['TIME_PERIOD']}.")
    except (ValueError, KeyError, TypeError) as exc:
        raise DataError(f"OCDE : réponse inattendue : {text[:200]}") from exc
    if not values:
        raise DataError("OCDE : aucune donnée de population active.")
    return values


def export_productivity(out: str | Path, *, countries: dict[str, str] | None = None,
                        retries: int = 3, pause: float = 2.0) -> dict:
    """Télécharge toutes les séries et écrit `out`. N'écrit rien si un indicateur est indisponible.

    La série longue de l'OCDE est facultative : sans elle, la population active commence en 1990.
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
    oecd: dict[str, dict[int, float]] = {}
    try:
        oecd = parse_oecd(fetch_text(OECD_URL, retries=retries, pause=pause))
    except DataError as exc:
        warnings.append(f"Population active avant 1990 ignorée : {exc}")
    for code, label in countries.items():
        missing = [INDICATORS[k] for k in INDICATORS if code not in data[k]]
        if missing:
            warnings.append(f"Pays ignoré : {label}, aucune donnée pour {', '.join(missing)}.")
            continue
        years = sorted(set().union(*(data[k][code] for k in INDICATORS)))
        entries[code] = {"label": label, "years": years}
        for k in INDICATORS:
            entries[code][k] = [None if (v := data[k][code].get(y)) is None else round(v) for y in years]
        if code in oecd:  # série brute, raccordée dans le navigateur
            entries[code]["labor_force_oecd"] = [None if (v := oecd[code].get(y)) is None else round(v) for y in years]
    if not entries:
        raise DataError("Banque mondiale : aucun pays exploitable.")

    payload = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Banque mondiale" + (", OCDE" if oecd else ""),
        "source_updated": updated,
        "indicators": INDICATORS | ({"labor_force_oecd": "DF_SUMTAB"} if oecd else {}),
        "countries": entries,
        "warnings": warnings,
    }
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return payload
