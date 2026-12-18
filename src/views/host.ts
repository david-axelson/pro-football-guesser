import { LAST_GAME_KEY, NICK_KEY, type Ctx } from "../ctx";
import { createGame } from "../game";
import { esc } from "../search";
import { mountPicker } from "./picker";

export function mountHost(root: HTMLElement, ctx: Ctx) {
  root.innerHTML = `
    <main class="wrap narrow">
      <h2>Host a game</h2>
      <p class="mute">You'll get a code to share. Friends can join any time during a round.</p>
      <div id="picker"></div>
    </main>`;

  const nick = localStorage.getItem(NICK_KEY) ?? "";
  mountPicker(root.querySelector<HTMLElement>("#picker")!, ctx, {
    submitLabel: "Create game",
    extraFields: `
      <label for="host-nick">Your nickname</label>
      <input id="host-nick" type="text" maxlength="20" autocomplete="nickname" value="${esc(nick)}" required>`,
    onSubmit: async (choice) => {
      const nickname = root.querySelector<HTMLInputElement>("#host-nick")!.value.trim();
      if (!nickname) throw new Error("Enter a nickname so friends know who's hosting.");
      localStorage.setItem(NICK_KEY, nickname);
      const { code } = await createGame(ctx.db, nickname, choice);
      localStorage.setItem(LAST_GAME_KEY, code);
      ctx.go(`/g/${code}`);
    },
  });
}
