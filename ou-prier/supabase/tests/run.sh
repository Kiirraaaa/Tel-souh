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
migration="$(ls "$here"/../migrations/*.sql | sort | tail -n 1)"

bindir="${PGBIN:-}"
if [ -z "$bindir" ]; then
  if command -v pg_config >/dev/null 2>&1; then bindir="$(pg_config --bindir)"; fi
  if [ ! -x "$bindir/initdb" ]; then
    bindir="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
  fi
fi
if [ ! -x "$bindir/initdb" ]; then
  echo "PostgreSQL server binaries not found. Set PGBIN to the directory containing initdb." >&2
  exit 2
fi

work="$(mktemp -d)"
port="${PGTEST_PORT:-54391}"

# PostgreSQL refuses to run as root: use the "postgres" system user in that case.
if [ "$(id -u)" = "0" ]; then
  chown postgres "$work"
  cp "$here"/*.sql "$migration" "$work"/
  chown postgres "$work"/*.sql
  as_pg() { runuser -u postgres -- "$@"; }
else
  cp "$here"/*.sql "$migration" "$work"/
  as_pg() { "$@"; }
fi
migration_copy="$work/$(basename "$migration")"

cleanup() {
  as_pg "$bindir/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

as_pg "$bindir/initdb" -D "$work/data" -U postgres -A trust >/dev/null
as_pg "$bindir/pg_ctl" -D "$work/data" -o "-p $port -c listen_addresses='' -k $work" -w -l "$work/server.log" start >/dev/null
sql() {
  as_pg env PGOPTIONS='-c client_min_messages=warning' "$bindir/psql" -h "$work" -p "$port" -U postgres \
    -d postgres -v ON_ERROR_STOP=1 -q "$@"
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
