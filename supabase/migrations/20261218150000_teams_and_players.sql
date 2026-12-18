-- Teams and players: the reference data every game reads.
-- Both are readable by everyone. Only the daily data job writes players, through sync_players().

create table public.teams (
  abbr text primary key,
  name text not null,
  conference text not null check (conference in ('AFC', 'NFC')),
  division text not null check (division in ('East', 'North', 'South', 'West'))
);

insert into public.teams (abbr, name, conference, division) values
  ('ARI', 'Arizona Cardinals', 'NFC', 'West'),
  ('ATL', 'Atlanta Falcons', 'NFC', 'South'),
  ('BAL', 'Baltimore Ravens', 'AFC', 'North'),
  ('BUF', 'Buffalo Bills', 'AFC', 'East'),
  ('CAR', 'Carolina Panthers', 'NFC', 'South'),
  ('CHI', 'Chicago Bears', 'NFC', 'North'),
  ('CIN', 'Cincinnati Bengals', 'AFC', 'North'),
  ('CLE', 'Cleveland Browns', 'AFC', 'North'),
  ('DAL', 'Dallas Cowboys', 'NFC', 'East'),
  ('DEN', 'Denver Broncos', 'AFC', 'West'),
  ('DET', 'Detroit Lions', 'NFC', 'North'),
  ('GB', 'Green Bay Packers', 'NFC', 'North'),
  ('HOU', 'Houston Texans', 'AFC', 'South'),
  ('IND', 'Indianapolis Colts', 'AFC', 'South'),
  ('JAX', 'Jacksonville Jaguars', 'AFC', 'South'),
  ('KC', 'Kansas City Chiefs', 'AFC', 'West'),
  ('LA', 'Los Angeles Rams', 'NFC', 'West'),
  ('LAC', 'Los Angeles Chargers', 'AFC', 'West'),
  ('LV', 'Las Vegas Raiders', 'AFC', 'West'),
  ('MIA', 'Miami Dolphins', 'AFC', 'East'),
  ('MIN', 'Minnesota Vikings', 'NFC', 'North'),
  ('NE', 'New England Patriots', 'AFC', 'East'),
  ('NO', 'New Orleans Saints', 'NFC', 'South'),
  ('NYG', 'New York Giants', 'NFC', 'East'),
  ('NYJ', 'New York Jets', 'AFC', 'East'),
  ('PHI', 'Philadelphia Eagles', 'NFC', 'East'),
  ('PIT', 'Pittsburgh Steelers', 'AFC', 'North'),
  ('SEA', 'Seattle Seahawks', 'NFC', 'West'),
  ('SF', 'San Francisco 49ers', 'NFC', 'West'),
  ('TB', 'Tampa Bay Buccaneers', 'NFC', 'South'),
  ('TEN', 'Tennessee Titans', 'AFC', 'South'),
  ('WAS', 'Washington Commanders', 'NFC', 'East');

create table public.players (
  id text primary key,                      -- nflverse gsis_id; never a list position
  name text not null,
  team text not null references public.teams (abbr),
  pos text not null check (pos in ('QB','RB','WR','TE','OT','G','C','DE','DT','LB','CB','S','K','P','LS')),
  num int not null check (num between 0 and 99),
  tier int not null check (tier in (1, 2, 3)),  -- 1 starter, 2 backup, 3 other
  college text,
  years_exp int,
  active boolean not null default true,     -- false once a player drops off the rosters; kept so old games still resolve
  updated_at timestamptz not null default now()
);

create index players_active_team_idx on public.players (active, team);

alter table public.teams enable row level security;
alter table public.players enable row level security;

create policy "Anyone can read teams" on public.teams for select using (true);
create policy "Anyone can read players" on public.players for select using (true);

-- Clients read only; writes go through the data job.
grant select on public.teams, public.players to anon, authenticated;
revoke insert, update, delete, truncate on public.teams, public.players from anon, authenticated;

-- Called once a day by scripts/upsert_players.py with the full validated player list.
-- Upserts every player in the list and marks anyone missing from it inactive, in one transaction.
create function public.sync_players(payload jsonb)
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
    and id not in (select p->>'id' from jsonb_array_elements(payload) as p);
  get diagnostics deactivated = row_count;

  return jsonb_build_object('upserted', upserted, 'deactivated', deactivated);
end;
$$;

revoke execute on function public.sync_players(jsonb) from public, anon, authenticated;
grant execute on function public.sync_players(jsonb) to service_role;
