-- =====================================================================
--  KYC fields and audit log, 12 Dec 2026 (runs after 2026-12-12_attendance_rules.sql)
--
--  1. KYC on the employee record: aadhaar_last4, bank_account, ifsc, uan, esic_no
--     (pan was already there). HR edits them; the employee sees their own.
--     A manager never sees them (managers only get my_team(): name and job).
--  2. audit_logs: who changed what, and before / after, for
--       * attendance decisions (Present / Half day / Absent, late and work-mode decisions)
--       * request decisions and leave decisions
--       * salary changes (monthly salary, salary adjustments)
--     Billing changes are added to the same log in 2026-12-12_billing.sql.
--     HR can read their own company's log, the SaaS owner all of it. Nobody can change or delete it.
--
--  Safe to run twice. Undo: 2026-12-12_kyc_audit_UNDO.sql
-- =====================================================================

-- ---------------------------------------------------------------- 1. KYC columns
alter table public.employees add column if not exists aadhaar_last4 text;
alter table public.employees add column if not exists bank_account  text;
alter table public.employees add column if not exists ifsc          text;
alter table public.employees add column if not exists uan           text;
alter table public.employees add column if not exists esic_no       text;
alter table public.employees drop constraint if exists employees_kyc_chk;
alter table public.employees add constraint employees_kyc_chk check (
      (aadhaar_last4 is null or aadhaar_last4 ~ '^[0-9]{4}$')
  and (bank_account  is null or bank_account  ~ '^[0-9]{9,18}$')
  and (ifsc          is null or ifsc          ~ '^[A-Z]{4}0[A-Z0-9]{6}$')
  and (uan           is null or uan           ~ '^[0-9]{12}$')
  and (esic_no       is null or esic_no       ~ '^[0-9]{10}([0-9]{7})?$'));

-- Last 4 digits of Aadhaar are filled in from the full number when HR enters it.
create or replace function public.employee_kyc_fill() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.aadhaar is not null and (tg_op = 'INSERT' or new.aadhaar is distinct from old.aadhaar) then
    new.aadhaar_last4 := right(regexp_replace(new.aadhaar, '\D', '', 'g'), 4);
  end if;
  new.ifsc := nullif(upper(btrim(new.ifsc)), '');
  new.bank_account := nullif(regexp_replace(coalesce(new.bank_account, ''), '\s', '', 'g'), '');
  return new;
end $$;
drop trigger if exists hrms_employee_kyc_fill on public.employees;
create trigger hrms_employee_kyc_fill before insert or update on public.employees
  for each row execute function public.employee_kyc_fill();

-- ---------------------------------------------------------------- 2. audit log
create table if not exists public.audit_logs (
  id           bigint generated always as identity primary key,
  company_id   uuid references public.companies(id) on delete cascade,
  actor_id     uuid,                 -- the login that made the change (empty for server jobs)
  action       text not null,        -- e.g. attendance.decision, leave.decision, salary.change
  target_table text not null,
  target_id    text,
  old_val      jsonb,
  new_val      jsonb,
  created_at   timestamptz not null default now()
);
create index if not exists audit_logs_company_idx on public.audit_logs (company_id, created_at desc);
alter table public.audit_logs enable row level security;
revoke all on public.audit_logs from anon, authenticated;
grant select on public.audit_logs to authenticated;
drop policy if exists audit_logs_hr_read on public.audit_logs;
create policy audit_logs_hr_read on public.audit_logs for select to authenticated
  using (((select public.is_hr()) and company_id = (select public.current_company_id())) or (select public.is_platform_admin()));

-- One trigger function for every audited table. The arguments list the columns to watch;
-- the change is logged only when one of them really changed, with just those columns
-- before and after. With no arguments, the whole row is logged.
create or replace function public.audit_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_cols text[] := tg_argv[1:];
  v_action text := tg_argv[0];
  o jsonb; n jsonb; c text;
begin
  if array_length(v_cols, 1) is null then
    o := v_old; n := v_new;
  else
    o := '{}'; n := '{}';
    foreach c in array v_cols loop
      o := o || jsonb_build_object(c, v_old -> c);
      n := n || jsonb_build_object(c, v_new -> c);
    end loop;
    if tg_op = 'UPDATE' and o = n then return null; end if;
    if tg_op = 'INSERT' then o := null; end if;
    if tg_op = 'DELETE' then n := null; end if;
  end if;
  -- Attendance: only decisions, not ordinary punches (a punch only sets things to "pending").
  if tg_table_name = 'attendance' and (
       tg_op <> 'UPDATE'
    or ((v_new -> 'override_status') is not distinct from (v_old -> 'override_status')
        and coalesce(v_new ->> 'late_status', 'pending') = 'pending'
        and coalesce(v_new ->> 'mode_status', 'pending') = 'pending')) then
    return null;
  end if;
  -- Requests and leave: only when someone decides them.
  if tg_table_name in ('attendance_regularizations', 'leave_requests')
     and (tg_op <> 'UPDATE' or coalesce(v_new ->> 'status', '') in ('pending', 'cancelled')) then
    return null;
  end if;
  insert into public.audit_logs (company_id, actor_id, action, target_table, target_id, old_val, new_val)
  values (case when tg_table_name = 'companies' then (v_row ->> 'id')::uuid else (v_row ->> 'company_id')::uuid end,
          auth.uid(), v_action, tg_table_name, v_row ->> 'id', o, n);
  return null;
end $$;
revoke all on function public.audit_change() from public, anon, authenticated;

drop trigger if exists hrms_audit on public.attendance;
create trigger hrms_audit after update on public.attendance for each row
  execute function public.audit_change('attendance.decision', 'override_status', 'override_reason', 'late_status', 'mode_status', 'in_time', 'out_time');
drop trigger if exists hrms_audit on public.attendance_regularizations;
create trigger hrms_audit after update on public.attendance_regularizations for each row
  execute function public.audit_change('request.decision', 'status', 'decided_status', 'hr_note');
drop trigger if exists hrms_audit on public.leave_requests;
create trigger hrms_audit after update on public.leave_requests for each row
  execute function public.audit_change('leave.decision', 'status');
drop trigger if exists hrms_audit on public.employees;
create trigger hrms_audit after insert or update on public.employees for each row
  execute function public.audit_change('salary.change', 'monthly_salary');
drop trigger if exists hrms_audit on public.salary_adjustments;
create trigger hrms_audit after insert or update or delete on public.salary_adjustments for each row
  execute function public.audit_change('salary.adjustment');
