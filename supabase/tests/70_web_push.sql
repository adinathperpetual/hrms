-- Tests for phone and desktop alerts (web push), 12 Dec 2026. Runs after 60 (uses company Eta).
-- Supabase's secret store (Vault) and web request helper (pg_net) are replaced by small
-- stand-ins here, so we can see exactly what the database would hand to the sender.
\set ON_ERROR_STOP 1
set client_min_messages = notice;
create or replace function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('role', 'none', false);
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  select set_config('role', case when p is null then 'none' else 'authenticated' end, false) $$;
create or replace function pg_temp.ok(c boolean, msg text) returns void language plpgsql as $$
begin if not coalesce(c, false) then raise exception 'FAIL: %', msg; end if; raise notice 'ok: %', msg; end $$;
create or replace function pg_temp.fails(q text, msg text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then raise notice 'ok: %', msg; return; end;
  raise exception 'FAIL: % (it was allowed)', msg;
end $$;

select pg_temp.as_user(null);
-- Before the keys are set up, the app hides the switch.
select pg_temp.ok(public.push_public_key() is null, 'no key yet: the switch stays hidden');

-- Stand-ins for Vault and pg_net.
create schema if not exists vault;
create table vault.secrets (name text primary key, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create function vault.create_secret(p_secret text, p_name text) returns uuid
language sql as $$ insert into vault.secrets values (p_name, p_secret); select gen_random_uuid() $$;
-- One-time setup: the sender's address and contact; the password is made inside the database.
select pg_temp.ok(public.push_setup('https://example.test/functions/v1/send-push', 'https://example.test/hrms/') = 'ready', 'setup runs');
select pg_temp.ok((select length(decrypted_secret) from vault.decrypted_secrets where name = 'hrms_push_hook') = 64, 'a 64-character random password was made');
select set_config('test.hook', (select decrypted_secret from vault.decrypted_secrets where name = 'hrms_push_hook'), false) \g /dev/null
select public.push_setup('https://example.test/functions/v1/send-push', 'https://example.test/hrms/') \g /dev/null
select pg_temp.ok((select decrypted_secret from vault.decrypted_secrets where name = 'hrms_push_hook') = current_setting('test.hook'), 'running setup again keeps the same password');
select pg_temp.fails($$ select public.push_setup('http://insecure.test', 'x') $$, 'setup refuses a non-https sender');
select pg_temp.ok(public.push_public_key() is null, 'still no signing key until the sender makes one');
-- The sender makes its keys; a second attempt changes nothing.
set role service_role;
select public.push_store_keys('PUBLICKEY', 'PRIVATEKEY') \g /dev/null
select public.push_store_keys('OTHERPUB', 'OTHERPRIV') \g /dev/null
reset role;
select pg_temp.ok((select decrypted_secret from vault.decrypted_secrets where name = 'hrms_push_private') = 'PRIVATEKEY', 'the first keys are kept');
create schema if not exists net;
create table net.calls (url text, body jsonb, headers jsonb);
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint
language sql as $$ insert into net.calls values (url, body, headers); select 1::bigint $$;

-- Staff can read the public key, but not the private one.
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select pg_temp.ok(public.push_public_key() = 'PUBLICKEY', 'staff get the public key');
select pg_temp.fails($$ select public.push_sender_config() $$, 'staff cannot read the private key');
select pg_temp.fails($$ select public.push_store_keys('a', 'b') $$, 'staff cannot replace the keys');
select pg_temp.fails($$ select public.push_setup('https://evil.test', 'https://evil.test') $$, 'staff cannot run the setup');
select pg_temp.fails($$ select * from public.push_subscriptions $$, 'staff cannot read the devices table');
select pg_temp.fails($$ select public.save_push_subscription('http://insecure.test/x', 'k', 'a') $$, 'a non-https address is refused');

-- An alert for someone with no device turned on: nothing is sent.
select pg_temp.as_user(null);
insert into notifications (employee_id, title, body) values ('33333333-0000-0000-0000-0000000000e2', 'Before', 'no device yet');
select pg_temp.ok((select count(*) from net.calls) = 0, 'no device: nothing handed to the sender');

-- Ezra turns alerts on for his phone.
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select public.save_push_subscription('https://push.example.test/abc', 'P256', 'AUTH', 'Chrome on Android') \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select employee_id from push_subscriptions where endpoint = 'https://push.example.test/abc') = '33333333-0000-0000-0000-0000000000e2', 'the device is saved for Ezra');
select pg_temp.ok((select company_id from push_subscriptions where endpoint = 'https://push.example.test/abc') = '33333333-0000-0000-0000-000000000001', 'with his company');

-- A new alert for Ezra is handed to the sender, with the password.
insert into notifications (employee_id, title, body) values ('33333333-0000-0000-0000-0000000000e2', 'You missed your punch-out', 'test');
select pg_temp.ok((select count(*) from net.calls) = 1, 'the alert is handed to the sender');
select pg_temp.ok((select headers->>'x-hrms-push' from net.calls) = current_setting('test.hook'), 'with the sender''s password');
select pg_temp.ok((select (body->>'id')::bigint from net.calls) = (select max(id) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2'), 'and the alert''s number');
-- An alert for someone else (HR, no device) is not sent.
insert into notifications (employee_id, title, body) values ('33333333-0000-0000-0000-0000000000e1', 'Not Ezra', 'x');
select pg_temp.ok((select count(*) from net.calls) = 1, 'other people''s alerts are not sent to Ezra''s device');

-- If the sender can't be reached, the alert is still saved.
drop function net.http_post(text, jsonb, jsonb, int);
insert into notifications (employee_id, title, body) values ('33333333-0000-0000-0000-0000000000e2', 'Still saved', 'x');
select pg_temp.ok((select count(*) from notifications where title = 'Still saved') = 1, 'a push problem never stops the alert');
create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint
language sql as $$ insert into net.calls values (url, body, headers); select 1::bigint $$;

-- The test button: one alert to himself, at most one a minute.
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select public.send_test_push() \g /dev/null
select pg_temp.fails($$ select public.send_test_push() $$, 'a second test within a minute is refused');
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from notifications where employee_id = '33333333-0000-0000-0000-0000000000e2' and title = 'Test alert') = 1, 'the test alert is under his bell');
select pg_temp.ok((select count(*) from net.calls) = 2, 'and is handed to the sender');

-- The same phone signed in as HR moves to HR; Ezra stops getting alerts on it.
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select public.save_push_subscription('https://push.example.test/abc', 'P256', 'AUTH', 'Chrome on Android') \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select employee_id from push_subscriptions where endpoint = 'https://push.example.test/abc') = '33333333-0000-0000-0000-0000000000e1', 'a shared phone moves to whoever signed in');

-- Ezra can't remove HR's device; HR can remove their own (as on sign-out).
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a2');
select public.delete_push_subscription('https://push.example.test/abc') \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from push_subscriptions) = 1, 'someone else cannot remove the device');
select pg_temp.as_user('33333333-0000-0000-0000-0000000000a1');
select public.delete_push_subscription('https://push.example.test/abc') \g /dev/null
select pg_temp.as_user(null);
select pg_temp.ok((select count(*) from push_subscriptions) = 0, 'signing out removes the device');

-- Only the sender can read the private key.
set role service_role;
select pg_temp.ok((select public.push_sender_config()->>'hrms_push_private') = 'PRIVATEKEY', 'the sender can read the private key');
reset role;

drop schema net cascade;
drop schema vault cascade;
