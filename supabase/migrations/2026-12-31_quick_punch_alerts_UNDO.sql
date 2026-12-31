-- Undo 2026-12-31_quick_punch_alerts.sql: back to 1 hour, run by the GitHub job.
select cron.unschedule(jobid) from cron.job where jobname = 'punch-alerts';
do $$
declare d text;
begin
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  execute replace(replace(d, '+ make_interval(mins => coalesce(s.grace_minutes, 15) + 5)', '+ interval ''1 hour'''), '5 minutes after office start + grace', '1 hour after office start');
  d := pg_get_functiondef('public.notify_missed_punchouts()'::regprocedure);
  execute replace(d, 'public.office_day_end(a.work_date, s)) at time zone ''Asia/Kolkata'') + interval ''5 minutes''', 'coalesce(s.office_end, ''19:00'')) at time zone ''Asia/Kolkata'') + interval ''1 hour''');
end $$;
drop function if exists public.office_day_end(date, public.settings);
