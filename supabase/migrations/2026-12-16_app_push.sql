-- Alerts in the Android app (Firebase Cloud Messaging), next to the website's web push.
-- An app device is kept in push_subscriptions with kind 'fcm' and endpoint 'fcm:<Firebase token>'.
-- The sender (send-push) delivers to it through Firebase when the secret FCM_SERVICE_ACCOUNT is set.
-- Install after 2026-12-16_compliance.sql. Undo: 2026-12-16_app_push_UNDO.sql
alter table public.push_subscriptions add column if not exists kind text not null default 'web';
alter table public.push_subscriptions drop constraint if exists push_subscriptions_kind_chk;
alter table public.push_subscriptions add constraint push_subscriptions_kind_chk check (kind in ('web','fcm'));
alter table public.push_subscriptions alter column p256dh drop not null;
alter table public.push_subscriptions alter column auth drop not null;

-- The app saves its Firebase token for whoever is signed in (a phone moves to the new person).
create or replace function public.save_app_push_token(p_token text, p_device text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := public.current_employee_id();
begin
  if v_me is null then raise exception 'Not signed in as a staff member'; end if;
  if p_token is null or length(p_token) not between 20 and 4096 or p_token !~ '^[A-Za-z0-9_:-]+$' then
    raise exception 'This phone gave a token the HRMS cannot use';
  end if;
  insert into public.push_subscriptions (employee_id, company_id, endpoint, kind, user_agent)
  values (v_me, public.current_company_id(), 'fcm:' || p_token, 'fcm', left(p_device, 300))
  on conflict (endpoint) do update set employee_id = excluded.employee_id, company_id = excluded.company_id, kind = 'fcm', user_agent = excluded.user_agent;
end $$;
revoke all on function public.save_app_push_token(text, text) from public, anon;
grant execute on function public.save_app_push_token(text, text) to authenticated;
-- Turning alerts off in the app uses delete_push_subscription('fcm:' || token).
