-- Gmail login: each employee can also have a personal Gmail (employees.personal_email).
--   - Password login: the sign-in page looks up the account for a Gmail (login_email_for) and
--     signs in to it, so either email works with the same password.
--   - "Continue with Google": a first sign-in with the Gmail creates the account and links it.
--     Someone who already signs in with their work email links Google once from Profile
--     (Supabase manual identity linking), because one person has one account.
-- Install after 2026-12-16_hidden_privacy.sql. Undo: 2026-12-31_gmail_login_UNDO.sql
alter table public.employees add column if not exists personal_email text;
alter table public.employees drop constraint if exists employees_personal_email_chk;
alter table public.employees add constraint employees_personal_email_chk
  check (personal_email is null or personal_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');
create unique index if not exists employees_personal_email_uq on public.employees (lower(personal_email)) where personal_email is not null;

-- New accounts: allowed for a work email, a saved Gmail, or the HRMS owner.
create or replace function public.auth_user_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and exists (select 1 from public.employees e
       where lower(e.personal_email) = lower(new.email) and e.user_id is not null
         and lower(e.email) <> lower(new.email)) then
    raise exception 'GMAIL_LINK_REQUIRED: % belongs to someone who already signs in with their work email. Sign in with the work email, then link Google under Profile.', new.email;
  end if;
  if new.email is null or not (
       exists (select 1 from public.employees e join public.companies c on c.id = e.company_id
                where (lower(e.email) = lower(new.email) or lower(e.personal_email) = lower(new.email)) and e.active and c.status = 'active')
       or exists (select 1 from public.platform_admins where email = lower(new.email))) then
    raise exception 'EMAIL_NOT_REGISTERED: % is not in the employee list. Ask your HR to add you first.', new.email;
  end if;
  return new;
end $$;

-- Links a new account to its employee: by work email, or by Gmail when not yet linked.
create or replace function public.auth_user_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.employees set user_id = new.id
   where lower(email) = lower(new.email) and (user_id is null or user_id <> new.id);
  update public.employees set user_id = new.id
   where lower(personal_email) = lower(new.email) and user_id is null;
  return new;
end $$;

-- Sign-in page: the account email to use for a Gmail that is saved for an employee already
-- signed up (null otherwise, then the Gmail itself is used).
create or replace function public.login_email_for(p_email text) returns text
language sql stable security definer set search_path = public, auth as $$
  select u.email from public.employees e join auth.users u on u.id = e.user_id
   where e.active and lower(e.personal_email) = lower(btrim(p_email)) and lower(u.email) <> lower(btrim(p_email))
   limit 1
$$;
revoke all on function public.login_email_for(text) from public;
grant execute on function public.login_email_for(text) to anon, authenticated;
