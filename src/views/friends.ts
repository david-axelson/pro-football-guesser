import { LAST_GAME_KEY } from "../ctx";
import { esc } from "../search";

/**
 * /friends: start a game for friends, or join one with a code. Needs no game data,
 * so it shows at once. Invite links (/g/CODE) skip this page entirely.
 */
export function mountFriends(root: HTMLElement, go: (path: string) => void, signal: AbortSignal) {
  const last = localStorage.getItem(LAST_GAME_KEY);
  root.innerHTML = `
    <main class="wrap narrow friends-page">
      <h2>Play with friends</h2>
      ${last ? `<p class="rejoin-line"><a href="/g/${esc(last)}" data-link>Back to game ${esc(last)}</a></p>` : ""}
      <section class="card choice-card" aria-labelledby="host-h">
        <h3 id="host-h">Start a game</h3>
        <p class="mute">You pick the kind of player, then send friends the link or the code. Everyone guesses the same player and you see each other's progress.</p>
        <a class="btn pri" href="/host" data-link>Host a game</a>
      </section>
      <p class="or" aria-hidden="true"><span>or</span></p>
      <section class="card choice-card" aria-labelledby="join-h">
        <h3 id="join-h">Join a friend's game</h3>
        <p class="mute">Got a link? Just open it. Got a code? Type it here.</p>
        <form class="join" id="join" novalidate>
          <label for="code" class="sr-only">Game code</label>
          <input id="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters"
            spellcheck="false" maxlength="5" placeholder="CODE" aria-describedby="join-err">
          <button type="submit">Join</button>
        </form>
        <p class="notice" id="join-err" role="alert" hidden></p>
      </section>
    </main>`;

  const input = root.querySelector<HTMLInputElement>("#code")!;
  const err = root.querySelector<HTMLParagraphElement>("#join-err")!;
  input.addEventListener(
    "input",
    () => {
      input.value = input.value.toUpperCase().replace(/[^A-Z]/g, "");
      err.hidden = true;
    },
    { signal },
  );
  root.querySelector<HTMLFormElement>("#join")!.addEventListener(
    "submit",
    (e) => {
      e.preventDefault();
      const code = input.value.trim().toUpperCase();
      // New codes are 5 letters; games started before the change still have 4.
      if (!/^[A-Z]{4,5}$/.test(code)) {
        err.textContent = "Game codes are 5 letters.";
        err.hidden = false;
        input.focus();
        return;
      }
      go(`/g/${code}`);
    },
    { signal },
  );
}
