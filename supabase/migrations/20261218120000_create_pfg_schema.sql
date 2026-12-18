-- Pro Football Guesser shares this Supabase project with another app.
-- Every game table, view and function lives in the `pfg` schema; nothing here touches `public`.

create schema if not exists pfg;

-- Let the API roles see the schema. Row Level Security on each table decides what they can read;
-- tables that must stay private (game_secrets) enable RLS with no policies and revoke access.
grant usage on schema pfg to anon, authenticated, service_role;

alter default privileges in schema pfg
  grant select on tables to anon, authenticated;
alter default privileges in schema pfg
  grant all on tables to service_role;
alter default privileges in schema pfg
  grant usage, select on sequences to service_role;
alter default privileges in schema pfg
  grant execute on functions to anon, authenticated, service_role;
