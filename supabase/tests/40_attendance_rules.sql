-- Tests for the 12 Dec changes: punch modes and network/GPS rules, Saturday rules,
-- requests with the Present / Half day / Absent decision, managers, KYC, audit log,
-- billing and the read-only lock when a subscription runs out.
-- Run by scripts/test-sql.sh after schema + all migrations. Stops at the first failure.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
-- Act as a signed-in person (as the app does: role authenticated, row rules apply),
-- or with null as the database owner (no row rules), for setting up test data.
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('role', 'none', false);
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  select set_config('role', case when p is null then 'none' else 'authenticated' end, false) $$;
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
-- Runs a statement that must fail with a message containing `expect`.
create or replace function pg_temp.fails(sql text, expect text, msg text) returns void language plpgsql as $$
begin
  begin execute sql; exception when others then
    if sqlerrm not ilike '%' || expect || '%' then raise exception 'FAIL: % (got: %)', msg, sqlerrm; end if;
    raise notice 'ok: %', msg; return;
  end;
  raise exception 'FAIL: % (it was allowed)', msg;
end $$;
-- The internet address the "request" comes from.
create or replace function pg_temp.from_ip(ip text) returns void language sql as $$
  select set_config('request.headers', json_build_object('x-forwarded-for', ip || ', 10.255.0.1')::text, false) $$;

-- ---------------------------------------------------------------- a test company, Zeta (Mumbai office)
create or replace function public.today_ist() returns date language sql stable as $$ select date '2026-12-14' $$;
insert into companies (id, name, code, package_id) values ('22222222-0000-0000-0000-000000000001', 'Zeta Works', 'zeta', (select id from packages order by sort_order limit 1));
insert into settings (company_id, company_name, app_name, office_start, allowed_office_ips)
values ('22222222-0000-0000-0000-000000000001', 'Zeta Works', 'Zeta HR', '23:59:59', '{10.0.0.0/8}');
insert into office_locations (company_id, name, lat, lng, radius_m) values ('22222222-0000-0000-0000-000000000001', 'Zeta HQ', 19.0760, 72.8777, 150);
insert into work_modes (company_id, name, needs_approval, kind) values
  ('22222222-0000-0000-0000-000000000001', 'Work from home', true, 'wfh'),
  ('22222222-0000-0000-0000-000000000001', 'Client visit', true, 'client_visit');
insert into employees (id, company_id, emp_code, full_name, email, joining_date, role, monthly_salary) values
  ('22222222-0000-0000-0000-0000000000e1', '22222222-0000-0000-0000-000000000001', 'Z001', 'Zara HR',     'zara@zeta.test', '2026-01-01', 'hr', 90000),
  ('22222222-0000-0000-0000-0000000000e3', '22222222-0000-0000-0000-000000000001', 'Z003', 'Mira Manager','mira@zeta.test', '2026-01-01', 'manager', 80000);
insert into employees (id, company_id, emp_code, full_name, email, joining_date, role, monthly_salary, reports_to) values
  ('22222222-0000-0000-0000-0000000000e2', '22222222-0000-0000-0000-000000000001', 'Z002', 'Zubin Staff', 'zubin@zeta.test', '2026-01-01', 'employee', 40000, '22222222-0000-0000-0000-0000000000e3'),
  ('22222222-0000-0000-0000-0000000000e4', '22222222-0000-0000-0000-000000000001', 'Z004', 'Zoya Staff',  'zoya@zeta.test',  '2026-01-01', 'employee', 42000, null);
insert into auth.users (id, email) values ('22222222-0000-0000-0000-0000000000a1', 'zara@zeta.test'), ('22222222-0000-0000-0000-0000000000a2', 'zubin@zeta.test'),
  ('22222222-0000-0000-0000-0000000000a3', 'mira@zeta.test'), ('22222222-0000-0000-0000-0000000000a4', 'zoya@zeta.test');
-- The SaaS owner.
insert into platform_admins (email) values ('owner@saas.test') on conflict do nothing;
insert into auth.users (id, email) select '22222222-0000-0000-0000-0000000000f1', 'owner@saas.test' where not exists (select 1 from auth.users where email = 'owner@saas.test');
select set_config('test.default_co', (select id::text from companies where is_default), false) \g /dev/null
select set_config('test.owner', (select id::text from auth.users where email = 'owner@saas.test'), false) \g /dev/null
select pg_temp.ok((select count(*) from employees where company_id = '22222222-0000-0000-0000-000000000001' and user_id is not null) = 4, 'Zeta logins linked');

-- ---------------------------------------------------------------- office network helper
select pg_temp.ok(ip_in_office('8.8.8.8', '{}'), 'no office list = every address is fine');
select pg_temp.ok(ip_in_office('10.4.5.6', '{10.0.0.0/8}'), 'address inside the office range');
select pg_temp.ok(not ip_in_office('8.8.8.8', '{10.0.0.0/8, 192.168.1.0/24}'), 'address outside the office range');
select pg_temp.ok(not ip_in_office(null, '{10.0.0.0/8}'), 'unknown address counts as outside');
select pg_temp.from_ip('10.1.2.3');
select pg_temp.ok(request_ip() = '10.1.2.3'::inet, 'request_ip reads the forwarded address');

-- ---------------------------------------------------------------- office punches
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a2');   -- Zubin
select pg_temp.from_ip('49.36.1.1');                              -- mobile data, outside the office network
select pg_temp.fails($$select punch(19.2000, 72.9700, 20)$$, 'Move within', 'office punch far from the office is blocked');
select pg_temp.fails($$select punch(19.0760, 72.8777, 0)$$, 'GPS_UNRELIABLE', 'office punch with accuracy 0 is blocked');
select pg_temp.ok((punch(19.0761, 72.8778, 15) ->> 'ip_mismatch')::boolean, 'office punch on mobile data is allowed but flagged');
select pg_temp.ok((select work_mode = 'office' and ip_mismatch and in_ip = '49.36.1.1' from attendance
                    where employee_id = '22222222-0000-0000-0000-0000000000e2' and work_date = '2026-12-14'), 'office punch records mode, flag and address');

-- ---------------------------------------------------------------- WFH / client visit skip GPS and network checks
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a4');   -- Zoya, at home in Pune
select pg_temp.fails(format('select punch(18.52, 73.85, 0, null, %s, null)', (select id from work_modes where kind = 'wfh' and company_id = '22222222-0000-0000-0000-000000000001')),
  'short note', 'WFH punch needs a note');
select pg_temp.ok(not (punch(18.52, 73.85, 0, null, (select id from work_modes where kind = 'wfh' and company_id = '22222222-0000-0000-0000-000000000001'), 'Report writing') ->> 'ip_mismatch')::boolean,
  'WFH punch far away, on another network, accuracy 0: allowed and not flagged');
select pg_temp.ok((select work_mode = 'wfh' and mode_status = 'pending' and in_lat = 18.52 and in_lng = 73.85 from attendance
                    where employee_id = '22222222-0000-0000-0000-0000000000e4' and work_date = '2026-12-14'), 'WFH day records GPS for audit and waits for a decision');

-- ---------------------------------------------------------------- Saturday rules (Dec 2026: Sat 5, 12 = 2nd, 19, 26 = 4th)
select pg_temp.as_user(null);
select set_config('test.zoya_day', id::text, false) from attendance where employee_id = '22222222-0000-0000-0000-0000000000e4' and work_date = '2026-12-14' \g /dev/null
select pg_temp.ok(day_weight('2026-12-12', '22222222-0000-0000-0000-000000000001') = 1, 'no Saturday rule: old behaviour (full day)');
update settings set saturday_rule = 'off' where company_id = '22222222-0000-0000-0000-000000000001';
select pg_temp.ok(day_weight('2026-12-05', '22222222-0000-0000-0000-000000000001') = 0, 'Saturday off');
update settings set saturday_rule = 'half_day_working' where company_id = '22222222-0000-0000-0000-000000000001';
select pg_temp.ok(day_weight('2026-12-05', '22222222-0000-0000-0000-000000000001') = 0.5, 'Saturday half day');
update settings set saturday_rule = 'alternate_2_4_off' where company_id = '22222222-0000-0000-0000-000000000001';
select pg_temp.ok(day_weight('2026-12-12', '22222222-0000-0000-0000-000000000001') = 0
              and day_weight('2026-12-26', '22222222-0000-0000-0000-000000000001') = 0
              and day_weight('2026-12-19', '22222222-0000-0000-0000-000000000001') = 1, '2nd and 4th Saturdays off, others full');
update settings set saturday_rule = 'full_working' where company_id = '22222222-0000-0000-0000-000000000001';
select pg_temp.ok(day_weight('2026-12-12', '22222222-0000-0000-0000-000000000001') = 1
              and day_weight('2026-12-13', '22222222-0000-0000-0000-000000000001') = 0, 'all Saturdays working, Sunday still off');

-- ---------------------------------------------------------------- requests and the 3-option decision
-- Zubin forgot to punch out on Friday 11 Dec.
insert into attendance (employee_id, work_date, in_time) values ('22222222-0000-0000-0000-0000000000e2', '2026-12-11', '2026-12-11 09:30+05:30');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a2');
select pg_temp.fails($$select request_attendance_change('missed_punch', '2026-12-11', 'x')$$, 'reason', 'request needs a reason');
select pg_temp.ok((request_attendance_change('missed_punch', '2026-12-11', 'Forgot to punch out', null, '18:30')).status = 'pending', 'missed punch-out request saved');
select pg_temp.ok((request_attendance_change('late_arrival', '2026-12-10', 'Train delay')).status = 'pending', 'late arrival request saved');
select pg_temp.fails($$select request_attendance_change('late_arrival', '2026-12-10', 'Again')$$, 'already have a request', 'one waiting request per day');
select pg_temp.fails($$select decide_attendance_change((select id from attendance_regularizations where work_date = '2026-12-11'), 'present')$$,
  'manager', 'an employee cannot decide their own request');

-- Manager decides for a direct report.
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a3');   -- Mira
select pg_temp.ok((select count(*) from attendance_regularizations where employee_id = '22222222-0000-0000-0000-0000000000e2') = 2, 'manager sees her report''s requests');
select pg_temp.ok((decide_attendance_change((select id from attendance_regularizations where work_date = '2026-12-11'), 'half_day', 'Left early')).decided_status = 'half_day', 'manager decides Half day');
select pg_temp.ok((select override_status = 'half_day' and out_time is not null from attendance
                    where employee_id = '22222222-0000-0000-0000-0000000000e2' and work_date = '2026-12-11'), 'Half day overrides the day and fills the punch-out');
select pg_temp.ok((decide_attendance_change((select id from attendance_regularizations where work_date = '2026-12-10'), 'absent')).decided_status = 'absent', 'manager decides Absent');
select pg_temp.ok((select override_status from attendance where employee_id = '22222222-0000-0000-0000-0000000000e2' and work_date = '2026-12-10') = 'absent', 'Absent overrides the day');
select pg_temp.ok((decide_day((select id from attendance where employee_id = '22222222-0000-0000-0000-0000000000e2' and work_date = '2026-12-14'), 'present')).override_status = 'present',
  'manager clears the office-network flag with Present');

-- Manager isolation: not her report, and no salary or KYC.
select pg_temp.fails($$select decide_day(current_setting('test.zoya_day')::bigint, 'present')$$,
  'manager', 'manager cannot decide for someone who is not her report');
select pg_temp.ok((select count(*) from attendance_regularizations where employee_id = '22222222-0000-0000-0000-0000000000e4') = 0, 'manager does not see other people''s requests');
select pg_temp.as_user(null);
insert into salary_adjustments (employee_id, month, travel_expense) values ('22222222-0000-0000-0000-0000000000e2', '2026-11-01', 1500);
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a3');
select pg_temp.ok((select count(*) from salary_adjustments where employee_id = '22222222-0000-0000-0000-0000000000e2') = 0, 'manager cannot see her report''s salary adjustments');
select pg_temp.ok((select count(*) from payslips where employee_id = '22222222-0000-0000-0000-0000000000e2') = 0, 'manager cannot see her report''s payslips');
select pg_temp.ok((select count(*) from employees where id = '22222222-0000-0000-0000-0000000000e2') = 0, 'manager cannot read her report''s salary or KYC');
with u as (update employees set monthly_salary = 1 where id = '22222222-0000-0000-0000-0000000000e2' returning 1)
select pg_temp.ok(count(*) = 0, 'manager cannot change her report''s salary') from u;

-- HR decides Zoya's WFH day.
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a1');   -- Zara HR
select pg_temp.ok((decide_day((select id from attendance where employee_id = '22222222-0000-0000-0000-0000000000e4' and work_date = '2026-12-14'), 'present', 'Fine')).mode_status = 'approved',
  'HR decides the WFH day as Present');

-- ---------------------------------------------------------------- KYC
update employees set ifsc = 'hdfc0001234', aadhaar = '123412349876', uan = '100200300400' where id = '22222222-0000-0000-0000-0000000000e2';
-- (Since 19 Dec the numbers are stored encrypted; employee_kyc() reads them back.)
select pg_temp.ok((select public.employee_kyc(id) ->> 'ifsc' = 'HDFC0001234' and aadhaar_last4 = '9876' from employees where id = '22222222-0000-0000-0000-0000000000e2'), 'HR saves KYC; IFSC upper-cased, Aadhaar last 4 filled');
select pg_temp.fails($$update employees set ifsc = 'HDFC1234' where id = '22222222-0000-0000-0000-0000000000e2'$$, 'IFSC must look like', 'bad IFSC is refused');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a2');
select pg_temp.ok(public.employee_kyc('22222222-0000-0000-0000-0000000000e2') ->> 'ifsc' = 'HDFC0001234', 'employee sees their own KYC');

-- ---------------------------------------------------------------- audit log
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a1');
update employees set monthly_salary = 45000 where id = '22222222-0000-0000-0000-0000000000e2';
select pg_temp.ok((select count(*) from audit_logs where action = 'salary.change' and target_id = '22222222-0000-0000-0000-0000000000e2'
                    and (new_val ->> 'monthly_salary')::numeric = 45000 and (old_val ->> 'monthly_salary')::numeric = 40000) = 1, 'salary change is logged with before and after');
select pg_temp.ok((select count(*) from audit_logs where action = 'attendance.decision') >= 3, 'attendance decisions are logged');
select pg_temp.ok((select count(*) from audit_logs where action = 'request.decision') = 2, 'request decisions are logged');
select pg_temp.ok((select count(*) from audit_logs where action = 'salary.adjustment') = 1, 'salary adjustment is logged');
select pg_temp.ok((select bool_and(company_id = '22222222-0000-0000-0000-000000000001') from audit_logs), 'HR sees only her company''s log');
select pg_temp.fails($$delete from audit_logs$$, 'permission denied', 'nobody can delete the log');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a2');
select pg_temp.ok((select count(*) from audit_logs) = 0, 'an employee sees no log');

-- ---------------------------------------------------------------- billing
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a1');
select pg_temp.fails($$select mark_paid('22222222-0000-0000-0000-000000000001', 1000, 1, 'UPI1234')$$, 'SaaS owner', 'HR cannot mark their own company paid');
select pg_temp.fails($$select update_billing_profile('Zeta Works Pvt Ltd', '27', '29ABCDE1234F1Z5')$$, 'does not match', 'GSTIN must match the state');
select pg_temp.ok((update_billing_profile('Zeta Works Pvt Ltd', '27', '27abcde1234f1z5')).gstin = '27ABCDE1234F1Z5', 'HR saves the GST profile');
select pg_temp.as_user(current_setting('test.owner')::uuid);   -- SaaS owner
select pg_temp.ok((select cgst = 900 and sgst = 900 and igst = 0 and total = 11800 and sac_code = '998315' and invoice_no like 'INV/2026-27/%'
                     from mark_paid('22222222-0000-0000-0000-000000000001', 10000, 12, 'UTR998877')), 'same state (27): 9% CGST + 9% SGST');
select pg_temp.ok((select subscription_status = 'active' and renewal_date > '2027-12-01' and not locked from list_billing() where id = '22222222-0000-0000-0000-000000000001'), 'payment moves the renewal date a year on');
select update_billing_profile('Default Co Pvt Ltd', '29', null, current_setting('test.default_co')::uuid) \g /dev/null
select pg_temp.ok((select cgst = 0 and igst = 180 and total = 1180 from mark_paid(current_setting('test.default_co')::uuid, 1000, 1, 'NEFT55555')), 'other state: 18% IGST');
select pg_temp.ok((select count(*) from audit_logs where action = 'billing.invoice') = 2, 'invoices are logged');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a1');
select pg_temp.ok((select count(*) from saas_invoices) = 1, 'HR sees only her company''s invoices');

-- ---------------------------------------------------------------- read-only lock
select pg_temp.as_user(null);
update companies set subscription_status = 'expired' where id = '22222222-0000-0000-0000-000000000001';
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a4');
select pg_temp.fails($$select request_attendance_change('wfh', '2026-12-15', 'Plumber visit')$$, 'SUBSCRIPTION_EXPIRED', 'expired company: employee cannot add a request');
select pg_temp.fails($$select punch(19.0761, 72.8778, 15)$$, 'SUBSCRIPTION_EXPIRED', 'expired company: punch is blocked');
select pg_temp.ok((select count(*) from attendance where employee_id = '22222222-0000-0000-0000-0000000000e4') = 1, 'expired company: still can read');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a1');
select pg_temp.fails($$update employees set monthly_salary = 1 where id = '22222222-0000-0000-0000-0000000000e2'$$, 'SUBSCRIPTION_EXPIRED', 'expired company: HR cannot change salary');
select pg_temp.ok((select gstin from update_billing_profile('Zeta Works Pvt Ltd', '27', '27ABCDE1234F1Z5')) is not null, 'expired company: HR can still fix the GST profile');
select pg_temp.as_user(null);
update companies set subscription_status = 'trialing', trial_ends_at = now() - interval '1 day' where id = '22222222-0000-0000-0000-000000000001';
select pg_temp.ok(company_locked('22222222-0000-0000-0000-000000000001'), 'trial that ended counts as expired');
select pg_temp.as_user(current_setting('test.owner')::uuid);
select pg_temp.ok((extend_trial('22222222-0000-0000-0000-000000000001', 7)).trial_ends_at > now() + interval '6 days', 'owner extends the trial');
select pg_temp.as_user('22222222-0000-0000-0000-0000000000a4');
select pg_temp.ok((request_attendance_change('wfh', '2026-12-15', 'Plumber visit')).status = 'pending', 'after the extension the company can write again');
select pg_temp.as_user(null);
select pg_temp.ok((select subscription_status from companies where is_default) = 'active' and not company_locked((select id from companies where is_default)),
  'existing companies stay active and unlocked');

-- ---------------------------------------------------------------- sign-in page: company from email
select pg_temp.ok(company_for_email('ZUBIN@zeta.test')::jsonb ->> 'code' = 'zeta', 'email finds its company');
select pg_temp.ok(company_for_email('nobody@zeta.test')::jsonb ->> 'code' is null, 'unknown email gets the product branding');

\echo 'Attendance, manager, KYC, audit and billing tests passed'
