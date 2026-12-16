-- Undo 2026-12-16_hidden_staff.sql: hidden people show in lists again.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.team_birthdays()'::regprocedure);
  execute replace(d, ' and not hidden', '');
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  execute replace(d, ' and not e.hidden', '');
end $$;
alter table public.employees drop column if exists hidden;
