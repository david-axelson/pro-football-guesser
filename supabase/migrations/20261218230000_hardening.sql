-- Security hardening, from the code review.
--
-- * Game codes are 5 letters (about 8 million codes instead of 330,000), so live games
--   can't be found by trying codes. Games that already have 4-letter codes keep them.
-- * Wrong join codes are limited to 20 an hour per player.
-- * Each player keeps only their latest solo game, and can host at most 5 multiplayer
--   games at once, so a script can't fill the database.
-- * Nicknames lose invisible and direction-changing characters.
-- * The scoreboard no longer sends players' internal user ids.

-- ---------------------------------------------------------------- 5-letter codes

create or replace function public.new_game_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_code text;
begin
  for attempt in 1..50 loop
    v_code := '';
    for i in 1..5 loop
      v_code := v_code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    update public.games set code = null where code = v_code and expires_at < now();
    if not exists (select 1 from public.games where code = v_code) then
      return v_code;
    end if;
  end loop;
  raise exception 'Could not find a free game code';
end;
$$;

-- ---------------------------------------------------------------- join attempt limit

-- One row per wrong code. Nobody can read or write it directly.
create table public.join_misses (
  uid uuid not null,
  at timestamptz not null default now()
);
create index join_misses_uid_at_idx on public.join_misses (uid, at);
alter table public.join_misses enable row level security;
revoke all on public.join_misses from public, anon, authenticated;

create function public.max_join_misses()
returns int language sql immutable set search_path = '' as $$ select 20 $$;
revoke execute on function public.max_join_misses() from public, anon, authenticated;

-- A wrong code returns {"error": "not_found"} instead of raising an error, because an
-- error would roll back the row that counts the miss.
create or replace function public.join_game(p_code text, p_nickname text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_nick text := public.clean_nickname(p_nickname);
  v_game public.games;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;
  if v_nick is null then
    raise exception 'Enter a nickname' using errcode = '22023';
  end if;
  if (select count(*) from public.join_misses
      where uid = v_uid and at > now() - interval '1 hour') >= public.max_join_misses() then
    raise exception 'Too many wrong codes. Wait a bit, then try again.' using errcode = 'P0001';
  end if;

  select * into v_game from public.games
  where code = upper(trim(p_code)) and mode = 'multi'
  for update;
  if not found or v_game.expires_at < now() then
    insert into public.join_misses (uid) values (v_uid);
    return jsonb_build_object('error', 'not_found');
  end if;

  if exists (select 1 from public.game_players where game_id = v_game.id and uid = v_uid) then
    update public.game_players set nickname = v_nick where game_id = v_game.id and uid = v_uid;
  else
    if (select count(*) from public.game_players where game_id = v_game.id) >= public.max_players() then
      raise exception 'This game is full (% players)', public.max_players() using errcode = 'P0001';
    end if;
    insert into public.game_players (game_id, uid, nickname) values (v_game.id, v_uid, v_nick);
  end if;

  update public.games
  set last_activity_at = now(), expires_at = now() + interval '24 hours'
  where id = v_game.id;

  return jsonb_build_object('game_id', v_game.id, 'code', v_game.code);
end;
$$;

-- ---------------------------------------------------------------- game limits

create index games_host_uid_idx on public.games (host_uid);

create function public.max_hosted_games()
returns int language sql immutable set search_path = '' as $$ select 5 $$;
revoke execute on function public.max_hosted_games() from public, anon, authenticated;

-- Wraps the original create_game with a limit on running games per host.
alter function public.create_game(text, text, text, boolean) rename to create_game_unlimited;
revoke execute on function public.create_game_unlimited(text, text, text, boolean) from public, anon, authenticated;

create function public.create_game(
  p_difficulty text,
  p_nickname text,
  p_player_id text default null,
  p_host_plays boolean default true
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and (
    select count(*) from public.games
    where host_uid = auth.uid() and mode = 'multi' and expires_at > now()
  ) >= public.max_hosted_games() then
    raise exception 'You already have % games running. Games close 24 hours after their last guess.',
      public.max_hosted_games() using errcode = 'P0001';
  end if;
  return public.create_game_unlimited(p_difficulty, p_nickname, p_player_id, p_host_plays);
end;
$$;
revoke execute on function public.create_game(text, text, text, boolean) from public, anon;
grant execute on function public.create_game(text, text, text, boolean) to authenticated;

-- Same for solo: starting a new solo game deletes your previous ones (the app only ever
-- resumes the latest).
alter function public.create_solo_game(text) rename to create_solo_game_inner;
revoke execute on function public.create_solo_game_inner(text) from public, anon, authenticated;

create function public.create_solo_game(p_difficulty text default 'medium')
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  delete from public.games where host_uid = auth.uid() and mode = 'solo';
  return public.create_solo_game_inner(p_difficulty);
end;
$$;
revoke execute on function public.create_solo_game(text) from public, anon;
grant execute on function public.create_solo_game(text) to authenticated;

-- ---------------------------------------------------------------- housekeeping

-- Removes zero-width and bidirectional control characters, turns other control characters
-- into spaces (keeps the joiner U+200D, which
-- emoji like 👨‍👩‍👧 need), then trims, collapses spaces and caps at 20 characters.
create or replace function public.clean_nickname(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(left(regexp_replace(trim(regexp_replace(regexp_replace(coalesce(p, ''),
    '[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]', '', 'g'),
    '[[:cntrl:]]', ' ', 'g')), '\s+', ' ', 'g'), 20), '');
$$;

create or replace function public.get_scoreboard(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_secret public.game_secrets;
  v_done boolean;
begin
  if not public.is_game_member(p_game_id) then
    raise exception 'You are not in this game' using errcode = '42501';
  end if;
  select * into v_game from public.games where id = p_game_id;
  select * into v_secret from public.game_secrets where game_id = p_game_id and round = v_game.round;
  v_done := v_game.status = 'finished';

  return jsonb_build_object(
    'game', jsonb_build_object(
      'id', v_game.id, 'code', v_game.code, 'mode', v_game.mode, 'status', v_game.status,
      'round', v_game.round, 'difficulty', v_game.difficulty, 'max_guesses', v_game.max_guesses,
      'is_host', v_game.host_uid = v_uid
    ),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'me', gp.uid = v_uid,
        'nickname', gp.nickname,
        'is_host', gp.is_host,
        'plays', gp.plays,
        'solved', coalesce((select bool_or(gu.player_id = v_secret.player_id) from public.guesses gu
                            where gu.game_id = p_game_id and gu.round = v_game.round and gu.uid = gp.uid), false),
        'guesses', coalesce((
          select jsonb_agg(jsonb_build_object(
            'guess_no', gu.guess_no,
            'player_id', case when v_done or gu.uid = v_uid then gu.player_id end,
            'conf', gu.conf, 'div', gu.div, 'team', gu.team, 'pos', gu.pos, 'num', gu.num,
            'num_dir', gu.num_dir
          ) order by gu.guess_no)
          from public.guesses gu
          where gu.game_id = p_game_id and gu.round = v_game.round and gu.uid = gp.uid
        ), '[]'::jsonb)
      ) order by gp.joined_at)
      from public.game_players gp
      where gp.game_id = p_game_id
    ), '[]'::jsonb),
    'reveal', case when v_done then jsonb_build_object(
      'player_id', v_secret.player_id, 'name', v_secret.name, 'team', v_secret.team,
      'pos', v_secret.pos, 'num', v_secret.num, 'conference', v_secret.conference,
      'division', v_secret.division, 'college', v_secret.college
    ) end
  );
end;
$$;

-- Cleanup also clears join misses older than a day.
create or replace function public.cleanup_expired()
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

  delete from public.join_misses where at < now() - interval '1 day';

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
