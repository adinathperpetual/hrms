-- Undo 2026-12-16_settings_admin.sql. Change any settings admin to another role first.
do $$
declare t text;
begin
  foreach t in array array['office_locations','work_modes','holidays','company_documents','letterheads'] loop
    execute format('drop policy if exists %I on public.%I', t || '_settings_admin', t);
  end loop;
end $$;
drop policy if exists settings_settings_admin on public.settings;
drop policy if exists compliance_settings_admin on public.compliance_records;
drop policy if exists hrms_docs_settings_admin on storage.objects;
drop policy if exists hrms_compliance_settings_admin on storage.objects;
do $$
declare d text;
begin
  d := pg_get_functiondef('public.team_birthdays()'::regprocedure);
  execute replace(d, ' and role <> ''settings_admin''', '');
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  execute replace(d, ' and e.role <> ''settings_admin''', '');
end $$;
drop function if exists public.is_settings_admin();
alter table public.employees drop constraint if exists employees_role_chk;
alter table public.employees add constraint employees_role_chk check (role in ('employee','manager','hr','admin'));
