-- "Settings admin": a role that manages the company's set-up (company details, logo, letterhead,
-- offices, holidays, punch-in options, policy documents, the company compliance checklist)
-- but never sees staff: the database gives them no employees, attendance, leave, payslips,
-- salaries or employee forms (those rules check is_hr(), which this role is not).
-- A settings admin is also kept out of staff lists, payroll, birthdays and missed punch-in alerts.
-- Install after 2026-12-16_app_push.sql. Undo: 2026-12-16_settings_admin_UNDO.sql
alter table public.employees drop constraint if exists employees_role_chk;
alter table public.employees add constraint employees_role_chk check (role in ('employee','manager','hr','admin','settings_admin'));

create or replace function public.is_settings_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.employees where user_id = auth.uid() and active and role = 'settings_admin')
$$;
revoke all on function public.is_settings_admin() from public, anon;
grant execute on function public.is_settings_admin() to authenticated;

-- Extra rules for the company set-up tables (the "same company" rule on each table still applies).
do $$
declare t text;
begin
  foreach t in array array['office_locations','work_modes','holidays','company_documents','letterheads'] loop
    execute format('drop policy if exists %I on public.%I', t || '_settings_admin', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select public.is_settings_admin())) with check ((select public.is_settings_admin()))', t || '_settings_admin', t);
  end loop;
end $$;
drop policy if exists settings_settings_admin on public.settings;
create policy settings_settings_admin on public.settings for update to authenticated
  using ((select public.is_settings_admin())) with check ((select public.is_settings_admin()));
-- Company checklist rows only, never an employee's forms.
drop policy if exists compliance_settings_admin on public.compliance_records;
create policy compliance_settings_admin on public.compliance_records for all to authenticated
  using ((select public.is_settings_admin()) and employee_id is null)
  with check ((select public.is_settings_admin()) and employee_id is null);

-- Files: company documents and letterhead, and the company's compliance folder.
drop policy if exists hrms_docs_settings_admin on storage.objects;
create policy hrms_docs_settings_admin on storage.objects for all to authenticated
  using (bucket_id = 'company-docs' and (select public.is_settings_admin()) and public.storage_file_company(bucket_id, name) = (select public.current_company_id()))
  with check (bucket_id = 'company-docs' and (select public.is_settings_admin()) and (storage.foldername(name))[1] = (select public.current_company_id())::text);
drop policy if exists hrms_compliance_settings_admin on storage.objects;
create policy hrms_compliance_settings_admin on storage.objects for all to authenticated
  using (bucket_id = 'compliance' and (select public.is_settings_admin()) and (storage.foldername(name))[1] = (select public.current_company_id())::text and (storage.foldername(name))[2] = 'company')
  with check (bucket_id = 'compliance' and (select public.is_settings_admin()) and (storage.foldername(name))[1] = (select public.current_company_id())::text and (storage.foldername(name))[2] = 'company');

-- Keep settings admins out of birthdays and missed punch-in alerts (they don't punch in).
do $$
declare d text;
begin
  d := pg_get_functiondef('public.team_birthdays()'::regprocedure);
  if d not like '%settings_admin%' then execute replace(d, 'where active and dob is not null', 'where active and role <> ''settings_admin'' and dob is not null'); end if;
  d := pg_get_functiondef('public.notify_missed_punchins(timestamptz)'::regprocedure);
  if d not like '%settings_admin%' then execute replace(d, 'where e.active and c.status = ''active''', 'where e.active and e.role <> ''settings_admin'' and c.status = ''active'''); end if;
end $$;
