-- Undo of 2026-12-21_sql_support.sql.
-- Switches off every SQL support login, removes the support views, the change requests machinery,
-- the runner role and the change-capture triggers. The request and read logs are dropped too, so
-- save them first if you want them:  create table public.support_log_copy as select * from support_admin.change_requests;
set search_path = public, extensions;

-- 1. switch off and remove the support logins
do $$ declare r record; begin
  for r in select m.rolname from pg_auth_members a join pg_roles g on g.oid = a.roleid join pg_roles m on m.oid = a.member
            where g.rolname = 'hrms_sql_support' loop
    execute format('alter role %I nologin password null', r.rolname);
    begin perform pg_terminate_backend(x.pid) from (select pid from pg_stat_activity where usename = r.rolname and pid <> pg_backend_pid() offset 0) x; exception when others then null; end;
    execute format('revoke hrms_sql_support from %I', r.rolname);
    if r.rolname like 'sql\_%' then
      begin execute format('drop role %I', r.rolname); exception when others then raise notice 'kept role %: %', r.rolname, sqlerrm; end;
    end if;
  end loop;
end $$;

-- 2. the change-capture triggers
do $$ declare r record; begin
  for r in select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and t.tgname = 'zz_support_capture' loop
    execute format('drop trigger if exists zz_support_capture on public.%I', r.relname);
  end loop;
end $$;

-- 3. the app functions
drop function if exists public.support_change_list(int);
drop function if exists public.support_change_decide(bigint, boolean, text);
drop function if exists public.support_change_undo(bigint);

-- 4. the runner's rights on the HR tables, then the schemas
do $$ declare r record; cols text; begin
  if exists (select 1 from pg_roles where rolname = 'hrms_sql_runner') then
    for r in select distinct table_name from information_schema.column_privileges
              where grantee = 'hrms_sql_runner' and table_schema = 'public' loop
      select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
       where attrelid = ('public.' || r.table_name)::regclass and attnum > 0 and not attisdropped;
      execute format('revoke select (%s), insert (%s), update (%s) on public.%I from hrms_sql_runner', cols, cols, cols, r.table_name);
    end loop;
    execute 'revoke all on all tables in schema public from hrms_sql_runner';
    execute 'revoke all on all sequences in schema public from hrms_sql_runner';
  end if;
end $$;
drop schema if exists support cascade;
drop schema if exists support_run cascade;
drop schema if exists support_admin cascade;

-- 5. the roles
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'hrms_sql_runner') then drop role hrms_sql_runner; end if;
  if exists (select 1 from pg_roles where rolname = 'hrms_sql_support') then drop role hrms_sql_support; end if;
end $$;
-- pgaudit is left installed: it logs nothing unless a role asks for it.
