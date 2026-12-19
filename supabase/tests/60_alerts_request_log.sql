-- Tests for request alerts, the request log and missed punch-out alerts (12 Dec 2026).
-- Each statement is its own step (like one tap in the app), because the alerts are
-- written at the end of each step. Run after schema + all migrations.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('role', 'none', false);
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  select set_config('role', case when p is null then 'none' else 'authenticated' end, false) $$;
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
-- How many alerts a person has whose title contains `t`.
create or replace function pg_temp.alerts(p uuid, t text) returns int language sql as $$
  select count(*)::int from public.notifications where employee_id = p and title ilike '%' || t || '%' $$;

-- ---------------------------------------------------------------- test company Eta: HR, a manager, a staff member
select pg_temp.as_user(null);
insert into companies (id, name, code, package_id) values ('33333333-0000-0000-0000-000000000001', 'Eta Works', 'eta', (select id from packages order by sort_order limit 1));
insert into settings (company_id, company_name, app_name, office_end) values ('33333333-0000-0000-0000-000000000001', 'Eta Works', 'Eta HR', '18:00');
insert into employees (id, company_id, emp_code, full_name, email, joining_date, role, monthly_salary) values
  ('33333333-0000-0000-0000-0000000000e1', '33333333-0000-0000-0000-000000000001', 'E001', 'Esha HR',      'esha@eta.test', '2026-01-01', 'hr', 90000),
  ('33333333-0000-0000-0000-0000000000e3', '33333333-0000-0000-0000-000000000001', 'E003', 'Eli Manager',  'eli@eta.test',  '2026-01-01', 'manager', 80000);
insert into employees (id, company_id, emp_code, full_name, email, joining_date, role, monthly_salary, reports_to) values
  ('33333333-0000-0000-0000-0000000000e2', '33333333-0000-0000-0000-000000000001', 'E002', 'Ezra Staff',   'ezra@eta.test', '2026-01-01', 'employee', 40000, '33333333-0000-0000-0000-0000000000e3');
insert into auth.users (id, email) values ('33333333-0000-0000-0000-0000000000a1', 'esha@eta.test'), ('33333333-0000-0000-0000-0000000000a2', 'ezra@eta.test'),
  ('33333333-0000-0000-0000-0000000000a3', 'eli@eta.test');

-- ---------------------------------------------------------------- a leave request
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select apply_leave('2026-12-16', '2026-12-16', false, false, 'Family function') \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from request_log where employee_id = '33333333-0000-0000-0000-0000000000e2' and kind = 'leave' and event = 'requested') = 1, 'leave request is in the log');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e1', 'New request from Ezra') = 1, 'HR is alerted about the new request');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'New request from Ezra') = 1, 'the manager is alerted too');
select pg_temp.ok((select count(*) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2') = 0, 'the person asking gets no alert for their own request');
select pg_temp.ok((select body from notifications where employee_id = '33333333-0000-0000-0000-0000000000e1' order by id desc limit 1) like 'Leave · 16 Dec 2026 · 1 day · unpaid%', 'the alert says what was asked');

-- The manager approves it.
select set_config('test.leave', (select id::text from leave_requests where employee_id = '33333333-0000-0000-0000-0000000000e2' and status = 'pending' limit 1), false) \g /dev/null
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a3');
select decide_leave(current_setting('test.leave')::bigint, true) \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'Your request was approved') = 1, 'the employee is told it was approved');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e1', 'request was approved') = 1, 'HR is told it was approved');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'request was approved') = 0, 'the manager who approved it gets no alert about their own action');
select pg_temp.ok((select actor_id from request_log where kind = 'leave' and event = 'approved' and employee_id = '33333333-0000-0000-0000-0000000000e2') = '33333333-0000-0000-0000-0000000000e3', 'the log shows who approved it');

-- A cancelled request.
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select apply_leave('2026-12-18', '2026-12-18', false, false, 'Changed plans') \g /dev/null
select cancel_leave((select id from leave_requests where employee_id = '33333333-0000-0000-0000-0000000000e2' and status = 'pending' limit 1)) \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e1', 'cancelled a request') = 1, 'HR is told when a request is cancelled');
select pg_temp.ok((select count(*) from request_log where kind = 'leave' and event = 'cancelled' and employee_id = '33333333-0000-0000-0000-0000000000e2') = 1, 'the cancel is in the log');

-- ---------------------------------------------------------------- one alert per step for the employee
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select request_profile_change('{"mobile": "9876500000"}', null) \g /dev/null
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select decide_profile_change((select id from profile_change_requests where employee_id = '33333333-0000-0000-0000-0000000000e2' and status = 'pending'), true, null) \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2' and title ilike '%profile%') = 1
               and (select count(*) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2' and body like 'Profile change%') = 0,
               'profile change: the employee gets the usual alert, not a second one');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'request was approved') = 1, 'profile change: the manager is told');

select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select request_attendance_change('wfh', '2026-12-15', 'Plumber visit at home') \g /dev/null
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select decide_attendance_change((select id from attendance_regularizations where employee_id = '33333333-0000-0000-0000-0000000000e2' and status = 'pending'), 'present', null) \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'Attendance decided') = 1
               and pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'Your request was decided') = 0,
               'attendance request: the employee gets one alert for the decision');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'decided: Present') = 1, 'attendance request: the manager is told the decision');
select pg_temp.ok((select count(*) from request_log where kind = 'attendance_change' and employee_id = '33333333-0000-0000-0000-0000000000e2') = 2, 'attendance request: raised and decided are both in the log');

-- ---------------------------------------------------------------- who can read the log
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select pg_temp.ok((select count(*) from request_log) = 0, 'staff cannot read the log');
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a3');
select pg_temp.ok((select count(*) from request_log) = 0, 'a manager cannot read the log');
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select pg_temp.ok((select count(*) from request_log) >= 6 and (select count(*) from request_log where company_id <> '33333333-0000-0000-0000-000000000001') = 0, 'HR reads only their own company''s log');
select pg_temp.ok((my_access()::jsonb -> 'company') ? 'is_default', 'my_access says whether this is the main company');
select pg_temp.as_user(null);

-- ---------------------------------------------------------------- missed punch-out
insert into attendance (employee_id, work_date, in_time) values ('33333333-0000-0000-0000-0000000000e2', '2026-12-11', '2026-12-11 09:40+05:30');
select pg_temp.ok(notify_missed_punchouts() >= 1, 'the missed punch-out check finds the day');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'You missed your punch-out') = 1, 'the employee is told they missed the punch-out');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e1', 'Missed punch-out: Ezra') = 1, 'HR is told');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'Missed punch-out: Ezra') = 1, 'the manager is told');
select notify_missed_punchouts() \g /dev/null
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'You missed your punch-out') = 1, 'each day is alerted only once');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.notify_missed_punchouts()', 'execute')
               and not has_function_privilege('anon', 'public.notify_missed_punchouts()', 'execute'), 'only the scheduled job can run the check');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.alert_people(uuid[], text, text, uuid)', 'execute'), 'nobody can send alerts directly');

-- ---------------------------------------------------------------- missed punch-in (always on)
-- Mon 14 Dec 2026, office starts at 10:00 (the default). HR and the manager punched in; Ezra didn't.
-- The check skips days before the go-live date and people added after the day, so date both before it (the test may run later).
update employees set created_at = '2026-12-01' where company_id = '33333333-0000-0000-0000-000000000001';
update settings set go_live_date = '2026-12-01' where company_id = '33333333-0000-0000-0000-000000000001';
insert into attendance (employee_id, work_date, in_time) values
  ('33333333-0000-0000-0000-0000000000e1', '2026-12-14', '2026-12-14 09:55+05:30'), ('33333333-0000-0000-0000-0000000000e3', '2026-12-14', '2026-12-14 09:58+05:30'),
  ('33333333-0000-0000-0000-0000000000e1', '2026-12-17', '2026-12-17 09:55+05:30'), ('33333333-0000-0000-0000-0000000000e3', '2026-12-17', '2026-12-17 09:58+05:30');
select pg_temp.ok(notify_missed_punchins('2026-12-14 10:45+05:30') = 0, 'no punch-in alert before 1 hour after office start');
select notify_missed_punchins('2026-12-14 11:05+05:30') \g /dev/null
select pg_temp.ok((select count(*) from missed_punchin_alerts where company_id = '33333333-0000-0000-0000-000000000001' and work_date = '2026-12-14') = 1 and exists (select 1 from missed_punchin_alerts where employee_id = '33333333-0000-0000-0000-0000000000e2' and work_date = '2026-12-14'), 'only the person without a punch-in is found');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'You haven’t punched in today') = 1, 'the employee is told they haven''t punched in');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e1', 'No punch-in yet: Ezra') = 1, 'HR is told about the missing punch-in');
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e3', 'No punch-in yet: Ezra') = 1, 'the manager is told about the missing punch-in');
select notify_missed_punchins('2026-12-14 12:05+05:30') \g /dev/null
select pg_temp.ok(pg_temp.alerts('33333333-0000-0000-0000-0000000000e2', 'You haven’t punched in today') = 1, 'each person is alerted about a missing punch-in once a day');
insert into holidays (company_id, date, name) values ('33333333-0000-0000-0000-000000000001', '2026-12-15', 'Test holiday');
select notify_missed_punchins('2026-12-15 11:30+05:30') \g /dev/null
select pg_temp.ok((select count(*) from missed_punchin_alerts where company_id = '33333333-0000-0000-0000-000000000001' and work_date = '2026-12-15') = 0, 'no punch-in alerts on a holiday');
select notify_missed_punchins('2026-12-20 11:30+05:30') \g /dev/null
select pg_temp.ok((select count(*) from missed_punchin_alerts where company_id = '33333333-0000-0000-0000-000000000001' and work_date = '2026-12-20') = 0, 'no punch-in alerts on a week off (Sunday)');
insert into leave_requests (company_id, employee_id, from_date, to_date, days, paid, status) values ('33333333-0000-0000-0000-000000000001', '33333333-0000-0000-0000-0000000000e2', '2026-12-17', '2026-12-17', 1, true, 'approved');
select notify_missed_punchins('2026-12-17 11:30+05:30') \g /dev/null
select pg_temp.ok((select count(*) from missed_punchin_alerts where company_id = '33333333-0000-0000-0000-000000000001' and work_date = '2026-12-17') = 0, 'no punch-in alert for someone on leave');
select pg_temp.ok(not has_function_privilege('authenticated', 'public.notify_missed_punchins(timestamptz)', 'execute'), 'only the scheduled job can run the punch-in check');

-- ---------------------------------------------------------------- late arrival (a request inside the attendance row)
insert into attendance (employee_id, work_date, in_time, late_minutes, late_reason) values ('33333333-0000-0000-0000-0000000000e2', '2026-12-10', '2026-12-10 10:30+05:30', 60, 'Train delayed');
update attendance set late_status = 'pending' where employee_id = '33333333-0000-0000-0000-0000000000e2' and work_date = '2026-12-10';
select pg_temp.ok((select count(*) from request_log where kind = 'late' and event = 'requested' and employee_id = '33333333-0000-0000-0000-0000000000e2') = 1, 'a late arrival waiting for approval is in the log');
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select decide_late((select id from attendance where employee_id = '33333333-0000-0000-0000-0000000000e2' and work_date = '2026-12-10'), false) \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2' and title = 'Your request was rejected' and body like 'Late arrival · 10 Dec 2026%') = 1, 'the employee is told the late arrival was rejected');
