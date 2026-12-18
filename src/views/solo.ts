import { DIFF_KEY, type Ctx } from "../ctx";
import type { Player } from "../data";
import { boardHTML, LEGEND, revealSentence } from "../board";
import { esc, wireSearch } from "../search";
import { friendsStrip, wireFriendsStrip } from "./friends";
import { shareText, wireShareButton } from "../share";
import {
  loadHistory,
  MODE_LABEL,
  puzzleNumber,
  stats,
  todayCentral,
  type DailyMode,
  type DayResult,
} from "../daily-stats";
import {
  createSoloGame,
  endRound,
  getReveal,
  loadGame,
  submitGuess,
  type Difficulty,
  type GuessResult,
  type Reveal,
} from "../game";

const GAME_KEY = "pfg.solo.game";

/** Solo: a random secret, one player, guesses checked by the same server functions as multiplayer. */
export function mountSolo(root: HTMLElement, ctx: Ctx) {
  root.innerHTML = `
    <main class="wrap">
      ${dailyBanner()}
      ${friendsStrip()}
      <h2 class="solo-h">Solo game</h2>
      <div class="bar solo-bar">
        <label for="diff">Secret player from</label>
        <select id="diff">
          <option value="easy">Starting QB, RB, WR, TE</option>
          <option value="medium">Any starter</option>
          <option value="hard">Anyone on a roster</option>
        </select>
        <button class="pri" id="new-btn" type="button">New game</button>
      </div>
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
      <div class="grid" id="board" aria-live="polite"></div>
      ${LEGEND}
      <div id="result" class="result" hidden></div>
    </main>`;

  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const diffSel = $<HTMLSelectElement>("diff");
  const input = $<HTMLInputElement>("q");
  const notice = $<HTMLParagraphElement>("notice");

  const S = {
    gameId: null as string | null,
    maxGuesses: 8,
    guesses: [] as GuessResult[],
    over: null as "win" | "lose" | "gaveup" | null,
    reveal: null as Reveal | null,
    busy: true,
    fresh: 0,
  };

  const say = (message: string | null) => {
    notice.hidden = !message;
    notice.textContent = message ?? "";
  };

  function render() {
    $("left").textContent = String(S.maxGuesses - S.guesses.length);
    $("board").innerHTML = boardHTML(ctx, S.guesses, { max: S.maxGuesses, over: !!S.over, fresh: S.fresh });

    const playing = !!S.gameId && !S.over;
    input.disabled = !playing || S.busy;
    $<HTMLButtonElement>("give-btn").disabled = !playing || S.busy;
    $<HTMLButtonElement>("new-btn").disabled = S.busy;

    const result = $("result");
    if (S.over && S.reveal) {
      const n = S.guesses.length;
      const heading =
        S.over === "win"
          ? `Got it in ${n} ${n === 1 ? "guess" : "guesses"}`
          : S.over === "gaveup"
            ? "Here's who it was"
            : "Out of guesses";
      result.hidden = false;
      result.innerHTML = `<h2>${heading}</h2><p>${revealSentence(ctx, S.reveal)}</p>
        <div class="result-actions">
          <button id="again" type="button">Play again</button>
          ${S.guesses.length ? `<button id="share" class="ghost-light" type="button">Share result</button>` : ""}
        </div>
        <textarea id="share-text" class="share-text" readonly hidden aria-label="Your result, ready to copy"></textarea>`;
      $("again").onclick = () => newGame();
      if (S.guesses.length) {
        wireShareButton($<HTMLButtonElement>("share"), $<HTMLTextAreaElement>("share-text"), () =>
          shareText({
            guesses: S.guesses,
            solved: S.over === "win",
            max: S.maxGuesses,
            difficulty: diffSel.value as Difficulty,
            url: `${location.origin}/`,
          }),
        );
      }
    } else {
      result.hidden = true;
    }
  }

  async function finish(kind: "win" | "lose" | "gaveup") {
    if (!S.gameId) return;
    S.over = kind;
    S.reveal = await getReveal(ctx.db, S.gameId);
  }

  async function newGame(focus = true) {
    S.busy = true;
    render();
    say(null);
    try {
      const diff = diffSel.value as Difficulty;
      localStorage.setItem(DIFF_KEY, diff);
      S.gameId = await createSoloGame(ctx.db, diff);
      localStorage.setItem(GAME_KEY, S.gameId);
      S.guesses = [];
      S.over = null;
      S.reveal = null;
      S.fresh = 0;
    } catch (e) {
      say(`Couldn't start a game: ${(e as Error).message}`);
    } finally {
      S.busy = false;
      render();
      if (focus) input.focus();
    }
  }

  async function guess(p: Player) {
    if (!S.gameId || S.over || S.busy) return;
    S.busy = true;
    render();
    say(null);
    try {
      const r = await submitGuess(ctx.db, S.gameId, p.id);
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
      await endRound(ctx.db, S.gameId);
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
    const saved = await loadGame(ctx.db, id, ctx.uid);
    if (!saved) return false;
    S.gameId = id;
    S.maxGuesses = saved.game.max_guesses;
    S.guesses = saved.guesses;
    diffSel.value = saved.game.difficulty;
    if (saved.game.status === "finished") {
      const reveal = await getReveal(ctx.db, id);
      S.reveal = reveal;
      S.over = saved.guesses.some((g) => g.player_id === reveal.player_id)
        ? "win"
        : saved.guesses.length >= saved.game.max_guesses
          ? "lose"
          : "gaveup";
    }
    return true;
  }

  // On phones, don't pop the keyboard open on arrival; it would cover the page.
  const touch = matchMedia("(pointer: coarse)").matches;
  diffSel.value = localStorage.getItem(DIFF_KEY) ?? "medium";
  wireFriendsStrip(root, ctx);
  wireSearch({
    input,
    list: $<HTMLUListElement>("sugg"),
    index: () => ctx.index,
    teams: () => ctx.teams,
    exclude: () => new Set(S.guesses.map((g) => g.player_id)),
    onPick: guess,
    signal: ctx.signal,
  });
  $("new-btn").onclick = () => newGame();
  $("give-btn").onclick = () => giveUp();
  diffSel.onchange = () => newGame();

  render();
  resume()
    .catch(() => false)
    .then((ok) => {
      if (ctx.signal.aborted) return;
      if (ok) {
        S.busy = false;
        render();
        if (!S.over && !touch) input.focus();
      } else {
        newGame(!touch);
      }
    });
}

/** The daily puzzles' entry point at the top of the home page: play them, or how today went. */
function dailyBanner(): string {
  const day = todayCentral();
  const n = puzzleNumber(day);
  const easy = loadHistory("easy")[day];
  const hard = loadHistory("hard")[day];
  const how = (m: DailyMode, r?: DayResult) => {
    if (!r) return "";
    const streak = stats(loadHistory(m)).current;
    return `${MODE_LABEL[m]}: ${r.solved ? `solved in ${r.guesses}` : "not solved"}${streak > 1 ? ` (${streak}-day streak)` : ""}`;
  };
  if (!easy && !hard) {
    return `<div class="daily-banner">
      <span><b>Daily puzzle #${n}</b> Same player for everyone today</span>
      <span class="daily-actions"><a class="btn pri" href="/daily" data-link>Play today's puzzle</a>
      <a class="hard-link" href="/daily?mode=hard" data-link>or try Hard</a></span></div>`;
  }
  const lines = [how("easy", easy), how("hard", hard)].filter(Boolean).join(" · ");
  const next = !easy
    ? `<a class="btn pri" href="/daily" data-link>Play Easy</a>`
    : !hard
      ? `<a class="btn" href="/daily?mode=hard" data-link>Try Hard</a>`
      : `<a class="btn" href="/daily" data-link>See stats</a>`;
  return `<div class="daily-banner${easy && hard ? " done" : ""}">
      <span><b>Daily puzzle #${n}</b> ${esc(lines)}</span>
      <span class="daily-actions">${next}</span></div>`;
}
