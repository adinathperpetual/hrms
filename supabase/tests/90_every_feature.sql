-- Every feature, as each kind of user, on a demo company.
--
-- What it does: makes a demo company with an owner, admin, HR, manager, staff, a Settings admin and a
-- hidden person, then goes through every action the app sends to the database (punch in and out,
-- late with a reason, each work mode, every kind of request and decision, leave, payroll, documents,
-- alerts, settings, the owner's screens and the scheduled jobs). It also checks who must NOT see what.
--
-- Runs in two places:
--   * npm run test:sql (throw-away local database), where it stops with an error if anything fails;
--   * the live database, wrapped in begin ... rollback, so nothing is kept (see README in this folder).
--     There the last select lists every check and its result.
--
-- Each check runs on its own, so one failure doesn't hide the rest.

-- Request alerts and the request log are written by triggers that wait until the save is final.
-- Inside one transaction (the live run) that never happens, so make them run straight away.
set constraints all immediate;

create temp table if not exists t_res (n serial, who text, label text, outcome text, detail text);
create temp table if not exists t_var (k text primary key, v text);
truncate t_res; truncate t_var;

-- {{name}} in a check is replaced by the saved value before it runs.
create or replace function pg_temp.fill(q text) returns text language plpgsql as $$
declare r record;
begin
  for r in select k, v from t_var loop q := replace(q, '{{' || r.k || '}}', coalesce(r.v, 'null')); end loop;
  return q;
end $$;

-- Run one check as a person ('db' = the database itself, 'anon' = signed out, otherwise a key in t_var
-- holding that person's login id). The query returns one value: false = fail, anything else = pass.
-- expect 'blocked' passes when the action is refused or the check returns true (signed-out reads).
-- expect 'error:<words>' means the action must be refused with those words in the message.
-- save_as keeps the returned value for later checks.
create or replace function pg_temp.t(who text, label text, q text, expect text default 'ok', save_as text default null)
returns void language plpgsql as $$
declare res text; sql text := pg_temp.fill(q); uid text;
begin
  if who not in ('db', 'anon', 'support') then select v into uid from t_var where k = who; end if;
  begin
    if who = 'support' then
      -- the demo SQL support login (a database login, not an app login)
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
      execute 'set local role sql_demosupport';
    elsif who = 'anon' then
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
      execute 'set local role anon';
    elsif who <> 'db' then
      perform set_config('request.jwt.claim.sub', uid, true);
      perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
      execute 'set local role authenticated';
    end if;
    execute sql into res;
    execute 'reset role';
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if expect like 'error%' then
      insert into t_res (who, label, outcome, detail) values (who, label, 'FAIL', 'should have been refused but went through');
    elsif res in ('false', 'f') then
      insert into t_res (who, label, outcome, detail) values (who, label, 'FAIL', 'check returned false');
    else
      insert into t_res (who, label, outcome, detail) values (who, label, 'ok', left(res, 120));
      if save_as is not null then insert into t_var values (save_as, res) on conflict (k) do update set v = excluded.v; end if;
    end if;
  exception when others then
    -- the role and settings are undone with the failed step
    if expect = 'blocked' then
      insert into t_res (who, label, outcome, detail) values (who, label, 'ok', 'refused: ' || left(sqlerrm, 100));
    elsif expect like 'error%' and (expect = 'error' or position(lower(substr(expect, 7)) in lower(sqlerrm)) > 0) then
      insert into t_res (who, label, outcome, detail) values (who, label, 'ok', 'refused: ' || left(sqlerrm, 100));
    else
      insert into t_res (who, label, outcome, detail) values (who, label, 'FAIL', left(sqlerrm, 300));
    end if;
  end;
end $$;

-- Times in India, so the late / on-time checks work whenever the test runs.
insert into t_var values
  ('now_ist', to_char(now() at time zone 'Asia/Kolkata', 'HH24:MI')),
  ('early_start', to_char((now() at time zone 'Asia/Kolkata') + interval '90 minutes', 'HH24:MI')),
  ('late_start', to_char((now() at time zone 'Asia/Kolkata') - interval '150 minutes', 'HH24:MI')),
  ('in_3h_ago', to_char((now() at time zone 'Asia/Kolkata') - interval '3 hours', 'HH24:MI:SS')),
  ('out_1h_ago', to_char((now() at time zone 'Asia/Kolkata') - interval '1 hour', 'HH24:MI')),
  ('today', public.today_ist()::text),
  ('yesterday', (public.today_ist() - 1)::text),
  ('in_7', (public.today_ist() + 7)::text), ('in_8', (public.today_ist() + 8)::text),
  ('in_10', (public.today_ist() + 10)::text), ('in_12', (public.today_ist() + 12)::text),
  ('in_20', (public.today_ist() + 20)::text),
  ('month', to_char(public.today_ist(), 'YYYY-MM') || '-01');
-- Late / on-time checks need 3 to 22 o'clock India time (the office start is moved around "now").
insert into t_var values ('clock_ok', (extract(hour from now() at time zone 'Asia/Kolkata') between 3 and 21)::text);

-- ============================================================== set-up: owner and demo company
select pg_temp.t('db', 'owner listed as HRMS owner', $q$ with x as (insert into public.platform_admins (email) values ('owner@demo-hrms.test') on conflict do nothing returning 1) select count(*)::text from x $q$);
select pg_temp.t('db', 'owner login made', $q$
  with x as (insert into auth.users (id, email) values ('d0000000-0000-4000-8000-000000000001', 'owner@demo-hrms.test') returning id) select id::text from x $q$, 'ok', 'owner');

select pg_temp.t('owner', 'owner: add a package', $q$
  select (public.save_package(null, 'Demo test package', 'test', 0, 'INR', 'flat', 'monthly', 100, '{}'::jsonb, true, 99)).id::text $q$, 'ok', 'pkg');
select pg_temp.t('owner', 'owner: add a demo company', $q$
  select (public.create_company('Demo Test Company', 'demo-test-co', 'Dee Admin', 'admin@demo-hrms.test', 'D001', '{{pkg}}'::uuid, '{}'::jsonb, 100) -> 'company' ->> 'id') $q$, 'ok', 'co');
select pg_temp.t('db', 'admin login made', $q$
  with u as (insert into auth.users (id, email) values ('d0000000-0000-4000-8000-000000000002', 'admin@demo-hrms.test') returning id) select id::text from u $q$, 'ok', 'admin');
select pg_temp.t('db', 'admin login linked to the admin record', $q$ select user_id = '{{admin}}' from public.employees where email = 'admin@demo-hrms.test' $q$);

-- ============================================================== admin sets the company up
select pg_temp.t('admin', 'admin: my_access', $q$ select (public.my_access())::text $q$);
select pg_temp.t('admin', 'admin: save settings (week offs none, go-live 1 Jan)', $q$
  with s as (update public.settings set week_offs = '{}', go_live_date = '2026-01-01', company_address = 'Demo address', updated_at = now()
              where id = 1 returning 1) select count(*) = 1 from s $q$);
select pg_temp.t('admin', 'admin: add an office', $q$
  with x as (insert into public.office_locations (name, lat, lng, radius_m, active) values ('Demo office', 18.5204, 73.8567, 100, true) returning id) select id::text from x $q$, 'ok', 'office');
select pg_temp.t('admin', 'admin: edit the office', $q$ with x as (update public.office_locations set radius_m = 150 where id = {{office}} returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: add a second office, then remove it', $q$
  with x as (insert into public.office_locations (name, lat, lng) values ('Spare office', 19.0, 72.8) returning id)
  select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: remove the spare office', $q$ with x as (delete from public.office_locations where name = 'Spare office' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: add work mode Work from home', $q$
  with x as (insert into public.work_modes (name, needs_approval, active) values ('Work from home', true, true) returning id) select id::text from x $q$, 'ok', 'wfh');
select pg_temp.t('admin', 'admin: add work mode Client visit', $q$
  with x as (insert into public.work_modes (name, needs_approval, active) values ('Client visit', true, true) returning id) select id::text from x $q$, 'ok', 'visit');
select pg_temp.t('admin', 'admin: hide and show a work mode', $q$ with x as (update public.work_modes set active = true where id = {{visit}} returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: add and remove a holiday', $q$
  with x as (insert into public.holidays (date, name) values ('{{in_20}}', 'Demo holiday') on conflict (company_id, date) do update set name = excluded.name returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: remove the holiday', $q$ with x as (delete from public.holidays where date = '{{in_20}}' returning 1) select count(*) = 1 from x $q$);

-- staff, added the way the Employees screen adds them
select pg_temp.t('admin', 'admin: add HR', $q$
  with x as (insert into public.employees (emp_code, full_name, email, joining_date, role, monthly_salary, dob)
    values ('D002', 'Hana HR', 'hr@demo-hrms.test', '2026-01-01', 'hr', 50000, ('1990-' || to_char(public.today_ist() + 3, 'MM-DD'))::date) returning id) select id::text from x $q$, 'ok', 'hr_id');
select pg_temp.t('admin', 'admin: add a manager', $q$
  with x as (insert into public.employees (emp_code, full_name, email, joining_date, role, monthly_salary)
    values ('D003', 'Manny Manager', 'manager@demo-hrms.test', '2026-01-01', 'manager', 60000) returning id) select id::text from x $q$, 'ok', 'mgr_id');
select pg_temp.t('admin', 'admin: add staff (reports to the manager)', $q$
  with x as (insert into public.employees (emp_code, full_name, email, joining_date, role, monthly_salary, reports_to) values
    ('D004', 'Esha Staff', 'staff1@demo-hrms.test', '2026-01-01', 'employee', 30000, '{{mgr_id}}'),
    ('D005', 'Eli Late', 'staff2@demo-hrms.test', '2026-01-01', 'employee', 30000, '{{mgr_id}}'),
    ('D006', 'Ema Home', 'staff3@demo-hrms.test', '2026-01-01', 'employee', 30000, '{{mgr_id}}'),
    ('D007', 'Evan Forgot', 'staff4@demo-hrms.test', '2026-01-01', 'employee', 30000, null),
    ('D008', 'Ezra Absent', 'staff5@demo-hrms.test', '2026-01-01', 'employee', 30000, null)
    returning id) select string_agg(id::text, ',') from x $q$);
select pg_temp.t('admin', 'admin: add a Settings admin', $q$
  with x as (insert into public.employees (emp_code, full_name, email, joining_date, role) values ('D009', 'Sam Settings', 'settings@demo-hrms.test', '2026-01-01', 'settings_admin') returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: edit an employee', $q$ with x as (update public.employees set designation = 'Analyst', department = 'Ops' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'admin: KYC fields save (PAN, Aadhaar, bank, IFSC)', $q$
  with x as (update public.employees set pan = 'ABCDE1234F', aadhaar = '123412341234', aadhaar_last4 = '1234', bank_account = '123456789012', ifsc = 'HDFC0001234'
              where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);

-- logins (the sign-up step links each to their employee record)
select pg_temp.t('db', 'staff logins made', $q$
  with u as (insert into auth.users (id, email) values
    ('d0000000-0000-4000-8000-000000000003', 'hr@demo-hrms.test'), ('d0000000-0000-4000-8000-000000000004', 'manager@demo-hrms.test'),
    ('d0000000-0000-4000-8000-000000000005', 'staff1@demo-hrms.test'), ('d0000000-0000-4000-8000-000000000006', 'staff2@demo-hrms.test'),
    ('d0000000-0000-4000-8000-000000000007', 'staff3@demo-hrms.test'), ('d0000000-0000-4000-8000-000000000008', 'staff4@demo-hrms.test'),
    ('d0000000-0000-4000-8000-000000000009', 'staff5@demo-hrms.test'), ('d0000000-0000-4000-8000-00000000000a', 'settings@demo-hrms.test') returning 1)
  select count(*) = 8 from u $q$);
select pg_temp.t('db', 'all 9 demo logins linked to their records', $q$ select count(*) = 9 from public.employees where email like '%@demo-hrms.test' and user_id is not null $q$);
insert into t_var values
  ('hr', 'd0000000-0000-4000-8000-000000000003'), ('mgr', 'd0000000-0000-4000-8000-000000000004'),
  ('e1', 'd0000000-0000-4000-8000-000000000005'), ('e2', 'd0000000-0000-4000-8000-000000000006'),
  ('e3', 'd0000000-0000-4000-8000-000000000007'), ('e4', 'd0000000-0000-4000-8000-000000000008'),
  ('e5', 'd0000000-0000-4000-8000-000000000009'), ('sa', 'd0000000-0000-4000-8000-00000000000a')
on conflict do nothing;
select pg_temp.t('db', 'remember staff record ids', $q$
  select string_agg(k || '=' || id, ',') from (
    select 'e1_id' k, id from public.employees where email = 'staff1@demo-hrms.test' union all
    select 'e2_id', id from public.employees where email = 'staff2@demo-hrms.test' union all
    select 'e3_id', id from public.employees where email = 'staff3@demo-hrms.test' union all
    select 'e4_id', id from public.employees where email = 'staff4@demo-hrms.test' union all
    select 'e5_id', id from public.employees where email = 'staff5@demo-hrms.test') x $q$);
insert into t_var select k, id::text from (
    select 'e1_id' k, id from public.employees where email = 'staff1@demo-hrms.test' union all
    select 'e2_id', id from public.employees where email = 'staff2@demo-hrms.test' union all
    select 'e3_id', id from public.employees where email = 'staff3@demo-hrms.test' union all
    select 'e4_id', id from public.employees where email = 'staff4@demo-hrms.test' union all
    select 'e5_id', id from public.employees where email = 'staff5@demo-hrms.test') x
on conflict (k) do update set v = excluded.v;

-- ============================================================== signed out
select pg_temp.t('anon', 'sign-in page: company branding by code', $q$ select (public.public_branding('demo-test-co'))::text $q$);
select pg_temp.t('anon', 'sign-in page: company found from email', $q$ select (public.company_for_email('staff1@demo-hrms.test'))::text $q$);
select pg_temp.t('anon', 'signed out: no staff list', $q$ select count(*) = 0 from public.employees $q$, 'blocked');
select pg_temp.t('anon', 'signed out: no attendance', $q$ select count(*) = 0 from public.attendance $q$, 'blocked');

-- ============================================================== who sees what
select pg_temp.t('e1', 'staff: sees only their own record', $q$ select count(*) = 1 from public.employees $q$);
select pg_temp.t('e1', 'staff: sees own KYC (PAN, masked)', $q$ select public.employee_kyc('{{e1_id}}') ->> 'pan' = 'ABC****34F' $q$);
select pg_temp.t('e2', 'staff: cannot see another person''s KYC or salary', $q$ select count(*) = 0 from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('mgr', 'manager: sees own record only in the staff table', $q$ select count(*) = 1 from public.employees $q$);
select pg_temp.t('mgr', 'manager: My team lists their 3 staff', $q$ select count(*) = 3 from public.my_team() $q$);
select pg_temp.t('hr', 'HR: sees all demo staff', $q$ select count(*) >= 9 from public.employees $q$);
select pg_temp.t('hr', 'HR: sees no other company''s staff', $q$ select count(*) = 0 from public.employees where company_id <> '{{co}}' $q$);
select pg_temp.t('sa', 'Settings admin: no staff data', $q$ select count(*) <= 1 from public.employees where monthly_salary is not null $q$);
select pg_temp.t('sa', 'Settings admin: can change settings', $q$ with x as (update public.settings set company_address = 'Demo address 2' where id = 1 returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('e1', 'staff: cannot change settings', $q$ with x as (update public.settings set company_address = 'hack' where id = 1 returning 1) select count(*) = 0 from x $q$);
select pg_temp.t('e1', 'staff: cannot add an employee', $q$ insert into public.employees (emp_code, full_name, email, joining_date) values ('X1', 'X', 'x@demo-hrms.test', '2026-01-01') returning id::text $q$, 'error');
select pg_temp.t('e1', 'staff: sees offices and work modes', $q$ select (select count(*) from public.office_locations) = 1 and (select count(*) from public.work_modes) = 2 $q$);
select pg_temp.t('e1', 'staff: my_access', $q$ select (public.my_access())::text $q$);
select pg_temp.t('e1', 'staff: team birthdays', $q$ select count(*)::text from public.team_birthdays() $q$);

-- ============================================================== PAN, Aadhaar, bank details (stored encrypted)
select pg_temp.t('db', 'KYC: nothing stored in plain text', $q$
  select pan is null and aadhaar is null and bank_account is null and ifsc is null
     and pan_enc is not null and aadhaar_enc is not null and bank_account_enc is not null and ifsc_enc is not null
    from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'KYC: last 4 digits kept for lists', $q$
  select aadhaar_last4 = '1234' and pan_last4 = '234F' and bank_last4 = '9012' from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'KYC: the stored value does not contain the number', $q$
  select position('ABCDE1234F' in encode(pan_enc, 'escape')) = 0 and position('123412341234' in encode(aadhaar_enc, 'escape')) = 0
    from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'KYC: the key is in Vault', $q$ select count(*) = 1 from vault.decrypted_secrets where name = 'hrms_kyc_key' $q$);
select pg_temp.t('e1', 'KYC: staff sees own full Aadhaar and bank', $q$
  select k ->> 'aadhaar' = '123412341234' and k ->> 'bank_account' = '123456789012' and k ->> 'ifsc' = 'HDFC0001234' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('e2', 'KYC: other staff cannot read it', $q$ select public.employee_kyc('{{e1_id}}')::text $q$, 'error:Only the employee or HR');
select pg_temp.t('mgr', 'KYC: manager cannot read it', $q$ select public.employee_kyc('{{e1_id}}')::text $q$, 'error:Only the employee or HR');
select pg_temp.t('sa', 'KYC: Settings admin cannot read it', $q$ select public.employee_kyc('{{e1_id}}')::text $q$, 'error:Only the employee or HR');
select pg_temp.t('anon', 'KYC: signed out cannot read it', $q$ select public.employee_kyc('{{e1_id}}')::text $q$, 'error');
select pg_temp.t('hr', 'KYC: HR reads one person (PAN masked)', $q$ select public.employee_kyc('{{e1_id}}') ->> 'pan' = 'ABC****34F' $q$);
select pg_temp.t('hr', 'KYC: HR list for payroll and Employees (PAN and bank masked for General HR)', $q$ select count(*) = 1 and bool_and(bank_account = '******9012') and bool_and(pan = 'ABC****34F') from public.company_kyc() $q$);
select pg_temp.t('e1', 'KYC: staff gets an empty HR list', $q$ select count(*) = 0 from public.company_kyc() $q$);
select pg_temp.t('mgr', 'KYC: manager gets an empty HR list', $q$ select count(*) = 0 from public.company_kyc() $q$);
select pg_temp.t('db', 'KYC: find someone in another company', $q$ select coalesce((select id::text from public.employees where company_id <> '{{co}}' limit 1), 'none') $q$, 'ok', 'other_emp');
select pg_temp.t('hr', 'KYC: HR cannot read another company''s staff', $q$
  select case when '{{other_emp}}' = 'none' then 'skipped' else public.employee_kyc('{{other_emp}}'::uuid)::text end $q$,
  case when (select v from t_var where k = 'other_emp') = 'none' then 'ok' else 'error:Only the employee or HR' end);
select pg_temp.t('admin', 'KYC: editing other fields keeps the numbers', $q$
  with x as (update public.employees set department = 'Finance' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'KYC: numbers still there after the edit', $q$ select public.employee_kyc('{{e1_id}}') ->> 'aadhaar' = '123412341234' $q$);
select pg_temp.t('admin', 'KYC: a wrong PAN is refused', $q$ with x as (update public.employees set pan = 'ABC12' where email = 'staff1@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:PAN must');
select pg_temp.t('admin', 'KYC: clear IFSC with an empty box', $q$ with x as (update public.employees set ifsc = '' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'KYC: IFSC cleared, the rest kept', $q$ select (public.employee_kyc('{{e1_id}}') ->> 'ifsc') is null and (public.employee_kyc('{{e1_id}}') ->> 'pan') = 'ABC****34F' $q$);
select pg_temp.t('admin', 'KYC: put IFSC back', $q$ with x as (update public.employees set ifsc = 'hdfc0001234' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('db', 'KYC: database refuses any plain-text number', $q$ select count(*) = 1 from pg_constraint where conname = 'employees_kyc_sealed' $q$);

-- ============================================================== PAN masked by role (21 Dec)
-- HR Admin = role admin; Payroll = role hr with payroll_access on; General HR = hr without it.
select pg_temp.t('db', 'PAN: mask and fingerprint stored, no plain PAN', $q$
  select pan_masked = 'ABC****34F' and pan_hash is not null and pan is null and position('ABCDE1234F' in coalesce(pan_hash, '')) = 0
    from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'PAN: mask format ABC****34F', $q$ select public.mask_pan('abcde1234f') = 'ABC****34F' and public.mask_pan(null) is null $q$);
select pg_temp.t('admin', 'PAN: admin (HR Admin) may see full PAN', $q$ select public.can_see_full_pan() $q$);
select pg_temp.t('hr', 'PAN: General HR may not', $q$ select not public.can_see_full_pan() $q$);
select pg_temp.t('admin', 'PAN: admin list still masked by default', $q$ select bool_and(pan = 'ABC****34F') from public.company_kyc() $q$);
select pg_temp.t('admin', 'PAN: admin View full PAN', $q$ select public.reveal_pan('{{e1_id}}') = 'ABCDE1234F' $q$);
select pg_temp.t('db', 'PAN: the view is in the audit trail (user, employee, time, action)', $q$
  select count(*) = 1 from public.audit_logs where action = 'pan.view' and actor_id = '{{admin}}' and target_id = '{{e1_id}}'
     and created_at is not null and company_id = '{{co}}' $q$);
select pg_temp.t('hr', 'PAN: General HR cannot View full PAN', $q$ select public.reveal_pan('{{e1_id}}') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('mgr', 'PAN: manager cannot View full PAN', $q$ select public.reveal_pan('{{e1_id}}') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('e2', 'PAN: other staff cannot View full PAN', $q$ select public.reveal_pan('{{e1_id}}') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('sa', 'PAN: Settings admin cannot View full PAN', $q$ select public.reveal_pan('{{e1_id}}') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('anon', 'PAN: signed out cannot View full PAN', $q$ select public.reveal_pan('{{e1_id}}') $q$, 'error');
select pg_temp.t('db', 'PAN: refused views leave no audit row', $q$ select count(*) = 1 from public.audit_logs where action = 'pan.view' and target_id = '{{e1_id}}' $q$);
select pg_temp.t('e1', 'PAN: staff can View their own full PAN', $q$ select public.reveal_pan('{{e1_id}}') = 'ABCDE1234F' $q$);
select pg_temp.t('db', 'PAN: own view logged as own', $q$ select count(*) = 1 from public.audit_logs where action = 'pan.view' and actor_id = '{{e1}}' and (new_val ->> 'own')::boolean $q$);
select pg_temp.t('hr', 'PAN: HR cannot give themselves payroll access', $q$ with x as (update public.employees set payroll_access = true where email = 'hr@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Only an admin');
select pg_temp.t('admin', 'PAN: admin gives HR payroll access', $q$ with x as (update public.employees set payroll_access = true where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'PAN: Payroll (HR with payroll access) may see full PAN', $q$ select public.can_see_full_pan() and public.reveal_pan('{{e1_id}}') = 'ABCDE1234F' $q$);
select pg_temp.t('mgr', 'PAN: payroll access does nothing for a manager', $q$ select not public.can_see_full_pan() $q$);
select pg_temp.t('hr', 'PAN: compliance export needs a purpose', $q$ select count(*)::text from public.compliance_pan_export('  ') $q$, 'error:Say what the export is for');
select pg_temp.t('hr', 'PAN: Payroll exports unmasked for compliance', $q$
  select count(*) >= 1 and bool_or(emp_code = 'D004' and pan = 'ABCDE1234F') from public.compliance_pan_export('TDS / Form 24Q') $q$);
select pg_temp.t('db', 'PAN: each unmasked export row is in the audit trail', $q$
  select count(*) = 1 from public.audit_logs where action = 'pan.export_unmasked' and actor_id = '{{hr}}' and target_id = '{{e1_id}}' and new_val ->> 'purpose' = 'TDS / Form 24Q' $q$);
select pg_temp.t('admin', 'PAN: admin takes payroll access away', $q$ with x as (update public.employees set payroll_access = false where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'PAN: General HR cannot export unmasked', $q$ select count(*)::text from public.compliance_pan_export('EPF') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('e1', 'PAN: staff cannot export unmasked', $q$ select count(*)::text from public.compliance_pan_export('EPF') $q$, 'error:Only HR Admin and Payroll');
select pg_temp.t('admin', 'PAN: admin exports unmasked for compliance', $q$ select count(*) >= 1 from public.compliance_pan_export('EPF') where pan = 'ABCDE1234F' $q$);
select pg_temp.t('e1', 'PAN: staff cannot read the audit trail', $q$ select count(*) = 0 from public.audit_logs $q$);
select pg_temp.t('e1', 'PAN: exact match of own PAN', $q$ select public.pan_matches('{{e1_id}}', 'abcde 1234f') and not public.pan_matches('{{e1_id}}', 'ABCDE1234G') $q$);
select pg_temp.t('hr', 'PAN: HR exact match for a tax filing', $q$ select public.pan_matches('{{e1_id}}', 'ABCDE1234F') $q$);
select pg_temp.t('e2', 'PAN: staff cannot check someone else''s PAN', $q$ select public.pan_matches('{{e1_id}}', 'ABCDE1234F')::text $q$, 'error:Only the employee or HR');
select pg_temp.t('hr', 'PAN: on-boarding finds who has a PAN', $q$ select count(*) = 1 and bool_and(emp_code = 'D004') from public.find_employee_by_pan('ABCDE1234F') $q$);
select pg_temp.t('e1', 'PAN: staff cannot look up a PAN', $q$ select count(*) = 0 from public.find_employee_by_pan('ABCDE1234F') $q$);
select pg_temp.t('admin', 'PAN: same PAN on a second active employee is refused', $q$
  with x as (update public.employees set pan = 'ABCDE1234F' where email = 'staff2@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:already on employee D004');
select pg_temp.t('admin', 'PAN: saving the same PAN on the same person is fine', $q$
  with x as (update public.employees set pan = 'ABCDE1234F' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'PAN: payslip keeps only the masked PAN', $q$
  with x as (insert into public.payslips (employee_id, month, data, net_pay) values ('{{e1_id}}', '2026-02-01', '{"employee":{"pan":"ABCDE1234F"},"net_pay":1}', 1)
    on conflict (employee_id, month) do update set data = excluded.data returning data #>> '{employee,pan}') select bool_and(x = 'ABC****34F')::text from (select * from x) y(x) $q$, 'ok');
select pg_temp.t('db', 'PAN: no full PAN in any payslip', $q$ select count(*) = 0 from public.payslips where data::text ~ '[A-Z]{5}[0-9]{4}[A-Z]' $q$);
select pg_temp.t('db', 'PAN: remove the test payslip', $q$ with x as (delete from public.payslips where employee_id = '{{e1_id}}' and month = '2026-02-01' returning 1) select count(*) = 1 from x $q$);

-- ============================================================== sign-in and screen log (SQL only)
select pg_temp.t('e1', 'log: sign-in recorded', $q$ select public.log_activity('session.sign_in', '{"device":"test"}')::text $q$);
select pg_temp.t('e1', 'log: screen opened recorded', $q$ select public.log_activity('screen.open', '{"path":"/profile"}')::text $q$);
select pg_temp.t('hr', 'log: Excel export recorded', $q$ select public.log_activity('report.export', '{"report":"Employees"}')::text $q$);
select pg_temp.t('e1', 'log: unknown action refused', $q$ select public.log_activity('anything', null)::text $q$, 'error:Unknown activity');
select pg_temp.t('anon', 'log: signed out writes nothing', $q$ select public.log_activity('session.open', null)::text $q$, 'error');
select pg_temp.t('db', 'log: rows saved with login, employee and time', $q$
  select count(*) = 3 and bool_and(user_id is not null and employee_id is not null and created_at is not null and company_id = '{{co}}')
    from public.access_log where user_id in ('{{e1}}', '{{hr}}') $q$);
select pg_temp.t('e1', 'log: staff cannot read the log', $q$ select count(*)::text from public.access_log $q$, 'error:permission denied');
select pg_temp.t('admin', 'log: admin cannot read the log from the app', $q$ select count(*)::text from public.access_log $q$, 'error:permission denied');
select pg_temp.t('e1', 'log: staff cannot write the log directly', $q$ with x as (insert into public.access_log (action) values ('session.sign_in')) select 'x' $q$, 'error:permission denied');

-- ============================================================== punch in and out
select pg_temp.t('admin', 'set office start after now (on time)', $q$ with x as (update public.settings set office_start = least('{{early_start}}'::time, '23:00'), office_end = '23:59' where id = 1 returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('e1', 'staff: punch in at the office, on time', $q$ select public.punch(18.5204, 73.8567, 10, null, null, null) ->> 'action' = 'in' $q$);
select pg_temp.t('e1', 'staff: punch in twice is not a second punch-in', $q$ select public.punch(18.5204, 73.8567, 10, null, null, null) ->> 'action' = 'out' $q$);
select pg_temp.t('e1', 'staff: cannot punch after punching out', $q$ select public.punch(18.5204, 73.8567, 10, null, null, null)::text $q$, 'error:already punched out');
select pg_temp.t('e5', 'staff: too far from the office is refused', $q$ select public.punch(19.0760, 72.8777, 10, null, null, null)::text $q$, 'error:Move within');
select pg_temp.t('e5', 'staff: no accuracy reading is refused', $q$ select public.punch(18.5204, 73.8567, 0, null, null, null)::text $q$, 'error');
select pg_temp.t('admin', 'set office start 2.5 h before now (late)', $q$ with x as (update public.settings set office_start = '{{late_start}}', office_end = '23:59' where id = 1 returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('e2', 'staff: very late without a reason asks for one', $q$
  select case when '{{clock_ok}}' = 'true' then public.punch(18.5204, 73.8567, 10, null, null, null)::text else 'skipped' end $q$, case when (select v from t_var where k = 'clock_ok') = 'true' then 'error:LATE_REASON_REQUIRED' else 'ok' end);
select pg_temp.t('e2', 'staff: late punch-in with a reason (the 19 Dec bug)', $q$ select public.punch(18.5204, 73.8567, 10, 'Train delayed', null, null) ->> 'action' = 'in' $q$);
select pg_temp.t('e2', 'late day waits for a decision', $q$
  select case when '{{clock_ok}}' = 'true' then (select late_status = 'pending' from public.attendance where work_date = '{{today}}') else true end $q$);
select pg_temp.t('db', 'late punch-in logged as a request', $q$ select case when '{{clock_ok}}' = 'true' then (select count(*) >= 1 from public.request_log where employee_id = '{{e2_id}}') else true end $q$);
select pg_temp.t('mgr', 'manager gets an alert about the late arrival', $q$ select case when '{{clock_ok}}' = 'true' then (select count(*) >= 1 from public.notifications) else true end $q$);
select pg_temp.t('e3', 'staff: work from home needs a note', $q$ select public.punch(null, null, 0, 'late', {{wfh}}, null)::text $q$, 'error:note');
select pg_temp.t('e3', 'staff: punch in as work from home', $q$ select public.punch(null, null, 0, 'Late because of rain', {{wfh}}, 'Working on reports') ->> 'mode_status' = 'pending' $q$);
select pg_temp.t('e5', 'staff: punch in as client visit', $q$ select public.punch(18.6, 73.9, 20, 'Client meeting ran over', {{visit}}, 'Visiting ABC Ltd') ->> 'action' = 'in' $q$);
select pg_temp.t('e3', 'staff: punch out from home', $q$ select public.punch(null, null, 0, null, null, null) ->> 'action' = 'out' $q$);

-- ============================================================== requests
select pg_temp.t('db', 'set up a day with a missing punch-out', $q$
  with x as (insert into public.attendance (employee_id, work_date, in_time, company_id)
              values ('{{e4_id}}', '{{today}}', (('{{today}}'::date + '{{in_3h_ago}}'::time) at time zone 'Asia/Kolkata'), '{{co}}') returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('e4', 'staff: forgot to punch out request', $q$
  select case when '{{clock_ok}}' = 'true' then (public.request_attendance_change('missed_punch', '{{today}}', 'Left in a hurry', null, '{{out_1h_ago}}')).id::text else 'skipped' end $q$, 'ok', 'req_missed');
select pg_temp.t('e4', 'staff: second request for the same day is refused', $q$
  select case when '{{clock_ok}}' = 'true' then (public.request_attendance_change('missed_punch', '{{today}}', 'Again', null, '{{out_1h_ago}}')).id::text else 'skipped' end $q$, case when (select v from t_var where k = 'clock_ok') = 'true' then 'error:already' else 'ok' end);
select pg_temp.t('e1', 'staff: late arrival request for yesterday', $q$ select (public.request_attendance_change('late_arrival', '{{yesterday}}', 'Doctor visit', '11:00', null)).id::text $q$, 'ok', 'req_late');
select pg_temp.t('e1', 'staff: work from home request for a later day', $q$ select (public.request_attendance_change('wfh', '{{in_10}}', 'Plumber at home', null, null)).id::text $q$, 'ok', 'req_wfh');
select pg_temp.t('e1', 'staff: client visit request for a later day', $q$ select (public.request_attendance_change('client_visit', '{{in_12}}', 'Client audit', null, null)).id::text $q$, 'ok', 'req_visit');
select pg_temp.t('e5', 'staff: worked from office request for yesterday', $q$ select (public.request_attendance_change('work_from_office', '{{yesterday}}', 'Forgot to punch', '10:00', '19:00')).id::text $q$, 'ok', 'req_wfo');
select pg_temp.t('e1', 'staff: cancel own request', $q$ select (public.cancel_attendance_change({{req_visit}})).status $q$);
select pg_temp.t('e5', 'staff: cannot cancel someone else''s request', $q$ select (public.cancel_attendance_change({{req_wfh}})).status $q$, 'error');
select pg_temp.t('e1', 'staff: old-style correction (regularisation)', $q$ select (public.request_regularisation('{{yesterday}}', '10:00', '19:00', 'Phone died')).id::text $q$, 'ok', 'reg1');
select pg_temp.t('e1', 'staff: profile change request', $q$ select (public.request_profile_change('{"mobile":"9876543210"}'::jsonb, null)).id::text $q$, 'ok', 'pcr');
select pg_temp.t('e1', 'staff: sees own requests only', $q$ select count(*) >= 3 and bool_and(employee_id = '{{e1_id}}') from public.attendance_regularizations $q$);

-- ============================================================== leave
select pg_temp.t('e1', 'staff: leave balance', $q$ select (public.leave_balance('{{e1_id}}') ->> 'available')::numeric > 0 $q$);
select pg_temp.t('e1', 'staff: apply paid leave (2 days)', $q$ select (public.apply_leave('{{in_7}}', '{{in_8}}', false, true, 'Family function'))::text $q$);
select pg_temp.t('e2', 'staff: apply half-day unpaid leave', $q$ select (public.apply_leave('{{in_7}}', '{{in_7}}', true, false, 'Errand'))::text $q$);
select pg_temp.t('e1', 'staff: overlapping leave is refused', $q$ select (public.apply_leave('{{in_8}}', '{{in_8}}', false, true, 'Again'))::text $q$, 'error');
select pg_temp.t('e1', 'staff: cannot see another person''s leave balance', $q$ select (public.leave_balance('{{e2_id}}'))::text $q$, 'error');
select pg_temp.t('db', 'remember leave ids', $q$ select count(*)::text from public.leave_requests where company_id = '{{co}}' $q$);
insert into t_var select 'leave_e1', id::text from public.leave_requests where reason = 'Family function' and from_date = public.today_ist() + 7 order by id desc limit 1 on conflict (k) do update set v = excluded.v;
insert into t_var select 'leave_e2', id::text from public.leave_requests where reason = 'Errand' and from_date = public.today_ist() + 7 order by id desc limit 1 on conflict (k) do update set v = excluded.v;
select pg_temp.t('e2', 'staff: cancel own pending leave, then apply again', $q$ select (public.cancel_leave({{leave_e2}})).status = 'cancelled' $q$);
select pg_temp.t('e2', 'staff: apply leave again', $q$ select (public.apply_leave('{{in_7}}', '{{in_7}}', true, false, 'Errand 2'))::text $q$);
insert into t_var select 'leave_e2', id::text from public.leave_requests where reason = 'Errand 2' order by id desc limit 1 on conflict (k) do update set v = excluded.v;

-- ============================================================== decisions
select pg_temp.t('e1', 'staff: cannot approve own leave', $q$ select (public.decide_leave({{leave_e1}}, true)).status $q$, 'error');
select pg_temp.t('mgr', 'manager: approve team member''s leave', $q$ select (public.decide_leave({{leave_e1}}, true)).status = 'approved' $q$);
select pg_temp.t('mgr', 'manager: reject team member''s leave', $q$ select (public.decide_leave({{leave_e2}}, false)).status = 'rejected' $q$);
select pg_temp.t('db', 'remember attendance ids', $q$ select count(*)::text from public.attendance where company_id = '{{co}}' $q$);
insert into t_var select 'att_' || e.emp_code, a.id::text from public.attendance a join public.employees e on e.id = a.employee_id
  where e.email like '%@demo-hrms.test' and a.work_date = public.today_ist() on conflict (k) do update set v = excluded.v;
-- My team approvals mark the day Present / Half day / Absent (decide_day); HR's older buttons use decide_late / decide_mode.
select pg_temp.t('mgr', 'manager: mark a late day Present', $q$
  select case when '{{clock_ok}}' = 'true' then (public.decide_day({{att_D005}}, 'present', null)).late_status = 'approved' else true end $q$);
select pg_temp.t('mgr', 'manager: mark a work-from-home day Present', $q$ select (public.decide_day({{att_D006}}, 'present', null)).mode_status = 'approved' $q$);
select pg_temp.t('mgr', 'manager: cannot decide someone outside their team', $q$ select (public.decide_day({{att_D008}}, 'present', null)).override_status $q$, 'error');
select pg_temp.t('mgr', 'manager: HR-only late button is refused', $q$ select (public.decide_late({{att_D005}}, true)).late_status $q$, 'error:Only HR');
select pg_temp.t('hr', 'HR: approve a client-visit day (HR button)', $q$ select (public.decide_mode({{att_D008}}, true)).mode_status = 'approved' $q$);
select pg_temp.t('hr', 'HR: decide a client-visit day as Half day', $q$ select (public.decide_day({{att_D008}}, 'half_day', 'Left early')).override_status = 'half_day' $q$);
select pg_temp.t('hr', 'HR: approve forgot-to-punch-out', $q$
  select case when '{{clock_ok}}' = 'true' then (public.decide_attendance_change({{req_missed}}, 'present', 'ok')).status = 'decided' else true end $q$);
select pg_temp.t('hr', 'HR: decide late-arrival request', $q$ select (public.decide_attendance_change({{req_late}}, 'present', null)).status = 'decided' $q$);
select pg_temp.t('mgr', 'manager: decide a work-from-home request', $q$ select (public.decide_attendance_change({{req_wfh}}, 'present', null)).status = 'decided' $q$);
select pg_temp.t('hr', 'HR: decide worked-from-office request as Absent', $q$ select (public.decide_attendance_change({{req_wfo}}, 'absent', 'No proof')).status = 'decided' $q$);
select pg_temp.t('hr', 'HR: approve old-style correction', $q$ select (public.decide_regularisation({{reg1}}, true)).status $q$);
select pg_temp.t('mgr', 'manager: cannot approve profile changes', $q$ select (public.decide_profile_change({{pcr}}, true, null)).status $q$, 'error');
select pg_temp.t('hr', 'HR: approve profile change', $q$ select (public.decide_profile_change({{pcr}}, true, null)).status $q$);
select pg_temp.t('hr', 'HR: mobile number updated', $q$ select mobile = '9876543210' from public.employees where id = '{{e1_id}}' $q$);
select pg_temp.t('hr', 'HR: correct a day by hand', $q$
  with x as (insert into public.attendance (employee_id, work_date, override_status, override_reason)
    values ('{{e1_id}}', '{{in_10}}', 'present', 'HR fix') on conflict (employee_id, work_date) do update set override_status = excluded.override_status returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: request log shows the requests', $q$ select count(*) >= 3 from public.request_log $q$);
select pg_temp.t('e1', 'staff: cannot read the request log', $q$ select count(*) = 0 from public.request_log $q$);
select pg_temp.t('e1', 'staff: decisions reached them as alerts', $q$ select count(*) >= 1 from public.notifications $q$);
select pg_temp.t('e1', 'staff: mark alerts read', $q$ with x as (update public.notifications set read_at = now() where read_at is null returning 1) select count(*) >= 1 from x $q$);
select pg_temp.t('e1', 'staff: sees own attendance only', $q$ select count(*) >= 1 and bool_and(employee_id = '{{e1_id}}') from public.attendance $q$);

-- ============================================================== pay, documents, compliance
select pg_temp.t('hr', 'HR: bonus / deduction for the month', $q$
  with x as (insert into public.salary_adjustments (employee_id, month, bonus, incentive, other_deduction, travel_expense, note)
    values ('{{e1_id}}', '{{month}}', 1000, 500, 200, 300, 'test') on conflict (employee_id, month) do update set bonus = excluded.bonus returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: save payslips', $q$
  with x as (insert into public.payslips (employee_id, month, data, net_pay) values
    ('{{e1_id}}', '{{month}}', '{"net_pay":31600}', 31600), ('{{e2_id}}', '{{month}}', '{"net_pay":30000}', 30000)
    on conflict (employee_id, month) do update set net_pay = excluded.net_pay returning 1) select count(*) = 2 from x $q$);
select pg_temp.t('e1', 'staff: sees own payslip only', $q$ select count(*) = 1 from public.payslips $q$);
select pg_temp.t('e1', 'staff: cannot save a payslip', $q$ insert into public.payslips (employee_id, month, data, net_pay) values ('{{e1_id}}', '2026-01-01', '{}', 1) returning id::text $q$, 'error');
select pg_temp.t('hr', 'HR: queue payslip emails', $q$ with x as (insert into public.outbox (kind, payload) values ('payslips', '{"month":"test"}')) select 'queued' $q$);
select pg_temp.t('hr', 'HR: queue an email', $q$ with x as (insert into public.outbox (kind, payload) values ('email', '{"to":"x@demo-hrms.test"}')) select 'queued' $q$);
select pg_temp.t('db', 'email log: both emails queued', $q$ select count(*) = 2 from public.outbox where company_id = '{{co}}' and payload::text in ('{"month": "test"}', '{"to": "x@demo-hrms.test"}') $q$);
select pg_temp.t('hr', 'email log: HR cannot read it from the app', $q$ select count(*)::text from public.outbox $q$, 'error:permission denied');
select pg_temp.t('admin', 'email log: admin cannot read it from the app', $q$ select count(*)::text from public.outbox $q$, 'error:permission denied');
select pg_temp.t('hr', 'email log: HR cannot delete it', $q$ with x as (delete from public.outbox returning 1) select count(*)::text from x $q$, 'error:permission denied');
select pg_temp.t('e1', 'email log: staff cannot queue an email', $q$ with x as (insert into public.outbox (kind, payload) values ('email', '{}')) select 'queued' $q$, 'error');
select pg_temp.t('hr', 'HR: issue an HR letter', $q$
  with x as (insert into public.hr_documents (employee_id, doc_type, title, data, issued_on) values ('{{e1_id}}', 'experience', 'Experience letter', '{}', '{{today}}') returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: save the letterhead', $q$
  with x as (insert into public.letterheads (id, template, file_name) values (1, '{"x":1}', 'lh.docx')
    on conflict do nothing returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: letterhead is this company''s own', $q$ select count(*) = 1 from public.letterheads $q$);
select pg_temp.t('hr', 'HR: remove the letterhead', $q$ with x as (delete from public.letterheads where id = 1 returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: add a company policy document', $q$
  with x as (insert into public.company_documents (title, category, file_path, file_name, size_bytes, onboarding)
    values ('Leave policy', 'Policies', '{{co}}/leave.pdf', 'leave.pdf', 100, true) returning id) select id::text from x $q$, 'ok', 'doc');
select pg_temp.t('hr', 'HR: edit the policy document', $q$ with x as (update public.company_documents set title = 'Leave policy 2026' where id = {{doc}} returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('e1', 'staff: sees company policies', $q$ select count(*) = 1 from public.company_documents $q$);
select pg_temp.t('hr', 'HR: remove the policy document', $q$ with x as (delete from public.company_documents where id = {{doc}} returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: compliance item for the company', $q$
  with x as (insert into public.compliance_records (item_key, status, ref_no) values ('shop_act', 'done', 'SA-1') returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: compliance item for an employee', $q$
  with x as (insert into public.compliance_records (employee_id, item_key, status) values ('{{e1_id}}', 'pf_enrol', 'pending') returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'HR: update a compliance item', $q$ with x as (update public.compliance_records set status = 'done' where item_key = 'pf_enrol' returning 1) select count(*) = 1 from x $q$);

-- ============================================================== alerts on devices
select pg_temp.t('e1', 'staff: turn on alerts on this device', $q$ select public.save_push_subscription('https://updates.push.services.mozilla.com/wpush/v2/demo1', 'k', 'a', 'test')::text $q$);
select pg_temp.t('e1', 'staff: Android app alert token', $q$ select public.save_app_push_token('demo-token-' || repeat('x', 140), 'test phone')::text $q$);
select pg_temp.t('e1', 'staff: push key readable', $q$ select coalesce(public.push_public_key(), 'none') $q$);
select pg_temp.t('e1', 'staff: send a test alert', $q$ select public.send_test_push()::text $q$);
select pg_temp.t('e1', 'staff: turn off alerts on this device', $q$ select public.delete_push_subscription('https://updates.push.services.mozilla.com/wpush/v2/demo1')::text $q$);

-- ============================================================== hidden person
select pg_temp.t('db', 'make a hidden login in the demo company', $q$
  with e as (insert into public.employees (company_id, emp_code, full_name, email, joining_date, role, hidden) values ('{{co}}', 'D010', 'Hidden Person', 'hidden@demo-hrms.test', '2026-01-01', 'admin', true) returning 1),
       u as (insert into auth.users (id, email) values ('d0000000-0000-4000-8000-00000000000b', 'hidden@demo-hrms.test') returning 1)
  select (select count(*) from e) + (select count(*) from u) = 2 $q$);
insert into t_var values ('hid', 'd0000000-0000-4000-8000-00000000000b') on conflict do nothing;
select pg_temp.t('hr', 'HR: does not see the hidden person', $q$ select count(*) = 0 from public.employees where email = 'hidden@demo-hrms.test' $q$);
select pg_temp.t('hid', 'hidden person: sees own record', $q$ select count(*) = 1 from public.employees where email = 'hidden@demo-hrms.test' $q$);
select pg_temp.t('hid', 'hidden person: punches in late, nothing logged', $q$ select public.punch(18.5204, 73.8567, 10, 'Testing', null, null) ->> 'action' = 'in' $q$);
select pg_temp.t('db', 'hidden person''s punch is not in the request log', $q$ select count(*) = 0 from public.request_log r join public.employees e on e.id = r.employee_id where e.email = 'hidden@demo-hrms.test' $q$);

-- ============================================================== security fix 1 (22 Dec): hiding and PAN logs
select pg_temp.t('hr', 'hide: HR cannot hide their own record', $q$ with x as (update public.employees set hidden = true where email = 'hr@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Hidden logins');
select pg_temp.t('admin', 'hide: admin cannot hide their own record', $q$ with x as (update public.employees set hidden = true where email = 'admin@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Hidden logins');
select pg_temp.t('admin', 'hide: admin cannot add a hidden person', $q$ with x as (insert into public.employees (emp_code, full_name, email, joining_date, role, hidden) values ('D099', 'Sneaky', 'sneaky@demo-hrms.test', '2026-01-01', 'employee', true) returning 1) select count(*)::text from x $q$, 'error:Hidden logins');
select pg_temp.t('hid', 'hide: hidden person cannot unhide themselves', $q$ with x as (update public.employees set hidden = false where email = 'hidden@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Hidden logins');
select pg_temp.t('admin', 'hide: other edits to a record still work', $q$ with x as (update public.employees set designation = 'Senior Analyst' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hid', 'hide: hidden admin views a full PAN', $q$ select public.reveal_pan('{{e1_id}}') = 'ABCDE1234F' $q$);
select pg_temp.t('db', 'hide: that PAN view is logged', $q$ select count(*) = 1 from public.audit_logs where action = 'pan.view' and actor_id = '{{hid}}' $q$);
select pg_temp.t('db', 'hide: run the clean-up job', $q$ select public.purge_hidden_logs()::text $q$);
select pg_temp.t('db', 'hide: the clean-up job keeps it', $q$ select count(*) = 1 from public.audit_logs where action = 'pan.view' and actor_id = '{{hid}}' $q$);
select pg_temp.t('admin', 'hide: company admin does not see the hidden person''s log row', $q$ select count(*) = 0 from public.audit_logs where actor_id = '{{hid}}' $q$);
select pg_temp.t('owner', 'hide: HRMS owner sees it', $q$ select count(*) = 1 from public.audit_logs where actor_id = '{{hid}}' and action = 'pan.view' $q$);
select pg_temp.t('admin', 'hide: admin still sees the other PAN log rows', $q$ select count(*) >= 1 from public.audit_logs where action = 'pan.view' and actor_id <> '{{hid}}' $q$);

-- ============================================================== security fix 2 (22 Dec): HR edit limits
select pg_temp.t('admin', 'hr-edit: admin adds a Payroll person', $q$
  with x as (insert into public.employees (emp_code, full_name, email, joining_date, role, payroll_access, monthly_salary) values ('D011', 'Pia Payroll', 'payroll@demo-hrms.test', '2026-01-01', 'hr', true, 55000) returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('db', 'hr-edit: Payroll login made', $q$ with u as (insert into auth.users (id, email) values ('d0000000-0000-4000-8000-00000000000c', 'payroll@demo-hrms.test') returning 1) select count(*) = 1 from u $q$);
insert into t_var values ('pay', 'd0000000-0000-4000-8000-00000000000c') on conflict do nothing;
select pg_temp.t('hr', 'hr-edit: General HR cannot change a Payroll person''s login email', $q$ with x as (update public.employees set email = 'evil@demo-hrms.test' where email = 'payroll@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Only an admin can change the login email');
select pg_temp.t('db', 'hr-edit: Payroll login still linked', $q$ select user_id = '{{pay}}' from public.employees where email = 'payroll@demo-hrms.test' $q$);
select pg_temp.t('pay', 'hr-edit: Payroll cannot change another HR''s login email', $q$ with x as (update public.employees set email = 'evil2@demo-hrms.test' where email = 'hr@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:Only an admin can change the login email');
select pg_temp.t('hr', 'hr-edit: HR can still change a staff member''s email', $q$ with x as (update public.employees set email = 'staff5b@demo-hrms.test' where email = 'staff5@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'hr-edit: and put it back', $q$ with x as (update public.employees set email = 'staff5@demo-hrms.test' where email = 'staff5b@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'hr-edit: HR cannot change their own salary', $q$ with x as (update public.employees set monthly_salary = 999999 where email = 'hr@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:own salary');
select pg_temp.t('hr', 'hr-edit: HR cannot change their own opening leave', $q$ with x as (update public.employees set opening_leave = 99 where email = 'hr@demo-hrms.test' returning 1) select count(*)::text from x $q$, 'error:own salary');
select pg_temp.t('hr', 'hr-edit: HR can edit own address and mobile', $q$ with x as (update public.employees set address = 'New address', mobile = '9876543210' where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'hr-edit: HR can still change a staff member''s salary', $q$ with x as (update public.employees set monthly_salary = 31000 where email = 'staff2@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'hr-edit: admin can change HR''s salary', $q$ with x as (update public.employees set monthly_salary = 52000 where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'hr-edit: admin can change own salary', $q$ with x as (update public.employees set monthly_salary = 80000 where email = 'admin@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'hr-edit: admin can change a Payroll person''s email', $q$ with x as (update public.employees set email = 'payroll2@demo-hrms.test' where email = 'payroll@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);

-- ============================================================== security fix 3 (22 Dec): PAN look-up limit
select pg_temp.t('db', 'pan-limit: earlier look-ups were logged', $q$ select count(*) >= 3 from public.audit_logs where action = 'pan.lookup' and company_id = '{{co}}' $q$);
select pg_temp.t('db', 'pan-limit: start General HR with a clean hour', $q$ with d as (delete from public.audit_logs where action = 'pan.lookup' and actor_id = '{{hr}}' returning 1) select count(*)::text from d $q$);
select pg_temp.t('hr', 'pan-limit: 10 look-ups in an hour are allowed', $q$
  select count(*) = 10 from generate_series(1, 10) g cross join lateral (select public.pan_matches('{{e1_id}}', 'ABCDE' || lpad(g::text, 4, '0') || 'F') m) x $q$);
select pg_temp.t('hr', 'pan-limit: the 11th is refused', $q$ select public.pan_matches('{{e1_id}}', 'ABCDE1234F')::text $q$, 'error:Too many PAN look-ups');
select pg_temp.t('hr', 'pan-limit: find_employee_by_pan shares the limit', $q$ select count(*)::text from public.find_employee_by_pan('ABCDE1234F') $q$, 'error:Too many PAN look-ups');
select pg_temp.t('admin', 'pan-limit: another person still has their own 10', $q$ select public.pan_matches('{{e1_id}}', 'ABCDE1234F') $q$);
select pg_temp.t('admin', 'pan-limit: admin sees the look-ups in the audit log', $q$ select count(*) >= 10 from public.audit_logs where action = 'pan.lookup' and actor_id = '{{hr}}' $q$);
select pg_temp.t('e2', 'pan-limit: staff still cannot check someone else', $q$ select public.pan_matches('{{e1_id}}', 'ABCDE1234F')::text $q$, 'error:Only the employee or HR');
select pg_temp.t('hr', 'pan-limit: General HR cannot call the limit helper directly', $q$ select public.pan_lookup_allowed(null)::text $q$, 'error:permission denied');

-- ============================================================== security fix 4 (22 Dec): Aadhaar and bank masked for General HR
select pg_temp.t('hr', 'kyc-mask: General HR sees Aadhaar and bank masked, IFSC in full', $q$
  select k ->> 'aadhaar' = '********1234' and k ->> 'bank_account' = '******9012' and k ->> 'ifsc' = 'HDFC0001234' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('hr', 'kyc-mask: General HR list is masked too', $q$ select bool_and(aadhaar = '********1234' and bank_account = '******9012') from public.company_kyc() where employee_id = '{{e1_id}}' $q$);
select pg_temp.t('admin', 'kyc-mask: HR Admin sees full numbers', $q$ select k ->> 'aadhaar' = '123412341234' and k ->> 'bank_account' = '123456789012' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('admin', 'kyc-mask: HR Admin list in full', $q$ select bool_and(aadhaar = '123412341234' and bank_account = '123456789012') from public.company_kyc() where employee_id = '{{e1_id}}' $q$);
select pg_temp.t('e1', 'kyc-mask: staff sees own numbers in full', $q$ select k ->> 'aadhaar' = '123412341234' and k ->> 'bank_account' = '123456789012' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('hr', 'kyc-mask: General HR saves the form (masked = keep) and nothing is lost', $q$
  with x as (update public.employees set designation = 'Lead', aadhaar = null, bank_account = null where id = '{{e1_id}}' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('admin', 'kyc-mask: numbers unchanged after that save', $q$ select k ->> 'aadhaar' = '123412341234' and k ->> 'bank_account' = '123456789012' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('admin', 'kyc-mask: admin gives HR payroll access again', $q$ with x as (update public.employees set payroll_access = true where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('hr', 'kyc-mask: Payroll sees full numbers', $q$ select k ->> 'aadhaar' = '123412341234' from (select public.employee_kyc('{{e1_id}}') k) x $q$);
select pg_temp.t('admin', 'kyc-mask: and takes it away', $q$ with x as (update public.employees set payroll_access = false where email = 'hr@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);

-- ============================================================== security fix 6 (22 Dec): tidy-ups
select pg_temp.t('e1', 'tidy: alerts cannot go to any other web address', $q$ select public.save_push_subscription('https://attacker.example/hook', 'k', 'a', 'x')::text $q$, 'error:cannot use');
select pg_temp.t('e1', 'tidy: Microsoft Edge push address accepted', $q$ select public.save_push_subscription('https://wns2-pn1p.notify.windows.com/w/?token=abc', 'k', 'a', 'Edge')::text $q$);
select pg_temp.t('e1', 'tidy: and removed again', $q$ select public.delete_push_subscription('https://wns2-pn1p.notify.windows.com/w/?token=abc')::text $q$);
select pg_temp.t('anon', 'tidy: company lock check not callable signed out', $q$ select public.company_locked('{{co}}')::text $q$, 'error:permission denied');
select pg_temp.t('e1', 'tidy: another company''s features not readable', $q$ select public.company_features('{{co}}')::text $q$, 'error:permission denied');
select pg_temp.t('e1', 'tidy: my_access still shows features', $q$ select (public.my_access() -> 'company' -> 'features') is not null $q$);
select pg_temp.t('e1', 'tidy: feature checks still work', $q$ select public.has_feature('attendance', '{{co}}')::text $q$);

-- ============================================================== owner screens
select pg_temp.t('owner', 'owner: list companies', $q$ select count(*) >= 1 from public.list_companies() where id = '{{co}}' $q$);
select pg_temp.t('owner', 'owner: change company features', $q$ select (public.update_company('{{co}}', 'Demo Test Company', 'active', '{{pkg}}', '{"birthdays": false}'::jsonb, 100, false)).id::text $q$);
select pg_temp.t('owner', 'owner: list packages', $q$ select count(*) >= 1 from public.list_packages() $q$);
select pg_temp.t('owner', 'owner: add and delete a spare package', $q$ select (public.save_package(null, 'Spare test package', null, 0, 'INR', 'flat', 'monthly', 10, '{}'::jsonb, true, 100)).id::text $q$, 'ok', 'pkg2');
select pg_temp.t('owner', 'owner: delete the spare package', $q$ select public.delete_package('{{pkg2}}')::text $q$);
select pg_temp.t('owner', 'owner: product name and logo', $q$ select (public.platform_branding())::text $q$);
select pg_temp.t('owner', 'owner: save product name', $q$ select (public.save_platform_branding('Demo HRMS name', null))::text $q$);
select pg_temp.t('owner', 'owner: billing list', $q$ select count(*) >= 1 from public.list_billing() where id = '{{co}}' $q$);
select pg_temp.t('owner', 'owner: extend trial', $q$ select (public.extend_trial('{{co}}', 7)).id::text $q$);
select pg_temp.t('owner', 'owner: seller details', $q$ select public.save_seller_details('Demo Seller', 'Pune', null, '27')::text $q$);
select pg_temp.t('owner', 'owner: invoice seller', $q$ select (public.invoice_seller())::text $q$);
select pg_temp.t('admin', 'admin: billing details', $q$ select (public.update_billing_profile('Demo Test Company Pvt Ltd', '27', null, null)).id::text $q$);
select pg_temp.t('owner', 'owner: mark paid (makes an invoice)', $q$ select (public.mark_paid('{{co}}', 1000, 1, 'TEST-REF', null)).id::text $q$);
select pg_temp.t('admin', 'admin: sees own invoices', $q$ select count(*) >= 1 from public.saas_invoices $q$);
select pg_temp.t('hr', 'HR: cannot add companies', $q$ select (public.create_company('X', 'x-co', 'X Y', 'xy@demo-hrms.test', 'X1', '{{pkg}}'::uuid, '{}', 10))::text $q$, 'error:owner');

-- ============================================================== SQL support login (21 Dec)
-- A demo SQL support login reads through the support views, sends change scripts, and only an
-- HR Admin of the main company or the HRMS owner can approve, reject or undo them.
-- test helpers: act as the demo support login, and break / mend the safe runner on purpose
create or replace function pg_temp.grant_support_login() returns boolean language plpgsql as $f$
begin
  execute format('grant sql_demosupport to %I with inherit false, set true', current_user);
  return true;
end $f$;
create or replace function pg_temp.alter_runner(p_break boolean) returns boolean language plpgsql as $f$
begin
  execute 'grant usage on schema support_run to hrms_sql_runner';
  execute 'set local role hrms_sql_runner';
  if p_break then execute 'alter function support_run.exec(text) security invoker';
  else execute 'alter function support_run.exec(text) security definer'; end if;
  execute 'reset role';
  execute 'revoke usage on schema support_run from hrms_sql_runner';
  return true;
end $f$;
select pg_temp.t('db', 'SQL support: demo login made', $q$ select support_admin.add_login('demosupport', 'Demo Support') like 'Login sql_demosupport made%' $q$);
select pg_temp.t('db', 'SQL support: test may act as the demo login', $q$ select pg_temp.grant_support_login() $q$);
select pg_temp.t('db', 'SQL support: login has no special powers', $q$
  select rolcanlogin and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb from pg_roles where rolname = 'sql_demosupport' $q$);
select pg_temp.t('db', 'SQL support: login is a support login', $q$ select support_admin.is_support_login('sql_demosupport') and not support_admin.is_support_login('authenticated') $q$);
select pg_temp.t('db', 'SQL support: no PAN, Aadhaar, bank or IFSC column in the support views', $q$
  select not exists (select 1 from information_schema.columns where table_schema = 'support'
                      and column_name in ('pan', 'aadhaar', 'bank_account', 'ifsc', 'pan_enc', 'aadhaar_enc', 'bank_account_enc', 'ifsc_enc', 'pan_hash')) $q$);
select pg_temp.t('db', 'SQL support: no view of logs, billing, push keys or email log', $q$
  select not exists (select 1 from information_schema.views where table_schema = 'support'
                      and table_name in ('access_log', 'audit_logs', 'outbox', 'push_subscriptions', 'saas_invoices', 'platform_admins', 'platform_settings')) $q$);

select pg_temp.t('support', 'SQL support: reads staff through the support view (PAN masked)', $q$
  select count(*) = 1 from support.employees where email = 'staff1@demo-hrms.test' and pan_masked = 'ABC****34F' and bank_last4 = '9012' $q$);
select pg_temp.t('support', 'SQL support: reads attendance and leave', $q$ select count(*) >= 0 from support.attendance a join support.leave_requests l on l.employee_id = a.employee_id $q$);
select pg_temp.t('db', 'SQL support: the read is logged with the exact SQL', $q$
  select count(*) >= 1 from support_admin.read_log where db_user = 'sql_demosupport' and table_name = 'employees' and query like '%staff1@demo-hrms.test%' $q$);
select pg_temp.t('db', 'SQL support: a join logs each table once', $q$
  select count(*) = 1 from support_admin.read_log where db_user = 'sql_demosupport' and table_name = 'leave_requests' $q$);
select pg_temp.t('support', 'SQL support: cannot read the real staff table', $q$ select count(*)::text from public.employees $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot read the email log', $q$ select count(*)::text from public.outbox $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot read the Vault key', $q$ select count(*)::text from vault.decrypted_secrets $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot read sign-ins', $q$ select count(*)::text from auth.users $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot change a table directly', $q$
  with x as (update public.holidays set name = 'x' returning 1) select count(*)::text from x $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot read the read log', $q$ select count(*)::text from support_admin.read_log $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot read the saved before/after rows', $q$ select count(*)::text from support_admin.change_rows $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot run a script directly', $q$ select support_run.exec('delete from public.holidays')::text $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot approve', $q$ select public.support_change_decide(1, true, null)::text $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot add a request already approved', $q$
  with x as (insert into support_admin.change_requests (sql_text, reason, status) values ('delete from public.holidays', 'trying it', 'pending') returning 1) select count(*)::text from x $q$, 'error:permission denied');
select pg_temp.t('support', 'SQL support: cannot make a login', $q$ select support_admin.add_login('sneaky', 'Sneaky')::text $q$, 'error:permission denied');

-- scripts that are refused when sent
select pg_temp.t('support', 'SQL support: DROP refused', $q$ select support.submit_change('drop table public.holidays', 'Testing a refusal') ->> 'problem' like 'Each statement must be%' $q$);
select pg_temp.t('support', 'SQL support: SELECT-only script refused', $q$ select support.submit_change('select * from public.employees', 'Testing a refusal') ->> 'problem' like 'Each statement must be%' $q$);
select pg_temp.t('support', 'SQL support: outside web call refused', $q$
  select support.submit_change('update public.employees set address = net.http_get(''x'')::text where email = ''staff1@demo-hrms.test''', 'Testing a refusal') ->> 'problem' like 'Not allowed%' $q$);
select pg_temp.t('support', 'SQL support: role change refused', $q$
  select support.submit_change('update public.employees set role = ''admin'' where email = ''staff1@demo-hrms.test''', 'Testing a refusal') ->> 'problem' like 'Not allowed%' $q$);
select pg_temp.t('support', 'SQL support: payroll access switch refused', $q$
  select support.submit_change('update public.employees set payroll_access = true where email = ''staff1@demo-hrms.test''', 'Testing a refusal') ->> 'problem' like '%permission denied%' $q$);
select pg_temp.t('support', 'SQL support: copying encrypted PAN refused', $q$
  select support.submit_change('update public.employees set address = encode(pan_enc, ''hex'') where email = ''staff1@demo-hrms.test''', 'Testing a refusal') ->> 'problem' like '%permission denied%' $q$);
select pg_temp.t('support', 'SQL support: deleting audit logs refused', $q$
  select support.submit_change('delete from public.audit_logs', 'Testing a refusal') ->> 'problem' like '%permission denied%' $q$);
select pg_temp.t('support', 'SQL support: deleting staff refused', $q$
  select support.submit_change('delete from public.employees where email = ''staff5@demo-hrms.test''', 'Testing a refusal') ->> 'problem' like '%permission denied%' $q$);
select pg_temp.t('support', 'SQL support: a script that changes nothing refused', $q$
  select support.submit_change('update public.holidays set name = ''x'' where false', 'Testing a refusal') ->> 'problem' = 'The script changes no rows.' $q$);
select pg_temp.t('support', 'SQL support: a reason is needed', $q$ select support.submit_change('update public.holidays set name = ''x''', '')::text $q$, 'error');
select pg_temp.t('db', 'SQL support: refused scripts saved as not accepted, never run', $q$
  select count(*) = 9 and bool_and(status = 'invalid') from support_admin.change_requests where requested_by = 'sql_demosupport' $q$);

-- a script that is accepted, approved and undone
select pg_temp.t('db', 'SQL support: start from a known job title', $q$ with x as (update public.employees set designation = 'Analyst' where email = 'staff1@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('support', 'SQL support: send an update (tried and rolled back)', $q$
  select (support.submit_change('update public.employees set designation = ''Senior Analyst'' where email = ''staff1@demo-hrms.test''',
                                'Promotion letter dated today') ->> 'id') $q$, 'ok', 'chg1');
select pg_temp.t('db', 'SQL support: nothing changed before approval', $q$ select designation = 'Analyst' from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'SQL support: waiting, with the rows it would change', $q$
  select status = 'pending' and preview -> 'counts' ->> 'employees update' = '1'
     and preview -> 'sample' -> 0 -> 'after' ->> 'designation' = 'Senior Analyst' and preview -> 'sample' -> 0 -> 'after' ? 'pan_enc' = false
    from support_admin.change_requests where id = {{chg1}} $q$);
select pg_temp.t('support', 'SQL support: sees own request and its status', $q$ select status = 'pending' from support.change_requests where id = {{chg1}} $q$);
select pg_temp.t('hr', 'SQL support: General HR cannot see the requests', $q$ select public.support_change_list()::text $q$, 'error');
select pg_temp.t('mgr', 'SQL support: manager cannot approve', $q$ select public.support_change_decide({{chg1}}, true, null)::text $q$, 'error:Only an HR Admin');
select pg_temp.t('admin', 'SQL support: an admin of another company cannot approve', $q$ select public.support_change_decide({{chg1}}, true, null)::text $q$, 'error:main company');
select pg_temp.t('db', 'SQL support: an HR Admin of the main company', $q$
  with e as (insert into public.employees (emp_code, full_name, email, joining_date, role, company_id)
             select 'DMA1', 'Mia Main Admin', 'mainadmin@demo-hrms.test', '2026-01-01', 'admin', id from public.companies where is_default returning 1),
       u as (select 1)
  select count(*) = 1 from e $q$);
select pg_temp.t('db', 'SQL support: main HR Admin login', $q$
  with u as (insert into auth.users (id, email) values ('d0000000-0000-4000-8000-0000000000c1', 'mainadmin@demo-hrms.test') returning id) select id::text from u $q$, 'ok', 'mainadm');
select pg_temp.t('db', 'SQL support: preview names the company it touches', $q$ select preview -> 'companies' = '["Demo Test Company"]'::jsonb from support_admin.change_requests where id = {{chg1}} $q$);
select pg_temp.t('mainadm', 'SQL support: main HR Admin cannot approve another company''s change', $q$ select public.support_change_decide({{chg1}}, true, null)::text $q$, 'error:only the HRMS owner');
select pg_temp.t('db', 'SQL support: so it still waits, nothing changed', $q$
  select r.status = 'pending' and e.designation = 'Analyst' from support_admin.change_requests r, public.employees e where r.id = {{chg1}} and e.email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('owner', 'SQL support: owner lists the request', $q$ select count(*) = 1 from json_array_elements(public.support_change_list()) x where (x ->> 'id')::bigint = {{chg1}} and x ->> 'status' = 'pending' $q$);
select pg_temp.t('owner', 'SQL support: owner approves, it runs', $q$ select public.support_change_decide({{chg1}}, true, 'OK') ->> 'status' = 'applied' $q$);
select pg_temp.t('db', 'SQL support: the change is made', $q$ select designation = 'Senior Analyst' from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('db', 'SQL support: before and after kept', $q$
  select count(*) = 1 and bool_and(old_row ->> 'designation' = 'Analyst' and new_row ->> 'designation' = 'Senior Analyst')
    from support_admin.change_rows where request_id = {{chg1}} and phase = 'apply' $q$);
select pg_temp.t('db', 'SQL support: approval in the audit log', $q$ select count(*) = 1 from public.audit_logs where action = 'support.change_applied' and target_id = '{{chg1}}' $q$);
select pg_temp.t('owner', 'SQL support: cannot approve twice', $q$ select public.support_change_decide({{chg1}}, true, null)::text $q$, 'error:not waiting');
select pg_temp.t('owner', 'SQL support: undo puts it back', $q$ select public.support_change_undo({{chg1}}) ->> 'rows_put_back' = '1' $q$);
select pg_temp.t('db', 'SQL support: back to the old value', $q$ select designation = 'Analyst' from public.employees where email = 'staff1@demo-hrms.test' $q$);
select pg_temp.t('support', 'SQL support: sees it was undone', $q$ select status = 'undone' from support.change_requests where id = {{chg1}} $q$);

-- insert, delete and their undo (holidays have a two-part key, attendance a generated id)
select pg_temp.t('support', 'SQL support: send an insert', $q$
  select (support.submit_change('insert into public.holidays (date, name, company_id) select date ''{{in_20}}'', ''Demo SQL holiday'', id from public.companies where code = ''demo-test-co''',
                                'Holiday missed by HR') ->> 'id') $q$, 'ok', 'chg2');
select pg_temp.t('owner', 'SQL support: insert approved', $q$ select public.support_change_decide({{chg2}}, true, null) ->> 'status' = 'applied' $q$);
select pg_temp.t('db', 'SQL support: holiday added', $q$ select count(*) = 1 from public.holidays where name = 'Demo SQL holiday' $q$);
select pg_temp.t('support', 'SQL support: send a delete', $q$
  select (support.submit_change('delete from public.holidays where name = ''Demo SQL holiday''', 'Holiday added by mistake') ->> 'id') $q$, 'ok', 'chg3');
select pg_temp.t('owner', 'SQL support: delete approved', $q$ select public.support_change_decide({{chg3}}, true, null) ->> 'status' = 'applied' $q$);
select pg_temp.t('db', 'SQL support: holiday gone', $q$ select count(*) = 0 from public.holidays where name = 'Demo SQL holiday' $q$);
select pg_temp.t('owner', 'SQL support: insert cannot be undone while its row is gone', $q$ select public.support_change_undo({{chg2}})::text $q$, 'error:changed again');
select pg_temp.t('owner', 'SQL support: undo the delete', $q$ select public.support_change_undo({{chg3}}) ->> 'rows_put_back' = '1' $q$);
select pg_temp.t('db', 'SQL support: holiday back', $q$ select count(*) = 1 from public.holidays where name = 'Demo SQL holiday' $q$);
select pg_temp.t('owner', 'SQL support: undo the insert', $q$ select public.support_change_undo({{chg2}}) ->> 'rows_put_back' = '1' $q$);
select pg_temp.t('db', 'SQL support: holiday removed again', $q$ select count(*) = 0 from public.holidays where name = 'Demo SQL holiday' $q$);
select pg_temp.t('support', 'SQL support: delete a punch (generated id)', $q$
  select (support.submit_change('delete from public.attendance where id = (select min(a.id) from public.attendance a join public.employees e on e.id = a.employee_id where e.email = ''staff1@demo-hrms.test'')',
                                'Duplicate punch') ->> 'id') $q$, 'ok', 'chg4');
select pg_temp.t('owner', 'SQL support: punch delete approved', $q$ select public.support_change_decide({{chg4}}, true, null) ->> 'status' = 'applied' $q$);
select pg_temp.t('owner', 'SQL support: punch delete undone', $q$ select (public.support_change_undo({{chg4}}) ->> 'rows_put_back') = '1' $q$);
select pg_temp.t('db', 'SQL support: same punch back, same id', $q$
  select exists (select 1 from public.attendance where id = (select (old_row ->> 'id')::bigint from support_admin.change_rows where request_id = {{chg4}} and phase = 'apply' and table_name = 'attendance')) $q$);

-- undo refused after a later edit; reject; a script changed after its check
select pg_temp.t('support', 'SQL support: send another update', $q$
  select (support.submit_change('update public.employees set department = ''Research'' where email = ''staff2@demo-hrms.test''', 'Team move') ->> 'id') $q$, 'ok', 'chg5');
select pg_temp.t('owner', 'SQL support: approved', $q$ select public.support_change_decide({{chg5}}, true, null) ->> 'status' = 'applied' $q$);
select pg_temp.t('admin', 'SQL support: HR edits the same person afterwards', $q$ with x as (update public.employees set department = 'Sales' where email = 'staff2@demo-hrms.test' returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('owner', 'SQL support: undo refused, later edit kept', $q$ select public.support_change_undo({{chg5}})::text $q$, 'error:changed again');
select pg_temp.t('db', 'SQL support: later edit still there', $q$ select department = 'Sales' from public.employees where email = 'staff2@demo-hrms.test' $q$);
select pg_temp.t('support', 'SQL support: send one to reject', $q$
  select (support.submit_change('update public.employees set mobile = ''9999999999'' where email = ''staff3@demo-hrms.test''', 'Number update') ->> 'id') $q$, 'ok', 'chg6');
select pg_temp.t('owner', 'SQL support: reject needs a reason', $q$ select public.support_change_decide({{chg6}}, false, '')::text $q$, 'error:reason');
select pg_temp.t('owner', 'SQL support: rejected', $q$ select public.support_change_decide({{chg6}}, false, 'Ask the employee to update it') ->> 'status' = 'rejected' $q$);
select pg_temp.t('db', 'SQL support: rejected one never ran', $q$ select mobile is distinct from '9999999999' from public.employees where email = 'staff3@demo-hrms.test' $q$);
select pg_temp.t('support', 'SQL support: send one to tamper with', $q$
  select (support.submit_change('update public.employees set mobile = ''8888888888'' where email = ''staff3@demo-hrms.test''', 'Number update') ->> 'id') $q$, 'ok', 'chg7');
select pg_temp.t('db', 'SQL support: script swapped after its check', $q$
  with x as (update support_admin.change_requests set sql_text = 'delete from public.holidays' where id = {{chg7}} returning 1) select count(*) = 1 from x $q$);
select pg_temp.t('owner', 'SQL support: swapped script not run', $q$ select public.support_change_decide({{chg7}}, true, null)::text $q$, 'error:changed after it was checked');
select pg_temp.t('support', 'SQL support: send a script that fails at approval', $q$
  select (support.submit_change('update public.employees set mobile = ''7777777777'' where email = ''staff4@demo-hrms.test''', 'Number update') ->> 'id') $q$, 'ok', 'chg8');
select pg_temp.t('db', 'SQL support: the safe runner is altered', $q$ select pg_temp.alter_runner(true) $q$);
select pg_temp.t('owner', 'SQL support: altered runner refuses to run', $q$ select public.support_change_decide({{chg8}}, true, null) ->> 'error' like '%safe runner has been changed%' $q$);
select pg_temp.t('db', 'SQL support: put the runner back', $q$ select pg_temp.alter_runner(false) $q$);
select pg_temp.t('db', 'SQL support: failed one changed nothing', $q$
  select e.mobile is distinct from '7777777777' and r.status = 'failed' from public.employees e, support_admin.change_requests r where e.email = 'staff4@demo-hrms.test' and r.id = {{chg8}} $q$);
select pg_temp.t('support', 'SQL support: send a change for the main company only', $q$
  select (support.submit_change('insert into public.holidays (date, name, company_id) select date ''2031-03-03'', ''Main SQL holiday'', id from public.companies where is_default',
                                'Holiday for the main company') ->> 'id') $q$, 'ok', 'chg9');
select pg_temp.t('mainadm', 'SQL support: main HR Admin approves own company''s change', $q$ select public.support_change_decide({{chg9}}, true, null) ->> 'status' = 'applied' $q$);
select pg_temp.t('mainadm', 'SQL support: and can undo it', $q$ select public.support_change_undo({{chg9}}) ->> 'rows_put_back' = '1' $q$);
select pg_temp.t('db', 'SQL support: main company holiday gone again', $q$ select count(*) = 0 from public.holidays where name = 'Main SQL holiday' $q$);
select pg_temp.t('db', 'SQL support: switch the login off', $q$ select support_admin.remove_login('demosupport') like 'Login sql_demosupport switched off%' $q$);
select pg_temp.t('db', 'SQL support: login can no longer sign in', $q$ select not rolcanlogin from pg_roles where rolname = 'sql_demosupport' $q$);

-- ============================================================== scheduled jobs
select pg_temp.t('db', 'job: missed punch-in alerts run', $q$ select public.notify_missed_punchins(now())::text $q$);
select pg_temp.t('db', 'job: missed punch-out alerts run', $q$ select public.notify_missed_punchouts()::text $q$);
select pg_temp.t('db', 'job: hidden-log clean-up runs', $q$ select public.purge_hidden_logs()::text $q$);

-- ============================================================== result
-- (In the local test run the next step stops with an error when anything failed.)
-- @local-only (the live run replaces everything below with: select ... from t_res; rollback;)
select who || ' | ' || label || ' | ' || detail from t_res where outcome = 'FAIL' order by n;
do $$ declare f int; o int; begin
  select count(*) filter (where outcome = 'FAIL'), count(*) filter (where outcome = 'ok') into f, o from t_res;
  if f > 0 then raise exception 'FAIL: % of % feature checks failed (listed above)', f, f + o; end if;
  raise notice 'ok: all % feature checks passed', o;
end $$;
