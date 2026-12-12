-- Undo 2026-12-12_web_push.sql: stops phone and desktop alerts. Alerts under the bell keep working.
-- The keys in Vault are left in place (harmless on their own); remove them in the Supabase
-- dashboard under Vault if wanted: hrms_push_public, hrms_push_private, hrms_push_subject,
-- hrms_push_hook, hrms_push_url. The web request helper (pg_net) is left switched on.
drop trigger if exists hrms_push_on_alert on public.notifications;
drop function if exists public.push_on_alert();
drop function if exists public.push_sender_config();
drop function if exists public.push_store_keys(text, text);
drop function if exists public.push_setup(text, text);
drop function if exists public.send_test_push();
drop function if exists public.delete_push_subscription(text);
drop function if exists public.save_push_subscription(text, text, text, text);
drop function if exists public.push_public_key();
drop table if exists public.push_subscriptions;
