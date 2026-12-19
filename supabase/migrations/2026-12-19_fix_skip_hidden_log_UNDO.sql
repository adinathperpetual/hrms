-- Undo 2026-12-19_fix_skip_hidden_log.sql: puts back the 16 Dec version (has the punch-in bug).
create or replace function public.skip_hidden_log()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if public.is_hidden_actor(new.actor_id) then return null; end if;
  if tg_table_name = 'request_log' and public.is_hidden_actor(new.employee_id) then return null; end if;
  if tg_table_name = 'audit_logs' and new.target_table = 'employees' and public.is_hidden_actor(nullif(new.target_id, '')::uuid) then return null; end if;
  return new;
exception when invalid_text_representation then return new;
end $function$;
