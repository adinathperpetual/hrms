-- Punch alerts within 5 minutes (employee and HR / manager both get them):
--   - no punch-in: 5 minutes after office start + grace (inside the grace period nobody is late yet)
--   - no punch-out: 5 minutes after office closing (short Saturdays: the short-day end time)
-- They run every minute from the database (pg_cron) instead of every 30 minutes from GitHub.
-- Each alert still goes out once per person per day.
-- Install after 2026-12-31_split_leave.sql. Undo: 2026-12-31_quick_punch_alerts_UNDO.sql
create or replace function public.office_day_end(d date, s public.settings) returns time
language sql stable set search_path = public as $$
  select case
    when extract(dow from d)::int = 6 and (public.saturday_kind(d, s) = 'half'
         or (s.saturday_rule is null and ceil(extract(day from d) / 7.0)::int = any (coalesce(s.short_saturdays, '{}'))))
      then coalesce(s.short_day_end, '14:00')
    else coalesce(s.office_end, '19:00') end
$$;

do $$
declare d text; n text;
begin
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  n := replace(d, '-- 1 hour after office start, still the same day', '-- 5 minutes after office start + grace, still the same day');
  n := replace(n, 'at time zone ''Asia/Kolkata'') + interval ''1 hour''', 'at time zone ''Asia/Kolkata'') + make_interval(mins => coalesce(s.grace_minutes, 15) + 5)');
  if n = d and d not like '%grace_minutes, 15) + 5%' then raise exception 'notify_missed_punchins: text to change not found'; end if;
  execute n;

  d := pg_get_functiondef('public.notify_missed_punchouts()'::regprocedure);
  n := replace(d, 'now() > ((a.work_date + coalesce(s.office_end, ''19:00'')) at time zone ''Asia/Kolkata'') + interval ''1 hour''',
                  'now() > ((a.work_date + public.office_day_end(a.work_date, s)) at time zone ''Asia/Kolkata'') + interval ''5 minutes''');
  if n = d and d not like '%office_day_end%' then raise exception 'notify_missed_punchouts: text to change not found'; end if;
  execute n;
end $$;

select cron.unschedule(jobid) from cron.job where jobname = 'punch-alerts';
select cron.schedule('punch-alerts', '* * * * *', 'select public.notify_missed_punchins(); select public.notify_missed_punchouts();');
