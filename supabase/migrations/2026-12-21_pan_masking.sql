-- PAN masked by role, logged "View full PAN", compliance export, email log off the screens,
-- and a sign-in / screen activity log.
--
-- Before: HR and admins got every employee's full PAN back from employee_kyc() / company_kyc(),
--         so it showed in the Employees form, standard Excel files and on payslips (saved in
--         payslips.data). The email log (outbox) was readable from the Payroll screen.
-- After:
--   * Everyone gets PAN as ABC****34F (first 3 and last 3 shown) from the database.
--   * Full PAN only through reveal_pan() (one person) or compliance_pan_export() (statutory
--     files). Both are allowed only for:
--       - the "admin" role (= HR Admin), and
--       - an "hr" person whose payroll_access switch is on (= Payroll; only an admin can switch it).
--     General HR (hr without the switch), managers, staff and the Settings admin never get it.
--     A person may also reveal their own PAN. Every reveal and every exported row is written to
--     audit_logs (who, which employee, when, what).
--   * pan_masked and pan_hash (keyed SHA-256) are kept beside the encrypted PAN, so a PAN can be
--     checked for an exact match (pan_matches, find_employee_by_pan) without decrypting it, and the
--     same PAN can't be put on two active employees of one company.
--   * Payslips keep only the masked PAN (enforced by a trigger, old slips are masked too).
--   * The email log (outbox) can't be read from the app any more; HR can still queue emails.
--     Read it with SQL in the Supabase dashboard.
--   * access_log: sign-ins, sign-outs, app opens, screens opened and Excel exports. No one can read
--     it from the app; SQL only.
--
-- Needs 2026-12-19_kyc_encryption first. Undo: 2026-12-21_pan_masking_UNDO.sql.

set search_path = public, extensions;

-- ---------------------------------------------------------------- 1. who may see full PAN
alter table public.employees add column if not exists payroll_access boolean not null default false;
alter table public.employees add column if not exists pan_masked text;
alter table public.employees add column if not exists pan_hash text;
comment on column public.employees.payroll_access is 'Payroll: an HR person who may see full PAN and export it for compliance. Only an admin can switch it.';

create or replace function public.can_see_full_pan() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.employees
                  where user_id = auth.uid() and active
                    and (role = 'admin' or (role = 'hr' and payroll_access)))
$$;
revoke all on function public.can_see_full_pan() from public, anon;
grant execute on function public.can_see_full_pan() to authenticated;

-- Only an admin may give or take away payroll access (server jobs and SQL, with no login, may).
create or replace function public.employee_payroll_access_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if (tg_op = 'INSERT' and new.payroll_access)
     or (tg_op = 'UPDATE' and new.payroll_access is distinct from old.payroll_access) then
    if not public.is_admin() then
      raise exception 'Only an admin can give or remove payroll access.';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.employee_payroll_access_guard() from public, anon, authenticated;
drop trigger if exists hrms_employee_payroll_access on public.employees;
create trigger hrms_employee_payroll_access before insert or update on public.employees
  for each row execute function public.employee_payroll_access_guard();

-- ---------------------------------------------------------------- 2. masking and matching helpers
-- ABCDE1234F -> ABC****34F. Anything that isn't 10 characters comes back as stars only.
create or replace function public.mask_pan(p text) returns text
language sql immutable set search_path = '' as $$
  select case when p is null or btrim(p) = '' then null
              when length(btrim(p)) = 10 then upper(left(btrim(p), 3)) || '****' || upper(right(btrim(p), 3))
              else '**********' end
$$;
grant execute on function public.mask_pan(text) to authenticated;

-- Keyed fingerprint of a PAN (same key as the encryption, so it can't be guessed from a list).
create or replace function public.pan_fingerprint(p text) returns text
language sql stable security definer set search_path = public, extensions as $$
  select case when p is null or btrim(p) = '' then null
              else encode(hmac(upper(regexp_replace(p, '\s', '', 'g')), public.kyc_key(), 'sha256'), 'hex') end
$$;
revoke all on function public.pan_fingerprint(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- 3. saving (same as 19 Dec, plus mask, fingerprint, duplicate check)
create or replace function public.employee_kyc_enc() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
declare k text := public.kyc_key(); v text; dup text;
begin
  if coalesce(new.pan, new.aadhaar, new.bank_account, new.ifsc) is not null and k is null then
    raise exception 'The encryption key for PAN, Aadhaar and bank details is missing. Ask the HRMS owner.';
  end if;

  if new.pan is not null then
    v := upper(regexp_replace(new.pan, '\s', '', 'g'));
    if v = '' then new.pan_enc := null; new.pan_last4 := null; new.pan_masked := null; new.pan_hash := null;
    elsif v !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then raise exception 'PAN must look like ABCDE1234F (5 letters, 4 digits, 1 letter).';
    else
      new.pan_hash := encode(hmac(v, k, 'sha256'), 'hex');
      select emp_code into dup from public.employees
       where company_id = new.company_id and pan_hash = new.pan_hash and active and id <> new.id limit 1;
      if dup is not null and new.active then
        raise exception 'This PAN is already on employee %.', dup;
      end if;
      new.pan_enc := pgp_sym_encrypt(v, k); new.pan_last4 := right(v, 4); new.pan_masked := public.mask_pan(v);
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

-- Fill the mask and fingerprint for PANs saved before this change.
do $$ declare k text := public.kyc_key(); begin
  if k is not null then
    update public.employees
       set pan_masked = public.mask_pan(pgp_sym_decrypt(pan_enc, k)),
           pan_hash = encode(hmac(pgp_sym_decrypt(pan_enc, k), k, 'sha256'), 'hex')
     where pan_enc is not null;
  end if;
end $$;
create index if not exists employees_pan_hash_idx on public.employees (company_id, pan_hash) where pan_hash is not null;

-- ---------------------------------------------------------------- 4. reading: PAN always masked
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
    'pan',          e.pan_masked,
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
    select e.id, e.pan_masked,
           case when e.aadhaar_enc is not null then pgp_sym_decrypt(e.aadhaar_enc, k) end,
           case when e.bank_account_enc is not null then pgp_sym_decrypt(e.bank_account_enc, k) end,
           case when e.ifsc_enc is not null then pgp_sym_decrypt(e.ifsc_enc, k) end
      from public.employees e
     where e.company_id = public.current_company_id() and (not e.hidden or e.id = v_me)
       and coalesce(e.pan_enc, e.aadhaar_enc, e.bank_account_enc, e.ifsc_enc) is not null;
end $$;

-- ---------------------------------------------------------------- 5. "View full PAN" (logged)
create or replace function public.reveal_pan(p_emp uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare e public.employees; v_me uuid := public.current_employee_id(); v_self boolean;
begin
  if auth.uid() is null then raise exception 'Please sign in.'; end if;
  select * into e from public.employees where id = p_emp;
  if e.id is null then raise exception 'Employee not found.'; end if;
  v_self := e.id = v_me;
  if not (v_self or (public.can_see_full_pan() and e.company_id = public.current_company_id() and not e.hidden)) then
    raise exception 'Only HR Admin and Payroll can see the full PAN.';
  end if;
  insert into public.audit_logs (company_id, actor_id, action, target_table, target_id, new_val)
  values (e.company_id, auth.uid(), 'pan.view', 'employees', e.id::text,
          jsonb_build_object('by_employee_id', v_me, 'emp_code', e.emp_code, 'own', v_self));
  if e.pan_enc is null then return null; end if;
  return pgp_sym_decrypt(e.pan_enc, public.kyc_key());
end $$;
revoke all on function public.reveal_pan(uuid) from public, anon;
grant execute on function public.reveal_pan(uuid) to authenticated;

-- ---------------------------------------------------------------- 6. "Export unmasked for compliance" (logged per row)
create or replace function public.compliance_pan_export(p_purpose text)
returns table (employee_id uuid, emp_code text, full_name text, pan text, uan text, esic_no text)
language plpgsql security definer set search_path = public, extensions as $$
declare k text := public.kyc_key(); v_me uuid := public.current_employee_id(); v_co uuid := public.current_company_id();
begin
  if not public.can_see_full_pan() then
    raise exception 'Only HR Admin and Payroll can export unmasked PAN.';
  end if;
  if coalesce(btrim(p_purpose), '') = '' then raise exception 'Say what the export is for (for example TDS / Form 24Q).'; end if;
  insert into public.audit_logs (company_id, actor_id, action, target_table, target_id, new_val)
  select v_co, auth.uid(), 'pan.export_unmasked', 'employees', e.id::text,
         jsonb_build_object('by_employee_id', v_me, 'emp_code', e.emp_code, 'purpose', left(btrim(p_purpose), 120))
    from public.employees e
   where e.company_id = v_co and not e.hidden and e.role <> 'settings_admin' and e.pan_enc is not null;
  return query
    select e.id, e.emp_code, e.full_name, pgp_sym_decrypt(e.pan_enc, k), e.uan, e.esic_no
      from public.employees e
     where e.company_id = v_co and not e.hidden and e.role <> 'settings_admin'
     order by e.emp_code;
end $$;
revoke all on function public.compliance_pan_export(text) from public, anon;
grant execute on function public.compliance_pan_export(text) to authenticated;

-- ---------------------------------------------------------------- 7. exact-match checks (no decrypting)
-- Does this employee's PAN equal the one typed (e.g. on a Form 16 or a tax filing)? Self or HR.
create or replace function public.pan_matches(p_emp uuid, p_pan text) returns boolean
language plpgsql stable security definer set search_path = public, extensions as $$
declare e public.employees;
begin
  select * into e from public.employees where id = p_emp;
  if e.id is null then return false; end if;
  if not (e.id = public.current_employee_id()
          or (public.is_hr() and e.company_id = public.current_company_id() and not e.hidden)) then
    raise exception 'Only the employee or HR can check this.';
  end if;
  return e.pan_hash is not null and e.pan_hash = public.pan_fingerprint(p_pan);
end $$;
revoke all on function public.pan_matches(uuid, text) from public, anon;
grant execute on function public.pan_matches(uuid, text) to authenticated;

-- Who in my company has this PAN (on-boarding duplicate check)? HR only. Returns codes and names, never the PAN.
create or replace function public.find_employee_by_pan(p_pan text)
returns table (employee_id uuid, emp_code text, full_name text, active boolean)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not public.is_hr() then return; end if;
  return query select e.id, e.emp_code, e.full_name, e.active from public.employees e
    where e.company_id = public.current_company_id() and not e.hidden
      and e.pan_hash = public.pan_fingerprint(p_pan);
end $$;
revoke all on function public.find_employee_by_pan(text) from public, anon;
grant execute on function public.find_employee_by_pan(text) to authenticated;

-- ---------------------------------------------------------------- 8. payslips keep only the masked PAN
create or replace function public.payslip_mask_pan() returns trigger
language plpgsql set search_path = public as $$
declare v text := new.data #>> '{employee,pan}';
begin
  if v is not null and v !~ '\*' and v <> '' then
    new.data := jsonb_set(new.data, '{employee,pan}', to_jsonb(public.mask_pan(v)));
  end if;
  return new;
end $$;
revoke all on function public.payslip_mask_pan() from public, anon, authenticated;
drop trigger if exists hrms_payslip_mask_pan on public.payslips;
create trigger hrms_payslip_mask_pan before insert or update on public.payslips
  for each row execute function public.payslip_mask_pan();
update public.payslips set data = data where coalesce(data #>> '{employee,pan}', '') !~ '^(\**|.*\*.*)$';

-- ---------------------------------------------------------------- 9. email log: SQL only
-- HR can still queue emails (insert); nobody reads, changes or deletes the log from the app.
drop policy if exists outbox_hr on public.outbox;
drop policy if exists outbox_hr_insert on public.outbox;
create policy outbox_hr_insert on public.outbox for insert to authenticated with check ((select public.is_hr()));
revoke select, update, delete on public.outbox from anon, authenticated;

-- ---------------------------------------------------------------- 10. sign-in and screen activity (SQL only)
create table if not exists public.access_log (
  id          bigint generated always as identity primary key,
  company_id  uuid,
  user_id     uuid,          -- the login (auth.users.id)
  employee_id uuid,          -- their employee record
  action      text not null, -- session.sign_in, session.sign_out, session.open, screen.open, report.export
  detail      jsonb,         -- screen path, report name, device
  created_at  timestamptz not null default now()
);
create index if not exists access_log_user_idx on public.access_log (user_id, created_at desc);
create index if not exists access_log_company_idx on public.access_log (company_id, created_at desc);
alter table public.access_log enable row level security;
revoke all on public.access_log from anon, authenticated;

create or replace function public.log_activity(p_action text, p_detail jsonb default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  if p_action !~ '^(session\.(sign_in|sign_out|open)|screen\.open|report\.export)$' then
    raise exception 'Unknown activity.';
  end if;
  -- at most 120 entries a minute per login, so a stuck screen can't fill the table
  if (select count(*) from public.access_log where user_id = v_uid and created_at > now() - interval '1 minute') >= 120 then
    return;
  end if;
  insert into public.access_log (company_id, user_id, employee_id, action, detail)
  values (public.current_company_id(), v_uid, public.current_employee_id(), p_action,
          case when p_detail is null or length(p_detail::text) > 2000 then null else p_detail end);
end $$;
revoke all on function public.log_activity(text, jsonb) from public, anon;
grant execute on function public.log_activity(text, jsonb) to authenticated;
