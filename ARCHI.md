# Architecture

## Composants

| Élément | Rôle |
|---|---|
| `src/portfolio_sim/` | Moteur Python, ligne de commande `portfolio-sim`, export des prix |
| `src/portfolio_sim/providers/` | Sources de données : Yahoo Finance, FRED, CSV, synthétique |
| `docs/` | Site statique ; `docs/engine.js` reprend le calcul du moteur Python |
| `docs/data/prices.json` | Prix lus par le site, régénérés entièrement à chaque publication |
| `src/portfolio_sim/productivity.py` | Export des séries par pays de la Banque mondiale (PIB, population totale, active, 15-64 ans, chômage) de l'OCDE (population active et chômeurs avant 1991) et de la Penn World Table via DataHub (part du travail) |
| `docs/productivite.html`, `docs/productivity.js` | Page « Productivité d'un pays » ; les réglages sont conservés dans l'adresse de la page |
| `docs/productivity-engine.js` | Calculs de cette page (personnes en emploi, production par travailleur, personnes à faire vivre dont les chômeurs, argent disponible par personne) raccord OCDE / Banque mondiale points de vue (toute la production, ou part laissée aux travailleurs) et classement ; seule implémentation, sans équivalent Python |
| `docs/data/productivity.json` | Séries brutes par pays, non versionnées, régénérées entièrement à chaque publication |

## Intégration continue

| Workflow | Déclencheur | Contenu |
|---|---|---|
| `ci.yml` (Tests) | PR et push sur `main` | Qualité : `ruff` et syntaxe JavaScript. Tests : Python 3.10 et 3.12, couverture de 85 % minimum, moteurs JavaScript, parité Python/JS |
| `pages.yml` (Déployer le site) | Push sur `main`, chaque lundi, à la demande | Télécharge tous les prix et les données par pays, puis publie `docs/` |

## Pannes des sources de données

- Toute erreur réseau (délai dépassé, connexion coupée, erreur HTTP) devient une `DataError`, et le téléchargement est retenté (5 essais dans `pages.yml`).
- Prix d'un actif indisponible : l'export échoue et rien n'est publié.
- Inflation ou historique long indisponible : le site est publié sans cette série, avec un avertissement visible dans GitHub Actions.
- Banque mondiale indisponible : le site est publié, la page Productivité indique que les données manquent, avec le même avertissement.
- OCDE indisponible : la page est publiée, l'emploi commence en 1991, avec le même avertissement.
- Part du travail indisponible (DataHub) : la page est publiée sans le point de vue du travailleur, avec le même avertissement.
- Année absente à la source pour un pays : elle est ignorée, jamais interpolée.
- Aucune donnée n'est corrigée à la main : chaque publication retélécharge tout.
