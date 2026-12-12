-- HRMS: document sign-off per company, and "own sign-in page" as a package feature.
-- Written 12 Dec 2026 (IST). Tested on hrms-development first.
-- Undo: 2026-12-12_signoff_own_login_UNDO.sql
--
-- 1. Sign-off on documents. Each company can write its own closing words
--    (for example "Yours sincerely," or "Best regards,") in Settings →
--    Sign-off on documents. Empty = the app's usual wording, so nothing
--    changes until a company writes its own.
-- 2. Own sign-in page. A new feature switch, own_login_page. When it is ON for
--    a company, its sign-in page (its ?c= link, or after typing a work email)
--    shows the company's own name and logo. When it is OFF, the sign-in page
--    shows the HRMS product's name and logo (owner screen → Product name).
--    It starts OFF for every package. The owner switches it on per package
--    (Packages screen) or for one company (Companies screen).
-- 3. Perpetual Capital gets it switched on for itself only (a company
--    override), so its staff keep seeing "Perpetual Capital HRMS".

-- ── 1. Sign-off columns on each company's settings row ────────────────────
alter table public.settings
  add column if not exists sign_off_letter  text check (sign_off_letter  is null or char_length(sign_off_letter)  <= 300),
  add column if not exists sign_off_email   text check (sign_off_email   is null or char_length(sign_off_email)   <= 300),
  add column if not exists sign_off_payslip text check (sign_off_payslip is null or char_length(sign_off_payslip) <= 160);
comment on column public.settings.sign_off_letter  is 'Closing lines on HR letters; {company} = company name. Empty = "Yours sincerely, / For {company}".';
comment on column public.settings.sign_off_email   is 'Closing lines of payslip emails; {company} = company name. Empty = "Warm regards, / HR Team, {company}".';
comment on column public.settings.sign_off_payslip is 'Note at the bottom of salary slips. Empty = "This is a computer-generated salary slip ...".';

-- ── 2. The feature list gets the new switch, starting OFF ─────────────────
create or replace function public.feature_list() returns jsonb
language sql immutable set search_path = public as $$
  select '{"attendance":true,"gps_check":true,"work_modes":true,"late_marks":true,"regularisation":true,
           "leave":true,"payroll":true,"payslip_emails":true,"travel_expense":true,"hr_letters":true,
           "policies":true,"onboarding_email":true,"managers":true,"birthdays":true,
           "own_login_page":false}'::jsonb
$$;

-- What the sign-in page shows for one company: its own name and logo when its
-- package (or the owner, for this company) allows it; otherwise the product's.
-- The company's short code is always returned, so sign-in still finds the right company.
create or replace function public.login_branding_for(p_company uuid) returns json
language plpgsql stable security definer set search_path = public as $$
declare v json;
begin
  if public.has_feature('own_login_page', p_company) then
    select json_build_object('app_name', s.app_name, 'logo_data', s.logo_data, 'company_name', c.name, 'code', c.code)
      into v
      from public.companies c join public.settings s on s.company_id = c.id
     where c.id = p_company limit 1;
  end if;
  return coalesce(v, (public.platform_branding()::jsonb
                      || jsonb_build_object('code', (select code from public.companies where id = p_company)))::json);
end $$;
revoke execute on function public.login_branding_for(uuid) from public, anon, authenticated;

-- Sign-in page opened with a company link (?c=code).
create or replace function public.public_branding(p_code text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  if nullif(btrim(p_code), '') is not null then
    select c.id into v_id from public.companies c
     where c.status = 'active' and c.code = lower(btrim(p_code)) limit 1;
  end if;
  if v_id is null then return public.platform_branding(); end if;
  return public.login_branding_for(v_id);
end $$;

-- Sign-in page after a work email is typed.
create or replace function public.company_for_email(p_email text) returns json
language plpgsql stable security definer set search_path = public as $$
declare v_ids uuid[];
begin
  select array_agg(distinct e.company_id) into v_ids
    from public.employees e join public.companies c on c.id = e.company_id
   where e.active and c.status = 'active' and lower(e.email) = lower(btrim(coalesce(p_email, '')));
  if coalesce(array_length(v_ids, 1), 0) <> 1 then return public.platform_branding(); end if;
  return public.login_branding_for(v_ids[1]);
end $$;

grant execute on function public.public_branding(text) to anon, authenticated;
grant execute on function public.company_for_email(text) to anon, authenticated;

-- ── 3. Perpetual Capital: switched on for this company only ───────────────
update public.companies
   set features = coalesce(features, '{}'::jsonb) || '{"own_login_page": true}'::jsonb
 where code = 'perpetual';
