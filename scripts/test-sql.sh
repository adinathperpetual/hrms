#!/usr/bin/env bash
# SQL tests on a throw-away local Postgres database (needs psql/createdb).
#   1. a small stand-in for Supabase (auth and storage)
#   2. supabase/schema.sql, twice (it must be safe to re-run), then the base behaviour tests
#   3. every change in supabase/migrations, in the order listed in its README
#   4. the tests for those changes (packages, product name, attendance rules, sign-up)
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${TEST_DB:-hrms_schema_test}
export PGOPTIONS="-c client_min_messages=warning"
PSQL="psql -X -q -t -v ON_ERROR_STOP=1"
dropdb --if-exists "$DB" 2>/dev/null || true
createdb "$DB"
$PSQL -d "$DB" -f supabase/tests/00_supabase_stub.sql
$PSQL -d "$DB" -f supabase/schema.sql
echo "schema applied once"
$PSQL -d "$DB" -f supabase/schema.sql
echo "schema applied twice (re-run safe)"
$PSQL -d "$DB" -f supabase/tests/10_tests.sql
# The changes made since the base schema, oldest first (same list as supabase/migrations/README.md).
for m in security_fixes roles multi_company packages product_name attendance_rules kyc_audit billing tenant_login signoff_own_login alerts_request_log web_push forgot_punch_out compliance app_push settings_admin hidden_staff hidden_privacy fix_skip_hidden_log kyc_encryption pan_masking hidden_guard hr_edit_guard pan_lookup_limit kyc_masking security_tidy sql_support; do
  f="supabase/migrations/"*"_${m}.sql"
  f=$(ls $f)
  # pg_cron (scheduled jobs) only exists on Supabase, so its lines are skipped here.
  grep -v -E 'pg_cron|cron\.' "$f" | $PSQL -d "$DB" -f -
  echo "applied $(basename "$f")"
done
for t in supabase/tests/[2-9]*.sql; do
  $PSQL -d "$DB" -f "$t"
  echo "passed $(basename "$t")"
done
dropdb "$DB"
echo "All SQL tests passed."
