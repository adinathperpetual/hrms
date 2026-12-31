-- Undo 2026-12-31_split_leave.sql. Days marked split_leave become half-day unpaid leave first.
update public.attendance set override_status = 'half_unpaid_leave' where override_status = 'split_leave';
alter table public.attendance drop constraint if exists attendance_override_chk;
alter table public.attendance add constraint attendance_override_chk check (override_status is null or override_status in
  ('present','half_day','paid_leave','half_paid_leave','unpaid_leave','half_unpaid_leave','absent','holiday','week_off'));
