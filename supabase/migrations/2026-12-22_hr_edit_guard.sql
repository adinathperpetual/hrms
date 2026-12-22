-- Security fix 2 (22 Dec 2026): limits on what HR can change in employee records.
--   * Before: General HR could change the login email of a Payroll or HR colleague to an address
--     they control, sign up with it and get that person's access (Payroll sees full PAN). HR could
--     also change their own monthly salary and opening leave.
--   * Now: only an admin (or the HRMS owner) can change the login email of an HR, Payroll or
--     Settings admin person, and nobody but an admin can change their own salary or opening leave.
-- Install after 2026-12-22_hidden_guard.sql. Undo: 2026-12-22_hr_edit_guard_UNDO.sql

create or replace function public.employee_hr_edit_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.is_admin() or public.is_platform_admin() then return new; end if;
  if new.email is distinct from old.email
     and (old.role in ('hr', 'settings_admin') or old.payroll_access) then
    raise exception 'Only an admin can change the login email of an HR, Payroll or Settings admin person.' using errcode = '42501';
  end if;
  if old.user_id = auth.uid()
     and (new.monthly_salary is distinct from old.monthly_salary or new.opening_leave is distinct from old.opening_leave) then
    raise exception 'You cannot change your own salary or leave balance. Ask an admin.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.employee_hr_edit_guard() from public, anon, authenticated;
drop trigger if exists hrms_employee_hr_edit_guard on public.employees;
create trigger hrms_employee_hr_edit_guard before update of email, monthly_salary, opening_leave on public.employees
  for each row execute function public.employee_hr_edit_guard();
