import { LAST_GAME_KEY, NICK_KEY, type Ctx } from "../ctx";
import type { Player } from "../data";
import { boardHTML, LEGEND, miniRows, revealSentence } from "../board";
import { esc, wireSearch } from "../search";
import {
  endRound,
  removePlayer,
  getScoreboard,
  joinGame,
  myGameForCode,
  newRound,
  submitGuess,
  GameError,
  type Scoreboard,
  type ScoreboardPlayer,
} from "../game";
import { mountPicker } from "./picker";
import { shareText, wireShareButton } from "../share";

const POLL_MS = 15000; // safety net in case a live update is missed

/** A multiplayer game at /g/CODE: join form for newcomers, then the game with a live scoreboard. */
export function mountPlay(root: HTMLElement, ctx: Ctx, code: string) {
  code = code.toUpperCase();
  const link = `${location.origin}/g/${code}`;
  root.innerHTML = `
    <main class="wrap">
      <div class="gamebar">
        <div><span class="mute">Game code</span> <b class="code">${esc(code)}</b></div>
        <button class="ghost" id="share" type="button">Copy invite link</button>
      </div>
      <p class="notice" id="notice" role="alert" hidden></p>
      <div id="stage"><p class="mute">Loading…</p></div>
    </main>`;

  const $ = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const notice = $<HTMLParagraphElement>("#notice");
  const say = (m: string | null) => {
    notice.hidden = !m;
    notice.textContent = m ?? "";
  };

  $("#share").onclick = async () => {
    const text = `Join my Pro Football Guesser game: code ${code}`;
    try {
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: "Pro Football Guesser", text, url: link });
        return;
      }
      await navigator.clipboard.writeText(link);
      $("#share").textContent = "Link copied";
      setTimeout(() => ($("#share").textContent = "Copy invite link"), 2000);
    } catch (e) {
      // Share sheet closed: nothing to do. Clipboard blocked: show the link to copy by hand.
      if ((e as Error).name !== "AbortError") say(`Copy this link to invite friends: ${link}`);
    }
  };

  // ------------------------------------------------------------ join

  function showJoin(error?: string) {
    const nick = localStorage.getItem(NICK_KEY) ?? "";
    $("#stage").innerHTML = `
      <form class="card narrow-card" id="join" novalidate>
        <h2>Join game ${esc(code)}</h2>
        <label for="nick">Your nickname</label>
        <input id="nick" type="text" maxlength="20" autocomplete="nickname" value="${esc(nick)}">
        <p class="notice" id="join-err" role="alert" ${error ? "" : "hidden"}>${esc(error ?? "")}</p>
        <button class="pri" type="submit">Join</button>
        <p class="mute"><a href="/friends" data-link>Wrong code? Go back</a></p>
      </form>`;
    const input = $<HTMLInputElement>("#nick");
    input.focus();
    $<HTMLFormElement>("#join").addEventListener("submit", async (e) => {
      e.preventDefault();
      const nickname = input.value.trim();
      const err = $<HTMLParagraphElement>("#join-err");
      if (!nickname) {
        err.textContent = "Enter a nickname so others know who you are.";
        err.hidden = false;
        return;
      }
      const button = $<HTMLButtonElement>('#join button[type="submit"]');
      button.disabled = true;
      try {
        localStorage.setItem(NICK_KEY, nickname);
        const id = await joinGame(ctx.db, code, nickname);
        localStorage.setItem(LAST_GAME_KEY, code);
        startGame(id);
      } catch (e) {
        err.textContent = (e as Error).message;
        err.hidden = false;
        button.disabled = false;
      }
    });
  }

  // ------------------------------------------------------------ game

  function startGame(gameId: string) {
    $("#stage").innerHTML = `
      <p class="round-status" id="status" aria-live="polite"></p>
      <section id="reveal" class="result" hidden></section>
      <section id="me">
        <div class="search" id="search-wrap">
          <input id="q" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
            placeholder="Player or team, like Mahomes or Cowboys"
            aria-label="Search players" role="combobox" aria-autocomplete="list"
            aria-expanded="false" aria-controls="sugg">
          <ul id="sugg" role="listbox" aria-label="Matching players"></ul>
        </div>
        <div class="grid" id="board"></div>
        ${LEGEND}
      </section>
      <section id="host" class="host-panel" hidden></section>
      <section class="scores">
        <h2>Scoreboard</h2>
        <p class="mute small">Colors update live. Guessed names stay hidden until the round ends.</p>
        <ol id="scores"></ol>
      </section>`;

    const input = $<HTMLInputElement>("#q");
    let sb: Scoreboard | null = null;
    let busy = false;
    let fresh = 0;
    let pickerRound = 0; // round number the "next round" picker was built for
    let loading = false;
    let again = false;

    const me = () => sb?.players.find((p) => p.me);
    const isDone = (p: ScoreboardPlayer) => p.solved || p.guesses.length >= (sb?.game.max_guesses ?? 8);

    function playerLine(p: ScoreboardPlayer) {
      const n = p.guesses.length;
      const max = sb!.game.max_guesses;
      const state = !p.plays
        ? "Watching"
        : p.solved
          ? `Solved in ${n}`
          : n >= max
            ? "Out of guesses"
            : n === 0
              ? "Thinking…"
              : `${n}/${max}`;
      const tags = [p.is_host ? "host" : "", p.me ? "you" : ""].filter(Boolean).join(", ");
      const finished = sb!.game.status === "finished";
      const named =
        finished && p.guesses.length
          ? `<ol class="named">${p.guesses
              .map((g) => `<li>${esc((g.player_id && ctx.players.get(g.player_id)?.name) || "Former player")}</li>`)
              .join("")}</ol>`
          : "";
      return `<li class="score${p.solved ? " solved" : ""}">
        <div class="who"><b>${esc(p.nickname)}</b>${tags ? ` <small>(${tags})</small>` : ""}<span class="state">${esc(state)}</span></div>
        <div class="minis">${miniRows(p.guesses)}</div>
        ${named}
        ${sb!.game.is_host && !p.me ? `<button class="remove" type="button" data-seat="${Number(p.seat)}" data-nick="${esc(p.nickname)}">Remove</button>` : ""}
      </li>`;
    }

    function render() {
      if (!sb) return;
      const g = sb.game;
      const mine = me();
      const finished = g.status === "finished";
      const myGuesses = mine?.guesses ?? [];
      const iPlay = !!mine?.plays;
      const imDone = !!mine && isDone(mine);

      // status line
      let status: string;
      if (finished) status = `Round ${g.round} is over.`;
      else if (!iPlay) status = `Round ${g.round}: you're watching${g.is_host ? " (you picked the player)" : ""}.`;
      else if (mine!.solved) status = `Round ${g.round}: you got it in ${myGuesses.length}! Waiting for the others.`;
      else if (imDone) status = `Round ${g.round}: out of guesses. Waiting for the others.`;
      else status = `Round ${g.round}: ${g.max_guesses - myGuesses.length} guesses left.`;
      $("#status").textContent = status;

      // reveal
      const reveal = $("#reveal");
      if (finished && sb.reveal) {
        const winners = sb.players.filter((p) => p.solved).map((p) => p.nickname);
        reveal.hidden = false;
        reveal.innerHTML = `<h2>${winners.length ? `Solved by ${esc(winners.join(", "))}` : "Nobody got it"}</h2>
          <p>${revealSentence(ctx, sb.reveal)}</p>
          ${iPlay && myGuesses.length ? `<div class="result-actions"><button id="share-result" class="ghost-light" type="button">Share my result</button></div>
            <textarea id="share-text" class="share-text" readonly hidden aria-label="Your result, ready to copy"></textarea>` : ""}
          ${g.is_host ? "" : `<p class="small">Waiting for the host to start the next round.</p>`}`;
        if (iPlay && myGuesses.length) {
          wireShareButton($<HTMLButtonElement>("#share-result"), $<HTMLTextAreaElement>("#share-text"), () =>
            shareText({
              guesses: myGuesses,
              solved: !!mine?.solved,
              max: g.max_guesses,
              where: `Game ${code}, round ${g.round}`,
              url: link,
            }),
          );
        }
      } else {
        reveal.hidden = true;
      }

      // my board
      $("#me").hidden = !iPlay && !myGuesses.length;
      $("#search-wrap").hidden = !iPlay || imDone || finished;
      input.disabled = busy;
      $("#board").innerHTML = boardHTML(ctx, myGuesses, {
        max: g.max_guesses,
        over: finished || imDone || !iPlay,
        fresh,
      });

      // scoreboard
      $("#scores").innerHTML = sb.players.map(playerLine).join("");
      for (const b of $("#scores").querySelectorAll<HTMLButtonElement>("button.remove")) {
        b.onclick = async () => {
          if (!confirm(`Remove ${b.dataset.nick} from this game? They won't be able to rejoin with this code.`)) return;
          b.disabled = true;
          try {
            await removePlayer(ctx.db, gameId, Number(b.dataset.seat));
            refresh();
          } catch (e) {
            say((e as Error).message);
            b.disabled = false;
          }
        };
      }

      // host controls
      const host = $("#host");
      host.hidden = !g.is_host;
      if (g.is_host && !finished) {
        if (pickerRound !== -g.round) {
          pickerRound = -g.round;
          host.innerHTML = `<button class="ghost" id="end" type="button">End round now</button>
            <span class="mute small">Reveals the answer to everyone.</span>`;
          $("#end").onclick = async () => {
            if (!confirm("End this round and reveal the answer to everyone?")) return;
            try {
              await endRound(ctx.db, gameId);
              refresh();
            } catch (e) {
              say((e as Error).message);
            }
          };
        }
      } else if (g.is_host && finished && pickerRound !== g.round) {
        pickerRound = g.round;
        host.innerHTML = `<h2>Next round</h2><div id="next"></div>`;
        mountPicker($("#next"), ctx, {
          submitLabel: "Start next round",
          onSubmit: async (choice) => {
            await newRound(ctx.db, gameId, choice);
            fresh = 0;
            await refresh();
          },
        });
      }
    }

    async function refresh() {
      if (loading) {
        again = true;
        return;
      }
      loading = true;
      try {
        sb = await getScoreboard(ctx.db, gameId);
        say(null);
        render();
      } catch (e) {
        if (e instanceof GameError && (e.kind === "gone" || e.kind === "removed")) {
          stop();
          gone(e.kind === "removed");
          return;
        }
        say(
          e instanceof GameError && e.kind === "network"
            ? "Can't reach the game right now. It will catch up as soon as your connection is back."
            : `Something went wrong loading the game: ${(e as Error).message}. Retrying…`,
        );
      } finally {
        loading = false;
        if (again) {
          again = false;
          refresh();
        }
      }
    }

    async function guess(p: Player) {
      if (busy || !sb) return;
      busy = true;
      render();
      say(null);
      try {
        const r = await submitGuess(ctx.db, gameId, p.id);
        fresh = r.guess_no;
        await refresh();
      } catch (e) {
        say((e as Error).message);
        await refresh();
      } finally {
        busy = false;
        render();
        if (!input.closest("[hidden]")) input.focus();
      }
    }

    wireSearch({
      input,
      list: $<HTMLUListElement>("#sugg"),
      index: () => ctx.index,
      teams: () => ctx.teams,
      exclude: () => new Set((me()?.guesses ?? []).map((g) => g.player_id ?? "")),
      onPick: guess,
      signal: ctx.signal,
    });

    // Live updates: any join, guess or round change touches the games row.
    const channel = ctx.db
      .channel(`game-${gameId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "games", filter: `id=eq.${gameId}` }, () =>
        refresh(),
      )
      .subscribe();
    const timer = setInterval(refresh, POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible, { signal: ctx.signal });
    window.addEventListener(
      "offline",
      () => say("You're offline. The game will catch up when you're back online."),
      { signal: ctx.signal },
    );
    window.addEventListener("online", () => refresh(), { signal: ctx.signal });
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      ctx.db.removeChannel(channel);
    }
    ctx.signal.addEventListener("abort", stop);

    /** The game ended or expired, or the host removed you: say so and offer a way out. */
    function gone(removed = false) {
      if (localStorage.getItem(LAST_GAME_KEY) === code) localStorage.removeItem(LAST_GAME_KEY);
      say(null);
      $("#stage").innerHTML = `
        <section class="card narrow-card">
          <h2>${removed ? `You're no longer in game ${esc(code)}` : `Game ${esc(code)} has ended`}</h2>
          <p>${removed ? "The host removed you from this game." : "Games close 24 hours after the last guess."} Start a new one, or play solo.</p>
          <p><a class="btn pri" href="/host" data-link>Host a new game</a> <a class="btn" href="/solo" data-link>Play solo</a></p>
        </section>`;
    }

    refresh().then(() => {
      if (!input.closest("[hidden]")) input.focus();
    });
  }

  // ------------------------------------------------------------ start

  myGameForCode(ctx.db, code)
    .then((id) => {
      if (ctx.signal.aborted) return;
      if (id) {
        localStorage.setItem(LAST_GAME_KEY, code);
        startGame(id);
      } else {
        // Not in this game (or it has expired): drop a stale "Back to game" link, then offer to join.
        if (localStorage.getItem(LAST_GAME_KEY) === code) localStorage.removeItem(LAST_GAME_KEY);
        showJoin();
      }
    })
    .catch((e) => {
      say((e as Error).message);
      $("#stage").innerHTML = `<p><button class="pri" type="button" id="retry">Try again</button></p>`;
      $("#retry").onclick = () => ctx.go(location.pathname);
    });
}
