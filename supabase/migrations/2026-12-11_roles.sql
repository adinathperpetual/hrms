-- HRMS Step 2: admin and manager roles. Applied to the live database on 11 Dec 2026 (with the
-- admin line at the end switched on, so the existing HR login became admin and nobody was locked out).
-- For a new installation, run this after the security fixes; then add your first user with role 'admin'.
--
-- Roles after this change:
--   employee : sees only their own records (same as today)
--   manager  : their own records + attendance and leave of the people who report to them.
--              They do NOT see their team's salary, Aadhaar, PAN, address or payslips.
--   hr       : sees and manages all employees (same as today), but cannot change anyone's role
--              and cannot edit or remove an admin.
--   admin    : everything HR can do, plus changing roles. There must always be at least one active admin.

-- 1) Allow the new roles, and add "reports to" (who is this person's manager).
alter table public.employees drop constraint employees_role_chk;
alter table public.employees add constraint employees_role_chk
  check (role = any (array['employee','manager','hr','admin']));
alter table public.employees add column if not exists reports_to uuid
  references public.employees(id) on delete set null;
alter table public.employees add constraint employees_not_own_manager check (reports_to is distinct from id);
create index if not exists employees_reports_to_idx on public.employees (reports_to);

-- 2) Helper checks used by the access rules.
-- "Is the logged-in person HR?" Admins count as HR too, because they can do everything HR can.
create or replace function public.is_hr() returns boolean language sql stable security definer set search_path to 'public' as $f$
  select exists (select 1 from public.employees where user_id = auth.uid() and active and role in ('hr','admin'))
$f$;

-- "Is the logged-in person an admin?"
create or replace function public.is_admin() returns boolean language sql stable security definer set search_path to 'public' as $f$
  select exists (select 1 from public.employees where user_id = auth.uid() and active and role = 'admin')
$f$;

-- "Is the logged-in person a manager, and does this employee report directly to them?"
create or replace function public.is_manager_of(p_emp uuid) returns boolean language sql stable security definer set search_path to 'public' as $f$
  select exists (
    select 1 from public.employees me join public.employees e on e.reports_to = me.id
     where me.user_id = auth.uid() and me.active and me.role = 'manager' and e.id = p_emp)
$f$;

-- 3) Managers see their team's attendance and leave (read only).
drop policy if exists attendance_read on public.attendance;
create policy attendance_read on public.attendance for select to authenticated
  using (employee_id = (select public.current_employee_id()) or (select public.is_hr()) or public.is_manager_of(employee_id));
drop policy if exists leave_requests_read on public.leave_requests;
create policy leave_requests_read on public.leave_requests for select to authenticated
  using (employee_id = (select public.current_employee_id()) or (select public.is_hr()) or public.is_manager_of(employee_id));

-- A manager's team list: names and job details only, never salary or ID numbers.
create or replace function public.my_team() returns table(employee_id uuid, emp_code text, full_name text, designation text, department text)
language sql stable security definer set search_path to 'public' as $f$
  select e.id, e.emp_code, e.full_name, e.designation, e.department
    from public.employees e join public.employees me on e.reports_to = me.id
   where me.user_id = auth.uid() and me.active and me.role = 'manager' and e.active
   order by e.full_name
$f$;

-- Leave balance and leave days: your own, HR, or your manager.
create or replace function public.leave_used(p_emp uuid, p_paid boolean, p_status text)
returns numeric language plpgsql stable security definer set search_path to 'public' as $f$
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
end $f$;

create or replace function public.leave_balance(p_employee uuid default null) returns json language plpgsql stable security definer set search_path to 'public' as $f$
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
end $f$;

-- 4) Guard: only an admin can give or change a role, HR cannot touch an admin's record,
--    and the last active admin can't be removed or demoted.
create or replace function public.employee_role_guard() returns trigger language plpgsql security definer set search_path to 'public' as $f$
begin
  -- Changes made directly by the database owner (no login, e.g. this setup script) are allowed.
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
end $f$;
drop trigger if exists hrms_employee_role_guard on public.employees;
create trigger hrms_employee_role_guard before insert or update or delete on public.employees
  for each row execute function public.employee_role_guard();

revoke execute on function public.is_admin(), public.is_manager_of(uuid), public.my_team(), public.employee_role_guard() from public, anon;
grant execute on function public.is_admin(), public.is_manager_of(uuid), public.my_team() to authenticated;
revoke execute on function public.employee_role_guard() from authenticated;

-- 5) LIVE ONLY, in the same change: make the HR person who has a login the admin, so nobody is locked out.
-- update public.employees set role = 'admin' where role = 'hr' and user_id is not null and active;
