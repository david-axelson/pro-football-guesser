-- Daily puzzle in two modes, each with its own player and one try per player per day.
--
-- * Easy (the default): starters at QB, RB, WR and TE. No repeat within 120 days.
-- * Hard: starters at QB, RB, WR, TE, DE, DT, LB, CB and S. No repeat within a year.
--   Puzzles made before this change were drawn from this pool, so they become Hard.
-- * The two modes never use the same player on the same day.
-- * A daily game's mode is stored in games.difficulty ('easy' or 'hard').

alter table public.daily_puzzles add column mode text not null default 'hard' check (mode in ('easy', 'hard'));
alter table public.daily_puzzles alter column mode drop default;
alter table public.daily_puzzles drop constraint daily_puzzles_pkey;
alter table public.daily_puzzles drop constraint daily_puzzles_number_key;
alter table public.daily_puzzles add primary key (day, mode);
alter table public.daily_puzzles add constraint daily_puzzles_number_mode_key unique (number, mode);

update public.games set difficulty = 'hard' where mode = 'daily';
drop index public.games_daily_once;
create unique index games_daily_once on public.games (host_uid, daily_day, difficulty) where mode = 'daily';

drop function public.start_daily();
drop function public.daily_puzzle_for(date);

-- The puzzle for a day and mode, picking and freezing its player the first time it's asked for.
create function public.daily_puzzle_for(p_day date, p_mode text)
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
  select * into v from public.daily_puzzles where day = p_day and mode = p_mode;
  if found then
    return v;
  end if;

  select p.id into v_pick from public.players p
  where p.active and p.tier = 1
    and p.pos = any (case p_mode
      when 'easy' then array['QB', 'RB', 'WR', 'TE']
      else array['QB', 'RB', 'WR', 'TE', 'DE', 'DT', 'LB', 'CB', 'S'] end)
    -- not this mode's recent answers
    and p.id not in (
      select player_id from public.daily_puzzles
      where mode = p_mode and day > p_day - (case p_mode when 'easy' then 120 else 365 end)
    )
    -- not the other mode's answer today
    and p.id not in (select player_id from public.daily_puzzles where day = p_day)
  order by random() limit 1;
  if v_pick is null then
    raise exception 'No player available for today''s puzzle. Try again later.' using errcode = 'P0001';
  end if;

  -- Two people opening a new day at once: the first insert wins, the second reads it.
  insert into public.daily_puzzles (day, mode, number, player_id, name, team, pos, num, conference, division, college)
  select p_day, p_mode, public.daily_number(p_day), p.id, p.name, p.team, p.pos, p.num, t.conference, t.division, p.college
  from public.players p join public.teams t on t.abbr = p.team
  where p.id = v_pick
  on conflict (day, mode) do nothing;

  select * into v from public.daily_puzzles where day = p_day and mode = p_mode;
  return v;
end;
$$;

-- Opens (or reopens) today's puzzle in a mode for this player. Nothing about the answer.
create function public.start_daily(p_mode text default 'easy')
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
  if p_mode not in ('easy', 'hard') then
    raise exception 'Unknown mode %', p_mode using errcode = '22023';
  end if;
  v_puzzle := public.daily_puzzle_for(v_day, p_mode);

  select id into v_game from public.games
  where host_uid = v_uid and mode = 'daily' and daily_day = v_day and difficulty = p_mode;

  if v_game is null then
    insert into public.games (mode, host_uid, difficulty, status, daily_day)
    values ('daily', v_uid, p_mode, 'playing', v_day)
    on conflict (host_uid, daily_day, difficulty) where mode = 'daily' do nothing
    returning id into v_game;

    if v_game is null then
      -- Opened in two tabs at once; the other tab made it.
      select id into v_game from public.games
      where host_uid = v_uid and mode = 'daily' and daily_day = v_day and difficulty = p_mode;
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
    'mode', p_mode,
    'number', v_puzzle.number,
    'next_at', ((v_day + 1)::timestamp at time zone 'America/Chicago')
  );
end;
$$;

revoke execute on function public.daily_puzzle_for(date, text) from public, anon, authenticated;
revoke execute on function public.start_daily(text) from public, anon;
grant execute on function public.start_daily(text) to authenticated;
