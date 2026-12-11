-- =====================================================================
-- Step 4: packages with prices (runs after step 3, multi-company)
-- ---------------------------------------------------------------------
-- What this does, in plain words:
--   * A new "packages" list that the HRMS owner creates and edits: name,
--     price, how the price is counted (a flat amount, or per active staff
--     member), how often it's billed, a staff limit, and which features
--     it includes.
--   * Each company is on one package. Its features come from that package.
--   * The owner can still switch any single feature on or off for one
--     company. That choice beats the package (an "override").
--   * A feature added in the future: its starting value for every package
--     comes from feature_list() below. After that, each package decides.
--
-- How a company's switches are worked out (company_features):
--   feature_list() defaults  →  then the package's ticks  →  then the company's own overrides.
--
-- Safe to run once. The undo script is step4_packages_UNDO.sql.
-- =====================================================================

-- ---------------------------------------------------------------- 1. the packages list
create table if not exists public.packages (
  id            uuid primary key default gen_random_uuid(),
  name          text not null unique check (length(btrim(name)) between 2 and 60),
  description   text not null default '',
  price         numeric(12, 2) not null default 0 check (price >= 0),
  currency      text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  pricing       text not null default 'per_employee' check (pricing in ('flat', 'per_employee')), -- flat amount, or amount × active staff
  billing       text not null default 'monthly' check (billing in ('monthly', 'yearly')),
  max_employees int check (max_employees is null or max_employees > 0),  -- staff limit (blank = no limit)
  features      jsonb not null default '{}'::jsonb,   -- which features are included: {"leave": true, "payroll": false, ...}
  active        boolean not null default true,        -- false = can't be picked for new companies (old ones keep it)
  sort_order    int not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.packages enable row level security;  -- no rules: only the owner functions below read or change it
revoke all on public.packages from anon, authenticated;
grant select on public.packages to service_role;

-- Each company points at one package.
alter table public.companies add column if not exists package_id uuid references public.packages(id) on delete restrict;

-- A starting package so every existing company has one: everything included, no limit, price 0
-- (the owner sets the real price on the Packages screen).
insert into public.packages (name, description, price, pricing, billing, features, sort_order)
select 'Standard', 'Everything included', 0, 'per_employee', 'monthly', public.feature_list(), 1
where not exists (select 1 from public.packages);

update public.companies set package_id = (select id from public.packages order by sort_order, created_at limit 1)
 where package_id is null;
alter table public.companies alter column package_id set not null;

-- Companies' own switches become overrides: keep only the ones that differ from their package.
update public.companies c
   set features = coalesce((select jsonb_object_agg(k, v) from jsonb_each(c.features) as e(k, v)
                             where (public.feature_list() || p.features) -> k is distinct from v), '{}'::jsonb),
       plan = p.name
  from public.packages p where p.id = c.package_id;

-- ---------------------------------------------------------------- 2. working out a company's switches
-- Every switch with its value for this company: defaults, then the package, then the company's overrides.
create or replace function public.company_features(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select public.feature_list() || coalesce(p.features, '{}'::jsonb) || coalesce(c.features, '{}'::jsonb)
    from public.companies c left join public.packages p on p.id = c.package_id
   where c.id = p_company
$$;
revoke execute on function public.company_features(uuid) from public, anon;
grant execute on function public.company_features(uuid) to authenticated, service_role;

-- The staff limit for a company: its own limit if the owner set one, else its package's.
create or replace function public.company_staff_limit(p_company uuid) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(c.max_employees, p.max_employees)
    from public.companies c left join public.packages p on p.id = c.package_id where c.id = p_company
$$;
revoke execute on function public.company_staff_limit(uuid) from public, anon;
grant execute on function public.company_staff_limit(uuid) to authenticated, service_role;

-- Is a feature on for a company (default: the signed-in person's company)?
create or replace function public.has_feature(p_key text, p_company uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((public.company_features(coalesce(p_company, public.current_company_id())) ->> p_key)::boolean, true)
$$;

-- What the app needs: company, package name, switches, staff limit, and whether this login is an owner.
create or replace function public.my_access() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'is_platform_admin', public.is_platform_admin(),
    'company', (select json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'status', c.status,
                       'plan', coalesce(p.name, c.plan), 'features', public.company_features(c.id),
                       'max_employees', public.company_staff_limit(c.id))
                  from public.companies c left join public.packages p on p.id = c.package_id
                 where c.id = public.current_company_id()))
$$;

-- Staff limit check uses the package limit too.
create or replace function public.employee_limit_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  if not new.active or (tg_op = 'UPDATE' and old.active and old.company_id = new.company_id) then return new; end if;
  v_max := public.company_staff_limit(new.company_id);
  if v_max is not null and (select count(*) from public.employees where company_id = new.company_id and active and id <> new.id) >= v_max then
    raise exception 'Your plan allows % active employees. Ask us to raise the limit, or mark someone inactive first.', v_max;
  end if;
  return new;
end $$;
revoke execute on function public.employee_limit_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------- 3. owner functions for packages
-- The package list, with how many companies use each one.
create or replace function public.list_packages()
returns table(id uuid, name text, description text, price numeric, currency text, pricing text, billing text,
              max_employees int, features jsonb, active boolean, sort_order int, companies bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can see packages.'; end if;
  return query
    select p.id, p.name, p.description, p.price, p.currency, p.pricing, p.billing, p.max_employees,
           public.feature_list() || p.features, p.active, p.sort_order,
           (select count(*) from public.companies c where c.package_id = p.id)
      from public.packages p order by p.active desc, p.sort_order, p.name;
end $$;

-- Add a package (no id) or change one (with id). Changes reach every company on it straight away.
create or replace function public.save_package(p_id uuid, p_name text, p_description text, p_price numeric,
  p_currency text, p_pricing text, p_billing text, p_max_employees int, p_features jsonb, p_active boolean, p_sort_order int default 0)
returns public.packages language plpgsql security definer set search_path = public as $$
declare v_row public.packages;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can change packages.'; end if;
  if length(btrim(coalesce(p_name, ''))) < 2 then raise exception 'Enter a package name.'; end if;
  if coalesce(p_price, -1) < 0 then raise exception 'Enter a price of 0 or more.'; end if;
  if exists (select 1 from public.packages where lower(name) = lower(btrim(p_name)) and id is distinct from p_id) then
    raise exception 'There is already a package called "%".', btrim(p_name);
  end if;
  if p_id is null then
    insert into public.packages (name, description, price, currency, pricing, billing, max_employees, features, active, sort_order)
    values (btrim(p_name), coalesce(btrim(p_description), ''), p_price, upper(coalesce(nullif(btrim(p_currency), ''), 'INR')),
            coalesce(p_pricing, 'per_employee'), coalesce(p_billing, 'monthly'), p_max_employees,
            coalesce(p_features, '{}'::jsonb), coalesce(p_active, true), coalesce(p_sort_order, 0))
    returning * into v_row;
  else
    update public.packages set name = btrim(p_name), description = coalesce(btrim(p_description), ''), price = p_price,
           currency = upper(coalesce(nullif(btrim(p_currency), ''), 'INR')), pricing = coalesce(p_pricing, pricing),
           billing = coalesce(p_billing, billing), max_employees = p_max_employees,
           features = coalesce(p_features, features), active = coalesce(p_active, active),
           sort_order = coalesce(p_sort_order, sort_order), updated_at = now()
     where id = p_id returning * into v_row;
    if v_row.id is null then raise exception 'Package not found.'; end if;
    update public.companies set plan = v_row.name where package_id = v_row.id;  -- keep the old text column in step
  end if;
  return v_row;
end $$;

-- Remove a package that no company uses. A package in use can only be hidden (active = false).
create or replace function public.delete_package(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can remove packages.'; end if;
  if exists (select 1 from public.companies where package_id = p_id) then
    raise exception 'Companies still use this package. Move them to another package first, or hide it instead.';
  end if;
  delete from public.packages where id = p_id;
end $$;

-- ---------------------------------------------------------------- 4. companies now pick a package
-- create_company gains the package; its switches are overrides only (usually none).
drop function if exists public.create_company(text, text, text, text, text, jsonb, int, text);
create or replace function public.create_company(p_name text, p_code text, p_admin_name text, p_admin_email text,
  p_admin_code text default 'A001', p_package_id uuid default null, p_features jsonb default '{}'::jsonb, p_max_employees int default null)
returns json language plpgsql security definer set search_path = public as $$
declare v_company public.companies; v_pkg public.packages; v_email text := lower(btrim(p_admin_email)); v_admin uuid;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can add companies.'; end if;
  select * into v_pkg from public.packages where id = p_package_id and active;
  if v_pkg.id is null then raise exception 'Pick a package for this company.'; end if;
  if length(btrim(coalesce(p_admin_name, ''))) < 2 then raise exception 'Enter the admin''s full name.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid admin email.'; end if;
  if exists (select 1 from public.employees where lower(email) = v_email) then
    raise exception '% is already used by a staff member. One email can belong to one company only.', v_email;
  end if;
  if exists (select 1 from public.companies where code = lower(btrim(p_code))) then
    raise exception 'The short name "%" is taken. Pick another.', lower(btrim(p_code));
  end if;
  insert into public.companies (name, code, plan, package_id, features, max_employees)
  values (btrim(p_name), lower(btrim(p_code)), v_pkg.name, v_pkg.id, coalesce(p_features, '{}'::jsonb), p_max_employees)
  returning * into v_company;
  insert into public.settings (company_id, company_name, app_name, onboarding_subject, go_live_date)
  values (v_company.id, v_company.name, left(v_company.name || ' HRMS', 60), 'Welcome to ' || v_company.name, public.today_ist());
  insert into public.employees (company_id, emp_code, full_name, email, joining_date, role)
  values (v_company.id, coalesce(nullif(btrim(p_admin_code), ''), 'A001'), btrim(p_admin_name), v_email, public.today_ist(), 'admin')
  returning id into v_admin;
  return json_build_object('company', row_to_json(v_company), 'admin_id', v_admin);
end $$;

-- update_company: p_features now REPLACES the company's overrides (send {} to follow the package exactly).
drop function if exists public.update_company(uuid, text, text, text, jsonb, int, boolean);
create or replace function public.update_company(p_id uuid, p_name text default null, p_status text default null,
  p_package_id uuid default null, p_features jsonb default null, p_max_employees int default null, p_clear_limit boolean default false)
returns public.companies language plpgsql security definer set search_path = public as $$
declare v_row public.companies; v_pkg public.packages;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can change a company.'; end if;
  if p_package_id is not null then
    select * into v_pkg from public.packages where id = p_package_id;
    if v_pkg.id is null then raise exception 'Package not found.'; end if;
  end if;
  update public.companies set
    name = coalesce(nullif(btrim(p_name), ''), name),
    status = coalesce(p_status, status),
    package_id = coalesce(v_pkg.id, package_id),
    plan = coalesce(v_pkg.name, plan),
    features = coalesce(p_features, features),
    max_employees = case when p_clear_limit then null else coalesce(p_max_employees, max_employees) end
  where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Company not found.'; end if;
  return v_row;
end $$;

-- The owner's list: adds the package, the switches as worked out, the overrides, and the price this month.
drop function if exists public.list_companies();
create or replace function public.list_companies()
returns table(id uuid, name text, code text, status text, plan text, package_id uuid, features jsonb, overrides jsonb,
              max_employees int, own_limit int, is_default boolean, created_at timestamptz, active_employees bigint,
              admin_emails text[], price numeric, currency text, billing text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can see the company list.'; end if;
  return query
    with s as (
      select c.*, p.name as pkg_name, p.price as pkg_price, p.pricing, p.currency as pkg_currency, p.billing as pkg_billing,
             (select count(*) from public.employees e where e.company_id = c.id and e.active) as staff
        from public.companies c left join public.packages p on p.id = c.package_id)
    select s.id, s.name, s.code, s.status, coalesce(s.pkg_name, s.plan), s.package_id, public.company_features(s.id), s.features,
           public.company_staff_limit(s.id), s.max_employees, s.is_default, s.created_at, s.staff,
           (select array_agg(e.email order by e.email) from public.employees e where e.company_id = s.id and e.active and e.role = 'admin'),
           case when s.pricing = 'flat' then s.pkg_price else s.pkg_price * s.staff end, s.pkg_currency, s.pkg_billing
      from s order by s.is_default desc, s.name;
end $$;

-- Who may call what.
revoke execute on function public.list_packages() from public, anon;
revoke execute on function public.save_package(uuid, text, text, numeric, text, text, text, int, jsonb, boolean, int) from public, anon;
revoke execute on function public.delete_package(uuid) from public, anon;
revoke execute on function public.create_company(text, text, text, text, text, uuid, jsonb, int) from public, anon;
revoke execute on function public.update_company(uuid, text, text, uuid, jsonb, int, boolean) from public, anon;
revoke execute on function public.list_companies() from public, anon;
grant execute on function public.list_packages() to authenticated;
grant execute on function public.save_package(uuid, text, text, numeric, text, text, text, int, jsonb, boolean, int) to authenticated;
grant execute on function public.delete_package(uuid) to authenticated;
grant execute on function public.create_company(text, text, text, text, text, uuid, jsonb, int) to authenticated;
grant execute on function public.update_company(uuid, text, text, uuid, jsonb, int, boolean) to authenticated;
grant execute on function public.list_companies() to authenticated;
