-- Undo 2026-12-16_compliance.sql. Files in the "compliance" folder are deleted from the
-- Storage page first (Supabase → Storage → compliance), then run this.
drop policy if exists hrms_compliance_hr on storage.objects;
drop policy if exists hrms_compliance_own on storage.objects;
delete from storage.buckets where id = 'compliance';
drop table if exists public.compliance_records;
drop function if exists public.compliance_fill();
