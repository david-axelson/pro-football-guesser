# Pro Football Guesser

Guess the pro football player. One person picks a player, friends join with a game code and guess from their phones. Each guess shows whether the conference, division, team and position match, and whether the jersey number is higher or lower.

- Build plan: [`docs/BUILD_BRIEF.md`](docs/BUILD_BRIEF.md)
- Single-player prototype: [`prototype/index.html`](prototype/index.html) (open it in a browser)
- Run locally: `npm install`, copy `.env.example` to `.env.local` and fill it in, then `npm run dev`
- Player data job: `python scripts/build_players.py` (needs Python 3.10+, no packages)

Player data from [nflverse](https://github.com/nflverse/nflverse-data) (CC-BY-4.0). This project is not affiliated with or endorsed by the NFL, its teams, or the NFL Players Association.
