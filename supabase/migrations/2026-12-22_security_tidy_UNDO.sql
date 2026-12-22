-- Undo of 2026-12-22_security_tidy.sql
grant execute on function public.compliance_fill() to public, anon, authenticated;
grant execute on function public.employee_kyc_fill() to public, anon, authenticated;
grant execute on function public.company_locked(uuid) to public, anon, authenticated;
grant execute on function public.company_features(uuid) to public, anon, authenticated;
grant execute on function public.company_staff_limit(uuid) to public, anon, authenticated;

create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
 returns void language plpgsql security definer set search_path to 'public' as $function$
declare v_me uuid := public.current_employee_id();
begin
  if v_me is null then raise exception 'Not signed in as a staff member'; end if;
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'This device gave an address the HRMS cannot use';
  end if;
  insert into public.push_subscriptions (employee_id, company_id, endpoint, p256dh, auth, user_agent)
  values (v_me, public.current_company_id(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
     set employee_id = excluded.employee_id, company_id = excluded.company_id,
         p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
end $function$;

alter function public.ip_in_office(inet, cidr[]) reset search_path;
alter function public.saturday_kind(date, public.settings) reset search_path;

grant truncate, trigger, references on all tables in schema public to anon, authenticated;

do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit') then
    execute 'update storage.buckets set file_size_limit = null where id in (''company-docs'', ''proofs'', ''compliance'')';
  end if;
end $$;
