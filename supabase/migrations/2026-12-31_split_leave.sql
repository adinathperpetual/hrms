-- One day of leave that is half paid and half unpaid (status 'split_leave').
-- Install after 2026-12-31_gmail_login.sql. Undo: 2026-12-31_split_leave_UNDO.sql
alter table public.attendance drop constraint if exists attendance_override_chk;
alter table public.attendance add constraint attendance_override_chk check (override_status is null or override_status in
  ('present','half_day','paid_leave','half_paid_leave','unpaid_leave','half_unpaid_leave','split_leave','absent','holiday','week_off'));
