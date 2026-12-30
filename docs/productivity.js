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
    // sans part du travail (source en panne), seule la production totale est proposée
    $("view").querySelector("[value=worker]").disabled = !hasShare();
    readHash();
    $("form").addEventListener("submit", (e) => e.preventDefault());
    $("form").addEventListener("change", (e) => {
      if (e.target.id === "from" || e.target.id === "to") wanted[e.target.id] = e.target.value;
      recalc();
    });
    $("rank").addEventListener("change", recalc);
    $("export-csv").addEventListener("click", exportCsv);
    $("copy-link").addEventListener("click", copyLink);
    recalc();
  }

  const hasShare = () => Object.values(data.countries).some((c) => c.labor_share);

  // textes propres à chaque point de vue
  const VIEWS = {
    total: {
      productivity: "Productivité par actif",
      perCapita: "PIB par habitant",
      perActive: "PIB par actif",
      perCapitaShort: "PIB par habitant",
      note: "PIB hors inflation divisé par le nombre d'actifs, base 100 la première année.",
      rank: "Hausse du PIB par actif",
    },
    worker: {
      productivity: "Productivité du travailleur",
      perCapita: "Revenu du travail par habitant",
      perActive: "Reste au travailleur, par actif",
      perCapitaShort: "revenu du travail par habitant",
      note: "Chaque année, on retire du PIB la part qui ne revient pas aux travailleurs, puis on divise par le nombre d'actifs. Hors inflation, base 100 la première année.",
      rank: "Hausse de ce qui reste au travailleur, par actif",
    },
  };

  // ---------- réglages dans l'adresse de la page ----------
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const known = (c) => (data.countries[c] ? c : "");
    const first = data.countries.FRA ? "FRA" : Object.keys(data.countries)[0];
    $("country").value = known(p.get("c")) || first;
    const vs = p.has("v") ? p.get("v").split(",") : ["DEU", "USA", ""];
    [1, 2, 3].forEach((i) => ($("vs" + i).value = known(vs[i - 1])));
    $("view").value = p.get("p") === "worker" && hasShare() ? "worker" : "total";
    $("rank").value = p.get("k") === "perCapita" ? "perCapita" : "productivity";
    $("basis").value = E.BASES[p.get("b")] ? p.get("b") : "active";
    wanted = { from: p.get("s") || "", to: p.get("e") || "" };
  }

  function saveHash() {
    const p = new URLSearchParams();
    p.set("c", $("country").value);
    p.set("v", [1, 2, 3].map((i) => $("vs" + i).value).join(","));
    p.set("b", $("basis").value);
    if ($("view").value === "worker") p.set("p", "worker");
    if ($("rank").value === "perCapita") p.set("k", "perCapita");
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
    const basis = $("basis").value, view = $("view").value, words = VIEWS[view];
    const seen = new Set();
    let series = [];
    SELECTS.forEach((id, i) => {
      const code = $(id).value;
      if (!code || seen.has(code)) return;
      seen.add(code);
      const c = data.countries[code];
      series.push({ code, label: c.label, color: COLORS[i], list: E.rows(c, basis, view) });
    });
    if (!series[0].list.length) return showStatus(`La part revenant aux travailleurs n'est pas connue pour : ${series[0].label}.`);
    const unknown = series.filter((c) => !c.list.length).map((c) => c.label);
    series = series.filter((c) => c.list.length);
    const years = E.commonYears(series.map((s) => s.list));
    if (years.length < 2) return showStatus("Ces pays n'ont pas assez d'années en commun dans les données.");
    fillYears("from", years.slice(0, -1), years[0]);
    fillYears("to", years.slice(1), years[years.length - 1]);
    const from = Number($("from").value), to = Number($("to").value);
    const latest = series.reduce((a, b) => (b.list[0].year > a.list[0].year ? b : a));
    const limited = series.some((c) => c.list[0].year < latest.list[0].year);
    $("range-hint").textContent = `Données disponibles de ${years[0]} à ${years[years.length - 1]} pour cette sélection` +
      (limited ? ` (début limité par : ${latest.label}).` : ".") +
      (unknown.length ? ` Part des travailleurs inconnue : ${unknown.join(", ")}.` : "");
    if (from >= to) return showStatus("L'année de fin doit être postérieure à l'année de départ.");

    const kept = new Set(years.filter((y) => y >= from && y <= to));
    series = series.map((s) => ({ ...s, list: s.list.filter((r) => kept.has(r.year)) }));
    const main = series[0];
    const s = E.summary(main.list);
    current = main;
    $("status").hidden = true;
    $("output").hidden = false;
    renderKpis(s, words);
    $("reading").textContent = view === "worker"
      ? readingWorker(main, s, E.summary(E.rows(data.countries[main.code], basis).filter((r) => kept.has(r.year))))
      : reading(main.label, s, basis);
    const x = main.list.map((r) => r.year);
    // années à tracer en pointillés : population active reconstituée, ou part du travail non observée
    const lines = (fn, dashed) => series.map((c) => ({ label: c.label, color: c.color, values: fn(c.list), dashed: c.list.map(dashed) }));
    const recon = (r) => r.reconstructed, guess = (r) => r.shareEstimated, either = (r) => recon(r) || guess(r);
    const notes = [];
    const span = (c, test) => {
      const y = c.list.filter(test).map((r) => r.year);
      return `${c.label} ${y[0]}-${y[y.length - 1]}`;
    };
    const reconstructed = series.filter((c) => c.list.some(recon)), guessed = series.filter((c) => c.list.some(guess));
    if (reconstructed.length) notes.push(`population active reconstituée avec les données de l'OCDE (${reconstructed.map((c) => span(c, recon)).join(", ")})`);
    if (guessed.length) notes.push(`part des travailleurs supposée constante par la source, faute de mesure (${guessed.map((c) => c.label).join(", ")})`);
    $("recon-note").hidden = !notes.length;
    $("recon-note").textContent = `En pointillés : ${notes.join(" ; ")}. Approximation, à lire en tendance.`;
    $("title-prod").textContent = words.productivity;
    $("note-prod").textContent = words.note;
    drawLines("prod", x, lines((l) => E.index100(l.map((r) => r.productivity)), either), 100, `${words.productivity}, base 100`);
    drawLines("dep", x, lines((l) => l.map((r) => r.dependentsPer100), recon), null, "Personnes à charge pour 100 actifs");
    $("title-decomp").textContent = `D'où vient le ${view === "worker" ? "revenu du travail" : "niveau de vie"} : ${main.label}`;
    $("note-decomp").textContent = `${words.perCapita} = ${words.productivity.toLowerCase()} × part des actifs dans la population. Base 100 la première année.`;
    const part = (label, color, key, dashed) => ({
      label, color, values: E.index100(main.list.map((r) => r[key])), dashed: main.list.map(dashed),
    });
    drawLines("decomp", x, [
      part(words.perCapita, COLORS[0], "perCapita", guess),
      part(words.productivity, COLORS[1], "productivity", either),
      part("Part des actifs", COLORS[2], "activeShare", recon),
    ], 100, `${words.perCapita} et ses composantes, ${main.label}, base 100`);
    $("panel-share").hidden = view !== "worker";
    if (view === "worker") {
      $("note-share").textContent = "En % du PIB : salaires, cotisations sociales et revenu du travail des indépendants. Le reste va aux profits, aux loyers et aux taxes.";
      drawLines("share", x, lines((l) => l.map((r) => 100 * r.laborShare), guess), null, "Part de la production laissée aux travailleurs, en %");
    }
    renderRanking(basis, view, from, to, new Map(series.map((c) => [c.code, c.color])));
    renderTable(main, view);
  }

  // ---------- classement ----------
  function renderRanking(basis, view, from, to, colors) {
    const measure = $("rank").value, shared = measure === "perCapita";
    const { items, missing } = E.ranking(data.countries, basis, view, from, to, measure);
    const max = Math.max(...items.map((r) => r.total), 0);
    $("note-rank").textContent = `${VIEWS[view].rank}${shared ? ", divisé par le nombre de personnes qu'un actif supporte" : ""}, hors inflation, de ${from} à ${to}.` +
      (shared ? ` Personnes supportées = population / actifs, l'actif compris\u00a0: si 50\u00a0% de la population est active, chacun en supporte 2. Le résultat est le ${VIEWS[view].perCapitaShort}.` : "") +
      (items.some((r) => r.estimated) ? " « ≈ » : part des travailleurs supposée constante par la source sur une partie de la période." : "");
    const line = (r, i) => {
      const color = colors.get(r.code);
      const width = max > 0 ? Math.max(0, (100 * r.total) / max) : 0;
      return el("tr", color ? { class: "chosen" } : {},
        el("td", {}, String(i + 1)),
        el("td", {}, ...(color ? [el("i", { style: `background:${color}` })] : []), r.label),
        el("td", {}, el("span", { class: "track" }, el("span", { class: "bar", style: `width:${width.toFixed(1)}%` })),
          el("span", { class: "val" }, (r.estimated ? "≈ " : "") + pct(r.total))),
        el("td", {}, pct(r.annual, 2)),
        ...(shared ? [el("td", {}, `${num(r.supported[0], 2)} → ${num(r.supported[1], 2)}`)] : []),
        el("td", {}, num(r.level)));
    };
    const head = ["Rang", "Pays", "Hausse", "Par an", ...(shared ? ["Personnes supportées par actif"] : []),
      `${shared ? "Par personne supportée" : VIEWS[view].perActive} en ${to} ($ 2015)`];
    $("ranking").replaceChildren(
      el("thead", {}, el("tr", {}, ...head.map((t) => el("th", { scope: "col" }, t)))),
      el("tbody", {}, ...items.map(line))
    );
    $("rank-missing").hidden = !missing.length;
    $("rank-missing").textContent = `Non classés, faute de données en ${from} ou en ${to} : ${missing.map((r) => r.label).join(", ")}.`;
  }

  // ---------- rendu ----------
  function renderKpis(s, words) {
    const kpi = (k, v, sub, cls = "") =>
      el("div", { class: "kpi" }, el("div", { class: "k" }, k), el("div", { class: "v " + cls }, v), el("div", { class: "s" }, sub));
    const rate = (c) => `${pct(c.annual, 2)} par an`;
    $("kpis").replaceChildren(
      kpi(words.productivity, pct(s.productivity.total), rate(s.productivity), signClass(s.productivity.total)),
      kpi(words.perCapita, pct(s.perCapita.total), rate(s.perCapita), signClass(s.perCapita.total)),
      kpi("À charge pour 100 actifs", num(s.to.dependentsPer100), `contre ${num(s.from.dependentsPer100)} en ${s.from.year}`),
      kpi("Actifs / à charge", `${num(s.to.active / 1e6, 1)} / ${millions(s.to.dependents)}`,
        `${pct(s.to.active / s.from.active - 1)} / ${pct(s.to.dependents / s.from.dependents - 1)} depuis ${s.from.year}`)
    );
  }

  const move = (x) => (x >= 0 ? "augmenté" : "diminué") + " de " + num(Math.abs(x) * 100, 1) + " %";

  /** s : bilan du point de vue du travailleur ; all : bilan de toute la production, mêmes années. */
  function readingWorker(main, s, all) {
    const taken = (r) => num(100 * (1 - r.laborShare), 1) + " %";
    return `${main.label}, ${s.from.year}-${s.to.year} : ce qui reste au travailleur sur sa production a ${move(s.productivity.total)}, ` +
      `alors que la production par actif a ${move(all.productivity.total)}. ` +
      `La part qui ne lui revient pas est passée de ${taken(s.from)} à ${taken(s.to)} du PIB. ` +
      `Rapporté à toute la population, personnes à charge comprises, le revenu du travail a ${move(s.perCapita.total)}.`;
  }

  function reading(label, s, basis) {
    const who = basis === "age" ? "personne de 15 à 64 ans" : "actif";
    const burden = s.required > 0
      ? `La part des actifs dans la population a baissé : il fallait ${num(s.required * 100, 1)} % de productivité en plus pour seulement maintenir le PIB par habitant.`
      : `La part des actifs dans la population a progressé, ce qui a ajouté ${num(s.activeShare.total * 100, 1)} % au PIB par habitant, en plus de l'effet de la productivité.`;
    return `${label}, ${s.from.year}-${s.to.year} : la production par ${who} a ${move(s.productivity.total)}. ` +
      `${burden} Au total, le PIB par habitant a ${move(s.perCapita.total)}.`;
  }

  function sourceOf(r) {
    return r.reconstructed ? "OCDE, raccordée" : "Banque mondiale";
  }

  const columnsFor = (view) => [
    ["Année", (r) => String(r.year), (r) => r.year],
    ["Population", (r) => millions(r.population), (r) => r.population],
    ["Actifs", (r) => millions(r.active), (r) => r.active],
    ["À charge", (r) => millions(r.dependents), (r) => r.dependents],
    ["À charge pour 100 actifs", (r) => num(r.dependentsPer100, 1), (r) => r.dependentsPer100],
    ["Source des actifs", sourceOf, sourceOf],
    ...(view === "worker"
      ? [["Part laissée aux travailleurs (% du PIB)", (r) => (r.shareEstimated ? "≈ " : "") + num(100 * r.laborShare, 1), (r) => 100 * r.laborShare]]
      : []),
    [`${VIEWS[view].perActive} ($ 2015)`, (r) => num(r.productivity), (r) => r.productivity],
    [`${VIEWS[view].perCapita} ($ 2015)`, (r) => num(r.perCapita), (r) => r.perCapita],
  ];

  function renderTable(main, view) {
    const columns = columnsFor(view);
    $("title-table").textContent = `Détail par année : ${main.label}`;
    $("table").replaceChildren(
      el("thead", {}, el("tr", {}, ...columns.map((c) => el("th", { scope: "col" }, c[0])))),
      el("tbody", {}, ...main.list.map((r) => el("tr", {}, ...columns.map((c) => el("td", {}, c[1](r))))))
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
      // un segment est en pointillés si l'une de ses deux extrémités n'est pas mesurée
      const isDashed = (i) => c.dashed[i] || c.dashed[i + 1];
      for (let i = 0; i < points.length - 1; ) {
        let k = i + 1;
        while (k < points.length - 1 && isDashed(k) === isDashed(i)) k++;
        svg.append(s("polyline", { class: isDashed(i) ? "serie reconstructed" : "serie", points: points.slice(i, k + 1).join(" "), style: `stroke:${c.color}` }));
        i = k;
      }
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
    const view = $("view").value, columns = columnsFor(view);
    const cell = (x) => typeof x === "string" ? x : String(Math.round(x * 100) / 100).replace(".", ",");
    const lines = [
      columns.map((c) => c[0]).join(";"),
      ...current.list.map((r) => columns.map((c) => cell(c[2](r))).join(";")),
    ];
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `productivite-${view === "worker" ? "travailleur-" : ""}${current.code}.csv` });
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
