/* Page « Productivité » : lit data/productivity.json, calcule (productivity-engine.js) et affiche. */
(function () {
  "use strict";

  const E = window.ProductivityEngine;
  const $ = (id) => document.getElementById(id);
  const COLORS = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];
  const SELECTS = ["country", "vs1", "vs2", "vs3"]; // une couleur fixe par sélecteur

  const num = (x, d = 0) => x.toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
  const pct = (x, d = 1) =>
    (x * 100).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d, signDisplay: "exceptZero" }) + " %";
  const millions = (x) => num(x / 1e6, 1) + " M";
  const signClass = (x) => (x > 0 ? "pos" : x < 0 ? "neg" : "");

  function el(tag, attrs = {}, ...children) {
    const n = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
    n.append(...children);
    return n;
  }

  let data = null;
  let current = null; // { code, list } affiché, pour l'export CSV
  // années demandées ; vides = toute la période disponible
  let wanted = { from: "", to: "" };

  init();

  async function init() {
    try {
      const resp = await fetch("data/productivity.json", { cache: "no-cache" });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      data = await resp.json();
    } catch (err) {
      showStatus(
        "Les données par pays ne sont pas disponibles : le dernier téléchargement depuis la Banque mondiale a échoué. " +
          "En local, lancez d'abord « portfolio-sim export-productivity »."
      );
      return;
    }
    const sorted = Object.entries(data.countries).sort((a, b) => a[1].label.localeCompare(b[1].label, "fr"));
    SELECTS.forEach((id, i) => {
      if (i) $(id).append(el("option", { value: "" }, "Aucun"));
      sorted.forEach(([code, c]) => $(id).append(el("option", { value: code }, c.label)));
    });
    const day = (s) => new Date(s).toLocaleDateString("fr-FR", { timeZone: "UTC" });
    $("data-note").textContent =
      `Données : ${data.source} (${Object.values(data.indicators).join(", ")}), ` +
      (data.source_updated ? `mises à jour par la Banque mondiale le ${day(data.source_updated)}, ` : "") +
      `téléchargées le ${day(data.generated)}.`;
    readHash();
    $("form").addEventListener("submit", (e) => e.preventDefault());
    $("form").addEventListener("change", (e) => {
      if (e.target.id === "from" || e.target.id === "to") wanted[e.target.id] = e.target.value;
      recalc();
    });
    $("export-csv").addEventListener("click", exportCsv);
    $("copy-link").addEventListener("click", copyLink);
    recalc();
  }

  // ---------- réglages dans l'adresse de la page ----------
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const known = (c) => (data.countries[c] ? c : "");
    const first = data.countries.FRA ? "FRA" : Object.keys(data.countries)[0];
    $("country").value = known(p.get("c")) || first;
    const vs = p.has("v") ? p.get("v").split(",") : ["DEU", "USA", ""];
    [1, 2, 3].forEach((i) => ($("vs" + i).value = known(vs[i - 1])));
    $("basis").value = E.BASES[p.get("b")] ? p.get("b") : "active";
    wanted = { from: p.get("s") || "", to: p.get("e") || "" };
  }

  function saveHash() {
    const p = new URLSearchParams();
    p.set("c", $("country").value);
    p.set("v", [1, 2, 3].map((i) => $("vs" + i).value).join(","));
    p.set("b", $("basis").value);
    if (wanted.from) p.set("s", wanted.from);
    if (wanted.to) p.set("e", wanted.to);
    history.replaceState(null, "", "#" + p.toString());
  }

  // ---------- calcul ----------
  function showStatus(msg) {
    $("status").textContent = msg;
    $("status").hidden = false;
    $("output").hidden = true;
  }

  function fillYears(id, years, fallback) {
    $(id).replaceChildren(...years.map((y) => el("option", { value: y }, String(y))));
    const w = Number(wanted[id]);
    // une année demandée hors période est ramenée à la borne la plus proche
    $(id).value = wanted[id] ? years.reduce((a, b) => (Math.abs(b - w) < Math.abs(a - w) ? b : a)) : fallback;
  }

  function recalc() {
    saveHash();
    const basis = $("basis").value;
    const seen = new Set();
    let series = [];
    SELECTS.forEach((id, i) => {
      const code = $(id).value;
      if (!code || seen.has(code)) return;
      seen.add(code);
      const c = data.countries[code];
      series.push({ code, label: c.label, color: COLORS[i], list: E.rows(c, basis) });
    });
    const years = E.commonYears(series.map((s) => s.list));
    if (years.length < 2) return showStatus("Ces pays n'ont pas assez d'années en commun dans les données.");
    fillYears("from", years.slice(0, -1), years[0]);
    fillYears("to", years.slice(1), years[years.length - 1]);
    const from = Number($("from").value), to = Number($("to").value);
    const latest = series.reduce((a, b) => (b.list[0].year > a.list[0].year ? b : a));
    const limited = series.some((c) => c.list[0].year < latest.list[0].year);
    $("range-hint").textContent = `Données disponibles de ${years[0]} à ${years[years.length - 1]} pour cette sélection` +
      (limited ? ` (début limité par : ${latest.label}).` : ".");
    if (from >= to) return showStatus("L'année de fin doit être postérieure à l'année de départ.");

    const kept = new Set(years.filter((y) => y >= from && y <= to));
    series = series.map((s) => ({ ...s, list: s.list.filter((r) => kept.has(r.year)) }));
    const main = series[0];
    const s = E.summary(main.list);
    current = main;
    $("status").hidden = true;
    $("output").hidden = false;
    renderKpis(s);
    $("reading").textContent = reading(main.label, s, basis);
    const x = main.list.map((r) => r.year);
    // rang de la première année mesurée : avant, le tracé est en pointillés
    const measuredFrom = (list) => list.filter((r) => r.reconstructed).length;
    const lines = (fn) => series.map((c) => ({ label: c.label, color: c.color, values: fn(c.list), from: measuredFrom(c.list) }));
    const recon = series.filter((c) => measuredFrom(c.list));
    $("recon-note").hidden = !recon.length;
    if (recon.length) {
      $("recon-note").textContent = `En pointillés : population active reconstituée avec les données de l'OCDE (${recon
        .map((c) => `${c.label} jusqu'en ${c.list[measuredFrom(c.list) - 1].year}`).join(", ")}). Approximation, à lire en tendance.`;
    }
    drawLines("prod", x, lines((l) => E.index100(l.map((r) => r.productivity))), 100, "Productivité par actif, base 100");
    drawLines("dep", x, lines((l) => l.map((r) => r.dependentsPer100)), null, "Personnes à charge pour 100 actifs");
    $("title-decomp").textContent = `D'où vient le niveau de vie : ${main.label}`;
    const part = (label, color, key) => ({
      label, color, values: E.index100(main.list.map((r) => r[key])),
      from: key === "perCapita" ? 0 : measuredFrom(main.list), // le PIB par habitant ne dépend pas des actifs
    });
    drawLines("decomp", x, [
      part("PIB par habitant", COLORS[0], "perCapita"),
      part("Productivité par actif", COLORS[1], "productivity"),
      part("Part des actifs", COLORS[2], "activeShare"),
    ], 100, `Décomposition du PIB par habitant, ${main.label}, base 100`);
    renderTable(main);
  }

  // ---------- rendu ----------
  function renderKpis(s) {
    const kpi = (k, v, sub, cls = "") =>
      el("div", { class: "kpi" }, el("div", { class: "k" }, k), el("div", { class: "v " + cls }, v), el("div", { class: "s" }, sub));
    const rate = (c) => `${pct(c.annual, 2)} par an`;
    $("kpis").replaceChildren(
      kpi("Productivité par actif", pct(s.productivity.total), rate(s.productivity), signClass(s.productivity.total)),
      kpi("PIB par habitant", pct(s.perCapita.total), rate(s.perCapita), signClass(s.perCapita.total)),
      kpi("À charge pour 100 actifs", num(s.to.dependentsPer100), `contre ${num(s.from.dependentsPer100)} en ${s.from.year}`),
      kpi("Actifs / à charge", `${num(s.to.active / 1e6, 1)} / ${millions(s.to.dependents)}`,
        `${pct(s.to.active / s.from.active - 1)} / ${pct(s.to.dependents / s.from.dependents - 1)} depuis ${s.from.year}`)
    );
  }

  function reading(label, s, basis) {
    const who = basis === "age" ? "personne de 15 à 64 ans" : "actif";
    const move = (x) => (x >= 0 ? "augmenté" : "diminué") + " de " + num(Math.abs(x) * 100, 1) + " %";
    const burden = s.required > 0
      ? `La part des actifs dans la population a baissé : il fallait ${num(s.required * 100, 1)} % de productivité en plus pour seulement maintenir le PIB par habitant.`
      : `La part des actifs dans la population a progressé, ce qui a ajouté ${num(s.activeShare.total * 100, 1)} % au PIB par habitant, en plus de l'effet de la productivité.`;
    return `${label}, ${s.from.year}-${s.to.year} : la production par ${who} a ${move(s.productivity.total)}. ` +
      `${burden} Au total, le PIB par habitant a ${move(s.perCapita.total)}.`;
  }

  function sourceOf(r) {
    return r.reconstructed ? "OCDE, raccordée" : "Banque mondiale";
  }

  const COLUMNS = [
    ["Année", (r) => String(r.year), (r) => r.year],
    ["Population", (r) => millions(r.population), (r) => r.population],
    ["Actifs", (r) => millions(r.active), (r) => r.active],
    ["À charge", (r) => millions(r.dependents), (r) => r.dependents],
    ["À charge pour 100 actifs", (r) => num(r.dependentsPer100, 1), (r) => r.dependentsPer100],
    ["Source des actifs", sourceOf, sourceOf],
    ["PIB par actif ($ 2015)", (r) => num(r.productivity), (r) => r.productivity],
    ["PIB par habitant ($ 2015)", (r) => num(r.perCapita), (r) => r.perCapita],
  ];

  function renderTable(main) {
    $("title-table").textContent = `Détail par année : ${main.label}`;
    $("table").replaceChildren(
      el("thead", {}, el("tr", {}, ...COLUMNS.map((c) => el("th", { scope: "col" }, c[0])))),
      el("tbody", {}, ...main.list.map((r) => el("tr", {}, ...COLUMNS.map((c) => el("td", {}, c[1](r))))))
    );
  }

  // ---------- graphique en lignes (SVG) ----------
  function ticksFor(lo, hi) {
    const raw = (hi - lo) / 4 || 1;
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((f) => f * pow).find((v) => v >= raw);
    const out = [];
    for (let k = Math.floor(lo / step); k * step < hi + step * 0.999; k++) out.push(k * step);
    return out;
  }

  function drawLines(id, years, series, base, title) {
    const host = $("chart-" + id);
    // le tracé suit la largeur réelle : le texte garde sa taille sur téléphone
    const W = Math.max(300, host.clientWidth), H = W < 520 ? 240 : 290;
    const m = { l: 44, r: 46, t: 12, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const all = series.flatMap((s) => s.values).concat(base === null ? [] : [base]);
    const ticks = ticksFor(Math.min(...all), Math.max(...all));
    const y0 = ticks[0], y1 = ticks[ticks.length - 1];
    const first = years[0], last = years[years.length - 1];
    const X = (y) => m.l + ((y - first) / (last - first)) * iw;
    const Y = (v) => m.t + ih - ((v - y0) / (y1 - y0)) * ih;

    const NS = "http://www.w3.org/2000/svg";
    const s = (tag, attrs, text) => {
      const n = document.createElementNS(NS, tag);
      Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v));
      if (text !== undefined) n.textContent = text;
      return n;
    };
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", tabindex: "0", "aria-label": `${title}, de ${first} à ${last}` });
    ticks.forEach((v) => {
      svg.append(
        s("line", { class: v === base ? "base" : "grid", x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }),
        s("text", { class: "tick", x: m.l - 8, y: Y(v) + 4, "text-anchor": "end" }, num(v, Number.isInteger(v) ? 0 : 1))
      );
    });
    const stride = Math.max(1, Math.ceil((last - first + 1) / (W < 520 ? 5 : 9)));
    for (let y = first; y <= last; y += stride) {
      svg.append(s("text", { class: "tick", x: X(y), y: H - 6, "text-anchor": "middle" }, y));
    }
    series.forEach((c) => {
      const points = years.map((y, i) => `${X(y).toFixed(1)},${Y(c.values[i]).toFixed(1)}`);
      const trace = (cls, pts) => {
        if (pts.length > 1) svg.append(s("polyline", { class: cls, points: pts.join(" "), style: `stroke:${c.color}` }));
      };
      trace("serie reconstructed", c.from ? points.slice(0, c.from + 1) : []);
      trace("serie", points.slice(c.from));
    });
    // dernière valeur au bout de chaque ligne, sauf si deux étiquettes se touchent
    const ends = series.map((c) => c.values[c.values.length - 1]).sort((a, b) => b - a);
    ends.forEach((v, i) => {
      if (i && Y(v) - Y(ends[i - 1]) < 13) return;
      svg.append(s("text", { class: "end", x: W - m.r + 6, y: Y(v) + 4 }, num(v)));
    });
    const hover = s("line", { class: "hover-line", y1: m.t, y2: m.t + ih, visibility: "hidden" });
    svg.append(hover, s("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" }));
    const tip = el("div", { class: "tooltip", hidden: "" });
    host.replaceChildren(svg, tip);
    const key = (c) => el("i", { class: "line", style: `background:${c.color}` });
    $("legend-" + id).replaceChildren(...series.map((c) => el("span", {}, key(c), c.label)));

    let at = years.length - 1;
    function show(i) {
      at = i;
      const gx = X(years[i]);
      hover.setAttribute("x1", gx);
      hover.setAttribute("x2", gx);
      hover.setAttribute("visibility", "visible");
      tip.replaceChildren(
        el("div", { class: "d" }, String(years[i])),
        ...series.map((c) => el("div", { class: "r" },
          el("span", {}, el("i", { style: `background:${c.color}` }), c.label), el("b", {}, num(c.values[i], 1))))
      );
      tip.hidden = false;
      const flip = gx > W * 0.55;
      tip.style.left = flip ? "auto" : gx + 12 + "px";
      tip.style.right = flip ? W - gx + 12 + "px" : "auto";
      tip.style.top = "8px";
    }
    function hide() {
      hover.setAttribute("visibility", "hidden");
      tip.hidden = true;
    }
    function point(e) {
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) * W) / rect.width;
      show(years.reduce((b, y, i) => (Math.abs(X(y) - px) < Math.abs(X(years[b]) - px) ? i : b), 0));
    }
    svg.addEventListener("pointermove", point);
    svg.addEventListener("pointerdown", point);
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("focus", () => show(at));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!d) return;
      e.preventDefault();
      show(Math.min(years.length - 1, Math.max(0, at + d)));
    });
  }

  let resizeTimer = null, lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    if (!data || window.innerWidth === lastWidth) return;
    lastWidth = window.innerWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(recalc, 150);
  });
  window.addEventListener("hashchange", () => {
    if (!data) return;
    readHash();
    recalc();
  });

  // ---------- export / partage ----------
  function exportCsv() {
    if (!current) return;
    const cell = (x) => typeof x === "string" ? x : String(Math.round(x * 100) / 100).replace(".", ",");
    const lines = [
      COLUMNS.map((c) => c[0]).join(";"),
      ...current.list.map((r) => COLUMNS.map((c) => cell(c[2](r))).join(";")),
    ];
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `productivite-${current.code}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function copyLink() {
    const btn = $("copy-link");
    try {
      await navigator.clipboard.writeText(location.href);
      btn.textContent = "Lien copié";
    } catch (e) {
      btn.textContent = "Copiez l'adresse du navigateur";
    }
    setTimeout(() => (btn.textContent = "Copier le lien"), 2000);
  }
})();
