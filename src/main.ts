import "./style.css";
import { supabase } from "./supabase";
import { loadPlayers, loadTeams, type Player, type Team } from "./data";
import { buildIndex, esc, wireSearch, type SearchIndex } from "./search";
import {
  createSoloGame,
  endRound,
  ensureSession,
  getReveal,
  loadGame,
  submitGuess,
  type Difficulty,
  type GuessResult,
  type Reveal,
} from "./game";

const GAME_KEY = "pfg.solo.game";
const DIFF_KEY = "pfg.difficulty";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="hero"><div class="wrap">
    <h1>Pro Football Guesser</h1>
    <p>Find the secret player. Each guess tells you if the conference, division, team and position match, and whether the jersey number is higher or lower.</p>
    <div class="bar">
      <label for="diff">Secret player from</label>
      <select id="diff">
        <option value="easy">Starting QB, RB, WR, TE</option>
        <option value="medium">Any starter</option>
        <option value="hard">Anyone on a roster</option>
      </select>
      <button class="pri" id="new-btn" type="button">New game</button>
    </div>
  </div></header>
  <main class="wrap">
    <p class="notice" id="notice" role="alert" hidden></p>
    <div class="status">
      <div><span class="big" id="left">8</span> guesses left</div>
      <button class="ghost" id="give-btn" type="button">Give up</button>
    </div>
    <div class="search">
      <input id="q" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
        placeholder="Player or team, like Mahomes or Cowboys"
        aria-label="Search players" role="combobox" aria-autocomplete="list"
        aria-expanded="false" aria-controls="sugg" disabled>
      <ul id="sugg" role="listbox" aria-label="Matching players"></ul>
    </div>
    <p class="hint">Search shows each player's team, position and number, so you can aim your guesses even if you don't know many names.</p>
    <div class="grid" id="board" aria-live="polite">
      <div class="row head"><div class="n">Player</div><div>Conf</div><div>Div</div><div>Team</div><div>Pos</div><div>Number</div></div>
    </div>
    <div class="legend">
      <span><i class="hit"></i>Match</span>
      <span><i class="near"></i>Close: same position group, or number within 5</span>
      <span><i class="miss"></i>No match</span>
    </div>
    <div id="result" class="result" hidden></div>
  </main>
`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const diffSel = $<HTMLSelectElement>("diff");
const input = $<HTMLInputElement>("q");
const notice = $<HTMLParagraphElement>("notice");

type State = {
  uid: string;
  teams: Map<string, Team>;
  players: Map<string, Player>;
  index: SearchIndex;
  gameId: string | null;
  maxGuesses: number;
  guesses: GuessResult[];
  over: "win" | "lose" | "gaveup" | null;
  /** guess_no of the row that should flip in; older rows render without the animation. */
  fresh: number;
  reveal: Reveal | null;
  busy: boolean;
};

const S: State = {
  uid: "",
  teams: new Map(),
  players: new Map(),
  index: { players: [], text: [] },
  gameId: null,
  maxGuesses: 8,
  guesses: [],
  over: null,
  reveal: null,
  busy: true,
  fresh: 0,
};

function say(message: string | null) {
  notice.hidden = !message;
  notice.textContent = message ?? "";
}

function tile(mark: string, big: string | number, small = "") {
  return `<div class="tile ${mark}"><b>${esc(big)}</b>${small ? `<span>${esc(small)}</span>` : ""}</div>`;
}

function guessRow(g: GuessResult) {
  const p = S.players.get(g.player_id);
  const t = p ? S.teams.get(p.team) : undefined;
  if (!p || !t) {
    // A player who has since left the active rosters: show the colors without labels.
    return `<div class="row"><div class="name"><b>Former player</b></div>${[g.conf, g.div, g.team, g.pos, g.num]
      .map((m) => tile(m, "–"))
      .join("")}</div>`;
  }
  const dir = g.num_dir === "up" ? "▲ higher" : g.num_dir === "down" ? "▼ lower" : "";
  return `<div class="row${g.guess_no === S.fresh ? " fresh" : ""}">
    <div class="name"><b>${esc(p.name)}</b><small>${esc(t.name)}</small></div>
    ${tile(g.conf, t.conference)}
    ${tile(g.div, t.division, t.conference)}
    ${tile(g.team, p.team)}
    ${tile(g.pos, p.pos)}
    ${tile(g.num, p.num, dir)}
  </div>`;
}

function render() {
  const left = S.maxGuesses - S.guesses.length;
  $("left").textContent = String(left);

  const board = $("board");
  board.querySelectorAll(".row:not(.head)").forEach((r) => r.remove());
  const blanks = S.over
    ? ""
    : Array.from(
        { length: Math.max(0, Math.min(3, left)) },
        () => `<div class="row">${'<div class="empty"></div>'.repeat(6)}</div>`,
      ).join("");
  board.insertAdjacentHTML("beforeend", S.guesses.map(guessRow).join("") + blanks);

  const playing = !!S.gameId && !S.over;
  input.disabled = !playing || S.busy;
  $<HTMLButtonElement>("give-btn").disabled = !playing || S.busy;
  $<HTMLButtonElement>("new-btn").disabled = S.busy;

  const result = $("result");
  if (S.over && S.reveal) {
    const r = S.reveal;
    const teamName = S.teams.get(r.team)?.name ?? r.team;
    const n = S.guesses.length;
    result.hidden = false;
    result.innerHTML = `
      <h2>${S.over === "win" ? `Got it in ${n} ${n === 1 ? "guess" : "guesses"}` : S.over === "gaveup" ? "Here's who it was" : "Out of guesses"}</h2>
      <p>The player was <b>${esc(r.name)}</b>, ${esc(r.pos)} #${r.num} for the ${esc(teamName)}
        (${esc(r.conference)} ${esc(r.division)}), from ${esc(r.college || "no college listed")}.</p>
      <button id="again" type="button">Play again</button>`;
    $("again").onclick = () => newGame();
  } else {
    result.hidden = true;
  }
}

async function finish(kind: "win" | "lose" | "gaveup") {
  if (!S.gameId) return;
  S.over = kind;
  S.reveal = await getReveal(supabase!, S.gameId);
}

async function newGame() {
  S.busy = true;
  render();
  say(null);
  try {
    const diff = diffSel.value as Difficulty;
    localStorage.setItem(DIFF_KEY, diff);
    S.gameId = await createSoloGame(supabase!, diff);
    localStorage.setItem(GAME_KEY, S.gameId);
    S.guesses = [];
    S.over = null;
    S.reveal = null;
  } catch (e) {
    say(`Couldn't start a game: ${(e as Error).message}`);
  } finally {
    S.busy = false;
    render();
    input.focus();
  }
}

async function guess(p: Player) {
  if (!S.gameId || S.over || S.busy) return;
  S.busy = true;
  render();
  say(null);
  try {
    const r = await submitGuess(supabase!, S.gameId, p.id);
    S.guesses.push(r);
    S.fresh = r.guess_no;
    if (r.solved) await finish("win");
    else if (r.out) await finish("lose");
  } catch (e) {
    say((e as Error).message);
  } finally {
    S.busy = false;
    render();
    if (!S.over) input.focus();
  }
}

async function giveUp() {
  if (!S.gameId || S.over || S.busy) return;
  S.busy = true;
  render();
  try {
    await endRound(supabase!, S.gameId);
    S.fresh = 0;
    await finish("gaveup");
  } catch (e) {
    say((e as Error).message);
  } finally {
    S.busy = false;
    render();
  }
}

/** Picks up the last solo game on this device, if it's still there. */
async function resume(): Promise<boolean> {
  const id = localStorage.getItem(GAME_KEY);
  if (!id) return false;
  const saved = await loadGame(supabase!, id, S.uid);
  if (!saved) return false;
  S.gameId = id;
  S.maxGuesses = saved.game.max_guesses;
  S.guesses = saved.guesses;
  diffSel.value = saved.game.difficulty;
  if (saved.game.status === "finished") {
    const reveal = await getReveal(supabase!, id);
    S.reveal = reveal;
    S.over = saved.guesses.some((g) => g.player_id === reveal.player_id)
      ? "win"
      : saved.guesses.length >= saved.game.max_guesses
        ? "lose"
        : "gaveup";
  }
  return true;
}

async function start() {
  diffSel.value = localStorage.getItem(DIFF_KEY) ?? "medium";
  if (!supabase) {
    say("The game isn't connected to its database yet.");
    return;
  }
  say("Loading players…");
  try {
    S.uid = await ensureSession(supabase);
    [S.teams, S.players] = await Promise.all([loadTeams(supabase), loadPlayers(supabase)]);
    S.index = buildIndex(S.players, S.teams);
    say(null);
  } catch (e) {
    say(`Couldn't load the game: ${(e as Error).message}`);
    return;
  }

  wireSearch({
    input,
    list: $<HTMLUListElement>("sugg"),
    index: () => S.index,
    teams: () => S.teams,
    exclude: () => new Set(S.guesses.map((g) => g.player_id)),
    onPick: guess,
  });
  $("new-btn").onclick = () => newGame();
  $("give-btn").onclick = () => giveUp();
  diffSel.onchange = () => newGame();

  if (await resume().catch(() => false)) {
    S.busy = false;
    render();
    if (!S.over) input.focus();
  } else {
    await newGame();
  }
}

start();
