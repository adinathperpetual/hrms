-- UNDO for step 1 on the live Perpetual HRMS database. Puts back the access rules exactly as they were
-- on 11 Dec 2026 before step 1. Only run this if something looks wrong after step 1.

-- Put the stray helper's old permissions back.
grant execute on function public.rls_auto_enable() to anon, authenticated;

-- Put the old leave lookup back (no "own or HR" check).
drop function if exists public.leave_used(uuid, boolean, text);
create function public.leave_used(p_emp uuid, p_paid boolean, p_status text)
returns numeric language sql stable security definer set search_path to 'public' as $f$
  select coalesce(sum(case when l.half_day then l.days else (
           select coalesce(sum(public.day_weight(g::date)), 0) from generate_series(l.from_date, l.to_date, interval '1 day') g
            where not exists (select 1 from public.attendance a where a.employee_id = l.employee_id and a.work_date = g::date and a.in_time is not null)) end), 0)
    from public.leave_requests l where l.employee_id = p_emp and l.paid = p_paid and l.status = p_status
$f$;
revoke execute on function public.leave_used(uuid, boolean, text) from public, anon;
grant execute on function public.leave_used(uuid, boolean, text) to authenticated;

-- Remove all current table rules, then recreate the old ones.
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' loop
    execute format('drop policy %I on public.%I', r.policyname, r.tablename);
  end loop;
end $$;
create policy attendance_read on public.attendance for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy attendance_write on public.attendance for all to authenticated using (is_hr()) with check (is_hr());
create policy docs_read on public.company_documents for select to authenticated using (true);
create policy docs_write on public.company_documents for all to authenticated using (is_hr()) with check (is_hr());
create policy employees_read on public.employees for select to authenticated using (((user_id = auth.uid()) or is_hr()));
create policy employees_write on public.employees for all to authenticated using (is_hr()) with check (is_hr());
create policy holidays_read on public.holidays for select to authenticated using (true);
create policy holidays_write on public.holidays for all to authenticated using (is_hr()) with check (is_hr());
create policy hr_documents_all on public.hr_documents for all to authenticated using (is_hr()) with check (is_hr());
create policy leave_read on public.leave_requests for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy leave_write on public.leave_requests for all to authenticated using (is_hr()) with check (is_hr());
create policy notif_hr on public.notifications for insert to authenticated with check (is_hr());
create policy notif_mark on public.notifications for update to authenticated using ((employee_id = current_employee_id())) with check ((employee_id = current_employee_id()));
create policy notif_read on public.notifications for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy offices_read on public.office_locations for select to authenticated using (true);
create policy offices_write on public.office_locations for all to authenticated using (is_hr()) with check (is_hr());
create policy outbox_hr on public.outbox for all to authenticated using (is_hr()) with check (is_hr());
create policy payslips_read on public.payslips for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy payslips_write on public.payslips for all to authenticated using (is_hr()) with check (is_hr());
create policy pcr_hr on public.profile_change_requests for all to authenticated using (is_hr()) with check (is_hr());
create policy pcr_read on public.profile_change_requests for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy reg_cancel on public.regularisations for update to authenticated using (((employee_id = current_employee_id()) and (status = 'pending'))) with check (((employee_id = current_employee_id()) and (status = any (array['pending','cancelled']))));
create policy reg_hr on public.regularisations for all to authenticated using (is_hr()) with check (is_hr());
create policy reg_read on public.regularisations for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy adj_read on public.salary_adjustments for select to authenticated using (((employee_id = current_employee_id()) or is_hr()));
create policy adj_write on public.salary_adjustments for all to authenticated using (is_hr()) with check (is_hr());
create policy settings_read on public.settings for select to authenticated using (true);
create policy settings_write on public.settings for update to authenticated using (is_hr()) with check (is_hr());
create policy modes_read on public.work_modes for select to authenticated using (true);
create policy modes_write on public.work_modes for all to authenticated using (is_hr()) with check (is_hr());

-- The 5 new indexes only speed things up; they can stay. To remove them anyway:
-- drop index if exists public.attendance_in_office_idx, public.attendance_out_office_idx, public.attendance_work_mode_idx, public.pcr_employee_idx, public.regularisations_employee_idx;
