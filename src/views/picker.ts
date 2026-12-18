import { DIFF_KEY, type Ctx } from "../ctx";
import type { Player } from "../data";
import { esc, wireSearch } from "../search";
import type { Difficulty, SecretChoice } from "../game";

let seq = 0;

/**
 * "Who's the secret player?" form, used when hosting a game and when starting the next round.
 * Random from a difficulty pool (host chooses whether to play), or a player the host picks
 * (any player; the host then watches).
 */
export function mountPicker(
  root: HTMLElement,
  ctx: Ctx,
  opts: { submitLabel: string; extraFields?: string; onSubmit: (c: SecretChoice) => Promise<void> },
) {
  const id = `pk${++seq}`;
  root.innerHTML = `
    <form class="picker" id="${id}" novalidate>
      ${opts.extraFields ?? ""}
      <fieldset>
        <legend>Secret player</legend>
        <label class="choice"><input type="radio" name="${id}-mode" value="random" checked> Random</label>
        <label class="choice"><input type="radio" name="${id}-mode" value="pick"> I'll pick one</label>
      </fieldset>
      <div class="pk-random">
        <label for="${id}-diff">Pick from</label>
        <select id="${id}-diff">
          <option value="easy">Starting QB, RB, WR, TE</option>
          <option value="medium">Any starter</option>
          <option value="hard">Anyone on a roster</option>
        </select>
        <label class="check"><input type="checkbox" id="${id}-plays" checked> I'm playing too</label>
      </div>
      <div class="pk-pick" hidden>
        <div class="search">
          <input id="${id}-q" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
            placeholder="Search for the secret player" aria-label="Search for the secret player"
            role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-sugg">
          <ul id="${id}-sugg" class="sugg" role="listbox" aria-label="Matching players"></ul>
        </div>
        <p class="picked" id="${id}-picked">No player picked yet. You'll watch this round, since you know the answer.</p>
      </div>
      <p class="notice" id="${id}-err" role="alert" hidden></p>
      <button class="pri" type="submit">${esc(opts.submitLabel)}</button>
    </form>`;

  const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const form = q<HTMLFormElement>(`#${id}`);
  const diff = q<HTMLSelectElement>(`#${id}-diff`);
  const plays = q<HTMLInputElement>(`#${id}-plays`);
  const err = q<HTMLParagraphElement>(`#${id}-err`);
  const picked = q<HTMLParagraphElement>(`#${id}-picked`);
  let pick: Player | null = null;

  diff.value = localStorage.getItem(DIFF_KEY) ?? "medium";
  const mode = () => q<HTMLInputElement>(`input[name="${id}-mode"]:checked`).value;
  const sync = () => {
    q<HTMLElement>(".pk-random").hidden = mode() !== "random";
    q<HTMLElement>(".pk-pick").hidden = mode() !== "pick";
  };
  form.addEventListener("change", sync);

  wireSearch({
    input: q<HTMLInputElement>(`#${id}-q`),
    list: q<HTMLUListElement>(`#${id}-sugg`),
    index: () => ctx.index,
    teams: () => ctx.teams,
    exclude: () => new Set(),
    onPick: (p) => {
      pick = p;
      const t = ctx.teams.get(p.team);
      picked.innerHTML = `Secret player: <b>${esc(p.name)}</b>, ${esc(p.pos)} #${p.num}, ${esc(t?.name ?? p.team)}. You'll watch this round.`;
    },
    signal: ctx.signal,
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.hidden = true;
    const isPick = mode() === "pick";
    if (isPick && !pick) {
      err.textContent = "Search for a player and choose one from the list.";
      err.hidden = false;
      return;
    }
    const button = q<HTMLButtonElement>('button[type="submit"]');
    button.disabled = true;
    try {
      localStorage.setItem(DIFF_KEY, diff.value);
      await opts.onSubmit({
        difficulty: diff.value as Difficulty,
        playerId: isPick ? pick!.id : null,
        hostPlays: !isPick && plays.checked,
      });
    } catch (e) {
      err.textContent = (e as Error).message;
      err.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
}
