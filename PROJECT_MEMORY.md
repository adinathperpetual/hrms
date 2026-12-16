# Perpetual Capital HRMS — project memory

Hand-off notes for anyone (person or AI) continuing this project. Read this first, then `README.md`.

> **12 Dec 2026 — this repository now has its own database and goes its own way.**
> - Supabase project **Perpetual Capital HRMS**, ref `knfecigvbrvuinuqqqma`, Mumbai (ap-south-1), in the owner's own Supabase account (organization "Perpetual").
> - Built from `schema.sql` plus the migrations listed in `supabase/migrations/README.md`, steps 1–11, then alerts_request_log and web_push. `fill_perpetual_signoff` was skipped because it only applies to the old live database.
> - First user: PC001 Adinath Chavhan, role admin, also the HRMS owner (`platform_admins`).
> - Do **not** sync from symbiux/hrms; the owner's approach differs. The old project `luryogipuwmcyfdxaajt` belongs to the symbiux setup.
> - Email: Resend for now. Later plan: move hosting to AWS and email to Microsoft 365.

## What it is
HR management web app for Perpetual Capital (India): GPS punch-in attendance, leave, payroll, payslips, HR letters. Works on desktop and as a phone app (PWA, "Add to Home Screen").

| | |
|---|---|
| Live app | https://adinathperpetual.github.io/hrms/ |
| Repository | github.com/adinathperpetual/hrms (public; app at the repository root). This is the only home of the project. |
| Branches | `main` is the default branch and deploys the site. |
| Database | Supabase project "Perpetual HRMS", ref `luryogipuwmcyfdxaajt`, region ap-southeast-2 (Sydney), Postgres 17 |
| First HR user | PC001, Adinath Chavhan (role `hr`). Joining date and salary are placeholders to correct in the app. |

## Tech stack
React 19 + Vite 6, Tailwind 3, Framer Motion, Recharts, lucide-react, HashRouter with `base: './'`. Supabase (Postgres + Auth + RLS). pdf-lib for PDFs. SheetJS `xlsx` 0.18.5 for Excel. nodemailer (Microsoft 365 SMTP) in the monthly job. Fonts: Manrope (headings, numbers) and Inter (body), bundled with @fontsource.

## Configuration
- `.env` (committed): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The publishable key is public by design. `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` override it if set. If both are empty, the app runs in **demo mode** with sample data.
- GitHub secrets needed by the payslip job (not yet added): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SMTP_USER`, `SMTP_PASS`. Optional variable `MAIL_FROM`.
- Claude Code: `.mcp.json` (Supabase MCP server), `.claude/skills/` (Supabase agent skills), `.claude/settings.json` (humanizer plugin).

## Folder map (repository root)
- `src/lib/` — pure logic shared by the app and the Node job. **Keep JS and SQL rules in step.**
  - `attendance.js`: daily status engine, `summarize`, `trackingFrom`, `STATUS`, `DEFAULT_SETTINGS`
  - `late.js`: late-mark rules (mirror `punch()` in SQL)
  - `leave.js`: accrual, ledger, working days, request validation (mirror `leave_balance()` / `apply_leave()`)
  - `payroll.js`: `computePay`, `buildPayslip`, `buildPayroll`
  - `payslipPdf.js`, `reportPdf.js` (attendance and leave PDFs), `letterPdf.js` + `letters.js` (HR letters), `pdfCommon.js` (letterhead, tables)
  - `report.js` (Excel), `importers.js` (Excel templates and parsers), `dates.js`, `money.js` (Indian words), `geo.js`, `validate.js`
- `src/data/api.js` — one API with two back ends: Supabase (live) and demo (localStorage). `demoData.js` holds the sample data.
- `src/components/` — Layout (sidebar, tab bar), PunchDial, Modal (bottom sheet on phones), Toast, Brand (name and logo context, favicon), Logo, ImportDialog, LateCard, AttendanceCalendar, LeaveForm, ui.jsx (shared UI pieces)
- `src/pages/` — Login, ResetPassword, Home, MyAttendance, Leave, Payslips, Profile
- `src/pages/admin/` — Today, Employees, TeamAttendance, LeaveApprovals (includes a "Late arrivals" tab), Payroll, Documents, Settings
- `supabase/schema.sql` — full schema, safe to re-run. `supabase/tests/` (local Postgres tests). `supabase/email-templates/reset-password.html`
- `scripts/` — `payslips.mjs` (monthly job), `test-calculations.mjs`, `test-sql.sh`, `ui-check.mjs` (Playwright), `make-icons.mjs`

## Database
- **Tables:**
  - `settings` (single row id=1): company name and address, HR email, leave per month, go-live date, half and full-day hours, `week_offs` int[], `office_start` / `office_end`, `late_buffer_minutes`, `late_marks_allowed`, `app_name`, `logo_data` (PNG data URL)
  - `office_locations`, `employees`, `holidays`
  - `attendance`: punches, override (HR correction plus reason), late fields `late_minutes` / `late_reason` / `late_status` (pending, approved, rejected)
  - `leave_requests`, `salary_adjustments`, `payslips` (`data` jsonb = everything on the slip), `hr_documents`
- **Functions:** `punch(lat, lng, accuracy, late_reason)`, `apply_leave`, `cancel_leave`, `decide_leave`, `decide_late`, `leave_balance`, `working_days`, `team_birthdays`, `public_branding` (the only one callable before sign-in). Helpers: `is_hr`, `current_employee_id`, `today_ist`, `haversine_m`.
- **Auth triggers:** sign-up is rejected unless the email is an active employee; the login is linked to `employees.user_id` by email.
- **RLS on every table:** employees see their own rows, HR sees everything. `hr_documents` is HR only. Signed-out visitors get nothing except `public_branding`.
- **Migrations applied to the live project (via Supabase MCP):** `hrms_schema`, `hrms_harden_functions`, `hrms_branding`, `hrms_late_marks_and_documents`. For future changes, edit `schema.sql` **and** apply a migration.

## Business rules
- **Attendance status, in priority order:** HR override → before joining → holiday → week off → approved leave → late rejected (absent) → punched (late pending, missed punch-out, present, or half day by hours) → before tracking start (present, default office hours) → absent.
- **Tracking start:** the later of the go-live date and the date the employee was added. Days before it count as present for 10:00–19:00 unless HR records leave.
- **Punch:** server-side check of distance to the nearest active office, within its radius plus GPS accuracy (capped at 100 m).
- **Late:**
  - Punching in after `office_start` is a late mark.
  - Up to 3 a month, each within 60 minutes, are accepted.
  - Otherwise a reason is required and HR decides: Present (approved) or Absent (rejected).
  - A late arrival waiting for a decision counts as present.
  - Reports show the late-mark count and "more than 3 this month". They never mention the buffer.
- **Leave:**
  - 1.5 paid days a month, credited on the 1st.
  - Accrual starts from the later of joining and go-live. The joining month counts only if they joined on or before the 15th.
  - Opening balance is added on top.
  - Available = earned − taken − pending.
  - Requests count working days only. Overlaps are rejected, and so is paid leave beyond the balance.
- **Salary:** net = salary × paid days ÷ days in month + bonus + incentive − other deduction.
  - Loss-of-pay days: absent 1, half day 0.5, unpaid leave 1, half-day unpaid 0.5, before joining 1.
  - Pay is rounded to whole rupees.
- **Payslip PDF:** logo and company name in the header (no address), employee details with Aadhaar masked, earnings and deductions, net pay, amount in words (lakh and crore), "computer-generated" footer. No attendance section. Amounts print as "Rs." because the PDF fonts have no ₹.

## Features (all done)
- **Employee:** Home (punch dial, location pill, charts), My attendance (calendar and log, PDF), Leave (apply, cancel, ledger, tracker PDF), Payslips, Profile (dark mode, change password).
- **HR desk:**
  - Today (who's in, late arrivals, approvals, birthdays)
  - Employees (add, edit, Excel export, Excel import with template)
  - Team attendance (grid, corrections, Excel and PDF)
  - Leave approvals (Waiting, Late arrivals, All, Balances)
  - Payroll (inputs, Generate all payslips, Download all PDF, Excel for the bank)
  - Documents (Performance Report, Promotion, Increment, Bonus/Incentive, Warning, Closure)
  - Settings (Branding with logo, name and favicon; company; policy; office hours and late rules; offices; holidays with Excel upload)
- **Login:** Sign in, First time (sign-up for registered emails), Forgot password. Forgot password shows "Check your email" (a link only, no code). The link opens the "Set a new password" screen, then "Password changed", then Back to sign in.
- **Monthly job:** `.github/workflows/payslips.yml` runs on the 5th at 09:00 IST (cron `30 3 5 * *`). Manual options: month, employee ID, resend, dry run (PDFs uploaded as an artifact). 2.5 s between emails; anyone already emailed is skipped.
- **Deploy:** `.github/workflows/deploy.yml` runs on push to `main`: builds and publishes `dist/` to GitHub Pages (Pages source: GitHub Actions).

## Rules and features added in v3 (Dec 2026)
- **Office hours:** 10:00–19:00 with a 15-minute grace. A full day means in by 10:15 (or an accepted late mark) and out at or after 18:45. Anything else with punches is a half day.
- **Short Saturdays:** the 1st and 3rd Saturdays run 10:00–14:00 (full day = in by 10:15, out from 13:45). Leave on them counts as 0.5. The 2nd, 4th and 5th Saturdays are normal days; Sunday is the week off. `day_weight()` in SQL and `dayWeight()` in JS encode this.
- **Late marks:** a late mark is a punch-in after start + grace. Up to 3 a month within 60 minutes are accepted. Otherwise a reason is required and HR decides (Present or Absent).
- **Work modes** (`work_modes`, HR-managed, e.g. Client visit and Work from home): picked in the punch-in sheet with no GPS check. When `needs_approval` is set, HR decides (`decide_mode`). The punch sheet also has a note field and a late-reason field.
- **Regularisation:** employee requests in/out times for a day (`request_regularisation`); HR approves (`decide_regularisation`), which writes the attendance row and notifies the employee.
- **Leave:**
  - 1 day a month (live setting).
  - Paid leave beyond the balance is split automatically into a paid request and an unpaid request (`apply_leave` returns `{paid_days, unpaid_days}`).
  - A full-day leave on a day the employee punched in is not counted (`leave_used()` / `usedDays()`) and shows as "worked on leave".
- **Profile change requests** (email, mobile, address, plus a proof file in storage bucket `proofs`): HR approves (`decide_profile_change`), which updates `employees` and the auth email, then notifies the employee (`notifications`, shown on Home).
- **Policies page** (`/policies`, everyone): HR uploads to storage bucket `company-docs` (`company_documents`). Documents flagged `onboarding` are attached to on-boarding emails.
- **Email:** Supabase cannot use Microsoft 365 SMTP (port 587 is blocked there), so all mail goes out from GitHub Actions.
  - The app inserts into `outbox` (on-boarding emails; "Email payslips" in Payroll).
  - `.github/workflows/mailer.yml` runs `scripts/mailer.mjs` every 10 minutes.
  - The monthly job (`payslips.yml`, the 5th at 09:00 IST) emails the salary slip plus a leave report PDF.
  - Secrets needed in the `hrms` repository: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SMTP_USER`, `SMTP_PASS`.
- **Letterhead details:** Settings → Company holds the legal name, tagline, CIN, GSTIN, phone, email, website and address. Settings → Letterhead chooses which of these appear on letters/reports and on salary slips (`companyHead()` in `pdfCommon.js`). Aadhaar is no longer printed on slips.
- **Import attendance** (Team attendance → Import, Excel template): writes attendance rows; leave rows become approved leave requests so balances update.
- **Team attendance:** click an employee's name for a pie chart and a breakdown of their month.
- **Approvals** (renamed from "Leave approvals"): Leave · Late & work mode · Regularisation · Profile changes · All leave · Balances.
- **Live data reset on 8 Dec 2026:** all attendance and leave requests were deleted at the owner's request (employees kept). Company details were filled in from the letterhead; GSTIN is still blank.

## Added in v4 (Dec 2026, branch `letterhead-policies-travel`)
- **Uploaded letterhead** (Settings → Letterhead, HR and admin only; table `letterheads`, one row, RLS read=all signed in, write=`is_hr()`):
  - HR uploads a Word .docx (a PDF also works). `src/lib/docxLetterhead.js` reads its header/footer (logo, text, tables, shapes, lines, page number) into drawing steps; `src/lib/letterheadDraw.js` draws them with pdf-lib in the app and in Node.
  - `companyHead(settings)` carries the template, so every PDF that uses `letterhead()` (payslips, HR letters, attendance and leave reports) prints on it. `contentBottom(page)` keeps text above its footer.
  - HR can move where the text starts and stops (sliders, saved as `template.adjust` in points).
  - Emails: on upload the browser cuts pictures of the letterhead's top and bottom (`template.email`). `src/lib/emailLetterhead.js` puts them in emails as inline images; used by `scripts/mailer.mjs` (all queued emails) and `scripts/payslips.mjs`.
  - The template is loaded after the app opens (`App.jsx` → `settings.letterhead`), so phones don't download it before showing the app. The original file is kept in storage `company-docs/letterhead/`.
- **Travel expense** per employee per month: `salary_adjustments.travel_expense`, a Payroll column; added to earnings and net pay in full (not cut for days off). On payslips, the Excel export and the slip email.
- **In-app document viewer** (`src/components/DocViewer.jsx`): PDFs drawn page by page with pdf.js (legacy build, for older Android), Word via `src/lib/docxHtml.js`, Excel via SheetJS, pictures. Used by Policies, Payslips, Payroll preview, HR letters and the letterhead preview. Download and Share go through `src/components/download.js`.
- **Android app later:** keep business rules in `src/lib/` and the database, and file saving/sharing in `download.js`. The plan is to wrap this same web app with Capacitor, so a change to the code changes the website and the Android app together. See README → "Android app".

## Email via Resend (Dec 2026)
- `scripts/mail-transport.mjs` is used by `payslips.mjs` and `mailer.mjs`. With the `RESEND_API_KEY` secret it sends through Resend (official `resend` SDK, idempotency keys `payslip-<employee>-<month>` and `outbox-<id>`, retries on 429/5xx, letterhead images inline). Otherwise it falls back to Microsoft 365 SMTP.
- Plan: domain `mail.perpetualinv.com` (DNS at Wix), sender `Perpetual Capital HRMS <hr@mail.perpetualinv.com>` (GitHub variable `MAIL_FROM` = `hr@mail.perpetualinv.com`). The app gets a sending-only key restricted to that domain. Supabase Auth emails (sign-up, reset) should use Resend SMTP: host `smtp.resend.com`, port 465, user `resend`.
- Setup guide followed: https://resend.com/setup.md

## Still to do (owner actions)
1. Supabase → Authentication → URL Configuration: Site URL and Redirect URL = `https://adinathperpetual.github.io/hrms/`. It is still the default `localhost:3000`, so emailed links go to localhost.
2. Supabase → Authentication → Emails → Reset Password: paste `supabase/email-templates/reset-password.html` (subject "Reset your Perpetual Capital HRMS password").
3. Add the GitHub secrets for the payslip job and the mailer (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SMTP_USER`, `SMTP_PASS`). Enable Authenticated SMTP for the sending mailbox in Microsoft 365. Test with a dry run.
4. In this repository: Settings → Pages → Source = GitHub Actions; add the secrets above.
5. In the app: add office locations, holidays, company address and HR email; correct PC001's details; add employees (Employees → Import).

## How to work on it
```bash
npm install
npm run dev            # uses .env (live). For demo mode, blank the NEXT_PUBLIC_* values in .env.local
npm run build
npm run test:calc      # pay, leave and late worked examples
npm run test:sql       # schema + RLS on local Postgres (run as the postgres user)
DRY_RUN=true npm run payslips   # demo-data payslip PDFs into payslips-out/
node scripts/ui-check.mjs out   # Playwright click-through; needs a demo build served on BASE_URL
```
Conventions:
- Plain, helpful error messages: say what went wrong and how to fix it.
- 44 px touch targets; 16 px inputs.
- No purple gradients and no all-caps eyebrow labels.
- The product name "Perpetual Capital HRMS" is the default brand. HR can rename it in Settings → Branding.
- Role label in the UI is "HR" (the database value is `hr`).

## Several companies (live since 11 Dec 2026)
- Migration `supabase/migrations/2026-12-11_multi_company.sql`, undo in `..._UNDO.sql`. Applied to the live database on 11 Dec 2026; backup of live before it is in database schema `backup_20261211`.
- `companies` table (name, code, plan, status active/paused, max_employees, `features` jsonb; a missing feature key counts as on). Perpetual Capital is the default company (`is_default`), code `perpetual`; every existing row is stamped with it.
- Every table has `company_id`. Each table has a RESTRICTIVE `<table>_same_company` rule, so nobody sees or changes another company's rows. A paused company's staff see nothing.
- Settings, letterheads and holidays are one per company (keys include `company_id`). Storage files sit under a `<company id>/` folder.
- `platform_admins(email)` lists the HRMS owner(s). They see Companies (`#/owner`) and can create a company with its first admin, change its package, switch features, set a staff limit and pause it (`create_company`, `update_company`, `list_companies`).
- `my_access()` gives the app the company, its features and whether the login is an owner. `src/lib/features.js` hides pages, menus and buttons for switched-off features.
- Sign-in link per company: the app URL with `?c=<code>`, which shows that company's name and logo on the sign-in page (`public_branding(p_code)`).
- Server tools (SQL editor, tests, scripts with the server key) write to the default company. Scripts take `COMPANY=<code>` to run one company; without it, payslips run for every active company with payroll on.
- One email can belong to one company only.

## Packages and prices (branch `packages-domain`, not live yet)
- Migration `supabase/migrations/2026-12-11_packages.sql`, undo in `..._packages_UNDO.sql`. Tested locally and on hrms-development; not applied to live.
- `packages` table: name, description, price, currency, pricing (`flat` or `per_employee`), billing (`monthly` or `yearly`), staff limit, `features` (a tick per feature), active (on sale or hidden), sort order. Only the owner can read or change it (through functions).
- Every company has `package_id`. Its features = `feature_list()` defaults, then the package's ticks, then the company's own one-off switches (`companies.features` now holds only those). Worked out by `company_features(id)`. Staff limit = the company's own limit, else the package's (`company_staff_limit(id)`).
- Owner functions: `list_packages`, `save_package`, `delete_package` (refused while a company uses it); `create_company` and `update_company` take `p_package_id`; `update_company`'s `p_features` REPLACES the one-off switches (`{}` = follow the package). `list_companies` adds package, overrides, effective limit and the price this period.
- App: owner screen (`#/owner`) has Companies and Packages tabs (`src/pages/owner/Companies.jsx`, `Packages.jsx`).
- Adding a new feature later: add its key to `feature_list()` in the database (default `false` so no package gets it by surprise) and to `FEATURES` in `src/lib/features.js`; hide its page/button with `hasFeature`. It then shows as a tick on every package and a switch on every company; tick it in the packages that should include it.

## Attendance rules, KYC, audit log, billing, sign-in by email (12 Dec 2026, branch `attendance-saas`)
- Migrations `2026-12-12_attendance_rules`, `_kyc_audit`, `_billing`, `_tenant_login` (each with an `_UNDO`). Applied to hrms-development and to live on 12 Dec 2026 (Nikhil: "Put it live"). Live backup from just before: schema `backup_20261212`. Undo: the four `_UNDO` files in reverse order (tenant_login, billing, kyc_audit, attendance_rules), then revert commit 2f7f367 on main.
- Work mode on each punch (office / wfh / client_visit). Office punches: GPS circle, plus a soft `ip_mismatch` flag when `settings.allowed_office_ips` is set. WFH and client visits skip the office checks, need a note, and wait for a decision.
- `settings.saturday_rule` (empty = old short-Saturday behaviour). Hours: below half-day = Absent, below full day = Half day, else Present.
- One request table `attendance_regularizations`; HR or the person's manager decides Present / Half day / Absent, which overrides the day.
- Manager = role `manager`; direct reports via `employees.reports_to`. Managers get `my_team()` and the My team page, never salary or KYC.
- `audit_logs` (attendance, request, leave, salary and billing decisions). Billing: `companies.subscription_status`, trial 14 days for new companies, `saas_invoices` with GST, owner actions Extend trial / Mark paid; expired companies are read-only.
- Selfie capture, company-link sign-up and self-serve trial sign-up were dropped on Nikhil's word (11 Dec 2026).


## 16 Dec 2026 — Android app, alerts, compliance
- Android app (Capacitor 7, `android/`): package `com.perpetualinv.com` (matches the Firebase app), name "Perpetual Capital Advisors Pvt Ltd". It opens the live site (`server.url`), so data and web changes are shared with no app update. User agent ends with `PerpetualHRMSApp`; the site removes its service worker inside the app (needed for the native bridge).
- Build: `.github/workflows/android.yml` (Groovy Gradle) → release "android" and https://adinathperpetual.github.io/hrms/app/Perpetual-Capital-HRMS.apk. Icons from the uploaded logo (∞ mark for launcher/notification, full logo on splash). The app is blocked while Developer options / USB debugging are on. Debug-signed until a signing key is added (secrets ANDROID_KEYSTORE_*): uninstall before installing a new build.
- Alerts in the app: Firebase (project "Pereptual-Hrms"). GitHub secret GOOGLE_SERVICES_JSON, Supabase Edge Function secret FCM_SERVICE_ACCOUNT. Devices in push_subscriptions with kind 'fcm'. Test alert confirmed working 16 Dec.
- Compliance page (HR → Compliance), checklist in src/lib/compliance.js (Labour Codes from 21 Nov 2025). PF and ESIC switched OFF for Perpetual (turn on in Compliance when registered); payroll has no PF/ESIC deductions yet.
- Forgot-to-punch-out request for today; letterhead PDF/picture placed exactly; Settings and Documents split into sections.
