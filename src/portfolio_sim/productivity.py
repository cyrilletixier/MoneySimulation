"""Données de la page « Productivité » : PIB et population par pays (Banque mondiale, OCDE),
part du travail dans le PIB (Penn World Table).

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

# Population active (LF) et chômeurs (UNE) de 15 ans ou plus (ALFS), annuels, tous pays : depuis 1955-1956
# pour les plus anciens. Servent à remonter avant le début des séries de la Banque mondiale (1990 et 1991).
OECD_DATASET = "OECD.SDD.TPS,DSD_ALFS@DF_SUMTAB,1.0"
OECD_URL = (f"https://sdmx.oecd.org/public/rest/data/{OECD_DATASET}/.LF+UNE.PS._Z._T.Y_GE15._Z._Z.A"
            "?endPeriod=1995&dimensionAtObservation=AllDimensions&format=csvfile")

# Part du PIB qui rémunère le travail, y compris celui des indépendants (variable labsh), 1950-2023.
# Penn World Table 11.0 (CC BY 4.0), copie CSV de DataHub : le site d'origine refuse l'accès automatisé.
PWT_URL = "https://datahub.io/core/penn-world-table/_r/-/data/pwt.csv"

# clé dans le JSON -> mesure de l'OCDE
OECD_MEASURES = {"labor_force_oecd": "LF", "unemployed_oecd": "UNE"}

# clé dans le JSON -> indicateur de la Banque mondiale
INDICATORS = {
    "gdp": "NY.GDP.MKTP.KD",           # PIB en dollars constants de 2015
    "population": "SP.POP.TOTL",       # population totale
    "labor_force": "SL.TLF.TOTL.IN",   # population active (en emploi + chômeurs), depuis 1990 environ
    "unemployment": "SL.UEM.TOTL.ZS",  # chômeurs en % de la population active, estimation du BIT, depuis 1991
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


def parse_oecd(text: str) -> dict[str, dict[str, dict[int, float]]]:
    """CSV de l'OCDE -> {mesure: {pays: {année: personnes}}}. Les zéros (valeur non renseignée) sont ignorés."""
    values: dict[str, dict[str, dict[int, float]]] = {}
    try:
        for r in csv.DictReader(io.StringIO(text.lstrip("\ufeff"))):
            persons = float(r["OBS_VALUE"] or 0) * 10 ** int(r["UNIT_MULT"])
            if persons <= 0:
                continue
            years = values.setdefault(r["MEASURE"], {}).setdefault(r["REF_AREA"], {})
            if years.setdefault(int(r["TIME_PERIOD"]), persons) != persons:
                raise DataError(f"OCDE : deux valeurs pour {r['REF_AREA']} en {r['TIME_PERIOD']}.")
    except (ValueError, KeyError, TypeError) as exc:
        raise DataError(f"OCDE : réponse inattendue : {text[:200]}") from exc
    missing = [m for m in OECD_MEASURES.values() if m not in values]
    if missing:
        raise DataError(f"OCDE : aucune donnée pour {', '.join(missing)}.")
    return values


def parse_pwt(text: str) -> dict[str, dict[int, float]]:
    """CSV de la Penn World Table -> {pays: {année: part du travail, entre 0 et 1}}."""
    values: dict[str, dict[int, float]] = {}
    try:
        for r in csv.DictReader(io.StringIO(text.lstrip("\ufeff"))):
            if r["labsh"]:
                values.setdefault(r["countrycode"], {})[int(r["year"])] = float(r["labsh"])
    except (ValueError, KeyError, TypeError) as exc:
        raise DataError(f"Penn World Table : réponse inattendue : {text[:200]}") from exc
    if not values:
        raise DataError("Penn World Table : aucune donnée sur la part du travail.")
    return values


def export_productivity(out: str | Path, *, countries: dict[str, str] | None = None,
                        retries: int = 3, pause: float = 2.0) -> dict:
    """Télécharge toutes les séries et écrit `out`. N'écrit rien si un indicateur est indisponible.

    Les séries longues de l'OCDE sont facultatives : sans elles, l'emploi commence en 1991.
    La part du travail aussi : sans elle, le site ne propose pas le point de vue du travailleur.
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
    oecd: dict[str, dict[str, dict[int, float]]] = {}
    try:
        oecd = parse_oecd(fetch_text(OECD_URL, retries=retries, pause=pause))
    except DataError as exc:
        warnings.append(f"Emploi avant 1991 ignoré : {exc}")
    shares: dict[str, dict[int, float]] = {}
    try:
        shares = parse_pwt(fetch_text(PWT_URL, retries=retries, pause=pause))
    except DataError as exc:
        warnings.append(f"Part du travail ignorée : {exc}")
    for code, label in countries.items():
        missing = [INDICATORS[k] for k in INDICATORS if code not in data[k]]
        if missing:
            warnings.append(f"Pays ignoré : {label}, aucune donnée pour {', '.join(missing)}.")
            continue
        years = sorted(set().union(*(data[k][code] for k in INDICATORS)))
        entries[code] = {"label": label, "years": years}
        for k in INDICATORS:
            entries[code][k] = [None if (v := data[k][code].get(y)) is None
                                else round(v, 3 if k == "unemployment" else None) for y in years]
        for key, measure in OECD_MEASURES.items():  # séries brutes, raccordées dans le navigateur
            if code in oecd.get(measure, {}):
                persons = oecd[measure][code]
                entries[code][key] = [None if (v := persons.get(y)) is None else round(v) for y in years]
        if code in shares:
            entries[code]["labor_share"] = [None if (v := shares[code].get(y)) is None else round(v, 6) for y in years]
    if not entries:
        raise DataError("Banque mondiale : aucun pays exploitable.")

    payload = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "Banque mondiale" + (", OCDE" if oecd else "") + (", Penn World Table 11.0" if shares else ""),
        "source_updated": updated,
        "indicators": INDICATORS | ({k: f"DF_SUMTAB {m}" for k, m in OECD_MEASURES.items()} if oecd else {})
        | ({"labor_share": "labsh"} if shares else {}),
        "countries": entries,
        "warnings": warnings,
    }
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return payload
