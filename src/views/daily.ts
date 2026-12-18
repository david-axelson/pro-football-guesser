import type { Ctx } from "../ctx";
import { friendsStrip, wireFriendsStrip } from "./friends";
import type { Player } from "../data";
import { boardHTML, LEGEND, revealSentence } from "../board";
import { esc, wireSearch } from "../search";
import { shareText, wireShareButton } from "../share";
import {
  dailyPath,
  loadHistory,
  MODE_LABEL,
  MODES,
  recordResult,
  stats,
  untilText,
  type DailyMode,
} from "../daily-stats";
import {
  endRound,
  getReveal,
  loadGame,
  startDaily,
  submitGuess,
  type DailyStart,
  type GuessResult,
  type Reveal,
} from "../game";

/** The daily mode this device last guessed in; the home page opens that one. */
const LAST_MODE_KEY = "pfg.daily.mode";

/**
 * The daily puzzle at /daily (Easy) and /daily?mode=hard: the same secret for everyone
 * today, one try at each.
 */
export function mountDaily(root: HTMLElement, ctx: Ctx) {
  // /daily?mode=hard and /daily pick a mode; the home page opens the one you played last.
  const asked = new URLSearchParams(location.search).get("mode");
  const mode: DailyMode =
    asked === "hard" || (location.pathname === "/" && !asked && localStorage.getItem(LAST_MODE_KEY) === "hard")
      ? "hard"
      : "easy";
  root.innerHTML = `
    <main class="wrap">
      ${friendsStrip()}
      <div class="daily-head">
        <h2 class="solo-h" id="title">Daily puzzle</h2>
        <nav class="modes" aria-label="Puzzle difficulty">
          ${MODES.map(
            (m) =>
              `<a href="${dailyPath(m)}" data-link${m === mode ? ' aria-current="page"' : ""}>${MODE_LABEL[m]}</a>`,
          ).join("")}
        </nav>
      </div>
      <p class="mute small daily-sub">${
        mode === "easy"
          ? "A starting QB, RB, WR or TE."
          : "Any starter except linemen on offense, kickers and punters: defense is in play."
      } Same player for everyone today, one try. New puzzles every midnight Central.</p>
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
      <div class="grid" id="board" aria-live="polite"></div>
      ${LEGEND}
      <p class="solo-link"><a href="/solo" data-link>Want more? Play unlimited solo games →</a></p>
      <div id="result" class="result" hidden></div>
      <section id="stats" class="card stats" hidden aria-labelledby="stats-h"></section>
    </main>`;

  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const input = $<HTMLInputElement>("q");
  const notice = $<HTMLParagraphElement>("notice");

  const S = {
    puzzle: null as DailyStart | null,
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

  function statsHTML() {
    const s = stats(loadHistory(mode));
    const top = Math.max(1, ...s.dist);
    const mine = S.over === "win" ? S.guesses.length : 0;
    return `
      <h2 id="stats-h">Your ${MODE_LABEL[mode]} stats</h2>
      <div class="stat-tiles">
        <div><b>${s.played}</b><span>Played</span></div>
        <div><b>${s.winPct}%</b><span>Solved</span></div>
        <div><b>${s.current}</b><span>Current streak</span></div>
        <div><b>${s.best}</b><span>Best streak</span></div>
      </div>
      <h3>Guesses to solve</h3>
      <ol class="dist">
        ${s.dist
          .map(
            (n, i) => `<li${i + 1 === mine ? ' class="mine"' : ""}><span>${i + 1}</span>
              <i data-w="${Math.round((n / top) * 100)}"><b>${n}</b></i></li>`,
          )
          .join("")}
      </ol>
      <p class="mute small">Kept on this device. A new phone or cleared browser data starts over.</p>`;
  }

  function render() {
    const p = S.puzzle;
    const otherMode: DailyMode = mode === "easy" ? "hard" : "easy";
    const other = { mode: otherMode, played: !!(p && loadHistory(otherMode)[p.day]) };
    $("title").textContent = p ? `Daily puzzle #${p.number}` : "Daily puzzle";
    document.title = `Daily ${MODE_LABEL[mode]} · Pro Football Guesser`;
    $("left").textContent = String(S.maxGuesses - S.guesses.length);
    $("board").innerHTML = boardHTML(ctx, S.guesses, { max: S.maxGuesses, over: !!S.over, fresh: S.fresh });

    const playing = !!p && !S.over;
    input.disabled = !playing || S.busy;
    $<HTMLButtonElement>("give-btn").disabled = !playing || S.busy;

    const result = $("result");
    const statsBox = $("stats");
    if (p && S.over && S.reveal) {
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
          ${n ? `<button id="share" type="button">Share result</button>` : ""}
          ${other.played
            ? `<a class="btn ghost-light" href="/solo" data-link>Play a solo game</a>`
            : `<a class="btn ghost-light" href="${dailyPath(other.mode)}" data-link>Try today's ${MODE_LABEL[other.mode]} puzzle</a>`}
        </div>
        <textarea id="share-text" class="share-text" readonly hidden aria-label="Your result, ready to copy"></textarea>
        <p class="next" id="next"></p>`;
      if (n) {
        wireShareButton($<HTMLButtonElement>("share"), $<HTMLTextAreaElement>("share-text"), () =>
          shareText({
            guesses: S.guesses,
            solved: S.over === "win",
            max: S.maxGuesses,
            number: p.number,
            mode: MODE_LABEL[mode],
            url: `${location.origin}${dailyPath(mode)}`,
          }),
        );
      }
      tick();
      statsBox.hidden = false;
      statsBox.innerHTML = statsHTML();
      // Bar widths: set from code, since the page's security policy blocks inline style attributes.
      for (const bar of statsBox.querySelectorAll<HTMLElement>("[data-w]")) {
        bar.style.width = `${Math.max(8, Number(bar.dataset.w))}%`;
      }
    } else {
      result.hidden = true;
      statsBox.hidden = true;
    }
  }

  /** The countdown to the next puzzle. */
  function tick() {
    const el = root.querySelector<HTMLParagraphElement>("#next");
    if (!el || !S.puzzle) return;
    const at = new Date(S.puzzle.next_at);
    el.innerHTML =
      at.getTime() <= Date.now()
        ? `A new puzzle is ready. <a href="/daily" data-link>Play it</a>`
        : `Next puzzle in ${esc(untilText(at))}`;
  }
  const timer = setInterval(tick, 30_000);
  ctx.signal.addEventListener("abort", () => clearInterval(timer));

  async function finish(kind: "win" | "lose" | "gaveup") {
    if (!S.puzzle) return;
    S.over = kind;
    S.reveal = await getReveal(ctx.db, S.puzzle.game_id);
    recordResult(mode, S.puzzle.day, { number: S.puzzle.number, solved: kind === "win", guesses: S.guesses.length });
  }

  async function guess(p: Player) {
    if (!S.puzzle || S.over || S.busy) return;
    S.busy = true;
    render();
    say(null);
    try {
      const r = await submitGuess(ctx.db, S.puzzle.game_id, p.id);
      localStorage.setItem(LAST_MODE_KEY, mode);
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
    if (!S.puzzle || S.over || S.busy) return;
    if (!confirm("Give up today's puzzle? It counts as unsolved and ends your streak.")) return;
    S.busy = true;
    render();
    try {
      await endRound(ctx.db, S.puzzle.game_id);
      S.fresh = 0;
      await finish("gaveup");
    } catch (e) {
      say((e as Error).message);
    } finally {
      S.busy = false;
      render();
    }
  }

  async function open() {
    const p = await startDaily(ctx.db, mode);
    const saved = await loadGame(ctx.db, p.game_id, ctx.uid);
    if (!saved) throw new Error("Couldn't load today's puzzle");
    S.puzzle = p;
    S.maxGuesses = saved.game.max_guesses;
    S.guesses = saved.guesses;
    if (saved.game.status === "finished") {
      const reveal = await getReveal(ctx.db, p.game_id);
      const kind = saved.guesses.some((g) => g.player_id === reveal.player_id)
        ? "win"
        : saved.guesses.length >= saved.game.max_guesses
          ? "lose"
          : "gaveup";
      S.over = kind;
      S.reveal = reveal;
      // Finished in another tab, or before this device kept stats: count it now.
      recordResult(mode, p.day, { number: p.number, solved: kind === "win", guesses: saved.guesses.length });
    }
  }

  wireSearch({
    input,
    list: $<HTMLUListElement>("sugg"),
    index: () => ctx.index,
    teams: () => ctx.teams,
    exclude: () => new Set(S.guesses.map((g) => g.player_id)),
    onPick: guess,
    signal: ctx.signal,
  });
  $("give-btn").onclick = () => giveUp();
  wireFriendsStrip(root, ctx);

  const touch = matchMedia("(pointer: coarse)").matches;
  render();
  open()
    .catch((e) => say(`Couldn't open today's puzzle: ${(e as Error).message}`))
    .finally(() => {
      if (ctx.signal.aborted) return;
      S.busy = false;
      render();
      if (S.puzzle && !S.over && !touch) input.focus();
    });
}
