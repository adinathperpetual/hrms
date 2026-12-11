-- HRMS security fixes, Step 1 (safe fixes). Applied to the live Perpetual HRMS database on 11 Dec 2026.
-- For a new installation, run this right after supabase/schema.sql (see supabase/migrations/README.md).
-- The leaked-password check is a Supabase setting (Authentication > password security), not SQL.

-- 1) Stray helper: Supabase's "turn on row security for new tables" helper should only run
--    inside the database, never be called from the website. Blocking outside calls; it keeps working.
--    (Only if the helper exists: new Supabase projects may not have it.)
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

-- 2) Leave lookup: only you, HR, or the system itself can count someone's leave days.
create or replace function public.leave_used(p_emp uuid, p_paid boolean, p_status text)
returns numeric language plpgsql stable security definer set search_path to 'public' as $f$
begin
  -- Same rule as leave_balance: your own record, or HR, or a background job with no login.
  if auth.uid() is not null and not public.is_hr()
     and p_emp is distinct from public.current_employee_id() then
    raise exception 'You can only see your own leave.';
  end if;
  return (
    select coalesce(sum(case when l.half_day then l.days else (
             select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(l.from_date, l.to_date, interval '1 day') g
              where not exists (select 1 from public.attendance a where a.employee_id = l.employee_id and a.work_date = g::date and a.in_time is not null)) end), 0)
      from public.leave_requests l where l.employee_id = p_emp and l.paid = p_paid and l.status = p_status);
end $f$;

-- 3) Speed: check "who is logged in" and "is this HR" once per search instead of once per row,
--    and give each action (read / add / change / delete) exactly one rule so they don't overlap.
--    Who can see or change what stays exactly the same.
do $$
declare t text;
begin
  -- Tables where everyone signed in reads their own rows (or HR reads all) and only HR writes.
  foreach t in array array['attendance','leave_requests','payslips','salary_adjustments'] loop
    execute format('drop policy if exists %I on public.%I', case t when 'attendance' then 'attendance_read' when 'leave_requests' then 'leave_read' when 'payslips' then 'payslips_read' else 'adj_read' end, t);
    execute format('drop policy if exists %I on public.%I', case t when 'attendance' then 'attendance_write' when 'leave_requests' then 'leave_write' when 'payslips' then 'payslips_write' else 'adj_write' end, t);
    execute format('create policy %I on public.%I for select to authenticated using (employee_id = (select public.current_employee_id()) or (select public.is_hr()))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.is_hr()))', t || '_hr_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.is_hr())) with check ((select public.is_hr()))', t || '_hr_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.is_hr()))', t || '_hr_delete', t);
  end loop;

  -- Tables everyone signed in can read in full, and only HR writes.
  foreach t in array array['company_documents','holidays','office_locations','work_modes'] loop
    execute format('drop policy if exists %I on public.%I', case t when 'company_documents' then 'docs_read' when 'holidays' then 'holidays_read' when 'office_locations' then 'offices_read' else 'modes_read' end, t);
    execute format('drop policy if exists %I on public.%I', case t when 'company_documents' then 'docs_write' when 'holidays' then 'holidays_write' when 'office_locations' then 'offices_write' else 'modes_write' end, t);
    execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.is_hr()))', t || '_hr_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.is_hr())) with check ((select public.is_hr()))', t || '_hr_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((select public.is_hr()))', t || '_hr_delete', t);
  end loop;
end $$;

-- Employees: you see your own record, HR sees everyone; only HR adds, changes or removes.
drop policy if exists employees_read on public.employees;
drop policy if exists employees_write on public.employees;
create policy employees_read on public.employees for select to authenticated using (user_id = (select auth.uid()) or (select public.is_hr()));
create policy employees_hr_insert on public.employees for insert to authenticated with check ((select public.is_hr()));
create policy employees_hr_update on public.employees for update to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));
create policy employees_hr_delete on public.employees for delete to authenticated using ((select public.is_hr()));

-- Profile change requests: you see your own, HR sees all; only HR adds/changes/removes directly
-- (employees still ask for changes through the request_profile_change function).
drop policy if exists pcr_read on public.profile_change_requests;
drop policy if exists pcr_hr on public.profile_change_requests;
create policy pcr_read on public.profile_change_requests for select to authenticated using (employee_id = (select public.current_employee_id()) or (select public.is_hr()));
create policy pcr_hr_insert on public.profile_change_requests for insert to authenticated with check ((select public.is_hr()));
create policy pcr_hr_update on public.profile_change_requests for update to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));
create policy pcr_hr_delete on public.profile_change_requests for delete to authenticated using ((select public.is_hr()));

-- Regularisations: you see your own, HR sees all. Changes: HR any, or you cancel your own pending one.
drop policy if exists reg_read on public.regularisations;
drop policy if exists reg_hr on public.regularisations;
drop policy if exists reg_cancel on public.regularisations;
create policy reg_read on public.regularisations for select to authenticated using (employee_id = (select public.current_employee_id()) or (select public.is_hr()));
create policy reg_update on public.regularisations for update to authenticated
  using ((select public.is_hr()) or (employee_id = (select public.current_employee_id()) and status = 'pending'))
  with check ((select public.is_hr()) or (employee_id = (select public.current_employee_id()) and status = any (array['pending','cancelled'])));
create policy reg_hr_insert on public.regularisations for insert to authenticated with check ((select public.is_hr()));
create policy reg_hr_delete on public.regularisations for delete to authenticated using ((select public.is_hr()));

-- Notifications, HR documents, outbox, settings: same rules, faster checks.
drop policy if exists notif_read on public.notifications;
drop policy if exists notif_mark on public.notifications;
drop policy if exists notif_hr on public.notifications;
create policy notif_read on public.notifications for select to authenticated using (employee_id = (select public.current_employee_id()) or (select public.is_hr()));
create policy notif_mark on public.notifications for update to authenticated using (employee_id = (select public.current_employee_id())) with check (employee_id = (select public.current_employee_id()));
create policy notif_hr on public.notifications for insert to authenticated with check ((select public.is_hr()));
drop policy if exists hr_documents_all on public.hr_documents;
create policy hr_documents_all on public.hr_documents for all to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));
drop policy if exists outbox_hr on public.outbox;
create policy outbox_hr on public.outbox for all to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));
drop policy if exists settings_write on public.settings;
create policy settings_write on public.settings for update to authenticated using ((select public.is_hr())) with check ((select public.is_hr()));

-- 4) Speed: the 5 missing lookup shortcuts (indexes).
create index if not exists attendance_in_office_idx on public.attendance (in_office_id);
create index if not exists attendance_out_office_idx on public.attendance (out_office_id);
create index if not exists attendance_work_mode_idx on public.attendance (work_mode_id);
create index if not exists pcr_employee_idx on public.profile_change_requests (employee_id);
create index if not exists regularisations_employee_idx on public.regularisations (employee_id);
