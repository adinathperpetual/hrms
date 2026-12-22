-- Undo of 2026-12-22_pan_lookup_limit.sql: the PAN functions as they were, log functions as after fix 1.
create or replace function public.find_employee_by_pan(p_pan text)
 returns table(employee_id uuid, emp_code text, full_name text, active boolean)
 language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
begin
  if not public.is_hr() then return; end if;
  return query select e.id, e.emp_code, e.full_name, e.active from public.employees e
    where e.company_id = public.current_company_id() and not e.hidden
      and e.pan_hash = public.pan_fingerprint(p_pan);
end $function$;

create or replace function public.pan_matches(p_emp uuid, p_pan text)
 returns boolean language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
declare e public.employees;
begin
  select * into e from public.employees where id = p_emp;
  if e.id is null then return false; end if;
  if not (e.id = public.current_employee_id()
          or (public.is_hr() and e.company_id = public.current_company_id() and not e.hidden)) then
    raise exception 'Only the employee or HR can check this.';
  end if;
  return e.pan_hash is not null and e.pan_hash = public.pan_fingerprint(p_pan);
end $function$;

drop function if exists public.pan_lookup_allowed(uuid);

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

