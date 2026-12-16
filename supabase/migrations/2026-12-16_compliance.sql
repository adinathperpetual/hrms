-- Labour-law compliance: one row per checklist item, for the company (employee_id is null)
-- or for one employee. The checklist itself (which forms and registers) lives in the app
-- (src/lib/compliance.js) so it can follow changes in the law without a database change.
-- Files go in the private "compliance" folder: <company id>/<employee id or "company">/<file>.
-- HR and the admin manage everything; an employee can only read their own rows and files.
-- Install after 2026-12-16_forgot_punch_out.sql. Undo: 2026-12-16_compliance_UNDO.sql
create table if not exists public.compliance_records (
  id          bigint generated always as identity primary key,
  company_id  uuid not null default public.current_company_id() references public.companies(id) on delete restrict,
  employee_id uuid references public.employees(id) on delete cascade,
  item_key    text not null check (item_key ~ '^[a-z0-9_]{2,60}$'),
  status      text not null default 'pending' check (status in ('pending','done','na')),
  ref_no      text check (length(ref_no) <= 120),
  done_on     date,
  valid_until date,
  note        text check (length(note) <= 1000),
  file_path   text,
  file_name   text,
  updated_by  uuid default auth.uid(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists compliance_records_one
  on public.compliance_records (company_id, coalesce(employee_id, '00000000-0000-0000-0000-000000000000'::uuid), item_key);
create index if not exists compliance_records_employee_idx on public.compliance_records (employee_id);

-- A row for an employee always takes that employee's company.
create or replace function public.compliance_fill() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.employee_id is not null then new.company_id := (select company_id from public.employees where id = new.employee_id); end if;
  new.updated_by := auth.uid(); new.updated_at := now();
  return new;
end $$;
drop trigger if exists compliance_fill on public.compliance_records;
create trigger compliance_fill before insert or update on public.compliance_records for each row execute function public.compliance_fill();

alter table public.compliance_records enable row level security;
drop policy if exists compliance_same_company on public.compliance_records;
create policy compliance_same_company on public.compliance_records as restrictive for all to authenticated
  using (company_id = (select public.current_company_id())) with check (company_id = (select public.current_company_id()));
drop policy if exists compliance_hr on public.compliance_records;
create policy compliance_hr on public.compliance_records for all to authenticated
  using ((select public.is_hr())) with check ((select public.is_hr()));
drop policy if exists compliance_own on public.compliance_records;
create policy compliance_own on public.compliance_records for select to authenticated
  using (employee_id = (select public.current_employee_id()));
grant select, insert, update, delete on public.compliance_records to authenticated;
revoke all on public.compliance_records from anon;

-- Private folder for the files
insert into storage.buckets (id, name, public) values ('compliance', 'compliance', false) on conflict (id) do nothing;
drop policy if exists hrms_compliance_hr on storage.objects;
create policy hrms_compliance_hr on storage.objects for all to authenticated
  using (bucket_id = 'compliance' and (select public.is_hr()) and (storage.foldername(name))[1] = (select public.current_company_id())::text)
  with check (bucket_id = 'compliance' and (select public.is_hr()) and (storage.foldername(name))[1] = (select public.current_company_id())::text);
drop policy if exists hrms_compliance_own on storage.objects;
create policy hrms_compliance_own on storage.objects for select to authenticated
  using (bucket_id = 'compliance' and (storage.foldername(name))[1] = (select public.current_company_id())::text
         and (storage.foldername(name))[2] = (select public.current_employee_id())::text);
