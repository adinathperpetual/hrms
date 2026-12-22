-- Security fix 4 (22 Dec 2026): Aadhaar and bank account masked like PAN.
--   * Before: every HR login saw full Aadhaar and bank account numbers (employee_kyc, company_kyc).
--   * Now: full numbers only for the person themselves, HR Admin (role admin) and Payroll
--     (hr with payroll access) — the same people who may see a full PAN. General HR sees
--     ********1234 (Aadhaar) and ******9012 (bank). IFSC is a public branch code and stays visible.
--   * The app sends a masked value back as "not changed" (src/data/api.js), so saving a form
--     never overwrites the stored number.
-- Install after 2026-12-22_pan_lookup_limit.sql. Undo: 2026-12-22_kyc_masking_UNDO.sql

create or replace function public.employee_kyc(p_emp uuid)
 returns json language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
declare e public.employees; k text := public.kyc_key(); v_me uuid := public.current_employee_id(); v_full boolean;
begin
  select * into e from public.employees where id = p_emp;
  if e.id is null then return null; end if;
  if not (e.id = v_me
          or (public.is_hr() and e.company_id = public.current_company_id() and not e.hidden)) then
    raise exception 'Only the employee or HR can see these details.';
  end if;
  v_full := e.id = v_me or public.can_see_full_pan();
  return json_build_object(
    'pan',          e.pan_masked,
    'aadhaar',      case when e.aadhaar_enc is null then null
                         when v_full then pgp_sym_decrypt(e.aadhaar_enc, k) else '********' || e.aadhaar_last4 end,
    'bank_account', case when e.bank_account_enc is null then null
                         when v_full then pgp_sym_decrypt(e.bank_account_enc, k) else '******' || e.bank_last4 end,
    'ifsc',         case when e.ifsc_enc is not null then pgp_sym_decrypt(e.ifsc_enc, k) end);
end $function$;

create or replace function public.company_kyc()
 returns table(employee_id uuid, pan text, aadhaar text, bank_account text, ifsc text)
 language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
declare k text := public.kyc_key(); v_me uuid := public.current_employee_id(); v_full boolean := public.can_see_full_pan();
begin
  if not public.is_hr() then return; end if;
  return query
    select e.id, e.pan_masked,
           case when e.aadhaar_enc is null then null
                when v_full or e.id = v_me then pgp_sym_decrypt(e.aadhaar_enc, k) else '********' || e.aadhaar_last4 end,
           case when e.bank_account_enc is null then null
                when v_full or e.id = v_me then pgp_sym_decrypt(e.bank_account_enc, k) else '******' || e.bank_last4 end,
           case when e.ifsc_enc is not null then pgp_sym_decrypt(e.ifsc_enc, k) end
      from public.employees e
     where e.company_id = public.current_company_id() and (not e.hidden or e.id = v_me)
       and coalesce(e.pan_enc, e.aadhaar_enc, e.bank_account_enc, e.ifsc_enc) is not null;
end $function$;
