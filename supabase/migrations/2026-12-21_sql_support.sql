-- SQL support access: view-only database login, and data-change scripts that run only after an
-- HR Admin approves them in the app.
--
-- Before: only the database owner (Supabase dashboard) could read or change data with SQL.
-- After:
--   * A SQL support person gets their own database login (made with support_admin.add_login, the
--     password is set by the owner). That login can only READ, and only through the views in the
--     "support" schema: every HRMS table except logs, billing, push keys and the email log, and
--     never full PAN, Aadhaar, bank account, IFSC (encrypted or not), the PAN fingerprint, the Vault
--     key or any other secret. It cannot write to any table.
--   * Every read is logged (support_admin.read_log: who, when, which table, the exact SQL, the
--     session). With pgaudit on, every statement of that login is also in the database logs.
--   * To change data the person sends a script: select support.submit_change('<sql>', '<reason>').
--     Only INSERT / UPDATE / DELETE statements are accepted. The script is tried once and rolled
--     back straight away, so the approver sees how many rows it would change and a sample.
--   * An HR Admin (role admin) of the main company, or the HRMS owner, approves or rejects it on the Approvals screen,
--     (a change that touches another company's rows: only the HRMS owner)
--     tab "Data changes". Nothing runs before that. The person who sent it can't approve it (a
--     support login can never approve).
--   * An approved script runs as hrms_sql_runner: it can change only HR tables, never logs, roles,
--     payroll access, PAN / Aadhaar / bank / IFSC, company links or login links, and can't delete
--     employees or settings. Every row it changes is kept before and after
--     (support_admin.change_rows), so an HR Admin can undo it from the same tab.
--   * Approvals, rejections, failures and undos are also written to audit_logs.
--
-- Undo: 2026-12-21_sql_support_UNDO.sql.

set search_path = public, extensions;

-- ---------------------------------------------------------------- 1. roles
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'hrms_sql_support') then
    create role hrms_sql_support nologin;           -- what every SQL support login is a member of
  end if;
  if not exists (select 1 from pg_roles where rolname = 'hrms_sql_runner') then
    create role hrms_sql_runner nologin bypassrls;  -- runs approved scripts, with narrow table rights
  end if;
end $$;
comment on role hrms_sql_support is 'HRMS SQL support: read-only through the support schema views; change requests only.';
comment on role hrms_sql_runner is 'HRMS: runs approved SQL support scripts. Narrow column rights, no login.';

-- On Supabase the owner (postgres) is not a superuser, so it needs to be able to hand a function
-- to the runner role.
do $$ begin
  if not (select rolsuper from pg_roles where rolname = current_user) then
    execute format('grant hrms_sql_runner to %I with inherit false, set true', current_user);
  end if;
end $$;

-- pgaudit writes every statement of a support login to the database logs (Supabase has it ready).
do $$ begin
  create extension if not exists pgaudit;
exception when others then
  raise notice 'pgaudit not available here (fine on a test database): %', sqlerrm;
end $$;

-- ---------------------------------------------------------------- 2. schemas and tables
create schema if not exists support;        -- what the SQL support person sees
create schema if not exists support_admin;  -- requests, logs and the machinery
create schema if not exists support_run;    -- the one function that runs approved scripts
revoke all on schema support, support_admin, support_run from public;
grant usage on schema support, support_admin to hrms_sql_support;
comment on schema support is 'HRMS SQL support: read-only views (sensitive columns left out). Every read is logged.';

create table if not exists support_admin.logins (
  role_name text primary key,
  person text not null,
  added_at timestamptz not null default now(),
  removed_at timestamptz
);

create table if not exists support_admin.change_requests (
  id bigint generated always as identity primary key,
  requested_by text not null default current_user,        -- the support login
  requested_session text not null default session_user,
  requested_at timestamptz not null default now(),
  reason text not null check (length(btrim(reason)) >= 5),
  sql_text text not null check (length(sql_text) between 1 and 20000),
  sql_hash text,
  status text not null default 'checking'
    check (status in ('checking', 'pending', 'invalid', 'rejected', 'applied', 'failed', 'undone')),
  preview jsonb,                 -- {"counts": {...}, "sample": [...]} from the rolled-back try
  check_error text,
  decided_by uuid, decided_by_name text, decided_at timestamptz, decision_note text,
  applied_at timestamptz, result jsonb, apply_error text,
  undone_by uuid, undone_by_name text, undone_at timestamptz
);
create index if not exists change_requests_status_idx on support_admin.change_requests (status, requested_at desc);

create table if not exists support_admin.change_rows (
  id bigint generated always as identity primary key,
  request_id bigint not null references support_admin.change_requests (id),
  phase text not null check (phase in ('check', 'apply', 'undo')),
  table_name text not null,
  op text not null,
  old_row jsonb,
  new_row jsonb,
  created_at timestamptz not null default now()
);
create index if not exists change_rows_request_idx on support_admin.change_rows (request_id, phase, id);

create table if not exists support_admin.apply_context (
  txid bigint primary key,
  request_id bigint not null,
  phase text not null
);

create table if not exists support_admin.read_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  db_user text not null default current_user,
  login_user text not null default session_user,
  table_name text not null,
  query text,
  backend_pid int,
  session_started timestamptz,
  client_addr inet
);
create index if not exists read_log_at_idx on support_admin.read_log (at desc);

alter table support_admin.logins enable row level security;
alter table support_admin.change_requests enable row level security;
alter table support_admin.change_rows enable row level security;
alter table support_admin.apply_context enable row level security;
alter table support_admin.read_log enable row level security;

-- A support login may add a request (only the script and the reason; everything else is filled in)
-- and see its own requests; it may add read-log rows (who and when are filled in by the database).
grant insert (reason, sql_text) on support_admin.change_requests to hrms_sql_support;
grant select (id, requested_by) on support_admin.change_requests to hrms_sql_support;
drop policy if exists support_insert on support_admin.change_requests;
create policy support_insert on support_admin.change_requests for insert to hrms_sql_support
  with check (requested_by = current_user and status = 'checking');
drop policy if exists support_select on support_admin.change_requests;
create policy support_select on support_admin.change_requests for select to hrms_sql_support
  using (requested_by = current_user);
grant insert (table_name, query, backend_pid, session_started, client_addr) on support_admin.read_log to hrms_sql_support;
drop policy if exists support_insert on support_admin.read_log;
create policy support_insert on support_admin.read_log for insert to hrms_sql_support
  with check (db_user = current_user and login_user = session_user);

-- ---------------------------------------------------------------- 3. what the support login may read
-- Called by every support view. Runs as the support person (so the log shows who), once per table per
-- statement, and keeps the exact SQL they ran.
create or replace function support_admin.log_read(p_table text) returns boolean
language plpgsql volatile set search_path = pg_catalog as $$
declare k text := 'hrms_support.read_' || p_table; s text := statement_timestamp()::text || '/' || pg_backend_pid();
begin
  if current_setting(k, true) is distinct from s then
    perform set_config(k, s, false);
    insert into support_admin.read_log (table_name, query, backend_pid, session_started, client_addr)
    values (p_table, left(current_query(), 8000), pg_backend_pid(),
            (select backend_start from pg_stat_activity where pid = pg_backend_pid()), inet_client_addr());
  end if;
  return true;
end $$;
revoke all on function support_admin.log_read(text) from public;
grant execute on function support_admin.log_read(text) to hrms_sql_support;

-- Columns nobody outside the app's own rules may see, and columns a script may never change.
create or replace function support_admin.hidden_columns() returns text[] language sql immutable as $$
  select array['pan', 'aadhaar', 'bank_account', 'ifsc', 'pan_enc', 'aadhaar_enc', 'bank_account_enc', 'ifsc_enc', 'pan_hash']
$$;
create or replace function support_admin.locked_columns() returns text[] language sql immutable as $$
  select array['id', 'company_id', 'created_at', 'user_id', 'role', 'payroll_access', 'hidden',
               'pan_masked', 'pan_last4', 'aadhaar_last4', 'bank_last4']
$$;
-- Tables the support person may read.
create or replace function support_admin.readable_tables() returns text[] language sql immutable as $$
  select array['attendance', 'attendance_regularizations', 'companies', 'company_documents', 'compliance_records',
               'employees', 'holidays', 'hr_documents', 'leave_requests', 'letterheads', 'missed_punchin_alerts',
               'notifications', 'office_locations', 'packages', 'payslips', 'profile_change_requests',
               'regularisations', 'request_log', 'salary_adjustments', 'settings', 'work_modes']
$$;
-- Tables an approved script may change (employees and settings: no delete).
create or replace function support_admin.writable_tables() returns text[] language sql immutable as $$
  select array['attendance', 'attendance_regularizations', 'compliance_records', 'employees', 'holidays',
               'hr_documents', 'leave_requests', 'missed_punchin_alerts', 'notifications', 'office_locations',
               'payslips', 'profile_change_requests', 'regularisations', 'salary_adjustments', 'settings', 'work_modes']
$$;

-- (Re)builds the support views, the runner's rights and the change capture. Run it again after
-- adding a table or column you want the support person to see: select support_admin.refresh_access();
create or replace function support_admin.refresh_access() returns text
language plpgsql set search_path = public, pg_catalog as $$
declare t text; cols text; ins text; upd text; r record; n_views int := 0; n_write int := 0; n_trig int := 0;
begin
  -- support views
  for r in select viewname from pg_views where schemaname = 'support' and viewname <> 'change_requests' loop
    execute format('drop view if exists support.%I', r.viewname);
  end loop;
  foreach t in array support_admin.readable_tables() loop
    if to_regclass('public.' || t) is null then continue; end if;
    select string_agg(quote_ident(attname), ', ' order by attnum) into cols
      from pg_attribute where attrelid = ('public.' || t)::regclass and attnum > 0 and not attisdropped
       and attname <> all (support_admin.hidden_columns());
    execute format('create view support.%I with (security_barrier = true) as select %s from public.%I where support_admin.log_read(%L)',
                   t, cols, t, t);
    execute format('revoke all on support.%I from public', t);
    execute format('grant select on support.%I to hrms_sql_support', t);
    n_views := n_views + 1;
  end loop;

  -- runner: start from nothing
  for r in select distinct table_name from information_schema.column_privileges
            where grantee = 'hrms_sql_runner' and table_schema = 'public' loop
    select string_agg(quote_ident(attname), ', ') into cols from pg_attribute
     where attrelid = ('public.' || r.table_name)::regclass and attnum > 0 and not attisdropped;
    execute format('revoke select (%s), insert (%s), update (%s) on public.%I from hrms_sql_runner', cols, cols, cols, r.table_name);
  end loop;
  execute 'revoke all on all tables in schema public from hrms_sql_runner';
  execute 'grant usage on all sequences in schema public to hrms_sql_runner';
  -- reading companies lets a script look up a company id (for new holidays, offices, staff ...)
  if to_regclass('public.companies') is not null then
    execute 'grant select (id, code, name, is_default) on public.companies to hrms_sql_runner';
  end if;
  foreach t in array support_admin.writable_tables() loop
    if to_regclass('public.' || t) is null then continue; end if;
    select string_agg(quote_ident(attname), ', ') filter (where attname <> all (support_admin.hidden_columns())),
           string_agg(quote_ident(attname), ', ') filter (where attname <> all (support_admin.hidden_columns())
                                                            and attname <> all (support_admin.locked_columns() || array[]::text[])
                                                            or attname = 'company_id'),
           string_agg(quote_ident(attname), ', ') filter (where attname <> all (support_admin.hidden_columns())
                                                            and attname <> all (support_admin.locked_columns()))
      into cols, ins, upd
      from pg_attribute where attrelid = ('public.' || t)::regclass and attnum > 0 and not attisdropped and attgenerated = '';
    execute format('grant select (%s) on public.%I to hrms_sql_runner', cols, t);
    if ins is not null then execute format('grant insert (%s) on public.%I to hrms_sql_runner', ins, t); end if;
    if upd is not null then execute format('grant update (%s) on public.%I to hrms_sql_runner', upd, t); end if;
    if t not in ('employees', 'settings') then execute format('grant delete on public.%I to hrms_sql_runner', t); end if;
    n_write := n_write + 1;
  end loop;

  -- capture every row an approved script (or its undo) changes, on every table but the logs
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r', 'p')
              and c.relname not in ('access_log', 'audit_logs', 'request_log') loop
    execute format('drop trigger if exists zz_support_capture on public.%I', r.relname);
    execute format('create trigger zz_support_capture after insert or update or delete on public.%I
                    for each row execute function support_admin.capture_row()', r.relname);
    n_trig := n_trig + 1;
  end loop;
  return format('%s views, %s tables a script may change, change capture on %s tables', n_views, n_write, n_trig);
end $$;
revoke all on function support_admin.refresh_access() from public;

-- ---------------------------------------------------------------- 4. change capture and the runner
create or replace function support_admin.capture_row() returns trigger
language plpgsql security definer set search_path = support_admin, pg_catalog as $$
declare c record;
begin
  if coalesce(current_setting('hrms_support.applying', true), '') = '' then return null; end if;
  select request_id, phase into c from support_admin.apply_context where txid = txid_current();
  if not found then return null; end if;
  insert into support_admin.change_rows (request_id, phase, table_name, op, old_row, new_row)
  values (c.request_id, c.phase, tg_table_name, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return null;
end $$;
revoke all on function support_admin.capture_row() from public;

-- The one function that runs an approved script. It belongs to hrms_sql_runner, so the script has
-- only that role's narrow rights. Only the database owner can call it (through the functions below).
create or replace function support_run.exec(p_sql text) returns void
language plpgsql security definer set search_path = public, pg_catalog set statement_timeout = '60s' as $$
begin
  execute p_sql;
end $$;
grant create, usage on schema support_run to hrms_sql_runner;
alter function support_run.exec(text) owner to hrms_sql_runner;
revoke create, usage on schema support_run from hrms_sql_runner;
revoke all on function support_run.exec(text) from public;

-- Is this database role a SQL support login (it holds the support rights, directly or through
-- other roles)?
create or replace function support_admin.is_support_login(p_role name) returns boolean
language sql stable set search_path = pg_catalog as $$
  with recursive m(roleid) as (
    select oid from pg_roles where rolname = p_role
    union
    select a.roleid from pg_auth_members a join m on a.member = m.roleid where a.inherit_option)
  select exists (select 1 from m join pg_roles r on r.oid = m.roleid where r.rolname = 'hrms_sql_support')
$$;

-- What's wrong with a script, or null when it may be tried. Only INSERT, UPDATE and DELETE; no
-- schema changes, no other roles, no outside calls, no reading secrets.
create or replace function support_admin.script_problem(p_sql text) returns text
language plpgsql immutable set search_path = pg_catalog as $$
declare s text; stmt text; bad text;
begin
  if p_sql is null or btrim(p_sql) = '' then return 'The script is empty.'; end if;
  if length(p_sql) > 20000 then return 'The script is too long (20,000 characters at most).'; end if;
  if position('$' in p_sql) > 0 then return 'Dollar quoting ($) is not allowed. Put text in plain single quotes.'; end if;
  if position('"' in p_sql) > 0 then return 'Names in double quotes are not allowed.'; end if;
  if position(E'\\' in p_sql) > 0 then return 'Backslashes are not allowed.'; end if;
  s := regexp_replace(p_sql, '--[^\n]*', ' ', 'g');                 -- comments
  s := regexp_replace(s, '/\*.*?\*/', ' ', 'g');
  if position('/*' in s) > 0 then return 'A comment is not closed.'; end if;
  s := regexp_replace(s, '''([^'']|'''')*''', ' '''' ', 'g');      -- the text inside quotes doesn't count
  if position('''' in regexp_replace(s, '''''', '', 'g')) > 0 then return 'A quote is not closed.'; end if;
  s := lower(s);
  foreach stmt in array regexp_split_to_array(s, ';') loop
    if btrim(stmt) = '' then continue; end if;
    if btrim(stmt) !~ '^(insert|update|delete|with)\M' then
      return 'Each statement must be INSERT, UPDATE or DELETE. Not allowed: ' || left(btrim(stmt), 60);
    end if;
  end loop;
  bad := substring(s from '\m(alter|create|drop|grant|revoke|truncate|copy|call|execute|prepare|deallocate|vacuum|analyze|lock|listen|notify|unlisten|load|import|refresh|reindex|cluster|comment|discard|security|owner|policy|begin|commit|rollback|savepoint|release|checkpoint|reset|show|set\s+(role|session|local|search_path|statement_timeout))\M');
  if bad is not null then return 'Not allowed in a data change: ' || upper(bad); end if;
  bad := substring(s from '\m(pg_\w+|net|dblink\w*|vault|auth|storage|cron|extensions|pgsodium|support\w*|information_schema|lo_\w+|set_config|current_setting|query_to_xml\w*|table_to_xml\w*|xpath\w*|txid\w*|http\w*|reveal_pan|compliance_pan_export|employee_kyc\w*|company_kyc|decrypt\w*|encrypt\w*|kyc_\w+)\M');
  if bad is not null then return 'Not allowed in a data change: ' || bad; end if;
  return null;
end $$;
revoke all on function support_admin.script_problem(text) from public;
grant execute on function support_admin.script_problem(text) to hrms_sql_support;

-- Runs a request's script as the runner and returns the rows it changed, per table.
create or replace function support_admin.run_script(p_id bigint, p_phase text) returns jsonb
language plpgsql security definer set search_path = support_admin, public, pg_catalog as $$
declare v_sql text; v_counts jsonb;
begin
  -- the runner function must still be the one made above
  if not exists (select 1 from pg_proc p
                  where p.oid = 'support_run.exec(text)'::regprocedure and p.prosecdef
                    and p.proowner = 'hrms_sql_runner'::regrole and p.prosrc ~ '^\s*begin\s+execute p_sql;\s+end\s*$') then
    raise exception 'The safe runner has been changed, so nothing was run. Ask the developer to check it.';
  end if;
  select sql_text into v_sql from support_admin.change_requests where id = p_id;
  insert into support_admin.apply_context values (txid_current(), p_id, p_phase)
    on conflict (txid) do update set request_id = excluded.request_id, phase = excluded.phase;
  perform set_config('hrms_support.applying', '1', true);
  perform support_run.exec(v_sql);
  perform set_config('hrms_support.applying', '', true);
  delete from support_admin.apply_context where txid = txid_current();
  select coalesce(jsonb_object_agg(k, n), '{}'::jsonb) into v_counts
    from (select table_name || ' ' || lower(op) as k, count(*) as n from support_admin.change_rows
           where request_id = p_id and phase = p_phase group by 1) x;
  return v_counts;
end $$;
revoke all on function support_admin.run_script(bigint, text) from public;

-- A short sample of what changed (first 20 rows; for an update only the columns that changed),
-- never showing hidden columns.
create or replace function support_admin.change_sample(p_id bigint, p_phase text) returns jsonb
language sql stable security definer set search_path = support_admin, pg_catalog as $$
  select coalesce(jsonb_agg(x order by x->>'n'), '[]'::jsonb) from (
    select jsonb_build_object(
             'n', lpad(cr.id::text, 12, '0'), 'table', cr.table_name, 'op', cr.op,
             'before', case when cr.op = 'INSERT' then null
                            when cr.op = 'UPDATE' then (select jsonb_object_agg(k, cr.old_row -> k) from jsonb_object_keys(cr.old_row) k
                                                         where cr.old_row -> k is distinct from cr.new_row -> k and k <> all (support_admin.hidden_columns()))
                            else cr.old_row - support_admin.hidden_columns() end,
             'after', case when cr.op = 'DELETE' then null
                           when cr.op = 'UPDATE' then (select jsonb_object_agg(k, cr.new_row -> k) from jsonb_object_keys(cr.new_row) k
                                                        where cr.old_row -> k is distinct from cr.new_row -> k and k <> all (support_admin.hidden_columns()))
                           else cr.new_row - support_admin.hidden_columns() end) as x
      from support_admin.change_rows cr where cr.request_id = p_id and cr.phase = p_phase
     order by cr.id limit 20) s
$$;
revoke all on function support_admin.change_sample(bigint, text) from public;

-- ---------------------------------------------------------------- 5. what the support person runs
-- Tries a just-sent request once and rolls it back, then marks it waiting for approval (or invalid).
create or replace function support_admin.check_request(p_id bigint) returns json
language plpgsql security definer set search_path = support_admin, public, extensions, pg_catalog as $$
declare r support_admin.change_requests; v_problem text; v_counts jsonb; v_sample jsonb; v_companies jsonb; v_err text;
begin
  select * into r from support_admin.change_requests where id = p_id for update;
  if not found or r.status <> 'checking' then
    raise exception 'Change request % is not waiting for its check.', p_id;
  end if;
  v_problem := support_admin.script_problem(r.sql_text);
  if v_problem is null then
    begin
      v_counts := support_admin.run_script(p_id, 'check');
      v_sample := support_admin.change_sample(p_id, 'check');
      select coalesce(jsonb_agg(distinct coalesce(c.name, v.cid)), '[]'::jsonb) into v_companies
        from support_admin.change_rows cr
        cross join lateral (values (cr.old_row ->> 'company_id'), (cr.new_row ->> 'company_id')) v(cid)
        left join public.companies c on c.id::text = v.cid
       where cr.request_id = p_id and cr.phase = 'check' and v.cid is not null;
      raise exception using errcode = 'P0901', message = 'trial done, rolled back';
    exception
      when sqlstate 'P0901' then null;             -- the trial is undone here
      when others then v_err := sqlerrm;
    end;
  else
    v_err := v_problem;
  end if;
  if v_err is null and coalesce(v_counts, '{}'::jsonb) = '{}'::jsonb then
    v_err := 'The script changes no rows.';
  end if;
  update support_admin.change_requests
     set sql_hash = encode(digest(sql_text, 'sha256'), 'hex'),
         status = case when v_err is null then 'pending' else 'invalid' end,
         preview = case when v_err is null then jsonb_build_object('counts', v_counts, 'sample', v_sample, 'companies', v_companies) end,
         check_error = v_err
   where id = p_id;
  return json_build_object('id', p_id, 'status', case when v_err is null then 'waiting for HR Admin approval' else 'not accepted' end,
                           'would_change', v_counts, 'problem', v_err);
end $$;
revoke all on function support_admin.check_request(bigint) from public;
grant execute on function support_admin.check_request(bigint) to hrms_sql_support;

-- select support.submit_change('update public.holidays set name = ''Diwali'' where date = ''2026-11-08''', 'Spelling of the holiday');
create or replace function support.submit_change(p_sql text, p_reason text) returns json
language plpgsql set search_path = pg_catalog as $$
declare v_id bigint;
begin
  if not support_admin.is_support_login(current_user) then
    raise exception 'Only a SQL support login can send data changes this way.';
  end if;
  insert into support_admin.change_requests (sql_text, reason) values (p_sql, p_reason) returning id into v_id;
  return support_admin.check_request(v_id);
end $$;
revoke all on function support.submit_change(text, text) from public;
grant execute on function support.submit_change(text, text) to hrms_sql_support;

-- The support person's own requests and what happened to them.
drop view if exists support.change_requests;
create view support.change_requests as
  select id, requested_at, reason, sql_text, status, preview, check_error, decided_by_name, decided_at,
         decision_note, applied_at, result, apply_error, undone_by_name, undone_at
    from support_admin.change_requests
   where requested_by = current_user;
revoke all on support.change_requests from public;
grant select on support.change_requests to hrms_sql_support;

-- ---------------------------------------------------------------- 6. HR Admin, in the app
-- Who may decide: an active HR Admin (role admin) of the main (default) company, or the HRMS owner,
-- signed in to the app. A SQL support login never can. A change that touches any other company's
-- rows can only be approved or undone by the HRMS owner (see own_company_only).
create or replace function support_admin.approver() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare e record;
begin
  if auth.uid() is null or support_admin.is_support_login(session_user) or support_admin.is_support_login(current_user) then
    raise exception 'Only an HR Admin signed in to the app can decide data changes.';
  end if;
  select emp.id, emp.full_name, emp.company_id into e from public.employees emp join public.companies c on c.id = emp.company_id
   where emp.user_id = auth.uid() and emp.active and emp.role = 'admin' and c.is_default limit 1;
  if public.is_platform_admin() then
    return jsonb_build_object('id', coalesce(e.id, auth.uid()), 'owner', true,
                              'name', coalesce(e.full_name, (select u.email from auth.users u where u.id = auth.uid()), 'HRMS owner'),
                              'company_id', coalesce(e.company_id, (select c.id from public.companies c where c.is_default limit 1)));
  end if;
  if e.id is not null then return jsonb_build_object('id', e.id, 'name', e.full_name, 'company_id', e.company_id, 'owner', false); end if;
  raise exception 'Only an HR Admin of the main company (or the HRMS owner) can decide data changes.';
end $$;
revoke all on function support_admin.approver() from public;

-- Refuses (and so rolls back) when a non-owner approver's change touched a row of another company.
create or replace function support_admin.own_company_only(p_id bigint, p_phase text, p_approver jsonb) returns void
language plpgsql security definer set search_path = support_admin, pg_catalog as $$
begin
  if coalesce((p_approver ->> 'owner')::boolean, false) then return; end if;
  if exists (select 1 from support_admin.change_rows
              where request_id = p_id and phase = p_phase
                and ((old_row is not null and old_row ->> 'company_id' is distinct from p_approver ->> 'company_id')
                  or (new_row is not null and new_row ->> 'company_id' is distinct from p_approver ->> 'company_id'))) then
    raise exception using errcode = 'P0902',
      message = 'This change touches another company''s data, so only the HRMS owner can approve or undo it. Nothing was changed.';
  end if;
end $$;
revoke all on function support_admin.own_company_only(bigint, text, jsonb) from public;


create or replace function public.support_change_list(p_limit int default 100) returns json
language plpgsql security definer set search_path = public, support_admin, pg_catalog as $$
declare e jsonb := support_admin.approver();
begin
  return coalesce((select json_agg(x) from (
    select id, requested_by, requested_at, reason, sql_text, status, preview, check_error, decided_by_name,
           decided_at, decision_note, applied_at, result, apply_error, undone_by_name, undone_at
      from support_admin.change_requests
     where status <> 'checking'
     order by (status = 'pending') desc, requested_at desc
     limit greatest(1, least(coalesce(p_limit, 100), 500))) x), '[]'::json);
end $$;
revoke all on function public.support_change_list(int) from public, anon;
grant execute on function public.support_change_list(int) to authenticated;

create or replace function public.support_change_decide(p_id bigint, p_approve boolean, p_note text default null) returns json
language plpgsql security definer set search_path = public, support_admin, extensions, pg_catalog as $$
declare e jsonb := support_admin.approver(); r support_admin.change_requests;
        v_counts jsonb; v_err text; v_status text;
begin
  perform pg_advisory_xact_lock(hashtext('hrms_support_change'));
  select * into r from support_admin.change_requests where id = p_id for update;
  if not found then raise exception 'Change request % was not found.', p_id; end if;
  if r.status <> 'pending' then raise exception 'Change request % is %, not waiting for approval.', p_id, r.status; end if;
  if r.sql_hash is distinct from encode(digest(r.sql_text, 'sha256'), 'hex') then
    raise exception 'The script was changed after it was checked, so it was not run.';
  end if;
  if not p_approve then
    if coalesce(btrim(p_note), '') = '' then raise exception 'Please give a reason for rejecting.'; end if;
    v_status := 'rejected';
  else
    v_err := support_admin.script_problem(r.sql_text);
    if v_err is null then
      begin
        v_counts := support_admin.run_script(p_id, 'apply');
        perform support_admin.own_company_only(p_id, 'apply', e);
      exception
        when sqlstate 'P0902' then raise;              -- stays waiting, for the HRMS owner
        when others then v_err := sqlerrm;             -- nothing from the script is kept
      end;
    end if;
    v_status := case when v_err is null then 'applied' else 'failed' end;
  end if;
  update support_admin.change_requests
     set status = v_status, decided_by = (e->>'id')::uuid, decided_by_name = e->>'name', decided_at = now(),
         decision_note = nullif(btrim(coalesce(p_note, '')), ''),
         applied_at = case when v_status = 'applied' then now() end,
         result = v_counts, apply_error = v_err
   where id = p_id;
  insert into public.audit_logs (company_id, actor_id, action, target_table, target_id, new_val)
  values ((e->>'company_id')::uuid, auth.uid(), 'support.change_' || v_status, 'support_admin.change_requests', p_id::text,
          jsonb_build_object('requested_by', r.requested_by, 'reason', r.reason, 'rows', v_counts, 'error', v_err, 'note', p_note));
  return json_build_object('id', p_id, 'status', v_status, 'rows', v_counts, 'error', v_err);
end $$;
revoke all on function public.support_change_decide(bigint, boolean, text) from public, anon;
grant execute on function public.support_change_decide(bigint, boolean, text) to authenticated;

-- Puts back every row an applied change touched, newest first. Refused if any of those rows has
-- been changed again since (so a later edit is never wiped out).
create or replace function public.support_change_undo(p_id bigint) returns json
language plpgsql security definer set search_path = public, support_admin, pg_catalog as $$
declare e jsonb := support_admin.approver(); r support_admin.change_requests; c record;
        v_pk text[]; v_where text; v_cols text; v_now jsonb; v_row jsonb; v_n int := 0;
begin
  perform pg_advisory_xact_lock(hashtext('hrms_support_change'));
  select * into r from support_admin.change_requests where id = p_id for update;
  if not found then raise exception 'Change request % was not found.', p_id; end if;
  if r.status <> 'applied' then raise exception 'Change request % is %; only an applied change can be undone.', p_id, r.status; end if;
  insert into support_admin.apply_context values (txid_current(), p_id, 'undo')
    on conflict (txid) do update set request_id = excluded.request_id, phase = excluded.phase;
  perform set_config('hrms_support.applying', '1', true);
  for c in select * from support_admin.change_rows where request_id = p_id and phase = 'apply' order by id desc loop
    select array_agg(a.attname::text order by a.attnum) into v_pk
      from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey)
     where i.indrelid = ('public.' || c.table_name)::regclass and i.indisprimary;
    v_row := coalesce(c.new_row, c.old_row);
    select string_agg(format('%I = (%L::jsonb ->> %L)::%s', k, v_row, k,
                             format_type(a.atttypid, a.atttypmod)), ' and ')
      into v_where
      from unnest(v_pk) k join pg_attribute a on a.attrelid = ('public.' || c.table_name)::regclass and a.attname = k;
    execute format('select to_jsonb(t) from public.%I t where %s', c.table_name, v_where) into v_now;
    if c.op in ('INSERT', 'UPDATE') then
      if v_now is null or v_now <> c.new_row then
        raise exception 'Can''t undo: a % row it changed has been changed again since (%). Nothing was undone.', c.table_name, v_where;
      end if;
    elsif v_now is not null then
      raise exception 'Can''t undo: a % row it deleted has been added back since (%). Nothing was undone.', c.table_name, v_where;
    end if;
    if c.op = 'INSERT' then
      execute format('delete from public.%I where %s', c.table_name, v_where);
    elsif c.op = 'UPDATE' then
      select string_agg(quote_ident(k), ', '), string_agg('x.' || quote_ident(k), ', ') into v_cols, v_where
        from (select k from jsonb_object_keys(c.old_row) k where c.old_row -> k is distinct from c.new_row -> k) d;
      if v_cols is not null then
        execute format('update public.%1$I t set (%2$s) = (select %3$s from jsonb_populate_record(null::public.%1$I, %4$L::jsonb) x) where %5$s',
                       c.table_name, v_cols, v_where, c.old_row,
                       (select string_agg(format('t.%I = (%L::jsonb ->> %L)::%s', k, c.new_row, k, format_type(a.atttypid, a.atttypmod)), ' and ')
                          from unnest(v_pk) k join pg_attribute a on a.attrelid = ('public.' || c.table_name)::regclass and a.attname = k));
      end if;
    else
      select string_agg(quote_ident(attname), ', ' order by attnum) into v_cols
        from pg_attribute where attrelid = ('public.' || c.table_name)::regclass and attnum > 0 and not attisdropped and attgenerated = '';
      execute format('insert into public.%1$I (%2$s) overriding system value select %2$s from jsonb_populate_record(null::public.%1$I, %3$L::jsonb)',
                     c.table_name, v_cols, c.old_row);
    end if;
    v_n := v_n + 1;
  end loop;
  perform set_config('hrms_support.applying', '', true);
  delete from support_admin.apply_context where txid = txid_current();
  perform support_admin.own_company_only(p_id, 'undo', e);
  update support_admin.change_requests set status = 'undone', undone_by = (e->>'id')::uuid, undone_by_name = e->>'name', undone_at = now()
   where id = p_id;
  insert into public.audit_logs (company_id, actor_id, action, target_table, target_id, new_val)
  values ((e->>'company_id')::uuid, auth.uid(), 'support.change_undone', 'support_admin.change_requests', p_id::text,
          jsonb_build_object('requested_by', r.requested_by, 'rows_put_back', v_n));
  return json_build_object('id', p_id, 'status', 'undone', 'rows_put_back', v_n);
end $$;
revoke all on function public.support_change_undo(bigint) from public, anon;
grant execute on function public.support_change_undo(bigint) to authenticated;

-- ---------------------------------------------------------------- 7. logins (the owner runs these)
-- select support_admin.add_login('ramesh', 'Ramesh Kumar');  -> makes login sql_ramesh (no password yet)
-- then:  alter role sql_ramesh password 'a long password you choose';
create or replace function support_admin.add_login(p_name text, p_person text) returns text
language plpgsql set search_path = pg_catalog as $$
declare v_role text := 'sql_' || lower(btrim(p_name));
begin
  if v_role !~ '^sql_[a-z][a-z0-9_]{2,30}$' then
    raise exception 'Use a short name of letters, numbers and _ (for example ramesh).';
  end if;
  if coalesce(btrim(p_person), '') = '' then raise exception 'Give the person''s name.'; end if;
  if exists (select 1 from pg_roles where rolname = v_role) then
    if not support_admin.is_support_login(v_role::name) then raise exception 'A database role named % already exists.', v_role; end if;
    execute format('alter role %I login', v_role);
  else
    execute format('create role %I login inherit connection limit 3', v_role);
  end if;
  execute format('grant hrms_sql_support to %I', v_role);
  execute format('alter role %I set statement_timeout = %L', v_role, '60s');
  execute format('alter role %I set idle_session_timeout = %L', v_role, '30min');
  execute format('alter role %I set search_path = support', v_role);
  begin
    execute format('alter role %I set pgaudit.log = %L', v_role, 'all');
    execute format('alter role %I set pgaudit.log_relation = %L', v_role, 'on');
  exception when others then null;   -- no pgaudit on a test database
  end;
  insert into support_admin.logins (role_name, person) values (v_role, btrim(p_person))
    on conflict (role_name) do update set person = excluded.person, removed_at = null;
  return format('Login %s made for %s. Now set its password: alter role %s password ''<a long password>'';', v_role, btrim(p_person), v_role);
end $$;
revoke all on function support_admin.add_login(text, text) from public;

-- select support_admin.remove_login('ramesh');  -> can't sign in any more, open sessions are closed
create or replace function support_admin.remove_login(p_name text) returns text
language plpgsql set search_path = pg_catalog as $$
declare v_role text := case when p_name like 'sql\_%' then p_name else 'sql_' || lower(btrim(p_name)) end; v_n int := 0;
begin
  if not support_admin.is_support_login(v_role::name) then raise exception '% is not a SQL support login.', v_role; end if;
  execute format('alter role %I nologin password null', v_role);
  begin
    select count(*) filter (where pg_terminate_backend(x.pid)) into v_n
      from (select pid from pg_stat_activity where usename = v_role and pid <> pg_backend_pid() offset 0) x;
  exception when others then null;
  end;
  update support_admin.logins set removed_at = now() where role_name = v_role;
  return format('Login %s switched off (%s open session(s) closed). Its logs are kept.', v_role, v_n);
end $$;
revoke all on function support_admin.remove_login(text) from public;

-- ---------------------------------------------------------------- 8. build the views and rights
select support_admin.refresh_access();
