import { LAST_GAME_KEY, type Ctx } from "../ctx";
import { esc } from "../search";

export function mountHome(root: HTMLElement, ctx: Ctx) {
  const last = localStorage.getItem(LAST_GAME_KEY);
  root.innerHTML = `
    <main class="wrap home">
      <section class="card">
        <h2>Play with friends</h2>
        <p>One person hosts and gets a 4-letter code. Everyone else joins on their own phone and guesses the same secret player.</p>
        <a class="btn pri" href="/host" data-link>Host a game</a>
        <form class="join" id="join" novalidate>
          <label for="code">Have a code?</label>
          <div class="join-row">
            <input id="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters"
              spellcheck="false" maxlength="4" placeholder="ABCD" aria-describedby="join-err">
            <button type="submit">Join</button>
          </div>
          <p class="notice" id="join-err" role="alert" hidden></p>
        </form>
        ${last ? `<p class="rejoin"><a href="/g/${esc(last)}" data-link>Back to game ${esc(last)}</a></p>` : ""}
      </section>
      <section class="card">
        <h2>Play solo</h2>
        <p>A random player, just you. Good for practice.</p>
        <a class="btn" href="/solo" data-link>Play solo</a>
      </section>
    </main>`;

  const input = root.querySelector<HTMLInputElement>("#code")!;
  const err = root.querySelector<HTMLParagraphElement>("#join-err")!;
  input.addEventListener("input", () => {
    input.value = input.value.toUpperCase().replace(/[^A-Z]/g, "");
  });
  root.querySelector<HTMLFormElement>("#join")!.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = input.value.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) {
      err.textContent = "Game codes are 4 letters.";
      err.hidden = false;
      return;
    }
    ctx.go(`/g/${code}`);
  });
}
