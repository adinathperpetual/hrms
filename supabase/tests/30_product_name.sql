-- Product name checks. Run after schema + all migrations on a throw-away database.
\set ON_ERROR_STOP 1
select set_config('test.default_code', code, false) from companies where is_default \g /dev/null
do $$
declare v json; ok boolean;
begin
  -- starts as the main company's app name
  v := public.platform_branding();
  if (v->>'app_name') is null or (v->>'is_product')::boolean is not true then raise exception 'platform_branding missing: %', v; end if;
  -- no code / unknown code → product; the default company's code → company
  if public.public_branding()::jsonb->>'is_product' is null then raise exception 'no-code should be product'; end if;
  if public.public_branding('nope')::jsonb->>'is_product' is null then raise exception 'unknown code should be product'; end if;
  if public.public_branding((select code from companies where is_default))::jsonb->>'code' <> (select code from companies where is_default) then raise exception 'default company branding wrong'; end if;
  raise notice 'ok: branding sources';
end $$;

-- A stranger (not owner) can't change the product name.
set session_replication_role = replica;  -- skip the sign-up guard just to create a test login
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1', 'stranger@example.com') on conflict do nothing;
set session_replication_role = origin;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', false);
do $$ begin
  begin perform public.save_platform_branding('Hacked', null); raise exception 'stranger could save';
  exception when others then if sqlerrm = 'stranger could save' then raise; end if; end;
  begin perform 1 from public.platform_settings; raise exception 'stranger could read table';
  exception when insufficient_privilege then null; end;
  raise notice 'ok: stranger refused';
end $$;
reset role;

-- The owner can.
insert into public.platform_admins (email) values ('owner@example.com') on conflict do nothing;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f2', 'owner@example.com') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f2', false);
do $$ declare v json; begin
  v := public.save_platform_branding('  Workvista HR  ', null);
  if v->>'app_name' <> 'Workvista HR' then raise exception 'owner save failed: %', v; end if;
  begin perform public.save_platform_branding('X', null); raise exception 'short name accepted';
  exception when others then if sqlerrm = 'short name accepted' then raise; end if; end;
  begin perform public.save_platform_branding('Okay name', 'javascript:alert(1)'); raise exception 'bad logo accepted';
  exception when others then if sqlerrm = 'bad logo accepted' then raise; end if; end;
  raise notice 'ok: owner can rename';
end $$;
reset role;
-- Since 12 Dec 2026 a company link shows the company's own name only when the company has the
-- "own sign-in page" extra (test 50 checks both ways). Give it to the main company here.
update companies set features = features || '{"own_login_page": true}' where is_default;
set role anon;
do $$ begin
  if public.public_branding()::jsonb->>'app_name' <> 'Workvista HR' then raise exception 'anon sees wrong product name'; end if;
  if public.public_branding(current_setting('test.default_code'))::jsonb->>'app_name' = 'Workvista HR' then raise exception 'company lost its own name'; end if;
  raise notice 'ok: sign-in page names';
end $$;
reset role;
select ' -- all product name checks passed';
