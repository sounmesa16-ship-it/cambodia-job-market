// Cambodia Job Market Analytics — website logic
// Reads data from Supabase (functions defined in supabase/schema.sql) and draws charts with Chart.js.
(() => {
  "use strict";

  // ------------------------------------------------------------- setup
  const $ = (sel) => document.querySelector(sel);
  const errorBox = $("#setup-error");
  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.hidden = false;
    $("#takeaway").textContent = "";
  }

  const cfg = window.APP_CONFIG || {};
  if (!window.supabase || !window.Chart) {
    showError("Could not load the chart or database library. Check your internet connection and reload the page.");
    return;
  }
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_KEY || cfg.SUPABASE_URL.includes("YOUR-PROJECT")) {
    showError("Setup needed: open config.js and paste your Supabase project URL and publishable key.");
    return;
  }
  const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);

  const BRAND = "#2a6f97", ACCENT = "#c44536", INK = "#1d2733";
  const LEVEL_ORDER = ["Entry", "Junior", "Mid", "Senior", "Manager"];
  const EDU_ORDER = ["High School", "Associate Degree", "Bachelor's Degree", "Master's Degree", "PhD", "Not specified"];
  const LANG_ORDER = ["Khmer only", "Khmer + English", "Khmer + Chinese", "Khmer + English + Chinese"];
  const PAGE_SIZE = 25;

  const state = { year: null, category: null, province: null, page: 0 };
  const charts = {};

  const fmtInt = (v) => Number(v).toLocaleString("en-US");
  const fmtUsd = (v) => (v === null || v === undefined ? "—" : "$" + Math.round(Number(v)).toLocaleString("en-US"));
  const fmtPct = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(1) + "%");
  const signed = (v, d = 1) => (Number(v) > 0 ? "+" : "") + Number(v).toFixed(d);
  const byOrder = (order, key) => (a, b) => order.indexOf(a[key]) - order.indexOf(b[key]);

  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = "#5f6b7a";
  Chart.defaults.maintainAspectRatio = false;
  Chart.defaults.plugins.legend.display = false;

  async function rpc(name, args = {}) {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(`${name}: ${error.message}`);
    return data;
  }

  // ------------------------------------------------------------- chart helpers
  function draw(id, config) {
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(document.getElementById(id), config);
  }

  // Horizontal bar chart. rows: [{label, value, tip?: [lines]}]
  function hbar(id, rows, fmt, color = BRAND) {
    draw(id, {
      type: "bar",
      data: {
        labels: rows.map((r) => r.label),
        datasets: [{ data: rows.map((r) => Number(r.value)), backgroundColor: color, borderRadius: 3, maxBarThickness: 26 }],
      },
      options: {
        indexAxis: "y",
        scales: { x: { grid: { color: "#eef1f5" }, ticks: { callback: (v) => fmt(v) } }, y: { grid: { display: false } } },
        plugins: {
          tooltip: {
            callbacks: {
              label: (ctx) => fmt(ctx.raw),
              afterLabel: (ctx) => rows[ctx.dataIndex].tip || [],
            },
          },
        },
      },
    });
  }

  function line(id, labels, values, fmt) {
    draw(id, {
      type: "line",
      data: {
        labels,
        datasets: [{ data: values.map(Number), borderColor: BRAND, backgroundColor: BRAND, pointRadius: labels.length > 15 ? 0 : 4,
                     pointHoverRadius: 5, borderWidth: 2, tension: 0 }],
      },
      options: {
        interaction: { mode: "index", intersect: false },
        scales: { y: { beginAtZero: true, grid: { color: "#eef1f5" }, ticks: { callback: (v) => fmt(v) } },
                  x: { grid: { display: false }, ticks: { maxTicksLimit: 8, autoSkip: true } } },
        plugins: { tooltip: { callbacks: { label: (ctx) => fmt(ctx.raw) } } },
      },
    });
  }

  // ------------------------------------------------------------- filters
  async function loadFilterOptions() {
    const opts = await rpc("get_filter_options");
    const fill = (sel, values) => values.forEach((v) => sel.add(new Option(v, v)));
    fill($("#f-year"), opts.years || []);
    fill($("#f-category"), opts.categories || []);
    fill($("#f-province"), opts.provinces || []);
  }

  function filterArgs(withYear = true) {
    const a = { p_category: state.category, p_province: state.province };
    if (withYear) a.p_year = state.year;
    return a;
  }

  ["year", "category", "province"].forEach((key) => {
    $(`#f-${key}`).addEventListener("change", (e) => {
      const v = e.target.value;
      state[key] = v === "" ? null : key === "year" ? Number(v) : v;
      state.page = 0;
      refresh();
    });
  });
  $("#reset").addEventListener("click", () => {
    ["year", "category", "province"].forEach((k) => { state[k] = null; $(`#f-${k}`).value = ""; });
    state.page = 0;
    refresh();
  });

  // ------------------------------------------------------------- main data load (runs on every filter change)
  let loadId = 0;
  async function refresh() {
    const id = ++loadId;
    document.body.style.cursor = "progress";
    try {
      const f = filterArgs(), fNoYear = filterArgs(false);
      const [kpi, growth, monthly, shift, byCat, byProv, byLevel, byEdu, byLang, topSkills, skillGrowth, digital] =
        await Promise.all([
          rpc("get_kpis", f),
          rpc("get_growth", fNoYear),
          rpc("get_monthly", f),
          rpc("get_sector_shift", { p_province: state.province }),
          rpc("get_breakdown", { p_dim: "category", ...f }),
          rpc("get_breakdown", { p_dim: "province", ...f }),
          rpc("get_breakdown", { p_dim: "job_level", ...f }),
          rpc("get_breakdown", { p_dim: "education", ...f }),
          rpc("get_breakdown", { p_dim: "language", ...f }),
          rpc("get_top_skills", { ...f, p_limit: 15 }),
          rpc("get_skill_growth", { ...fNoYear, p_min_share: 2, p_limit: 10 }),
          rpc("get_digital_trend", fNoYear),
        ]);
      if (id !== loadId) return; // a newer filter change is already loading

      // KPI cards
      const k = kpi[0] || {};
      $("#k-postings").textContent = k.postings ? fmtInt(k.postings) : "0";
      $("#k-salary").textContent = fmtUsd(k.median_salary);
      $("#k-english").textContent = fmtPct(k.pct_english);
      $("#k-digital").textContent = fmtPct(k.pct_digital);
      $("#k-pp").textContent = fmtPct(k.pct_phnom_penh);
      $("#k-negotiable").textContent = fmtPct(k.pct_negotiable);

      // Headline sentence
      const g = growth[0], topSector = shift[0], topSkill = skillGrowth[0];
      $("#takeaway").textContent = g && topSector && topSkill
        ? `Job postings changed by ${signed(g.growth_pct, 0)}% from ${g.first_year} to ${g.last_year}. ` +
          `${topSector.category} gained the most share of postings, and ${topSkill.skill} is the fastest-growing skill ` +
          `(${signed(topSkill.growth_pct, 0)}% in share of postings).`
        : "No postings match these filters.";

      // Overview
      line("c-monthly", monthly.map((r) => r.month.slice(0, 7)), monthly.map((r) => r.postings), fmtInt);
      hbar("c-shift", shift.map((r) => ({ label: r.category, value: r.change_pp,
        tip: [`First year: ${fmtPct(r.first_share_pct)}`, `Last year: ${fmtPct(r.last_share_pct)}`] })), (v) => signed(v) + " pp");
      const shareRows = (rows) => rows.map((r) => ({ label: r.label, value: r.share_pct,
        tip: [`Postings: ${fmtInt(r.postings)}`, `Median salary: ${fmtUsd(r.median_salary)}`, `Require Chinese: ${fmtPct(r.pct_chinese)}`] }));
      hbar("c-category", shareRows(byCat), fmtPct);
      hbar("c-province", shareRows(byProv), fmtPct);

      // Salaries
      const salRows = (rows) => rows.filter((r) => r.median_salary !== null)
        .map((r) => ({ label: r.label, value: r.median_salary, tip: [`Postings: ${fmtInt(r.postings)}`] }));
      hbar("c-sal-category", salRows([...byCat].sort((a, b) => b.median_salary - a.median_salary)), fmtUsd);
      hbar("c-sal-level", salRows([...byLevel].sort(byOrder(LEVEL_ORDER, "label"))), fmtUsd);
      hbar("c-sal-education", salRows([...byEdu].sort(byOrder(EDU_ORDER, "label"))), fmtUsd);
      hbar("c-sal-language", salRows([...byLang].sort(byOrder(LANG_ORDER, "label"))), fmtUsd);

      // Skills
      hbar("c-top-skills", topSkills.map((r) => ({ label: r.skill, value: r.share_pct, tip: [`Postings: ${fmtInt(r.postings)}`] })), fmtPct);
      hbar("c-skill-growth", skillGrowth.map((r) => ({ label: r.skill, value: r.growth_pct,
        tip: [`First year: ${fmtPct(r.first_share_pct)}`, `Last year: ${fmtPct(r.last_share_pct)}`] })), (v) => signed(v, 0) + "%", ACCENT);
      line("c-digital", digital.map((r) => String(r.year)), digital.map((r) => r.pct_digital), fmtPct);

      loadTable();
      updateMap();
      if (near.point) runNear();
    } catch (err) {
      console.error(err);
      showError(`Could not load data from Supabase (${err.message}). Check config.js, and that you ran supabase/schema.sql and imported the data.`);
    } finally {
      if (id === loadId) document.body.style.cursor = "";
    }
  }

  // ------------------------------------------------------------- data table (paged, live from the table)
  async function loadTable() {
    let q = db.from("job_postings")
      .select("posting_date,job_title,category,job_level,province,education,salary_usd,skills", { count: "exact" })
      .order("posting_date", { ascending: false })
      .range(state.page * PAGE_SIZE, state.page * PAGE_SIZE + PAGE_SIZE - 1);
    if (state.year) q = q.eq("year", state.year);
    if (state.category) q = q.eq("category", state.category);
    if (state.province) q = q.eq("province", state.province);
    const { data, count, error } = await q;
    if (error) { showError(`Could not load postings: ${error.message}`); return; }

    const tbody = $("#t-data tbody");
    tbody.replaceChildren(...data.map((r) => {
      const tr = document.createElement("tr");
      [r.posting_date, r.job_title, r.category, r.job_level, r.province, r.education,
       r.salary_usd === null ? "Negotiable" : fmtUsd(r.salary_usd), (r.skills || "").split(";").join(", ")]
        .forEach((v, i) => { const td = document.createElement("td"); td.textContent = v ?? ""; if (i === 6) td.className = "num"; tr.appendChild(td); });
      return tr;
    }));
    const pages = Math.max(1, Math.ceil((count || 0) / PAGE_SIZE));
    $("#data-count").textContent = `${fmtInt(count || 0)} postings match.`;
    $("#page-info").textContent = `Page ${state.page + 1} of ${fmtInt(pages)}`;
    $("#prev").disabled = state.page === 0;
    $("#next").disabled = state.page >= pages - 1;
  }
  $("#prev").addEventListener("click", () => { if (state.page > 0) { state.page--; loadTable(); } });
  $("#next").addEventListener("click", () => { state.page++; loadTable(); });

  // ------------------------------------------------------------- model results + salary predictor (loaded once)
  async function loadModel() {
    try {
      const [prem, metrics, coefs] = await Promise.all([
        db.from("salary_premiums").select("*").order("sort_order"),
        db.from("model_metrics").select("*").order("sort_order"),
        db.from("model_coefficients").select("*"),
      ]).then((rs) => rs.map((r) => { if (r.error) throw new Error(r.error.message); return r.data; }));

      // Premium chart: bar = premium, thin dark bar = 95% confidence interval
      draw("c-premiums", {
        type: "bar",
        data: {
          labels: prem.map((r) => r.factor),
          datasets: [
            { label: "Premium", data: prem.map((r) => Number(r.premium_pct)), backgroundColor: BRAND, borderRadius: 3, grouped: false, maxBarThickness: 26 },
            { label: "95% CI", data: prem.map((r) => [Number(r.ci_low_pct), Number(r.ci_high_pct)]), backgroundColor: INK,
              grouped: false, barPercentage: 0.15, categoryPercentage: 1 },
          ],
        },
        options: {
          indexAxis: "y",
          scales: { x: { grid: { color: "#eef1f5" }, ticks: { callback: (v) => v + "%" } }, y: { grid: { display: false } } },
          plugins: { tooltip: { callbacks: { label: (ctx) => {
            const r = prem[ctx.dataIndex];
            return ctx.datasetIndex === 0 ? `Premium: ${signed(r.premium_pct)}%`
              : `95% CI: ${signed(r.ci_low_pct)}% to ${signed(r.ci_high_pct)}%`;
          } } } },
        },
      });

      // Tables
      const best = metrics.reduce((a, b) => (Number(b.r2) > Number(a.r2) ? b : a), metrics[0]);
      $("#t-models tbody").replaceChildren(...metrics.map((m) => row(
        [m.model, Number(m.mae_usd).toFixed(1), Number(m.rmse_usd).toFixed(1), Number(m.r2).toFixed(3)], m === best ? "best" : "")));
      $("#t-premiums tbody").replaceChildren(...prem.map((r) => row([
        r.factor, signed(r.premium_pct) + "%", `${signed(r.ci_low_pct)}% to ${signed(r.ci_high_pct)}%`,
        Number(r.p_value) < 0.001 ? "< 0.001" : Number(r.p_value).toFixed(3)])));

      setupPredictor(coefs, metrics.find((m) => m.model === "Linear Regression"));
    } catch (err) {
      console.error(err);
      showError(`Could not load model results (${err.message}). Did you import the three model CSV files?`);
    }
  }

  function row(values, cls = "") {
    const tr = document.createElement("tr");
    if (cls) tr.className = cls;
    values.forEach((v, i) => { const td = document.createElement("td"); td.textContent = v; if (i > 0) td.className = "num"; tr.appendChild(td); });
    return tr;
  }

  // log(salary) = intercept + sum of category coefficients + sum of (numeric coefficient × value)
  function setupPredictor(coefs, linMetrics) {
    const form = $("#predict-form");
    const lookup = new Map(coefs.map((c) => [`${c.feature}|${c.value ?? ""}`, Number(c.coef)]));
    const defaults = { category: "Information Technology", job_level: "Mid", education: "Bachelor's Degree",
                       province: "Phnom Penh", company_type: "Local Private", company_size: "51-200",
                       employment_type: "Full-time", work_mode: "On-site" };
    const orders = { job_level: LEVEL_ORDER, education: EDU_ORDER,
                     company_size: ["1-10", "11-50", "51-200", "201-500", "500+"],
                     employment_type: ["Full-time", "Part-time", "Contract", "Internship"] };

    form.querySelectorAll("select").forEach((sel) => {
      const values = coefs.filter((c) => c.feature === sel.name).map((c) => c.value);
      const order = orders[sel.name];
      values.sort(order ? (a, b) => order.indexOf(a) - order.indexOf(b) : undefined);
      values.forEach((v) => sel.add(new Option(v, v)));
      if (values.includes(defaults[sel.name])) sel.value = defaults[sel.name];
    });

    const predict = () => {
      const fd = new FormData(form);
      let logSalary = lookup.get("intercept|") || 0;
      form.querySelectorAll("select").forEach((sel) => { logSalary += lookup.get(`${sel.name}|${sel.value}`) || 0; });
      logSalary += (lookup.get("experience_years|") || 0) * Number(fd.get("experience_years") || 0);
      logSalary += (lookup.get("num_digital_skills|") || 0) * Number(fd.get("num_digital_skills") || 0);
      logSalary += (lookup.get("english|") || 0) * (fd.get("english") ? 1 : 0);
      logSalary += (lookup.get("chinese|") || 0) * (fd.get("chinese") ? 1 : 0);
      $("#prediction").textContent = fmtUsd(Math.exp(logSalary));
      $("#prediction-note").textContent = linMetrics
        ? `Typical error about ±${fmtUsd(linMetrics.mae_usd)} (Linear Regression, R² ${Number(linMetrics.r2).toFixed(2)})` : "";
    };
    form.addEventListener("input", predict);
    form.addEventListener("submit", (e) => e.preventDefault());
    predict();
  }

  // ------------------------------------------------------------- Google Map
  // Google Maps is loaded only when the Map tab is first opened, so visitors who never
  // open it don't use up your free monthly map loads.
  const METRICS = {
    median_salary: { label: "Median salary", fmt: fmtUsd, colors: ["#d6e6f2", "#0b3c5d"] },
    pct_chinese: { label: "Require Chinese", fmt: fmtPct, colors: ["#fbe3df", "#8c1d12"] },
    pct_english: { label: "Require English", fmt: fmtPct, colors: ["#d6e6f2", "#0b3c5d"] },
    pct_digital: { label: "Require a digital skill", fmt: fmtPct, colors: ["#dcefe0", "#1b5e2b"] },
  };
  const gmap = { loading: null, starting: null, ready: false, map: null, info: null, libs: null,
                 circles: [], rows: [], loadId: 0, selected: null };

  function mapMessage(text) {
    const m = $("#map-msg");
    m.textContent = text || "";
    m.hidden = !text;
  }

  function loadGoogleMaps() {
    if (gmap.loading) return gmap.loading;
    gmap.loading = new Promise((resolve, reject) => {
      const key = cfg.GOOGLE_MAPS_KEY;
      if (!key || key.includes("YOUR-GOOGLE")) {
        reject(new Error("Map setup needed: add your Google Maps API key to config.js."));
        return;
      }
      // Google calls this if the key is wrong, not enabled, or not allowed for this website
      window.gm_authFailure = () => mapMessage("Google Maps rejected the API key. Check that the Maps JavaScript API is enabled, " +
        "billing is set up, and the key's website restrictions include this site's address.");
      window.__initGoogleMaps = () => resolve();
      const s = document.createElement("script");
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__initGoogleMaps`;
      s.async = true;
      s.onerror = () => { gmap.loading = null; reject(new Error("Could not load Google Maps. Check your internet connection.")); };
      document.head.appendChild(s);
    });
    return gmap.loading;
  }

  function ensureMap() {
    if (gmap.ready) return Promise.resolve();
    if (gmap.starting) return gmap.starting;
    gmap.starting = (async () => {
      try {
        mapMessage("Loading map…");
        await loadGoogleMaps();
        const [{ Map, Circle, InfoWindow }, { LatLngBounds }] = await Promise.all([
          google.maps.importLibrary("maps"), google.maps.importLibrary("core")]);
        gmap.libs = { Circle, LatLngBounds };
        gmap.map = new Map(document.getElementById("map"), {
          center: { lat: 12.4, lng: 104.9 }, zoom: 7,
          mapTypeControl: false, streetViewControl: false, clickableIcons: false, gestureHandling: "cooperative",
        });
        gmap.info = new InfoWindow();
        gmap.ready = true;
        mapMessage("");
        await updateMap(true);
        drawNearOnMap();
      } catch (err) {
        console.error(err);
        mapMessage(err.message);
      } finally {
        gmap.starting = null;
      }
    })();
    return gmap.starting;
  }

  async function updateMap(fit = false) {
    if (!gmap.ready) return;
    const id = ++gmap.loadId;
    let rows;
    try {
      rows = await rpc("get_province_map", { p_year: state.year, p_category: state.category });
    } catch (err) {
      console.error(err);
      mapMessage(`Could not load map data (${err.message}). Did you run supabase/02_provinces.sql?`);
      return;
    }
    if (id !== gmap.loadId) return;
    gmap.rows = rows;
    drawMap(fit);
  }

  // blend two #rrggbb colours; t = 0 gives a, t = 1 gives b
  function mix(a, b, t) {
    const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const A = rgb(a), B = rgb(b);
    return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("");
  }

  function drawMap(fit) {
    const key = $("#map-metric").value, M = METRICS[key];
    gmap.circles.forEach((c) => c.setMap(null));
    gmap.circles = [];
    const rows = gmap.rows.filter((r) => Number(r.postings) > 0);
    const maxN = Math.max(1, ...rows.map((r) => Number(r.postings)));
    const vals = rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined).map(Number);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const bounds = new gmap.libs.LatLngBounds();

    rows.forEach((r) => {
      const v = r[key];
      const t = v === null || hi === lo ? 0.5 : (Number(v) - lo) / (hi - lo);
      const center = { lat: Number(r.latitude), lng: Number(r.longitude) };
      const circle = new gmap.libs.Circle({
        map: gmap.map, center,
        radius: Math.max(5000, 42000 * Math.sqrt(Number(r.postings) / maxN)), // area ∝ postings
        fillColor: mix(M.colors[0], M.colors[1], t), fillOpacity: 0.8,
        strokeColor: r.province === gmap.selected ? "#000000" : "#ffffff",
        strokeWeight: r.province === gmap.selected ? 3 : 1.5,
        zIndex: 1000000 - Number(r.postings), // small circles on top so they stay clickable
      });
      circle.addListener("click", () => openInfo(r));
      gmap.circles.push(circle);
      bounds.extend(center);
    });
    if (fit && rows.length) gmap.map.fitBounds(bounds, 40);
    mapMessage(rows.length ? "" : "No postings match these filters.");

    // legend
    $("#map-legend").hidden = !vals.length;
    $("#legend-title").textContent = M.label;
    $(".legend-bar").style.background = `linear-gradient(90deg, ${M.colors[0]}, ${M.colors[1]})`;
    $("#legend-min").textContent = vals.length ? M.fmt(lo) : "";
    $("#legend-max").textContent = vals.length ? M.fmt(hi) : "";

    // table beside the map (also lets keyboard and screen-reader users reach every province)
    $("#t-map-metric").textContent = M.label;
    $("#t-map tbody").replaceChildren(...gmap.rows.map((r) => {
      const tr = row([r.province, fmtInt(r.postings), M.fmt(r[key])]);
      tr.tabIndex = 0;
      if (r.province === gmap.selected) tr.classList.add("selected");
      const open = () => { openInfo(r); gmap.map.panTo({ lat: Number(r.latitude), lng: Number(r.longitude) }); };
      tr.addEventListener("click", open);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
      return tr;
    }));
  }

  function openInfo(r) {
    const box = document.createElement("div");
    box.className = "info";
    const h = document.createElement("h4");
    h.textContent = r.capital && r.capital !== r.province ? `${r.province} (${r.capital})` : r.province;
    const t = document.createElement("table");
    [["Postings", `${fmtInt(r.postings)} (${fmtPct(r.share_pct)} of all)`],
     ["Median salary", fmtUsd(r.median_salary)],
     ["Require English", fmtPct(r.pct_english)],
     ["Require Chinese", fmtPct(r.pct_chinese)],
     ["Require a digital skill", fmtPct(r.pct_digital)],
     ["Top sector", r.top_category || "—"]].forEach(([k, v]) => {
      const tr = document.createElement("tr");
      const a = document.createElement("td"); a.textContent = k;
      const b = document.createElement("td"); b.textContent = v; b.style.fontWeight = "600";
      tr.append(a, b); t.appendChild(tr);
    });
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn";
    btn.textContent = `Show ${r.province} in all charts`;
    btn.addEventListener("click", () => {
      state.province = r.province; state.page = 0;
      $("#f-province").value = r.province;
      gmap.info.close();
      refresh();
      showTab("overview");
    });
    box.append(h, t, btn);
    gmap.selected = r.province;
    gmap.info.setContent(box);
    gmap.info.setPosition({ lat: Number(r.latitude), lng: Number(r.longitude) });
    gmap.info.open({ map: gmap.map });
    drawMap(false);
  }

  $("#map-metric").addEventListener("change", () => { if (gmap.ready) drawMap(false); });

  // ------------------------------------------------------------- Find jobs near me
  // Works with or without the Google Map: the lists come from Supabase, the map only adds the circle.
  const near = { setup: null, provinces: [], point: null, result: null, overlays: [], reqId: 0 };

  function nearStatus(text, isError = false) {
    const el = $("#near-status");
    el.textContent = text;
    el.classList.toggle("error", isError);
  }

  function setupNear() {
    if (near.setup) return near.setup;
    near.setup = (async () => {
      try {
        const [provRes, skills] = await Promise.all([
          db.from("provinces").select("*").order("province"), rpc("get_all_skills")]);
        if (provRes.error) throw new Error(provRes.error.message);
        near.provinces = provRes.data;
        near.provinces.forEach((p) => $("#near-province").add(new Option(p.province, p.province)));
        skills.forEach((s) => $("#near-skill").add(new Option(s.skill, s.skill)));
      } catch (err) {
        console.error(err);
        near.setup = null;
        nearStatus(`Could not load provinces (${err.message}). Did you run supabase/02_provinces.sql and 03_jobs_near_me.sql?`, true);
      }
    })();
    return near.setup;
  }

  $("#near-locate").addEventListener("click", () => {
    if (!navigator.geolocation) {
      nearStatus("Your browser can't share its location. Choose your province instead.", true);
      return;
    }
    nearStatus("Finding your location… (your browser may ask for permission)");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        $("#near-province").value = "";
        near.point = { lat: pos.coords.latitude, lng: pos.coords.longitude, label: "your location" };
        runNear();
      },
      (err) => nearStatus(err.code === 1
        ? "Location permission was blocked. Allow it in your browser settings, or choose your province instead."
        : "Couldn't find your location. Choose your province instead.", true),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  });
  $("#near-province").addEventListener("change", (e) => {
    const p = near.provinces.find((x) => x.province === e.target.value);
    if (!p) return;
    near.point = { lat: Number(p.latitude), lng: Number(p.longitude), label: p.province };
    runNear();
  });
  $("#near-radius").addEventListener("change", () => { if (near.point) runNear(); });
  $("#near-skill").addEventListener("change", () => { if (near.point) runNear(); });

  async function runNear() {
    if (!near.point) return;
    const id = ++near.reqId;
    const radius = Number($("#near-radius").value);
    const skill = $("#near-skill").value || null;
    nearStatus("Searching nearby jobs…");
    try {
      const res = await rpc("get_nearby_jobs", {
        // rounded to about 1 km, so the visitor's exact position never leaves their browser
        p_lat: Math.round(near.point.lat * 100) / 100,
        p_lng: Math.round(near.point.lng * 100) / 100,
        p_radius_km: radius, p_category: state.category, p_skill: skill,
      });
      if (id !== near.reqId) return;
      near.result = res;
      renderNear(radius, skill);
      drawNearOnMap();
    } catch (err) {
      console.error(err);
      nearStatus(`Search failed (${err.message}). Did you run supabase/03_jobs_near_me.sql?`, true);
    }
  }

  function textRow(values, numFrom) {
    const tr = document.createElement("tr");
    values.forEach((v, i) => {
      const td = document.createElement("td");
      td.textContent = v;
      if (i >= numFrom) td.className = "num";
      tr.appendChild(td);
    });
    return tr;
  }

  function renderNear(radius, skill) {
    const r = near.result;
    const where = r.provinces.map((p) => `${p.province} (${p.distance_km} km${Number(p.distance_km) > radius ? ", closest" : ""})`).join(", ");
    nearStatus(`Showing jobs in: ${where}.`);
    const what = [state.category, skill ? `"${skill}"` : null].filter(Boolean).join(" · ");
    $("#near-title").textContent = `${fmtInt(r.total)} jobs within ${radius} km of ${near.point.label}` + (what ? ` — ${what}` : "");
    $("#near-results").hidden = false;

    // popular job titles
    const jobs = r.popular_jobs.length
      ? r.popular_jobs.map((j) => textRow([j.job_title, j.category, fmtInt(j.postings), fmtUsd(j.median_salary)], 2))
      : [textRow(["No matching jobs nearby. Try a bigger distance, another skill or another sector.", "", "", ""], 4)];
    $("#t-near-jobs tbody").replaceChildren(...jobs);

    // sectors and skills
    hbar("c-near-sectors", r.top_sectors.map((s) => ({ label: s.category, value: s.share_pct,
      tip: [`Postings: ${fmtInt(s.postings)}`, `Median salary: ${fmtUsd(s.median_salary)}`] })), fmtPct);
    $("#near-skills").replaceChildren(...r.top_skills.map((s) => {
      const chip = document.createElement("span"); chip.className = "chip";
      chip.textContent = s.skill;
      const n = document.createElement("b"); n.textContent = fmtInt(s.postings);
      chip.appendChild(n);
      return chip;
    }));

    // latest postings as cards
    $("#near-latest-sub").textContent = `Newest first, from ${r.window_start} to ${r.window_end}.`;
    $("#near-latest").replaceChildren(...r.latest.map((j) => {
      const card = document.createElement("div"); card.className = "job";
      const add = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; el.textContent = text; card.appendChild(el); };
      add("h4", "", j.job_title);
      add("div", "meta", `${j.category} · ${j.job_level} · ${j.employment_type}`);
      add("div", "meta", `📍 ${j.province} (${j.distance_km} km) · Posted ${j.posting_date}`);
      add("div", "meta", `${j.education} · ${j.experience_years} yr experience`);
      add("div", "salary", j.salary_usd === null ? "Salary negotiable" : `${fmtUsd(j.salary_usd)} / month`);
      add("div", "skills", (j.skills || "").split(";").join(" · "));
      return card;
    }));
  }

  function drawNearOnMap() {
    if (!gmap.ready || !near.point || !near.result) return;
    near.overlays.forEach((o) => o.setMap(null));
    const center = { lat: near.point.lat, lng: near.point.lng };
    const radius = Number($("#near-radius").value) * 1000;
    const area = new gmap.libs.Circle({ map: gmap.map, center, radius, clickable: false, zIndex: 1,
      fillColor: "#2a6f97", fillOpacity: 0.06, strokeColor: "#2a6f97", strokeOpacity: 0.9, strokeWeight: 2 });
    const me = new gmap.libs.Circle({ map: gmap.map, center, radius: Math.max(700, radius / 35), clickable: false,
      zIndex: 2000000, fillColor: "#1a73e8", fillOpacity: 1, strokeColor: "#ffffff", strokeWeight: 3 });
    near.overlays = [area, me];
    gmap.map.fitBounds(area.getBounds(), 30);
  }

  // ------------------------------------------------------------- tabs
  function showTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
    Object.values(charts).forEach((c) => c.resize());
    history.replaceState(null, "", `#${name}`);
    if (name === "map") { setupNear(); ensureMap(); }
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));

  // ------------------------------------------------------------- start
  (async () => {
    try {
      await loadFilterOptions();
    } catch (err) {
      console.error(err);
      showError(`Could not connect to Supabase (${err.message}). Check config.js and that you ran supabase/schema.sql.`);
      return;
    }
    const start = location.hash.slice(1);
    if (document.getElementById(`tab-${start}`)) showTab(start);
    refresh();
    loadModel();
  })();
})();
