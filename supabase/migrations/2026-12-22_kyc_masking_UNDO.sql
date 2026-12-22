-- Undo of 2026-12-22_kyc_masking.sql: full Aadhaar and bank for every HR login again (definitions as live had them on 22 Dec).
create or replace function public.employee_kyc(p_emp uuid)
 returns json language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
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
end $function$;

create or replace function public.company_kyc()
 returns table(employee_id uuid, pan text, aadhaar text, bank_account text, ifsc text)
 language plpgsql stable security definer set search_path to 'public', 'extensions' as $function$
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
end $function$;
