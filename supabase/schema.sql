-- =====================================================================
--  Perpetual Capital HRMS — database schema for Supabase (Postgres 15+)
--  Paste this whole file into Supabase → SQL Editor → Run.
--  It is safe to run again: tables are created only if missing, and
--  functions, triggers and policies are replaced.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
--  Tables
-- ---------------------------------------------------------------------

create table if not exists public.settings (
  id              int primary key default 1 check (id = 1),
  company_name    text not null default 'Perpetual Capital',
  company_address text not null default '',
  hr_email        text not null default '',
  leave_per_month numeric(4,2) not null default 1.5 check (leave_per_month >= 0),
  go_live_date    date not null default current_date,
  half_day_hours  numeric(4,2) not null default 4.5 check (half_day_hours > 0),
  full_day_hours  numeric(4,2) not null default 9 check (full_day_hours > 0),
  week_offs       int[] not null default '{0}',          -- 0 = Sunday … 6 = Saturday
  updated_at      timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.office_locations (
  id         bigint generated always as identity primary key,
  name       text not null,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  radius_m   int not null default 150 check (radius_m between 10 and 5000),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.employees (
  id              uuid primary key default gen_random_uuid(),
  emp_code        text not null unique,
  full_name       text not null,
  email           text not null,
  mobile          text,
  dob             date,
  joining_date    date not null,
  aadhaar         text,
  pan             text,
  address         text,
  department      text,
  designation     text,
  monthly_salary  numeric(12,2) not null default 0,
  opening_leave   numeric(5,2) not null default 0,
  role            text not null default 'employee',
  active          boolean not null default true,
  user_id         uuid unique references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  constraint employees_mobile_chk  check (mobile  is null or mobile  ~ '^[0-9]{10}$'),
  constraint employees_aadhaar_chk check (aadhaar is null or aadhaar ~ '^[0-9]{12}$'),
  constraint employees_pan_chk     check (pan     is null or pan     ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  constraint employees_role_chk    check (role in ('employee', 'hr')),
  constraint employees_salary_chk  check (monthly_salary >= 0)
);
create unique index if not exists employees_email_lower_idx on public.employees (lower(email));

create table if not exists public.holidays (
  date date primary key,
  name text not null
);

create table if not exists public.attendance (
  id              bigint generated always as identity primary key,
  employee_id     uuid not null references public.employees(id) on delete cascade,
  work_date       date not null,
  in_time         timestamptz,
  in_lat          double precision,
  in_lng          double precision,
  in_accuracy_m   numeric,
  in_distance_m   int,
  in_office_id    bigint references public.office_locations(id) on delete set null,
  out_time        timestamptz,
  out_lat         double precision,
  out_lng         double precision,
  out_accuracy_m  numeric,
  out_distance_m  int,
  out_office_id   bigint references public.office_locations(id) on delete set null,
  override_status text,
  override_reason text,
  override_by     uuid,
  override_at     timestamptz,
  unique (employee_id, work_date),
  constraint attendance_override_chk check (override_status is null or override_status in
    ('present','half_day','paid_leave','half_paid_leave','unpaid_leave','half_unpaid_leave','absent','holiday','week_off')),
  constraint attendance_reason_chk check (override_status is null or length(btrim(coalesce(override_reason, ''))) >= 3)
);
create index if not exists attendance_date_idx on public.attendance (work_date);

create table if not exists public.leave_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  from_date   date not null,
  to_date     date not null,
  half_day    boolean not null default false,
  paid        boolean not null default true,
  days        numeric(5,1) not null,
  reason      text not null default '',
  status      text not null default 'pending',
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  constraint leave_dates_chk  check (to_date >= from_date),
  constraint leave_half_chk   check (not half_day or from_date = to_date),
  constraint leave_status_chk check (status in ('pending','approved','rejected','cancelled'))
);
create index if not exists leave_requests_emp_idx on public.leave_requests (employee_id, from_date);

create table if not exists public.salary_adjustments (
  employee_id     uuid not null references public.employees(id) on delete cascade,
  month           date not null,                       -- first day of the month
  bonus           numeric(12,2) not null default 0,
  incentive       numeric(12,2) not null default 0,
  other_deduction numeric(12,2) not null default 0,
  note            text not null default '',
  updated_at      timestamptz not null default now(),
  primary key (employee_id, month),
  constraint salary_adj_month_chk check (extract(day from month) = 1)
);

create table if not exists public.payslips (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  month       date not null,                           -- first day of the month
  data        jsonb not null,                          -- everything printed on the slip
  net_pay     numeric(12,2) not null,
  emailed_at  timestamptz,
  email_error text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (employee_id, month)
);

-- Office hours and late marks
alter table public.settings add column if not exists office_start        time not null default '10:00';
alter table public.settings add column if not exists office_end          time not null default '19:00';
alter table public.settings add column if not exists late_buffer_minutes int  not null default 60;
alter table public.settings add column if not exists late_marks_allowed  int  not null default 3;
alter table public.attendance add column if not exists late_minutes    int not null default 0;
alter table public.attendance add column if not exists late_reason     text;
alter table public.attendance add column if not exists late_status     text;   -- pending | approved | rejected
alter table public.attendance add column if not exists late_decided_by uuid;
alter table public.attendance add column if not exists late_decided_at timestamptz;
alter table public.attendance drop constraint if exists attendance_late_chk;
alter table public.attendance add constraint attendance_late_chk check (late_status is null or late_status in ('pending','approved','rejected'));

-- HR letters (performance report, promotion, increment, bonus, warning, closure)
create table if not exists public.hr_documents (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  doc_type    text not null,
  title       text not null,
  data        jsonb not null,
  issued_on   date not null default current_date,
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index if not exists hr_documents_emp_idx on public.hr_documents (employee_id, created_at desc);

-- ---------------------------------------------------------------------
--  Helpers
-- ---------------------------------------------------------------------

create or replace function public.today_ist() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

create or replace function public.current_employee_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.employees where user_id = auth.uid() and active limit 1
$$;

create or replace function public.is_hr() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.employees where user_id = auth.uid() and active and role = 'hr')
$$;

create or replace function public.haversine_m(lat1 double precision, lng1 double precision,
                                              lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(sqrt(
           power(sin(radians(lat2 - lat1) / 2), 2) +
           cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

-- ---------------------------------------------------------------------
--  Leave: apply, cancel, approve / reject
-- ---------------------------------------------------------------------

create or replace function public.cancel_leave(p_id bigint) returns public.leave_requests
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.leave_requests;
begin
  update public.leave_requests set status = 'cancelled', decided_at = now()
   where id = p_id and employee_id = public.current_employee_id() and status = 'pending'
  returning * into v_row;
  if v_row.id is null then
    raise exception 'Only your own requests that are still waiting for HR can be cancelled.';
  end if;
  return v_row;
end $$;

create or replace function public.decide_leave(p_id bigint, p_approve boolean) returns public.leave_requests
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.leave_requests;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject leave.'; end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending'
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting — it may have been cancelled.'; end if;
  return v_row;
end $$;

-- HR decides a late arrival that needed a reason: approve = present, reject = absent.
create or replace function public.decide_late(p_id bigint, p_approve boolean) returns public.attendance
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject a late arrival.'; end if;
  update public.attendance
     set late_status = case when p_approve then 'approved' else 'rejected' end,
         late_decided_by = auth.uid(), late_decided_at = now()
   where id = p_id and late_status = 'pending'
  returning * into v_row;
  if v_row.id is null then raise exception 'That late arrival has already been decided.'; end if;
  return v_row;
end $$;

-- Birthdays for the dashboard: day and month only, no year, salary or contact details.
create or replace function public.team_birthdays()
returns table (employee_id uuid, full_name text, designation text, department text, birthday text)
language sql stable security definer set search_path = public as $$
  select id, full_name, designation, department, to_char(dob, 'MM-DD')
    from public.employees
   where active and dob is not null and auth.uid() is not null
$$;

-- ---------------------------------------------------------------------
--  Login linking: only emails HR has added can create a login
-- ---------------------------------------------------------------------

create or replace function public.auth_user_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is null or not exists (
       select 1 from public.employees where lower(email) = lower(new.email) and active) then
    raise exception 'EMAIL_NOT_REGISTERED: % is not in the Perpetual Capital HRMS employee list. Ask HR to add you first.', new.email;
  end if;
  return new;
end $$;

create or replace function public.auth_user_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.employees set user_id = new.id
   where lower(email) = lower(new.email) and (user_id is null or user_id <> new.id);
  return new;
end $$;

drop trigger if exists hrms_auth_user_guard on auth.users;
create trigger hrms_auth_user_guard before insert on auth.users
  for each row execute function public.auth_user_guard();

drop trigger if exists hrms_auth_user_link on auth.users;
create trigger hrms_auth_user_link after insert or update of email on auth.users
  for each row execute function public.auth_user_link();

-- When HR adds or edits an employee whose login already exists, link it.
create or replace function public.employee_link_login() returns trigger
language plpgsql security definer set search_path = public, auth as $$
begin
  new.email := lower(btrim(new.email));
  if tg_op = 'INSERT' or new.email is distinct from old.email then
    new.user_id := (select u.id from auth.users u where lower(u.email) = new.email limit 1);
  end if;
  return new;
end $$;

drop trigger if exists hrms_employee_link_login on public.employees;
create trigger hrms_employee_link_login before insert or update on public.employees
  for each row execute function public.employee_link_login();

-- ---------------------------------------------------------------------
--  Row-level security
--  Employees see only their own rows; HR admins see and manage everyone.
-- ---------------------------------------------------------------------

alter table public.settings           enable row level security;
alter table public.office_locations   enable row level security;
alter table public.employees          enable row level security;
alter table public.holidays           enable row level security;
alter table public.attendance         enable row level security;
alter table public.leave_requests     enable row level security;
alter table public.salary_adjustments enable row level security;
alter table public.payslips           enable row level security;

-- settings
drop policy if exists settings_read  on public.settings;
drop policy if exists settings_write on public.settings;
create policy settings_read  on public.settings for select to authenticated using (true);
create policy settings_write on public.settings for update to authenticated using (public.is_hr()) with check (public.is_hr());

-- office locations
drop policy if exists offices_read  on public.office_locations;
drop policy if exists offices_write on public.office_locations;
create policy offices_read  on public.office_locations for select to authenticated using (true);
create policy offices_write on public.office_locations for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- holidays
drop policy if exists holidays_read  on public.holidays;
drop policy if exists holidays_write on public.holidays;
create policy holidays_read  on public.holidays for select to authenticated using (true);
create policy holidays_write on public.holidays for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- employees
drop policy if exists employees_read  on public.employees;
drop policy if exists employees_write on public.employees;
create policy employees_read  on public.employees for select to authenticated using (user_id = auth.uid() or public.is_hr());
create policy employees_write on public.employees for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- attendance (employees write only through punch())
drop policy if exists attendance_read  on public.attendance;
drop policy if exists attendance_write on public.attendance;
create policy attendance_read  on public.attendance for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
create policy attendance_write on public.attendance for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- leave requests (employees write only through apply_leave() / cancel_leave())
drop policy if exists leave_read  on public.leave_requests;
drop policy if exists leave_write on public.leave_requests;
create policy leave_read  on public.leave_requests for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
create policy leave_write on public.leave_requests for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- salary adjustments
drop policy if exists adj_read  on public.salary_adjustments;
drop policy if exists adj_write on public.salary_adjustments;
create policy adj_read  on public.salary_adjustments for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
create policy adj_write on public.salary_adjustments for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- payslips (the monthly job uses the service-role key, which bypasses RLS)
drop policy if exists payslips_read  on public.payslips;
drop policy if exists payslips_write on public.payslips;
create policy payslips_read  on public.payslips for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
create policy payslips_write on public.payslips for all    to authenticated using (public.is_hr()) with check (public.is_hr());

-- HR letters: HR only
alter table public.hr_documents enable row level security;
drop policy if exists hr_documents_all on public.hr_documents;
create policy hr_documents_all on public.hr_documents for all to authenticated using (public.is_hr()) with check (public.is_hr());

-- ---------------------------------------------------------------------
--  Privileges: signed-out visitors get nothing; signed-in users go through RLS
-- ---------------------------------------------------------------------

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

revoke execute on function public.decide_late(bigint, boolean) from public, anon;
revoke execute on function public.cancel_leave(bigint)                                     from public, anon;
revoke execute on function public.decide_leave(bigint, boolean)                            from public, anon;
revoke execute on function public.team_birthdays()                                         from public, anon;
grant execute on function public.decide_late(bigint, boolean) to authenticated;
grant execute on function public.cancel_leave(bigint)                                     to authenticated;
grant execute on function public.decide_leave(bigint, boolean)                            to authenticated;
grant execute on function public.team_birthdays()                                         to authenticated;

-- Helper functions used inside RLS policies: signed-in users only.
revoke execute on function public.current_employee_id() from public, anon;
revoke execute on function public.is_hr()               from public, anon;
revoke execute on function public.today_ist()           from public, anon;
grant  execute on function public.current_employee_id() to authenticated;
grant  execute on function public.is_hr()               to authenticated;
grant  execute on function public.today_ist()           to authenticated;

-- Trigger functions are never called directly.
revoke execute on function public.auth_user_guard()     from public, anon, authenticated;
revoke execute on function public.auth_user_link()      from public, anon, authenticated;
revoke execute on function public.employee_link_login() from public, anon, authenticated;

-- ---------------------------------------------------------------------
--  Branding: app name and logo, editable by HR in Settings → Branding
-- ---------------------------------------------------------------------
alter table public.settings add column if not exists app_name  text not null default 'Perpetual Capital HRMS';
alter table public.settings add column if not exists logo_data text not null default '';   -- PNG data URL, '' = default "PC" mark
alter table public.settings drop constraint if exists settings_brand_chk;
alter table public.settings add constraint settings_brand_chk
  check (length(btrim(app_name)) between 2 and 60 and length(logo_data) <= 400000 and (logo_data = '' or logo_data like 'data:image/%'));

-- The sign-in screen shows the brand before anyone is signed in, so this one read is public.
create or replace function public.public_branding() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('app_name', app_name, 'logo_data', logo_data) from public.settings where id = 1
$$;
revoke execute on function public.public_branding() from public;
grant  execute on function public.public_branding() to anon, authenticated;

-- =====================================================================
--  v3: office hours with grace, short Saturdays, work modes, regularisation,
--  policies, profile changes, notifications, email queue, letterhead details
-- =====================================================================
alter table public.settings add column if not exists grace_minutes    int    not null default 15;    -- 10:15 in / 18:45 out still a full day
alter table public.settings add column if not exists short_saturdays  int[]  not null default '{1,3}'; -- 1st and 3rd Saturday: short day
alter table public.settings add column if not exists short_day_end    time   not null default '14:00';
alter table public.settings add column if not exists legal_name       text   not null default '';
alter table public.settings add column if not exists tagline          text   not null default '';
alter table public.settings add column if not exists cin              text   not null default '';
alter table public.settings add column if not exists gstin            text   not null default '';
alter table public.settings add column if not exists phone            text   not null default '';
alter table public.settings add column if not exists company_email    text   not null default '';
alter table public.settings add column if not exists website          text   not null default '';
alter table public.settings add column if not exists letterhead_fields text[] not null default '{name,tagline,cin,gstin,phone,email,website,address}';
alter table public.settings add column if not exists payslip_fields    text[] not null default '{name,cin,gstin}';
alter table public.settings add column if not exists onboarding_subject text not null default 'Welcome to Perpetual Capital';
alter table public.settings add column if not exists onboarding_body    text not null default '';

create table if not exists public.work_modes (
  id             bigint generated always as identity primary key,
  name           text not null,
  needs_approval boolean not null default false,
  active         boolean not null default true,
  created_at     timestamptz not null default now()
);

alter table public.attendance add column if not exists work_mode_id    bigint references public.work_modes(id) on delete set null;
alter table public.attendance add column if not exists work_note       text;
alter table public.attendance add column if not exists mode_status     text;   -- pending | approved | rejected
alter table public.attendance add column if not exists mode_decided_by uuid;
alter table public.attendance add column if not exists regularised     boolean not null default false;
alter table public.attendance drop constraint if exists attendance_mode_chk;
alter table public.attendance add constraint attendance_mode_chk check (mode_status is null or mode_status in ('pending','approved','rejected'));

create table if not exists public.regularisations (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  work_date   date not null,
  in_time     time not null,
  out_time    time not null,
  reason      text not null,
  status      text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  constraint regularisation_times_chk check (out_time > in_time)
);

create table if not exists public.company_documents (
  id          bigint generated always as identity primary key,
  title       text not null,
  category    text not null,
  file_path   text not null,                  -- storage: company-docs/<path>
  file_name   text not null,
  size_bytes  int,
  onboarding  boolean not null default false, -- attach to on-boarding emails
  created_at  timestamptz not null default now()
);

create table if not exists public.profile_change_requests (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  changes     jsonb not null,                 -- { email?, mobile?, address? }
  proof_path  text,                           -- storage: proofs/<employee id>/<file>
  status      text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  hr_note     text,
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);

create table if not exists public.notifications (
  id          bigint generated always as identity primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  title       text not null,
  body        text not null default '',
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists notifications_emp_idx on public.notifications (employee_id, created_at desc);

-- Emails waiting to be sent by the "mailer" GitHub Action (Microsoft 365 SMTP).
create table if not exists public.outbox (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('email','payslips')),
  payload     jsonb not null,
  status      text not null default 'queued' check (status in ('queued','sending','sent','failed')),
  error       text,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);

-- Weight of a day: 0 = week off / holiday, 0.5 = short Saturday, 1 = full working day.
create or replace function public.day_weight(d date) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when extract(dow from d)::int = any (s.week_offs) or exists (select 1 from public.holidays h where h.date = d) then 0
    when extract(dow from d)::int = 6 and ceil(extract(day from d) / 7.0)::int = any (s.short_saturdays) then 0.5
    else 1 end
  from public.settings s where s.id = 1
$$;

drop function if exists public.working_days(date, date);
create or replace function public.working_days(p_from date, p_to date) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(p_from, p_to, interval '1 day') g
$$;

-- Paid leave used: full-day leave on a day the employee actually worked is not counted.
create or replace function public.leave_used(p_emp uuid, p_paid boolean, p_status text) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case when l.half_day then l.days else (
           select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(l.from_date, l.to_date, interval '1 day') g
            where not exists (select 1 from public.attendance a where a.employee_id = l.employee_id and a.work_date = g::date and a.in_time is not null)) end), 0)
    from public.leave_requests l where l.employee_id = p_emp and l.paid = p_paid and l.status = p_status
$$;

create or replace function public.leave_balance(p_employee uuid default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare
  v_emp public.employees; v_set public.settings; v_start date; v_today date := public.today_ist();
  v_months int := 0; v_earned numeric; v_taken numeric; v_pending numeric; v_unpaid numeric;
begin
  select * into v_emp from public.employees where id = coalesce(p_employee, public.current_employee_id());
  if v_emp.id is null then raise exception 'No employee record is linked to this login.'; end if;
  if v_emp.user_id is distinct from auth.uid() and not public.is_hr() and auth.uid() is not null then
    raise exception 'You can only see your own leave balance.';
  end if;
  select * into v_set from public.settings where id = 1;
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

-- Apply for leave. Paid leave beyond the balance is split off automatically as unpaid leave.
drop function if exists public.apply_leave(date, date, boolean, boolean, text);
create or replace function public.apply_leave(p_from date, p_to date, p_half_day boolean default false,
                                              p_paid boolean default true, p_reason text default '')
returns json language plpgsql volatile security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id();
  v_total numeric; v_avail numeric; v_cum numeric := 0; v_w numeric; v_paid_to date; v_d date;
  v_clash public.leave_requests; v_paid_days numeric := 0; v_unpaid_days numeric := 0;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record.'; end if;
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
        v_w := public.day_weight(v_d);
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

-- Punch in / out. A work mode (client visit, work from home…) replaces the office location check.
drop function if exists public.punch(double precision, double precision, double precision);
drop function if exists public.punch(double precision, double precision, double precision, text);
create or replace function public.punch(p_lat double precision, p_lng double precision, p_accuracy double precision default 0,
                                        p_late_reason text default null, p_mode_id bigint default null, p_note text default null)
returns json language plpgsql volatile security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id(); v_today date := public.today_ist();
  v_set public.settings; v_mode public.work_modes; v_office record; v_office_id bigint; v_office_name text; v_row public.attendance;
  v_tol double precision := least(greatest(coalesce(p_accuracy, 0), 0), 100);
  v_dist int; v_action text; v_after int := 0; v_late int := 0; v_prior int := 0; v_needs boolean := false; v_geo boolean;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record. Ask HR to check your email in the employee list.'; end if;
  select * into v_row from public.attendance where employee_id = v_emp and work_date = v_today for update;
  if v_row.out_time is not null then raise exception 'You have already punched out today. See you tomorrow!'; end if;
  if v_row.in_time is null and p_mode_id is not null then
    select * into v_mode from public.work_modes where id = p_mode_id and active;
    if v_mode.id is null then raise exception 'That option is no longer available. Pick another.'; end if;
  end if;
  v_geo := case when v_row.in_time is null then p_mode_id is null else v_row.work_mode_id is null end;
  if v_geo then
    if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
      raise exception 'Your location could not be read. Turn on location (GPS) and try again.';
    end if;
    select o.id, o.name, o.radius_m, public.haversine_m(p_lat, p_lng, o.lat, o.lng) as dist into v_office
      from public.office_locations o where o.active order by 4 limit 1;
    if v_office.id is null then raise exception 'No office location has been set up yet. Ask HR to add one in Settings.'; end if;
    v_dist := round(v_office.dist); v_office_id := v_office.id; v_office_name := v_office.name;
    if v_office.dist > v_office.radius_m + v_tol then
      raise exception 'You are % from %. Move within % m of the office, or choose another option such as a client visit.',
        case when v_dist >= 1000 then round(v_dist / 1000.0, 1) || ' km' else v_dist || ' m' end, v_office.name, v_office.radius_m;
    end if;
  end if;

  if v_row.in_time is null then
    select * into v_set from public.settings where id = 1;
    v_after := greatest(0, floor(extract(epoch from ((now() at time zone 'Asia/Kolkata')::time - v_set.office_start)) / 60))::int;
    if v_after > v_set.grace_minutes then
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

create or replace function public.decide_mode(p_id bigint, p_approve boolean) returns public.attendance
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve this.'; end if;
  update public.attendance set mode_status = case when p_approve then 'approved' else 'rejected' end, mode_decided_by = auth.uid()
   where id = p_id and mode_status = 'pending' returning * into v_row;
  if v_row.id is null then raise exception 'That day has already been decided.'; end if;
  return v_row;
end $$;

-- Regularisation: an employee asks HR to fix a day they forgot to punch.
create or replace function public.request_regularisation(p_date date, p_in time, p_out time, p_reason text) returns public.regularisations
language plpgsql volatile security definer set search_path = public as $$
declare v_emp uuid := public.current_employee_id(); v_row public.regularisations;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record.'; end if;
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

create or replace function public.decide_regularisation(p_id bigint, p_approve boolean) returns public.regularisations
language plpgsql volatile security definer set search_path = public as $$
declare v_row public.regularisations; v_in timestamptz; v_out timestamptz;
begin
  if not public.is_hr() then raise exception 'Only HR can approve regularisation.'; end if;
  update public.regularisations set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' returning * into v_row;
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

-- Profile changes (email, mobile, address) need HR approval.
create or replace function public.request_profile_change(p_changes jsonb, p_proof text default null) returns public.profile_change_requests
language plpgsql volatile security definer set search_path = public as $$
declare v_emp uuid := public.current_employee_id(); v_row public.profile_change_requests; v_clean jsonb;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  select jsonb_object_agg(key, value) into v_clean from jsonb_each(p_changes) where key in ('email','mobile','address') and coalesce(value #>> '{}', '') <> '';
  if v_clean is null then raise exception 'Enter at least one change.'; end if;
  if v_clean ? 'mobile' and (v_clean ->> 'mobile') !~ '^[0-9]{10}$' then raise exception 'Mobile must be 10 digits.'; end if;
  if v_clean ? 'email' and (v_clean ->> 'email') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email.'; end if;
  if exists (select 1 from public.profile_change_requests where employee_id = v_emp and status = 'pending') then
    raise exception 'You already have a change waiting for HR.';
  end if;
  insert into public.profile_change_requests (employee_id, changes, proof_path) values (v_emp, v_clean, p_proof) returning * into v_row;
  return v_row;
end $$;

create or replace function public.decide_profile_change(p_id bigint, p_approve boolean, p_note text default null) returns public.profile_change_requests
language plpgsql volatile security definer set search_path = public, auth as $$
declare v_row public.profile_change_requests; v_emp public.employees; v_email text;
begin
  if not public.is_hr() then raise exception 'Only HR can approve profile changes.'; end if;
  update public.profile_change_requests set status = case when p_approve then 'approved' else 'rejected' end,
         hr_note = p_note, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' returning * into v_row;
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

-- RLS for the new tables
alter table public.work_modes              enable row level security;
alter table public.regularisations         enable row level security;
alter table public.company_documents       enable row level security;
alter table public.profile_change_requests enable row level security;
alter table public.notifications           enable row level security;
alter table public.outbox                  enable row level security;
drop policy if exists modes_read on public.work_modes;              create policy modes_read on public.work_modes for select to authenticated using (true);
drop policy if exists modes_write on public.work_modes;             create policy modes_write on public.work_modes for all to authenticated using (public.is_hr()) with check (public.is_hr());
drop policy if exists reg_read on public.regularisations;           create policy reg_read on public.regularisations for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
drop policy if exists reg_cancel on public.regularisations;         create policy reg_cancel on public.regularisations for update to authenticated using (employee_id = public.current_employee_id() and status = 'pending') with check (employee_id = public.current_employee_id() and status in ('pending','cancelled'));
drop policy if exists reg_hr on public.regularisations;             create policy reg_hr on public.regularisations for all to authenticated using (public.is_hr()) with check (public.is_hr());
drop policy if exists docs_read on public.company_documents;        create policy docs_read on public.company_documents for select to authenticated using (true);
drop policy if exists docs_write on public.company_documents;       create policy docs_write on public.company_documents for all to authenticated using (public.is_hr()) with check (public.is_hr());
drop policy if exists pcr_read on public.profile_change_requests;   create policy pcr_read on public.profile_change_requests for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
drop policy if exists pcr_hr on public.profile_change_requests;     create policy pcr_hr on public.profile_change_requests for all to authenticated using (public.is_hr()) with check (public.is_hr());
drop policy if exists notif_read on public.notifications;           create policy notif_read on public.notifications for select to authenticated using (employee_id = public.current_employee_id() or public.is_hr());
drop policy if exists notif_mark on public.notifications;           create policy notif_mark on public.notifications for update to authenticated using (employee_id = public.current_employee_id()) with check (employee_id = public.current_employee_id());
drop policy if exists notif_hr on public.notifications;             create policy notif_hr on public.notifications for insert to authenticated with check (public.is_hr());
drop policy if exists outbox_hr on public.outbox;                   create policy outbox_hr on public.outbox for all to authenticated using (public.is_hr()) with check (public.is_hr());

revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
revoke execute on function public.punch(double precision, double precision, double precision, text, bigint, text) from public, anon;
grant  execute on function public.punch(double precision, double precision, double precision, text, bigint, text) to authenticated;
revoke execute on function public.apply_leave(date, date, boolean, boolean, text) from public, anon;
grant  execute on function public.apply_leave(date, date, boolean, boolean, text) to authenticated;
revoke execute on function public.working_days(date, date) from public, anon;
grant  execute on function public.working_days(date, date) to authenticated;
revoke execute on function public.leave_balance(uuid) from public, anon;
grant  execute on function public.leave_balance(uuid) to authenticated;
do $$ declare f text; begin
  foreach f in array array['public.day_weight(date)', 'public.leave_used(uuid, boolean, text)', 'public.decide_mode(bigint, boolean)',
    'public.request_regularisation(date, time, time, text)', 'public.decide_regularisation(bigint, boolean)',
    'public.request_profile_change(jsonb, text)', 'public.decide_profile_change(bigint, boolean, text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- File storage (Supabase only): policy documents for everyone, address proofs private.
do $$ begin
  if to_regclass('storage.buckets') is null then return; end if;
  insert into storage.buckets (id, name, public) values ('company-docs', 'company-docs', false), ('proofs', 'proofs', false) on conflict (id) do nothing;
  drop policy if exists hrms_docs_read on storage.objects;
  create policy hrms_docs_read on storage.objects for select to authenticated using (bucket_id = 'company-docs');
  drop policy if exists hrms_docs_write on storage.objects;
  create policy hrms_docs_write on storage.objects for all to authenticated using (bucket_id = 'company-docs' and public.is_hr()) with check (bucket_id = 'company-docs' and public.is_hr());
  drop policy if exists hrms_proofs_own on storage.objects;
  create policy hrms_proofs_own on storage.objects for insert to authenticated with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = public.current_employee_id()::text);
  drop policy if exists hrms_proofs_read on storage.objects;
  create policy hrms_proofs_read on storage.objects for select to authenticated using (bucket_id = 'proofs' and ((storage.foldername(name))[1] = public.current_employee_id()::text or public.is_hr()));
end $$;

-- =====================================================================
--  v4: company letterhead (Word or PDF) and travel expense in salary
-- =====================================================================
-- Travel expense: paid back in full each month on top of salary.
-- It is not cut for days off, because it repays money the person spent.
alter table public.salary_adjustments add column if not exists travel_expense numeric(12,2) not null default 0;

-- The letterhead HR or the admin uploaded. It lives in its own table (one row)
-- so that opening the app doesn't download the letterhead every time.
--   template  : the letterhead turned into drawing steps (logo, text, lines),
--               plus picture strips for the top and bottom of emails
--   file_path : the original Word or PDF file in storage (company-docs/letterhead/...)
create table if not exists public.letterheads (
  id          int primary key default 1 check (id = 1),
  template    jsonb not null,
  file_name   text not null default '',
  file_path   text,
  updated_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid()
);
alter table public.letterheads enable row level security;
-- Everyone signed in can read it (their payslips and letters are printed on it);
-- only HR and the admin can upload, change or remove it.
drop policy if exists letterhead_read on public.letterheads;  create policy letterhead_read on public.letterheads for select to authenticated using (true);
drop policy if exists letterhead_write on public.letterheads; create policy letterhead_write on public.letterheads for all to authenticated using (public.is_hr()) with check (public.is_hr());
revoke all on public.letterheads from anon;
grant select, insert, update, delete on public.letterheads to authenticated;
