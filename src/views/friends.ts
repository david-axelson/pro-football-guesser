import { LAST_GAME_KEY, type Ctx } from "../ctx";
import { esc } from "../search";

/** The "Play with friends" strip at the top of the solo page: host a game, or join one by code. */
export function friendsStrip(): string {
  const last = localStorage.getItem(LAST_GAME_KEY);
  return `
    <section class="friends" aria-labelledby="friends-h">
      <h2 id="friends-h">Play with friends</h2>
      <a class="btn pri" href="/host" data-link>Host a game</a>
      <form class="join" id="join" novalidate>
        <label for="code" class="sr-only">Game code</label>
        <input id="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters"
          spellcheck="false" maxlength="5" placeholder="CODE" aria-describedby="join-err">
        <button type="submit">Join</button>
      </form>
      ${last ? `<a class="rejoin" href="/g/${esc(last)}" data-link>Back to game ${esc(last)}</a>` : ""}
      <p class="notice" id="join-err" role="alert" hidden></p>
    </section>`;
}

/** Wires the join form inside friendsStrip(). */
export function wireFriendsStrip(root: HTMLElement, ctx: Ctx) {
  const input = root.querySelector<HTMLInputElement>("#code")!;
  const err = root.querySelector<HTMLParagraphElement>("#join-err")!;
  input.addEventListener("input", () => {
    input.value = input.value.toUpperCase().replace(/[^A-Z]/g, "");
    err.hidden = true;
  });
  root.querySelector<HTMLFormElement>("#join")!.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = input.value.trim().toUpperCase();
    // New codes are 5 letters; games started before the change still have 4.
    if (!/^[A-Z]{4,5}$/.test(code)) {
      err.textContent = "Game codes are 5 letters.";
      err.hidden = false;
      input.focus();
      return;
    }
    ctx.go(`/g/${code}`);
  });
}
