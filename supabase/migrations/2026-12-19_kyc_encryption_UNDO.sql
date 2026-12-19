-- Undo 2026-12-19_kyc_encryption.sql: puts the numbers back in plain text, then removes
-- the encrypted columns, functions and trigger. The Vault key is kept (delete it by hand
-- in Supabase → Vault if you are sure nothing encrypted is left).
set search_path = public, extensions;
alter table public.employees drop constraint if exists employees_kyc_sealed;
drop trigger if exists hrms_employee_kyc_enc on public.employees;

update public.employees set
  pan          = case when pan_enc is not null then pgp_sym_decrypt(pan_enc, public.kyc_key()) end,
  aadhaar      = case when aadhaar_enc is not null then pgp_sym_decrypt(aadhaar_enc, public.kyc_key()) end,
  bank_account = case when bank_account_enc is not null then pgp_sym_decrypt(bank_account_enc, public.kyc_key()) end,
  ifsc         = case when ifsc_enc is not null then pgp_sym_decrypt(ifsc_enc, public.kyc_key()) end
 where coalesce(pan_enc, aadhaar_enc, bank_account_enc, ifsc_enc) is not null;

drop function if exists public.company_kyc();
drop function if exists public.employee_kyc(uuid);
drop function if exists public.employee_kyc_enc();
alter table public.employees
  drop column if exists pan_enc, drop column if exists aadhaar_enc,
  drop column if exists bank_account_enc, drop column if exists ifsc_enc,
  drop column if exists pan_last4, drop column if exists bank_last4;
drop function if exists public.kyc_key();
