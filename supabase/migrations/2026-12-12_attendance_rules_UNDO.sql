-- =====================================================================
--  UNDO for 2026-12-12_attendance_rules.sql
--  Puts back punch(), day_weight() and decide_leave() exactly as they were
--  before, and removes the new table, functions, settings and columns.
--  Requests already sent in attendance_regularizations are deleted with the table;
--  decisions already written to attendance (override_status) stay.
-- =====================================================================
begin;

drop function if exists public.request_attendance_change(text, date, text, time, time);
drop function if exists public.cancel_attendance_change(bigint);
drop function if exists public.decide_attendance_change(bigint, text, text);
drop function if exists public.decide_day(bigint, text, text);
drop function if exists public.set_day_status(uuid, date, text, text, timestamptz, timestamptz);
drop table if exists public.attendance_regularizations;

-- punch() as it was
CREATE OR REPLACE FUNCTION public.punch(p_lat double precision, p_lng double precision, p_accuracy double precision DEFAULT 0, p_late_reason text DEFAULT NULL::text, p_mode_id bigint DEFAULT NULL::bigint, p_note text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_emp uuid := public.current_employee_id(); v_company uuid := public.current_company_id(); v_today date := public.today_ist();
  v_set public.settings; v_mode public.work_modes; v_office record; v_office_id bigint; v_office_name text; v_row public.attendance;
  v_tol double precision := least(greatest(coalesce(p_accuracy, 0), 0), 100);
  v_dist int; v_action text; v_after int := 0; v_late int := 0; v_prior int := 0; v_needs boolean := false; v_geo boolean;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record. Ask HR to check your email in the employee list.'; end if;
  if not public.has_feature('attendance') then raise exception 'Attendance is not switched on for your company.'; end if;
  select * into v_row from public.attendance where employee_id = v_emp and work_date = v_today for update;
  if v_row.out_time is not null then raise exception 'You have already punched out today. See you tomorrow!'; end if;
  if v_row.in_time is null and p_mode_id is not null then
    if not public.has_feature('work_modes') then raise exception 'That option is not switched on for your company.'; end if;
    select * into v_mode from public.work_modes where id = p_mode_id and active and company_id = v_company;
    if v_mode.id is null then raise exception 'That option is no longer available. Pick another.'; end if;
  end if;
  v_geo := public.has_feature('gps_check') and case when v_row.in_time is null then p_mode_id is null else v_row.work_mode_id is null end;
  if v_geo then
    if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
      raise exception 'Your location could not be read. Turn on location (GPS) and try again.';
    end if;
    select o.id, o.name, o.radius_m, public.haversine_m(p_lat, p_lng, o.lat, o.lng) as dist into v_office
      from public.office_locations o where o.active and o.company_id = v_company order by 4 limit 1;
    if v_office.id is null then raise exception 'No office location has been set up yet. Ask HR to add one in Settings.'; end if;
    v_dist := round(v_office.dist); v_office_id := v_office.id; v_office_name := v_office.name;
    if v_office.dist > v_office.radius_m + v_tol then
      raise exception 'You are % from %. Move within % m of the office, or choose another option such as a client visit.',
        case when v_dist >= 1000 then round(v_dist / 1000.0, 1) || ' km' else v_dist || ' m' end, v_office.name, v_office.radius_m;
    end if;
  end if;
  if v_row.in_time is null then
    select * into v_set from public.settings where company_id = v_company;
    v_after := greatest(0, floor(extract(epoch from ((now() at time zone 'Asia/Kolkata')::time - v_set.office_start)) / 60))::int;
    if v_after > v_set.grace_minutes and public.has_feature('late_marks') then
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

-- day_weight(d, company) and decide_leave() as they were
CREATE OR REPLACE FUNCTION public.day_weight(d date, p_company uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when extract(dow from d)::int = any (s.week_offs)
      or exists (select 1 from public.holidays h where h.company_id = s.company_id and h.date = d) then 0
    when extract(dow from d)::int = 6 and ceil(extract(day from d) / 7.0)::int = any (s.short_saturdays) then 0.5
    else 1 end
  from public.settings s where s.company_id = p_company
$function$
;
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
   where id = p_id and status = 'pending' and company_id = public.current_company_id()
  returning * into v_row;
  if v_row.id is null then raise exception 'That request is no longer waiting — it may have been cancelled.'; end if;
  return v_row;
end $function$
;

drop function if exists public.saturday_kind(date, public.settings);
drop function if exists public.ip_in_office(inet, cidr[]);
drop function if exists public.request_ip();

drop index if exists public.attendance_ip_mismatch_idx;
alter table public.attendance drop constraint if exists attendance_work_mode_chk;
alter table public.attendance drop column if exists work_mode, drop column if exists in_ip,
  drop column if exists out_ip, drop column if exists ip_mismatch;
alter table public.work_modes drop constraint if exists work_modes_kind_chk;
alter table public.work_modes drop column if exists kind;
alter table public.settings drop constraint if exists settings_travel_chk;
alter table public.settings drop constraint if exists settings_saturday_chk;
alter table public.settings drop column if exists allowed_office_ips, drop column if exists max_travel_kmph,
  drop column if exists saturday_rule, drop column if exists saturday_half_day_hours, drop column if exists saturday_full_day_hours;

commit;
