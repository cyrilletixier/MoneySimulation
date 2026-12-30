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
  working_age: [29388216, 38590906, 39636853, 42249374],
};

test("rows : une année incomplète est ignorée, jamais interpolée", () => {
  assert.deepEqual(P.rows(france, "active").map((r) => r.year), [1992, 2000, 2025]);
  assert.deepEqual(P.rows(france, "age").map((r) => r.year), [1960, 1992, 2000, 2025]);
});

test("rows : actifs + personnes à charge = population", () => {
  const r = P.rows(france, "active")[0];
  assert.equal(r.active + r.dependents, r.population);
  approx(r.dependentsPer100, 126.6039, 1e-3);
  approx(r.productivity, 64542.5, 1);
});

test("summary : productivité × part des actifs = PIB par habitant", () => {
  const s = P.summary(P.rows(france, "active"));
  assert.equal(s.years, 33);
  approx((1 + s.productivity.total) * (1 + s.activeShare.total), 1 + s.perCapita.total);
  approx(Math.pow(1 + s.productivity.annual, 33), 1 + s.productivity.total);
  approx(s.productivity.total, 0.3286, 1e-3);
});

test("summary : productivité requise quand les charges augmentent", () => {
  const c = { years: [2000, 2010], gdp: [100, 100], population: [100, 100], labor_force: [50, 40] };
  const s = P.summary(P.rows(c, "active"));
  approx(s.required, 0.25);
  approx(s.productivity.total, 0.25);
  approx(s.perCapita.total, 0);
});

test("commonYears et index100", () => {
  assert.deepEqual(P.commonYears([[{ year: 1 }, { year: 2 }, { year: 3 }], [{ year: 2 }, { year: 3 }, { year: 4 }]]), [2, 3]);
  assert.deepEqual(P.commonYears([]), []);
  assert.deepEqual(P.index100([50, 75]), [100, 150]);
});
