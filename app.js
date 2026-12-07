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

  // ------------------------------------------------------------- tabs
  function showTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".panel").forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
    Object.values(charts).forEach((c) => c.resize());
    history.replaceState(null, "", `#${name}`);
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
