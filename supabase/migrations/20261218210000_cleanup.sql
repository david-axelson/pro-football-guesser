-- Hourly cleanup.
--
-- * Games expire 24 hours after their last activity (join, guess, round change). Deleting a
--   game removes its secrets, players and guesses too (on delete cascade), and frees its code.
-- * Anonymous sign-ins pile up in auth.users, one per device. Anyone who hasn't been seen in
--   30 days is removed; if they come back they simply get a new anonymous id. Their games are
--   long gone by then, so nothing is lost.

create extension if not exists pg_cron with schema pg_catalog;

create function public.cleanup_expired()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_games int;
  v_users int;
begin
  delete from public.games where expires_at < now();
  get diagnostics v_games = row_count;

  -- "Seen" = signed in, or refreshed a session (which happens hourly while the app is open).
  delete from auth.users u
  where u.is_anonymous
    and coalesce(u.last_sign_in_at, u.created_at) < now() - interval '30 days'
    and not exists (
      select 1 from auth.sessions s
      where s.user_id = u.id and s.updated_at > now() - interval '30 days'
    );
  get diagnostics v_users = row_count;

  return jsonb_build_object('games', v_games, 'anonymous_users', v_users);
end;
$$;

revoke execute on function public.cleanup_expired() from public, anon, authenticated;

select cron.schedule('pfg-cleanup-expired', '17 * * * *', $$select public.cleanup_expired()$$);
