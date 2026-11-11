-- Proves the security model of the migration on a real PostgreSQL, playing each kind of caller:
-- a visitor who is not signed in ("anon"), several signed-in users, the administrator, and the
-- role Supabase uses when it deletes an account. Run by ./run.sh — not part of the migration.

\set ON_ERROR_STOP on
\set QUIET on

create schema test;
create table test.results (id serial primary key, name text not null, ok boolean not null, detail text);
grant usage on schema test to public;
grant all on test.results to public;
grant all on sequence test.results_id_seq to public;

create function test.ok(p_ok boolean, p_name text, p_detail text default null) returns void
language sql as $$ insert into test.results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail) $$;

-- Runs a statement that must fail with the given SQLSTATE.
create function test.throws(p_sql text, p_state text, p_name text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    perform test.ok(sqlstate = p_state, p_name, 'got ' || sqlstate || ': ' || sqlerrm);
    return;
  end;
  perform test.ok(false, p_name, 'no error was raised');
end
$$;

create function test.as_user(p_uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
end
$$;
create function test.as_anon() returns void language plpgsql as $$
begin
  perform set_config('role', 'anon', true);
  perform set_config('request.jwt.claims', '', true);
end
$$;
create function test.as_admin() returns void language plpgsql as $$
begin
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
end
$$;

-- Callers. A, B, C, D, Q and F, G, H are anonymous sign-ins; E has a regular account.
insert into auth.users (id, is_anonymous) values
  ('00000000-0000-0000-0000-00000000000a', true),
  ('00000000-0000-0000-0000-00000000000b', true),
  ('00000000-0000-0000-0000-00000000000c', true),
  ('00000000-0000-0000-0000-00000000000d', true),
  ('00000000-0000-0000-0000-000000000011', true),
  ('00000000-0000-0000-0000-00000000000f', true),
  ('00000000-0000-0000-0000-000000000010', true),
  ('00000000-0000-0000-0000-000000000012', true),
  ('00000000-0000-0000-0000-00000000000e', false);
\set A '''00000000-0000-0000-0000-00000000000a'''
\set B '''00000000-0000-0000-0000-00000000000b'''
\set C '''00000000-0000-0000-0000-00000000000c'''
\set D '''00000000-0000-0000-0000-00000000000d'''
\set E '''00000000-0000-0000-0000-00000000000e'''
\set Q '''00000000-0000-0000-0000-000000000011'''
\set F '''00000000-0000-0000-0000-00000000000f'''
\set G '''00000000-0000-0000-0000-000000000010'''
\set H '''00000000-0000-0000-0000-000000000012'''

create table test.ids (key text primary key, id uuid not null);
grant all on test.ids to public;

-- ---------------------------------------------------------------------------------------------
-- 1. A visitor can read through the API only, and write nothing
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_anon();
select test.throws('select * from public.places', '42501', 'anon cannot read the places table');
select test.throws('select * from public.place_confirmations', '42501', 'anon cannot read confirmations');
select test.throws('select * from public.place_reports', '42501', 'anon cannot read reports');
select test.throws($$insert into public.places (name, category, lat, lng) values ('x x', 'shop', 1, 1)$$, '42501', 'anon cannot insert into places');
select test.throws($$select public.create_place('Lieu test', 'shop', 45.5, -73.57)$$, '42501', 'anon cannot call create_place');
select test.throws($$select public.set_confirmation(gen_random_uuid(), true)$$, '42501', 'anon cannot call set_confirmation');
select test.throws($$select public.report_place(gen_random_uuid(), 'spam')$$, '42501', 'anon cannot call report_place');
select test.throws('select public.my_places()', '42501', 'anon cannot call my_places');
select test.throws('select public.delete_my_data()', '42501', 'anon cannot call delete_my_data');
select test.throws('select private.refresh_place(gen_random_uuid())', '42501', 'anon cannot call internal functions');
select test.ok((select count(*) from public.places_in_bounds(-90, -180, 90, 180)) = 0, 'anon can list places (empty at first)');
commit;

-- ---------------------------------------------------------------------------------------------
-- 2. A signed-in user creates a place; input is cleaned; the author is never exposed
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:A);
select test.throws('select * from public.places', '42501', 'a signed-in user cannot read the table directly either');
select test.throws($$update public.places set confirmations = 99$$, '42501', 'a signed-in user cannot write the table directly');
create temp table made on commit drop as
  select public.create_place('  Librairie   du Savoir ', 'shop', 45.5, -73.57, ' 12 rue Exemple ',
                             E'  Demander à la caisse.\nAu fond.  ', '   ', array['wudu', 'ask_staff', 'wudu'], true) as j;
insert into test.ids select 'p1', (j ->> 'id')::uuid from made;
select test.ok(j ->> 'name' = 'Librairie du Savoir', 'name is trimmed and collapsed', j ->> 'name') from made;
select test.ok(j ->> 'address' = '12 rue Exemple', 'address is trimmed') from made;
select test.ok(j ->> 'notes' = E'Demander à la caisse.\nAu fond.', 'notes keep line breaks, lose outer spaces', j ->> 'notes') from made;
select test.ok(j -> 'hours' = 'null'::jsonb, 'blank text becomes null') from made;
select test.ok(j -> 'amenities' = '["ask_staff", "wudu"]'::jsonb, 'amenities are de-duplicated', j ->> 'amenities') from made;
select test.ok((j ->> 'mine')::boolean and (j ->> 'owner_consent')::boolean, 'the author sees the place as theirs') from made;
select test.ok(not (j ? 'created_by') and j::text not like '%00000000-0000-0000-0000-00000000000a%', 'the author id is not in the answer') from made;
select test.ok((j ->> 'confirmations')::int = 0 and not (j ->> 'hidden')::boolean, 'a new place starts listed with no confirmation') from made;
commit;

begin;
select test.as_anon();
select test.ok((select count(*) from public.places_in_bounds(45, -74, 46, -73)) = 1, 'a visitor sees the new place in its area');
select test.ok((select count(*) from public.places_in_bounds(48, 2, 49, 3)) = 0, 'and not in another area');
select test.ok(not (public.place_by_id((select id from test.ids where key = 'p1')) ->> 'mine')::boolean, 'a visitor does not see it as theirs');
select test.ok(public.place_by_id((select id from test.ids where key = 'p1'))::text not like '%00000000-0000-0000-0000-00000000000a%', 'a visitor cannot learn who the author is');
select test.ok(public.place_by_id(gen_random_uuid()) is null, 'an unknown id gives null');
commit;

-- ---------------------------------------------------------------------------------------------
-- 3. Only the author edits or deletes; bad input is rejected by the constraints
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:B);
select test.throws(format($$select public.update_place(%L, 'Piraté', 'shop', 45.5, -73.57)$$, (select id from test.ids where key = 'p1')), 'OP403', 'another user cannot edit the place');
select test.throws(format($$select public.delete_place(%L)$$, (select id from test.ids where key = 'p1')), 'OP403', 'another user cannot delete the place');
select test.throws($$select public.update_place(gen_random_uuid(), 'Rien', 'shop', 45.5, -73.57)$$, 'OP404', 'editing an unknown place says so');
select test.throws($$select public.delete_place(gen_random_uuid())$$, 'OP404', 'deleting an unknown place says so');
commit;

begin;
select test.as_user(:A);
select test.ok(public.update_place((select id from test.ids where key = 'p1'), 'Librairie du Savoir (étage)', 'shop', 45.5001, -73.57, null, 'Monter.', null, '{}', false) ->> 'name' = 'Librairie du Savoir (étage)', 'the author can edit');
select test.throws($$select public.create_place('Lieu', 'castle', 45.6, -73.6)$$, '23514', 'unknown category is rejected');
select test.throws($$select public.create_place('Lieu', 'shop', 45.6, -73.6, null, null, null, array['jacuzzi'])$$, '23514', 'unknown amenity is rejected');
select test.throws($$select public.create_place('L', 'shop', 45.6, -73.6)$$, '23514', 'too short a name is rejected');
select test.throws(format($$select public.create_place(%L, 'shop', 45.6, -73.6)$$, repeat('x', 81)), '23514', 'too long a name is rejected');
select test.throws($$select public.create_place('Lieu', 'shop', 91, -73.6)$$, '23514', 'latitude out of range is rejected');
select test.throws($$select public.create_place('Lieu', 'shop', 45.6, 181)$$, '23514', 'longitude out of range is rejected');
select test.throws($$select public.create_place('Lieu', 'shop', 0, 0)$$, '23514', 'the 0,0 point is rejected');
select test.throws(format($$select public.create_place('Lieu', 'shop', 45.6, -73.6, null, %L)$$, repeat('n', 501)), '23514', 'too long notes are rejected');
select test.throws($$select public.create_place(null, 'shop', 45.6, -73.6)$$, '23502', 'a missing name is rejected');
select test.ok(public.create_place($$Robert'); drop table public.places;--$$, 'shop', 45.7, -73.7) ->> 'name' = $$Robert'); drop table public.places;--$$, 'hostile text is stored as plain text');
commit;

-- ---------------------------------------------------------------------------------------------
-- 4. Confirmations: one per person, never by the author, counters always right
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:A);
select test.throws(format($$select public.set_confirmation(%L, true)$$, (select id from test.ids where key = 'p1')), 'OP403', 'the author cannot confirm their own place');
select test.throws($$select public.set_confirmation(gen_random_uuid(), true)$$, 'OP404', 'confirming an unknown place says so');
commit;

begin;
select test.as_user(:B);
create temp table c1 on commit drop as select public.set_confirmation((select id from test.ids where key = 'p1'), true) as j;
select test.ok((j ->> 'confirmations')::int = 1 and (j ->> 'confirmed_by_me')::boolean and j ->> 'last_confirmed_at' is not null, 'a confirmation is counted and dated') from c1;
select test.ok((public.set_confirmation((select id from test.ids where key = 'p1'), true) ->> 'confirmations')::int = 1, 'confirming twice counts once');
commit;

begin;
select test.as_user(:C);
select test.ok((public.set_confirmation((select id from test.ids where key = 'p1'), true) ->> 'confirmations')::int = 2, 'a second person adds one');
select test.throws('select * from public.place_confirmations', '42501', 'nobody can list who confirmed what');
commit;

begin;
select test.as_user(:B);
create temp table c2 on commit drop as select public.set_confirmation((select id from test.ids where key = 'p1'), false) as j;
select test.ok((j ->> 'confirmations')::int = 1 and not (j ->> 'confirmed_by_me')::boolean, 'removing a confirmation updates the count') from c2;
select test.ok((public.set_confirmation((select id from test.ids where key = 'p1'), false) ->> 'confirmations')::int = 1, 'removing twice changes nothing');
commit;

begin;
select test.as_anon();
select test.ok(not (public.place_by_id((select id from test.ids where key = 'p1')) ->> 'confirmed_by_me')::boolean, 'a visitor has confirmed nothing');
commit;

-- ---------------------------------------------------------------------------------------------
-- 5. Reports: three people hide a place; the author still sees it; one report per person
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:A);
insert into test.ids select 'p2', (public.create_place('Café du Coin', 'restaurant', 45.52, -73.58) ->> 'id')::uuid;
insert into test.ids select 'p3', (public.create_place('Épicerie Baraka', 'shop', 45.53, -73.59) ->> 'id')::uuid;
select test.throws(format($$select public.report_place(%L, 'spam')$$, (select id from test.ids where key = 'p2')), 'OP403', 'the author cannot report their own place');
commit;

begin;
select test.as_user(:B);
select public.report_place((select id from test.ids where key = 'p2'), 'spam', '  vu hier  ');
select public.report_place((select id from test.ids where key = 'p2'), 'closed');
select test.ok((public.place_by_id((select id from test.ids where key = 'p2')) ->> 'reported_by_me')::boolean, 'the reporter sees their own report flag');
select test.throws($$select public.report_place(gen_random_uuid(), 'spam')$$, 'OP404', 'reporting an unknown place says so');
select test.throws(format($$select public.report_place(%L, 'because')$$, (select id from test.ids where key = 'p2')), '23514', 'unknown reason is rejected');
select test.throws('select * from public.place_reports', '42501', 'nobody can read reports through the API');
commit;

begin;
select test.as_user(:C);
select public.report_place((select id from test.ids where key = 'p2'), 'not_available');
select test.ok(public.place_by_id((select id from test.ids where key = 'p2')) is not null, 'two reports (one person reported twice) do not hide a place');
commit;

begin;
select test.as_user(:D);
select public.report_place((select id from test.ids where key = 'p2'), 'wrong_info');
select test.ok(public.place_by_id((select id from test.ids where key = 'p2')) is null, 'the third reporter no longer sees the place');
commit;

begin;
select test.as_anon();
select test.ok(public.place_by_id((select id from test.ids where key = 'p2')) is null, 'a hidden place is gone for visitors');
select test.ok(not exists (select 1 from public.places_in_bounds(45, -74, 46, -73) j where j ->> 'id' = (select id::text from test.ids where key = 'p2')), 'and from the map');
commit;

begin;
select test.as_user(:A);
select test.ok((public.place_by_id((select id from test.ids where key = 'p2')) ->> 'hidden')::boolean, 'the author still sees their hidden place, marked hidden');
select test.ok(exists (select 1 from public.my_places() j where j ->> 'id' = (select id::text from test.ids where key = 'p2') and (j ->> 'hidden')::boolean), 'and finds it in "my places"');
select test.ok((select count(*) from public.my_places()) = 4, 'my_places lists exactly the caller''s places');
commit;

begin;
select test.as_user(:B);
select test.throws(format($$select public.set_confirmation(%L, true)$$, (select id from test.ids where key = 'p2')), 'OP404', 'a hidden place cannot be confirmed');
select public.report_place((select id from test.ids where key = 'p3'), 'owner_refuses');
select test.ok(public.place_by_id((select id from test.ids where key = 'p3')) is null, 'a host asking to be delisted hides the place at once');
commit;

-- ---------------------------------------------------------------------------------------------
-- 6. The administrator has the last word
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_admin();
update public.places set moderation = 'approved' where id = (select id from test.ids where key = 'p2');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'p2')) = 'active', 'approving a place lists it again');
commit;

begin;
select test.as_user(:E);
select public.report_place((select id from test.ids where key = 'p2'), 'owner_refuses');
select test.ok(public.place_by_id((select id from test.ids where key = 'p2')) is not null, 'reports no longer hide an approved place');
commit;

begin;
select test.as_admin();
update public.places set moderation = 'removed' where id = (select id from test.ids where key = 'p1');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'p1')) = 'hidden', 'removing a place hides it whatever its confirmations');
update public.places set moderation = 'unreviewed' where id = (select id from test.ids where key = 'p1');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'p1')) = 'active', 'undoing the removal lists it again');
commit;

-- ---------------------------------------------------------------------------------------------
-- 7. Daily limits and duplicates
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:Q);
select public.create_place('Lieu numéro ' || n, 'other', 10 + n * 0.01, 10) from generate_series(1, 10) n;
select test.throws($$select public.create_place('Lieu de trop', 'other', 11, 11)$$, 'OP429', 'an eleventh place in a day is refused');
commit;

begin;
select test.as_user(:Q);
select public.delete_place((select (j ->> 'id')::uuid from public.my_places() j limit 1));
select test.throws($$select public.create_place('Lieu de remplacement', 'other', 11, 11)$$, 'OP429', 'deleting a place does not give the day''s allowance back');
commit;

begin;
select test.as_admin();
-- Places for Q to confirm and report, created for the purpose.
insert into public.places (id, name, category, lat, lng)
  select gen_random_uuid(), 'Rempli ' || n, 'other', -40 + n * 0.01, 100 from generate_series(1, 3) n;
insert into test.ids select 'r' || n, (select id from public.places where name = 'Rempli ' || n) from generate_series(1, 3) n;
commit;

begin;
select test.as_user(:Q);
select public.set_confirmation((select id from test.ids where key = 'r1'), true);
select public.set_confirmation((select id from test.ids where key = 'r1'), false);
select public.set_confirmation((select id from test.ids where key = 'r1'), true);
select public.set_confirmation((select id from test.ids where key = 'r1'), true);
select public.report_place((select id from test.ids where key = 'r2'), 'other');
select public.report_place((select id from test.ids where key = 'r2'), 'closed');
commit;

begin;
select test.as_admin();
create function test.used(p_uid uuid, p_kind text) returns integer language sql as $$
  select coalesce((select n from private.daily_usage
                   where user_id = p_uid and kind = p_kind and day = (now() at time zone 'utc')::date), 0)
$$;
select test.ok(test.used(:Q, 'place') = 10, 'new places are counted, and a refused one is not', test.used(:Q, 'place')::text);
select test.ok(test.used(:Q, 'confirmation') = 2, 'each confirmation set is counted; repeating or taking one back is not', test.used(:Q, 'confirmation')::text);
select test.ok(test.used(:Q, 'report') = 1, 'a report is counted once, however often its reason changes', test.used(:Q, 'report')::text);
-- Fast-forward: Q is one short of each limit today, and was at the limit yesterday.
update private.daily_usage set n = 59 where user_id = :Q and kind = 'confirmation';
update private.daily_usage set n = 19 where user_id = :Q and kind = 'report';
insert into private.daily_usage (user_id, day, kind, n) values
  (:Q, (now() at time zone 'utc')::date - 1, 'confirmation', 60),
  (:Q, (now() at time zone 'utc')::date - 1, 'report', 20);
commit;

begin;
select test.as_user(:Q);
select test.ok(public.set_confirmation((select id from test.ids where key = 'r3'), true) is not null, 'the sixtieth confirmation of the day passes (yesterday''s do not count)');
select public.set_confirmation((select id from test.ids where key = 'r3'), false);
select test.throws(format($$select public.set_confirmation(%L, true)$$, (select id from test.ids where key = 'r3')), 'OP429', 'a sixty-first confirmation in a day is refused');
select public.report_place((select id from test.ids where key = 'r1'), 'other');
select test.throws(format($$select public.report_place(%L, 'other')$$, (select id from test.ids where key = 'r3')), 'OP429', 'a twenty-first report in a day is refused');
select public.report_place((select id from test.ids where key = 'r1'), 'closed');
select test.ok((public.place_by_id((select id from test.ids where key = 'r1')) ->> 'reported_by_me')::boolean, 'changing a report already made is still possible at the limit');
commit;

begin;
select test.as_anon();
select test.throws('select * from private.daily_usage', '42501', 'nobody can read the usage counters through the API');
commit;

begin;
select test.as_user(:B);
select test.throws($$select public.create_place('  café DU coin ', 'restaurant', 45.5201, -73.5801)$$, 'OP409', 'the same name a few metres away is a duplicate');
select test.throws($$select public.create_place('CAFÉ  du-coin !', 'restaurant', 45.5201, -73.5801)$$, 'OP409', 'accents, capitals and punctuation do not make a different name');
select test.throws($$select public.create_place('Cafe du coin', 'restaurant', 45.5201, -73.5801)$$, 'OP409', 'a name typed without its accents is the same name');
select test.ok(public.create_place('Café du Coin', 'restaurant', 45.53, -73.58) is not null, 'the same name a kilometre away is fine');
insert into test.ids select 'pb', (public.create_place('Chez B', 'restaurant', 45.5202, -73.5802) ->> 'id')::uuid;
select test.throws(format($$select public.update_place(%L, 'Café du Coin', 'restaurant', 45.5202, -73.5802)$$, (select id from test.ids where key = 'pb')), 'OP409', 'renaming into a duplicate is refused');
select test.ok(public.update_place((select id from test.ids where key = 'pb'), 'Chez B', 'restaurant', 45.5202, -73.5802, null, 'Nouveau.') ->> 'notes' = 'Nouveau.', 'a place is not a duplicate of itself');
commit;

-- Names in other scripts are compared as they are: never confused with one another.
begin;
select test.as_user(:C);
select test.ok(public.create_place('مسجد النور', 'mosque', 45.5201, -73.5801) is not null, 'a name in Arabic is accepted next to a French one');
select test.ok(public.create_place('مسجد الهدى', 'mosque', 45.5201, -73.5801) is not null, 'two different Arabic names at the same spot are two places');
select test.throws($$select public.create_place(' مسجد  النور ', 'mosque', 45.5201, -73.5801)$$, 'OP409', 'the same Arabic name at the same spot is a duplicate');
commit;

begin;
select test.as_admin();
select test.ok(private.name_key('  ÉPICERIE-du  COIN!! ') = 'epicerie du coin', 'names are compared without case, accents, punctuation or extra spaces', private.name_key('  ÉPICERIE-du  COIN!! '));
select test.ok(private.name_key('مسجد النور') = 'مسجد النور', 'names in other scripts are kept as they are', private.name_key('مسجد النور'));
select test.ok(char_length('Épicerie') = 8 and (select char_length(name) from public.places where name = 'مسجد النور') = 10, 'text lengths count characters, as on Supabase (UTF-8 database)');
commit;

-- ---------------------------------------------------------------------------------------------
-- 8. Map queries: limits and the antimeridian
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:D);
select public.create_place('Fidji Est', 'other', -17.7, 179.95);
select public.create_place('Fidji Ouest', 'other', -17.7, -179.95);
select test.ok((select count(*) from public.places_in_bounds(-18, 179.9, -17, -179.9)) = 2, 'a box across the antimeridian finds both sides');
select test.ok((select count(*) from public.places_in_bounds(-18, 179.9, -17, 180)) = 1, 'a normal box finds one side');
select test.ok((select count(*) from public.places_in_bounds(-90, -180, 90, 180, 1)) = 1, 'the limit is applied');
select test.ok((select count(*) from public.places_in_bounds(-90, -180, 90, 180, -5)) = 0, 'a negative limit returns nothing');
select test.ok((select count(*) from public.places_in_bounds(-90, -180, 90, 180, 100000)) <= 500, 'the limit is capped');
commit;

-- ---------------------------------------------------------------------------------------------
-- 9. Erasing one's data, and Supabase deleting an account
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:C);
select public.set_confirmation((select id from test.ids where key = 'pb'), true);
commit;

-- A place hidden by three ordinary reports, one of them B's.
begin;
select test.as_user(:A);
insert into test.ids select 'p5', (public.create_place('Lieu aux trois signalements', 'other', 45.9, -73.9) ->> 'id')::uuid;
commit;
begin; select test.as_user(:B); select public.report_place((select id from test.ids where key = 'p5'), 'spam'); commit;
begin; select test.as_user(:C); select public.report_place((select id from test.ids where key = 'p5'), 'spam'); commit;
begin; select test.as_user(:D); select public.report_place((select id from test.ids where key = 'p5'), 'spam'); commit;

begin;
select test.as_user(:B);
select public.delete_my_data();
commit;

begin;
select test.as_admin();
select test.ok(not exists (select 1 from public.place_confirmations where user_id = :B)
           and not exists (select 1 from public.place_reports where user_id = :B), 'erasing removes my confirmations and reports');
select test.ok((select created_by is null and status = 'active' from public.places where id = (select id from test.ids where key = 'pb')), 'my places stay listed, unlinked from me');
select test.ok(not exists (select 1 from auth.users where id = :B), 'my anonymous account is deleted');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'p5')) = 'active', 'a place hidden by three reports is listed again when one of them is erased with its author''s data');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'p3')) = 'hidden', 'a place withdrawn at its host''s request stays withdrawn after the host erased their data');
select test.ok(not exists (select 1 from private.daily_usage where user_id = :B), 'my usage counters go with my account');
select test.ok((select confirmations from public.places where id = (select id from test.ids where key = 'pb')) = 1, 'other people''s confirmations are kept');
commit;

begin;
select test.as_user(:E);
select public.delete_my_data();
commit;
begin;
select test.as_admin();
select test.ok(exists (select 1 from auth.users where id = :E), 'a regular (non-anonymous) account is not deleted by the app');
select test.ok(not exists (select 1 from public.place_reports where user_id = :E), 'but its reports are erased');
commit;

-- A regular account survives "erase my data": so must its count for the day, or erasing
-- would be a way to start the daily allowance again.
begin;
select test.as_admin();
insert into private.daily_usage (user_id, day, kind, n) values (:E, (now() at time zone 'utc')::date, 'place', 10)
  on conflict (user_id, day, kind) do update set n = 10;
commit;
begin;
select test.as_user(:E);
select public.delete_my_data();
select test.throws($$select public.create_place('Après effacement', 'other', 12, 12)$$, 'OP429', 'erasing one''s data does not reset the daily allowance of an account that is kept');
commit;

begin;
select set_config('role', 'supabase_auth_admin', true);
delete from auth.users where id = :C;
commit;
begin;
select test.as_admin();
select test.ok((select confirmations from public.places where id = (select id from test.ids where key = 'pb')) = 0, 'when Supabase deletes an account, counters follow');
select test.ok((select confirmations from public.places where id = (select id from test.ids where key = 'p1')) = 0, 'on every place that person confirmed');
commit;

-- ---------------------------------------------------------------------------------------------
-- 10. A host's removal request: obeyed at once, durable, and not a tool for emptying the map
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:F);
insert into test.ids select 'w1', (public.create_place('Salon de thé Yasmine', 'restaurant', 45.60, -73.60) ->> 'id')::uuid;
insert into test.ids select 'w2', (public.create_place('Épicerie du Parc', 'shop', 45.61, -73.61) ->> 'id')::uuid;
insert into test.ids select 'w3', (public.create_place('Coiffeur Atlas', 'shop', 45.62, -73.62) ->> 'id')::uuid;
commit;

begin;
select test.as_user(:H);
select public.set_confirmation((select id from test.ids where key = 'w1'), true);
commit;

begin;
select test.as_user(:G);
select public.report_place((select id from test.ids where key = 'w1'), 'owner_refuses');
select public.report_place((select id from test.ids where key = 'w2'), 'owner_refuses');
select test.throws(format($$select public.report_place(%L, 'owner_refuses')$$, (select id from test.ids where key = 'w3')), 'OP429', 'a third removal request from the same account is refused');
select test.ok(public.place_by_id((select id from test.ids where key = 'w3')) is not null, 'and the third place stays listed');
select public.report_place((select id from test.ids where key = 'w3'), 'closed');
select test.ok((public.place_by_id((select id from test.ids where key = 'w3')) ->> 'reported_by_me')::boolean, 'an ordinary report is still possible');
-- Asking again for a place already withdrawn, or changing the reason afterwards.
select public.report_place((select id from test.ids where key = 'w1'), 'owner_refuses');
select public.report_place((select id from test.ids where key = 'w1'), 'other');
commit;

begin;
select test.as_anon();
select test.ok(public.place_by_id((select id from test.ids where key = 'w1')) is null and public.place_by_id((select id from test.ids where key = 'w2')) is null, 'the two withdrawn places are gone for everyone, confirmations or not');
commit;

begin;
select test.as_admin();
select test.ok((select status = 'hidden' and withdrawn_at is not null from public.places where id = (select id from test.ids where key = 'w1')), 'a withdrawal does not depend on the reason staying on the report');
commit;

begin;
select test.as_user(:F);
select test.ok((public.place_by_id((select id from test.ids where key = 'w1')) ->> 'hidden')::boolean, 'the author sees the withdrawn place, marked hidden');
select public.delete_place((select id from test.ids where key = 'w1'));
select test.ok(not exists (select 1 from public.my_places() j where j ->> 'id' = (select id::text from test.ids where key = 'w1')), 'once deleted by its author it is gone from "my places"');
select test.throws($$select public.create_place('Tout autre nom', 'restaurant', 45.60001, -73.60001)$$, 'OP410', 'the author cannot list a withdrawn place again under another name');
select test.throws(format($$select public.update_place(%L, 'Coiffeur Atlas', 'shop', 45.60, -73.60)$$, (select id from test.ids where key = 'w3')), 'OP410', 'nor move another place onto its spot');
select test.ok(public.create_place('Boulangerie voisine', 'shop', 45.601, -73.60) is not null, 'a hundred metres away is another place');
commit;

begin;
select test.as_user(:H);
select test.throws($$select public.create_place('Salon de thé Yasmine', 'restaurant', 45.60, -73.60)$$, 'OP410', 'nobody else can list it again either');
commit;

begin;
select test.as_admin();
select test.ok((select created_by is null and status = 'hidden' from public.places where id = (select id from test.ids where key = 'w1')), 'the withdrawn place is kept, hidden and unlinked from its author');
commit;

begin;
select test.as_user(:G);
select public.delete_my_data();
commit;

begin;
select test.as_admin();
select test.ok((select bool_and(status = 'hidden') from public.places where id in (select id from test.ids where key in ('w1', 'w2'))), 'the withdrawals outlive the account of the host who asked');
-- The administrator decides in the end: an abusive request is undone, a spot is freed.
update public.places set withdrawn_at = null where id = (select id from test.ids where key = 'w2');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'w2')) = 'active', 'the administrator can cancel a withdrawal and return to the automatic rules');
update public.places set withdrawn_at = now() where id = (select id from test.ids where key = 'w2');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'w2')) = 'hidden', 'or record one');
update public.places set moderation = 'approved' where id = (select id from test.ids where key = 'w2');
select test.ok((select status from public.places where id = (select id from test.ids where key = 'w2')) = 'active', 'an approved place stays listed whatever was asked');
delete from public.places where id = (select id from test.ids where key = 'w1');
update public.places set moderation = 'removed' where id = (select id from test.ids where key = 'w3');
commit;

begin;
select test.as_user(:H);
select test.ok(public.create_place('Salon de thé Yasmine', 'restaurant', 45.60, -73.60) is not null, 'once the administrator deleted the row, the spot is free again');
commit;

begin;
select test.as_user(:F);
select public.delete_place((select id from test.ids where key = 'w3'));
select test.throws($$select public.create_place('Coiffeur Atlas', 'shop', 45.62, -73.62)$$, 'OP410', 'a place removed by the administrator cannot be deleted and added again');
commit;

-- ---------------------------------------------------------------------------------------------
-- 11. Rewriting a place: it stops being the place people confirmed
-- ---------------------------------------------------------------------------------------------
begin;
select test.as_user(:F);
insert into test.ids select 'x', (public.create_place('Librairie Al-Andalus', 'shop', 45.70, -73.70, null, 'Au fond.') ->> 'id')::uuid;
commit;
begin; select test.as_user(:H); select public.set_confirmation((select id from test.ids where key = 'x'), true); commit;
begin; select test.as_user(:A); select public.set_confirmation((select id from test.ids where key = 'x'), true); commit;
begin;
select test.as_admin();
update public.places set moderation = 'approved' where id = (select id from test.ids where key = 'x');
commit;

begin;
select test.as_user(:F);
select test.ok((public.update_place((select id from test.ids where key = 'x'), 'LIBRAIRIE  al andalus !', 'shop', 45.7001, -73.7001, '12 rue Exemple', 'Au fond, à droite.') ->> 'confirmations')::int = 2, 'correcting the spelling, the details or the pin keeps the confirmations');
commit;
begin;
select test.as_admin();
select test.ok((select moderation from public.places where id = (select id from test.ids where key = 'x')) = 'approved', 'and the administrator''s approval');
commit;

begin;
select test.as_user(:F);
select test.ok((public.update_place((select id from test.ids where key = 'x'), 'Promo -50 % chez Truc', 'shop', 45.7001, -73.7001) ->> 'confirmations')::int = 0, 'giving it another name resets its confirmations');
commit;
begin;
select test.as_admin();
select test.ok((select moderation = 'unreviewed' and last_confirmed_at is null and status = 'active' from public.places where id = (select id from test.ids where key = 'x')), 'and it goes back to "unreviewed": reports can hide it again');
commit;

begin; select test.as_user(:H); select public.set_confirmation((select id from test.ids where key = 'x'), true); commit;
begin;
select test.as_user(:F);
select test.ok((public.update_place((select id from test.ids where key = 'x'), 'Promo -50 % chez Truc', 'shop', 45.705, -73.70) ->> 'confirmations')::int = 0, 'moving it half a kilometre away resets them too');
commit;

-- ---------------------------------------------------------------------------------------------
-- 12. What leaves the database is coarse and clean
-- ---------------------------------------------------------------------------------------------
begin; select test.as_user(:A); select public.set_confirmation((select id from test.ids where key = 'x'), true); commit;

begin;
select test.as_anon();
with j as (select public.place_by_id((select id from test.ids where key = 'x')) as place)
select test.ok(
  place ->> 'created_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and place ->> 'updated_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and place ->> 'last_confirmed_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$',
  'dates are given to the day, never the exact moment someone was there', place::text) from j;
select test.ok(public.place_by_id((select id from test.ids where key = 'w2')) -> 'last_confirmed_at' = 'null'::jsonb, 'a place nobody confirmed has no confirmation date');
commit;

begin;
select test.as_user(:H);
select test.ok(public.create_place('Caf' || U&'\202E' || 'é ' || U&'\200B' || 'Atlas' || U&'\FEFF', 'restaurant', 45.80, -73.80) ->> 'name' = 'Café Atlas', 'invisible and text-reordering characters are removed from names');
select test.throws($$select public.create_place(U&'\200B\200B\200B', 'shop', 45.81, -73.81)$$, '23502', 'a name made only of invisible characters is refused');
select test.ok(public.create_place('مسجد' || U&'\200F' || ' السلام', 'mosque', 45.82, -73.82) ->> 'name' = 'مسجد السلام', 'direction marks are removed without touching the letters');
commit;

