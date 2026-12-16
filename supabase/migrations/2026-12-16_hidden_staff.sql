-- Hidden staff: a login with normal access (e.g. an admin) whose own record never appears in
-- the company's lists: employees, attendance, payroll, payslip runs, birthdays, missed punch-in
-- alerts. Set only in the database (employees.hidden = true); the app's forms never show it.
-- Install after 2026-12-16_settings_admin.sql. Undo: 2026-12-16_hidden_staff_UNDO.sql
alter table public.employees add column if not exists hidden boolean not null default false;

do $$
declare d text;
begin
  d := pg_get_functiondef('public.team_birthdays()'::regprocedure);
  if d not like '%not hidden%' then execute replace(d, 'where active and ', 'where active and not hidden and '); end if;
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  if d not like '%not e.hidden%' then execute replace(d, 'where e.active and ', 'where e.active and not e.hidden and '); end if;
end $$;
