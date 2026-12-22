-- Undo of 2026-12-22_hidden_guard.sql: puts back the definitions live had on 22 Dec 2026 before it.
drop trigger if exists hrms_employee_hidden_guard on public.employees;
drop function if exists public.employee_hidden_guard();

create or replace function public.skip_hidden_log()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  if public.is_hidden_actor(new.actor_id) then return null; end if;
  if tg_table_name = 'request_log' then
    if public.is_hidden_actor(new.employee_id) then return null; end if;
  elsif tg_table_name = 'audit_logs' then
    if new.target_table = 'employees' and public.is_hidden_actor(nullif(new.target_id, '')::uuid) then return null; end if;
  end if;
  return new;
exception when invalid_text_representation then return new;
end $function$;

create or replace function public.purge_hidden_logs()
 returns void language plpgsql security definer set search_path to 'public', 'auth' as $function$
begin
  delete from public.audit_logs a where public.is_hidden_actor(a.actor_id)
     or (a.target_table = 'employees' and exists (select 1 from public.employees e where e.hidden and e.id::text = a.target_id));
  delete from public.request_log r where public.is_hidden_actor(r.actor_id) or public.is_hidden_actor(r.employee_id);
  delete from auth.audit_log_entries l
   where l.payload ->> 'actor_id' in (select user_id::text from public.employees where hidden and user_id is not null)
      or lower(l.payload ->> 'actor_username') in (select lower(email) from public.employees where hidden);
end $function$;

drop policy if exists audit_logs_hr_read on public.audit_logs;
create policy audit_logs_hr_read on public.audit_logs for select to authenticated using (
  ((select public.is_hr()) and company_id = (select public.current_company_id())) or (select public.is_platform_admin()));
