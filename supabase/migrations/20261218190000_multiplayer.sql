-- Multiplayer: game codes, joining, a scoreboard that hides guessed names until the
-- reveal, ending rounds when everyone is done, and new rounds with the same code.
--
-- Live updates: every change a player can see (a join, a guess, a round ending or
-- starting) also updates the games row, so clients subscribe to that one row through
-- Realtime and refetch get_scoreboard(). Realtime respects RLS, so only members hear it.

-- ---------------------------------------------------------------- settings

create function public.max_players()
returns int language sql immutable set search_path = '' as $$ select 12 $$;

-- ---------------------------------------------------------------- helpers

-- A random 4-letter code with no look-alike letters (no I or O; no digits at all).
-- Codes of expired games are released for reuse.
create function public.new_game_code()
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
    for i in 1..4 loop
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

-- True when every member who plays this round has solved it or run out of guesses.
create function public.round_is_done(p_game_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  with g as (select id, round, max_guesses from public.games where id = p_game_id),
       s as (select player_id from public.game_secrets
             where game_id = p_game_id and round = (select round from g)),
       per as (
         select gp.uid,
                count(gu.id) as n,
                coalesce(bool_or(gu.player_id = (select player_id from s)), false) as solved
         from public.game_players gp
         left join public.guesses gu
           on gu.game_id = gp.game_id and gu.uid = gp.uid and gu.round = (select round from g)
         where gp.game_id = p_game_id and gp.plays
         group by gp.uid
       )
  select count(*) > 0 and bool_and(solved or n >= (select max_guesses from g)) from per;
$$;

create function public.clean_nickname(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(left(regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g'), 20), '');
$$;

revoke execute on function public.max_players(), public.new_game_code(),
  public.round_is_done(uuid), public.clean_nickname(text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------- game functions

-- Host creates a multiplayer game. With p_player_id the host picked the secret (any
-- active player, whatever the difficulty) and spectates; otherwise it's random from the
-- difficulty pool and the host chooses whether to play.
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
declare
  v_uid uuid := auth.uid();
  v_nick text := public.clean_nickname(p_nickname);
  v_secret text;
  v_game uuid;
  v_code text;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;
  if p_difficulty not in ('easy', 'medium', 'hard') then
    raise exception 'Unknown difficulty %', p_difficulty using errcode = '22023';
  end if;
  if v_nick is null then
    raise exception 'Enter a nickname' using errcode = '22023';
  end if;

  if p_player_id is not null then
    select id into v_secret from public.players where id = p_player_id and active;
    if v_secret is null then
      raise exception 'Pick a player from the list' using errcode = '22023';
    end if;
  else
    v_secret := public.random_secret(p_difficulty);
  end if;

  v_code := public.new_game_code();
  insert into public.games (code, mode, host_uid, difficulty, status)
  values (v_code, 'multi', v_uid, p_difficulty, 'playing')
  returning id into v_game;

  insert into public.game_players (game_id, uid, nickname, is_host, plays)
  values (v_game, v_uid, v_nick, true, p_player_id is null and p_host_plays);

  perform public.freeze_secret(v_game, 1, v_secret);
  return jsonb_build_object('game_id', v_game, 'code', v_code);
end;
$$;

-- Join (or rejoin) a game by code. Rejoining keeps your guesses and updates your nickname.
create function public.join_game(p_code text, p_nickname text)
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

  select * into v_game from public.games
  where code = upper(trim(p_code)) and mode = 'multi'
  for update;
  if not found or v_game.expires_at < now() then
    raise exception 'No game with that code. Check the letters, or ask the host for a new one.' using errcode = 'P0002';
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

-- Same checks as before; now also locks the game row (so simultaneous last guesses
-- can't both miss that the round is over) and ends a multiplayer round once every
-- player is done.
create or replace function public.submit_guess(p_game_id uuid, p_player_id text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_game public.games;
  v_secret public.game_secrets;
  v_guess record;
  v_count int;
  v_solved boolean;
  r_conf text; r_div text; r_team text; r_pos text; r_num text; r_dir text;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;

  if not exists (
    select 1 from public.game_players where game_id = p_game_id and uid = v_uid and plays
  ) then
    raise exception 'You are not playing this round' using errcode = '42501';
  end if;

  select * into v_game from public.games where id = p_game_id for update;
  if v_game.status <> 'playing' then
    raise exception 'This round is over' using errcode = 'P0001';
  end if;

  select * into v_secret from public.game_secrets
  where game_id = p_game_id and round = v_game.round;

  select count(*), coalesce(bool_or(player_id = v_secret.player_id), false)
  into v_count, v_solved
  from public.guesses
  where game_id = p_game_id and round = v_game.round and uid = v_uid;

  if v_solved then
    raise exception 'You already found the player' using errcode = 'P0001';
  end if;
  if v_count >= v_game.max_guesses then
    raise exception 'No guesses left' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from public.guesses
    where game_id = p_game_id and round = v_game.round and uid = v_uid and player_id = p_player_id
  ) then
    raise exception 'You already guessed that player' using errcode = 'P0001';
  end if;

  select p.id, p.team, p.pos, p.num, t.conference, t.division into v_guess
  from public.players p
  join public.teams t on t.abbr = p.team
  where p.id = p_player_id and p.active;
  if not found then
    raise exception 'Pick a player from the list' using errcode = '22023';
  end if;

  r_conf := case when v_guess.conference = v_secret.conference then 'hit' else 'miss' end;
  r_div := case when v_guess.conference = v_secret.conference and v_guess.division = v_secret.division
                then 'hit' else 'miss' end;
  r_team := case when v_guess.team = v_secret.team then 'hit' else 'miss' end;
  r_pos := case when v_guess.pos = v_secret.pos then 'hit'
                when public.pos_group(v_guess.pos) = public.pos_group(v_secret.pos) then 'near'
                else 'miss' end;
  r_num := case when v_guess.num = v_secret.num then 'hit'
                when abs(v_guess.num - v_secret.num) <= 5 then 'near'
                else 'miss' end;
  r_dir := case when v_secret.num > v_guess.num then 'up'
                when v_secret.num < v_guess.num then 'down' end;

  insert into public.guesses (game_id, round, uid, guess_no, player_id, conf, div, team, pos, num, num_dir)
  values (p_game_id, v_game.round, v_uid, v_count + 1, p_player_id, r_conf, r_div, r_team, r_pos, r_num, r_dir);

  v_solved := p_player_id = v_secret.player_id;

  update public.games
  set last_activity_at = now(),
      expires_at = now() + interval '24 hours',
      status = case
        when mode = 'solo' and (v_solved or v_count + 1 >= max_guesses) then 'finished'
        when mode = 'multi' and public.round_is_done(p_game_id) then 'finished'
        else status
      end
  where id = p_game_id;

  return jsonb_build_object(
    'guess_no', v_count + 1,
    'player_id', p_player_id,
    'conf', r_conf, 'div', r_div, 'team', r_team, 'pos', r_pos, 'num', r_num, 'num_dir', r_dir,
    'solved', v_solved,
    'out', not v_solved and v_count + 1 >= v_game.max_guesses
  );
end;
$$;

-- Host starts the next round with the same code and group.
create function public.new_round(
  p_game_id uuid,
  p_difficulty text,
  p_player_id text default null,
  p_host_plays boolean default true
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_game public.games;
  v_secret text;
begin
  select * into v_game from public.games where id = p_game_id for update;
  if not found or v_game.host_uid is distinct from auth.uid() then
    raise exception 'Only the host can start a new round' using errcode = '42501';
  end if;
  if v_game.status <> 'finished' then
    raise exception 'Finish this round first' using errcode = 'P0001';
  end if;
  if p_difficulty not in ('easy', 'medium', 'hard') then
    raise exception 'Unknown difficulty %', p_difficulty using errcode = '22023';
  end if;

  if p_player_id is not null then
    select id into v_secret from public.players where id = p_player_id and active;
    if v_secret is null then
      raise exception 'Pick a player from the list' using errcode = '22023';
    end if;
  else
    v_secret := public.random_secret(p_difficulty);
  end if;

  perform public.freeze_secret(p_game_id, v_game.round + 1, v_secret);

  update public.game_players
  set plays = case when is_host then p_player_id is null and p_host_plays else true end
  where game_id = p_game_id;

  update public.games
  set round = round + 1, difficulty = p_difficulty, status = 'playing',
      last_activity_at = now(), expires_at = now() + interval '24 hours'
  where id = p_game_id;
end;
$$;

-- Everything a member's screen needs, in one call:
--   * the game (code, round, status, who hosts),
--   * every member with their guess colors for this round,
--   * guessed player ids only for your own guesses until the round is finished,
--   * the secret only once the round is finished.
create function public.get_scoreboard(p_game_id uuid)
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
        'uid', gp.uid,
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

-- Finds the game behind a code for someone who already belongs to it (rejoin after
-- a refresh). Returns null for non-members, so codes can't be used to peek at games.
create function public.my_game_for_code(p_code text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select g.id from public.games g
  join public.game_players gp on gp.game_id = g.id and gp.uid = auth.uid()
  where g.code = upper(trim(p_code)) and g.mode = 'multi' and g.expires_at > now();
$$;

revoke execute on function public.create_game(text, text, text, boolean), public.join_game(text, text),
  public.new_round(uuid, text, text, boolean), public.get_scoreboard(uuid), public.my_game_for_code(text)
  from public, anon;
grant execute on function public.create_game(text, text, text, boolean), public.join_game(text, text),
  public.new_round(uuid, text, text, boolean), public.get_scoreboard(uuid), public.my_game_for_code(text)
  to authenticated;

-- ---------------------------------------------------------------- realtime

-- Members hear about changes to their game's row (RLS limits it to members).
alter publication supabase_realtime add table public.games;
