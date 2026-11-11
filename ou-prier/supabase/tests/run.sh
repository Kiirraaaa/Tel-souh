#!/usr/bin/env bash
# Tests the database migration on a throwaway PostgreSQL server (no Supabase, no Docker):
# starts a temporary server, recreates the few things Supabase provides, applies the
# migration, runs the security tests, applies the migration a second time (it must be safe
# to re-run), and prints a summary. Exits with a non-zero status if anything fails.
#
#   ./supabase/tests/run.sh
#
# Needs the PostgreSQL server binaries (initdb, pg_ctl, psql), version 15 or later.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=db.sh
source "$here/db.sh"

port="${PGTEST_PORT:-54391}"
work="$(db_start "$port")"
trap 'db_stop "$work"' EXIT
migration_copy="$work/$(basename "$(db_migration)")"

sql() {
  db_psql "$work" "$port" -v ON_ERROR_STOP=1 "$@"
}

echo "PostgreSQL $(sql -At -c 'show server_version')"
sql -f "$work/00_supabase_stub.sql"
sql -f "$migration_copy"
echo "migration applied"
sql -f "$work/01_security.sql" >/dev/null
sql -f "$migration_copy"
echo "migration applied a second time"

# After the second run the protection must still be in place and the data intact.
sql >/dev/null <<'SQL'
select test.ok((select count(*) from public.places) > 70, 're-running the migration keeps the data');
begin;
select test.as_anon();
select test.throws('select * from public.places', '42501', 're-running the migration keeps tables private');
select test.throws($$select public.create_place('Lieu test', 'shop', 45.5, -73.57)$$, '42501', 're-running the migration keeps writes for signed-in users only');
select test.ok((select count(*) from public.places_in_bounds(-90, -180, 90, 180)) > 0, 're-running the migration keeps reading open');
commit;
SQL

failed="$(sql -At -c "select count(*) from test.results where not ok")"
total="$(sql -At -c "select count(*) from test.results")"
if [ "$failed" != "0" ]; then
  echo
  sql -At -F ' — ' -c "select 'FAIL', name, coalesce(detail, '') from test.results where not ok order by id"
fi
echo
echo "$((total - failed))/$total checks passed"
[ "$failed" = "0" ]
