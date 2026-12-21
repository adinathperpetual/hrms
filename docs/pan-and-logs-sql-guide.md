# HRMS: reading PAN logs, sessions and the email log by SQL

Where: Supabase dashboard → project "Perpetual Capital HRMS" → SQL Editor → paste a query → Run.
The dashboard runs as the database owner, so it can read the tables the app can't.
Times are shown in India time.

## 1. Who viewed or exported full PAN
```sql
select a.created_at at time zone 'Asia/Kolkata' as time_ist,
       v.emp_code as by_code, v.full_name as by_name,
       a.action,                          -- pan.view or pan.export_unmasked
       a.new_val->>'emp_code' as employee,
       a.new_val->>'purpose'  as purpose  -- only for exports
  from public.audit_logs a
  left join public.employees v on v.user_id = a.actor_id
 where a.action in ('pan.view', 'pan.export_unmasked')
 order by a.created_at desc
 limit 200;
```

## 2. Sign-ins, sign-outs, app opens, screens opened and Excel exports
```sql
select l.created_at at time zone 'Asia/Kolkata' as time_ist,
       e.emp_code, e.full_name, l.action, l.detail
  from public.access_log l
  left join public.employees e on e.id = l.employee_id
 order by l.created_at desc
 limit 200;
```
Add `where e.emp_code = 'PC007'` before `order by` for one person.

## 3. Login sessions as Supabase keeps them (device and IP)
```sql
select u.email, s.created_at at time zone 'Asia/Kolkata' as started_ist,
       s.refreshed_at, s.user_agent, s.ip
  from auth.sessions s join auth.users u on u.id = s.user_id
 order by s.created_at desc;
```

## 4. Email log (no longer on the Payroll screen)
```sql
select created_at at time zone 'Asia/Kolkata' as queued_ist, kind, status, error,
       payload->>'to' as to_address, payload->>'subject' as subject, payload->>'month' as payslip_month,
       sent_at at time zone 'Asia/Kolkata' as sent_ist
  from public.outbox
 order by created_at desc
 limit 50;
```

## 5. Check a PAN for an exact match (without showing any PAN)
```sql
select emp_code, full_name, active
  from public.employees
 where pan_hash = public.pan_fingerprint('ABCDE1234F');
```

## 6. Give or remove Payroll access (same as the switch on the employee form, admin only in the app)
```sql
update public.employees set payroll_access = true  where emp_code = 'PC010';  -- give
update public.employees set payroll_access = false where emp_code = 'PC010';  -- remove
```
Roles: admin = HR Admin (full PAN). hr + Payroll access = Payroll (full PAN). hr without it = General HR (masked).
