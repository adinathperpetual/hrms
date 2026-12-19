-- Fix: punching in with a late reason failed with
--   record "new" has no field "target_table"
-- skip_hidden_log() runs on both audit_logs and request_log. One check mixed the
-- table-name test and a column that only audit_logs has in the same expression,
-- so a request_log insert (a late arrival sent to HR) broke. Each table's check
-- is now in its own block, so a column is only read on the table that has it.
-- Same behaviour as before otherwise. Undo: 2026-12-19_fix_skip_hidden_log_UNDO.sql
create or replace function public.skip_hidden_log()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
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
