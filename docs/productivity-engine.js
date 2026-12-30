/* Calculs de la page « Productivité » (navigateur : window.ProductivityEngine ; Node : require).
 *
 * Ce que la page suit, chaque année : l'argent disponible par personne.
 *   un travailleur produit P, et fait vivre N personnes, lui compris (N = population / travailleurs) ;
 *   chacun dispose donc de P / N. Exemple : 40 000 produits pour 3 personnes = 13 333 chacun.
 * Travailleurs = personnes en emploi = population active − chômeurs.
 * Personnes à charge = population totale − travailleurs : les chômeurs en font partie.
 *
 * Deux points de vue :
 *   total  : toute la production (PIB) ;
 *   worker : ce qui en reste aux travailleurs. Chaque année, on retire du PIB la part qui ne rémunère pas
 *            le travail : PIB × part du travail. Le partage entre les N personnes est le même.
 *
 * Avant 1990 (population active) et 1991 (chômage), les séries de la Banque mondiale sont prolongées vers le
 * passé par celles de l'OCDE, mises à l'échelle (voir extendLaborForce et unemploymentRates). Ces années sont
 * marquées « reconstructed ». */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ProductivityEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // qui compte comme travailleur -> { values, linkIndex } ; les années avant linkIndex sont reconstituées
  const BASES = {
    employed: (country) => employment(country),
    age: (country) => ({ values: country.working_age, linkIndex: 0 }),
  };

  /** Population active : Banque mondiale, puis OCDE raccordée pour les années antérieures.
   * Les niveaux des deux sources diffèrent (définitions), et la série de l'OCDE change souvent de méthode
   * en 1990 (France, Allemagne réunifiée). Le raccord se fait donc entre la dernière année OCDE d'avant
   * et la première année Banque mondiale, en supposant que la population active a évolué entre ces deux
   * années comme les 15-64 ans. Un seul coefficient par pays : les évolutions de l'OCDE sont conservées. */
  function extendLaborForce(country) {
    const own = country.labor_force, old = country.labor_force_oecd, age = country.working_age;
    const first = own.findIndex((v) => v > 0);
    const last = first - 1;
    const consecutive = first > 0 && country.years[first] - country.years[last] === 1;
    if (!old || !consecutive || !(old[last] > 0 && age[last] > 0 && age[first] > 0)) {
      return { values: own, linkIndex: 0 };
    }
    const ratio = own[first] / (old[last] * (age[first] / age[last]));
    return { values: own.map((v, i) => (i < first ? (old[i] > 0 ? old[i] * ratio : null) : v)), linkIndex: first };
  }

  /** Taux de chômage (entre 0 et 1) : Banque mondiale, puis OCDE (chômeurs / population active) pour les
   * années antérieures. Les deux sources couvrent la première année de la Banque mondiale (1991) : le taux
   * de l'OCDE est multiplié par l'écart constaté cette année-là, donc le raccord ne crée pas de saut. */
  function unemploymentRates(country) {
    const own = country.unemployment.map((v) => (v === null ? null : v / 100));
    const { unemployed_oecd: jobless, labor_force_oecd: force } = country;
    const old = own.map((_, i) => (jobless && force && jobless[i] > 0 && force[i] > 0 ? jobless[i] / force[i] : null));
    const first = own.findIndex((v) => v > 0);
    if (first < 1 || !old[first]) return { values: own, linkIndex: 0 };
    const ratio = own[first] / old[first];
    return { values: own.map((v, i) => (i < first ? old[i] && old[i] * ratio : v)), linkIndex: first };
  }

  /** Personnes en emploi = population active × (1 − taux de chômage). */
  function employment(country) {
    const force = extendLaborForce(country), rate = unemploymentRates(country);
    const known = (i) => force.values[i] > 0 && rate.values[i] !== null;
    return {
      values: country.years.map((_, i) => (known(i) ? force.values[i] * (1 - rate.values[i]) : null)),
      unemployed: country.years.map((_, i) => (known(i) ? force.values[i] * rate.values[i] : null)),
      linkIndex: Math.max(force.linkIndex, rate.linkIndex),
    };
  }

  /** Part du travail dans le PIB. La Penn World Table prolonge à l'identique, vers le passé et vers le
   * présent, la première et la dernière valeur observées (Allemagne avant 1980, Inde après 2019) :
   * ces années sont marquées « estimated », car elles ne disent rien de l'évolution. */
  function laborShares(country) {
    const v = country.labor_share || country.years.map(() => null);
    const known = v.map((x, i) => (x > 0 ? i : -1)).filter((i) => i >= 0);
    let first = 0, last = known.length - 1;
    while (first < last && v[known[first + 1]] === v[known[0]]) first++;
    while (last > first && v[known[last - 1]] === v[known[known.length - 1]]) last--;
    // deux valeurs égales de suite peuvent être une coïncidence, trois non
    if (first < 2) first = 0;
    if (known.length - 1 - last < 2) last = known.length - 1;
    return v.map((x, i) => (x > 0 ? { value: x, estimated: i < known[first] || i > known[last] } : null));
  }

  /** Une ligne par année où toutes les séries nécessaires existent ; les autres années sont ignorées.
   * `output` est la production retenue selon le point de vue ; productivity et perCapita en découlent.
   * perCapita est la production partagée entre toutes les personnes que les travailleurs font vivre.
   * reconstructed : nombre de travailleurs reconstitué ; shareEstimated : part du travail non observée. */
  function rows(country, basis, view = "total") {
    const { values: workers, unemployed, linkIndex } = BASES[basis](country);
    const shares = laborShares(country);
    const out = [];
    country.years.forEach((year, i) => {
      const gdp = country.gdp[i], population = country.population[i], active = workers[i];
      if (!(gdp > 0 && population > 0 && active > 0)) return;
      const share = shares[i];
      if (view === "worker" && !share) return;
      const output = view === "worker" ? gdp * share.value : gdp;
      const dependents = population - active;
      out.push({
        year, output, population, active, dependents,
        unemployed: unemployed ? unemployed[i] : null, // compris dans dependents
        reconstructed: i < linkIndex,
        productivity: output / active,
        perCapita: output / population,
        supported: population / active, // personnes qu'un travailleur fait vivre, lui compris
        laborShare: share && share.value,
        shareEstimated: view === "worker" && share.estimated,
      });
    });
    return out;
  }

  /** Années communes à plusieurs pays (listes de lignes), triées. */
  function commonYears(lists) {
    if (!lists.length) return [];
    const sets = lists.map((l) => new Set(l.map((r) => r.year)));
    return lists[0].map((r) => r.year).filter((y) => sets.every((s) => s.has(y)));
  }

  /** Bilan entre la première et la dernière ligne. */
  function summary(list) {
    const a = list[0], b = list[list.length - 1];
    const years = b.year - a.year;
    const change = (k) => {
      const total = b[k] / a[k] - 1;
      return { total, annual: Math.pow(1 + total, 1 / years) - 1 };
    };
    return {
      from: a, to: b, years,
      productivity: change("productivity"),
      perCapita: change("perCapita"),
      supported: change("supported"),
      // argent disponible la dernière année si un travailleur faisait toujours vivre autant de personnes qu'au départ
      heldConstant: b.productivity / a.supported,
    };
  }

  const AGGREGATES = ["EMU", "WLD"]; // ni la zone euro ni le monde ne sont classés parmi les pays

  /** Classement des pays par croissance entre deux années, selon le point de vue. `measure` :
   * perCapita (argent disponible par personne) ou productivity (production par travailleur).
   * `estimated` : une des deux bornes repose sur une part du travail non observée. */
  function ranking(countries, basis, view, from, to, measure = "perCapita") {
    const items = [], missing = [];
    Object.entries(countries).forEach(([code, c]) => {
      if (AGGREGATES.includes(code)) return;
      const list = rows(c, basis, view).filter((r) => r.year === from || r.year === to);
      if (list.length < 2) return missing.push({ code, label: c.label });
      const { total, annual } = summary(list)[measure];
      items.push({
        code, label: c.label, total, annual,
        levels: list.map((r) => r[measure]),
        supported: list.map((r) => r.supported),
        estimated: list.some((r) => r.shareEstimated),
      });
    });
    items.sort((a, b) => b.total - a.total);
    return { items, missing };
  }

  return { BASES, extendLaborForce, unemploymentRates, laborShares, ranking, rows, commonYears, summary };
});
