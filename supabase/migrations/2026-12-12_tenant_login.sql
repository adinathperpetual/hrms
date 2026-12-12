-- =====================================================================
--  Sign-in page finds the company from the email, 12 Dec 2026
--
--  company_for_email(email): the sign-in page calls this after the person types
--  their email, to show their company's name and logo. It only answers when exactly
--  one active company has an active staff member with that email; otherwise it shows
--  the product's own name. It returns only what the sign-in page already shows for
--  that company (name, logo, code), never anything about the person.
--  The ?c=<code> link keeps working as before.
--
--  Also makes the default company name, app name and welcome subject neutral for
--  new companies (existing companies keep what they saved).
--
--  Safe to run twice. Undo: 2026-12-12_tenant_login_UNDO.sql
-- =====================================================================

create or replace function public.company_for_email(p_email text) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_ids uuid[];
begin
  select array_agg(distinct e.company_id) into v_ids
    from public.employees e join public.companies c on c.id = e.company_id
   where e.active and c.status = 'active' and lower(e.email) = lower(btrim(coalesce(p_email, '')));
  if coalesce(array_length(v_ids, 1), 0) <> 1 then return public.platform_branding(); end if;
  return (select json_build_object('app_name', s.app_name, 'logo_data', s.logo_data, 'company_name', c.name, 'code', c.code)
            from public.companies c join public.settings s on s.company_id = c.id where c.id = v_ids[1] limit 1);
end $$;
revoke execute on function public.company_for_email(text) from public;
grant execute on function public.company_for_email(text) to anon, authenticated;

alter table public.settings alter column company_name set default '';
alter table public.settings alter column app_name set default 'HRMS';
alter table public.settings alter column onboarding_subject set default 'Welcome aboard';
