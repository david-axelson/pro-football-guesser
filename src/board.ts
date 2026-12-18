import type { Ctx } from "./ctx";
import type { BoardGuess, GuessResult, Reveal } from "./game";
import { esc } from "./search";

const SAY: Record<string, string> = { hit: "match", near: "close", miss: "no match" };

/** One colored tile. The color is also spelled out for screen readers. */
export function tile(mark: string, big: string | number, small = "", what = "") {
  return `<div class="tile ${mark}"><b>${esc(big)}</b>${small ? `<span>${esc(small)}</span>` : ""}<i class="sr-only">${esc(
    [what, SAY[mark] ?? ""].filter(Boolean).join(": "),
  )}</i></div>`;
}

/** One full row: the guessed player's name and five labelled tiles. */
export function guessRow(ctx: Ctx, g: BoardGuess, fresh = false) {
  const p = g.player_id ? ctx.players.get(g.player_id) : undefined;
  const t = p ? ctx.teams.get(p.team) : undefined;
  if (!p || !t) {
    // A player who has since left the active rosters: show the colors without labels.
    return `<div class="row"><div class="name"><b>Former player</b></div>${[g.conf, g.div, g.team, g.pos, g.num]
      .map((m) => tile(m, "–"))
      .join("")}</div>`;
  }
  const dir = g.num_dir === "up" ? "▲ higher" : g.num_dir === "down" ? "▼ lower" : "";
  return `<div class="row${fresh ? " fresh" : ""}">
    <div class="name"><b>${esc(p.name)}</b><small>${esc(t.name)}</small></div>
    ${tile(g.conf, t.conference, "", "conference")}
    ${tile(g.div, t.division, t.conference, "division")}
    ${tile(g.team, p.team, "", "team")}
    ${tile(g.pos, p.pos, "", "position")}
    ${tile(g.num, p.num, dir, "number")}
  </div>`;
}

const HEAD = `<div class="row head"><div class="n">Player</div><div>Conf</div><div>Div</div><div>Team</div><div>Pos</div><div>Number</div></div>`;

/** The guess board: header, guesses, and up to three empty rows while still guessing. */
export function boardHTML(ctx: Ctx, guesses: BoardGuess[], opts: { max: number; over: boolean; fresh?: number }) {
  const left = opts.max - guesses.length;
  const blanks = opts.over
    ? ""
    : Array.from(
        { length: Math.max(0, Math.min(3, left)) },
        () => `<div class="row">${'<div class="empty"></div>'.repeat(6)}</div>`,
      ).join("");
  return HEAD + guesses.map((g) => guessRow(ctx, g, g.guess_no === opts.fresh)).join("") + blanks;
}

export const LEGEND = `<div class="legend">
  <span><i class="hit"></i>Match</span>
  <span><i class="near"></i>Close: same position group, or number within 5</span>
  <span><i class="miss"></i>No match</span>
</div>`;

/** "The player was …" sentence for the reveal. */
export function revealSentence(ctx: Ctx, r: Reveal) {
  const teamName = ctx.teams.get(r.team)?.name ?? r.team;
  return `The player was <b>${esc(r.name)}</b>, ${esc(r.pos)} #${r.num} for the ${esc(teamName)}
    (${esc(r.conference)} ${esc(r.division)}), from ${esc(r.college || "no college listed")}.`;
}

/** Small colored squares for the scoreboard: one line per guess, no names. */
export function miniRows(guesses: Pick<GuessResult, "conf" | "div" | "team" | "pos" | "num">[]) {
  return guesses
    .map(
      (g) =>
        `<div class="mini" role="img" aria-label="${esc(
          ["conference", "division", "team", "position", "number"]
            .map((w, k) => `${w} ${SAY[[g.conf, g.div, g.team, g.pos, g.num][k]]}`)
            .join(", "),
        )}">${[g.conf, g.div, g.team, g.pos, g.num].map((m) => `<i class="${m}"></i>`).join("")}</div>`,
    )
    .join("");
}
