-- UNDO for 2026-12-12_tenant_login.sql
begin;
drop function if exists public.company_for_email(text);
alter table public.settings alter column company_name set default 'Perpetual Capital';
alter table public.settings alter column app_name set default 'Perpetual Capital HRMS';
alter table public.settings alter column onboarding_subject set default 'Welcome to Perpetual Capital';
commit;
