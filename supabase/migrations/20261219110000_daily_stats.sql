-- Daily usage totals for the owner's morning summary (a GitHub Action reads them).
-- Counts only: nothing here says what any one person did, and nothing is readable
-- by players. The hourly cleanup deletes games a day after their last activity,
-- so totals are saved before that happens:
--   * Daily puzzle numbers come from a snapshot taken just after midnight Central.
--   * Solo and multiplayer games are counted as they start (a new solo game deletes
--     the player's previous one, so a midnight count would miss most of them).
--   * Distinct players are tracked per day and the ids dropped once counted.

-- Running counters, by Central day: solo, multi (games hosted), multi_join (friends who joined).
create table public.activity_counts (
  day date not null,
  kind text not null check (kind in ('daily', 'solo', 'multi', 'multi_join')),
  n int not null default 0,
  primary key (day, kind)
);

-- Who played on a day, so players are counted once however many games they start.
-- Rows are deleted after the day's snapshot.
create table public.active_players (
  day date not null,
  uid uuid not null,
  primary key (day, uid)
);

create table public.daily_stats (
  day date primary key,
  easy_started int not null,
  easy_finished int not null,
  easy_solved int not null,
  easy_avg_guesses numeric(4, 2),        -- among solves; null when nobody solved
  hard_started int not null,
  hard_finished int not null,
  hard_solved int not null,
  hard_avg_guesses numeric(4, 2),
  solo_games int not null,
  multi_games int not null,
  multi_joins int not null,
  players int not null,                  -- distinct browsers that started or joined a game
  new_players int not null,              -- of those, first seen that day
  new_visitors int not null,             -- browsers first seen that day, played or not
  taken_at timestamptz not null default now()
);

alter table public.activity_counts enable row level security;
alter table public.active_players enable row level security;
alter table public.daily_stats enable row level security;
revoke all on public.activity_counts, public.active_players, public.daily_stats from anon, authenticated;
grant select on public.daily_stats to service_role;

-- Counting must never get in the way of a game starting, so any error is swallowed.
create function public.note_activity(p_kind text, p_uid uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_day date := public.daily_today();
begin
  insert into public.activity_counts (day, kind, n) values (v_day, p_kind, 1)
  on conflict (day, kind) do update set n = public.activity_counts.n + 1;
  insert into public.active_players (day, uid) values (v_day, p_uid)
  on conflict do nothing;
exception when others then
  raise warning 'note_activity failed: %', sqlerrm;
end;
$$;

create function public.note_game_started()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.note_activity(new.mode, new.host_uid);
  return null;
end;
$$;

create function public.note_player_joined()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not new.is_host then
    perform public.note_activity('multi_join', new.uid);
  end if;
  return null;
end;
$$;

create trigger games_note_started after insert on public.games
  for each row execute function public.note_game_started();
create trigger game_players_note_joined after insert on public.game_players
  for each row execute function public.note_player_joined();

-- Saves one day's totals. The first snapshot of a day wins, so running it twice is harmless.
create function public.snapshot_daily_stats(p_day date)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  insert into public.daily_stats (
    day,
    easy_started, easy_finished, easy_solved, easy_avg_guesses,
    hard_started, hard_finished, hard_solved, hard_avg_guesses,
    solo_games, multi_games, multi_joins,
    players, new_players, new_visitors
  )
  with d as (
    select g.difficulty as mode,
           g.status = 'finished' as finished,
           w.guess_no as solved_in
    from public.games g
    left join lateral (
      select gu.guess_no
      from public.guesses gu
      join public.game_secrets s
        on s.game_id = gu.game_id and s.round = gu.round and s.player_id = gu.player_id
      where gu.game_id = g.id
      limit 1
    ) w on true
    where g.mode = 'daily' and g.daily_day = p_day
  ),
  c as (
    select kind, n from public.activity_counts where day = p_day
  ),
  a as (
    select ap.uid, u.created_at
    from public.active_players ap
    left join auth.users u on u.id = ap.uid
    where ap.day = p_day
  )
  select
    p_day,
    (select count(*) from d where mode = 'easy'),
    (select count(*) from d where mode = 'easy' and finished),
    (select count(solved_in) from d where mode = 'easy'),
    (select round(avg(solved_in), 2) from d where mode = 'easy'),
    (select count(*) from d where mode = 'hard'),
    (select count(*) from d where mode = 'hard' and finished),
    (select count(solved_in) from d where mode = 'hard'),
    (select round(avg(solved_in), 2) from d where mode = 'hard'),
    coalesce((select n from c where kind = 'solo'), 0),
    coalesce((select n from c where kind = 'multi'), 0),
    coalesce((select n from c where kind = 'multi_join'), 0),
    (select count(*) from a),
    (select count(*) from a where (a.created_at at time zone 'America/Chicago')::date = p_day),
    (select count(*) from auth.users u where (u.created_at at time zone 'America/Chicago')::date = p_day)
  on conflict (day) do nothing;

  delete from public.active_players where day <= p_day;
  delete from public.activity_counts where day < p_day - 30;
end;
$$;

revoke execute on function public.note_activity(text, uuid), public.note_game_started(),
  public.note_player_joined(), public.snapshot_daily_stats(date)
  from public, anon, authenticated;

-- Just after midnight Central: 05:05 UTC in summer (CDT), 06:05 UTC in winter (CST).
-- The other run each night re-snapshots a day already saved, which does nothing.
-- Both land before the hourly cleanup at :17, so yesterday's daily games are all still there.
select cron.schedule(
  'pfg-daily-stats',
  '5 5,6 * * *',
  $$select public.snapshot_daily_stats(public.daily_today() - 1)$$
);
