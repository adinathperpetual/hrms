-- =====================================================================
--  Offline billing (UPI / NEFT, no payment gateway) and trial lock, 12 Dec 2026
--  Runs after 2026-12-12_kyc_audit.sql.
--
--  * companies get: subscription_status (trialing / active / expired), trial_ends_at,
--    renewal_date, legal_name, billing_state_code, gstin.
--    Companies that already exist stay "active" with no renewal date, so nothing changes for them.
--    A company created from now on starts on a 14-day trial.
--  * saas_invoices: one row per payment the SaaS owner records, with 18% GST
--    (9% CGST + 9% SGST when the buyer is in the seller's state, else 18% IGST), SAC 998315.
--  * The SaaS owner (platform admin) gets: list_billing(), extend_trial(), mark_paid().
--  * HR of a company can save their GST profile: update_billing_profile().
--  * Read-only lock: once a company's subscription has run out (expired, trial over,
--    or more than 7 days past its renewal date), nobody in that company can add, change
--    or delete anything. They can still sign in and look. The SaaS owner is not blocked.
--  * Billing changes and new invoices go into audit_logs.
--
--  Safe to run twice. Undo: 2026-12-12_billing_UNDO.sql
-- =====================================================================

-- ---------------------------------------------------------------- 1. billing fields on companies
alter table public.companies add column if not exists subscription_status text not null default 'active';
alter table public.companies alter column subscription_status set default 'trialing';   -- new companies start on trial
alter table public.companies add column if not exists trial_ends_at timestamptz;
alter table public.companies alter column trial_ends_at set default now() + interval '14 days';
alter table public.companies add column if not exists renewal_date date;
alter table public.companies add column if not exists legal_name text;
alter table public.companies add column if not exists billing_state_code text;
alter table public.companies add column if not exists gstin text;
alter table public.companies drop constraint if exists companies_billing_chk;
alter table public.companies add constraint companies_billing_chk check (
      subscription_status in ('trialing', 'active', 'expired')
  and (billing_state_code is null or billing_state_code ~ '^[0-9]{2}$')
  and (gstin is null or (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
                         and left(gstin, 2) = coalesce(billing_state_code, left(gstin, 2)))));

-- Seller (the SaaS owner) details printed on invoices. State 27 = Maharashtra.
alter table public.platform_settings add column if not exists seller_name text;
alter table public.platform_settings add column if not exists seller_address text;
alter table public.platform_settings add column if not exists seller_gstin text;
alter table public.platform_settings add column if not exists seller_state_code text not null default '27';

-- ---------------------------------------------------------------- 2. invoices
create table if not exists public.saas_invoices (
  id           bigint generated always as identity primary key,
  invoice_no   text not null unique,                 -- e.g. INV/2026-27/0001
  company_id   uuid not null references public.companies(id) on delete restrict,
  invoice_date date not null default current_date,
  period_from  date,
  period_to    date,
  description  text not null default 'HRMS subscription',
  subtotal     numeric(12,2) not null check (subtotal >= 0),
  cgst         numeric(12,2) not null default 0,
  sgst         numeric(12,2) not null default 0,
  igst         numeric(12,2) not null default 0,
  total        numeric(12,2) not null,
  sac_code     text not null default '998315',
  buyer        jsonb not null default '{}',           -- legal name, GSTIN, state at the time of the invoice
  seller       jsonb not null default '{}',
  payment_ref  text,                                  -- UPI / NEFT reference
  paid_at      date,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
create index if not exists saas_invoices_company_idx on public.saas_invoices (company_id, invoice_date desc);
alter table public.saas_invoices enable row level security;
revoke all on public.saas_invoices from anon, authenticated;
grant select on public.saas_invoices to authenticated;
drop policy if exists saas_invoices_read on public.saas_invoices;
create policy saas_invoices_read on public.saas_invoices for select to authenticated
  using (((select public.is_hr()) and company_id = (select public.current_company_id())) or (select public.is_platform_admin()));

-- ---------------------------------------------------------------- 3. read-only lock
-- True when the company's subscription has run out.
create or replace function public.company_locked(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select c.subscription_status = 'expired'
                       or (c.subscription_status = 'trialing' and c.trial_ends_at < now())
                       or (c.subscription_status = 'active' and c.renewal_date + 7 < current_date)
                     from public.companies c where c.id = p_company), false)
$$;
grant execute on function public.company_locked(uuid) to authenticated;

create or replace function public.company_write_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_company uuid := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
begin
  -- Server jobs (no signed-in person) and the SaaS owner are never blocked.
  if auth.uid() is not null and public.company_locked(v_company) and not public.is_platform_admin() then
    raise exception 'SUBSCRIPTION_EXPIRED: Your company''s subscription has expired. The HRMS is read-only until it is renewed.'
      using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.company_write_guard() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['settings','office_locations','work_modes','employees','holidays','attendance','leave_requests',
                           'salary_adjustments','payslips','hr_documents','regularisations','company_documents',
                           'profile_change_requests','notifications','outbox','letterheads','attendance_regularizations'] loop
    execute format('drop trigger if exists hrms_company_write_guard on public.%I', t);
    execute format('create trigger hrms_company_write_guard before insert or update or delete on public.%I
                    for each row execute function public.company_write_guard()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- 4. audit of billing
drop trigger if exists hrms_audit on public.companies;
create trigger hrms_audit after update on public.companies for each row
  execute function public.audit_change('billing.change', 'subscription_status', 'trial_ends_at', 'renewal_date',
                                       'legal_name', 'billing_state_code', 'gstin');
drop trigger if exists hrms_audit on public.saas_invoices;
create trigger hrms_audit after insert on public.saas_invoices for each row
  execute function public.audit_change('billing.invoice');

-- ---------------------------------------------------------------- 5. functions
-- SaaS owner: billing details of every company.
create or replace function public.list_billing()
returns table(id uuid, subscription_status text, trial_ends_at timestamptz, renewal_date date, legal_name text,
              billing_state_code text, gstin text, locked boolean, last_invoice text, last_paid date)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the SaaS owner can see billing' using errcode = '42501'; end if;
  return query
    select c.id, c.subscription_status, c.trial_ends_at, c.renewal_date, c.legal_name, c.billing_state_code, c.gstin,
           public.company_locked(c.id), i.invoice_no, i.paid_at
      from public.companies c
      left join lateral (select s.invoice_no, s.paid_at from public.saas_invoices s
                          where s.company_id = c.id order by s.id desc limit 1) i on true
     order by c.name;
end $$;

-- SaaS owner: give a company more trial days (counted from today, or from the current trial end if later).
create or replace function public.extend_trial(p_company uuid, p_days int)
returns public.companies language plpgsql security definer set search_path = public as $$
declare v_row public.companies;
begin
  if not public.is_platform_admin() then raise exception 'Only the SaaS owner can extend a trial' using errcode = '42501'; end if;
  if p_days is null or p_days not between 1 and 365 then raise exception 'Extend the trial by 1 to 365 days'; end if;
  update public.companies
     set subscription_status = 'trialing',
         trial_ends_at = greatest(now(), coalesce(trial_ends_at, now())) + make_interval(days => p_days)
   where id = p_company returning * into v_row;
  if v_row.id is null then raise exception 'Company not found'; end if;
  return v_row;
end $$;

-- SaaS owner: record a UPI / NEFT payment. Moves the renewal date forward by p_months,
-- marks the company active and creates the GST invoice. Returns the invoice.
create or replace function public.mark_paid(p_company uuid, p_subtotal numeric, p_months int,
  p_payment_ref text, p_paid_at date default current_date)
returns public.saas_invoices language plpgsql security definer set search_path = public as $$
declare
  c public.companies; s public.platform_settings; v_inv public.saas_invoices;
  v_from date; v_to date; v_fy text; v_no int; v_same boolean;
  v_cgst numeric := 0; v_sgst numeric := 0; v_igst numeric := 0;
begin
  if not public.is_platform_admin() then raise exception 'Only the SaaS owner can record a payment' using errcode = '42501'; end if;
  if p_subtotal is null or p_subtotal <= 0 then raise exception 'Enter the amount before GST'; end if;
  if p_months is null or p_months not between 1 and 36 then raise exception 'Pay for 1 to 36 months'; end if;
  if length(btrim(coalesce(p_payment_ref, ''))) < 4 then raise exception 'Enter the UPI or NEFT reference'; end if;
  select * into c from public.companies where id = p_company for update;
  if c.id is null then raise exception 'Company not found'; end if;
  if c.billing_state_code is null then raise exception 'Add the company''s billing state (GST profile) first'; end if;
  select * into s from public.platform_settings where id = 1;

  v_same := c.billing_state_code = coalesce(s.seller_state_code, '27');
  if v_same then v_cgst := round(p_subtotal * 0.09, 2); v_sgst := v_cgst;
  else v_igst := round(p_subtotal * 0.18, 2); end if;

  v_from := greatest(coalesce(c.renewal_date, current_date), current_date);
  v_to := (v_from + make_interval(months => p_months))::date;
  -- Invoice numbers run per Indian financial year (April to March).
  v_fy := case when extract(month from current_date) >= 4
               then to_char(current_date, 'YYYY') || '-' || to_char(current_date + interval '1 year', 'YY')
               else to_char(current_date - interval '1 year', 'YYYY') || '-' || to_char(current_date, 'YY') end;
  perform pg_advisory_xact_lock(hashtext('saas_invoices'));
  select count(*) + 1 into v_no from public.saas_invoices where invoice_no like 'INV/' || v_fy || '/%';

  update public.companies set subscription_status = 'active', renewal_date = v_to where id = c.id;
  insert into public.saas_invoices (invoice_no, company_id, period_from, period_to, description, subtotal,
                                    cgst, sgst, igst, total, buyer, seller, payment_ref, paid_at)
  values ('INV/' || v_fy || '/' || lpad(v_no::text, 4, '0'), c.id, v_from, v_to - 1,
          format('HRMS subscription, %s month%s', p_months, case when p_months > 1 then 's' else '' end),
          round(p_subtotal, 2), v_cgst, v_sgst, v_igst, round(p_subtotal, 2) + v_cgst + v_sgst + v_igst,
          jsonb_build_object('name', coalesce(c.legal_name, c.name), 'gstin', c.gstin, 'state_code', c.billing_state_code),
          jsonb_build_object('name', coalesce(s.seller_name, s.product_name), 'address', s.seller_address,
                             'gstin', s.seller_gstin, 'state_code', coalesce(s.seller_state_code, '27')),
          btrim(p_payment_ref), coalesce(p_paid_at, current_date))
  returning * into v_inv;
  return v_inv;
end $$;

-- HR (own company) or the SaaS owner (any company): save the GST profile used on invoices.
-- Allowed even when the company is locked, so they can get their details right before paying.
create or replace function public.update_billing_profile(p_legal_name text, p_state_code text, p_gstin text,
  p_company uuid default null)
returns public.companies language plpgsql security definer set search_path = public as $$
declare v_id uuid := coalesce(p_company, public.current_company_id()); v_row public.companies;
        v_gstin text := nullif(upper(btrim(coalesce(p_gstin, ''))), '');
begin
  if not (public.is_platform_admin() or (public.is_hr() and v_id = public.current_company_id())) then
    raise exception 'Only HR can change the billing details' using errcode = '42501';
  end if;
  if p_state_code !~ '^[0-9]{2}$' then raise exception 'Pick the state for GST'; end if;
  if v_gstin is not null and v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'GSTIN should look like 27ABCDE1234F1Z5';
  end if;
  if v_gstin is not null and left(v_gstin, 2) <> p_state_code then
    raise exception 'The GSTIN starts with %, which does not match the state picked', left(v_gstin, 2);
  end if;
  update public.companies set legal_name = nullif(btrim(coalesce(p_legal_name, '')), ''),
         billing_state_code = p_state_code, gstin = v_gstin
   where id = v_id returning * into v_row;
  if v_row.id is null then raise exception 'Company not found'; end if;
  return v_row;
end $$;

-- SaaS owner: seller details printed on invoices.
create or replace function public.save_seller_details(p_name text, p_address text, p_gstin text, p_state_code text default '27')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the SaaS owner can change this' using errcode = '42501'; end if;
  update public.platform_settings set seller_name = nullif(btrim(p_name), ''), seller_address = nullif(btrim(p_address), ''),
         seller_gstin = nullif(upper(btrim(p_gstin)), ''), seller_state_code = coalesce(p_state_code, '27'), updated_at = now()
   where id = 1;
end $$;

-- Seller details for the invoice PDF (any signed-in user; nothing secret in it).
create or replace function public.invoice_seller()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object('name', coalesce(seller_name, product_name), 'address', seller_address,
                           'gstin', seller_gstin, 'state_code', seller_state_code)
    from public.platform_settings where id = 1
$$;

do $$
declare f text;
begin
  foreach f in array array['list_billing()', 'extend_trial(uuid,int)', 'mark_paid(uuid,numeric,int,text,date)',
                           'update_billing_profile(text,text,text,uuid)', 'save_seller_details(text,text,text,text)',
                           'invoice_seller()'] loop
    execute format('revoke execute on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
