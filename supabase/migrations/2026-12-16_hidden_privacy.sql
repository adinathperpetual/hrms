-- Hidden staff, part 2: nobody else (HR or admins included) can see a hidden person or anything
-- tied to them, and their activity and sign-in logs are not kept.
--   - Rules on every table with staff rows: a hidden person's rows are visible only to them.
--   - No HR / manager alerts about a hidden person's requests.
--   - audit_logs and request_log never store entries made by or about a hidden person.
--   - Supabase's own sign-in history (auth.audit_log_entries) for hidden people is deleted every
--     10 minutes (pg_cron). Supabase's platform logs (dashboard → Logs) can't be deleted from here.
-- Install after 2026-12-16_hidden_staff.sql. Undo: 2026-12-16_hidden_privacy_UNDO.sql
create or replace function public.is_hidden_emp(p_emp uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select hidden from public.employees where id = p_emp), false)
$$;
create or replace function public.is_hidden_actor(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_id is not null and exists (select 1 from public.employees where hidden and (user_id = p_id or id = p_id))
$$;
revoke all on function public.is_hidden_emp(uuid) from public, anon;
revoke all on function public.is_hidden_actor(uuid) from public, anon;
grant execute on function public.is_hidden_emp(uuid) to authenticated;
grant execute on function public.is_hidden_actor(uuid) to authenticated;

drop policy if exists employees_hidden on public.employees;
create policy employees_hidden on public.employees as restrictive for all to authenticated
  using (not hidden or user_id = (select auth.uid()))
  with check (not hidden or user_id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['attendance','attendance_regularizations','compliance_records','hr_documents','leave_requests',
                           'missed_punchin_alerts','notifications','payslips','profile_change_requests','regularisations',
                           'request_log','salary_adjustments'] loop
    execute format('drop policy if exists %I on public.%I', t || '_hidden', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated
                    using (employee_id is null or employee_id = (select public.current_employee_id()) or not public.is_hidden_emp(employee_id))
                    with check (employee_id is null or employee_id = (select public.current_employee_id()) or not public.is_hidden_emp(employee_id))', t || '_hidden', t);
  end loop;
end $$;

-- No desk alerts (HR, admins, manager) about a hidden person.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.alert_desk(uuid)'::regprocedure);
  if d not like '%not e.hidden%' then execute replace(d, 'where e.id = p_emp and', 'where e.id = p_emp and not e.hidden and'); end if;
end $$;

-- Logs: drop entries made by or about a hidden person before they are stored.
create or replace function public.skip_hidden_log() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_hidden_actor(new.actor_id) then return null; end if;
  if tg_table_name = 'request_log' and public.is_hidden_actor(new.employee_id) then return null; end if;
  if tg_table_name = 'audit_logs' and new.target_table = 'employees' and public.is_hidden_actor(nullif(new.target_id, '')::uuid) then return null; end if;
  return new;
exception when invalid_text_representation then return new;
end $$;
drop trigger if exists skip_hidden_log on public.audit_logs;
create trigger skip_hidden_log before insert on public.audit_logs for each row execute function public.skip_hidden_log();
drop trigger if exists skip_hidden_log on public.request_log;
create trigger skip_hidden_log before insert on public.request_log for each row execute function public.skip_hidden_log();

-- Deletes what is already stored, including Supabase's sign-in history for hidden people.
create or replace function public.purge_hidden_logs() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  delete from public.audit_logs a where public.is_hidden_actor(a.actor_id)
     or (a.target_table = 'employees' and exists (select 1 from public.employees e where e.hidden and e.id::text = a.target_id));
  delete from public.request_log r where public.is_hidden_actor(r.actor_id) or public.is_hidden_actor(r.employee_id);
  delete from auth.audit_log_entries l
   where l.payload ->> 'actor_id' in (select user_id::text from public.employees where hidden and user_id is not null)
      or lower(l.payload ->> 'actor_username') in (select lower(email) from public.employees where hidden);
end $$;
revoke all on function public.purge_hidden_logs() from public, anon, authenticated;
select public.purge_hidden_logs();

create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'purge-hidden-logs';
select cron.schedule('purge-hidden-logs', '*/10 * * * *', 'select public.purge_hidden_logs()');
