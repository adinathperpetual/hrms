-- Undo 2026-12-21_pan_masking.sql: HR and admins get full PAN back from employee_kyc / company_kyc,
-- the email log can be read from the app again. The activity log table is kept (renamed) so no
-- history is lost; the audit_logs rows stay. Masked PANs already on payslips stay masked.
-- Revert the app change (the commit that added "View full PAN") together with this.

set search_path = public, extensions;

drop function if exists public.log_activity(text, jsonb);
alter table if exists public.access_log rename to access_log_undone;

drop policy if exists outbox_hr_insert on public.outbox;
drop policy if exists outbox_hr on public.outbox;
create policy outbox_hr on public.outbox for all to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));
grant select, update, delete on public.outbox to authenticated;

drop trigger if exists hrms_payslip_mask_pan on public.payslips;
drop function if exists public.payslip_mask_pan();

drop function if exists public.find_employee_by_pan(text);
drop function if exists public.pan_matches(uuid, text);
drop function if exists public.compliance_pan_export(text);
drop function if exists public.reveal_pan(uuid);

-- employee_kyc / company_kyc / employee_kyc_enc as on 19 Dec
create or replace function public.employee_kyc_enc() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare k text := public.kyc_key(); v text;
begin
  if coalesce(new.pan, new.aadhaar, new.bank_account, new.ifsc) is not null and k is null then
    raise exception 'The encryption key for PAN, Aadhaar and bank details is missing. Ask the HRMS owner.';
  end if;
  if new.pan is not null then
    v := upper(regexp_replace(new.pan, '\s', '', 'g'));
    if v = '' then new.pan_enc := null; new.pan_last4 := null;
    elsif v !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then raise exception 'PAN must look like ABCDE1234F (5 letters, 4 digits, 1 letter).';
    else new.pan_enc := pgp_sym_encrypt(v, k); new.pan_last4 := right(v, 4);
    end if;
    new.pan := null;
  end if;
  if new.aadhaar is not null then
    v := regexp_replace(new.aadhaar, '\D', '', 'g');
    if v = '' then new.aadhaar_enc := null; new.aadhaar_last4 := null;
    elsif v !~ '^[0-9]{12}$' then raise exception 'Aadhaar must be exactly 12 digits.';
    else new.aadhaar_enc := pgp_sym_encrypt(v, k); new.aadhaar_last4 := right(v, 4);
    end if;
    new.aadhaar := null;
  end if;
  if new.bank_account is not null then
    v := regexp_replace(new.bank_account, '\s', '', 'g');
    if v = '' then new.bank_account_enc := null; new.bank_last4 := null;
    elsif v !~ '^[0-9]{9,18}$' then raise exception 'Bank account number must be 9 to 18 digits.';
    else new.bank_account_enc := pgp_sym_encrypt(v, k); new.bank_last4 := right(v, 4);
    end if;
    new.bank_account := null;
  end if;
  if new.ifsc is not null then
    v := upper(btrim(new.ifsc));
    if v = '' then new.ifsc_enc := null;
    elsif v !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then raise exception 'IFSC must look like HDFC0001234 (11 characters).';
    else new.ifsc_enc := pgp_sym_encrypt(v, k);
    end if;
    new.ifsc := null;
  end if;
  return new;
end $$;

create or replace function public.employee_kyc(p_emp uuid) returns json
language plpgsql stable security definer set search_path = public, extensions as $$
declare e public.employees; k text := public.kyc_key(); v_me uuid := public.current_employee_id();
begin
  select * into e from public.employees where id = p_emp;
  if e.id is null then return null; end if;
  if not (e.id = v_me
          or (public.is_hr() and e.company_id = public.current_company_id() and not e.hidden)) then
    raise exception 'Only the employee or HR can see these details.';
  end if;
  return json_build_object(
    'pan',          case when e.pan_enc is not null then pgp_sym_decrypt(e.pan_enc, k) end,
    'aadhaar',      case when e.aadhaar_enc is not null then pgp_sym_decrypt(e.aadhaar_enc, k) end,
    'bank_account', case when e.bank_account_enc is not null then pgp_sym_decrypt(e.bank_account_enc, k) end,
    'ifsc',         case when e.ifsc_enc is not null then pgp_sym_decrypt(e.ifsc_enc, k) end);
end $$;

create or replace function public.company_kyc()
returns table (employee_id uuid, pan text, aadhaar text, bank_account text, ifsc text)
language plpgsql stable security definer set search_path = public, extensions as $$
declare k text := public.kyc_key(); v_me uuid := public.current_employee_id();
begin
  if not public.is_hr() then return; end if;
  return query
    select e.id,
           case when e.pan_enc is not null then pgp_sym_decrypt(e.pan_enc, k) end,
           case when e.aadhaar_enc is not null then pgp_sym_decrypt(e.aadhaar_enc, k) end,
           case when e.bank_account_enc is not null then pgp_sym_decrypt(e.bank_account_enc, k) end,
           case when e.ifsc_enc is not null then pgp_sym_decrypt(e.ifsc_enc, k) end
      from public.employees e
     where e.company_id = public.current_company_id() and (not e.hidden or e.id = v_me)
       and coalesce(e.pan_enc, e.aadhaar_enc, e.bank_account_enc, e.ifsc_enc) is not null;
end $$;

drop function if exists public.pan_fingerprint(text);
drop function if exists public.mask_pan(text);
drop index if exists public.employees_pan_hash_idx;
drop trigger if exists hrms_employee_payroll_access on public.employees;
drop function if exists public.employee_payroll_access_guard();
drop function if exists public.can_see_full_pan();
alter table public.employees drop column if exists pan_hash, drop column if exists pan_masked, drop column if exists payroll_access;
