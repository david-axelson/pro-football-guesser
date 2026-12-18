#!/usr/bin/env python3
"""Build the player list for Pro Football Guesser from nflverse data.

Downloads the current season's rosters and depth charts from nflverse
(https://github.com/nflverse/nflverse-data, CC-BY-4.0), reshapes them into a
compact player list, runs sanity checks, and writes JSON.

Standard library only, so it runs anywhere (GitHub Actions, locally).

Usage:
    python scripts/build_players.py                      # download + build
    python scripts/build_players.py --season 2026
    python scripts/build_players.py --rosters r.csv --depth d.csv   # use local files
    python scripts/build_players.py --out data/players.json

Exit code is non-zero if the data fails the sanity checks, so the scheduled job
keeps yesterday's data instead of publishing a bad scrape.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import re
import sys
import urllib.request
from collections import Counter
from pathlib import Path

BASE = "https://github.com/nflverse/nflverse-data/releases/download"

# Team abbreviation -> {name, conference, division}. Static; update on relocation/rename.
TEAMS = json.loads((Path(__file__).resolve().parent.parent / "data" / "teams.json").read_text())

# nflverse depth_chart_position -> game position
POSITION_MAP = {
    "QB": "QB", "RB": "RB", "FB": "RB", "WR": "WR", "TE": "TE",
    "T": "OT", "G": "G", "C": "C",
    "DE": "DE", "DT": "DT", "NT": "DT",
    "OLB": "LB", "ILB": "LB", "MLB": "LB", "LB": "LB",
    "CB": "CB", "DB": "CB", "FS": "S", "SS": "S", "S": "S",
    "K": "K", "P": "P", "LS": "LS",
}
# Fallback when depth_chart_position is blank: nflverse broad `position`
BROAD_FALLBACK = {"DB": "CB", "OL": "G", "DL": "DT", "LB": "LB"}

# Statuses kept in the guessable pool. ACT = active, RES = reserve/injured reserve.
KEEP_STATUS = {"ACT", "RES"}

# Sanity thresholds
MIN_PLAYERS = 1500
MIN_PER_TEAM = 40
MIN_STARTERS = 600


def fetch(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "pro-football-guesser-data-job"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read().decode("utf-8")


def open_csv(path_or_url: str):
    if path_or_url.startswith("http"):
        return csv.DictReader(io.StringIO(fetch(path_or_url)))
    return csv.DictReader(open(path_or_url, newline="", encoding="utf-8"))


def latest_week_rows(rows: list[dict]) -> list[dict]:
    """Rosters file has one row per player per week; keep each player's latest week."""
    best: dict[str, dict] = {}
    for r in rows:
        pid = r.get("gsis_id")
        if not pid:
            continue
        wk = int(r.get("week") or 0)
        if pid not in best or wk > int(best[pid].get("week") or 0):
            best[pid] = r
    return list(best.values())


def starter_tiers(depth_rows) -> dict[str, int]:
    """Return gsis_id -> tier (1 = starter, 2 = backup) from each team's newest depth chart."""
    rows = list(depth_rows)
    newest: dict[str, str] = {}
    for r in rows:
        t = r["team"]
        if r["dt"] > newest.get(t, ""):
            newest[t] = r["dt"]
    tiers: dict[str, int] = {}
    for r in rows:
        if r["dt"] != newest[r["team"]]:
            continue
        rank = r.get("pos_rank")
        pid = r.get("gsis_id")
        if not pid:
            continue
        if rank == "1":
            tiers[pid] = 1
        elif rank == "2" and tiers.get(pid) != 1:
            tiers[pid] = 2
    return tiers


def build(season: int, rosters_src: str, depth_src: str) -> dict:
    roster_rows = latest_week_rows(list(open_csv(rosters_src)))
    tiers = starter_tiers(open_csv(depth_src))

    players = []
    for r in roster_rows:
        if r.get("status") not in KEEP_STATUS:
            continue
        team = r.get("team")
        if team not in TEAMS:
            continue
        num = r.get("jersey_number")
        if not num:
            continue
        pos = POSITION_MAP.get(r.get("depth_chart_position", "")) or BROAD_FALLBACK.get(r.get("position", ""))
        if not pos:
            pos = POSITION_MAP.get(r.get("position", ""))
        if not pos:
            continue
        players.append({
            "id": r["gsis_id"],                      # stable nflverse id; never use list position
            "name": r["full_name"],
            "team": team,
            "pos": pos,
            "num": int(float(num)),
            "tier": tiers.get(r["gsis_id"], 3),     # 1 starter, 2 backup, 3 other
            "college": (r.get("college") or "").split(";")[0].strip() or None,
            "years_exp": int(r["years_exp"]) if r.get("years_exp") else None,
        })

    players.sort(key=lambda p: (p["team"], p["pos"], p["name"]))
    return {
        "season": season,
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "source": "nflverse-data (CC-BY-4.0)",
        "count": len(players),
        "players": players,
    }


def check(data: dict) -> list[str]:
    problems = []
    players = data["players"]
    if len(players) < MIN_PLAYERS:
        problems.append(f"only {len(players)} players (expected >= {MIN_PLAYERS})")
    per_team = Counter(p["team"] for p in players)
    missing = sorted(set(TEAMS) - set(per_team))
    if missing:
        problems.append(f"teams missing entirely: {', '.join(missing)}")
    thin = sorted(t for t, n in per_team.items() if n < MIN_PER_TEAM)
    if thin:
        problems.append(f"teams with < {MIN_PER_TEAM} players: {', '.join(thin)}")
    starters = sum(1 for p in players if p["tier"] == 1)
    if starters < MIN_STARTERS:
        problems.append(f"only {starters} starters (expected >= {MIN_STARTERS}); depth charts may be stale")
    # Content checks, so a tampered or broken download can't publish junk.
    # The database enforces the same limits (players table check constraints).
    bad_ids = [p["id"] for p in players if not re.fullmatch(r"00-\d{7}", str(p["id"]))]
    if bad_ids:
        problems.append(f"{len(bad_ids)} player ids not in the 00-1234567 form, e.g. {bad_ids[0]!r}")
    long_text = [p["id"] for p in players if len(p["name"] or "") > 60 or len(p.get("college") or "") > 60]
    if long_text:
        problems.append(f"{len(long_text)} players with a name or college over 60 characters")
    ids = Counter(p["id"] for p in players)
    dupes = [i for i, n in ids.items() if n > 1]
    if dupes:
        problems.append(f"{len(dupes)} duplicate player ids")
    return problems


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=None, help="defaults to the current NFL season")
    ap.add_argument("--rosters", help="local rosters CSV (skips download)")
    ap.add_argument("--depth", help="local depth charts CSV (skips download)")
    ap.add_argument("--out", default="data/players.json")
    args = ap.parse_args()

    today = dt.date.today()
    # NFL season year = the year it kicks off; Jan-Feb games belong to the prior season.
    season = args.season or (today.year if today.month >= 3 else today.year - 1)

    rosters = args.rosters or f"{BASE}/rosters/roster_{season}.csv"
    depth = args.depth or f"{BASE}/depth_charts/depth_charts_{season}.csv"

    data = build(season, rosters, depth)
    problems = check(data)
    if problems:
        print("Sanity checks FAILED, not writing output:", file=sys.stderr)
        for p in problems:
            print("  - " + p, file=sys.stderr)
        return 1

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False))
    tiers = Counter(p["tier"] for p in data["players"])
    print(f"Wrote {data['count']} players to {out} (starters {tiers[1]}, backups {tiers[2]}, other {tiers[3]})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
