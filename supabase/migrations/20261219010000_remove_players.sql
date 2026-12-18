-- Second round of fixes from the code review.
--
-- * The host can remove a player from a game. Their guesses go with them, they can't
--   rejoin with the same code, and if everyone left is done the round ends.
-- * random_secret() raises an error instead of returning nothing when no player fits,
--   so a round can never start without a secret.
-- * The daily sync keeps the secret of any round in progress active, so a roster move
--   can't make the answer unguessable mid-round. (It's deactivated by the next sync.)
-- * submit_guess() checks that you play this round after locking the game, not before.

-- ---------------------------------------------------------------- removing players

-- A short per-game handle for each member, so the host can say who to remove without
-- the scoreboard exposing user ids.
alter table public.game_players add column seat bigint generated always as identity;

-- People the host removed. Nobody can read or write it directly.
create table public.game_bans (
  game_id uuid not null references public.games (id) on delete cascade,
  uid uuid not null,
  primary key (game_id, uid)
);
alter table public.game_bans enable row level security;
revoke all on public.game_bans from public, anon, authenticated;

create function public.remove_player(p_game_id uuid, p_seat bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_game public.games;
  v_uid uuid;
begin
  select * into v_game from public.games where id = p_game_id for update;
  if not found or v_game.mode <> 'multi' or v_game.host_uid is distinct from auth.uid() then
    raise exception 'Only the host can remove players' using errcode = '42501';
  end if;

  select uid into v_uid from public.game_players where game_id = p_game_id and seat = p_seat;
  if v_uid is null then
    raise exception 'That player already left' using errcode = 'P0002';
  end if;
  if v_uid = v_game.host_uid then
    raise exception 'You can''t remove yourself' using errcode = 'P0001';
  end if;

  delete from public.guesses where game_id = p_game_id and uid = v_uid;
  delete from public.game_players where game_id = p_game_id and uid = v_uid;
  insert into public.game_bans (game_id, uid) values (p_game_id, v_uid) on conflict do nothing;

  -- Touching the row also tells everyone's screen to refresh.
  update public.games
  set last_activity_at = now(),
      expires_at = now() + interval '24 hours',
      status = case when status = 'playing' and public.round_is_done(p_game_id) then 'finished' else status end
  where id = p_game_id;
end;
$$;
revoke execute on function public.remove_player(uuid, bigint) from public, anon;
grant execute on function public.remove_player(uuid, bigint) to authenticated;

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

  if exists (select 1 from public.game_bans where game_id = v_game.id and uid = v_uid) then
    raise exception 'The host removed you from this game.' using errcode = 'P0001';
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
  if exists (select 1 from public.game_bans where game_id = p_game_id and uid = v_uid) then
    raise exception 'The host removed you from this game' using errcode = '42501';
  end if;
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
        'seat', gp.seat,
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

-- ---------------------------------------------------------------- edge cases

create or replace function public.random_secret(p_difficulty text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  select id into v_id from public.players
  where active
    and case p_difficulty
      when 'easy' then tier = 1 and pos in ('QB', 'RB', 'WR', 'TE')
      when 'medium' then tier = 1 and pos <> 'LS'
      else true
    end
  order by random()
  limit 1;
  if v_id is null then
    raise exception 'No players available for %. Try again later.', p_difficulty using errcode = 'P0001';
  end if;
  return v_id;
end;
$$;
revoke execute on function public.random_secret(text) from public, anon, authenticated;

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

  -- Lock the game first, so the check below sees a new round or a removal that
  -- committed a moment ago.
  select * into v_game from public.games where id = p_game_id for update;
  if not exists (
    select 1 from public.game_players where game_id = p_game_id and uid = v_uid and plays
  ) then
    raise exception 'You are not playing this round' using errcode = '42501';
  end if;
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

create or replace function public.sync_players(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  upserted int;
  deactivated int;
begin
  if jsonb_typeof(payload) <> 'array' or jsonb_array_length(payload) < 1500 then
    raise exception 'sync_players: expected an array of at least 1500 players';
  end if;

  insert into public.players (id, name, team, pos, num, tier, college, years_exp, active, updated_at)
  select p.id, p.name, p.team, p.pos, p.num, p.tier, p.college, p.years_exp, true, now()
  from jsonb_to_recordset(payload)
    as p(id text, name text, team text, pos text, num int, tier int, college text, years_exp int)
  on conflict (id) do update set
    name = excluded.name,
    team = excluded.team,
    pos = excluded.pos,
    num = excluded.num,
    tier = excluded.tier,
    college = excluded.college,
    years_exp = excluded.years_exp,
    active = true,
    updated_at = now();
  get diagnostics upserted = row_count;

  update public.players
  set active = false, updated_at = now()
  where active
    and id not in (select p->>'id' from jsonb_array_elements(payload) as p)
    -- keep the answer of any round in progress guessable
    and id not in (
      select s.player_id from public.game_secrets s
      join public.games g on g.id = s.game_id and g.round = s.round
      where g.status = 'playing'
    );
  get diagnostics deactivated = row_count;

  return jsonb_build_object('upserted', upserted, 'deactivated', deactivated);
end;
$$;
