-- 2026-12-12: phone and desktop alerts (web push)
--
-- What this does, in plain words:
--   Every alert that lands under the bell (a request raised, approved or rejected, a missed
--   punch-in or punch-out, an update from HR) is also sent to the person's phone or computer,
--   so it shows even when the HRMS is closed. Each person turns this on per device, from the
--   bell or the banner on Home; the browser asks them to allow notifications first.
--
--   1. push_subscriptions: one row per device that has alerts turned on. Nobody can read this
--      table directly; the app only adds or removes its own device through the functions below.
--   2. The keys that sign the alerts (the "VAPID" keys) and the sender's password are kept in
--      Supabase's locked secret store (Vault), never in the app, this file or anyone's screen:
--      the password is made inside the database by push_setup(), and the sender makes its own
--      signing keys the first time it runs. See the migrations README for the one-time setup.
--   3. When an alert is saved, the database hands it to the sender ("send-push", a small
--      Supabase Edge Function), which delivers it to each of that person's devices and forgets
--      devices that have been switched off or uninstalled.
--   If anything about the push goes wrong, the alert is still saved under the bell as before.

-- The database's built-in web request helper (lets the database call the sender).
-- (Supabase has it; a plain test database doesn't, so a missing helper is only noted here.)
do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then raise notice 'pg_net is not available on this database: %', sqlerrm;
end $$;

-- 1. Devices with alerts turned on ---------------------------------------------------------
create table if not exists public.push_subscriptions (
  id          bigserial primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  company_id  uuid references public.companies(id) on delete cascade,
  endpoint    text not null unique,     -- the browser's own delivery address for this device
  p256dh      text not null,            -- the device's public key (alerts are encrypted to it)
  auth        text not null,            -- the device's shared secret
  user_agent  text,                     -- which browser/phone, so HR can tell devices apart
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz               -- the last time an alert reached it
);
create index if not exists push_subscriptions_emp_idx on public.push_subscriptions (employee_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
-- The sender (running with the service key) reads the devices and removes ones that are gone.
grant select, update, delete on public.push_subscriptions to service_role;

-- The public half of the signing key. The app needs it to turn alerts on; it is safe to share.
create or replace function public.push_public_key() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  return (select decrypted_secret from vault.decrypted_secrets where name = 'hrms_push_public' limit 1);
exception when others then return null;   -- not set up yet: the app simply hides the switch
end $$;
revoke all on function public.push_public_key() from public, anon;
grant execute on function public.push_public_key() to authenticated;

-- Turn alerts on for this device (or move the device to whoever is signed in now).
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.current_employee_id();
begin
  if v_me is null then raise exception 'Not signed in as a staff member'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'This device gave an address the HRMS cannot use';
  end if;
  insert into public.push_subscriptions (employee_id, company_id, endpoint, p256dh, auth, user_agent)
  values (v_me, public.current_company_id(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
     set employee_id = excluded.employee_id, company_id = excluded.company_id,
         p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
end $$;
revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- Turn alerts off for this device (also used when someone signs out).
create or replace function public.delete_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = p_endpoint and employee_id = public.current_employee_id();
$$;
revoke all on function public.delete_push_subscription(text) from public, anon;
grant execute on function public.delete_push_subscription(text) to authenticated;

-- "Send a test alert" button: puts a test alert under the person's own bell, which also goes
-- to their devices. Only to themselves, at most one a minute.
create or replace function public.send_test_push() returns void
language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.current_employee_id();
begin
  if v_me is null then raise exception 'Not signed in as a staff member'; end if;
  if exists (select 1 from public.notifications where employee_id = v_me and title = 'Test alert'
              and created_at > now() - interval '1 minute') then
    raise exception 'A test alert was just sent; wait a minute before sending another';
  end if;
  insert into public.notifications (employee_id, title, body)
  values (v_me, 'Test alert', 'Alerts are working on this device.');
end $$;
revoke all on function public.send_test_push() from public, anon;
grant execute on function public.send_test_push() to authenticated;

-- 2. What the sender needs: the signing keys and its own password. Only the sender can call this.
create or replace function public.push_sender_config() returns json
language plpgsql stable security definer set search_path = public as $$
begin
  return (select json_object_agg(name, decrypted_secret) from vault.decrypted_secrets
           where name in ('hrms_push_public', 'hrms_push_private', 'hrms_push_subject', 'hrms_push_hook'));
end $$;
revoke all on function public.push_sender_config() from public, anon, authenticated;
grant execute on function public.push_sender_config() to service_role;

-- One-time setup (run once per database by whoever sets it up): where the sender lives, and a
-- fresh random password shared by the database and the sender. Nothing secret is shown.
create or replace function public.push_setup(p_url text, p_subject text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if p_url !~ '^https://' or p_subject !~ '^(https://|mailto:)' then raise exception 'Give an https address for the sender and a contact'; end if;
  delete from vault.secrets where name in ('hrms_push_url', 'hrms_push_subject');
  perform vault.create_secret(p_url, 'hrms_push_url');
  perform vault.create_secret(p_subject, 'hrms_push_subject');
  if not exists (select 1 from vault.secrets where name = 'hrms_push_hook') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'hrms_push_hook');
  end if;
  return 'ready';
end $$;
revoke all on function public.push_setup(text, text) from public, anon, authenticated, service_role;

-- The sender stores the signing keys it made, the first time only (later calls change nothing).
create or replace function public.push_store_keys(p_public text, p_private text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from vault.secrets where name = 'hrms_push_private') then return; end if;
  perform vault.create_secret(p_private, 'hrms_push_private');
  perform vault.create_secret(p_public, 'hrms_push_public');
end $$;
revoke all on function public.push_store_keys(text, text) from public, anon, authenticated;
grant execute on function public.push_store_keys(text, text) to service_role;

-- 3. Hand every new alert to the sender, if that person has a device with alerts on --------
create or replace function public.push_on_alert() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_url text; v_hook text;
begin
  if not exists (select 1 from public.push_subscriptions where employee_id = new.employee_id) then return null; end if;
  select decrypted_secret into v_url  from vault.decrypted_secrets where name = 'hrms_push_url'  limit 1;
  select decrypted_secret into v_hook from vault.decrypted_secrets where name = 'hrms_push_hook' limit 1;
  if v_url is null or v_hook is null then return null; end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('id', new.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-hrms-push', v_hook),
    timeout_milliseconds := 10000);
  return null;
exception when others then
  return null;   -- a push problem never stops the alert itself from being saved
end $$;
revoke all on function public.push_on_alert() from public, anon, authenticated;

drop trigger if exists hrms_push_on_alert on public.notifications;
create trigger hrms_push_on_alert after insert on public.notifications
  for each row execute function public.push_on_alert();
