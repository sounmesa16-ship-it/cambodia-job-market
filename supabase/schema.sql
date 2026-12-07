-- =====================================================================
-- Cambodia Job Market Analytics — Supabase database setup
-- Run this whole file once in Supabase: SQL Editor → New query → Run.
-- It creates the tables, makes them read-only for website visitors,
-- and creates the functions the website calls for each chart.
-- =====================================================================

-- ---------------------------------------------------------------- tables
create table if not exists public.job_postings (
  job_id              text primary key,
  posting_date        date    not null,
  year                integer not null,
  job_title           text,
  category            text    not null,
  job_level           text,
  province            text    not null,
  company_type        text,
  company_size        text,
  employment_type     text,
  work_mode           text,
  education           text,
  experience_years    integer,
  english             smallint not null default 0,   -- 1 = English required
  chinese             smallint not null default 0,   -- 1 = Chinese required
  num_digital_skills  integer  not null default 0,
  skills              text,                          -- skills separated by ";"
  salary_usd          numeric,                       -- monthly, midpoint of range; empty = "Negotiable"
  source              text
);

create index if not exists job_postings_year_idx     on public.job_postings (year);
create index if not exists job_postings_category_idx on public.job_postings (category);
create index if not exists job_postings_province_idx on public.job_postings (province);

create table if not exists public.salary_premiums (
  sort_order  integer primary key,
  factor      text    not null,
  premium_pct numeric not null,
  ci_low_pct  numeric not null,
  ci_high_pct numeric not null,
  p_value     double precision not null
);

create table if not exists public.model_metrics (
  sort_order integer primary key,
  model      text    not null,
  mae_usd    numeric not null,
  rmse_usd   numeric not null,
  r2         numeric not null,
  test_rows  integer not null
);

create table if not exists public.model_coefficients (
  feature text not null,
  value   text,
  coef    double precision not null
);

-- ---------------------------------------------------------------- security: visitors can only read
alter table public.job_postings       enable row level security;
alter table public.salary_premiums    enable row level security;
alter table public.model_metrics      enable row level security;
alter table public.model_coefficients enable row level security;

drop policy if exists "Public read" on public.job_postings;
drop policy if exists "Public read" on public.salary_premiums;
drop policy if exists "Public read" on public.model_metrics;
drop policy if exists "Public read" on public.model_coefficients;
create policy "Public read" on public.job_postings       for select to anon, authenticated using (true);
create policy "Public read" on public.salary_premiums    for select to anon, authenticated using (true);
create policy "Public read" on public.model_metrics      for select to anon, authenticated using (true);
create policy "Public read" on public.model_coefficients for select to anon, authenticated using (true);

grant select on public.job_postings, public.salary_premiums, public.model_metrics, public.model_coefficients
  to anon, authenticated;

-- ---------------------------------------------------------------- functions used by the website
-- Every function takes optional filters. NULL means "all".

-- Filter dropdown options
create or replace function public.get_filter_options()
returns json language sql stable as $$
  select json_build_object(
    'years',      (select json_agg(distinct year order by year) from public.job_postings),
    'categories', (select json_agg(distinct category order by category) from public.job_postings),
    'provinces',  (select json_agg(distinct province order by province) from public.job_postings)
  );
$$;

-- Headline figures
create or replace function public.get_kpis(p_year int default null, p_category text default null, p_province text default null)
returns table (postings bigint, median_salary numeric, pct_english numeric, pct_digital numeric,
               pct_phnom_penh numeric, pct_negotiable numeric)
language sql stable as $$
  select count(*),
         round(percentile_cont(0.5) within group (order by salary_usd)::numeric, 0),
         round(100.0 * avg(english), 1),
         round(100.0 * avg((num_digital_skills > 0)::int), 1),
         round(100.0 * avg((province = 'Phnom Penh')::int), 1),
         round(100.0 * avg((salary_usd is null)::int), 1)
  from public.job_postings
  where (p_year is null or year = p_year)
    and (p_category is null or category = p_category)
    and (p_province is null or province = p_province);
$$;

-- Growth in postings, first year to last (ignores the year filter)
create or replace function public.get_growth(p_category text default null, p_province text default null)
returns table (first_year int, last_year int, first_postings bigint, last_postings bigint, growth_pct numeric)
language sql stable as $$
  with y as (
    select year, count(*) as n from public.job_postings
    where (p_category is null or category = p_category)
      and (p_province is null or province = p_province)
    group by year
  )
  select f.year, l.year, f.n, l.n, round(100.0 * (l.n::numeric / f.n - 1), 1)
  from (select * from y order by year asc  limit 1) f,
       (select * from y order by year desc limit 1) l;
$$;

-- Postings per month
create or replace function public.get_monthly(p_year int default null, p_category text default null, p_province text default null)
returns table (month date, postings bigint)
language sql stable as $$
  select date_trunc('month', posting_date)::date as month, count(*)
  from public.job_postings
  where (p_year is null or year = p_year)
    and (p_category is null or category = p_category)
    and (p_province is null or province = p_province)
  group by 1 order by 1;
$$;

-- Change in each sector's share of postings, first year to last (percentage points)
create or replace function public.get_sector_shift(p_province text default null)
returns table (category text, first_share_pct numeric, last_share_pct numeric, change_pp numeric)
language sql stable as $$
  with base as (
    select * from public.job_postings where (p_province is null or province = p_province)
  ),
  yrs as (select min(year) as y0, max(year) as y1 from base),
  shares as (
    select b.category,
           100.0 * count(*) filter (where b.year = yrs.y0) / nullif(sum(count(*) filter (where b.year = yrs.y0)) over (), 0) as s0,
           100.0 * count(*) filter (where b.year = yrs.y1) / nullif(sum(count(*) filter (where b.year = yrs.y1)) over (), 0) as s1
    from base b cross join yrs
    group by b.category
  )
  select category, round(s0, 1), round(s1, 1), round(s1 - s0, 1)
  from shares order by s1 - s0 desc;
$$;

-- Postings, share and median salary broken down by one dimension:
-- p_dim = 'category' | 'province' | 'job_level' | 'education' | 'language'
create or replace function public.get_breakdown(p_dim text, p_year int default null, p_category text default null,
                                                p_province text default null)
returns table (label text, postings bigint, share_pct numeric, median_salary numeric, pct_chinese numeric)
language sql stable as $$
  with f as (
    select *,
           case p_dim
             when 'category'  then category
             when 'province'  then province
             when 'job_level' then job_level
             when 'education' then education
             when 'language'  then case when english = 1 and chinese = 1 then 'Khmer + English + Chinese'
                                        when chinese = 1 then 'Khmer + Chinese'
                                        when english = 1 then 'Khmer + English'
                                        else 'Khmer only' end
           end as lbl
    from public.job_postings
    where (p_year is null or year = p_year)
      and (p_category is null or category = p_category)
      and (p_province is null or province = p_province)
  )
  select lbl, count(*),
         round(100.0 * count(*) / sum(count(*)) over (), 1),
         round(percentile_cont(0.5) within group (order by salary_usd)::numeric, 0),
         round(100.0 * avg(chinese), 1)
  from f where lbl is not null
  group by lbl order by count(*) desc;
$$;

-- Most requested skills (share of filtered postings)
create or replace function public.get_top_skills(p_year int default null, p_category text default null,
                                                 p_province text default null, p_limit int default 15)
returns table (skill text, postings bigint, share_pct numeric)
language sql stable as $$
  with f as (
    select skills from public.job_postings
    where (p_year is null or year = p_year)
      and (p_category is null or category = p_category)
      and (p_province is null or province = p_province)
  ), total as (select count(*) as n from f)
  select s.skill, count(*), round(100.0 * count(*) / max(total.n), 1)
  from f cross join lateral unnest(string_to_array(f.skills, ';')) as s(skill) cross join total
  where s.skill <> ''
  group by s.skill order by count(*) desc limit p_limit;
$$;

-- Fastest-growing skills, first year to last (ignores the year filter)
create or replace function public.get_skill_growth(p_category text default null, p_province text default null,
                                                   p_min_share numeric default 2, p_limit int default 10)
returns table (skill text, first_share_pct numeric, last_share_pct numeric, growth_pct numeric)
language sql stable as $$
  with f as (
    select year, skills from public.job_postings
    where (p_category is null or category = p_category)
      and (p_province is null or province = p_province)
  ),
  yrs as (select min(year) as y0, max(year) as y1 from f),
  n as (select count(*) filter (where f.year = yrs.y0) as n0, count(*) filter (where f.year = yrs.y1) as n1
        from f cross join yrs),
  s as (
    select sk.skill,
           100.0 * count(*) filter (where f.year = yrs.y0) / max(n.n0) as s0,
           100.0 * count(*) filter (where f.year = yrs.y1) / max(n.n1) as s1
    from f cross join lateral unnest(string_to_array(f.skills, ';')) as sk(skill)
         cross join yrs cross join n
    where sk.skill <> ''
    group by sk.skill
  )
  select skill, round(s0, 1), round(s1, 1), round(100.0 * (s1 / s0 - 1), 1)
  from s where s0 > 0 and s1 >= p_min_share
  order by s1 / s0 desc limit p_limit;
$$;

-- Share of postings requiring at least one digital skill, by year (ignores the year filter)
create or replace function public.get_digital_trend(p_category text default null, p_province text default null)
returns table (year int, pct_digital numeric)
language sql stable as $$
  select year, round(100.0 * avg((num_digital_skills > 0)::int), 1)
  from public.job_postings
  where (p_category is null or category = p_category)
    and (p_province is null or province = p_province)
  group by year order by year;
$$;

grant execute on all functions in schema public to anon, authenticated;
