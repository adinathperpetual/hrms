-- Undo 2026-12-31_gmail_login.sql: puts back work-email-only sign-up and linking.
drop function if exists public.login_email_for(text);
create or replace function public.auth_user_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is null or not (
       exists (select 1 from public.employees e join public.companies c on c.id = e.company_id
                where lower(e.email) = lower(new.email) and e.active and c.status = 'active')
       or exists (select 1 from public.platform_admins where email = lower(new.email))) then
    raise exception 'EMAIL_NOT_REGISTERED: % is not in the employee list. Ask your HR to add you first.', new.email;
  end if;
  return new;
end $$;
create or replace function public.auth_user_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.employees set user_id = new.id
   where lower(email) = lower(new.email) and (user_id is null or user_id <> new.id);
  return new;
end $$;
drop index if exists public.employees_personal_email_uq;
alter table public.employees drop constraint if exists employees_personal_email_chk;
alter table public.employees drop column if exists personal_email;
