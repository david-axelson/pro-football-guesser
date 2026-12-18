-- Games, frozen secrets, players in a game, and guesses.
--
-- Rules this schema enforces:
-- * The secret player never reaches a guesser's browser before the reveal.
--   game_secrets has RLS on, no policies, and no grants: only the security-definer
--   functions below read it, and get_reveal() returns it only once the round is finished.
-- * The secret is a frozen snapshot taken when the round starts, so daily roster updates
--   can't change an answer mid-round. Guessed players are compared using their current data.
-- * Clients never write these tables directly; every change goes through a function.
--
-- Milestone 3 uses one-person games (solo). Milestone 4 adds codes, joining and the
-- live scoreboard on top of the same tables.

-- ---------------------------------------------------------------- tables

create table public.games (
  id uuid primary key default gen_random_uuid(),
  code text unique,                         -- 4-letter join code; null for solo games
  mode text not null default 'solo' check (mode in ('solo', 'multi')),
  host_uid uuid not null,
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  status text not null default 'playing' check (status in ('lobby', 'playing', 'finished')),
  round int not null default 1,
  max_guesses int not null default 8,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours'
);

create table public.game_secrets (
  game_id uuid not null references public.games (id) on delete cascade,
  round int not null,
  player_id text not null references public.players (id),
  name text not null,
  team text not null,
  pos text not null,
  num int not null,
  conference text not null,
  division text not null,
  college text,
  created_at timestamptz not null default now(),
  primary key (game_id, round)
);

create table public.game_players (
  game_id uuid not null references public.games (id) on delete cascade,
  uid uuid not null,
  nickname text not null default 'Player',
  is_host boolean not null default false,
  plays boolean not null default true,      -- false for a host who picked the player and spectates
  joined_at timestamptz not null default now(),
  primary key (game_id, uid)
);

create table public.guesses (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.games (id) on delete cascade,
  round int not null,
  uid uuid not null,
  guess_no int not null,
  player_id text not null references public.players (id),
  conf text not null check (conf in ('hit', 'miss')),
  div text not null check (div in ('hit', 'miss')),
  team text not null check (team in ('hit', 'miss')),
  pos text not null check (pos in ('hit', 'near', 'miss')),
  num text not null check (num in ('hit', 'near', 'miss')),
  num_dir text check (num_dir in ('up', 'down')),   -- secret's number is higher (up) or lower (down)
  created_at timestamptz not null default now(),
  unique (game_id, round, uid, guess_no),
  unique (game_id, round, uid, player_id)
);

create index guesses_game_round_idx on public.guesses (game_id, round);
create index game_players_uid_idx on public.game_players (uid);
create index games_expires_idx on public.games (expires_at);

-- ---------------------------------------------------------------- access

alter table public.games enable row level security;
alter table public.game_secrets enable row level security;
alter table public.game_players enable row level security;
alter table public.guesses enable row level security;

revoke all on public.games, public.game_secrets, public.game_players, public.guesses
  from anon, authenticated;

-- True when the signed-in user has joined the game. Security definer so the
-- game_players policy can use it without recursing into its own policy.
create function public.is_game_member(p_game_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.game_players
    where game_id = p_game_id and uid = (select auth.uid())
  );
$$;

grant select on public.games, public.game_players to authenticated;
grant select on public.guesses to authenticated;

create policy "Members can read their games" on public.games
  for select to authenticated using (public.is_game_member(id));

create policy "Members can read who is in their games" on public.game_players
  for select to authenticated using (public.is_game_member(game_id));

-- Your own guesses only. Milestone 4 adds a colors-only scoreboard for other players.
create policy "Players can read their own guesses" on public.guesses
  for select to authenticated using (uid = (select auth.uid()));

-- game_secrets: no grants and no policies, so no client can read it.

-- ---------------------------------------------------------------- helpers

create function public.pos_group(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p in ('WR', 'TE') then 'REC'
    when p in ('OT', 'G', 'C') then 'OL'
    when p in ('DE', 'DT') then 'DL'
    when p in ('CB', 'S') then 'DB'
    when p in ('K', 'P', 'LS') then 'ST'
    else p                                  -- QB, RB and LB are groups of one
  end;
$$;

-- Picks a random active player from the difficulty's pool.
create function public.random_secret(p_difficulty text)
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select id from public.players
  where active
    and case p_difficulty
      when 'easy' then tier = 1 and pos in ('QB', 'RB', 'WR', 'TE')
      when 'medium' then tier = 1 and pos <> 'LS'
      else true
    end
  order by random()
  limit 1;
$$;

-- Freezes a player's current attributes as the secret for a game round.
create function public.freeze_secret(p_game_id uuid, p_round int, p_player_id text)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  insert into public.game_secrets (game_id, round, player_id, name, team, pos, num, conference, division, college)
  select p_game_id, p_round, p.id, p.name, p.team, p.pos, p.num, t.conference, t.division, p.college
  from public.players p
  join public.teams t on t.abbr = p.team
  where p.id = p_player_id;
$$;

revoke execute on function public.pos_group(text), public.random_secret(text),
  public.freeze_secret(uuid, int, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- game functions

-- Starts a solo game for the signed-in user with a random secret from the difficulty pool.
create function public.create_solo_game(p_difficulty text default 'medium')
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_game uuid;
  v_secret text;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;
  if p_difficulty not in ('easy', 'medium', 'hard') then
    raise exception 'Unknown difficulty %', p_difficulty using errcode = '22023';
  end if;

  v_secret := public.random_secret(p_difficulty);
  if v_secret is null then
    raise exception 'No players available for %', p_difficulty;
  end if;

  insert into public.games (mode, host_uid, difficulty, status)
  values ('solo', v_uid, p_difficulty, 'playing')
  returning id into v_game;

  insert into public.game_players (game_id, uid, is_host, plays)
  values (v_game, v_uid, true, true);

  perform public.freeze_secret(v_game, 1, v_secret);
  return v_game;
end;
$$;

-- Checks one guess against the frozen secret. Returns the tile results only,
-- plus whether the player has now solved it or run out of guesses.
create function public.submit_guess(p_game_id uuid, p_player_id text)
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

  -- Lock this player's membership row so two quick taps can't both count as the same guess number.
  perform 1 from public.game_players
  where game_id = p_game_id and uid = v_uid and plays
  for update;
  if not found then
    raise exception 'You are not playing in this game' using errcode = '42501';
  end if;

  select * into v_game from public.games where id = p_game_id;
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
      -- A solo round ends as soon as its one player solves it or runs out.
      status = case when mode = 'solo' and (v_solved or v_count + 1 >= max_guesses)
                    then 'finished' else status end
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

-- Ends the current round early (the host's "end round", or "give up" in solo).
create function public.end_round(p_game_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.games
  set status = 'finished', last_activity_at = now(), expires_at = now() + interval '24 hours'
  where id = p_game_id and host_uid = auth.uid() and status = 'playing';
  if not found then
    raise exception 'Only the host can end a round that is in progress' using errcode = '42501';
  end if;
end;
$$;

-- The secret player, but only to members and only once the round is finished.
create function public.get_reveal(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game public.games;
  v_secret public.game_secrets;
begin
  if not public.is_game_member(p_game_id) then
    raise exception 'You are not in this game' using errcode = '42501';
  end if;
  select * into v_game from public.games where id = p_game_id;
  if v_game.status <> 'finished' then
    raise exception 'The round is still going' using errcode = 'P0001';
  end if;
  select * into v_secret from public.game_secrets where game_id = p_game_id and round = v_game.round;
  return jsonb_build_object(
    'player_id', v_secret.player_id, 'name', v_secret.name, 'team', v_secret.team,
    'pos', v_secret.pos, 'num', v_secret.num, 'conference', v_secret.conference,
    'division', v_secret.division, 'college', v_secret.college
  );
end;
$$;

revoke execute on function public.create_solo_game(text), public.submit_guess(uuid, text),
  public.end_round(uuid), public.get_reveal(uuid), public.is_game_member(uuid)
  from public, anon;
grant execute on function public.create_solo_game(text), public.submit_guess(uuid, text),
  public.end_round(uuid), public.get_reveal(uuid), public.is_game_member(uuid)
  to authenticated;
