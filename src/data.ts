import type { SupabaseClient } from "@supabase/supabase-js";

export type Team = { abbr: string; name: string; conference: string; division: string };
export type Player = {
  id: string;
  name: string;
  team: string;
  pos: string;
  num: number;
  tier: number;
  college: string | null;
};

const PAGE = 1000; // the API returns at most 1,000 rows per request

/** All teams, keyed by abbreviation. */
export async function loadTeams(db: SupabaseClient): Promise<Map<string, Team>> {
  const { data, error } = await db.from("teams").select("abbr,name,conference,division");
  if (error) throw error;
  return new Map((data as Team[]).map((t) => [t.abbr, t]));
}

const CACHE_KEY = "pfg.players.v1";
type Cached = { version: string; rows: Player[] };

function readCache(version: string): Player[] | null {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null") as Cached | null;
    if (c && c.version === version && Array.isArray(c.rows) && c.rows.length > 0) return c.rows;
  } catch {
    /* missing, corrupt or blocked storage: download instead */
  }
  return null;
}

function writeCache(version: string, rows: Player[]) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ version, rows } satisfies Cached));
  } catch {
    /* storage full or blocked: the game still works, it just downloads next time */
  }
}

/**
 * Every active player: the guessable list, whatever the difficulty.
 * The list is kept on the device and downloaded again only when the
 * roster's fingerprint (players_version) changes.
 */
export async function loadPlayers(db: SupabaseClient): Promise<Map<string, Player>> {
  const { data: version } = await db.rpc("players_version");
  if (typeof version === "string") {
    const rows = readCache(version);
    if (rows) return new Map(rows.map((p) => [p.id, p]));
  }
  const out = await downloadPlayers(db);
  if (typeof version === "string") writeCache(version, [...out.values()]);
  return out;
}

async function downloadPlayers(db: SupabaseClient): Promise<Map<string, Player>> {
  const out = new Map<string, Player>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from("players")
      .select("id,name,team,pos,num,tier,college")
      .eq("active", true)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw error;
    for (const p of data as Player[]) out.set(p.id, p);
    if (data.length < PAGE) break;
  }
  return out;
}
