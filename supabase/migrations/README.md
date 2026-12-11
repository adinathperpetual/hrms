# Database changes, in order

A **new installation** runs these in the Supabase SQL Editor, one after the other, each in a new query:

1. `supabase/schema.sql` (the base: tables, rules, functions, storage folders)
2. `2026-12-11_security_fixes.sql` (safer access rules)
3. `2026-12-11_roles.sql` (admin and manager roles)
4. `2026-12-11_multi_company.sql` (several companies, each kept apart)
5. `2026-12-11_packages.sql` (packages and prices)
6. `2026-12-11_product_name.sql` (the SaaS product's own name and logo, set by the owner)

Then add the first user with role `admin` and the HRMS owner (see the setup guide).

Each `..._UNDO.sql` file reverses its change. Use it only if something goes wrong straight after
applying that change, and take a backup first.

Tested from an empty database in this order on 11 Dec 2026: `supabase/tests/10_tests.sql` and
`supabase/tests/20_packages.sql` and `30_product_name.sql` all pass.
