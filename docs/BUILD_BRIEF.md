# Pro Football Guesser — build brief

A web game where one person picks a pro football player and friends try to guess who it is from their own phones, Jackbox-style, by entering a short game code. Each guess reveals whether the **conference, division, team, and position** match, plus **higher/lower** on jersey number.

This brief is the hand-off from a planning session. `prototype/index.html` is a working single-player version of the game: use it as the reference for gameplay, comparison rules, and look and feel. `scripts/build_players.py` already builds a validated player list from nflverse.

---

## 0. First step: get the repo onto GitHub

The GitHub repo `david-axelson/pro-football-guesser` exists and is empty. These starter files were delivered as a zip, not pushed.

1. In the unzipped folder: `git init -b main`, `git remote add origin https://github.com/david-axelson/pro-football-guesser.git`
2. Commit the starter files ("Starter: build brief, prototype, player data script") and push to `main`.
3. From then on, work locally and push from this machine. Use short-lived branches for bigger milestones if helpful; small changes can go straight to `main`.

---

## 1. Decisions already made

| Area | Decision |
| --- | --- |
| Code | GitHub: `david-axelson/pro-football-guesser` (public) |
| Backend | Supabase: Postgres, Realtime, anonymous auth, RPC functions. Its own project, `pro-football-guesser`. |
| Hosting | Vercel, auto-deploys from `main` |
| Name | "Pro Football Guesser". No "NFL" in the name, domain, or branding. |
| Data | nflverse rosters + depth charts, refreshed daily by a GitHub Action |
| Security posture | Casual friends game. No accounts or passwords. The secret player must still never be sent to guessers' browsers. |

**Front end:** Vite + TypeScript. Keep it light: vanilla TS or Preact is plenty. Mobile-first, since most players will be on phones.

---

## 2. Gameplay

### Comparison rules (match the prototype)
- **Conference:** green if same (AFC/NFC).
- **Division:** green only if same conference *and* same division (East/North/South/West).
- **Team:** green if same team.
- **Position:** green if exact. Yellow if same position group:
  `QB` | `RB` | `WR, TE` | `OT, G, C` | `DE, DT` | `LB` | `CB, S` | `K, P, LS`
- **Number:** green if exact; yellow if within 5. Always show ▲ higher / ▼ lower when not exact.
- **8 guesses** per player per game. Guesses must be real players picked from the search list. No repeats.

### Positions
`QB, RB, WR, TE, OT, G, C, DE, DT, LB, CB, S, K, P, LS` (mapping in `scripts/build_players.py`).

### Search box (important)
The audience includes people who don't know many players. Autocomplete matches on name **and** team name/abbreviation **and** position (e.g. "cowboys qb"), accent-insensitive. Each suggestion shows team, position, and number. Rank starters first. Keyboard and tap friendly.

### Difficulty (secret player pool)
- **Easy:** starting QB, RB, WR, TE (`tier = 1` and skill positions)
- **Medium (default):** any starter (`tier = 1`), excluding long snappers
- **Hard:** anyone on a roster

The guessable list is always the full roster, whatever the difficulty.

### Modes
1. **Multiplayer with a game code (the main feature).**
2. **Solo** (random player, no code). Cheap to keep and good for testing. It can call the same server functions with a one-person game.

---

## 3. Multiplayer flow

1. **Host creates a game.** Picks difficulty, then either searches for a specific player or taps "random." The host gets a **5-letter code** and a shareable link (`/g/ABCDE`). (Codes were 4 letters before the security review; wrong codes are limited to 20 an hour per player, and a host can run at most 5 games at once.)
   - Code alphabet excludes look-alikes (no I, O, 0, 1). Uppercase only; input is case-insensitive.
   - The host chooses whether to play too. If the host picked the player, they spectate.
2. **Friends join** by entering the code (or opening the link) plus a nickname. No accounts.
3. **Everyone guesses independently** on their own device. Each guess is checked **on the server**, which returns only the tile results.
4. **Live scoreboard** for everyone: each player's nickname, guess count, solved or not, and their tile colors (colors only, not the guessed names, so people can't copy each other). Updates in real time.
5. **Round ends** when everyone has solved it or run out, or when the host ends it. Then the secret player is revealed to all, along with everyone's full guess lists.
6. **Play again:** host starts a new round with the same code and group.
7. **Rejoin:** refresh or a locked phone puts you back in the same game with your guesses intact. Store the code + player id in localStorage and lean on the anonymous Supabase session.
8. **Expiry:** games expire 24 hours after the last activity. Codes of expired games can be reused.

---

## 4. Supabase design (suggested; adjust as needed)

### Identity
Use **Supabase anonymous sign-ins**, so every device gets an `auth.uid()` with no account. Nicknames live in `game_players`.

### Tables
- `players`: `id text pk` (nflverse gsis_id), `name`, `team`, `pos`, `num int`, `tier int`, `college`, `years_exp`, `active bool`, `updated_at`. Readable by everyone. Written only by the data job (service role).
- `teams`: `abbr pk`, `name`, `conference`, `division`. Static seed from `data/teams.json`.
- `games`: `id uuid pk`, `code text unique`, `host_uid uuid`, `difficulty`, `status` (`lobby | playing | finished`), `round int`, `created_at`, `last_activity_at`, `expires_at`.
- `game_secrets`: `game_id`, `round`, plus a **frozen snapshot** of the secret player: `player_id`, `name`, `team`, `pos`, `num`, `conference`, `division`. **No client can select from this table** (RLS denies all; only security-definer functions read it).
- `game_players`: `game_id`, `uid`, `nickname`, `is_host`, `joined_at`.
- `guesses`: `game_id`, `round`, `uid`, `guess_no`, `player_id`, and the **result** columns (`conf`, `div`, `team`, `pos`, `num` as `hit | near | miss`, and `num_dir` as `up | down | null`), `created_at`.

### Why freeze the secret
The roster updates daily. A trade or number change must not change the answer in the middle of a round. Store the secret's attributes as they were when the round started, and compare guesses against that snapshot. (Compare the *guessed* player using their current data; that's what's on the guesser's screen.)

### RPC functions (security definer)
- `create_game(difficulty, player_id nullable, host_plays bool)` returns `{ code }`
- `join_game(code, nickname)`
- `submit_guess(code, player_id)` validates turn count and duplicates, computes tiles against `game_secrets`, inserts into `guesses`, returns the tile result, and marks the player solved/out.
- `end_round(code)` (host only) / auto-finish when all players are done
- `get_reveal(code)` returns the secret **only when status = finished**
- `new_round(code, difficulty, player_id nullable)` (host only)

### Realtime
Subscribe to `guesses` and `game_players` filtered by `game_id`. To keep guessed names hidden during play, either broadcast a scoreboard view without `player_id`, or use a Realtime broadcast channel that sends tile results only.

### Cleanup
Use a scheduled function (pg_cron) or the daily Action to delete games past `expires_at`.

---

## 5. Daily data job

`scripts/build_players.py` (stdlib only) downloads the current season's nflverse `roster_{season}.csv` and `depth_charts_{season}.csv` and keeps each player's latest roster row. Only statuses `ACT` and `RES` stay in the pool. It marks starters and backups from each team's newest depth chart, then runs **sanity checks**:
- at least 1,500 players
- all 32 teams, each with at least 40 players
- at least 600 starters
- no duplicate ids

If any check fails, it exits non-zero and writes nothing.

`.github/workflows/refresh-players.yml` runs it daily around **5am Central** (11:07 UTC in winter; GitHub cron is UTC only). It also supports manual runs. **Built:** the step that upserts `data/players.json` into Supabase `players` with the service role key (repo secrets `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`). Players no longer present are marked `active = false`, not deleted, so old games and guess history still resolve.

If the Action fails, GitHub emails the repo owner. That's the alert. Yesterday's data stays live.

---

## 6. Legal and brand guardrails

Player names, teams, positions, and numbers are facts and are fine to use. Stay away from the things that are owned:
- **No "NFL"** in the app name, domain, page titles, or marketing. Team names are fine in a factual way ("plays for the Cowboys").
- **No team logos, NFL shield, or official uniform artwork.** Use plain team abbreviations or text. Generic colors are fine, but don't recreate team branding.
- **No player photos or headshots.** nflverse includes headshot URLs; don't use them.
- **Credit the data:** footer line "Player data from nflverse (CC-BY-4.0)" with a link.
- Keep it **free**. Anything with ads or payments needs a conversation with an IP lawyer first. Don't feature specific players in promotional material.

---

## 7. Suggested milestones

1. **Scaffold:** Vite + TS app, Vercel project, Supabase project linked via CLI, migrations folder, `.env.example`. Push and confirm Vercel deploys a hello page.
2. **Data:** `players` and `teams` tables plus the upsert step in the Action. Run it once manually and confirm about 2,000 rows.
3. **Solo mode on the new stack:** port the prototype's search and board UI. Guesses go through `submit_guess` against a one-person game.
4. **Multiplayer:** create/join by code, live scoreboard, end-of-round reveal, play again, rejoin.
5. **Polish:** expiry cleanup, empty and error states (bad code, game ended, network drop), share link and copy button, mobile testing.
6. **Optional later:** daily puzzle mode, share-your-result emoji grid, stats.
   - **Built: Wordle-style share.** After a round, "Share result" (solo) or "Share my result" (multiplayer, for anyone who played) opens the phone's share sheet or copies a spoiler-free result: a header with the score (`4/8`, or `X/8` if not solved), one row of 🟩 match / 🟨 close / ⬜ miss per guess across conf, div, team, pos and number, and a link. No player names. Solo shows the difficulty (Easy/Medium/Hard) and links to the site; multiplayer shows `Game ABCD, round N` and links to the game. If both sharing and copying are blocked, the text appears in a box to copy by hand. Code: `src/share.ts`. The daily puzzle shares as `Pro Football Guesser #N Easy · 4/8` (or Hard) and links to that mode.
   - **Built: daily puzzle, Easy and Hard.** `/daily` is Easy and `/daily?mode=hard` is Hard; solo games moved to `/solo`. One secret player a day per mode, the same for everyone, one try at each; the day turns over at midnight US Central and puzzle #1 is 2026-12-18. Easy draws from starting QB, RB, WR and TE (no repeat within 120 days); Hard from starters at QB, RB, WR, TE, DE, DT, LB, CB and S (no repeat within a year); the two never share a player on the same day. The player is picked the first time anyone opens that day and mode, and frozen in `daily_puzzles` (unreadable by clients). Each attempt is a normal game row (`mode = 'daily'`, `difficulty` = easy or hard), so guessing, give up and the reveal reuse the solo functions. Migrations `20261219050000_daily.sql` and `20261219070000_daily_modes.sql`; page `src/views/daily.ts`.
   - **Built: home menu.** `/` is a menu of three cards: Daily puzzle (today's number, how each mode went, the streak, and a link to the mode still to play), Solo game, and Play with friends. It and `/friends` (Host a game, or join with a code) need no game data, so they draw at once while sign-in and the player list load behind them; other pages show "Loading players…" only if they open before that finishes. Game pages get a Daily · Solo · Friends nav in the header. Direct links (`/daily`, `/solo`, `/g/CODE`) skip the menu. Code: `src/views/home.ts`, `src/views/friends.ts`, `src/main.ts`.
   - **Built: daily usage summary.** Triggers count games as they start, a pg_cron job snapshots yesterday's totals into `daily_stats` just after midnight Central, and the `Daily stats` Action posts them as a comment on the "Daily stats" issue each morning. Counts only. Migration `20261219110000_daily_stats.sql`, script `scripts/daily_stats_report.py`.
   - **Built: stats, daily only, separate for Easy and Hard.** Played, percent solved, current and best streak, and a guesses-to-solve chart, shown after you finish. Kept in localStorage per device (`src/daily-stats.ts`); no accounts. Solo and multiplayer have no lasting stats on purpose: solo games can be restarted at will, and multiplayer has its own scoreboard.

Test multiplayer with two browser profiles (or one normal and one private window) to confirm one player never receives the secret or another player's guessed names before the reveal.

---

## 8. Open questions for David
- Domain name? (Avoid "nfl" in it.)

Built with the suggested defaults (milestone 4); change them if David decides otherwise:
- Host can pick any active player, whatever the difficulty (`create_game` / `new_round`).
- Max 12 people per game, host included (`max_players()` in the multiplayer migration).
- Scoreboard colors show live during the round; guessed names stay hidden until the reveal.
