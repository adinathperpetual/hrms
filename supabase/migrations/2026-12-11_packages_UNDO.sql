-- =============================================================================
-- step4_packages_UNDO.sql — remove packages and go back to step 3 (per-company
-- switches only). Each company keeps exactly the switches and staff limit it had
-- through its package, so nothing changes for its staff.
-- =============================================================================

-- 1. Fold each company's package into its own switches and limit.
update public.companies c
   set features = public.company_features(c.id),
       max_employees = public.company_staff_limit(c.id),
       plan = coalesce(p.name, c.plan)
  from public.packages p where p.id = c.package_id;

-- 2. Remove the package functions.
drop function if exists public.list_packages();
drop function if exists public.save_package(uuid, text, text, numeric, text, text, text, int, jsonb, boolean, int);
drop function if exists public.delete_package(uuid);
drop function if exists public.create_company(text, text, text, text, text, uuid, jsonb, int);
drop function if exists public.update_company(uuid, text, text, uuid, jsonb, int, boolean);
drop function if exists public.list_companies();

-- 3. Step 3 versions of the changed functions.
create or replace function public.has_feature(p_key text, p_company uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (c.features ->> p_key)::boolean from public.companies c
                    where c.id = coalesce(p_company, public.current_company_id())), true)
$$;
create or replace function public.employee_limit_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_max int;
begin
  if not new.active or (tg_op = 'UPDATE' and old.active and old.company_id = new.company_id) then return new; end if;
  select max_employees into v_max from public.companies where id = new.company_id;
  if v_max is not null and (select count(*) from public.employees where company_id = new.company_id and active and id <> new.id) >= v_max then
    raise exception 'Your plan allows % active employees. Ask us to raise the limit, or mark someone inactive first.', v_max;
  end if;
  return new;
end $$;
create or replace function public.my_access() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'is_platform_admin', public.is_platform_admin(),
    'company', (select json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'status', c.status, 'plan', c.plan,
                       'features', public.feature_list() || c.features, 'max_employees', c.max_employees)
                  from public.companies c where c.id = public.current_company_id()))
$$;
create or replace function public.create_company(p_name text, p_code text, p_admin_name text, p_admin_email text,
  p_admin_code text default 'A001', p_features jsonb default '{}'::jsonb, p_max_employees int default null, p_plan text default 'standard')
returns json language plpgsql security definer set search_path = public as $$
declare v_company public.companies; v_email text := lower(btrim(p_admin_email)); v_admin uuid;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can add companies.'; end if;
  if length(btrim(coalesce(p_admin_name, ''))) < 2 then raise exception 'Enter the admin''s full name.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid admin email.'; end if;
  if exists (select 1 from public.employees where lower(email) = v_email) then
    raise exception '% is already used by a staff member. One email can belong to one company only.', v_email;
  end if;
  if exists (select 1 from public.companies where code = lower(btrim(p_code))) then
    raise exception 'The short name "%" is taken. Pick another.', lower(btrim(p_code));
  end if;
  insert into public.companies (name, code, plan, features, max_employees)
  values (btrim(p_name), lower(btrim(p_code)), coalesce(nullif(btrim(p_plan), ''), 'standard'),
          coalesce(p_features, '{}'::jsonb), p_max_employees)
  returning * into v_company;
  insert into public.settings (company_id, company_name, app_name, onboarding_subject, go_live_date)
  values (v_company.id, v_company.name, left(v_company.name || ' HRMS', 60), 'Welcome to ' || v_company.name, public.today_ist());
  insert into public.employees (company_id, emp_code, full_name, email, joining_date, role)
  values (v_company.id, coalesce(nullif(btrim(p_admin_code), ''), 'A001'), btrim(p_admin_name), v_email, public.today_ist(), 'admin')
  returning id into v_admin;
  return json_build_object('company', row_to_json(v_company), 'admin_id', v_admin);
end $$;

-- Change a company's name, package, switches, staff limit or status (active / suspended). Owners only.
create or replace function public.update_company(p_id uuid, p_name text default null, p_status text default null,
  p_plan text default null, p_features jsonb default null, p_max_employees int default null, p_clear_limit boolean default false)
returns public.companies language plpgsql security definer set search_path = public as $$
declare v_row public.companies;
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can change a company.'; end if;
  update public.companies set
    name = coalesce(nullif(btrim(p_name), ''), name),
    status = coalesce(p_status, status),
    plan = coalesce(nullif(btrim(p_plan), ''), plan),
    features = case when p_features is null then features else features || p_features end,
    max_employees = case when p_clear_limit then null else coalesce(p_max_employees, max_employees) end
  where id = p_id returning * into v_row;
  if v_row.id is null then raise exception 'Company not found.'; end if;
  return v_row;
end $$;

-- The owner's list of companies: counts only, no staff details apart from who the admins are.
create or replace function public.list_companies()
returns table(id uuid, name text, code text, status text, plan text, features jsonb, max_employees int, is_default boolean,
              created_at timestamptz, active_employees bigint, admin_emails text[])
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the HRMS owner can see the company list.'; end if;
  return query
    select c.id, c.name, c.code, c.status, c.plan, public.feature_list() || c.features, c.max_employees, c.is_default, c.created_at,
           (select count(*) from public.employees e where e.company_id = c.id and e.active),
           (select array_agg(e.email order by e.email) from public.employees e where e.company_id = c.id and e.active and e.role = 'admin')
      from public.companies c order by c.is_default desc, c.name;
end $$;
revoke execute on function public.employee_limit_guard() from public, anon, authenticated;
revoke execute on function public.create_company(text, text, text, text, text, jsonb, int, text) from public, anon;
revoke execute on function public.update_company(uuid, text, text, text, jsonb, int, boolean) from public, anon;
revoke execute on function public.list_companies() from public, anon;
grant execute on function public.create_company(text, text, text, text, text, jsonb, int, text) to authenticated;
grant execute on function public.update_company(uuid, text, text, text, jsonb, int, boolean) to authenticated;
grant execute on function public.list_companies() to authenticated;

-- 4. Remove the package column, helpers and table.
drop function if exists public.company_features(uuid);
drop function if exists public.company_staff_limit(uuid);
alter table public.companies drop column if exists package_id;
drop table if exists public.packages;
