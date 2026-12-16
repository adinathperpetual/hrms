-- Forgot to punch out: an employee who has already left the office can ask HR to add
-- today's punch-out (the time they left). Before this, a missed punch-out could only be
-- asked for on later days. HR or the manager then decides the day as usual.
-- Install after 2026-12-12_attendance_rules.sql. Undo: 2026-12-16_forgot_punch_out_UNDO.sql
create or replace function public.request_attendance_change(p_type text, p_work_date date, p_reason text,
  p_in_time time default null, p_out_time time default null)
returns public.attendance_regularizations language plpgsql security definer set search_path = public as $$
declare
  v_emp uuid := public.current_employee_id(); v_company uuid := public.current_company_id(); v_today date := public.today_ist();
  v_att public.attendance; v_row public.attendance_regularizations;
begin
  if v_emp is null or v_company is null then raise exception 'Your login is not linked to an active employee record.'; end if;
  if not public.has_feature('regularisation') then raise exception 'Attendance corrections are not switched on for your company.'; end if;
  if p_type is null or p_type not in ('missed_punch','late_arrival','work_from_office','wfh','client_visit') then
    raise exception 'Pick what the request is for.';
  end if;
  if p_work_date is null then raise exception 'Pick the date.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Add a reason so it can be approved.'; end if;
  -- Work from home and client visits can be asked up to 30 days ahead; everything else is for today or earlier.
  if p_work_date > v_today + (case when p_type in ('wfh','client_visit') then 30 else 0 end) then
    raise exception 'That date is too far ahead.';
  end if;
  if p_work_date < v_today - 60 then raise exception 'Requests can go back 60 days at most. Ask HR for older days.'; end if;
  if p_in_time is not null and p_out_time is not null and p_out_time <= p_in_time then
    raise exception 'The out time must be after the in time.';
  end if;
  select * into v_att from public.attendance where employee_id = v_emp and work_date = p_work_date;
  if v_att.override_status is not null then raise exception 'This day has already been decided.'; end if;
  if p_type = 'missed_punch' then
    if v_att.in_time is null or v_att.out_time is not null then raise exception 'This day does not have a missing punch-out.'; end if;
    if p_out_time is null then raise exception 'Enter the time you left.'; end if;
    if (p_work_date + p_out_time) at time zone 'Asia/Kolkata' <= v_att.in_time then
      raise exception 'The punch-out time must be after your punch-in time.';
    end if;
    if (p_work_date + p_out_time) at time zone 'Asia/Kolkata' > now() + interval '1 minute' then
      raise exception 'The time you left can''t be later than now.';
    end if;
  end if;
  if exists (select 1 from public.attendance_regularizations where employee_id = v_emp and work_date = p_work_date and status = 'pending') then
    raise exception 'You already have a request waiting for this day.';
  end if;
  insert into public.attendance_regularizations (employee_id, attendance_id, work_date, request_type, in_time, out_time, reason)
  values (v_emp, v_att.id, p_work_date, p_type, p_in_time, p_out_time, btrim(p_reason)) returning * into v_row;
  return v_row;
end $$;
