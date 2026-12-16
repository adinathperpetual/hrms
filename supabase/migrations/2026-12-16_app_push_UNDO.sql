-- Undo 2026-12-16_app_push.sql: removes app devices and puts the table back as it was.
drop function if exists public.save_app_push_token(text, text);
delete from public.push_subscriptions where kind = 'fcm';
alter table public.push_subscriptions drop constraint if exists push_subscriptions_kind_chk;
alter table public.push_subscriptions drop column if exists kind;
alter table public.push_subscriptions alter column p256dh set not null;
alter table public.push_subscriptions alter column auth set not null;
