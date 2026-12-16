-- Undo 2026-12-16_hidden_privacy.sql.
select cron.unschedule(jobid) from cron.job where jobname = 'purge-hidden-logs';
drop function if exists public.purge_hidden_logs();
drop trigger if exists skip_hidden_log on public.audit_logs;
drop trigger if exists skip_hidden_log on public.request_log;
drop function if exists public.skip_hidden_log();
do $$
declare t text; d text;
begin
  foreach t in array array['attendance','attendance_regularizations','compliance_records','hr_documents','leave_requests',
                           'missed_punchin_alerts','notifications','payslips','profile_change_requests','regularisations',
                           'request_log','salary_adjustments'] loop
    execute format('drop policy if exists %I on public.%I', t || '_hidden', t);
  end loop;
  d := pg_get_functiondef('public.alert_desk(uuid)'::regprocedure);
  execute replace(d, ' and not e.hidden', '');
end $$;
drop policy if exists employees_hidden on public.employees;
drop function if exists public.is_hidden_emp(uuid);
drop function if exists public.is_hidden_actor(uuid);
