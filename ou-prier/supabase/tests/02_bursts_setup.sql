-- Prepares the simultaneous-request checks run by run.sh with pgbench (see burst_*.pgbench).
\set ON_ERROR_STOP on
\set QUIET on

insert into auth.users (id, is_anonymous) values
  ('00000000-0000-0000-0000-0000000000b1', true),
  ('00000000-0000-0000-0000-0000000000b2', true),
  ('00000000-0000-0000-0000-0000000000b3', true);

-- Thirty different people, for the "same place at the same instant" burst.
create table test.burst_users (n integer primary key, id uuid not null);
insert into test.burst_users select n, gen_random_uuid() from generate_series(0, 29) n;
insert into auth.users (id, is_anonymous) select id, true from test.burst_users;

-- Places to report (thirty) and to ask the withdrawal of (ten), listed by nobody in particular.
create table test.targets (kind text not null, n integer not null, id uuid not null, primary key (kind, n));
insert into test.targets select 'report', n, gen_random_uuid() from generate_series(0, 29) n;
insert into test.targets select 'removal', n, gen_random_uuid() from generate_series(0, 9) n;
insert into public.places (id, name, category, lat, lng)
  select id, 'Cible ' || kind || ' ' || n, 'other', -50 + n * 0.01, case kind when 'report' then 60 else 61 end
  from test.targets;

grant select on test.burst_users, test.targets to public;
