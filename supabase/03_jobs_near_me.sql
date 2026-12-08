-- =====================================================================
-- "Find jobs near me" update
-- Run once in Supabase AFTER 02_provinces.sql: SQL Editor → New query → paste → Run.
--
-- Job postings only record their province, so "near me" means: provinces whose
-- capital town is within p_radius_km of the visitor (the closest province is
-- always included). Popular jobs are counted over the latest 12 months of data.
-- The visitor's location is only used for this calculation and is not stored.
-- =====================================================================

-- Distance in km between two points on Earth (haversine formula)
create or replace function public.distance_km(lat1 double precision, lng1 double precision,
                                              lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 6371 * 2 * asin(sqrt(
           power(sin(radians(lat2 - lat1) / 2), 2) +
           cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$$;

create or replace function public.get_nearby_jobs(p_lat double precision, p_lng double precision,
                                                  p_radius_km double precision default 50,
                                                  p_category text default null,
                                                  p_skill text default null)
returns json language sql stable as $$
  with dist as (
    select p.province, p.latitude, p.longitude,
           round(public.distance_km(p_lat, p_lng, p.latitude, p.longitude)::numeric, 0) as distance_km
    from public.provinces p
  ),
  near as (   -- provinces within the radius, plus the closest one
    select * from dist
    where distance_km <= p_radius_km
       or province = (select province from dist order by distance_km limit 1)
  ),
  latest as (select max(posting_date) as d from public.job_postings),
  f as (      -- matching postings from the latest 12 months
    select j.*, n.distance_km
    from public.job_postings j
    join near n on n.province = j.province
    cross join latest
    where j.posting_date > latest.d - interval '12 months'
      and (p_category is null or j.category = p_category)
      and (p_skill is null or ';' || j.skills || ';' ilike '%;' || p_skill || ';%')
  )
  select json_build_object(
    'window_start', (select (d - interval '12 months')::date from latest),
    'window_end',   (select d from latest),
    'total',        (select count(*) from f),
    'provinces', (select coalesce(json_agg(x order by x.distance_km), '[]') from (
        select n.province, n.latitude, n.longitude, n.distance_km,
               (select count(*) from f where f.province = n.province) as postings
        from near n) x),
    'popular_jobs', (select coalesce(json_agg(x), '[]') from (
        select job_title, count(*) as postings,
               round(percentile_cont(0.5) within group (order by salary_usd)::numeric, 0) as median_salary,
               mode() within group (order by category) as category
        from f group by job_title order by count(*) desc, job_title limit 10) x),
    'top_sectors', (select coalesce(json_agg(x), '[]') from (
        select category, count(*) as postings,
               round(100.0 * count(*) / sum(count(*)) over (), 1) as share_pct,
               round(percentile_cont(0.5) within group (order by salary_usd)::numeric, 0) as median_salary
        from f group by category order by count(*) desc limit 6) x),
    'top_skills', (select coalesce(json_agg(x), '[]') from (
        select s.skill, count(*) as postings
        from f cross join lateral unnest(string_to_array(f.skills, ';')) as s(skill)
        where s.skill <> '' and (p_skill is null or s.skill not ilike p_skill)
        group by s.skill order by count(*) desc limit 8) x),
    'latest', (select coalesce(json_agg(x), '[]') from (
        select job_id, posting_date, job_title, category, job_level, province, distance_km,
               education, experience_years, employment_type, salary_usd, skills
        from f order by posting_date desc, job_id limit 20) x)
  );
$$;

grant execute on function public.distance_km(double precision, double precision, double precision, double precision) to anon, authenticated;
grant execute on function public.get_nearby_jobs(double precision, double precision, double precision, text, text) to anon, authenticated;

-- List of every skill, for the "My skill" dropdown
create or replace function public.get_all_skills()
returns table (skill text, postings bigint) language sql stable as $$
  select s.skill, count(*) from public.job_postings j
  cross join lateral unnest(string_to_array(j.skills, ';')) as s(skill)
  where s.skill <> '' group by s.skill order by s.skill;
$$;
grant execute on function public.get_all_skills() to anon, authenticated;
