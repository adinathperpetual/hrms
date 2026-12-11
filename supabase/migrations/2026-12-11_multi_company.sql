-- =====================================================================
-- Step 3: many companies in one HRMS (SaaS)
-- ---------------------------------------------------------------------
-- What this does, in plain words:
--   * A new "companies" list. Every record (staff, attendance, leave,
--     payslips, files, settings, ...) now belongs to one company.
--   * Everything that already exists is stamped as Perpetual Capital.
--   * A locked rule on every table: a signed-in person only ever sees and
--     changes rows of their own company, even HR and admins.
--   * Each company has its own settings, holidays, offices, work modes,
--     letterhead and on/off feature switches.
--   * "Platform owners" (the people selling the SaaS) can add companies,
--     switch features and pause a company, but cannot read staff data.
-- Safe to run once. The undo script is step3_undo.sql.
-- =====================================================================

-- ---------------------------------------------------------------- 1. new tables
create table if not exists public.companies (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (length(btrim(name)) between 2 and 120),
  code          text not null unique check (code ~ '^[a-z0-9][a-z0-9-]{1,30}$'),  -- short name used in the login link
  status        text not null default 'active' check (status in ('active', 'suspended')),
  plan          text not null default 'standard',
  features      jsonb not null default '{}'::jsonb,   -- on/off switches; a missing switch counts as ON
  max_employees int check (max_employees is null or max_employees > 0), -- staff limit for the package (blank = no limit)
  is_default    boolean not null default false,       -- the company shown on the plain login link
  created_at    timestamptz not null default now()
);
create unique index if not exists companies_one_default on public.companies (is_default) where is_default;
alter table public.companies enable row level security;

-- People who run the SaaS. Listed by login email so they can sign up even if they are not staff anywhere.
create table if not exists public.platform_admins (
  email    text primary key check (email = lower(btrim(email))),
  added_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;  -- no rules = nobody reads it directly
revoke all on public.platform_admins from anon, authenticated;

-- The existing data all belongs to Perpetual Capital.
insert into public.companies (name, code, is_default)
select coalesce((select nullif(btrim(company_name), '') from public.settings where id = 1), 'Perpetual Capital'), 'perpetual', true
where not exists (select 1 from public.companies where is_default);

-- ---------------------------------------------------------------- 2. company column on every table
do $$
declare
  t text;
  v_default uuid := (select id from public.companies where is_default);
  all_tables text[] := array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                             'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                             'profile_change_requests','notifications','outbox','letterheads'];
begin
  foreach t in array all_tables loop
    execute format('alter table public.%I add column if not exists company_id uuid references public.companies(id) on delete restrict', t);
    execute format('update public.%I set company_id = %L where company_id is null', t, v_default);   -- stamp old rows
    execute format('alter table public.%I alter column company_id set not null', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 3. helper functions
-- The company of whoever is signed in. Empty when the login has no active staff record,
-- or when the company is paused — so a paused company's people see nothing.
create or replace function public.current_company_id() returns uuid
language sql stable security definer set search_path = public as $$
  select e.company_id from public.employees e join public.companies c on c.id = e.company_id
   where e.user_id = auth.uid() and e.active and c.status = 'active' limit 1
$$;

-- Is the signed-in person one of the SaaS owners?
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from public.platform_admins p join auth.users u on lower(u.email) = p.email where u.id = auth.uid())
$$;

-- Is a feature switched on for a company (default: the signed-in person's company)? Missing switch = on.
create or replace function public.has_feature(p_key text, p_company uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (c.features ->> p_key)::boolean from public.companies c
                    where c.id = coalesce(p_company, public.current_company_id())), true)
$$;

-- New rows get the signed-in person's company automatically, so the app doesn't have to send it.
do $$
declare t text;
begin
  foreach t in array array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                           'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                           'profile_change_requests','notifications','outbox','letterheads'] loop
    execute format('alter table public.%I alter column company_id set default public.current_company_id()', t);
  end loop;
end $$;

-- Rows that belong to a staff member always take that staff member's company
-- (this also covers the monthly payslip job, which runs without a login).
create or replace function public.fill_company_from_employee() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.company_id := (select company_id from public.employees where id = new.employee_id);
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['attendance','leave_requests','salary_adjustments','payslips','hr_documents','regularisations',
                           'profile_change_requests','notifications'] loop
    execute format('drop trigger if exists hrms_fill_company on public.%I', t);
    execute format('create trigger hrms_fill_company before insert or update of employee_id, company_id on public.%I
                    for each row execute function public.fill_company_from_employee()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 4. keys and links per company
-- Settings and letterhead: one row per company (the old "id = 1" column stays so the current app keeps working).
alter table public.settings drop constraint if exists settings_id_check;
alter table public.settings drop constraint if exists settings_pkey;
alter table public.settings add primary key (company_id);
alter table public.letterheads drop constraint if exists letterheads_id_check;
alter table public.letterheads drop constraint if exists letterheads_pkey;
alter table public.letterheads add primary key (company_id);

-- Holidays: the same date can be a holiday in one company and not in another.
alter table public.holidays drop constraint if exists holidays_pkey;
alter table public.holidays add primary key (company_id, date);

-- Employee IDs only need to be unique inside a company. Login emails stay unique everywhere
-- (one login belongs to one company).
alter table public.employees drop constraint if exists employees_emp_code_key;
alter table public.employees add constraint employees_company_emp_code_key unique (company_id, emp_code);
alter table public.employees add constraint employees_id_company_key unique (id, company_id);
alter table public.office_locations add constraint office_locations_id_company_key unique (id, company_id);
alter table public.work_modes add constraint work_modes_id_company_key unique (id, company_id);

-- Links between rows must stay inside one company: a manager, office or work mode from
-- another company can never be attached.
alter table public.employees drop constraint if exists employees_reports_to_fkey;
alter table public.employees add constraint employees_reports_to_fkey
  foreign key (reports_to, company_id) references public.employees (id, company_id) on delete set null (reports_to);

do $$
declare t text;
begin
  foreach t in array array['attendance','leave_requests','salary_adjustments','payslips','hr_documents','regularisations',
                           'profile_change_requests','notifications'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_employee_id_fkey');
    execute format('alter table public.%I add constraint %I foreign key (employee_id, company_id)
                    references public.employees (id, company_id) on delete cascade', t, t || '_employee_id_fkey');
  end loop;
end $$;

alter table public.attendance drop constraint if exists attendance_in_office_id_fkey;
alter table public.attendance add constraint attendance_in_office_id_fkey
  foreign key (in_office_id, company_id) references public.office_locations (id, company_id) on delete set null (in_office_id);
alter table public.attendance drop constraint if exists attendance_out_office_id_fkey;
alter table public.attendance add constraint attendance_out_office_id_fkey
  foreign key (out_office_id, company_id) references public.office_locations (id, company_id) on delete set null (out_office_id);
alter table public.attendance drop constraint if exists attendance_work_mode_id_fkey;
alter table public.attendance add constraint attendance_work_mode_id_fkey
  foreign key (work_mode_id, company_id) references public.work_modes (id, company_id) on delete set null (work_mode_id);

-- Speed: lists are always filtered by company.
create index if not exists attendance_company_date_idx on public.attendance (company_id, work_date);
create index if not exists leave_requests_company_idx on public.leave_requests (company_id, status);
create index if not exists payslips_company_month_idx on public.payslips (company_id, month);
create index if not exists salary_adjustments_company_idx on public.salary_adjustments (company_id, month);
create index if not exists hr_documents_company_idx on public.hr_documents (company_id);
create index if not exists regularisations_company_idx on public.regularisations (company_id, status);
create index if not exists pcr_company_idx on public.profile_change_requests (company_id, status);
create index if not exists notifications_company_idx on public.notifications (company_id);
create index if not exists office_locations_company_idx on public.office_locations (company_id);
create index if not exists work_modes_company_idx on public.work_modes (company_id);
create index if not exists company_documents_company_idx on public.company_documents (company_id);
create index if not exists outbox_company_idx on public.outbox (company_id, status);

-- ---------------------------------------------------------------- 5. the locked rule on every table
-- A "restrictive" rule is added ON TOP of the existing ones: whatever else a rule allows,
-- the row must also be in the signed-in person's company.
do $$
declare t text;
begin
  foreach t in array array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                           'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                           'profile_change_requests','notifications','outbox','letterheads'] loop
    execute format('drop policy if exists %I on public.%I', t || '_same_company', t);
    execute format('create policy %I on public.%I as restrictive for all to authenticated
                    using (company_id = (select public.current_company_id()))
                    with check (company_id = (select public.current_company_id()))', t || '_same_company', t);
  end loop;
end $$;

-- Staff can read their own company's name, plan and switches (needed by the app). Only owners change them.
drop policy if exists companies_read_own on public.companies;
create policy companies_read_own on public.companies for select to authenticated using (id = (select public.current_company_id()));
grant select on public.companies to authenticated;
revoke insert, update, delete on public.companies from anon, authenticated;

-- ---------------------------------------------------------------- 6. existing functions, now company-aware
-- Day weight (0 = off, 0.5 = short Saturday, 1 = working day) using a company's own week offs and holidays.
create or replace function public.day_weight(d date, p_company uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when extract(dow from d)::int = any (s.week_offs)
      or exists (select 1 from public.holidays h where h.company_id = s.company_id and h.date = d) then 0
    when extract(dow from d)::int = 6 and ceil(extract(day from d) / 7.0)::int = any (s.short_saturdays) then 0.5
    else 1 end
  from public.settings s where s.company_id = p_company
$$;
create or replace function public.day_weight(d date) returns numeric
language sql stable security definer set search_path = public as $$
  select public.day_weight(d, public.current_company_id())
$$;

create or replace function public.working_days(p_from date, p_to date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(public.day_weight(g::date, public.current_company_id())), 0) from generate_series(p_from, p_to, interval '1 day') g
$$;

create or replace function public.leave_used(p_emp uuid, p_paid boolean, p_status text) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare v_company uuid := (select company_id from public.employees where id = p_emp);
begin
  if auth.uid() is not null and (
       v_company is distinct from public.current_company_id()
       or (not public.is_hr() and p_emp is distinct from public.current_employee_id() and not public.is_manager_of(p_emp))) then
    raise exception 'You can only see your own leave.';
  end if;
  return (
    select coalesce(sum(case when l.half_day then l.days else (
             select coalesce(sum(public.day_weight(g::date, l.company_id)), 0) from generate_series(l.from_date, l.to_date, interval '1 day') g
              where not exists (select 1 from public.attendance a where a.employee_id = l.employee_id and a.work_date = g::date and a.in_time is not null)) end), 0)
      from public.leave_requests l where l.employee_id = p_emp and l.paid = p_paid and l.status = p_status);
end $$;

create or replace function public.leave_balance(p_employee uuid default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_emp public.employees; v_set public.settings; v_start date; v_today date := public.today_ist();
  v_months int := 0; v_earned numeric; v_taken numeric; v_pending numeric; v_unpaid numeric;
begin
  select * into v_emp from public.employees where id = coalesce(p_employee, public.current_employee_id());
  if v_emp.id is null then raise exception 'No employee record is linked to this login.'; end if;
  if auth.uid() is not null and (
       v_emp.company_id is distinct from public.current_company_id()
       or (v_emp.user_id is distinct from auth.uid() and not public.is_hr() and not public.is_manager_of(v_emp.id))) then
    raise exception 'You can only see your own leave balance.';
  end if;
  select * into v_set from public.settings where company_id = v_emp.company_id;
  if v_emp.joining_date >= v_set.go_live_date then
    v_start := date_trunc('month', v_emp.joining_date)::date
               + case when extract(day from v_emp.joining_date) > 15 then interval '1 month' else interval '0' end;
  else v_start := date_trunc('month', v_set.go_live_date)::date; end if;
  if v_start <= date_trunc('month', v_today)::date then
    v_months := (extract(year from v_today)::int * 12 + extract(month from v_today)::int)
              - (extract(year from v_start)::int * 12 + extract(month from v_start)::int) + 1;
  end if;
  v_earned  := v_emp.opening_leave + v_months * v_set.leave_per_month;
  v_taken   := public.leave_used(v_emp.id, true, 'approved');
  v_pending := (select coalesce(sum(days), 0) from public.leave_requests where employee_id = v_emp.id and paid and status = 'pending');
  v_unpaid  := public.leave_used(v_emp.id, false, 'approved');
  return json_build_object('employee_id', v_emp.id, 'earned', round(v_earned, 2), 'taken', round(v_taken, 2),
    'pending', round(v_pending, 2), 'available', round(v_earned - v_taken - v_pending, 2), 'unpaid_taken', round(v_unpaid, 2),
    'accrual_start', v_start, 'months_accrued', v_months);
end $$;

-- Apply for leave: only when the company has the Leave feature.
create or replace function public.apply_leave(p_from date, p_to date, p_half_day boolean default false, p_paid boolean default true, p_reason text default '')
returns json language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id();
  v_company uuid := public.current_company_id();
  v_total numeric; v_avail numeric; v_cum numeric := 0; v_w numeric; v_paid_to date; v_d date;
  v_clash public.leave_requests; v_paid_days numeric := 0; v_unpaid_days numeric := 0;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if not public.has_feature('leave') then raise exception 'Leave is not switched on for your company.'; end if;
  if p_from is null or p_to is null then raise exception 'Pick a start and end date.'; end if;
  if p_to < p_from then raise exception 'The end date is before the start date.'; end if;
  if p_half_day and p_from <> p_to then raise exception 'A half day must start and end on the same date.'; end if;
  perform pg_advisory_xact_lock(hashtext('leave:' || v_emp::text));
  v_total := public.working_days(p_from, p_to);
  if v_total = 0 then raise exception 'Those dates are all holidays or week offs — no leave is needed.'; end if;
  if p_half_day then v_total := least(0.5, v_total); end if;
  select * into v_clash from public.leave_requests
   where employee_id = v_emp and status in ('pending', 'approved') and from_date <= p_to and p_from <= to_date limit 1;
  if v_clash.id is not null then
    raise exception 'You already have a % request for % to %. Cancel it first or pick other dates.', v_clash.status, v_clash.from_date, v_clash.to_date;
  end if;
  if not p_paid then
    v_unpaid_days := v_total;
  else
    v_avail := greatest(0, (public.leave_balance(v_emp) ->> 'available')::numeric);
    if p_half_day then
      if v_avail >= v_total then v_paid_days := v_total; v_paid_to := p_from; else v_unpaid_days := v_total; end if;
    else
      for v_d in select g::date from generate_series(p_from, p_to, interval '1 day') g loop
        v_w := public.day_weight(v_d, v_company);
        exit when v_cum + v_w > v_avail;
        v_cum := v_cum + v_w; v_paid_to := v_d;
      end loop;
      v_paid_days := v_cum;
      v_unpaid_days := v_total - v_cum;
      if v_paid_days = 0 then v_paid_to := null; end if;
    end if;
  end if;
  if v_paid_days > 0 then
    insert into public.leave_requests (employee_id, from_date, to_date, half_day, paid, days, reason)
    values (v_emp, p_from, v_paid_to, coalesce(p_half_day, false), true, v_paid_days, coalesce(p_reason, ''));
  end if;
  if v_unpaid_days > 0 then
    insert into public.leave_requests (employee_id, from_date, to_date, half_day, paid, days, reason)
    values (v_emp, case when v_paid_to is null then p_from else v_paid_to + 1 end, p_to, coalesce(p_half_day, false), false, v_unpaid_days,
            coalesce(p_reason, '') || case when p_paid then ' (no paid leave left — unpaid)' else '' end);
  end if;
  return json_build_object('paid_days', v_paid_days, 'unpaid_days', v_unpaid_days);
end $$;

-- HR decisions: HR can only decide requests from their own company.
create or replace function public.decide_late(p_id bigint, p_approve boolean) returns public.attendance
language plpgsql security definer set search_path = public as $$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject a late arrival.'; end if;
  update public.attendance
     set late_status = case when p_approve then 'approved' else 'rejected' end,
         late_decided_by = auth.uid(), late_decided_at = now()
   where id = p_id and late_status = 'pending' and company_id = public.current_company_id()
  returning * into v_row;
  if v_row.id is null then raise exception 'That late arrival has already been decided.'; end if;
  return v_row;
end $$;

create or replace function public.decide_leave(p_id bigint, p_approve boolean) returns public.leave_requests
language plpgsql security definer set search_path = public as $$
declare v_row public.leave_requests;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject leave.'; end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' and company_id = public.current_company_id()
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting — it may have been cancelled.'; end if;
  return v_row;
end $$;

create or replace function public.decide_mode(p_id bigint, p_approve boolean) returns public.attendance
language plpgsql security definer set search_path = public as $$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve this.'; end if;
  update public.attendance set mode_status = case when p_approve then 'approved' else 'rejected' end, mode_decided_by = auth.uid()
   where id = p_id and mode_status = 'pending' and company_id = public.current_company_id() returning * into v_row;
  if v_row.id is null then raise exception 'That day has already been decided.'; end if;
  return v_row;
end $$;

create or replace function public.decide_profile_change(p_id bigint, p_approve boolean, p_note text default null)
returns public.profile_change_requests language plpgsql security definer set search_path = public, auth as $$
declare v_row public.profile_change_requests; v_emp public.employees; v_email text;
begin
  if not public.is_hr() then raise exception 'Only HR can approve profile changes.'; end if;
  update public.profile_change_requests set status = case when p_approve then 'approved' else 'rejected' end,
         hr_note = p_note, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' and company_id = public.current_company_id() returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  select * into v_emp from public.employees where id = v_row.employee_id;
  if p_approve then
    v_email := lower(btrim(v_row.changes ->> 'email'));
    if v_email is not null then
      if exists (select 1 from public.employees where lower(email) = v_email and id <> v_emp.id) then
        raise exception 'Another employee already uses %.', v_email;
      end if;
      if v_emp.user_id is not null then update auth.users set email = v_email where id = v_emp.user_id; end if;
    end if;
    update public.employees set email = coalesce(v_email, email), mobile = coalesce(v_row.changes ->> 'mobile', mobile),
           address = coalesce(v_row.changes ->> 'address', address) where id = v_emp.id;
    if v_emp.user_id is not null then update public.employees set user_id = v_emp.user_id where id = v_emp.id; end if;
  end if;
  insert into public.notifications (employee_id, title, body)
  values (v_emp.id, case when p_approve then 'Your profile has been updated' else 'Profile change not approved' end,
          coalesce(nullif(p_note, ''), case when p_approve then 'HR approved your change' || case when v_email is not null then '. Sign in with ' || v_email || ' from now on.' else '.' end else 'Contact HR for details.' end));
  return v_row;
end $$;

create or replace function public.decide_regularisation(p_id bigint, p_approve boolean) returns public.regularisations
language plpgsql security definer set search_path = public as $$
declare v_row public.regularisations; v_in timestamptz; v_out timestamptz;
begin
  if not public.is_hr() then raise exception 'Only HR can approve regularisation.'; end if;
  update public.regularisations set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' and company_id = public.current_company_id() returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  if p_approve then
    v_in := (v_row.work_date + v_row.in_time) at time zone 'Asia/Kolkata';
    v_out := (v_row.work_date + v_row.out_time) at time zone 'Asia/Kolkata';
    insert into public.attendance (employee_id, work_date, in_time, out_time, regularised)
    values (v_row.employee_id, v_row.work_date, v_in, v_out, true)
    on conflict (employee_id, work_date) do update
      set in_time = coalesce(public.attendance.in_time, excluded.in_time), out_time = excluded.out_time, regularised = true,
          late_status = case when public.attendance.late_status = 'pending' then 'approved' else public.attendance.late_status end;
  end if;
  insert into public.notifications (employee_id, title, body)
  values (v_row.employee_id, case when p_approve then 'Attendance regularised' else 'Regularisation not approved' end,
          to_char(v_row.work_date, 'DD Mon YYYY') || ' · ' || to_char(v_row.in_time, 'HH12:MI am') || ' – ' || to_char(v_row.out_time, 'HH12:MI am'));
  return v_row;
end $$;

create or replace function public.request_regularisation(p_date date, p_in time, p_out time, p_reason text) returns public.regularisations
language plpgsql security definer set search_path = public as $$
declare v_emp uuid := public.current_employee_id(); v_row public.regularisations;
begin
  if v_emp is null or public.current_company_id() is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if not public.has_feature('regularisation') then raise exception 'Attendance corrections are not switched on for your company.'; end if;
  if p_date > public.today_ist() then raise exception 'You can only regularise today or earlier days.'; end if;
  if p_out <= p_in then raise exception 'The out time must be after the in time.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Add a reason so HR can approve it.'; end if;
  if exists (select 1 from public.regularisations where employee_id = v_emp and work_date = p_date and status = 'pending') then
    raise exception 'You already have a request waiting for this date.';
  end if;
  insert into public.regularisations (employee_id, work_date, in_time, out_time, reason)
  values (v_emp, p_date, p_in, p_out, btrim(p_reason)) returning * into v_row;
  return v_row;
end $$;

-- Birthdays: only colleagues from your own company, and only when the Birthdays feature is on.
create or replace function public.team_birthdays()
returns table(employee_id uuid, full_name text, designation text, department text, birthday text)
language sql stable security definer set search_path = public as $$
  select id, full_name, designation, department, to_char(dob, 'MM-DD')
    from public.employees
   where active and dob is not null and auth.uid() is not null
     and company_id = public.current_company_id() and public.has_feature('birthdays')
$$;

-- Login page branding. With a company code (from the login link) show that company;
-- without one, show the default company (Perpetual Capital), so the current link keeps working.
drop function if exists public.public_branding();
create or replace function public.public_branding(p_code text default null) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('app_name', s.app_name, 'logo_data', s.logo_data, 'company_name', c.name, 'code', c.code)
    from public.companies c join public.settings s on s.company_id = c.id
   where c.status = 'active' and (case when nullif(btrim(p_code), '') is null then c.is_default else c.code = lower(btrim(p_code)) end)
   limit 1
$$;
grant execute on function public.public_branding(text) to anon, authenticated;

-- Punch in/out with the company's own offices, work modes, office hours and switches.
--   attendance = punching at all, gps_check = must be near an office, work_modes = client visit etc., late_marks = late rules.
create or replace function public.punch(p_lat double precision, p_lng double precision, p_accuracy double precision default 0,
  p_late_reason text default null, p_mode_id bigint default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id(); v_company uuid := public.current_company_id(); v_today date := public.today_ist();
  v_set public.settings; v_mode public.work_modes; v_office record; v_office_id bigint; v_office_name text; v_row public.attendance;
  v_tol double precision := least(greatest(coalesce(p_accuracy, 0), 0), 100);
  v_dist int; v_action text; v_after int := 0; v_late int := 0; v_prior int := 0; v_needs boolean := false; v_geo boolean;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record. Ask HR to check your email in the employee list.'; end if;
  if not public.has_feature('attendance') then raise exception 'Attendance is not switched on for your company.'; end if;
  select * into v_row from public.attendance where employee_id = v_emp and work_date = v_today for update;
  if v_row.out_time is not null then raise exception 'You have already punched out today. See you tomorrow!'; end if;
  if v_row.in_time is null and p_mode_id is not null then
    if not public.has_feature('work_modes') then raise exception 'That option is not switched on for your company.'; end if;
    select * into v_mode from public.work_modes where id = p_mode_id and active and company_id = v_company;
    if v_mode.id is null then raise exception 'That option is no longer available. Pick another.'; end if;
  end if;
  v_geo := public.has_feature('gps_check') and case when v_row.in_time is null then p_mode_id is null else v_row.work_mode_id is null end;
  if v_geo then
    if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
      raise exception 'Your location could not be read. Turn on location (GPS) and try again.';
    end if;
    select o.id, o.name, o.radius_m, public.haversine_m(p_lat, p_lng, o.lat, o.lng) as dist into v_office
      from public.office_locations o where o.active and o.company_id = v_company order by 4 limit 1;
    if v_office.id is null then raise exception 'No office location has been set up yet. Ask HR to add one in Settings.'; end if;
    v_dist := round(v_office.dist); v_office_id := v_office.id; v_office_name := v_office.name;
    if v_office.dist > v_office.radius_m + v_tol then
      raise exception 'You are % from %. Move within % m of the office, or choose another option such as a client visit.',
        case when v_dist >= 1000 then round(v_dist / 1000.0, 1) || ' km' else v_dist || ' m' end, v_office.name, v_office.radius_m;
    end if;
  end if;
  if v_row.in_time is null then
    select * into v_set from public.settings where company_id = v_company;
    v_after := greatest(0, floor(extract(epoch from ((now() at time zone 'Asia/Kolkata')::time - v_set.office_start)) / 60))::int;
    if v_after > v_set.grace_minutes and public.has_feature('late_marks') then
      v_late := v_after;
      select count(*) into v_prior from public.attendance
       where employee_id = v_emp and late_minutes > 0 and work_date < v_today and work_date >= date_trunc('month', v_today)::date;
      v_needs := v_late > v_set.late_buffer_minutes or v_prior >= v_set.late_marks_allowed;
      if v_needs and length(btrim(coalesce(p_late_reason, ''))) < 3 then
        raise exception 'LATE_REASON_REQUIRED: You are % min late today. Add a reason — HR will review it.', v_late;
      end if;
    end if;
    if v_row.id is null then
      insert into public.attendance (employee_id, work_date) values (v_emp, v_today) returning * into v_row;
    end if;
    update public.attendance set in_time = now(), in_lat = p_lat, in_lng = p_lng, in_accuracy_m = p_accuracy,
           in_distance_m = v_dist, in_office_id = v_office_id,
           late_minutes = v_late, late_reason = case when v_late > 0 then nullif(btrim(p_late_reason), '') end,
           late_status = case when v_needs then 'pending' end,
           work_mode_id = v_mode.id, work_note = nullif(btrim(p_note), ''),
           mode_status = case when v_mode.needs_approval then 'pending' end
     where id = v_row.id returning * into v_row;
    v_action := 'in';
  else
    update public.attendance set out_time = now(), out_lat = p_lat, out_lng = p_lng, out_accuracy_m = p_accuracy,
           out_distance_m = v_dist, out_office_id = v_office_id
     where id = v_row.id returning * into v_row;
    v_action := 'out';
  end if;
  return json_build_object('action', v_action, 'office', coalesce(v_office_name, v_mode.name, (select name from public.work_modes where id = v_row.work_mode_id)),
    'distance_m', v_dist, 'late_minutes', v_row.late_minutes, 'late_status', v_row.late_status, 'mode_status', v_row.mode_status,
    'time', case when v_action = 'in' then v_row.in_time else v_row.out_time end, 'row', row_to_json(v_row));
end $$;

-- Sign-up: allowed for staff of an active company, or for a platform owner.
create or replace function public.auth_user_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is null or not (
       exists (select 1 from public.employees e join public.companies c on c.id = e.company_id
                where lower(e.email) = lower(new.email) and e.active and c.status = 'active')
       or exists (select 1 from public.platform_admins where email = lower(new.email))) then
    raise exception 'EMAIL_NOT_REGISTERED: % is not in the employee list. Ask your HR to add you first.', new.email;
  end if;
  return new;
end $$;

-- Roles: admins are per company; the "at least one admin" rule is per company; platform owners may set up a company's first admin.
create or replace function public.employee_role_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_platform_admin() then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    if new.role <> 'employee' and not public.is_admin() then
      raise exception 'Only an admin can add someone as %.', new.role;
    end if;
    return new;
  end if;
  if not public.is_admin() then
    if old.role = 'admin' then raise exception 'Only an admin can change or remove an admin.'; end if;
    if tg_op = 'UPDATE' and new.role is distinct from old.role then
      raise exception 'Only an admin can change someone''s role.';
    end if;
  end if;
  if old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active)
     and not exists (select 1 from public.employees where role = 'admin' and active and id <> old.id and company_id = old.company_id) then
    raise exception 'There must always be at least one active admin.';
  end if;
  return coalesce(new, old);
end $$;

-- Staff limit for the company's package.
create or replace function public.employee_limit_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  if not new.active or (tg_op = 'UPDATE' and old.active and old.company_id = new.company_id) then return new; end if;
  select max_employees into v_max from public.companies where id = new.company_id;
  if v_max is not null and (select count(*) from public.employees where company_id = new.company_id and active and id <> new.id) >= v_max then
    raise exception 'Your plan allows % active employees. Ask us to raise the limit, or mark someone inactive first.', v_max;
  end if;
  return new;
end $$;
drop trigger if exists hrms_employee_limit on public.employees;
create trigger hrms_employee_limit before insert or update of active, company_id on public.employees
  for each row execute function public.employee_limit_guard();

-- ---------------------------------------------------------------- 7. owner (SaaS) functions
-- Every switch with its default. The app shows these names.
create or replace function public.feature_list() returns jsonb language sql immutable as $$
  select '{"attendance":true,"gps_check":true,"work_modes":true,"late_marks":true,"regularisation":true,
           "leave":true,"payroll":true,"payslip_emails":true,"travel_expense":true,"hr_letters":true,
           "policies":true,"onboarding_email":true,"managers":true,"birthdays":true}'::jsonb
$$;

-- What the signed-in person's app needs to know: their company, its switches, and whether they are an owner.
create or replace function public.my_access() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'is_platform_admin', public.is_platform_admin(),
    'company', (select json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'status', c.status, 'plan', c.plan,
                       'features', public.feature_list() || c.features, 'max_employees', c.max_employees)
                  from public.companies c where c.id = public.current_company_id()))
$$;

-- Add a new customer company with its settings and its first admin. Owners only.
create or replace function public.create_company(p_name text, p_code text, p_admin_name text, p_admin_email text,
  p_admin_code text default 'A001', p_features jsonb default '{}'::jsonb, p_max_employees int default null, p_plan text default 'standard')
returns json language plpgsql security definer set search_path = public as $$
declare v_company public.companies; v_email text := lower(btrim(p_admin_email)); v_admin uuid;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can add companies.'; end if;
  if length(btrim(coalesce(p_admin_name, ''))) < 2 then raise exception 'Enter the admin''s full name.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid admin email.'; end if;
  if exists (select 1 from public.employees where lower(email) = v_email) then
    raise exception '% is already used by a staff member. One email can belong to one company only.', v_email;
  end if;
  if exists (select 1 from public.companies where code = lower(btrim(p_code))) then
    raise exception 'The short name "%" is taken. Pick another.', lower(btrim(p_code));
  end if;
  insert into public.companies (name, code, plan, features, max_employees)
  values (btrim(p_name), lower(btrim(p_code)), coalesce(nullif(btrim(p_plan), ''), 'standard'),
          coalesce(p_features, '{}'::jsonb), p_max_employees)
  returning * into v_company;
  insert into public.settings (company_id, company_name, app_name, onboarding_subject, go_live_date)
  values (v_company.id, v_company.name, left(v_company.name || ' HRMS', 60), 'Welcome to ' || v_company.name, public.today_ist());
  insert into public.employees (company_id, emp_code, full_name, email, joining_date, role)
  values (v_company.id, coalesce(nullif(btrim(p_admin_code), ''), 'A001'), btrim(p_admin_name), v_email, public.today_ist(), 'admin')
  returning id into v_admin;
  return json_build_object('company', row_to_json(v_company), 'admin_id', v_admin);
end $$;

-- Change a company's name, package, switches, staff limit or status (active / suspended). Owners only.
create or replace function public.update_company(p_id uuid, p_name text default null, p_status text default null,
  p_plan text default null, p_features jsonb default null, p_max_employees int default null, p_clear_limit boolean default false)
returns public.companies language plpgsql security definer set search_path = public as $$
declare v_row public.companies;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can change a company.'; end if;
  update public.companies set
    name = coalesce(nullif(btrim(p_name), ''), name),
    status = coalesce(p_status, status),
    plan = coalesce(nullif(btrim(p_plan), ''), plan),
    features = case when p_features is null then features else features || p_features end,
    max_employees = case when p_clear_limit then null else coalesce(p_max_employees, max_employees) end
  where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Company not found.'; end if;
  return v_row;
end $$;

-- The owner's list of companies: counts only, no staff details apart from who the admins are.
create or replace function public.list_companies()
returns table(id uuid, name text, code text, status text, plan text, features jsonb, max_employees int, is_default boolean,
              created_at timestamptz, active_employees bigint, admin_emails text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can see the company list.'; end if;
  return query
    select c.id, c.name, c.code, c.status, c.plan, public.feature_list() || c.features, c.max_employees, c.is_default, c.created_at,
           (select count(*) from public.employees e where e.company_id = c.id and e.active),
           (select array_agg(e.email order by e.email) from public.employees e where e.company_id = c.id and e.active and e.role = 'admin')
      from public.companies c order by c.is_default desc, c.name;
end $$;

-- Who may call what.
revoke execute on function public.create_company(text, text, text, text, text, jsonb, int, text) from public, anon;
revoke execute on function public.update_company(uuid, text, text, text, jsonb, int, boolean) from public, anon;
revoke execute on function public.list_companies() from public, anon;
revoke execute on function public.my_access() from public, anon;
grant execute on function public.create_company(text, text, text, text, text, jsonb, int, text) to authenticated;
grant execute on function public.update_company(uuid, text, text, text, jsonb, int, boolean) to authenticated;
grant execute on function public.list_companies() to authenticated;
grant execute on function public.my_access() to authenticated;
grant execute on function public.current_company_id() to authenticated;
grant execute on function public.has_feature(text, uuid) to authenticated;
grant execute on function public.is_platform_admin() to authenticated;
revoke execute on function public.current_company_id() from anon;
revoke execute on function public.has_feature(text, uuid) from anon;
revoke execute on function public.is_platform_admin() from anon;

-- ---------------------------------------------------------------- 8. stored files
-- Which company a stored file belongs to. New files are saved under "<company id>/...".
-- Older files (saved before this change, no company folder) belong to the company whose row points at
-- them, otherwise to the default company (Perpetual Capital) — so nothing has to be moved.
create or replace function public.storage_file_company(p_bucket text, p_name text) returns uuid
language sql stable security definer set search_path = public, storage as $$
  select case
    when p_bucket = 'proofs' then (select e.company_id from public.employees e where e.id::text = (storage.foldername(p_name))[1])
    else coalesce(
      (select c.id from public.companies c where c.id::text = (storage.foldername(p_name))[1]),
      (select d.company_id from public.company_documents d where d.file_path = p_name limit 1),
      (select l.company_id from public.letterheads l where l.file_path = p_name limit 1),
      (select c.id from public.companies c where c.is_default))
  end
$$;
revoke execute on function public.storage_file_company(text, text) from public, anon;
grant execute on function public.storage_file_company(text, text) to authenticated;

do $$
begin
  if to_regclass('storage.objects') is null then return; end if;
  drop policy if exists hrms_docs_read on storage.objects;
  create policy hrms_docs_read on storage.objects for select to authenticated
    using (bucket_id = 'company-docs' and public.storage_file_company(bucket_id, name) = (select public.current_company_id()));
  drop policy if exists hrms_docs_write on storage.objects;
  create policy hrms_docs_write on storage.objects for all to authenticated
    using (bucket_id = 'company-docs' and (select public.is_hr())
           and public.storage_file_company(bucket_id, name) = (select public.current_company_id()))
    with check (bucket_id = 'company-docs' and (select public.is_hr())
           and (storage.foldername(name))[1] = (select public.current_company_id())::text);
  drop policy if exists hrms_proofs_own on storage.objects;
  create policy hrms_proofs_own on storage.objects for insert to authenticated
    with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = (select public.current_employee_id())::text);
  drop policy if exists hrms_proofs_read on storage.objects;
  create policy hrms_proofs_read on storage.objects for select to authenticated
    using (bucket_id = 'proofs'
           and public.storage_file_company(bucket_id, name) = (select public.current_company_id())
           and ((storage.foldername(name))[1] = (select public.current_employee_id())::text or (select public.is_hr())));
end $$;

-- ── 9. Server scripts ──────────────────────────────────────────────────────
-- The nightly mailer and payslip scripts run with the server key (service_role).
-- They need to read the list of companies so they can work through each one.
grant select on public.companies to service_role;

-- ── 10. Tidy-ups from the security check ───────────────────────────────────
-- Signed-out visitors only need public_branding (the login page). Take away
-- their access to the new helper functions.
revoke execute on function public.current_company_id() from public, anon;
revoke execute on function public.is_platform_admin() from public, anon;
revoke execute on function public.has_feature(text, uuid) from public, anon;
revoke execute on function public.day_weight(date, uuid) from public, anon;
-- These two only ever run as automatic triggers, never called directly.
revoke execute on function public.fill_company_from_employee() from public, anon, authenticated;
revoke execute on function public.employee_limit_guard() from public, anon, authenticated;
-- Pin the search path on feature_list so it can't be tricked into using
-- someone else's tables.
alter function public.feature_list() set search_path = public;

-- ── 11. Server tools keep working for Perpetual Capital ─────────────────────
-- A new row without a company normally takes the signed-in person's company.
-- Server tools (the SQL editor, the test suite, a script using the server key)
-- have no signed-in person: their rows go to the main company (Perpetual
-- Capital), as before. A signed-in person with no active company still gets
-- no company, so the database refuses the row.
create or replace function public.new_row_company_id() returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(public.current_company_id(),
                  case when auth.uid() is null then (select id from public.companies where is_default) end)
$$;
revoke execute on function public.new_row_company_id() from public, anon;
grant execute on function public.new_row_company_id() to authenticated, service_role;
do $$
declare t text;
begin
  foreach t in array array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                           'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                           'profile_change_requests','notifications','outbox','letterheads'] loop
    execute format('alter table public.%I alter column company_id set default public.new_row_company_id()', t);
  end loop;
end $$;
-- Day counting without a named company: the signed-in person's company, or the
-- main company for server tools (same rule as above).
create or replace function public.day_weight(d date) returns numeric
language sql stable security definer set search_path = public as $$
  select public.day_weight(d, public.new_row_company_id())
$$;
create or replace function public.working_days(p_from date, p_to date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(public.day_weight(g::date, public.new_row_company_id())), 0) from generate_series(p_from, p_to, interval '1 day') g
$$;
