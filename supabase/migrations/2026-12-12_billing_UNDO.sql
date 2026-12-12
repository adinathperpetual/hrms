-- UNDO for 2026-12-12_billing.sql: removes the lock, the billing functions, the invoices
-- (their rows are deleted) and the billing columns on companies and platform_settings.
begin;
do $$
declare t text;
begin
  foreach t in array array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                           'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                           'profile_change_requests','notifications','outbox','letterheads','attendance_regularizations'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists hrms_company_write_guard on public.%I', t);
    end if;
  end loop;
end $$;
drop trigger if exists hrms_audit on public.companies;
drop function if exists public.company_write_guard();
drop function if exists public.company_locked(uuid);
drop function if exists public.list_billing();
drop function if exists public.extend_trial(uuid, int);
drop function if exists public.mark_paid(uuid, numeric, int, text, date);
drop function if exists public.update_billing_profile(text, text, text, uuid);
drop function if exists public.save_seller_details(text, text, text, text);
drop function if exists public.invoice_seller();
drop table if exists public.saas_invoices;
alter table public.companies drop constraint if exists companies_billing_chk;
alter table public.companies drop column if exists subscription_status, drop column if exists trial_ends_at,
  drop column if exists renewal_date, drop column if exists legal_name, drop column if exists billing_state_code,
  drop column if exists gstin;
alter table public.platform_settings drop column if exists seller_name, drop column if exists seller_address,
  drop column if exists seller_gstin, drop column if exists seller_state_code;
commit;
