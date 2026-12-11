-- HRMS Step 5: the SaaS product's own name and logo, editable by the HRMS owner.
-- Written 11 Dec 2026. Tested on hrms-development only; not applied to the live database.
--
-- Who sees which name:
--   * staff of a company see their company's own app name and logo (Settings → Branding), as before;
--   * the HRMS owner, and the sign-in page opened without a company link, see the product name and logo
--     kept here. The owner changes them on the owner screen ("Product name" tab).
-- The starting value is the main company's current app name, so nothing looks different until the owner changes it.

-- ── 1. One row holding the product's name and logo ─────────────────────────
create table if not exists public.platform_settings (
  id           int primary key default 1 check (id = 1),
  product_name text not null check (char_length(btrim(product_name)) between 2 and 60),
  product_logo text,                       -- picture as a data URL (small PNG), or empty for the default mark
  updated_at   timestamptz not null default now()
);
insert into public.platform_settings (id, product_name)
select 1, coalesce((select nullif(btrim(s.app_name), '') from public.settings s
                      join public.companies c on c.id = s.company_id where c.is_default), 'HRMS')
where not exists (select 1 from public.platform_settings);
alter table public.platform_settings enable row level security;   -- no rules: only the functions below read or change it
revoke all on public.platform_settings from anon, authenticated;

-- ── 2. Read it (anyone, even before signing in: it is only a name and a logo) ─
create or replace function public.platform_branding() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('app_name', p.product_name, 'logo_data', p.product_logo, 'company_name', null, 'code', null, 'is_product', true)
    from public.platform_settings p where p.id = 1
$$;

-- ── 3. Change it (HRMS owner only) ──────────────────────────────────────────
create or replace function public.save_platform_branding(p_name text, p_logo text) returns json
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can change the product name.'; end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 2 and 60 then raise exception 'Use 2 to 60 characters for the product name.'; end if;
  if nullif(p_logo, '') is not null and (p_logo !~ '^data:image/(png|jpeg|webp|gif|svg\+xml);base64,' or length(p_logo) > 500000) then
    raise exception 'That logo can''t be used. Upload a PNG, JPG, SVG or WebP image.';
  end if;
  update public.platform_settings set product_name = btrim(p_name), product_logo = nullif(p_logo, ''), updated_at = now() where id = 1;
  return public.platform_branding();
end $$;

-- ── 4. The sign-in page's branding ──────────────────────────────────────────
-- With a company link (?c=code): that company's name and logo. Without one, or with an
-- unknown or paused company: the product's name and logo (before this change it was the main company's).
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

revoke execute on function public.platform_branding() from public;
revoke execute on function public.save_platform_branding(text, text) from public, anon;
grant execute on function public.platform_branding() to anon, authenticated;
grant execute on function public.save_platform_branding(text, text) to authenticated;
grant execute on function public.public_branding(text) to anon, authenticated;
