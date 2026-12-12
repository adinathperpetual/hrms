-- =====================================================================
--  Request alerts, request log and missed punch-out alerts, 12 Dec 2026
--  (runs after 2026-12-12_signoff_own_login.sql)
--
--  1. request_log: one line for every request an employee raises (leave, attendance
--     correction, regularisation, profile change, late arrival, work from home or
--     client visit) and for every action on it (approved, rejected, decided,
--     cancelled), with who did it. HR and the admin read their own company's log.
--     Nobody can change or delete it.
--  2. Alerts (the notifications on Home and under the bell):
--       * a request is raised   -> HR, the admin and the person's manager
--       * a request is decided  -> the employee, HR, the admin and the manager
--       * a request is cancelled -> HR, the admin and the manager
--     The person who did the action is never alerted about their own action.
--     Where an existing screen already sends the employee an alert in the same
--     step (profile change, old regularisation, Present / Half day / Absent),
--     the employee is not sent a second one.
--  3. Missed punch-out: notify_missed_punchouts() alerts the employee, HR, the admin
--     and the manager when someone punched in but has no punch-out one hour after
--     office end. Each day is alerted once. A GitHub workflow runs it every half hour.
--  3b. Missed punch-in (always on): notify_missed_punchins() alerts the same people when
--     someone has no punch-in 1 hour after office start on a working day.
--  4. my_access() now says whether the company is the main company (is_default),
--     so the app can hide the Billing section for it.
--
--  Safe to run twice. Undo: 2026-12-12_alerts_request_log_UNDO.sql
-- =====================================================================

-- ---------------------------------------------------------------- 1. the log
create table if not exists public.request_log (
  id          bigserial primary key,
  company_id  uuid not null references public.companies(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,  -- whose request it is
  kind        text not null,      -- leave, attendance_change, regularisation, profile_change, late, work_mode
  ref_id      bigint,             -- the request's own id
  event       text not null,      -- requested, approved, rejected, decided, cancelled
  summary     text not null,      -- plain words, e.g. "Leave · 12 Dec – 13 Dec 2026 · 2 days"
  actor_id    uuid references public.employees(id) on delete set null,  -- who did it (empty = the system)
  created_at  timestamptz not null default now()
);
create index if not exists request_log_company_idx on public.request_log (company_id, created_at desc);
alter table public.request_log enable row level security;
revoke all on public.request_log from anon, authenticated;
grant select on public.request_log to authenticated;
drop policy if exists request_log_hr_read on public.request_log;
create policy request_log_hr_read on public.request_log for select to authenticated
  using (company_id = (select public.current_company_id()) and (select public.is_hr()));

-- Sent once per missed punch-out, so nobody is alerted twice for the same day.
alter table public.attendance add column if not exists missed_out_alerted_at timestamptz;

-- ---------------------------------------------------------------- 2. alerts
-- Send one alert to each person in p_to (skipping empty ids and the person acting).
create or replace function public.alert_people(p_to uuid[], p_title text, p_body text, p_skip uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  for v in select distinct x from unnest(p_to) x where x is not null and x is distinct from p_skip loop
    insert into public.notifications (employee_id, title, body) values (v, left(p_title, 200), left(p_body, 500));
  end loop;
end $$;
revoke all on function public.alert_people(uuid[], text, text, uuid) from public, anon, authenticated;

-- HR and the admin of a company, plus the person's manager (if any).
create or replace function public.alert_desk(p_emp uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(id), '{}') from (
    select h.id from public.employees h join public.employees e on e.company_id = h.company_id
     where e.id = p_emp and h.active and h.role in ('hr', 'admin')
    union
    select m.id from public.employees e join public.employees m on m.id = e.reports_to
     where e.id = p_emp and m.active) x
$$;
revoke all on function public.alert_desk(uuid) from public, anon, authenticated;

-- What a request is, in plain words, for the alerts and the log.
create or replace function public.request_words(p_kind text, p_row jsonb) returns text
language sql immutable set search_path = public as $$
  select case p_kind
    when 'leave' then 'Leave · ' || to_char((p_row->>'from_date')::date, 'DD Mon')
         || case when p_row->>'from_date' = p_row->>'to_date' then '' else ' – ' || to_char((p_row->>'to_date')::date, 'DD Mon') end
         || to_char((p_row->>'to_date')::date, ' YYYY') || ' · ' || ((p_row->>'days')::numeric::float8)::text
         || case when (p_row->>'days')::numeric = 1 then ' day' else ' days' end
         || case when (p_row->>'paid')::boolean then '' else ' · unpaid' end
    when 'attendance_change' then case p_row->>'request_type' when 'missed_punch' then 'Missed punch-out' when 'late_arrival' then 'Late arrival'
           when 'work_from_office' then 'Worked from office' when 'wfh' then 'Work from home' else 'Client visit' end
         || ' · ' || to_char((p_row->>'work_date')::date, 'DD Mon YYYY')
    when 'regularisation' then 'Regularisation · ' || to_char((p_row->>'work_date')::date, 'DD Mon YYYY')
    when 'profile_change' then 'Profile change · ' || coalesce((select string_agg(k, ', ') from jsonb_object_keys(p_row->'changes') k), '')
    when 'late' then 'Late arrival · ' || to_char((p_row->>'work_date')::date, 'DD Mon YYYY') || ' · ' || coalesce(p_row->>'late_minutes', '0') || ' min'
    when 'work_mode' then case p_row->>'work_mode' when 'wfh' then 'Work from home' when 'client_visit' then 'Client visit' else 'Work away from office' end
         || ' · ' || to_char((p_row->>'work_date')::date, 'DD Mon YYYY')
    else p_kind end
$$;

-- Write one log line and send the alerts for it.
create or replace function public.request_event(p_kind text, p_event text, p_row jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := (p_row->>'employee_id')::uuid;
  v_actor uuid := public.current_employee_id();
  v_name text := (select full_name from public.employees where id = v_emp);
  v_what text := public.request_words(p_kind, p_row);
  v_word text := case p_event when 'requested' then 'requested' when 'approved' then 'approved' when 'rejected' then 'rejected'
                   when 'cancelled' then 'cancelled'
                   else 'decided: ' || case p_row->>'decided_status' when 'present' then 'Present' when 'half_day' then 'Half day' else 'Absent' end end;
  v_note text := nullif(btrim(coalesce(p_row->>'reason', p_row->>'late_reason', p_row->>'work_note', '')), '');
begin
  if v_emp is null then return; end if;
  insert into public.request_log (company_id, employee_id, kind, ref_id, event, summary, actor_id)
  values ((p_row->>'company_id')::uuid, v_emp, p_kind, (p_row->>'id')::bigint, p_event, v_what, v_actor);

  if p_event = 'requested' then
    perform public.alert_people(public.alert_desk(v_emp), 'New request from ' || v_name,
                                v_what || coalesce(' · ' || v_note, ''), v_actor);
  elsif p_event = 'cancelled' then
    perform public.alert_people(public.alert_desk(v_emp), v_name || ' cancelled a request', v_what, v_actor);
  else
    -- The employee: skipped when the same step already sent them an alert.
    if not exists (select 1 from public.notifications where employee_id = v_emp and created_at = now()) then
      perform public.alert_people(array[v_emp], 'Your request was ' || v_word, v_what, v_actor);
    end if;
    perform public.alert_people(public.alert_desk(v_emp), v_name || '’s request was ' || v_word,
                                v_what || coalesce(' · by ' || (select full_name from public.employees where id = v_actor), ''), v_actor);
  end if;
end $$;
revoke all on function public.request_event(text, text, jsonb) from public, anon, authenticated;

-- One trigger function for all the request tables. It runs at the end of the step
-- (a "deferred" trigger), so it sees any alert the step itself sent.
create or replace function public.request_watch() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_new jsonb := to_jsonb(new); v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
        v_kind text := tg_argv[0];
begin
  if tg_table_name = 'attendance' then
    -- Late arrival and work-mode days are requests inside the attendance row.
    if (v_new->>'late_status') = 'pending' and (v_old->>'late_status') is distinct from 'pending' then
      perform public.request_event('late', 'requested', v_new);
    elsif (v_old->>'late_status') = 'pending' and (v_new->>'late_status') in ('approved', 'rejected') then
      perform public.request_event('late', v_new->>'late_status', v_new);
    end if;
    if (v_new->>'mode_status') = 'pending' and (v_old->>'mode_status') is distinct from 'pending' then
      perform public.request_event('work_mode', 'requested', v_new);
    elsif (v_old->>'mode_status') = 'pending' and (v_new->>'mode_status') in ('approved', 'rejected') then
      perform public.request_event('work_mode', v_new->>'mode_status', v_new);
    end if;
    return null;
  end if;
  if tg_op = 'INSERT' then
    if (v_new->>'status') = 'pending' then perform public.request_event(v_kind, 'requested', v_new); end if;
  elsif (v_old->>'status') = 'pending' and (v_new->>'status') is distinct from 'pending' then
    perform public.request_event(v_kind, v_new->>'status', v_new);
  end if;
  return null;
end $$;
revoke all on function public.request_watch() from public, anon, authenticated;

drop trigger if exists hrms_request_watch on public.leave_requests;
create constraint trigger hrms_request_watch after insert or update on public.leave_requests
  deferrable initially deferred for each row execute function public.request_watch('leave');
drop trigger if exists hrms_request_watch on public.attendance_regularizations;
create constraint trigger hrms_request_watch after insert or update on public.attendance_regularizations
  deferrable initially deferred for each row execute function public.request_watch('attendance_change');
drop trigger if exists hrms_request_watch on public.regularisations;
create constraint trigger hrms_request_watch after insert or update on public.regularisations
  deferrable initially deferred for each row execute function public.request_watch('regularisation');
drop trigger if exists hrms_request_watch on public.profile_change_requests;
create constraint trigger hrms_request_watch after insert or update on public.profile_change_requests
  deferrable initially deferred for each row execute function public.request_watch('profile_change');
drop trigger if exists hrms_request_watch on public.attendance;
create constraint trigger hrms_request_watch after insert or update of late_status, mode_status on public.attendance
  deferrable initially deferred for each row execute function public.request_watch('attendance');

-- ---------------------------------------------------------------- 3. missed punch-out
-- Run every half hour by the "Missed punch-out alerts" GitHub workflow (service key only).
-- Looks back three days, so a missed run is caught up.
create or replace function public.notify_missed_punchouts() returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; v_day text; v_in text;
begin
  for r in
    select a.id, a.employee_id, a.work_date, a.in_time, e.full_name
      from public.attendance a
      join public.employees e on e.id = a.employee_id
      join public.companies c on c.id = a.company_id
      join public.settings s on s.company_id = a.company_id
     where a.in_time is not null and a.out_time is null and a.override_status is null
       and a.missed_out_alerted_at is null
       and a.work_date >= public.today_ist() - 3
       and now() > ((a.work_date + coalesce(s.office_end, '19:00')) at time zone 'Asia/Kolkata') + interval '1 hour'
       and e.active and c.status = 'active'
       and not exists (select 1 from public.attendance_regularizations q
                        where q.employee_id = a.employee_id and q.work_date = a.work_date and q.status = 'pending')
     for update of a skip locked
  loop
    v_day := to_char(r.work_date, 'Dy DD Mon');
    v_in := lower(to_char(r.in_time at time zone 'Asia/Kolkata', 'HH12:MI am'));
    perform public.alert_people(array[r.employee_id], 'You missed your punch-out',
      v_day || ': punched in at ' || v_in || ' but no punch-out. If you left, ask for a missed punch-out correction under My attendance.');
    perform public.alert_people(public.alert_desk(r.employee_id), 'Missed punch-out: ' || r.full_name,
      v_day || ': punched in at ' || v_in || ', no punch-out yet.', r.employee_id);
    update public.attendance set missed_out_alerted_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.notify_missed_punchouts() from public, anon, authenticated;
grant execute on function public.notify_missed_punchouts() to service_role;

-- ---------------------------------------------------------------- 3b. missed punch-in
-- Always on: no company can switch it off. On a working day, 1 hour after office
-- start, anyone with no punch-in is alerted, and so are HR, the admin and their
-- manager. Not alerted: week offs (including Saturdays the Saturday rule makes off),
-- holidays, anyone on leave that day (approved or still waiting), anyone who already
-- asked for an attendance fix for the day, days HR has already marked, and staff who
-- had not started yet. Each person is alerted once a day.
create table if not exists public.missed_punchin_alerts (
  employee_id uuid not null references public.employees(id) on delete cascade,
  work_date   date not null,
  company_id  uuid,
  created_at  timestamptz not null default now(),
  primary key (employee_id, work_date)
);
-- Only the check itself writes here; nobody reads it from the app.
alter table public.missed_punchin_alerts enable row level security;
revoke all on public.missed_punchin_alerts from anon, authenticated;

-- p_at is the time to check as of; it is always "now", except in the tests.
create or replace function public.notify_missed_punchins(p_at timestamptz default now()) returns integer
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; v_today date := (p_at at time zone 'Asia/Kolkata')::date;
begin
  for r in
    select e.id, e.full_name, e.company_id, s.office_start
      from public.employees e
      join public.companies c on c.id = e.company_id
      join public.settings s on s.company_id = e.company_id
     where e.active and c.status = 'active' and coalesce(c.subscription_status, 'active') <> 'expired'
       -- 1 hour after office start, still the same day
       and p_at > ((v_today + coalesce(s.office_start, '10:00')) at time zone 'Asia/Kolkata') + interval '1 hour'
       -- a working day: not a week off, not a holiday
       and coalesce(public.saturday_kind(v_today, s) <> 'off',
                    not (extract(dow from v_today)::int = any (coalesce(s.week_offs, array[0]))))
       and not exists (select 1 from public.holidays h where h.company_id = e.company_id and h.date = v_today)
       -- had started by today
       and (e.joining_date is null or e.joining_date <= v_today)
       and (e.created_at at time zone 'Asia/Kolkata')::date <= v_today
       and (s.go_live_date is null or s.go_live_date <= v_today)
       -- no punch-in, and HR hasn't marked the day
       and not exists (select 1 from public.attendance a where a.employee_id = e.id and a.work_date = v_today
                         and (a.in_time is not null or a.override_status is not null))
       -- not on leave (approved or waiting), no fix request for the day
       and not exists (select 1 from public.leave_requests l where l.employee_id = e.id
                         and l.status in ('approved', 'pending') and v_today between l.from_date and l.to_date)
       and not exists (select 1 from public.attendance_regularizations q where q.employee_id = e.id
                         and q.work_date = v_today and q.status in ('pending', 'decided'))
       and not exists (select 1 from public.missed_punchin_alerts m where m.employee_id = e.id and m.work_date = v_today)
  loop
    insert into public.missed_punchin_alerts (employee_id, work_date, company_id) values (r.id, v_today, r.company_id)
      on conflict do nothing;
    if not found then continue; end if;   -- another run got there first
    perform public.alert_people(array[r.id], 'You haven’t punched in today',
      to_char(v_today, 'Dy DD Mon') || ': no punch-in yet. Punch in now, or apply for leave or an attendance correction if you’re not working today.');
    perform public.alert_people(public.alert_desk(r.id), 'No punch-in yet: ' || r.full_name,
      to_char(v_today, 'Dy DD Mon') || ': office started at ' || lower(to_char(coalesce(r.office_start, '10:00'), 'HH12:MI am'))
      || ', no punch-in and no leave.', r.id);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.notify_missed_punchins(timestamptz) from public, anon, authenticated;
grant execute on function public.notify_missed_punchins(timestamptz) to service_role;

-- ---------------------------------------------------------------- 4. main company flag
create or replace function public.my_access() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'is_platform_admin', public.is_platform_admin(),
    'company', (select json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'status', c.status,
                       'plan', coalesce(p.name, c.plan), 'features', public.company_features(c.id),
                       'max_employees', public.company_staff_limit(c.id),
                       'is_default', c.is_default)
                  from public.companies c left join public.packages p on p.id = c.package_id
                 where c.id = public.current_company_id()))
$$;
