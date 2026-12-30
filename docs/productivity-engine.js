/* Calculs de la page « Productivité » (navigateur : window.ProductivityEngine ; Node : require).
 *
 * Identité utilisée, exacte chaque année :
 *   PIB par habitant = (PIB / actifs) × (actifs / population)
 *                    = productivité par actif × part des actifs
 * Personnes à charge = population totale − actifs. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ProductivityEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // définition des actifs -> série du fichier de données
  const BASES = { active: "labor_force", age: "working_age" };

  /** Une ligne par année où les trois séries existent ; les autres années sont ignorées. */
  function rows(country, basis) {
    const actives = country[BASES[basis]];
    const out = [];
    country.years.forEach((year, i) => {
      const gdp = country.gdp[i], population = country.population[i], active = actives[i];
      if (!(gdp > 0 && population > 0 && active > 0)) return;
      const dependents = population - active;
      out.push({
        year, gdp, population, active, dependents,
        productivity: gdp / active,
        perCapita: gdp / population,
        activeShare: active / population,
        dependentsPer100: (100 * dependents) / active,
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

  /** Valeurs ramenées à 100 la première année. */
  const index100 = (values) => values.map((v) => (100 * v) / values[0]);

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
      activeShare: change("activeShare"),
      // gain de productivité qu'il fallait pour garder le même PIB par habitant, vu l'évolution des charges
      required: a.activeShare / b.activeShare - 1,
    };
  }

  return { BASES, rows, commonYears, index100, summary };
});
