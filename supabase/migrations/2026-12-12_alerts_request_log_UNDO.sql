-- Undo for 2026-12-12_alerts_request_log.sql.
-- Stops the request alerts and missed punch-in and punch-out alerts, removes the request log
-- (its lines are deleted) and puts my_access() back as it was.
-- Alerts already sent stay in people's notification lists.
drop trigger if exists hrms_request_watch on public.leave_requests;
drop trigger if exists hrms_request_watch on public.attendance_regularizations;
drop trigger if exists hrms_request_watch on public.regularisations;
drop trigger if exists hrms_request_watch on public.profile_change_requests;
drop trigger if exists hrms_request_watch on public.attendance;
drop function if exists public.request_watch();
drop function if exists public.request_event(text, text, jsonb);
drop function if exists public.request_words(text, jsonb);
drop function if exists public.notify_missed_punchouts();
drop function if exists public.notify_missed_punchins(timestamptz);
drop table if exists public.missed_punchin_alerts;
drop function if exists public.alert_desk(uuid);
drop function if exists public.alert_people(uuid[], text, text, uuid);
drop table if exists public.request_log;
alter table public.attendance drop column if exists missed_out_alerted_at;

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
