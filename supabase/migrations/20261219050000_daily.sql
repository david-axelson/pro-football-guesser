-- Daily puzzle: one secret player a day, the same for everyone, one try each.
--
-- * The day runs midnight to midnight US Central time. Puzzle #1 is 2026-12-18.
-- * Today's player is picked the first time anyone opens the puzzle, from starters at
--   QB, RB, WR, TE, DE, DT, LB, CB and S (no linemen or kickers), and isn't repeated
--   within a year. Their attributes are frozen when picked, so everyone gets the same
--   answer all day whatever roster moves happen.
-- * Each player's attempt is an ordinary game row (mode 'daily'), so guesses, give up
--   and the reveal use the same server functions as solo. One per player per day.
-- * daily_puzzles is unreadable by clients, like game_secrets.

alter table public.games drop constraint games_mode_check;
alter table public.games add constraint games_mode_check check (mode in ('solo', 'multi', 'daily'));
alter table public.games add column daily_day date;
create unique index games_daily_once on public.games (host_uid, daily_day) where mode = 'daily';

create table public.daily_puzzles (
  day date primary key,
  number int not null unique,
  player_id text not null,
  name text not null,
  team text not null,
  pos text not null,
  num int not null,
  conference text not null,
  division text not null,
  college text,
  created_at timestamptz not null default now()
);
alter table public.daily_puzzles enable row level security;
revoke all on public.daily_puzzles from public, anon, authenticated;

-- Today's date in US Central time.
create function public.daily_today()
returns date language sql stable set search_path = ''
as $$ select (now() at time zone 'America/Chicago')::date $$;

create function public.daily_number(p_day date)
returns int language sql immutable set search_path = ''
as $$ select (p_day - date '2026-12-18') + 1 $$;

-- The puzzle for a day, picking and freezing its player the first time it's asked for.
create function public.daily_puzzle_for(p_day date)
returns public.daily_puzzles
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v public.daily_puzzles;
  v_pick text;
begin
  select * into v from public.daily_puzzles where day = p_day;
  if found then
    return v;
  end if;

  select p.id into v_pick from public.players p
  where p.active and p.tier = 1 and p.pos in ('QB', 'RB', 'WR', 'TE', 'DE', 'DT', 'LB', 'CB', 'S')
    and p.id not in (select player_id from public.daily_puzzles where day > p_day - 365)
  order by random() limit 1;
  if v_pick is null then
    raise exception 'No player available for today''s puzzle. Try again later.' using errcode = 'P0001';
  end if;

  -- Two people opening a new day at once: the first insert wins, the second reads it.
  insert into public.daily_puzzles (day, number, player_id, name, team, pos, num, conference, division, college)
  select p_day, public.daily_number(p_day), p.id, p.name, p.team, p.pos, p.num, t.conference, t.division, p.college
  from public.players p join public.teams t on t.abbr = p.team
  where p.id = v_pick
  on conflict (day) do nothing;

  select * into v from public.daily_puzzles where day = p_day;
  return v;
end;
$$;

-- Opens (or reopens) today's puzzle for this player. Returns the game to play plus the
-- puzzle number and when the next one starts. Nothing about the answer.
create function public.start_daily()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := public.daily_today();
  v_puzzle public.daily_puzzles;
  v_game uuid;
begin
  if v_uid is null then
    raise exception 'Sign in first' using errcode = '28000';
  end if;
  v_puzzle := public.daily_puzzle_for(v_day);

  select id into v_game from public.games
  where host_uid = v_uid and mode = 'daily' and daily_day = v_day;

  if v_game is null then
    insert into public.games (mode, host_uid, difficulty, status, daily_day)
    values ('daily', v_uid, 'medium', 'playing', v_day)
    on conflict (host_uid, daily_day) where mode = 'daily' do nothing
    returning id into v_game;

    if v_game is null then
      -- Opened in two tabs at once; the other tab made it.
      select id into v_game from public.games
      where host_uid = v_uid and mode = 'daily' and daily_day = v_day;
    else
      insert into public.game_players (game_id, uid, is_host, plays) values (v_game, v_uid, true, true);
      insert into public.game_secrets (game_id, round, player_id, name, team, pos, num, conference, division, college)
      values (v_game, 1, v_puzzle.player_id, v_puzzle.name, v_puzzle.team, v_puzzle.pos, v_puzzle.num,
              v_puzzle.conference, v_puzzle.division, v_puzzle.college);
    end if;
  end if;

  return jsonb_build_object(
    'game_id', v_game,
    'day', v_day,
    'number', v_puzzle.number,
    'next_at', ((v_day + 1)::timestamp at time zone 'America/Chicago')
  );
end;
$$;

revoke execute on function public.daily_today(), public.daily_number(date), public.daily_puzzle_for(date)
  from public, anon, authenticated;
revoke execute on function public.start_daily() from public, anon;
grant execute on function public.start_daily() to authenticated;

-- Daily games finish like solo games: when you solve it or run out of guesses.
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
        when mode in ('solo', 'daily') and (v_solved or v_count + 1 >= max_guesses) then 'finished'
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
