#!/usr/bin/env python3
"""Load the validated player list into Supabase.

Sends data/players.json (built by build_players.py) to the `sync_players` database
function, which upserts every player and marks anyone no longer listed as inactive,
in one transaction.

Standard library only. Reads two environment variables (GitHub repo secrets in the
daily Action; never commit them):
    SUPABASE_URL                 e.g. https://abcd1234.supabase.co
    SUPABASE_SERVICE_ROLE_KEY    the service role (secret) key

Usage:
    python scripts/upsert_players.py data/players.json
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

FIELDS = ("id", "name", "team", "pos", "num", "tier", "college", "years_exp")


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: upsert_players.py PLAYERS_JSON", file=sys.stderr)
        return 2
    url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not url or not key:
        print("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set", file=sys.stderr)
        return 2

    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
    players = [{k: p.get(k) for k in FIELDS} for p in data["players"]]

    headers = {"apikey": key, "Content-Type": "application/json"}
    if key.startswith("eyJ"):  # legacy JWT-style key; new sb_secret_ keys go in apikey only
        headers["Authorization"] = f"Bearer {key}"
    req = urllib.request.Request(
        f"{url}/rest/v1/rpc/sync_players",
        data=json.dumps({"payload": players}).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            result = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        print(f"sync_players failed: HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:500]}", file=sys.stderr)
        return 1

    print(f"Sent {len(players)} players: {result.get('upserted')} upserted, {result.get('deactivated')} marked inactive")
    return 0


if __name__ == "__main__":
    sys.exit(main())
