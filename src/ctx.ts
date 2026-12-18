import type { SupabaseClient } from "@supabase/supabase-js";
import type { Player, Team } from "./data";
import type { SearchIndex } from "./search";

/** What every page gets: the database, this device's player id, the reference data, and navigation. */
export type Ctx = {
  db: SupabaseClient;
  uid: string;
  teams: Map<string, Team>;
  players: Map<string, Player>;
  index: SearchIndex;
  /** Aborted when the page is left: use it for listeners, timers and subscriptions. */
  signal: AbortSignal;
  go: (path: string) => void;
};

export const NICK_KEY = "pfg.nickname";
export const LAST_GAME_KEY = "pfg.multi.code";
export const DIFF_KEY = "pfg.difficulty";
