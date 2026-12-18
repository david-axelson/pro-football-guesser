import type { SupabaseClient } from "@supabase/supabase-js";

export type Difficulty = "easy" | "medium" | "hard";
export type Mark = "hit" | "near" | "miss";

export type GuessResult = {
  guess_no: number;
  player_id: string;
  conf: Mark;
  div: Mark;
  team: Mark;
  pos: Mark;
  num: Mark;
  num_dir: "up" | "down" | null;
};

export type SubmitResult = GuessResult & { solved: boolean; out: boolean };

export type GameRow = {
  id: string;
  status: "lobby" | "playing" | "finished";
  round: number;
  difficulty: Difficulty;
  max_guesses: number;
};

export type Reveal = {
  player_id: string;
  name: string;
  team: string;
  pos: string;
  num: number;
  conference: string;
  division: string;
  college: string | null;
};

/**
 * Makes sure this device has a working Supabase session (anonymous: no account needed).
 * A stored session can outlive its user (anonymous users unseen for 30 days are cleaned up),
 * so it's checked with the server and replaced if it no longer works.
 */
export async function ensureSession(db: SupabaseClient): Promise<string> {
  const { data } = await db.auth.getSession();
  if (data.session) {
    const { data: user, error } = await db.auth.getUser();
    if (!error && user.user) return user.user.id;
    if (error && isNetworkError(error)) throw new GameError(OFFLINE, "network");
    await db.auth.signOut({ scope: "local" });
  }
  const { data: signedIn, error } = await db.auth.signInAnonymously();
  if (error || !signedIn.user) {
    throw error && isNetworkError(error) ? new GameError(OFFLINE, "network") : (error ?? new Error("Couldn't start a session"));
  }
  return signedIn.user.id;
}

export const OFFLINE = "Couldn't reach the game server. Check your connection and try again.";

/** An error with a sentence for the player, plus a kind the screens can act on. */
export class GameError extends Error {
  constructor(
    message: string,
    /**
     * "gone": the game ended or expired, or you're not in it. "removed": the host removed you.
     * "network": couldn't reach the server.
     */
    public kind: "gone" | "removed" | "network" | "other" = "other",
  ) {
    super(message);
  }
}

function isNetworkError(e: { message?: string; name?: string; status?: number }) {
  return (
    !navigator.onLine ||
    /failed to fetch|network|load failed|fetch failed/i.test(e.message ?? "") ||
    e.name === "AuthRetryableFetchError"
  );
}

/** Turns a database error into a sentence for the player. */
function fail(error: { message: string; code?: string }): never {
  if (isNetworkError(error)) throw new GameError(OFFLINE, "network");
  if (error.code === "42501" && /removed you/i.test(error.message)) {
    throw new GameError("The host removed you from this game.", "removed");
  }
  if (error.code === "42501" && /not in this game/i.test(error.message)) {
    throw new GameError("This game has ended or expired.", "gone");
  }
  throw new GameError(error.message);
}

export async function createSoloGame(db: SupabaseClient, difficulty: Difficulty): Promise<string> {
  const { data, error } = await db.rpc("create_solo_game", { p_difficulty: difficulty });
  if (error) fail(error);
  return data as string;
}

export async function submitGuess(db: SupabaseClient, gameId: string, playerId: string): Promise<SubmitResult> {
  const { data, error } = await db.rpc("submit_guess", { p_game_id: gameId, p_player_id: playerId });
  if (error) fail(error);
  return data as SubmitResult;
}

export async function endRound(db: SupabaseClient, gameId: string): Promise<void> {
  const { error } = await db.rpc("end_round", { p_game_id: gameId });
  if (error) fail(error);
}

export async function getReveal(db: SupabaseClient, gameId: string): Promise<Reveal> {
  const { data, error } = await db.rpc("get_reveal", { p_game_id: gameId });
  if (error) fail(error);
  return data as Reveal;
}

/** The game and this player's guesses for its current round, for resuming after a refresh. */
export async function loadGame(
  db: SupabaseClient,
  gameId: string,
  uid: string,
): Promise<{ game: GameRow; guesses: GuessResult[] } | null> {
  const { data: game, error } = await db
    .from("games")
    .select("id,status,round,difficulty,max_guesses")
    .eq("id", gameId)
    .maybeSingle();
  if (error || !game) return null;
  const { data: guesses, error: gErr } = await db
    .from("guesses")
    .select("guess_no,player_id,conf,div,team,pos,num,num_dir")
    .eq("game_id", gameId)
    .eq("round", game.round)
    .eq("uid", uid)
    .order("guess_no");
  if (gErr) return null;
  return { game: game as GameRow, guesses: guesses as GuessResult[] };
}

// ---------------------------------------------------------------- multiplayer

export type BoardGuess = Omit<GuessResult, "player_id"> & { player_id: string | null };

export type ScoreboardPlayer = {
  /** A per-game handle for this member, used by the host to remove them. */
  seat: number;
  me: boolean;
  nickname: string;
  is_host: boolean;
  plays: boolean;
  solved: boolean;
  guesses: BoardGuess[];
};

export type Scoreboard = {
  game: {
    id: string;
    code: string;
    mode: "solo" | "multi";
    status: "lobby" | "playing" | "finished";
    round: number;
    difficulty: Difficulty;
    max_guesses: number;
    is_host: boolean;
  };
  players: ScoreboardPlayer[];
  reveal: Reveal | null;
};

export type SecretChoice = { difficulty: Difficulty; playerId: string | null; hostPlays: boolean };

export async function createGame(
  db: SupabaseClient,
  nickname: string,
  choice: SecretChoice,
): Promise<{ game_id: string; code: string }> {
  const { data, error } = await db.rpc("create_game", {
    p_difficulty: choice.difficulty,
    p_nickname: nickname,
    p_player_id: choice.playerId,
    p_host_plays: choice.hostPlays,
  });
  if (error) fail(error);
  return data as { game_id: string; code: string };
}

export async function joinGame(db: SupabaseClient, code: string, nickname: string): Promise<string> {
  const { data, error } = await db.rpc("join_game", { p_code: code, p_nickname: nickname });
  if (error) fail(error);
  const r = data as { game_id?: string; error?: string };
  if (!r.game_id) {
    throw new GameError("No game with that code. Check the letters, or ask the host for a new one.", "gone");
  }
  return r.game_id;
}

export type DailyStart = { game_id: string; day: string; mode: "easy" | "hard"; number: number; next_at: string };

/** Opens (or reopens) today's daily puzzle in a mode for this player. */
export async function startDaily(db: SupabaseClient, mode: "easy" | "hard"): Promise<DailyStart> {
  const { data, error } = await db.rpc("start_daily", { p_mode: mode });
  if (error) fail(error);
  return data as DailyStart;
}

/** Host only: removes a player from the game. They can't rejoin with the same code. */
export async function removePlayer(db: SupabaseClient, gameId: string, seat: number): Promise<void> {
  const { error } = await db.rpc("remove_player", { p_game_id: gameId, p_seat: seat });
  if (error) fail(error);
}

/** The game id if this device already belongs to the game with this code, else null. */
export async function myGameForCode(db: SupabaseClient, code: string): Promise<string | null> {
  const { data, error } = await db.rpc("my_game_for_code", { p_code: code });
  if (error) fail(error);
  return (data as string | null) ?? null;
}

export async function getScoreboard(db: SupabaseClient, gameId: string): Promise<Scoreboard> {
  const { data, error } = await db.rpc("get_scoreboard", { p_game_id: gameId });
  if (error) fail(error);
  return data as Scoreboard;
}

export async function newRound(db: SupabaseClient, gameId: string, choice: SecretChoice): Promise<void> {
  const { error } = await db.rpc("new_round", {
    p_game_id: gameId,
    p_difficulty: choice.difficulty,
    p_player_id: choice.playerId,
    p_host_plays: choice.hostPlays,
  });
  if (error) fail(error);
}
