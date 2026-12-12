-- Packages test (local Postgres, after step 3 + step 4). Stops at the first failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false) $$;
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;

-- every existing company got the Standard package, with all features on
select pg_temp.ok((select count(*) from companies where package_id is null) = 0, 'every company has a package');
select pg_temp.ok((select bool_and(v::boolean) from companies c, jsonb_each_text(company_features(c.id)) e(k, v) where k <> 'own_login_page'), 'Standard keeps every feature on (the own sign-in page is an extra that starts off)');

-- an owner
insert into platform_admins (email) values ('owner@saas.test');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000aa', 'owner@saas.test');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000aa');
set role authenticated;

-- owner creates a Basic package: no payroll, limit 2 staff, Rs 49 per staff
select set_config('t.basic', (save_package(null, 'Basic', 'Attendance and leave', 49, 'INR', 'per_employee', 'monthly', 2,
       feature_list() || '{"payroll": false, "payslip_emails": false}'::jsonb, true, 2)).id::text, false) \g /dev/null
select pg_temp.ok((select count(*) from list_packages()) = 2, 'owner sees 2 packages');
do $$ begin perform save_package(null, 'basic', '', 1, 'INR', 'flat', 'monthly', null, '{}', true, 0); raise exception 'FAIL: duplicate name';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: duplicate package name refused'; end $$;

-- company on Basic, with one override: birthdays off
select set_config('t.co', ((create_company('Acme Ltd', 'acme', 'Asha Admin', 'asha@acme.test', 'A001',
       current_setting('t.basic')::uuid, '{"birthdays": false}'::jsonb, null)) -> 'company' ->> 'id'), false) \g /dev/null
select pg_temp.ok((select features ->> 'payroll' from list_companies() where code = 'acme') = 'false', 'Acme: payroll off from package');
select pg_temp.ok((select features ->> 'birthdays' from list_companies() where code = 'acme') = 'false', 'Acme: birthdays off by override');
select pg_temp.ok((select features ->> 'leave' from list_companies() where code = 'acme') = 'true', 'Acme: leave on from package');
select pg_temp.ok((select max_employees from list_companies() where code = 'acme') = 2, 'Acme: staff limit 2 from package');
select pg_temp.ok((select price from list_companies() where code = 'acme') = 49, 'Acme: price = 49 x 1 active staff');

-- owner ticks payroll in Basic: Acme gets it at once (no change to Acme itself)
select save_package(current_setting('t.basic')::uuid, 'Basic', 'Attendance and leave', 49, 'INR', 'per_employee', 'monthly', 2,
       feature_list() || '{"payslip_emails": false}'::jsonb, true, 2) \g /dev/null
select pg_temp.ok((select features ->> 'payroll' from list_companies() where code = 'acme') = 'true', 'package change reaches Acme');

-- override replaced with {}: Acme follows the package exactly
select update_company(current_setting('t.co')::uuid, p_features => '{}'::jsonb) \g /dev/null
select pg_temp.ok((select features ->> 'birthdays' from list_companies() where code = 'acme') = 'true', 'clearing overrides follows package');

-- a package in use can't be deleted
do $$ begin perform delete_package(current_setting('t.basic')::uuid); raise exception 'FAIL: deleted a package in use';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: package in use cannot be deleted'; end $$;
reset role;

-- Acme admin signs up; staff limit 2 from the package
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000bb', 'asha@acme.test');
update employees set user_id = '00000000-0000-0000-0000-0000000000bb' where email = 'asha@acme.test';
insert into employees (company_id, emp_code, full_name, email, joining_date) values (current_setting('t.co')::uuid, 'A002', 'Bala', 'bala@acme.test', current_date);
do $$ begin
  insert into employees (company_id, emp_code, full_name, email, joining_date) values (current_setting('t.co')::uuid, 'A003', 'Chitra', 'c@acme.test', current_date);
  raise exception 'FAIL: third staff allowed';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: package staff limit enforced (%)', sqlerrm; end $$;

-- staff of Acme: my_access shows the package and switches; they can't read packages
select pg_temp.as_user('00000000-0000-0000-0000-0000000000bb');
set role authenticated;
select pg_temp.ok((select (my_access() -> 'company' ->> 'plan')) = 'Basic', 'Acme admin sees package Basic');
select pg_temp.ok((select (my_access() -> 'company' -> 'features' ->> 'payslip_emails')) = 'false', 'Acme admin: payslip emails off');
select pg_temp.ok(not has_feature('payslip_emails'), 'has_feature follows package');
do $$ begin perform list_packages(); raise exception 'FAIL: staff saw packages';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: staff cannot see packages'; end $$;
do $$ begin perform 1 from packages; raise exception 'FAIL: staff read packages table';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: packages table closed to staff'; end $$;
do $$ begin perform save_package(null, 'Hack', '', 0, 'INR', 'flat', 'monthly', null, '{}', true, 0); raise exception 'FAIL: staff made a package';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'ok: staff cannot make packages'; end $$;
reset role;
select '-- all package checks passed' as result;
