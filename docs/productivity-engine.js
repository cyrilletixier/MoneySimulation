/* Calculs de la page « Productivité » (navigateur : window.ProductivityEngine ; Node : require).
 *
 * Identité utilisée, exacte chaque année :
 *   PIB par habitant = (PIB / actifs) × (actifs / population)
 *                    = productivité par actif × part des actifs
 * Personnes à charge = population totale − actifs.
 *
 * Population active avant 1990 : la série de la Banque mondiale est prolongée vers le passé par celle de
 * l'OCDE, mise à l'échelle (voir extendLaborForce). Ces années sont marquées « reconstructed ». */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ProductivityEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // définition des actifs -> série du fichier de données
  const BASES = { active: "labor_force", age: "working_age" };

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

  /** Une ligne par année où les trois séries existent ; les autres années sont ignorées. */
  function rows(country, basis) {
    const { values: actives, linkIndex } =
      basis === "active" ? extendLaborForce(country) : { values: country[BASES[basis]], linkIndex: 0 };
    const shares = laborShares(country);
    const out = [];
    country.years.forEach((year, i) => {
      const gdp = country.gdp[i], population = country.population[i], active = actives[i];
      if (!(gdp > 0 && population > 0 && active > 0)) return;
      const dependents = population - active;
      out.push({
        year, gdp, population, active, dependents,
        reconstructed: i < linkIndex,
        productivity: gdp / active,
        perCapita: gdp / population,
        activeShare: active / population,
        dependentsPer100: (100 * dependents) / active,
        laborShare: shares[i] && shares[i].value,
        laborShareEstimated: !!shares[i] && shares[i].estimated,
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

  const AGGREGATES = ["EMU", "WLD"]; // ni la zone euro ni le monde ne sont classés parmi les pays

  /** Classement des pays entre deux années. Modes :
   *   productivity : croissance de la productivité ;
   *   share        : part du PIB revenant aux travailleurs, la dernière année ;
   *   pay          : croissance de ce qui revient aux travailleurs par actif (productivité × part du travail).
   * Les modes share et pay s'arrêtent à la dernière année où la part du travail est publiée.
   * Une évolution dont une borne est « estimated » n'est pas calculée. */
  function ranking(countries, basis, from, to, mode) {
    const all = Object.entries(countries)
      .filter(([code]) => !AGGREGATES.includes(code))
      .map(([code, c]) => ({ code, label: c.label, list: rows(c, basis) }));
    let end = to;
    if (mode !== "productivity") {
      end = Math.max(...all.flatMap((c) => c.list.filter((r) => r.year <= to && r.laborShare).map((r) => r.year)));
    }
    const growth = (a, b) => (a > 0 && b > 0 ? b / a - 1 : null);
    const items = [], missing = [];
    all.forEach(({ code, label, list }) => {
      const a = end > from ? list.find((r) => r.year === from) : undefined;
      const b = list.find((r) => r.year === end);
      const productivity = a && b ? growth(a.productivity, b.productivity) : null;
      const measured = a && b && a.laborShare && b.laborShare && !a.laborShareEstimated && !b.laborShareEstimated;
      const item = {
        code, label, productivity,
        annual: productivity === null ? null : Math.pow(1 + productivity, 1 / (end - from)) - 1,
        level: b ? b.productivity : null,
        share: b ? b.laborShare : null,
        shareEstimated: !!b && b.laborShareEstimated,
        shareChange: measured ? b.laborShare - a.laborShare : null,
        pay: measured ? growth(a.productivity * a.laborShare, b.productivity * b.laborShare) : null,
      };
      (item[mode] === null ? missing : items).push(item);
    });
    items.sort((x, y) => y[mode] - x[mode]);
    return { from, to: end, items, missing };
  }

  return { BASES, extendLaborForce, laborShares, ranking, rows, commonYears, index100, summary };
});
