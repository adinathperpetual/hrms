-- UNDO for Step 5 (product name). Puts the sign-in page back to showing the main company's
-- name when opened without a company link, and removes the product name and logo.
create or replace function public.public_branding(p_code text default null) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('app_name', s.app_name, 'logo_data', s.logo_data, 'company_name', c.name, 'code', c.code)
    from public.companies c join public.settings s on s.company_id = c.id
   where c.status = 'active' and (case when nullif(btrim(p_code), '') is null then c.is_default else c.code = lower(btrim(p_code)) end)
   limit 1
$$;
grant execute on function public.public_branding(text) to anon, authenticated;
drop function if exists public.save_platform_branding(text, text);
drop function if exists public.platform_branding();
drop table if exists public.platform_settings;
