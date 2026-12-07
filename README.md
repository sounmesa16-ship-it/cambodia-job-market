# Cambodia Job Market Analytics

Thesis website for **"Big Data Analytics for Cambodia's Job Market"**.

- **Website:** HTML + JavaScript + Chart.js, hosted on **Vercel**
- **Database:** PostgreSQL on **Supabase** (job postings, model results)
- **Code:** stored on **GitHub**; Vercel updates the website automatically on every change

> ⚠️ The included dataset is **simulated** (50,000 postings, 2021–2025) to test the method.

## Project structure

```
index.html            Website page
styles.css            Design
app.js                Website logic (reads Supabase, draws charts, salary predictor)
config.js             ← put your Supabase URL and publishable key here
supabase/schema.sql   Database tables, security rules and chart functions
data/                 CSV files to import into Supabase
data/raw/             Raw postings (input of the preparation script)
scripts/prepare_data.py   Cleans data, fits the regression and models, writes data/*.csv
.github/workflows/keep-alive.yml   Optional: stops Supabase from pausing
.vercelignore         Keeps data/scripts out of the public website
```

## How it works

1. `scripts/prepare_data.py` cleans the raw postings and trains the salary models (Python).
2. The results are imported into Supabase tables.
3. The website calls database functions (`get_kpis`, `get_breakdown`, `get_top_skills`, …) that do
   the counting, medians and percentages inside PostgreSQL, so only small results travel to the browser.
4. Visitors can only **read** data: Row Level Security blocks any change.

## Updating with real data

1. Replace `data/raw/cambodia_job_postings.csv` with real postings (same columns).
2. Run `pip install pandas numpy scikit-learn` and then `python scripts/prepare_data.py`.
3. In Supabase, empty the four tables (SQL: `truncate job_postings, salary_premiums, model_metrics, model_coefficients;`)
   and import the new CSV files from `data/`.
