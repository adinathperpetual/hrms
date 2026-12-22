-- Security fix 1 (22 Dec 2026): nobody signed in to the app can hide or unhide a login, and full-PAN
-- views and exports are always logged, even for a hidden login.
--   * Before: any HR or admin could set their own record to hidden. They then vanished from staff
--     lists and their actions (including viewing full PAN) stopped being logged.
--   * Now: "hidden" can only be set in the database (SQL editor or server jobs), as intended.
--   * pan.view and pan.export_unmasked rows are kept for hidden logins too. Company HR still doesn't
--     see a hidden person's rows; the HRMS owner and the SQL editor do.
-- Install after 2026-12-21_pan_masking.sql. Undo: 2026-12-22_hidden_guard_UNDO.sql

create or replace function public.employee_hidden_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- the database itself (SQL editor, jobs)
  if (tg_op = 'INSERT' and new.hidden) or (tg_op = 'UPDATE' and new.hidden is distinct from old.hidden) then
    raise exception 'Hidden logins can only be set by the HRMS owner in the database.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.employee_hidden_guard() from public, anon, authenticated;
drop trigger if exists hrms_employee_hidden_guard on public.employees;
create trigger hrms_employee_hidden_guard before insert or update of hidden on public.employees
  for each row execute function public.employee_hidden_guard();

-- Logs: drop a hidden person's rows as before, except full-PAN views and exports.
create or replace function public.skip_hidden_log()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if tg_table_name = 'audit_logs' then
    if new.action in ('pan.view', 'pan.export_unmasked') then return new; end if;
  end if;
  if public.is_hidden_actor(new.actor_id) then return null; end if;
  if tg_table_name = 'request_log' then
    if public.is_hidden_actor(new.employee_id) then return null; end if;
  elsif tg_table_name = 'audit_logs' then
    if new.target_table = 'employees' and public.is_hidden_actor(nullif(new.target_id, '')::uuid) then return null; end if;
  end if;
  return new;
exception when invalid_text_representation then return new;
end $function$;
revoke all on function public.skip_hidden_log() from public, anon, authenticated;

create or replace function public.purge_hidden_logs()
 returns void language plpgsql security definer set search_path to 'public', 'auth' as $function$
begin
  delete from public.audit_logs a
   where a.action not in ('pan.view', 'pan.export_unmasked')
     and (public.is_hidden_actor(a.actor_id)
          or (a.target_table = 'employees' and exists (select 1 from public.employees e where e.hidden and e.id::text = a.target_id)));
  delete from public.request_log r where public.is_hidden_actor(r.actor_id) or public.is_hidden_actor(r.employee_id);
  delete from auth.audit_log_entries l
   where l.payload ->> 'actor_id' in (select user_id::text from public.employees where hidden and user_id is not null)
      or lower(l.payload ->> 'actor_username') in (select lower(email) from public.employees where hidden);
end $function$;

-- Company HR doesn't see a hidden person's kept PAN rows; the owner does.
drop policy if exists audit_logs_hr_read on public.audit_logs;
create policy audit_logs_hr_read on public.audit_logs for select to authenticated using (
  ((select public.is_hr()) and company_id = (select public.current_company_id()) and not public.is_hidden_actor(actor_id))
  or (select public.is_platform_admin()));
