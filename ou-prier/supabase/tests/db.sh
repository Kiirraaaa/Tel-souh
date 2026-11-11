#!/usr/bin/env bash
# A throwaway PostgreSQL server for tests (no Supabase, no Docker).
#
# Used by run.sh (the SQL security tests) and by e2e/community.e2e.mjs (the app driven in a
# browser against the real database functions). Can be sourced for its functions, or run:
#
#   ./supabase/tests/db.sh start            starts a server with the migration applied and
#                                            prints "WORK=<dir>" and "PORT=<port>"
#   ./supabase/tests/db.sh psql <dir> <port> [psql arguments...]
#   ./supabase/tests/db.sh stop <dir>       stops the server and deletes its files
#
# Needs the PostgreSQL server binaries (initdb, pg_ctl, psql), version 15 or later.

db_here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

db_bindir() {
  local bindir="${PGBIN:-}"
  if [ -z "$bindir" ]; then
    if command -v pg_config >/dev/null 2>&1; then bindir="$(pg_config --bindir)"; fi
    if [ ! -x "$bindir/initdb" ]; then
      bindir="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
    fi
  fi
  if [ ! -x "$bindir/initdb" ]; then
    echo "PostgreSQL server binaries not found. Set PGBIN to the directory containing initdb." >&2
    return 2
  fi
  echo "$bindir"
}

db_migration() {
  ls "$db_here"/../migrations/*.sql | sort | tail -n 1
}

# PostgreSQL refuses to run as root: use the "postgres" system user in that case.
db_as_pg() {
  if [ "$(id -u)" = "0" ]; then runuser -u postgres -- "$@"; else "$@"; fi
}

# db_start <port>: creates a server in a new temporary directory and prints that directory.
# The test SQL files and the migration are copied into it (readable by the server's user).
db_start() {
  local port="$1" bindir work
  bindir="$(db_bindir)" || return 2
  work="$(mktemp -d)"
  cp "$db_here"/*.sql "$db_here"/*.pgbench "$(db_migration)" "$work"/
  if [ "$(id -u)" = "0" ]; then chown -R postgres "$work"; fi
  # UTF-8 like Supabase, so that text lengths count characters. No language settings on top
  # ("--no-locale"): the migration must not rely on them, and this is the strictest case.
  db_as_pg "$bindir/initdb" -D "$work/data" -U postgres -A trust --encoding=UTF8 --no-locale >/dev/null
  db_as_pg "$bindir/pg_ctl" -D "$work/data" -o "-p $port -c listen_addresses='' -k $work" -w \
    -l "$work/server.log" start >/dev/null
  echo "$work"
}

db_stop() {
  local work="$1" bindir
  bindir="$(db_bindir)" || return 2
  db_as_pg "$bindir/pg_ctl" -D "$work/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$work"
}

# db_psql <dir> <port> [psql arguments...]: psql as the superuser, quiet, over the local socket.
db_psql() {
  local work="$1" port="$2" bindir
  shift 2
  bindir="$(db_bindir)" || return 2
  db_as_pg env PGOPTIONS='-c client_min_messages=warning' "$bindir/psql" -X -h "$work" -p "$port" \
    -U postgres -d postgres -q "$@"
}

# db_burst <dir> <port> <clients> <script>: <clients> connections each run the script once, all
# at the same time. Scripts are expected to fail for some of them (that is what is tested).
db_burst() {
  local work="$1" port="$2" clients="$3" script="$4" bindir
  bindir="$(db_bindir)" || return 2
  db_as_pg "$bindir/pgbench" -h "$work" -p "$port" -U postgres -n -c "$clients" -j 4 -t 1 \
    -f "$work/$script" postgres >/dev/null 2>&1 || true
}

# Run directly (not sourced): the small command line described at the top.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  case "${1:-}" in
    start)
      port="${PGTEST_PORT:-54392}"
      work="$(db_start "$port")"
      db_psql "$work" "$port" -v ON_ERROR_STOP=1 -f "$work/00_supabase_stub.sql"
      db_psql "$work" "$port" -v ON_ERROR_STOP=1 -f "$work/$(basename "$(db_migration)")"
      echo "WORK=$work"
      echo "PORT=$port"
      ;;
    psql)
      shift
      db_psql "$@"
      ;;
    stop)
      db_stop "$2"
      ;;
    *)
      sed -n '2,13p' "$0" >&2
      exit 2
      ;;
  esac
fi
