-- =====================================================================
-- Map update: province locations for the Google Map
-- Run once in Supabase: SQL Editor → New query → paste → Run.
-- (Safe to run again: it updates the rows instead of duplicating them.)
-- Coordinates are each province's capital town.
-- =====================================================================

create table if not exists public.provinces (
  province    text primary key,          -- must match job_postings.province
  capital     text not null,
  latitude    double precision not null,
  longitude   double precision not null
);

insert into public.provinces (province, capital, latitude, longitude) values
  ('Phnom Penh',       'Phnom Penh',       11.5564, 104.9282),
  ('Siem Reap',        'Siem Reap',        13.3633, 103.8564),
  ('Preah Sihanouk',   'Sihanoukville',    10.6093, 103.5296),
  ('Battambang',       'Battambang',       13.0957, 103.2022),
  ('Kandal',           'Ta Khmau',         11.4833, 104.9500),
  ('Kampong Cham',     'Kampong Cham',     11.9933, 105.4635),
  ('Kampong Speu',     'Chbar Mon',        11.4500, 104.5167),
  ('Takeo',            'Doun Kaev',        10.9908, 104.7850),
  ('Kampot',           'Kampot',           10.6104, 104.1815),
  ('Banteay Meanchey', 'Serei Saophoan',   13.5859, 102.9737),
  ('Svay Rieng',       'Svay Rieng',       11.0879, 105.7993)
on conflict (province) do update
  set capital = excluded.capital, latitude = excluded.latitude, longitude = excluded.longitude;

alter table public.provinces enable row level security;
drop policy if exists "Public read" on public.provinces;
create policy "Public read" on public.provinces for select to anon, authenticated using (true);
grant select on public.provinces to anon, authenticated;

-- Map data: one row per province with its location and job-market figures, using the page filters.
create or replace function public.get_province_map(p_year int default null, p_category text default null)
returns table (province text, capital text, latitude double precision, longitude double precision,
               postings bigint, share_pct numeric, median_salary numeric,
               pct_english numeric, pct_chinese numeric, pct_digital numeric, top_category text)
language sql stable as $$
  with f as (
    select * from public.job_postings
    where (p_year is null or year = p_year)
      and (p_category is null or category = p_category)
  ),
  agg as (
    select province, count(*) as postings,
           round(100.0 * count(*) / sum(count(*)) over (), 1) as share_pct,
           round(percentile_cont(0.5) within group (order by salary_usd)::numeric, 0) as median_salary,
           round(100.0 * avg(english), 1) as pct_english,
           round(100.0 * avg(chinese), 1) as pct_chinese,
           round(100.0 * avg((num_digital_skills > 0)::int), 1) as pct_digital
    from f group by province
  ),
  top_cat as (
    select distinct on (province) province, category
    from f group by province, category
    order by province, count(*) desc, category
  )
  select p.province, p.capital, p.latitude, p.longitude,
         coalesce(a.postings, 0), coalesce(a.share_pct, 0), a.median_salary,
         a.pct_english, a.pct_chinese, a.pct_digital, t.category
  from public.provinces p
  left join agg a on a.province = p.province
  left join top_cat t on t.province = p.province
  order by coalesce(a.postings, 0) desc;
$$;

grant execute on function public.get_province_map(int, text) to anon, authenticated;
