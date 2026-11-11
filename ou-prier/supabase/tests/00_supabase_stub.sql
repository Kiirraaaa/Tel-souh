-- The minimum of Supabase that the migration relies on, recreated on a plain PostgreSQL so the
-- security model can be tested without the Supabase stack. This file is ONLY for tests.

create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
-- The role Supabase's auth service uses to delete accounts (it owns nothing in "public").
create role supabase_auth_admin nologin;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  is_anonymous boolean not null default false,
  created_at timestamptz not null default now()
);
grant usage on schema auth to anon, authenticated, supabase_auth_admin;
grant all on auth.users to supabase_auth_admin;

-- Same definition as Supabase: the user id comes from the request's JWT claims.
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

-- Supabase grants everything in "public" to the API roles by default. Reproducing that here
-- proves the migration's explicit REVOKEs are what protects the tables, not a lucky default.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
