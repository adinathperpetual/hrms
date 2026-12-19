-- PAN, Aadhaar, bank account number and IFSC are stored encrypted.
--
-- Before: the four numbers sat in plain text in public.employees (readable in the
-- Supabase dashboard and in any database copy or export).
-- After:  they are kept only as encrypted values (pan_enc, aadhaar_enc, bank_account_enc,
-- ifsc_enc). The key lives in Supabase Vault (secret "hrms_kyc_key"), never in the app
-- or the repository. The plain columns stay but are always empty.
--
-- Who can read the full numbers (through employee_kyc / company_kyc):
--   * the employee themselves;
--   * HR and admins of the same company (not hidden people, except themselves).
-- Everyone else, including managers and the Settings admin, gets nothing. Lists can show
-- the last 4 digits (aadhaar_last4, pan_last4, bank_last4).
--
-- How saving works (the app needs no other change):
--   a value -> checked and stored encrypted;  '' -> cleared;  null (not sent) -> kept as is.
--
-- Undo: 2026-12-19_kyc_encryption_UNDO.sql (decrypts back into the plain columns first).

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- The key: 32 random bytes, made inside the database once; nobody sees it.
-- (pgcrypto sits in "extensions" on Supabase and may sit in "public" elsewhere, so both are searched.)
set search_path = public, extensions;
do $$ begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'hrms_kyc_key') then
    perform vault.create_secret(encode(gen_random_bytes(32), 'hex'), 'hrms_kyc_key');
  end if;
end $$;

create or replace function public.kyc_key() returns text
language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'hrms_kyc_key' limit 1
$$;
revoke all on function public.kyc_key() from public, anon, authenticated;

alter table public.employees
  add column if not exists pan_enc bytea,
  add column if not exists aadhaar_enc bytea,
  add column if not exists bank_account_enc bytea,
  add column if not exists ifsc_enc bytea,
  add column if not exists pan_last4 text,
  add column if not exists bank_last4 text;

-- Runs before every other check on the row (the name sorts before hrms_employee_kyc_fill).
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
revoke all on function public.employee_kyc_enc() from public, anon, authenticated;
drop trigger if exists hrms_employee_kyc_enc on public.employees;
create trigger hrms_employee_kyc_enc before insert or update on public.employees
  for each row execute function public.employee_kyc_enc();

-- One person's full numbers: themselves, or HR / admin of their company.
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
revoke all on function public.employee_kyc(uuid) from public, anon;
grant execute on function public.employee_kyc(uuid) to authenticated;

-- Everyone's full numbers for HR / admin screens (Employees, payroll, Excel export).
-- Anyone else gets an empty list, so the app can always call it.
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
revoke all on function public.company_kyc() from public, anon;
grant execute on function public.company_kyc() to authenticated;

-- Encrypt whatever is already stored (the trigger does it), then make sure nothing plain is left.
update public.employees set pan = pan, aadhaar = aadhaar, bank_account = bank_account, ifsc = ifsc
 where coalesce(pan, aadhaar, bank_account, ifsc) is not null;
alter table public.employees drop constraint if exists employees_kyc_sealed;
alter table public.employees add constraint employees_kyc_sealed
  check (pan is null and aadhaar is null and bank_account is null and ifsc is null);
