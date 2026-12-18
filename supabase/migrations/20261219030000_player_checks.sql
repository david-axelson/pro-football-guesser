-- Content limits on roster data, so a tampered or broken nflverse file can't publish junk.
-- scripts/build_players.py checks the same rules before upserting; if a row still breaks
-- one, sync_players fails as a whole and yesterday's data stays.
alter table public.players
  add constraint players_id_format check (id ~ '^00-[0-9]{7}$'),
  add constraint players_name_length check (char_length(name) between 1 and 60),
  add constraint players_college_length check (college is null or char_length(college) <= 60);
