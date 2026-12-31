# Database changes, in order

A **new installation** runs these in the Supabase SQL Editor, one after the other, each in a new query:

1. `supabase/schema.sql` (the base: tables, rules, functions, storage folders)
2. `2026-12-11_security_fixes.sql` (safer access rules)
3. `2026-12-11_roles.sql` (admin and manager roles)
4. `2026-12-11_multi_company.sql` (several companies, each kept apart)
5. `2026-12-11_packages.sql` (packages and prices)
6. `2026-12-11_product_name.sql` (the SaaS product's own name and logo, set by the owner)
7. `2026-12-12_attendance_rules.sql` (work modes, office network flag, Saturday rules, requests, Present / Half day / Absent decisions, managers)
8. `2026-12-12_kyc_audit.sql` (bank, UAN and ESIC details on employees; audit log)
9. `2026-12-12_billing.sql` (offline GST billing, free trial, read-only lock when a plan runs out)
10. `2026-12-12_tenant_login.sql` (sign-in page finds the company from the email; neutral defaults)
11. `2026-12-12_signoff_own_login.sql` (each company's own sign-off on documents; "own sign-in page" as a package extra)
12. `2026-12-12_alerts_request_log.sql`, then `2026-12-12_web_push.sql` (see below)
13. `2026-12-16_forgot_punch_out.sql` ("Forgot to punch out?": ask HR to add today's punch-out after leaving the office)
14. `2026-12-16_compliance.sql` (labour-law compliance checklist for the company and each employee, with files)
15. `2026-12-16_app_push.sql` (alerts in the Android app through Firebase)
16. `2026-12-16_settings_admin.sql` (the Settings admin role: company set-up only, no staff data)
17. `2026-12-16_hidden_staff.sql` (a login whose own record is kept out of every staff list)
18. `2026-12-16_hidden_privacy.sql` (nobody else sees a hidden person or their data; their logs are not kept)
19. `2026-12-31_gmail_login.sql` (a personal Gmail per employee for login, and Sign in with Google)
20. `2026-12-31_split_leave.sql` (one day of leave, half paid and half unpaid)
21. `2026-12-31_quick_punch_alerts.sql` (punch-in / punch-out alerts within 5 minutes, run every minute)

Then add the first user with role `admin` and the HRMS owner (see the setup guide).

Each `..._UNDO.sql` file reverses its change. Use it only if something goes wrong straight after
applying that change, and take a backup first.

Tested from an empty database in this order on 11 Dec 2026: `supabase/tests/10_tests.sql` and
`supabase/tests/20_packages.sql` and `30_product_name.sql` all pass.
Steps 7 to 10 tested on 12 Dec 2026 with `supabase/tests/40_attendance_rules.sql` (`npm run test:sql`),
applied to the test copy (hrms-development), and applied to the live database on 12 Dec 2026.
A copy of the live database from just before is in the schema `backup_20261212`.
To undo: run tenant_login_UNDO, billing_UNDO, kyc_audit_UNDO, attendance_rules_UNDO (in that order),
then revert commit 2f7f367 on main.

Step 11 tested on 12 Dec 2026 with `supabase/tests/50_signoff_own_login.sql` (`npm run test:sql`), and its
UNDO checked to put the three functions back exactly as they were. To undo: run signoff_own_login_UNDO.
Step 11 applied to the live database on 12 Dec 2026, after a copy of the changed tables and all
function definitions was saved in the schema `backup_20261212_signoff`. Perpetual Capital has the own
sign-in page switched on for itself. To undo: run signoff_own_login_UNDO, then revert the app commits
d36e780 and db0ade1 on main.

### 12 Dec 2026: no default sign-off words; Perpetual's boxes filled
- `2026-12-12_fill_perpetual_signoff.sql` put Perpetual's old sign-off wording into its own Settings boxes, because the app no longer prints default words.
- Live backup before the change: schema `backup_20261212_signoff2` (settings table).
- Undo: run `2026-12-12_fill_perpetual_signoff_UNDO.sql`, then revert commit c8c8ca8 on main.

### 12 Dec 2026: alerts, request log, company install icon
- `2026-12-12_alerts_request_log.sql` adds in-app alerts for requests (raised, approved, rejected),
  missed punch-in alerts (1 hour after office start on working days) and missed punch-out alerts
  (1 hour after office end), the Request log for HR and admin, and tells the app which company is the
  default (so Perpetual's Settings hide Billing). The alert checks run every 30 minutes from the
  "Missed punch alerts (HRMS)" workflow.
- Tested with `supabase/tests/60_alerts_request_log.sql` (`npm run test:sql`) and on the test copy.
- Live backup before the change: schema `backup_20261212_alerts` (every table, plus all function and
  trigger definitions). A full export of the live database is also saved outside the database.
- Applied to the live database on 12 Dec 2026.
- Undo: run `2026-12-12_alerts_request_log_UNDO.sql`, then revert the merge commit of branch
  alerts-log-install on main.

### 12 Dec 2026: phone and desktop alerts (web push)
- `2026-12-12_web_push.sql` lets staff turn on alerts per device (bell → "Alerts on this device", or the
  banner on Home). Every alert under the bell is then also sent to those devices by the Edge Function
  `send-push` (code in `supabase/functions/send-push`, deployed with "verify JWT" off because it checks
  its own password).
- One-time setup on each database, after the change is applied (nothing secret is typed or shown):
  1. Deploy `send-push` to the project.
  2. Run: `select public.push_setup('https://<project>.supabase.co/functions/v1/send-push', 'https://symbiux.github.io/hrms/');`
     This makes the sender's password inside Vault.
  3. Run once: `select net.http_post(url := '<same address>', body := '{"setup":true}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb);`
     The sender makes the signing keys and locks them in Vault. Never replace those keys: every device
     that turned alerts on would stop getting them until it turns them on again.
- Tested with `supabase/tests/70_web_push.sql` and on the test copy (hrms-development), where the sender
  signed and sent an alert to Google's push service for a test device, and removed the device when
  Google answered that it doesn't exist.
- Undo: run `2026-12-12_web_push_UNDO.sql`, delete the `send-push` function, then revert the app commits.

### 21 Dec 2026: PAN masked by role, compliance export, email log and activity log by SQL only
- `2026-12-21_pan_masking.sql` (needs `2026-12-19_kyc_encryption.sql`):
  - PAN comes from the database as ABC****34F for everyone (Employees, Profile, payroll, standard Excel,
    payslips). Full PAN only through `reveal_pan()` ("View full PAN") and `compliance_pan_export()`
    ("Export unmasked for compliance" on Payroll). Allowed: role admin (HR Admin) and role hr with
    `payroll_access` on (Payroll; only an admin can switch it). A person may reveal their own PAN.
    Every reveal and every exported row goes to `audit_logs` (`pan.view`, `pan.export_unmasked`).
  - `pan_masked` and `pan_hash` (keyed SHA-256) kept beside the encrypted PAN: `pan_matches()`,
    `find_employee_by_pan()`, and the same PAN can't be on two active employees of one company.
  - Payslips keep only the masked PAN (trigger `hrms_payslip_mask_pan`).
  - The email log (`outbox`) can't be read from the app; HR can still queue emails.
  - `access_log`: sign-ins, sign-outs, app opens, screens opened, Excel exports. SQL only.
- How to read the logs: `docs/pan-and-logs-sql-guide.md`.
- Order: apply the database change first, then deploy the app (the app sends `payroll_access`).
- Tests: `supabase/tests/90_every_feature.sql` (PAN, email log and activity log sections), `npm run test:calc`.
- Undo: run `2026-12-21_pan_masking_UNDO.sql`, then revert the app commit.

### 22 Dec 2026: security fix 1, hidden logins and PAN logs
- `2026-12-22_hidden_guard.sql`: nobody signed in to the app can hide or unhide a login (only the database can); full-PAN views and exports are always logged, also for a hidden login (company HR doesn't see those rows, the owner does).
- Tested: `npm run test:sql` (234 checks), undo then reapply, and a rolled-back test on live.
- Live backup before the change: schema `backup_20261222_hidden`. Applied to live on 22 Dec 2026.
- Undo: run `2026-12-22_hidden_guard_UNDO.sql`.

### 22 Dec 2026: security fix 2, HR edit limits
- `2026-12-22_hr_edit_guard.sql`: only an admin (or the owner) can change the login email of an HR, Payroll or Settings admin person; nobody but an admin can change their own salary or opening leave.
- Tested: `npm run test:sql` (248 checks), undo then reapply, and a rolled-back test on live (11/11).
- Adds one new function and trigger only, so no backup was needed. Applied to live on 22 Dec 2026.
- Undo: run `2026-12-22_hr_edit_guard_UNDO.sql`.

### 22 Dec 2026: security fix 3, PAN look-up limit
- `2026-12-22_pan_lookup_limit.sql`: every find_employee_by_pan / pan_matches call is logged as pan.lookup, and one person gets at most 10 an hour (so a full PAN can't be guessed from the masked one).
- Tested: `npm run test:sql` (257 checks), undo then reapply, and a rolled-back test on live (the guessing attack stopped after 10 tries).
- Live backup before the change: schema `backup_20261222_panlimit`. Applied to live on 22 Dec 2026.
- Undo: run `2026-12-22_pan_lookup_limit_UNDO.sql`.

### 22 Dec 2026: security fix 4, Aadhaar and bank masked for General HR
- `2026-12-22_kyc_masking.sql`: full Aadhaar and bank account only for the person, HR Admin and Payroll; General HR sees ********1234 / ******9012. App: a masked value sent back means "not changed" (src/data/api.js, src/lib/validate.js).
- Tested: `npm run test:sql` (267 checks), `npm run test:calc`, build, undo then reapply, and a rolled-back test on live (7/7).
- Live backup before the change: schema `backup_20261222_kycmask`. Applied to live on 22 Dec 2026, after the app change was deployed.
- Undo: run `2026-12-22_kyc_masking_UNDO.sql` (the app change can stay).

### 22 Dec 2026: security fix 6, tidy-ups
- `2026-12-22_security_tidy.sql`: helper functions no longer callable from the app or signed out (trigger helpers, company lock / features / staff limit by id); push alerts only to Google, Mozilla, Microsoft and Apple push services; fixed search path on ip_in_office and saturday_kind; app logins lose TRUNCATE, TRIGGER and REFERENCES; uploads limited to 20 MB.
- Tested: `npm run test:sql` (274 checks), undo then reapply, and a rolled-back test on live (12/12). Supabase now lists 3 actions open without sign-in (all sign-in page branding, on purpose) instead of 6.
- Live backup before the change: schema `backup_20261222_tidy`. Applied to live on 22 Dec 2026.
- Undo: run `2026-12-22_security_tidy_UNDO.sql`.
- Left as is on purpose: company_for_email still tells the sign-in page which company an email belongs to (the app needs it for company branding).
