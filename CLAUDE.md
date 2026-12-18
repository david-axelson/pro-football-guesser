# Pro Football Guesser

Multiplayer pro football player guessing game. Read `docs/BUILD_BRIEF.md` before starting work. It has the decisions, gameplay rules, data model, and milestones.

## Stack
- Front end: Vite + TypeScript (vanilla or Preact), mobile-first
- Backend: Supabase (Postgres, Realtime, anonymous auth, security-definer RPCs). Shares an existing personal Supabase project with another app: every game table, view and function lives in the `pfg` schema, never `public`.
- Hosting: Vercel, deploys from `main`
- Data: nflverse via `scripts/build_players.py`, refreshed daily by `.github/workflows/refresh-players.yml`

## Rules that matter
- Players are identified by nflverse `gsis_id` (`players.id`), never by list position.
- The secret player never reaches a guesser's browser before the reveal. Guesses are checked in Postgres functions. `game_secrets` is unreadable by clients.
- The secret player's attributes are frozen when a round starts, so daily roster updates can't change an answer mid-round.
- Never write "NFL" in the app name, domain, titles, or copy. Never use team logos or player photos. Keep the nflverse credit in the footer.
- Schema changes go in Supabase migrations under `supabase/migrations/`, not ad-hoc SQL.
- The Supabase project is shared with another app. Never run `supabase config push` (it would overwrite that app's auth and API settings), `supabase db reset --linked`, or `supabase db pull`. Apply migrations with `supabase db push` only, and check `supabase migration list` first: both apps' migrations share one history table.
- Secrets live in env vars (`.env.local`, Vercel env, GitHub repo secrets). Never commit keys.

## Workflow
- Work in the local repo and push to `origin` (github.com/david-axelson/pro-football-guesser).
- `prototype/index.html` is the reference single-player version (gameplay + comparison rules). Don't ship it as-is; it uses list indexes as ids and embeds old data.
- Test multiplayer with two browser profiles before calling a feature done.
- Vercel (Hobby plan, shared with another app) deploys on every push and caps deployments per day. Check changes locally with `npm run dev` first and push in working batches, not after every small edit. `vercel.json`'s `ignoreCommand` skips the build when a push only touches docs, the prototype, scripts, workflows, data or Supabase migrations.
