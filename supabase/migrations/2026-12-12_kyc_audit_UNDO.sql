-- UNDO for 2026-12-12_kyc_audit.sql: removes the audit triggers, the audit log
-- (its rows are deleted) and the KYC columns (the values in them are deleted).
begin;
drop trigger if exists hrms_audit on public.attendance;
drop trigger if exists hrms_audit on public.attendance_regularizations;
drop trigger if exists hrms_audit on public.leave_requests;
drop trigger if exists hrms_audit on public.employees;
drop trigger if exists hrms_audit on public.salary_adjustments;
drop function if exists public.audit_change();
drop table if exists public.audit_logs;
drop trigger if exists hrms_employee_kyc_fill on public.employees;
drop function if exists public.employee_kyc_fill();
alter table public.employees drop constraint if exists employees_kyc_chk;
alter table public.employees drop column if exists aadhaar_last4, drop column if exists bank_account,
  drop column if exists ifsc, drop column if exists uan, drop column if exists esic_no;
commit;
