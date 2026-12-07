"""
Prepare the data files to import into Supabase.

Input : data/raw/cambodia_job_postings.csv   (raw postings)
Output: data/job_postings.csv                (cleaned postings  -> table job_postings)
        data/salary_premiums.csv             (regression results -> table salary_premiums)
        data/model_metrics.csv               (model accuracy     -> table model_metrics)
        data/model_coefficients.csv          (salary predictor   -> table model_coefficients)

Run:  python scripts/prepare_data.py
Needs: pip install pandas numpy scikit-learn
"""
import math
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw" / "cambodia_job_postings.csv"
OUT = ROOT / "data"

CAT = ["category", "job_level", "province", "company_type", "company_size",
       "employment_type", "work_mode", "education"]
NUM = ["experience_years", "english", "chinese", "num_digital_skills"]

# ------------------------------------------------------------------ 1. clean
raw = pd.read_csv(RAW)
df = raw.drop_duplicates(subset="job_id").copy()
df["province"] = df["province"].replace({"PP": "Phnom Penh", "Phnom Penh City": "Phnom Penh"}).str.strip()
df["education"] = df["education_required"].fillna("Not specified")
df["posting_date"] = pd.to_datetime(df["posting_date"])
df["year"] = df["posting_date"].dt.year
df["salary_usd"] = ((df["salary_min_usd"] + df["salary_max_usd"]) / 2).round(0)
df["english"] = df["languages_required"].str.contains("English", na=False).astype(int)
df["chinese"] = df["languages_required"].str.contains("Chinese", na=False).astype(int)
df["skills"] = df["skills_required"].fillna("").str.replace("; ", ";", regex=False)
print(f"Raw rows {len(raw):,} -> clean rows {len(df):,} (removed {len(raw) - len(df):,} duplicates)")

jobs = df[["job_id", "posting_date", "year", "job_title", "category", "job_level", "province",
           "company_type", "company_size", "employment_type", "work_mode", "education",
           "experience_years", "english", "chinese", "num_digital_skills", "skills",
           "salary_usd", "source"]].copy()
jobs["posting_date"] = jobs["posting_date"].dt.strftime("%Y-%m-%d")
jobs["salary_usd"] = jobs["salary_usd"].astype("Int64")
jobs.to_csv(OUT / "job_postings.csv", index=False)

# ------------------------------------------------------------------ 2. salary regression (log salary, HC1 SEs)
reg = df.dropna(subset=["salary_usd"])
reg = reg[reg["employment_type"] != "Internship"]
bases = {"education": "Bachelor's Degree", "job_level": "Mid", "category": "Administration & HR",
         "province": "Phnom Penh", "company_type": "Local Private", "employment_type": "Full-time"}
X = reg[["experience_years", "english", "chinese", "num_digital_skills"]].astype(float)
for col, base in bases.items():
    d = pd.get_dummies(reg[col], prefix=col, prefix_sep="=", dtype=float)
    X = pd.concat([X, d.drop(columns=f"{col}={base}", errors="ignore")], axis=1)
X = pd.concat([X, pd.get_dummies(reg["year"], prefix="year", prefix_sep="=", drop_first=True, dtype=float)], axis=1)
X.insert(0, "const", 1.0)
A, y = X.values, np.log(reg["salary_usd"].values)
beta, *_ = np.linalg.lstsq(A, y, rcond=None)
resid = y - A @ beta
n, k = A.shape
inv = np.linalg.pinv(A.T @ A)
se = np.sqrt(np.diag(inv @ ((A * resid[:, None] ** 2).T @ A) @ inv * n / (n - k)))
r2 = 1 - (resid ** 2).sum() / ((y - y.mean()) ** 2).sum()

labels = [
    ("english", "English required"), ("chinese", "Chinese required"),
    ("num_digital_skills", "Each extra digital skill"), ("experience_years", "Each extra year of experience"),
    ("education=Master's Degree", "Master's (vs Bachelor's)"),
    ("education=High School", "High school (vs Bachelor's)"),
    ("company_type=Multinational", "Multinational (vs local private)"),
    ("company_type=NGO/INGO", "NGO/INGO (vs local private)"),
    ("province=Siem Reap", "Siem Reap (vs Phnom Penh)"),
    ("province=Battambang", "Battambang (vs Phnom Penh)"),
    ("province=Preah Sihanouk", "Preah Sihanouk (vs Phnom Penh)"),
]
cols = list(X.columns)
prem = []
for i, (term, label) in enumerate(labels, start=1):
    j = cols.index(term)
    b, s = beta[j], se[j]
    prem.append({"sort_order": i, "factor": label,
                 "premium_pct": round((math.exp(b) - 1) * 100, 2),
                 "ci_low_pct": round((math.exp(b - 1.96 * s) - 1) * 100, 2),
                 "ci_high_pct": round((math.exp(b + 1.96 * s) - 1) * 100, 2),
                 "p_value": float(f"{math.erfc(abs(b / s) / math.sqrt(2)):.3g}")})
pd.DataFrame(prem).to_csv(OUT / "salary_premiums.csv", index=False)
print(f"Regression: N={n:,}, R²={r2:.3f}")

# ------------------------------------------------------------------ 3. ML models
d = df.dropna(subset=["salary_usd"])
Xm, ym = d[CAT + NUM], np.log(d["salary_usd"])
X_tr, X_te, y_tr, y_te = train_test_split(Xm, ym, test_size=0.2, random_state=42)


def pre(drop=None):
    return ColumnTransformer([("cat", OneHotEncoder(handle_unknown="ignore", drop=drop, sparse_output=False), CAT)],
                             remainder="passthrough", verbose_feature_names_out=False)


models = {
    "Linear Regression": Pipeline([("pre", pre("first")), ("model", LinearRegression())]),
    "Random Forest": Pipeline([("pre", pre()), ("model", RandomForestRegressor(
        n_estimators=200, min_samples_leaf=3, n_jobs=-1, random_state=42))]),
    "Gradient Boosting": Pipeline([("pre", pre()), ("model", HistGradientBoostingRegressor(
        max_iter=500, learning_rate=0.05, random_state=42))]),
}
rows, true = [], np.exp(y_te)
for i, (name, pipe) in enumerate(models.items(), start=1):
    pipe.fit(X_tr, y_tr)
    pred = np.exp(pipe.predict(X_te))
    rows.append({"sort_order": i, "model": name, "mae_usd": round(mean_absolute_error(true, pred), 2),
                 "rmse_usd": round(float(np.sqrt(mean_squared_error(true, pred))), 2),
                 "r2": round(r2_score(y_te, np.log(pred)), 4), "test_rows": len(X_te)})
    print(f"{name}: MAE ${rows[-1]['mae_usd']}, R² {rows[-1]['r2']}")
pd.DataFrame(rows).to_csv(OUT / "model_metrics.csv", index=False)

# ------------------------------------------------------------------ 4. export the linear model for the website predictor
# log(salary) = intercept + coef[category=value] + ... + coef[experience_years] * years + ...
lin = models["Linear Regression"]
enc = lin.named_steps["pre"].named_transformers_["cat"]
coef = lin.named_steps["model"].coef_
coefs = [{"feature": "intercept", "value": "", "coef": float(lin.named_steps["model"].intercept_)}]
pos = 0
for feat, cats, dropped in zip(CAT, enc.categories_, enc.drop_idx_):
    for j, c in enumerate(cats):
        if j == dropped:
            coefs.append({"feature": feat, "value": str(c), "coef": 0.0})  # baseline category
        else:
            coefs.append({"feature": feat, "value": str(c), "coef": float(coef[pos])})
            pos += 1
for feat in NUM:
    coefs.append({"feature": feat, "value": "", "coef": float(coef[pos])})
    pos += 1
assert pos == len(coef)
pd.DataFrame(coefs).to_csv(OUT / "model_coefficients.csv", index=False)

# check the exported formula gives the same predictions as scikit-learn
lookup = {(r["feature"], r["value"]): r["coef"] for r in coefs}
sample = X_te.head(200)
manual = [math.exp(lookup[("intercept", "")] + sum(lookup.get((f, str(r[f])), 0.0) for f in CAT)
                   + sum(lookup[(f, "")] * r[f] for f in NUM)) for _, r in sample.iterrows()]
assert np.allclose(manual, np.exp(lin.predict(sample)), rtol=1e-6), "exported coefficients do not match"
print("Exported predictor coefficients match scikit-learn ✓")
print("Done. Files written to", OUT)
