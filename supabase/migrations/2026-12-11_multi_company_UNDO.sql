-- =============================================================================
-- step3_undo.sql — put the HRMS back to "one company only", exactly as it was
-- before step3_multi_company.sql.
--
-- When to use: only if something goes wrong right after step 3 goes live.
-- What it does, in order:
--   0. Deletes every row that belongs to any company other than Perpetual
--      Capital (there should be none on the live system at that point).
--   1. Puts the old file-storage rules back.
--   2. Removes the automatic "fill in the company" triggers and the staff limit.
--   3. Removes the "same company only" access rules.
--   4. Puts the old keys back (one settings row, one letterhead, holidays by date,
--      employee codes unique across the whole system).
--   5. Puts the old versions of the changed functions back (copied from the live
--      database on 11 Dec 2026, before step 3).
--   6. Removes the company column from every table and the new helper functions.
--   7. Removes the companies and HRMS-owner tables.
-- Perpetual Capital's own staff, attendance, leave and payslips are kept.
-- =============================================================================

-- ── 0. Remove other companies' rows ─────────────────────────────────────────
do $$
declare t text; v_default uuid := (select id from public.companies where is_default);
begin
  -- Child tables first, staff last (deleting staff also deletes their records).
  foreach t in array array['attendance','leave_requests','salary_adjustments','payslips','hr_documents','regularisations',
                           'profile_change_requests','notifications','holidays','settings','letterheads','outbox',
                           'company_documents','office_locations','work_modes','employees'] loop
    if to_regclass('public.' || t) is not null then
      execute format('delete from public.%I where company_id <> %L', t, v_default);
    end if;
  end loop;
end $$;

-- ── 1. Old file-storage rules ───────────────────────────────────────────────
drop policy if exists hrms_docs_read on storage.objects;
create policy hrms_docs_read on storage.objects for select to authenticated
  using (bucket_id = 'company-docs');
drop policy if exists hrms_docs_write on storage.objects;
create policy hrms_docs_write on storage.objects for all to authenticated
  using (bucket_id = 'company-docs' and public.is_hr())
  with check (bucket_id = 'company-docs' and public.is_hr());
drop policy if exists hrms_proofs_own on storage.objects;
create policy hrms_proofs_own on storage.objects for insert to authenticated
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = (public.current_employee_id())::text);
drop policy if exists hrms_proofs_read on storage.objects;
create policy hrms_proofs_read on storage.objects for select to authenticated
  using (bucket_id = 'proofs' and ((storage.foldername(name))[1] = (public.current_employee_id())::text or public.is_hr()));

-- ── 2. Triggers added by step 3 ─────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['attendance','leave_requests','salary_adjustments','payslips','hr_documents','regularisations',
                           'profile_change_requests','notifications'] loop
    execute format('drop trigger if exists hrms_fill_company on public.%I', t);
  end loop;
end $$;
drop trigger if exists hrms_employee_limit on public.employees;

-- ── 3. "Same company only" access rules ─────────────────────────────────────
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' loop
    execute format('drop policy if exists %I on public.%I', t || '_same_company', t);
  end loop;
end $$;
drop policy if exists companies_read_own on public.companies;

-- ── 4. Old keys ─────────────────────────────────────────────────────────────
-- Links to staff / offices / work modes go back to plain one-column links.
do $$
declare t text;
begin
  foreach t in array array['attendance','leave_requests','salary_adjustments','payslips','hr_documents','regularisations',
                           'profile_change_requests','notifications'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_employee_id_fkey');
    execute format('alter table public.%I add constraint %I foreign key (employee_id) references public.employees (id) on delete cascade',
                   t, t || '_employee_id_fkey');
  end loop;
end $$;
alter table public.attendance drop constraint if exists attendance_in_office_id_fkey;
alter table public.attendance add constraint attendance_in_office_id_fkey
  foreign key (in_office_id) references public.office_locations (id) on delete set null;
alter table public.attendance drop constraint if exists attendance_out_office_id_fkey;
alter table public.attendance add constraint attendance_out_office_id_fkey
  foreign key (out_office_id) references public.office_locations (id) on delete set null;
alter table public.attendance drop constraint if exists attendance_work_mode_id_fkey;
alter table public.attendance add constraint attendance_work_mode_id_fkey
  foreign key (work_mode_id) references public.work_modes (id) on delete set null;
alter table public.employees drop constraint if exists employees_reports_to_fkey;
alter table public.employees add constraint employees_reports_to_fkey
  foreign key (reports_to) references public.employees (id) on delete set null;

alter table public.employees drop constraint if exists employees_id_company_key;
alter table public.office_locations drop constraint if exists office_locations_id_company_key;
alter table public.work_modes drop constraint if exists work_modes_id_company_key;
alter table public.employees drop constraint if exists employees_company_emp_code_key;
alter table public.employees add constraint employees_emp_code_key unique (emp_code);

alter table public.settings drop constraint if exists settings_pkey;
alter table public.settings add primary key (id);
alter table public.settings add constraint settings_id_check check (id = 1);
alter table public.letterheads drop constraint if exists letterheads_pkey;
alter table public.letterheads add primary key (id);
alter table public.letterheads add constraint letterheads_id_check check (id = 1);
alter table public.holidays drop constraint if exists holidays_pkey;
alter table public.holidays add primary key (date);

-- ── 5. Old versions of the changed functions (live copy, 11 Dec 2026) ───────
CREATE OR REPLACE FUNCTION public.day_weight(d date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when extract(dow from d)::int = any (s.week_offs) or exists (select 1 from public.holidays h where h.date = d) then 0
    when extract(dow from d)::int = 6 and ceil(extract(day from d) / 7.0)::int = any (s.short_saturdays) then 0.5
    else 1 end
  from public.settings s where s.id = 1
$function$;

CREATE OR REPLACE FUNCTION public.working_days(p_from date, p_to date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(p_from, p_to, interval '1 day') g
$function$;

CREATE OR REPLACE FUNCTION public.leave_used(p_emp uuid, p_paid boolean, p_status text)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is not null and not public.is_hr()
     and p_emp is distinct from public.current_employee_id() and not public.is_manager_of(p_emp) then
    raise exception 'You can only see your own leave.';
  end if;
  return (
    select coalesce(sum(case when l.half_day then l.days else (
             select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(l.from_date, l.to_date, interval '1 day') g
              where not exists (select 1 from public.attendance a where a.employee_id = l.employee_id and a.work_date = g::date and a.in_time is not null)) end), 0)
      from public.leave_requests l where l.employee_id = p_emp and l.paid = p_paid and l.status = p_status);
end $function$;

CREATE OR REPLACE FUNCTION public.leave_balance(p_employee uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp public.employees; v_set public.settings; v_start date; v_today date := public.today_ist();
  v_months int := 0; v_earned numeric; v_taken numeric; v_pending numeric; v_unpaid numeric;
begin
  select * into v_emp from public.employees where id = coalesce(p_employee, public.current_employee_id());
  if v_emp.id is null then raise exception 'No employee record is linked to this login.'; end if;
  if v_emp.user_id is distinct from auth.uid() and not public.is_hr() and not public.is_manager_of(v_emp.id) and auth.uid() is not null then
    raise exception 'You can only see your own leave balance.';
  end if;
  select * into v_set from public.settings where id = 1;
  if v_emp.joining_date >= v_set.go_live_date then
    v_start := date_trunc('month', v_emp.joining_date)::date
               + case when extract(day from v_emp.joining_date) > 15 then interval '1 month' else interval '0' end;
  else v_start := date_trunc('month', v_set.go_live_date)::date; end if;
  if v_start <= date_trunc('month', v_today)::date then
    v_months := (extract(year from v_today)::int * 12 + extract(month from v_today)::int)
              - (extract(year from v_start)::int * 12 + extract(month from v_start)::int) + 1;
  end if;
  v_earned  := v_emp.opening_leave + v_months * v_set.leave_per_month;
  v_taken   := public.leave_used(v_emp.id, true, 'approved');
  v_pending := (select coalesce(sum(days), 0) from public.leave_requests where employee_id = v_emp.id and paid and status = 'pending');
  v_unpaid  := public.leave_used(v_emp.id, false, 'approved');
  return json_build_object('employee_id', v_emp.id, 'earned', round(v_earned, 2), 'taken', round(v_taken, 2),
    'pending', round(v_pending, 2), 'available', round(v_earned - v_taken - v_pending, 2), 'unpaid_taken', round(v_unpaid, 2),
    'accrual_start', v_start, 'months_accrued', v_months);
end $function$;

CREATE OR REPLACE FUNCTION public.apply_leave(p_from date, p_to date, p_half_day boolean DEFAULT false, p_paid boolean DEFAULT true, p_reason text DEFAULT ''::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp uuid := public.current_employee_id();
  v_total numeric; v_avail numeric; v_cum numeric := 0; v_w numeric; v_paid_to date; v_d date;
  v_clash public.leave_requests; v_paid_days numeric := 0; v_unpaid_days numeric := 0;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if p_from is null or p_to is null then raise exception 'Pick a start and end date.'; end if;
  if p_to < p_from then raise exception 'The end date is before the start date.'; end if;
  if p_half_day and p_from <> p_to then raise exception 'A half day must start and end on the same date.'; end if;
  perform pg_advisory_xact_lock(hashtext('leave:' || v_emp::text));
  v_total := public.working_days(p_from, p_to);
  if v_total = 0 then raise exception 'Those dates are all holidays or week offs — no leave is needed.'; end if;
  if p_half_day then v_total := least(0.5, v_total); end if;
  select * into v_clash from public.leave_requests
   where employee_id = v_emp and status in ('pending', 'approved') and from_date <= p_to and p_from <= to_date limit 1;
  if v_clash.id is not null then
    raise exception 'You already have a % request for % to %. Cancel it first or pick other dates.', v_clash.status, v_clash.from_date, v_clash.to_date;
  end if;
  if not p_paid then
    v_unpaid_days := v_total;
  else
    v_avail := greatest(0, (public.leave_balance(v_emp) ->> 'available')::numeric);
    if p_half_day then
      if v_avail >= v_total then v_paid_days := v_total; v_paid_to := p_from; else v_unpaid_days := v_total; end if;
    else
      for v_d in select g::date from generate_series(p_from, p_to, interval '1 day') g loop
        v_w := public.day_weight(v_d);
        exit when v_cum + v_w > v_avail;
        v_cum := v_cum + v_w; v_paid_to := v_d;
      end loop;
      v_paid_days := v_cum;
      v_unpaid_days := v_total - v_cum;
      if v_paid_days = 0 then v_paid_to := null; end if;
    end if;
  end if;
  if v_paid_days > 0 then
    insert into public.leave_requests (employee_id, from_date, to_date, half_day, paid, days, reason)
    values (v_emp, p_from, v_paid_to, coalesce(p_half_day, false), true, v_paid_days, coalesce(p_reason, ''));
  end if;
  if v_unpaid_days > 0 then
    insert into public.leave_requests (employee_id, from_date, to_date, half_day, paid, days, reason)
    values (v_emp, case when v_paid_to is null then p_from else v_paid_to + 1 end, p_to, coalesce(p_half_day, false), false, v_unpaid_days,
            coalesce(p_reason, '') || case when p_paid then ' (no paid leave left — unpaid)' else '' end);
  end if;
  return json_build_object('paid_days', v_paid_days, 'unpaid_days', v_unpaid_days);
end $function$;

CREATE OR REPLACE FUNCTION public.auth_user_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.email is null or not exists (
       select 1 from public.employees where lower(email) = lower(new.email) and active) then
    raise exception 'EMAIL_NOT_REGISTERED: % is not in the Perpetual Capital HRMS employee list. Ask HR to add you first.', new.email;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.decide_late(p_id bigint, p_approve boolean)
 RETURNS attendance
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject a late arrival.'; end if;
  update public.attendance
     set late_status = case when p_approve then 'approved' else 'rejected' end,
         late_decided_by = auth.uid(), late_decided_at = now()
   where id = p_id and late_status = 'pending'
  returning * into v_row;
  if v_row.id is null then raise exception 'That late arrival has already been decided.'; end if;
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.decide_leave(p_id bigint, p_approve boolean)
 RETURNS leave_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.leave_requests;
begin
  if not public.is_hr() then raise exception 'Only HR can approve or reject leave.'; end if;
  update public.leave_requests
     set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending'
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting — it may have been cancelled.'; end if;
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.decide_mode(p_id bigint, p_approve boolean)
 RETURNS attendance
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.attendance;
begin
  if not public.is_hr() then raise exception 'Only HR can approve this.'; end if;
  update public.attendance set mode_status = case when p_approve then 'approved' else 'rejected' end, mode_decided_by = auth.uid()
   where id = p_id and mode_status = 'pending' returning * into v_row;
  if v_row.id is null then raise exception 'That day has already been decided.'; end if;
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.decide_profile_change(p_id bigint, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS profile_change_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
declare v_row public.profile_change_requests; v_emp public.employees; v_email text;
begin
  if not public.is_hr() then raise exception 'Only HR can approve profile changes.'; end if;
  update public.profile_change_requests set status = case when p_approve then 'approved' else 'rejected' end,
         hr_note = p_note, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  select * into v_emp from public.employees where id = v_row.employee_id;
  if p_approve then
    v_email := lower(btrim(v_row.changes ->> 'email'));
    if v_email is not null then
      if exists (select 1 from public.employees where lower(email) = v_email and id <> v_emp.id) then
        raise exception 'Another employee already uses %.', v_email;
      end if;
      if v_emp.user_id is not null then update auth.users set email = v_email where id = v_emp.user_id; end if;
    end if;
    update public.employees set email = coalesce(v_email, email), mobile = coalesce(v_row.changes ->> 'mobile', mobile),
           address = coalesce(v_row.changes ->> 'address', address) where id = v_emp.id;
    if v_emp.user_id is not null then update public.employees set user_id = v_emp.user_id where id = v_emp.id; end if;
  end if;
  insert into public.notifications (employee_id, title, body)
  values (v_emp.id, case when p_approve then 'Your profile has been updated' else 'Profile change not approved' end,
          coalesce(nullif(p_note, ''), case when p_approve then 'HR approved your change' || case when v_email is not null then '. Sign in with ' || v_email || ' from now on.' else '.' end else 'Contact HR for details.' end));
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.decide_regularisation(p_id bigint, p_approve boolean)
 RETURNS regularisations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.regularisations; v_in timestamptz; v_out timestamptz;
begin
  if not public.is_hr() then raise exception 'Only HR can approve regularisation.'; end if;
  update public.regularisations set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status = 'pending' returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting.'; end if;
  if p_approve then
    v_in := (v_row.work_date + v_row.in_time) at time zone 'Asia/Kolkata';
    v_out := (v_row.work_date + v_row.out_time) at time zone 'Asia/Kolkata';
    insert into public.attendance (employee_id, work_date, in_time, out_time, regularised)
    values (v_row.employee_id, v_row.work_date, v_in, v_out, true)
    on conflict (employee_id, work_date) do update
      set in_time = coalesce(public.attendance.in_time, excluded.in_time), out_time = excluded.out_time, regularised = true,
          late_status = case when public.attendance.late_status = 'pending' then 'approved' else public.attendance.late_status end;
  end if;
  insert into public.notifications (employee_id, title, body)
  values (v_row.employee_id, case when p_approve then 'Attendance regularised' else 'Regularisation not approved' end,
          to_char(v_row.work_date, 'DD Mon YYYY') || ' · ' || to_char(v_row.in_time, 'HH12:MI am') || ' – ' || to_char(v_row.out_time, 'HH12:MI am'));
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.employee_role_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    if new.role <> 'employee' and not public.is_admin() then
      raise exception 'Only an admin can add someone as %.', new.role;
    end if;
    return new;
  end if;
  if not public.is_admin() then
    if old.role = 'admin' then raise exception 'Only an admin can change or remove an admin.'; end if;
    if tg_op = 'UPDATE' and new.role is distinct from old.role then
      raise exception 'Only an admin can change someone''s role.';
    end if;
  end if;
  if old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active)
     and not exists (select 1 from public.employees where role = 'admin' and active and id <> old.id) then
    raise exception 'There must always be at least one active admin.';
  end if;
  return coalesce(new, old);
end $function$;

drop function if exists public.public_branding(text);
CREATE OR REPLACE FUNCTION public.public_branding()
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select json_build_object('app_name', app_name, 'logo_data', logo_data) from public.settings where id = 1
$function$;
grant execute on function public.public_branding() to anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.punch(p_lat double precision, p_lng double precision, p_accuracy double precision DEFAULT 0, p_late_reason text DEFAULT NULL::text, p_mode_id bigint DEFAULT NULL::bigint, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp uuid := public.current_employee_id(); v_today date := public.today_ist();
  v_set public.settings; v_mode public.work_modes; v_office record; v_office_id bigint; v_office_name text; v_row public.attendance;
  v_tol double precision := least(greatest(coalesce(p_accuracy, 0), 0), 100);
  v_dist int; v_action text; v_after int := 0; v_late int := 0; v_prior int := 0; v_needs boolean := false; v_geo boolean;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record. Ask HR to check your email in the employee list.'; end if;
  select * into v_row from public.attendance where employee_id = v_emp and work_date = v_today for update;
  if v_row.out_time is not null then raise exception 'You have already punched out today. See you tomorrow!'; end if;
  if v_row.in_time is null and p_mode_id is not null then
    select * into v_mode from public.work_modes where id = p_mode_id and active;
    if v_mode.id is null then raise exception 'That option is no longer available. Pick another.'; end if;
  end if;
  v_geo := case when v_row.in_time is null then p_mode_id is null else v_row.work_mode_id is null end;
  if v_geo then
    if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
      raise exception 'Your location could not be read. Turn on location (GPS) and try again.';
    end if;
    select o.id, o.name, o.radius_m, public.haversine_m(p_lat, p_lng, o.lat, o.lng) as dist into v_office
      from public.office_locations o where o.active order by 4 limit 1;
    if v_office.id is null then raise exception 'No office location has been set up yet. Ask HR to add one in Settings.'; end if;
    v_dist := round(v_office.dist); v_office_id := v_office.id; v_office_name := v_office.name;
    if v_office.dist > v_office.radius_m + v_tol then
      raise exception 'You are % from %. Move within % m of the office, or choose another option such as a client visit.',
        case when v_dist >= 1000 then round(v_dist / 1000.0, 1) || ' km' else v_dist || ' m' end, v_office.name, v_office.radius_m;
    end if;
  end if;

  if v_row.in_time is null then
    select * into v_set from public.settings where id = 1;
    v_after := greatest(0, floor(extract(epoch from ((now() at time zone 'Asia/Kolkata')::time - v_set.office_start)) / 60))::int;
    if v_after > v_set.grace_minutes then
      v_late := v_after;
      select count(*) into v_prior from public.attendance
       where employee_id = v_emp and late_minutes > 0 and work_date < v_today and work_date >= date_trunc('month', v_today)::date;
      v_needs := v_late > v_set.late_buffer_minutes or v_prior >= v_set.late_marks_allowed;
      if v_needs and length(btrim(coalesce(p_late_reason, ''))) < 3 then
        raise exception 'LATE_REASON_REQUIRED: You are % min late today. Add a reason — HR will review it.', v_late;
      end if;
    end if;
    if v_row.id is null then
      insert into public.attendance (employee_id, work_date) values (v_emp, v_today) returning * into v_row;
    end if;
    update public.attendance set in_time = now(), in_lat = p_lat, in_lng = p_lng, in_accuracy_m = p_accuracy,
           in_distance_m = v_dist, in_office_id = v_office_id,
           late_minutes = v_late, late_reason = case when v_late > 0 then nullif(btrim(p_late_reason), '') end,
           late_status = case when v_needs then 'pending' end,
           work_mode_id = v_mode.id, work_note = nullif(btrim(p_note), ''),
           mode_status = case when v_mode.needs_approval then 'pending' end
     where id = v_row.id returning * into v_row;
    v_action := 'in';
  else
    update public.attendance set out_time = now(), out_lat = p_lat, out_lng = p_lng, out_accuracy_m = p_accuracy,
           out_distance_m = v_dist, out_office_id = v_office_id
     where id = v_row.id returning * into v_row;
    v_action := 'out';
  end if;
  return json_build_object('action', v_action, 'office', coalesce(v_office_name, v_mode.name, (select name from public.work_modes where id = v_row.work_mode_id)),
    'distance_m', v_dist, 'late_minutes', v_row.late_minutes, 'late_status', v_row.late_status, 'mode_status', v_row.mode_status,
    'time', case when v_action = 'in' then v_row.in_time else v_row.out_time end, 'row', row_to_json(v_row));
end $function$;

CREATE OR REPLACE FUNCTION public.request_regularisation(p_date date, p_in time without time zone, p_out time without time zone, p_reason text)
 RETURNS regularisations
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_emp uuid := public.current_employee_id(); v_row public.regularisations;
begin
  if v_emp is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if p_date > public.today_ist() then raise exception 'You can only regularise today or earlier days.'; end if;
  if p_out <= p_in then raise exception 'The out time must be after the in time.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Add a reason so HR can approve it.'; end if;
  if exists (select 1 from public.regularisations where employee_id = v_emp and work_date = p_date and status = 'pending') then
    raise exception 'You already have a request waiting for this date.';
  end if;
  insert into public.regularisations (employee_id, work_date, in_time, out_time, reason)
  values (v_emp, p_date, p_in, p_out, btrim(p_reason)) returning * into v_row;
  return v_row;
end $function$;

CREATE OR REPLACE FUNCTION public.team_birthdays()
 RETURNS TABLE(employee_id uuid, full_name text, designation text, department text, birthday text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select id, full_name, designation, department, to_char(dob, 'MM-DD')
    from public.employees
   where active and dob is not null and auth.uid() is not null
$function$;

-- ── 6. Remove the company column and the new helper functions ───────────────
do $$
declare t text;
begin
  for t in select c.table_name from information_schema.columns c
            where c.table_schema = 'public' and c.column_name = 'company_id'
              and c.table_name not in ('companies', 'platform_admins') loop
    execute format('alter table public.%I drop column company_id', t);
  end loop;
end $$;
drop function if exists public.day_weight(date, uuid);
drop function if exists public.create_company(text, text, text, text, text, jsonb, integer, text);
drop function if exists public.update_company(uuid, text, text, text, jsonb, integer, boolean);
drop function if exists public.list_companies();
drop function if exists public.my_access();
drop function if exists public.storage_file_company(text, text);
drop function if exists public.fill_company_from_employee();
drop function if exists public.employee_limit_guard();
drop function if exists public.has_feature(text, uuid);
drop function if exists public.feature_list();
drop function if exists public.new_row_company_id();
drop function if exists public.current_company_id();
drop function if exists public.is_platform_admin();

-- ── 7. Remove the companies and HRMS-owner tables ───────────────────────────
drop table if exists public.platform_admins;
drop table if exists public.companies;
