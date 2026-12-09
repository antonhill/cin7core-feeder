-- Minimal Supabase-compatibility shim for an in-process PGlite database.
-- Purpose: let `supabase/migrations/*.sql` replay on a database that is NOT a Supabase project.
-- This file is a TEST FIXTURE. It is never applied to any hosted database.
--
-- SHIM ASSUMPTIONS (each one is a place where PGlite != hosted Supabase; see docs/newquip/architecture/db-rehearsal.md):
--  S1  Roles anon / authenticated / service_role / authenticator are created NOLOGIN-style stubs. service_role gets BYPASSRLS
--      (as on Supabase). authenticator is a login role that can SET ROLE to the other three.
--  S2  The PGlite session user is a superuser named `postgres` (as the migration owner is on Supabase).
--  S3  Hosted Supabase installs default privileges so every table/function/sequence created by `postgres` in schema public is
--      granted to anon, authenticated and service_role. Reproduced below via ALTER DEFAULT PRIVILEGES. This matters for
--      the 0134 revoke: new functions are EXECUTE-granted to anon by default on hosted.
--  S4  auth.users is a STUB with only the columns the app/migrations/tests touch (id, email, encrypted_password, timestamps,
--      raw_*_meta_data). Real GoTrue has ~35 columns and many triggers; none of that is reproduced.
--  S5  auth.uid()/auth.role()/auth.jwt() copy the real definitions: they read the request.jwt.claims GUC (or the legacy
--      request.jwt.claim.sub / .role GUCs). Tests set them with set_config(...,true).
--  S6  storage.buckets / storage.objects are STUBS (columns subset, RLS enabled on objects). No storage API, no storage triggers.
--  S7  No extensions are created: no migration in the repo runs CREATE EXTENSION (verified by grep). pgcrypto/uuid-ossp/pg_trgm/
--      pg_cron/pg_net/supabase_vault are NOT present. gen_random_uuid() is core in PG13+.
--  S8  No realtime publication, no vault, no pg_graphql, no event triggers (Supabase installs `pgrst_ddl_watch` etc.).
--  S9  PGlite is PostgreSQL 17/19-series single-user wasm, not the PG 15/17 managed build; no pg_stat_statements, no replication.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator noinherit login; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then create role supabase_auth_admin nologin; end if;
end $$;
grant anon, authenticated, service_role to authenticator;

create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;
grant usage on schema public, extensions to anon, authenticated, service_role;
grant usage on schema auth, storage to anon, authenticated, service_role;

-- S3: Supabase platform default privileges for objects created by the owner role in public.
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;

-- S4: auth.users stub
create table if not exists auth.users (
  id                  uuid primary key default gen_random_uuid(),
  instance_id         uuid,
  aud                 varchar(255),
  role                varchar(255),
  email               varchar(255),
  encrypted_password  varchar(255),
  email_confirmed_at  timestamptz,
  last_sign_in_at     timestamptz,
  raw_app_meta_data   jsonb,
  raw_user_meta_data  jsonb,
  created_at          timestamptz default now(),
  updated_at          timestamptz default now()
);
create unique index if not exists users_email_key on auth.users (lower(email));
-- MFA stub so the user-auth plan can be reasoned about; empty.
create table if not exists auth.mfa_factors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  factor_type text, status text, created_at timestamptz default now()
);

-- S5: real Supabase definitions
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;
create or replace function auth.email() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email'))::text
$$;
grant execute on function auth.uid(), auth.role(), auth.jwt(), auth.email() to anon, authenticated, service_role;

-- S6: storage stubs
create table if not exists storage.buckets (
  id text primary key,
  name text not null unique,
  owner uuid,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz,
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;
-- Supabase: anon/authenticated hold table privileges on storage.* and RLS (policies) restricts them; service_role bypasses.
grant select, insert, update, delete on storage.buckets, storage.objects to anon, authenticated, service_role;
