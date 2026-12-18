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

/** Every active player: the guessable list, whatever the difficulty. */
export async function loadPlayers(db: SupabaseClient): Promise<Map<string, Player>> {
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
