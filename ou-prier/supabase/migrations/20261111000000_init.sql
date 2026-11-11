-- Où Prier — shared database of community places (Supabase / PostgreSQL 15+).
--
-- How to use: paste this whole file in the Supabase SQL editor and run it. It can be run again
-- safely after an update (objects are created "if not exists" or replaced).
--
-- Security model in one paragraph: the three tables are PRIVATE. No client can read or write
-- them directly (row level security is on, with no policy, and all privileges are revoked).
-- The only way in is the small set of functions at the end of this file. Each one checks who
-- is calling and returns places as JSON WITHOUT the author's identifier: clients only learn
-- whether a place is "mine". Reading works without signing in; writing needs a signed-in user
-- (the app signs in anonymously, without e-mail, at the first contribution).
--
-- Custom error codes raised by the functions (the app maps them to messages):
--   OP401 sign-in required      OP403 not allowed       OP404 no such place
--   OP409 duplicate place       OP429 daily limit reached
--   OP410 a place was withdrawn from this spot at its host's request
--
-- Keep the limits below in sync with PLACE_LIMITS / PLACE_CATEGORIES / AMENITIES /
-- REPORT_REASONS in src/features/places/types.ts.

create schema if not exists private;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table if not exists public.places (
  id uuid primary key default gen_random_uuid(),
  -- Null once the author erased their data: the place stays, the link to the person does not.
  created_by uuid references auth.users (id) on delete set null,
  name text not null check (char_length(name) between 2 and 80),
  category text not null check (category in (
    'mosque', 'prayer_room', 'multifaith', 'shop', 'restaurant', 'mall', 'education',
    'health', 'transport', 'library', 'community', 'workplace', 'outdoor', 'other')),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  address text check (char_length(address) between 1 and 160),
  notes text check (char_length(notes) between 1 and 500),
  hours text check (char_length(hours) between 1 and 120),
  amenities text[] not null default '{}' check (
    amenities <@ array['dedicated', 'ask_staff', 'women_space', 'wudu', 'prayer_mats', 'quiet',
                       'wheelchair', 'no_purchase', 'jumuah', 'parking']::text[]
    and coalesce(array_length(amenities, 1), 0) <= 10),
  owner_consent boolean not null default false,
  -- Counters maintained by triggers; never written by clients.
  confirmations integer not null default 0,
  last_confirmed_at timestamptz,
  report_count integer not null default 0,
  -- 'hidden' places are not listed. Set automatically from reports and from `moderation`.
  status text not null default 'active' check (status in ('active', 'hidden')),
  -- Set by hand by the administrator in the dashboard:
  --   'approved' = checked, reports can no longer hide it;  'removed' = always hidden.
  moderation text not null default 'unreviewed' check (moderation in ('unreviewed', 'approved', 'removed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint places_not_null_island check (not (lat = 0 and lng = 0))
);

-- Set when someone asked, as the host, for the place to be taken off the map. Kept on the
-- place itself: the request must outlive the account of the person who made it.
alter table public.places add column if not exists withdrawn_at timestamptz;

create index if not exists places_lat_lng_idx on public.places (lat, lng) where status = 'active';
create index if not exists places_created_by_idx on public.places (created_by, created_at desc);

create table if not exists public.place_confirmations (
  place_id uuid not null references public.places (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (place_id, user_id)
);
create index if not exists place_confirmations_user_idx on public.place_confirmations (user_id, created_at desc);

create table if not exists public.place_reports (
  place_id uuid not null references public.places (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  reason text not null check (reason in (
    'not_available', 'closed', 'wrong_info', 'owner_refuses', 'unsafe', 'spam', 'other')),
  comment text check (char_length(comment) between 1 and 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (place_id, user_id)
);
create index if not exists place_reports_user_idx on public.place_reports (user_id, created_at desc);

create index if not exists places_hidden_lat_lng_idx on public.places (lat, lng) where status = 'hidden';

-- How much each person contributed on a given day (UTC), to enforce the daily limits. Counting
-- the rows of the tables above would not do: deleting a place would give the allowance back,
-- and requests sent at the same instant would each count before the others are recorded.
-- Rows disappear with the account.
create table if not exists private.daily_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('place', 'confirmation', 'report')),
  n integer not null default 0,
  primary key (user_id, day, kind)
);

-- Private tables: row level security with no policy = nobody but the owner gets through.
alter table public.places enable row level security;
alter table public.place_confirmations enable row level security;
alter table public.place_reports enable row level security;
alter table private.daily_usage enable row level security;
revoke all on public.places, public.place_confirmations, public.place_reports from public, anon, authenticated;
revoke all on private.daily_usage from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (schema "private" is not exposed through the API)
-- ---------------------------------------------------------------------------------------------

-- How many different people must report an unreviewed place before it is hidden.
create or replace function private.reports_to_hide() returns integer
language sql immutable as $$ select 3 $$;

-- What `status` should be, given the administrator's decision, a host's request to be taken
-- off the map, and the reports received.
drop function if exists private.status_for(text, uuid);
create or replace function private.status_for(p_moderation text, p_withdrawn boolean, p_place_id uuid) returns text
language sql stable set search_path = '' as $$
  select case
    when p_moderation = 'removed' then 'hidden'
    when p_moderation = 'approved' then 'active'
    -- A host asking to be delisted is honoured at once, and reviewed afterwards.
    when p_withdrawn then 'hidden'
    when (select count(*) from public.place_reports r where r.place_id = p_place_id)
         >= private.reports_to_hide() then 'hidden'
    else 'active'
  end
$$;

-- Recomputes the counters and the status of one place from its confirmations and reports.
create or replace function private.refresh_place(p_place_id uuid) returns void
language sql set search_path = '' as $$
  update public.places p set
    confirmations = (select count(*) from public.place_confirmations c where c.place_id = p.id),
    last_confirmed_at = (select max(c.created_at) from public.place_confirmations c where c.place_id = p.id),
    report_count = (select count(*) from public.place_reports r where r.place_id = p.id),
    status = private.status_for(p.moderation, p.withdrawn_at is not null, p.id)
  where p.id = p_place_id
$$;

-- SECURITY DEFINER: confirmations and reports also disappear when Supabase deletes a user
-- account, and that happens under a role that cannot touch the places table itself.
create or replace function private.on_feedback_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.refresh_place(old.place_id);
  else
    perform private.refresh_place(new.place_id);
  end if;
  return null;
end
$$;

drop trigger if exists place_confirmations_refresh on public.place_confirmations;
create trigger place_confirmations_refresh
  after insert or delete on public.place_confirmations
  for each row execute function private.on_feedback_change();

drop trigger if exists place_reports_refresh on public.place_reports;
create trigger place_reports_refresh
  after insert or update or delete on public.place_reports
  for each row execute function private.on_feedback_change();

-- When the administrator changes `moderation` in the dashboard, or clears a host's request
-- (`withdrawn_at`), `status` follows.
create or replace function private.on_moderation_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.status := private.status_for(new.moderation, new.withdrawn_at is not null, new.id);
  return new;
end
$$;

drop trigger if exists places_moderation on public.places;
create trigger places_moderation
  before update of moderation, withdrawn_at on public.places
  for each row execute function private.on_moderation_change();

-- The signed-in user, or an error. Every writing function starts with this.
create or replace function private.require_user() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'sign-in required' using errcode = 'OP401';
  end if;
  return v_uid;
end
$$;

-- Removes characters that are invisible or that reorder the text around them (zero-width
-- spaces and joiners, left-to-right / right-to-left marks and overrides, the byte-order mark):
-- a name made only of them would show as blank, and an override can make a name read as
-- another. Listed by code point so that the result does not depend on the server's settings.
create or replace function private.strip_invisible(p_value text) returns text
language sql immutable as $$
  select translate(coalesce(p_value, ''),
    U&'\200B\200C\200D\200E\200F\202A\202B\202C\202D\202E\2060\2066\2067\2068\2069\FEFF\00AD', '')
$$;

-- Trims, collapses inner whitespace, and turns an empty text into null.
create or replace function private.clean_text(p_value text) returns text
language sql immutable as $$
  select nullif(btrim(regexp_replace(private.strip_invisible(p_value), '[[:space:]]+', ' ', 'g')), '')
$$;

-- Notes keep their line breaks; only the ends are trimmed.
create or replace function private.clean_notes(p_value text) returns text
language sql immutable as $$
  select nullif(btrim(private.strip_invisible(p_value), E' \t\n\r'), '')
$$;

-- Calls by the same person run one after the other: a rule that counts what the person has
-- already done cannot be outrun by sending several requests at the same instant.
create or replace function private.one_at_a_time(p_uid uuid) returns void
language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('user:' || p_uid::text, 0))
$$;

-- Counts one more contribution of this kind for the person today, or refuses with OP429 once
-- the daily limit is reached. (A refusal undoes the whole call, this count included.)
create or replace function private.use_allowance(p_uid uuid, p_kind text, p_limit integer) returns void
language plpgsql set search_path = '' as $$
declare
  v_n integer;
begin
  insert into private.daily_usage as u (user_id, day, kind, n)
  values (p_uid, (now() at time zone 'utc')::date, p_kind, 1)
  on conflict (user_id, day, kind) do update set n = u.n + 1
  returning u.n into v_n;
  if v_n > p_limit then
    raise exception 'daily limit reached (%)', p_kind using errcode = 'OP429';
  end if;
end
$$;

-- Amenities in a stable order, without duplicates (unknown values are kept so that the
-- table constraint rejects them with a clear error instead of dropping them silently).
create or replace function private.clean_amenities(p_value text[]) returns text[]
language sql immutable as $$
  select coalesce(array_agg(distinct a order by a), '{}') from unnest(coalesce(p_value, '{}')) as a
$$;

-- A place as the app sees it. The author's identifier never leaves the database.
create or replace function private.place_json(p public.places, p_uid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id,
    'name', p.name,
    'category', p.category,
    'lat', p.lat,
    'lng', p.lng,
    'address', p.address,
    'notes', p.notes,
    'hours', p.hours,
    'amenities', to_jsonb(p.amenities),
    'owner_consent', p.owner_consent,
    'confirmations', p.confirmations,
    -- Days, not instants: with one or two regulars, the exact minute of an "I prayed here"
    -- would tell an onlooker who was there and when.
    'last_confirmed_at', to_char(p.last_confirmed_at at time zone 'utc', 'YYYY-MM-DD'),
    'created_at', to_char(p.created_at at time zone 'utc', 'YYYY-MM-DD'),
    'updated_at', to_char(p.updated_at at time zone 'utc', 'YYYY-MM-DD'),
    'hidden', p.status = 'hidden',
    'mine', p_uid is not null and p.created_by = p_uid,
    'confirmed_by_me', p_uid is not null and exists (
      select 1 from public.place_confirmations c where c.place_id = p.id and c.user_id = p_uid),
    'reported_by_me', p_uid is not null and exists (
      select 1 from public.place_reports r where r.place_id = p.id and r.user_id = p_uid)
  )
$$;

-- What makes two names "the same name": case, common accents, punctuation and spacing are
-- ignored ("Café du Coin" = "CAFE  du-coin"). The accented letters are spelled out so that
-- the result does not depend on the language settings of the database server.
create or replace function private.name_key(p_name text) returns text
language sql immutable as $$
  select btrim(regexp_replace(
    lower(translate(coalesce(p_name, ''),
      'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿ',
      'AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyy')),
    '[[:space:][:punct:]]+', ' ', 'g'))
$$;

-- True within about 30 metres of a place taken off the map for good: at its host's request
-- ('owner_refuses'), or by the administrator ('removed'). Nothing may be listed there again,
-- whatever its name — the name is the first thing someone re-adding it would change. The
-- administrator frees the spot by deleting the row (see supabase/README.md).
create or replace function private.is_withdrawn_spot(p_lat double precision, p_lng double precision, p_except uuid)
returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.places o
    where o.status = 'hidden'
      and (p_except is null or o.id <> p_except)
      and (o.moderation = 'removed' or o.withdrawn_at is not null)
      and abs(o.lat - p_lat) < 0.00027
      and abs(o.lng - p_lng) < 0.00027 / greatest(cos(radians(p_lat)), 0.01)
  )
$$;

-- Two requests for the same spot (to the nearest hundred metres or so) run one after the
-- other, so that two people adding the same place at the same instant cannot both succeed.
create or replace function private.one_spot_at_a_time(p_lat double precision, p_lng double precision) returns void
language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(
    'spot:' || round(p_lat::numeric, 3)::text || ':' || round(p_lng::numeric, 3)::text, 0))
$$;

-- Same name (see above) within about 40 metres of another listed place.
create or replace function private.is_duplicate(p_name text, p_lat double precision, p_lng double precision, p_except uuid)
returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.places o
    where o.status = 'active'
      and (p_except is null or o.id <> p_except)
      and private.name_key(o.name) = private.name_key(p_name)
      and abs(o.lat - p_lat) < 0.00036
      and abs(o.lng - p_lng) < 0.00036 / greatest(cos(radians(p_lat)), 0.01)
  )
$$;

-- ---------------------------------------------------------------------------------------------
-- The API: the only functions clients can call
-- ---------------------------------------------------------------------------------------------

-- Listed places inside a rectangle (west > east means the box crosses the antimeridian).
create or replace function public.places_in_bounds(
  p_south double precision, p_west double precision,
  p_north double precision, p_east double precision,
  p_limit integer default 500)
returns setof jsonb
language sql stable security definer set search_path = '' as $$
  select private.place_json(p, auth.uid())
  from public.places p
  where p.status = 'active'
    and p.lat between p_south and p_north
    and case when p_west <= p_east then p.lng between p_west and p_east
             else p.lng >= p_west or p.lng <= p_east end
  order by p.confirmations desc, p.created_at desc
  limit least(greatest(coalesce(p_limit, 500), 0), 500)
$$;

-- One place: listed ones for everyone, hidden ones for their author only. Null otherwise.
create or replace function public.place_by_id(p_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select private.place_json(p, auth.uid())
  from public.places p
  where p.id = p_id
    and (p.status = 'active' or (auth.uid() is not null and p.created_by = auth.uid()))
$$;

-- Everything the caller added, newest first, including places hidden by moderation.
create or replace function public.my_places()
returns setof jsonb
language sql stable security definer set search_path = '' as $$
  select private.place_json(p, auth.uid())
  from public.places p
  where auth.uid() is not null and p.created_by = auth.uid()
  order by p.created_at desc
  limit 500
$$;

create or replace function public.create_place(
  p_name text, p_category text, p_lat double precision, p_lng double precision,
  p_address text default null, p_notes text default null, p_hours text default null,
  p_amenities text[] default '{}', p_owner_consent boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_name text := private.clean_text(p_name);
  v_place public.places;
begin
  perform private.one_at_a_time(v_uid);
  perform private.one_spot_at_a_time(p_lat, p_lng);
  if private.is_withdrawn_spot(p_lat, p_lng, null) then
    raise exception 'a place was withdrawn from this spot at its host''s request' using errcode = 'OP410';
  end if;
  if private.is_duplicate(v_name, p_lat, p_lng, null) then
    raise exception 'a place with this name is already listed here' using errcode = 'OP409';
  end if;
  -- Ten new places a day; deleting one does not give the allowance back.
  perform private.use_allowance(v_uid, 'place', 10);

  insert into public.places (created_by, name, category, lat, lng, address, notes, hours, amenities, owner_consent)
  values (v_uid, v_name, p_category, p_lat, p_lng, private.clean_text(p_address), private.clean_notes(p_notes),
          private.clean_text(p_hours), private.clean_amenities(p_amenities), coalesce(p_owner_consent, false))
  returning * into v_place;
  return private.place_json(v_place, v_uid);
end
$$;

create or replace function public.update_place(
  p_id uuid, p_name text, p_category text, p_lat double precision, p_lng double precision,
  p_address text default null, p_notes text default null, p_hours text default null,
  p_amenities text[] default '{}', p_owner_consent boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_name text := private.clean_text(p_name);
  v_place public.places;
  v_becomes_another boolean;
begin
  perform private.one_spot_at_a_time(p_lat, p_lng);
  select * into v_place from public.places p where p.id = p_id for update;
  if not found then
    raise exception 'no such place' using errcode = 'OP404';
  end if;
  if v_place.created_by is distinct from v_uid then
    raise exception 'only the author can edit a place' using errcode = 'OP403';
  end if;
  if private.is_withdrawn_spot(p_lat, p_lng, p_id) then
    raise exception 'a place was withdrawn from this spot at its host''s request' using errcode = 'OP410';
  end if;
  if private.is_duplicate(v_name, p_lat, p_lng, p_id) then
    raise exception 'a place with this name is already listed here' using errcode = 'OP409';
  end if;

  -- Another name, or more than about 50 metres away: it is no longer the place people
  -- confirmed, nor the one the administrator approved. It starts again as a new one.
  v_becomes_another :=
    private.name_key(v_place.name) is distinct from private.name_key(v_name)
    or abs(v_place.lat - p_lat) > 0.00045
    or abs(v_place.lng - p_lng) > 0.00045 / greatest(cos(radians(p_lat)), 0.01);
  if v_becomes_another then
    delete from public.place_confirmations c where c.place_id = p_id;
  end if;

  -- Only the descriptive columns: counters, status and authorship are untouched.
  update public.places p set
    name = v_name, category = p_category, lat = p_lat, lng = p_lng,
    address = private.clean_text(p_address), notes = private.clean_notes(p_notes),
    hours = private.clean_text(p_hours), amenities = private.clean_amenities(p_amenities),
    owner_consent = coalesce(p_owner_consent, false), updated_at = now(),
    moderation = case when v_becomes_another and p.moderation = 'approved' then 'unreviewed'
                      else p.moderation end
  where p.id = p_id
  returning * into v_place;
  return private.place_json(v_place, v_uid);
end
$$;

create or replace function public.delete_place(p_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_place public.places;
begin
  select * into v_place from public.places p where p.id = p_id for update;
  if not found then
    raise exception 'no such place' using errcode = 'OP404';
  end if;
  if v_place.created_by is distinct from v_uid then
    raise exception 'only the author can delete a place' using errcode = 'OP403';
  end if;
  if v_place.moderation = 'removed' or v_place.withdrawn_at is not null then
    -- Withdrawn at its host's request or by the administrator: the row stays, hidden, so
    -- that the place cannot simply be added again. For its author it is gone all the same.
    update public.places p set created_by = null where p.id = p_id;
  else
    delete from public.places p where p.id = p_id;
  end if;
end
$$;

-- Sets or clears the caller's "I prayed here" mark. Authors cannot confirm their own place.
create or replace function public.set_confirmation(p_place_id uuid, p_confirmed boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_place public.places;
begin
  perform private.one_at_a_time(v_uid);
  select * into v_place from public.places p where p.id = p_place_id and p.status = 'active';
  if not found then
    raise exception 'no such place' using errcode = 'OP404';
  end if;
  if v_place.created_by = v_uid then
    raise exception 'authors cannot confirm their own place' using errcode = 'OP403';
  end if;

  if p_confirmed then
    if not exists (select 1 from public.place_confirmations c
                   where c.place_id = p_place_id and c.user_id = v_uid) then
      -- Sixty a day, counting each time the mark is set (taking it back gives nothing back).
      perform private.use_allowance(v_uid, 'confirmation', 60);
      insert into public.place_confirmations (place_id, user_id) values (p_place_id, v_uid)
      on conflict do nothing;
    end if;
  else
    delete from public.place_confirmations c where c.place_id = p_place_id and c.user_id = v_uid;
  end if;

  select * into v_place from public.places p where p.id = p_place_id;
  return private.place_json(v_place, v_uid);
end
$$;

-- Flags a place. One report per person and place: reporting again replaces the reason.
create or replace function public.report_place(p_place_id uuid, p_reason text, p_comment text default null)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_author uuid;
begin
  perform private.one_at_a_time(v_uid);
  select p.created_by into v_author from public.places p where p.id = p_place_id;
  if not found then
    raise exception 'no such place' using errcode = 'OP404';
  end if;
  if v_author = v_uid then
    raise exception 'authors cannot report their own place' using errcode = 'OP403';
  end if;
  -- "The host does not want to be listed" hides a place at once, on one person's word. A host
  -- speaks for their own premises — one or two places, not a city: beyond that the request is
  -- refused, so that taking places down in bulk costs a new account each time.
  if p_reason = 'owner_refuses'
     and (select count(*) from public.place_reports r
          where r.user_id = v_uid and r.reason = 'owner_refuses' and r.place_id <> p_place_id) >= 2 then
    raise exception 'too many removal requests from this account' using errcode = 'OP429';
  end if;
  -- Twenty new reports a day (changing one's mind about a place already reported is free).
  if not exists (select 1 from public.place_reports r
                 where r.place_id = p_place_id and r.user_id = v_uid) then
    perform private.use_allowance(v_uid, 'report', 20);
  end if;

  if p_reason = 'owner_refuses' then
    update public.places p set withdrawn_at = coalesce(p.withdrawn_at, now()) where p.id = p_place_id;
  end if;
  insert into public.place_reports (place_id, user_id, reason, comment)
  values (p_place_id, v_uid, p_reason, private.clean_notes(p_comment))
  on conflict (place_id, user_id)
  do update set reason = excluded.reason, comment = excluded.comment, updated_at = now();
end
$$;

-- "Erase my data": removes the caller's confirmations and reports, unlinks their places
-- (which stay on the map for everyone), and deletes the anonymous account itself.
create or replace function public.delete_my_data()
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return;
  end if;
  delete from public.place_confirmations c where c.user_id = v_uid;
  delete from public.place_reports r where r.user_id = v_uid;
  update public.places p set created_by = null where p.created_by = v_uid;
  delete from auth.users u where u.id = v_uid and coalesce(u.is_anonymous, false);
end
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges: nothing is callable unless granted here
-- ---------------------------------------------------------------------------------------------

revoke all on schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

revoke all on function
  public.places_in_bounds(double precision, double precision, double precision, double precision, integer),
  public.place_by_id(uuid),
  public.my_places(),
  public.create_place(text, text, double precision, double precision, text, text, text, text[], boolean),
  public.update_place(uuid, text, text, double precision, double precision, text, text, text, text[], boolean),
  public.delete_place(uuid),
  public.set_confirmation(uuid, boolean),
  public.report_place(uuid, text, text),
  public.delete_my_data()
from public, anon, authenticated;

-- Reading: everyone, signed in or not.
grant execute on function
  public.places_in_bounds(double precision, double precision, double precision, double precision, integer),
  public.place_by_id(uuid)
to anon, authenticated;

-- Writing and personal data: signed-in users only.
grant execute on function
  public.my_places(),
  public.create_place(text, text, double precision, double precision, text, text, text, text[], boolean),
  public.update_place(uuid, text, text, double precision, double precision, text, text, text, text[], boolean),
  public.delete_place(uuid),
  public.set_confirmation(uuid, boolean),
  public.report_place(uuid, text, text),
  public.delete_my_data()
to authenticated;
