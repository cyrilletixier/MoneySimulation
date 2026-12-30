import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const P = require("../../docs/productivity-engine.js");
const approx = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// Valeurs réelles de la Banque mondiale pour la France
const france = {
  label: "France",
  years: [1960, 1992, 2000, 2025],
  gdp: [510927948959, 1676098974379, 2025858476151, 2743239233773],
  population: [47412964, 58846584, 60918661, 68720337],
  labor_force: [null, 25968918, 27313657, 31991485],
  unemployment: [null, 10.203, 10.218, 7.542],
  working_age: [29388216, 38590906, 39636853, 42249374],
};

test("rows : une année incomplète est ignorée, jamais interpolée", () => {
  assert.deepEqual(P.rows(france, "employed").map((r) => r.year), [1992, 2000, 2025]);
  assert.deepEqual(P.rows(france, "age").map((r) => r.year), [1960, 1992, 2000, 2025]);
});

test("rows : travailleurs + personnes à charge = population, les chômeurs sont à charge", () => {
  const r = P.rows(france, "employed")[0];
  assert.equal(r.active + r.dependents, r.population);
  approx(r.active + r.unemployed, 25968918, 1e-6); // population active
  assert.ok(r.unemployed < r.dependents);
  approx(r.supported, 2.266039 / (1 - 0.10203), 1e-5);
  approx(r.productivity, 64542.5 / (1 - 0.10203), 1);
  approx(r.perCapita, 1676098974379 / 58846584); // inchangé : la production est partagée entre tous
});

test("argent par personne = production d'un travailleur / personnes qu'il fait vivre", () => {
  // 40 000 produits par travailleur, 3 personnes à faire vivre : 13 333 chacun
  const c = { years: [2000, 2010], gdp: [4e6, 4e6], population: [300, 200], labor_force: [100, 100], unemployment: [0, 0] };
  const [a] = P.rows(c, "employed");
  assert.equal(a.productivity, 40000);
  assert.equal(a.supported, 3);
  approx(a.perCapita, 40000 / 3);
  const s = P.summary(P.rows(c, "employed"));
  approx(s.productivity.total, 0); // même production,
  approx(s.perCapita.total, 0.5); // mais moins de personnes à charge
  approx(s.heldConstant, 40000 / 3);
});

test("summary : évolution réelle de la France", () => {
  const s = P.summary(P.rows(france, "employed"));
  assert.equal(s.years, 33);
  approx((1 + s.productivity.total) / (1 + s.supported.total), 1 + s.perCapita.total);
  approx(Math.pow(1 + s.productivity.annual, 33), 1 + s.productivity.total);
  approx(s.productivity.total, (1.3286 * (1 - 0.10203)) / (1 - 0.07542) - 1, 1e-3);
});

test("commonYears", () => {
  assert.deepEqual(P.commonYears([[{ year: 1 }, { year: 2 }, { year: 3 }], [{ year: 2 }, { year: 3 }, { year: 4 }]]), [2, 3]);
  assert.deepEqual(P.commonYears([]), []);
});

// France, valeurs réelles, sauf PIB, population et population active de 1989 et 1991 (Banque mondiale), arrondis
const longue = {
  years: [1959, 1960, 1989, 1990, 1991],
  gdp: [null, 510927948959, 1, 1630899060963, 1647e9],
  population: [null, 47412964, 58000000, 58261012, 58560000],
  labor_force: [null, null, null, 25871210, 25940000],
  labor_force_oecd: [18836000, 18838000, 23786000, 24953460, 25020350],
  unemployed_oecd: [263000, 243000, 2042588, 1937207, 2063018],
  unemployment: [null, null, null, null, 9.134],
  working_age: [null, 29388216, 38225189, 38381939, 38490000],
};

test("extendLaborForce : raccord sans saut, évolutions de l'OCDE conservées", () => {
  const { values, linkIndex } = P.extendLaborForce(longue);
  assert.equal(linkIndex, 3);
  assert.equal(values[3], 25871210);
  approx(values[3] / values[2], 38381939 / 38225189); // évolue comme les 15-64 ans au raccord
  approx(values[2] / values[1], 23786000 / 18838000);
  approx(values[1] / 1e6, 20.41, 0.01);
  assert.deepEqual(P.rows(longue, "employed").map((r) => [r.year, r.reconstructed]), [[1960, true], [1989, true], [1990, true], [1991, false]]);
  assert.ok(P.rows(longue, "age").every((r) => !r.reconstructed));
});

test("extendLaborForce : pas de raccord sans l'année qui précède, ni sans données OCDE", () => {
  const trou = { ...longue, labor_force_oecd: [18836000, 18838000, null, 24953460, 25020350] };
  assert.equal(P.extendLaborForce(trou).values, trou.labor_force);
  const { labor_force_oecd, unemployed_oecd, ...sans } = longue;
  assert.deepEqual(P.rows(sans, "employed").map((r) => r.year), [1991]); // chômage inconnu en 1990
});

test("unemploymentRates : raccord en 1991 sur l'écart entre les deux sources", () => {
  const { values, linkIndex } = P.unemploymentRates(longue);
  assert.equal(linkIndex, 4);
  approx(values[4], 0.09134);
  approx(values[3] / values[4], 1937207 / 24953460 / (2063018 / 25020350)); // évolution de l'OCDE conservée
  approx(values[3], 0.086, 1e-4);
  approx(values[1], 0.0143, 1e-4);
  const sans1960 = { ...longue, unemployed_oecd: [null, null, 2042588, 1937207, 2063018] };
  assert.deepEqual(P.rows(sans1960, "employed").map((r) => r.year), [1989, 1990, 1991]);
  const sans1991 = { ...longue, unemployed_oecd: [263000, 243000, 2042588, 1937207, null] };
  assert.deepEqual(P.rows(sans1991, "employed").map((r) => r.year), [1991]);
});

const pays = (label, gdp, share) => ({
  label, years: [2000, 2001, 2002, 2003], gdp, population: [200, 200, 200, 200], labor_force: [100, 100, 100, 100], unemployment: [0, 0, 0, 0], labor_share: share,
});

test("laborShares : les valeurs prolongées à l'identique sont marquées, pas la dernière observée", () => {
  const flags = (s) => P.laborShares({ years: s.map((_, i) => i), labor_share: s }).map((x) => x && x.estimated);
  assert.deepEqual(flags([0.69, 0.69, 0.69, 0.7, 0.71]), [true, true, false, false, false]);
  assert.deepEqual(flags([0.5, 0.6, 0.55, 0.55, 0.55, null]), [false, false, false, true, true, null]);
  assert.deepEqual(flags([0.6, 0.6, 0.7]), [false, false, false]);
  assert.deepEqual(P.laborShares({ years: [1, 2] }), [null, null]);
});

test("rows : le point de vue du travailleur retire chaque année la part qui ne lui revient pas", () => {
  const c = pays("A", [100, 110, 120, 200], [0.6, 0.55, 0.5, null]);
  const l = P.rows(c, "employed", "worker");
  assert.deepEqual(l.map((r) => r.year), [2000, 2001, 2002]); // 2003 : part inconnue
  approx(l[0].productivity, 0.6);
  approx(l[2].productivity, 0.6); // +20 % de production, entièrement absorbés par la baisse de la part
  const s = P.summary(l);
  approx(s.productivity.total, 0);
  approx((1 + s.productivity.total) / (1 + s.supported.total), 1 + s.perCapita.total);
  approx(P.summary(P.rows(c, "employed").slice(0, 3)).productivity.total, 0.2);
});

test("ranking : l'ordre dépend du point de vue, agrégats exclus", () => {
  const c = {
    A: pays("A", [100, 110, 120, 200], [0.6, 0.55, 0.5, null]),
    B: pays("B", [100, 105, 110, 120], [0.5, 0.52, 0.55, null]),
    C: pays("C", [100, 105, 130, 140], [0.7, 0.7, 0.7, null]),
    D: pays("D", [null, 105, 130, 140], [0.4, 0.41, 0.42, null]),
    WLD: pays("Monde", [100, 100, 100, 900], [0.9, 0.8, 0.95, null]),
  };
  const codes = (r) => r.items.map((x) => x.code).join("");
  const total = P.ranking(c, "employed", "total", 2000, 2002);
  assert.equal(codes(total), "CAB");
  assert.deepEqual(total.missing, [{ code: "D", label: "D" }]);
  assert.ok(total.items.every((x) => !x.estimated));
  const worker = P.ranking(c, "employed", "worker", 2000, 2002);
  assert.equal(codes(worker), "CBA");
  assert.deepEqual(worker.items.map((x) => x.estimated), [true, false, false]);
  approx(worker.items[1].total, 1.1 * 1.1 - 1);
});

test("ranking : par personne supportée, l'actif compris", () => {
  const c = {
    A: { label: "A", years: [2000, 2010], gdp: [100, 120], population: [100, 100], labor_force: [50, 60], unemployment: [0, 0] }, // 2 puis 1,67 personnes
    B: { label: "B", years: [2000, 2010], gdp: [100, 110], population: [100, 100], labor_force: [50, 50], unemployment: [0, 0] },
  };
  const parActif = P.ranking(c, "employed", "total", 2000, 2010, "productivity");
  assert.deepEqual(parActif.items.map((x) => x.code), ["B", "A"]);
  const [a] = P.ranking(c, "employed", "total", 2000, 2010).items;
  assert.equal(a.code, "A");
  assert.equal(a.supported[0], 2);
  approx(a.levels[1], 120 / 60 / a.supported[1]);
  approx(a.total, 0.2);
});
