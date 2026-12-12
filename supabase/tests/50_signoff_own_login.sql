-- Sign-off and own sign-in page checks. Run after schema + all migrations on a throw-away database.
\set ON_ERROR_STOP 1
do $$
declare v_def uuid := (select id from companies where is_default); v_other uuid; v jsonb;
begin
  -- A second company on the same package, without the extra.
  insert into companies (name, code, package_id) values ('Other Traders', 'other-test', (select package_id from companies where id = v_def))
  returning id into v_other;
  insert into settings (company_id, app_name, company_name) values (v_other, 'Other Traders HR', 'Other Traders');

  -- The switch exists and starts OFF.
  if (public.feature_list()->>'own_login_page')::boolean is not false then raise exception 'own_login_page should start off'; end if;
  if public.has_feature('own_login_page', v_other) then raise exception 'other company should not have it'; end if;

  -- Without it: product name, but the company code still comes back (so sign-in finds the company).
  v := public.public_branding('other-test')::jsonb;
  if (v->>'is_product') is null or v->>'code' <> 'other-test' or v->>'company_name' is not null then raise exception 'off: wrong branding %', v - 'logo_data'; end if;

  -- Switched on for this company only: its own name.
  update companies set features = features || '{"own_login_page": true}' where id = v_other;
  v := public.public_branding('other-test')::jsonb;
  if v->>'app_name' <> 'Other Traders HR' or v->>'is_product' is not null then raise exception 'company switch: wrong branding %', v - 'logo_data'; end if;
  update companies set features = features - 'own_login_page' where id = v_other;

  -- Switched on in the package: every company on it gets it.
  update packages set features = features || '{"own_login_page": true}' where id = (select package_id from companies where id = v_other);
  if (public.public_branding('other-test')::jsonb->>'company_name') <> 'Other Traders' then raise exception 'package switch did not work'; end if;
  update packages set features = features - 'own_login_page' where id = (select package_id from companies where id = v_other);

  -- Email lookup follows the same rule.
  insert into employees (company_id, emp_code, full_name, email, role, active, joining_date) values (v_other, 'O001', 'Olive Test', 'olive@other.example', 'employee', true, current_date);
  v := public.company_for_email('OLIVE@other.example')::jsonb;
  if (v->>'is_product') is null or v->>'code' <> 'other-test' then raise exception 'email lookup: %', v - 'logo_data'; end if;

  -- Signed-out visitors can't call the helper directly.
  if has_function_privilege('anon', 'public.login_branding_for(uuid)', 'execute') then raise exception 'anon can call login_branding_for'; end if;

  -- Sign-off columns: empty by default, long text refused.
  if (select sign_off_letter from settings where company_id = v_other) is not null then raise exception 'sign-off should start empty'; end if;
  update settings set sign_off_letter = E'Best regards,\nFor {company}' where company_id = v_other;
  begin update settings set sign_off_payslip = repeat('x', 161) where company_id = v_other; raise exception 'long note accepted';
  exception when check_violation then null; end;

  delete from employees where company_id = v_other; delete from settings where company_id = v_other; delete from companies where id = v_other;
  raise notice 'ok: sign-off and own sign-in page';
end $$;
