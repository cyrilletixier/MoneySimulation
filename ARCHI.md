# Architecture

## Composants

| Élément | Rôle |
|---|---|
| `src/portfolio_sim/` | Moteur Python, ligne de commande `portfolio-sim`, export des prix |
| `src/portfolio_sim/providers/` | Sources de données : Yahoo Finance, FRED, CSV, synthétique |
| `docs/` | Site statique ; `docs/engine.js` reprend le calcul du moteur Python |
| `docs/data/prices.json` | Prix lus par le site, régénérés entièrement à chaque publication |

## Intégration continue

| Workflow | Déclencheur | Contenu |
|---|---|---|
| `ci.yml` (Tests) | PR et push sur `main` | Qualité : `ruff` et syntaxe JavaScript. Tests : Python 3.10 et 3.12, couverture de 85 % minimum, moteur JavaScript, parité Python/JS |
| `pages.yml` (Déployer le site) | Push sur `main`, chaque lundi, à la demande | Télécharge tous les prix, puis publie `docs/` |

## Pannes des sources de données

- Toute erreur réseau (délai dépassé, connexion coupée, erreur HTTP) devient une `DataError`, et le téléchargement est retenté (5 essais dans `pages.yml`).
- Prix d'un actif indisponible : l'export échoue et rien n'est publié.
- Inflation ou historique long indisponible : le site est publié sans cette série, avec un avertissement visible dans GitHub Actions.
- Aucune donnée n'est corrigée à la main : chaque publication retélécharge tout.
