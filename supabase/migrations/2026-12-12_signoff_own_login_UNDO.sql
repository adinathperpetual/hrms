-- UNDO for 2026-12-12_signoff_own_login.sql: puts everything back as it was on 12 Dec 2026.
-- Any sign-off text companies wrote is deleted with the columns.

-- 3. Take the switch off every company and package.
update public.companies set features = features - 'own_login_page' where features ? 'own_login_page';
update public.packages  set features = features - 'own_login_page' where features ? 'own_login_page';

-- 2. Sign-in page: back to always showing the company's name and logo.
create or replace function public.public_branding(p_code text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare v json;
begin
  if nullif(btrim(p_code), '') is not null then
    select json_build_object('app_name', s.app_name, 'logo_data', s.logo_data, 'company_name', c.name, 'code', c.code)
      into v
      from public.companies c join public.settings s on s.company_id = c.id
     where c.status = 'active' and c.code = lower(btrim(p_code))
     limit 1;
  end if;
  return coalesce(v, public.platform_branding());
end $$;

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

drop function if exists public.login_branding_for(uuid);

create or replace function public.feature_list() returns jsonb
language sql immutable set search_path = public as $$
  select '{"attendance":true,"gps_check":true,"work_modes":true,"late_marks":true,"regularisation":true,
           "leave":true,"payroll":true,"payslip_emails":true,"travel_expense":true,"hr_letters":true,
           "policies":true,"onboarding_email":true,"managers":true,"birthdays":true}'::jsonb
$$;

-- 1. Sign-off columns.
alter table public.settings drop column if exists sign_off_letter, drop column if exists sign_off_email, drop column if exists sign_off_payslip;
