-- Undo of 2026-12-22_hr_edit_guard.sql
drop trigger if exists hrms_employee_hr_edit_guard on public.employees;
drop function if exists public.employee_hr_edit_guard();
