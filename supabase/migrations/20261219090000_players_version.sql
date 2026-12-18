-- A fingerprint of the guessable player list, so browsers can keep their copy
-- and download the list again only when the roster actually changes.
-- It hashes the same columns the client loads (src/data.ts), not updated_at,
-- which the daily sync bumps even when nothing changed.

create or replace function public.players_version()
returns text
language sql
stable
set search_path = ''
as $$
  select md5(coalesce(string_agg(
    concat_ws('|', p.id, p.name, p.team, p.pos, p.num, p.tier, coalesce(p.college, '')),
    E'\n' order by p.id), ''))
  from public.players p
  where p.active;
$$;

revoke execute on function public.players_version() from public;
grant execute on function public.players_version() to anon, authenticated;
