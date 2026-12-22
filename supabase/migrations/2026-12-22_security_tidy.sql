-- Security fix 6 (22 Dec 2026): small tidy-ups from the security check.
--   1. Helper functions only the database itself uses can no longer be called from the app or
--      without signing in (trigger helpers, company lock / feature / staff-limit look-ups by id).
--   2. Phone and computer alerts only go to real push services (Google, Mozilla, Microsoft, Apple),
--      not to any web address a signed-in person types in.
--   3. Two functions get a fixed search path (Supabase warning).
--   4. App logins lose table rights they never use: TRUNCATE, TRIGGER, REFERENCES.
--   5. Uploaded files are limited to 20 MB each.
-- Install after 2026-12-22_kyc_masking.sql. Undo: 2026-12-22_security_tidy_UNDO.sql

revoke execute on function public.compliance_fill() from public, anon, authenticated;
revoke execute on function public.employee_kyc_fill() from public, anon, authenticated;
revoke execute on function public.company_locked(uuid) from public, anon, authenticated;
revoke execute on function public.company_features(uuid) from public, anon, authenticated;
revoke execute on function public.company_staff_limit(uuid) from public, anon, authenticated;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_me uuid := public.current_employee_id();
begin
  if v_me is null then raise exception 'Not signed in as a staff member'; end if;
  if p_endpoint !~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com|web\.push\.apple\.com)/'
     or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'This device gave an address the HRMS cannot use';
  end if;
  insert into public.push_subscriptions (employee_id, company_id, endpoint, p256dh, auth, user_agent)
  values (v_me, public.current_company_id(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
     set employee_id = excluded.employee_id, company_id = excluded.company_id,
         p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
end $function$;

alter function public.ip_in_office(inet, cidr[]) set search_path = public, pg_catalog;
alter function public.saturday_kind(date, public.settings) set search_path = public, pg_catalog;

revoke truncate, trigger, references on all tables in schema public from anon, authenticated;

do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit') then
    execute 'update storage.buckets set file_size_limit = 20971520 where id in (''company-docs'', ''proofs'', ''compliance'')';
  end if;
end $$;
