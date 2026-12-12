-- =====================================================================
--  Attendance rules, 12 Dec 2026 (runs after 2026-12-11_product_name.sql)
--
--  What this changes, in plain words:
--    1. Work mode on every punch: office, wfh (work from home) or client_visit.
--       * office: must be inside an office's GPS circle. If the company lists its
--         office internet addresses (settings.allowed_office_ips) and the punch
--         comes from another network (e.g. mobile data), the punch still goes
--         through but is marked ip_mismatch = true for HR to look at.
--       * wfh / client_visit: no office GPS or network check. A short note is
--         required, the phone's location (if any) is kept for the record, and the
--         day waits for HR or the manager to decide.
--    2. GPS checks on office punches: a location with no accuracy figure (or 0) is
--       refused, and so is a jump from the last punch that would need impossible
--       speed (faster than settings.max_travel_kmph, 200 km/h by default).
--    3. Saturday rule per company (settings.saturday_rule): full_working,
--       half_day_working, off or alternate_2_4_off, with their own hour marks
--       (saturday_half_day_hours, saturday_full_day_hours). Empty = the old
--       "short Saturdays" setting keeps working, so nothing changes for a company
--       until HR picks a rule.
--    4. One request table (attendance_regularizations) for missed punch-outs,
--       late arrivals, "I was in the office", work from home and client visits.
--    5. One decision for HR or the employee's manager on any waiting day or
--       request: Present (full day), Half day or Absent. It overrides the day
--       for attendance and payroll.
--    6. Managers can decide leave for the people who report to them.
--
--  Day status by hours (3 tiers) is worked out in src/lib/attendance.js.
--  Safe to run twice. Undo: 2026-12-12_attendance_rules_UNDO.sql
-- =====================================================================

-- ---------------------------------------------------------------- 1. new settings (one row per company)
alter table public.settings add column if not exists allowed_office_ips      cidr[]  not null default '{}';  -- e.g. {203.0.113.0/24}; empty = no check
alter table public.settings add column if not exists max_travel_kmph         int     not null default 200;
alter table public.settings add column if not exists saturday_rule           text;   -- null = use short_saturdays / week_offs as before
alter table public.settings add column if not exists saturday_half_day_hours numeric not null default 2;
alter table public.settings add column if not exists saturday_full_day_hours numeric not null default 4;
alter table public.settings drop constraint if exists settings_travel_chk;
alter table public.settings add constraint settings_travel_chk check (max_travel_kmph between 50 and 1200);
alter table public.settings drop constraint if exists settings_saturday_chk;
alter table public.settings add constraint settings_saturday_chk check (
  (saturday_rule is null or saturday_rule in ('full_working','half_day_working','off','alternate_2_4_off'))
  and saturday_half_day_hours > 0 and saturday_full_day_hours > saturday_half_day_hours and saturday_full_day_hours <= 16);

-- ---------------------------------------------------------------- 2. new attendance and work-mode columns
alter table public.attendance add column if not exists work_mode   text not null default 'office';
alter table public.attendance add column if not exists in_ip       inet;   -- internet address the punch came from
alter table public.attendance add column if not exists out_ip      inet;
alter table public.attendance add column if not exists ip_mismatch boolean not null default false;  -- office punch from outside the office network
alter table public.attendance drop constraint if exists attendance_work_mode_chk;
alter table public.attendance add constraint attendance_work_mode_chk check (work_mode in ('office','wfh','client_visit'));
create index if not exists attendance_ip_mismatch_idx on public.attendance (company_id) where ip_mismatch and override_status is null;

-- Each punch-in option is either work from home or a client visit.
alter table public.work_modes add column if not exists kind text not null default 'client_visit';
alter table public.work_modes drop constraint if exists work_modes_kind_chk;
alter table public.work_modes add constraint work_modes_kind_chk check (kind in ('wfh','client_visit'));
update public.work_modes set kind = 'wfh' where kind = 'client_visit' and name ~* '(home|wfh|remote)';

-- ---------------------------------------------------------------- 3. day weight follows the Saturday rule
-- 0 = week off or holiday, 0.5 = half-day Saturday, 1 = full working day (mirrors dayWeight() in attendance.js).
create or replace function public.saturday_kind(d date, s public.settings) returns text
language sql immutable as $$
  select case
    when extract(dow from d)::int <> 6 or s.saturday_rule is null then null
    when s.saturday_rule = 'full_working' then 'full'
    when s.saturday_rule = 'half_day_working' then 'half'
    when s.saturday_rule = 'off' then 'off'
    when ceil(extract(day from d) / 7.0)::int in (2, 4) then 'off'   -- alternate_2_4_off
    else 'full' end
$$;

create or replace function public.day_weight(d date, p_company uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.holidays h where h.company_id = s.company_id and h.date = d) then 0
    when public.saturday_kind(d, s) = 'off' then 0
    when public.saturday_kind(d, s) = 'half' then 0.5
    when public.saturday_kind(d, s) = 'full' then 1
    when extract(dow from d)::int = any (s.week_offs) then 0
    when extract(dow from d)::int = 6 and ceil(extract(day from d) / 7.0)::int = any (s.short_saturdays) then 0.5
    else 1 end
  from public.settings s where s.company_id = p_company
$$;

-- ---------------------------------------------------------------- 4. requests (one table for every kind)
--   missed_punch     : punched in, forgot to punch out; gives the time they left
--   late_arrival     : explains a late day
--   work_from_office : was in the office but the punch didn't work; may give times
--   wfh / client_visit : worked from home or at a client that day
create table if not exists public.attendance_regularizations (
  id             bigint generated always as identity primary key,
  company_id     uuid not null default public.new_row_company_id() references public.companies(id) on delete restrict,
  employee_id    uuid not null,
  attendance_id  bigint references public.attendance(id) on delete cascade,
  work_date      date not null,
  request_type   text not null check (request_type in ('missed_punch','late_arrival','work_from_office','wfh','client_visit')),
  in_time        time,                                -- India time, when the employee gives one
  out_time       time,
  reason         text not null check (length(btrim(reason)) >= 3),
  status         text not null default 'pending' check (status in ('pending','decided','cancelled')),
  decided_status text check (decided_status in ('present','half_day','absent')),
  hr_note        text,
  decided_by     uuid,
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  constraint areg_missed_out_chk check (request_type <> 'missed_punch' or out_time is not null),
  constraint areg_decided_chk check ((status = 'decided') = (decided_status is not null)),
  foreign key (employee_id, company_id) references public.employees (id, company_id) on delete cascade
);
create unique index if not exists attendance_regularizations_one_pending on public.attendance_regularizations (employee_id, work_date) where status = 'pending';
create index if not exists attendance_regularizations_company_idx on public.attendance_regularizations (company_id, status);

drop trigger if exists hrms_fill_company on public.attendance_regularizations;
create trigger hrms_fill_company before insert or update of employee_id, company_id on public.attendance_regularizations
  for each row execute function public.fill_company_from_employee();

-- Who can see what: the employee their own, their manager the team's, HR everyone in the company.
-- Nobody writes to the table directly; the functions below do it after checking.
alter table public.attendance_regularizations enable row level security;
revoke all on public.attendance_regularizations from anon, authenticated;
grant select on public.attendance_regularizations to authenticated;
drop policy if exists areg_read on public.attendance_regularizations;
create policy areg_read on public.attendance_regularizations for select to authenticated
  using (employee_id = (select public.current_employee_id()) or (select public.is_hr()) or public.is_manager_of(employee_id));
drop policy if exists attendance_regularizations_same_company on public.attendance_regularizations;
create policy attendance_regularizations_same_company on public.attendance_regularizations as restrictive for all to authenticated
  using (company_id = (select public.current_company_id())) with check (company_id = (select public.current_company_id()));

-- Employee: send a request. Times are India time.
create or replace function public.request_attendance_change(p_type text, p_work_date date, p_reason text,
  p_in_time time default null, p_out_time time default null)
returns public.attendance_regularizations
language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id(); v_company uuid := public.current_company_id(); v_today date := public.today_ist();
  v_att public.attendance; v_row public.attendance_regularizations;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if not public.has_feature('regularisation') then raise exception 'Attendance corrections are not switched on for your company.'; end if;
  if p_type is null or p_type not in ('missed_punch','late_arrival','work_from_office','wfh','client_visit') then
    raise exception 'Pick what the request is for.';
  end if;
  if p_work_date is null then raise exception 'Pick the date.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Add a reason so it can be approved.'; end if;
  -- Work from home and client visits can be asked up to 30 days ahead; everything else is for today or earlier.
  if p_work_date > v_today + (case when p_type in ('wfh','client_visit') then 30 else 0 end) then
    raise exception 'That date is too far ahead.';
  end if;
  if p_work_date < v_today - 60 then raise exception 'Requests can go back 60 days at most. Ask HR for older days.'; end if;
  if p_in_time is not null and p_out_time is not null and p_out_time <= p_in_time then
    raise exception 'The out time must be after the in time.';
  end if;
  select * into v_att from public.attendance where employee_id = v_emp and work_date = p_work_date;
  if v_att.override_status is not null then raise exception 'This day has already been decided.'; end if;
  if p_type = 'missed_punch' then
    if v_att.in_time is null or v_att.out_time is not null then raise exception 'This day does not have a missing punch-out.'; end if;
    if p_work_date >= v_today then raise exception 'For today, just punch out on the Home screen.'; end if;
    if p_out_time is null then raise exception 'Enter the time you left.'; end if;
    if (p_work_date + p_out_time) at time zone 'Asia/Kolkata' <= v_att.in_time then
      raise exception 'The punch-out time must be after your punch-in time.';
    end if;
  end if;
  if exists (select 1 from public.attendance_regularizations where employee_id = v_emp and work_date = p_work_date and status = 'pending') then
    raise exception 'You already have a request waiting for this day.';
  end if;
  insert into public.attendance_regularizations (employee_id, attendance_id, work_date, request_type, in_time, out_time, reason)
  values (v_emp, v_att.id, p_work_date, p_type, p_in_time, p_out_time, btrim(p_reason)) returning * into v_row;
  return v_row;
end $$;

-- Employee: take back a request that is still waiting.
create or replace function public.cancel_attendance_change(p_id bigint) returns public.attendance_regularizations
language plpgsql security definer set search_path = public as $$
declare v_row public.attendance_regularizations;
begin
  update public.attendance_regularizations set status = 'cancelled'
   where id = p_id and status = 'pending' and employee_id = public.current_employee_id()
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  return v_row;
end $$;

-- ---------------------------------------------------------------- 5. one decision: Present / Half day / Absent
-- Sets the day's final status for attendance and payroll (attendance.override_status),
-- clears anything that was waiting on that day, and tells the employee.
-- Used for late arrivals, work-from-home and client-visit days, office-network flags
-- and requests. HR decides for anyone in the company; a manager for their direct reports.
create or replace function public.set_day_status(p_emp uuid, p_date date, p_status text, p_reason text,
  p_in timestamptz default null, p_out timestamptz default null) returns public.attendance
language plpgsql security definer set search_path = public as $$
declare v_row public.attendance; v_me uuid := public.current_employee_id();
begin
  if p_status is null or p_status not in ('present','half_day','absent') then raise exception 'Choose Present, Half day or Absent.'; end if;
  if not (public.is_hr() or public.is_manager_of(p_emp)) then
    raise exception 'Only HR or this person''s manager can decide this.';
  end if;
  if p_emp = v_me and not public.is_hr() then raise exception 'You can''t decide your own attendance.'; end if;
  if not exists (select 1 from public.employees where id = p_emp and company_id = public.current_company_id()) then
    raise exception 'That person is not in your company.';
  end if;
  insert into public.attendance (employee_id, work_date) values (p_emp, p_date)
  on conflict (employee_id, work_date) do nothing;
  update public.attendance
     set override_status = p_status, override_reason = left(p_reason, 300), override_by = auth.uid(), override_at = now(),
         in_time  = coalesce(in_time, p_in),
         out_time = coalesce(out_time, case when p_status <> 'absent' then p_out end),
         regularised = regularised or (p_status <> 'absent' and (p_in is not null or p_out is not null)),
         late_status = case when late_status = 'pending' then case when p_status = 'absent' then 'rejected' else 'approved' end else late_status end,
         late_decided_by = case when late_status = 'pending' then auth.uid() else late_decided_by end,
         late_decided_at = case when late_status = 'pending' then now() else late_decided_at end,
         mode_status = case when mode_status = 'pending' then case when p_status = 'absent' then 'rejected' else 'approved' end else mode_status end,
         mode_decided_by = case when mode_status = 'pending' then auth.uid() else mode_decided_by end
   where employee_id = p_emp and work_date = p_date
  returning * into v_row;
  insert into public.notifications (employee_id, title, body)
  values (p_emp, 'Attendance decided: ' || case p_status when 'present' then 'Present' when 'half_day' then 'Half day' else 'Absent' end,
          to_char(p_date, 'DD Mon YYYY') || ' · ' || left(p_reason, 200));
  return v_row;
end $$;

-- A day from the attendance list (late arrival, work from home, client visit, office-network flag).
create or replace function public.decide_day(p_attendance_id bigint, p_status text, p_note text default null)
returns public.attendance
language plpgsql security definer set search_path = public as $$
declare v_att public.attendance; v_what text;
begin
  select * into v_att from public.attendance where id = p_attendance_id and company_id = public.current_company_id();
  if v_att.id is null then raise exception 'That day was not found.'; end if;
  v_what := case when v_att.late_status = 'pending' then 'Late arrival reviewed'
                 when v_att.mode_status = 'pending' then case v_att.work_mode when 'wfh' then 'Work from home reviewed' else 'Client visit reviewed' end
                 when v_att.ip_mismatch then 'Punch outside the office network reviewed'
                 else 'Day reviewed' end;
  return public.set_day_status(v_att.employee_id, v_att.work_date, p_status,
    v_what || coalesce(': ' || nullif(btrim(p_note), ''), ''));
end $$;

-- A request from the request table. For a missed punch-out (or an "I was in the office"
-- request with times), Present or Half day also fills in the missing punch times.
create or replace function public.decide_attendance_change(p_id bigint, p_status text, p_note text default null)
returns public.attendance_regularizations
language plpgsql security definer set search_path = public as $$
declare v_row public.attendance_regularizations; v_label text;
begin
  select * into v_row from public.attendance_regularizations
   where id = p_id and status = 'pending' and company_id = public.current_company_id() for update;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  v_label := case v_row.request_type when 'missed_punch' then 'Missed punch-out' when 'late_arrival' then 'Late arrival'
             when 'work_from_office' then 'Worked from office' when 'wfh' then 'Work from home' else 'Client visit' end;
  perform public.set_day_status(v_row.employee_id, v_row.work_date, p_status,
    v_label || ': ' || v_row.reason || coalesce(' (' || nullif(btrim(p_note), '') || ')', ''),
    case when v_row.in_time is not null then (v_row.work_date + v_row.in_time) at time zone 'Asia/Kolkata' end,
    case when v_row.out_time is not null then (v_row.work_date + v_row.out_time) at time zone 'Asia/Kolkata' end);
  update public.attendance_regularizations
     set status = 'decided', decided_status = p_status, hr_note = nullif(btrim(p_note), ''), decided_by = auth.uid(), decided_at = now(),
         attendance_id = coalesce(attendance_id, (select id from public.attendance where employee_id = v_row.employee_id and work_date = v_row.work_date))
   where id = v_row.id returning * into v_row;
  return v_row;
end $$;

-- Leave: a manager can now approve or reject leave for their direct reports (HR for anyone).
create or replace function public.decide_leave(p_id bigint, p_approve boolean) returns public.leave_requests
language plpgsql security definer set search_path = public as $$
declare v_row public.leave_requests; v_emp uuid;
begin
  select employee_id into v_emp from public.leave_requests where id = p_id and company_id = public.current_company_id();
  if not coalesce(public.is_hr() or (public.is_manager_of(v_emp) and v_emp <> public.current_employee_id()), false) then
    raise exception 'Only HR or this person''s manager can approve or reject leave.';
  end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' and company_id = public.current_company_id()
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting — it may have been cancelled.'; end if;
  return v_row;
end $$;

-- ---------------------------------------------------------------- 6. where a punch came from
-- The internet address of the caller, as passed on by Supabase's front door (best effort).
create or replace function public.request_ip() returns inet
language plpgsql stable set search_path = public as $$
declare h json; v text;
begin
  h := nullif(current_setting('request.headers', true), '')::json;
  v := coalesce(h ->> 'cf-connecting-ip', h ->> 'x-real-ip', split_part(h ->> 'x-forwarded-for', ',', 1));
  return nullif(btrim(v), '')::inet;
exception when others then return null;
end $$;

-- Is an address inside the company's office list? True when the company has no list.
create or replace function public.ip_in_office(p_ip inet, p_list cidr[]) returns boolean
language sql immutable as $$
  select coalesce(array_length(p_list, 1), 0) = 0
      or (p_ip is not null and exists (select 1 from unnest(p_list) c where p_ip <<= c))
$$;

-- ---------------------------------------------------------------- 7. punch, with work modes and the new checks
create or replace function public.punch(p_lat double precision, p_lng double precision, p_accuracy double precision default 0,
  p_late_reason text default null, p_mode_id bigint default null, p_note text default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id(); v_company uuid := public.current_company_id(); v_today date := public.today_ist();
  v_set public.settings; v_mode public.work_modes; v_office record; v_office_id bigint; v_office_name text; v_row public.attendance;
  v_tol double precision := least(greatest(coalesce(p_accuracy, 0), 0), 100);
  v_dist int; v_action text; v_after int := 0; v_late int := 0; v_prior int := 0; v_needs boolean := false;
  v_office_punch boolean; v_geo boolean; v_prev record; v_km double precision; v_hours double precision;
  v_ip inet := public.request_ip(); v_ip_flag boolean := false;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record. Ask HR to check your email in the employee list.'; end if;
  if not public.has_feature('attendance') then raise exception 'Attendance is not switched on for your company.'; end if;
  select * into v_set from public.settings where company_id = v_company;
  select * into v_row from public.attendance where employee_id = v_emp and work_date = v_today for update;
  if v_row.out_time is not null then raise exception 'You have already punched out today. See you tomorrow!'; end if;

  if v_row.in_time is null and p_mode_id is not null then
    if not public.has_feature('work_modes') then raise exception 'That option is not switched on for your company.'; end if;
    select * into v_mode from public.work_modes where id = p_mode_id and active and company_id = v_company;
    if v_mode.id is null then raise exception 'That option is no longer available. Pick another.'; end if;
    if length(btrim(coalesce(p_note, ''))) < 3 then
      raise exception 'Add a short note, e.g. who you are visiting or what you are working on.';
    end if;
  end if;
  -- Office punch = punch-in without a work mode, or punch-out on an office day.
  v_office_punch := case when v_row.in_time is null then p_mode_id is null else v_row.work_mode_id is null end;
  v_geo := v_office_punch and public.has_feature('gps_check');

  -- GPS sanity checks on office punches (fake-location apps often report accuracy 0).
  if v_geo and p_lat is not null and p_lng is not null then
    if p_accuracy is null or p_accuracy <= 0 then
      raise exception 'GPS_UNRELIABLE: Your phone did not say how accurate the location is. Turn off any app that changes your location, switch on precise location, and try again.';
    end if;
    select x.t, x.lat, x.lng, x.acc into v_prev from (
      select a.in_time t, a.in_lat lat, a.in_lng lng, a.in_accuracy_m acc from public.attendance a
       where a.employee_id = v_emp and a.in_time is not null and a.in_lat is not null
      union all
      select a.out_time, a.out_lat, a.out_lng, a.out_accuracy_m from public.attendance a
       where a.employee_id = v_emp and a.out_time is not null and a.out_lat is not null
    ) x order by x.t desc limit 1;
    if v_prev.t is not null then
      -- Distance in km, minus both readings' accuracy (each capped at 100 m) so GPS wobble doesn't count.
      v_km := greatest(0, public.haversine_m(p_lat, p_lng, v_prev.lat, v_prev.lng)
                          - least(coalesce(v_prev.acc, 0), 100) - v_tol) / 1000.0;
      v_hours := greatest(extract(epoch from (now() - v_prev.t)) / 3600.0, 1 / 3600.0);
      if v_km > 0.5 and v_km / v_hours > coalesce(v_set.max_travel_kmph, 200) then
        raise exception 'GPS_IMPOSSIBLE_TRAVEL: Your location is % km from your last punch % ago, which is not possible. Turn off any app that changes your location and try again, or ask HR.',
          round(v_km::numeric, 1),
          case when v_hours < 1 then round(v_hours * 60) || ' min' else round(v_hours::numeric, 1) || ' h' end;
      end if;
    end if;
  end if;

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
  -- Office punch from outside the office network: allowed, but marked for HR.
  if v_office_punch then v_ip_flag := not public.ip_in_office(v_ip, v_set.allowed_office_ips); end if;

  if v_row.in_time is null then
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
           work_mode_id = v_mode.id, work_mode = coalesce(v_mode.kind, 'office'), work_note = nullif(btrim(p_note), ''),
           mode_status = case when v_mode.id is not null then 'pending' end,   -- every WFH / client-visit day waits for a decision
           in_ip = v_ip, ip_mismatch = v_ip_flag
     where id = v_row.id returning * into v_row;
    v_action := 'in';
  else
    update public.attendance set out_time = now(), out_lat = p_lat, out_lng = p_lng, out_accuracy_m = p_accuracy,
           out_distance_m = v_dist, out_office_id = v_office_id,
           out_ip = v_ip, ip_mismatch = ip_mismatch or v_ip_flag
     where id = v_row.id returning * into v_row;
    v_action := 'out';
  end if;
  return json_build_object('action', v_action, 'office', coalesce(v_office_name, v_mode.name, (select name from public.work_modes where id = v_row.work_mode_id)),
    'distance_m', v_dist, 'late_minutes', v_row.late_minutes, 'late_status', v_row.late_status, 'mode_status', v_row.mode_status,
    'ip_mismatch', v_row.ip_mismatch,
    'time', case when v_action = 'in' then v_row.in_time else v_row.out_time end, 'row', row_to_json(v_row));
end $$;

-- ---------------------------------------------------------------- 8. who may call what
revoke all on function public.saturday_kind(date, public.settings) from public, anon;
revoke all on function public.request_attendance_change(text, date, text, time, time) from public, anon;
revoke all on function public.cancel_attendance_change(bigint) from public, anon;
revoke all on function public.set_day_status(uuid, date, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.decide_day(bigint, text, text) from public, anon;
revoke all on function public.decide_attendance_change(bigint, text, text) from public, anon;
revoke all on function public.request_ip() from public, anon;
grant execute on function public.saturday_kind(date, public.settings) to authenticated;
grant execute on function public.request_attendance_change(text, date, text, time, time) to authenticated;
grant execute on function public.cancel_attendance_change(bigint) to authenticated;
grant execute on function public.decide_day(bigint, text, text) to authenticated;
grant execute on function public.decide_attendance_change(bigint, text, text) to authenticated;
grant execute on function public.request_ip() to authenticated;
