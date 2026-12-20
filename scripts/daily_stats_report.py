#!/usr/bin/env python3
"""Write the morning usage summary as Markdown, from Supabase `daily_stats`.

Reads the last 8 saved days and prints yesterday's numbers plus a one-week table.
Counts are per browser, not per person.

Standard library only. Reads two environment variables (GitHub repo secrets in the
daily Action; never commit them):
    SUPABASE_URL                 e.g. https://abcd1234.supabase.co
    SUPABASE_SERVICE_ROLE_KEY    the service role (secret) key

Usage:
    python scripts/daily_stats_report.py > report.md
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.request


def fetch(url: str, key: str) -> list[dict]:
    headers = {"apikey": key}
    if key.startswith("eyJ"):  # legacy JWT-style key; new sb_secret_ keys go in apikey only
        headers["Authorization"] = f"Bearer {key}"
    req = urllib.request.Request(
        f"{url}/rest/v1/daily_stats?select=*&order=day.desc&limit=8", headers=headers
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def pct(part: int, whole: int) -> str:
    return f"{round(100 * part / whole)}%" if whole else "–"


def avg(v) -> str:
    return f"{float(v):.1f}" if v is not None else "–"


def nice_day(day: str) -> str:
    d = dt.date.fromisoformat(day)
    return f"{d:%a} {d:%b} {d.day}"


def puzzle(r: dict, mode: str) -> str:
    started, solved = r[f"{mode}_started"], r[f"{mode}_solved"]
    if not started:
        return "nobody played"
    return f"{started} played, {pct(solved, started)} solved, avg {avg(r[f'{mode}_avg_guesses'])} guesses"


def report(rows: list[dict]) -> str:
    if not rows:
        return "No daily stats saved yet. The first snapshot is taken just after midnight Central."
    y = rows[0]
    returning = y["players"] - y["new_players"]
    lines = [
        f"### {nice_day(y['day'])}",
        "",
        f"- **Players:** {y['players']} ({y['new_players']} new, {returning} returning)",
        f"- **Daily Easy:** {puzzle(y, 'easy')}",
        f"- **Daily Hard:** {puzzle(y, 'hard')}",
        f"- **Solo games:** {y['solo_games']}",
        f"- **Multiplayer:** {y['multi_games']} games, {y['multi_joins']} friends joined",
        f"- **New visitors:** {y['new_visitors']} (including people who didn't start a game)",
        "",
        "<details><summary>Last 8 days</summary>",
        "",
        "| Day | Players | Easy (solved) | Hard (solved) | Solo | Multi |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for r in rows:
        lines.append(
            f"| {nice_day(r['day'])} | {r['players']} "
            f"| {r['easy_started']} ({pct(r['easy_solved'], r['easy_started'])}) "
            f"| {r['hard_started']} ({pct(r['hard_solved'], r['hard_started'])}) "
            f"| {r['solo_games']} | {r['multi_games']} |"
        )
    lines += ["", "</details>", "", "_Counts are per browser, not per person._"]
    return "\n".join(lines)


def main() -> int:
    url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not url or not key:
        print("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set", file=sys.stderr)
        return 2
    try:
        rows = fetch(url, key)
    except urllib.error.HTTPError as e:
        print(f"Reading daily_stats failed: HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:500]}", file=sys.stderr)
        return 1
    print(report(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main())
