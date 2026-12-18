import type { Difficulty, Mark } from "./game";

const SQUARE: Record<Mark, string> = { hit: "🟩", near: "🟨", miss: "⬜" };
const LEVEL: Record<Difficulty, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

/**
 * A spoiler-free result to paste into a group text: no player names, just the
 * score and one row of squares per guess (conference, division, team, position, number).
 *
 *   Pro Football Guesser · Medium · 4/8
 *   ⬜⬜⬜🟨⬜
 *   🟩⬜⬜⬜🟨
 *   🟩🟩⬜🟨⬜
 *   🟩🟩🟩🟩🟩
 *   https://…
 */
export function shareText(opts: {
  guesses: { conf: Mark; div: Mark; team: Mark; pos: Mark; num: Mark }[];
  solved: boolean;
  max: number;
  /** Solo only; in multiplayer the host may have hand-picked the player. */
  difficulty?: Difficulty;
  /** Daily only: the puzzle number and mode, shown as "Pro Football Guesser #12 Easy". */
  number?: number;
  mode?: string;
  /** Multiplayer only: "Game ABCD, round 2". */
  where?: string;
  url: string;
}) {
  const score = `${opts.solved ? opts.guesses.length : "X"}/${opts.max}`;
  const name = opts.number
    ? `Pro Football Guesser #${opts.number}${opts.mode ? ` ${opts.mode}` : ""}`
    : "Pro Football Guesser";
  const head = [name, opts.where, opts.difficulty && LEVEL[opts.difficulty], score].filter(Boolean).join(" · ");
  const rows = opts.guesses.map((g) => [g.conf, g.div, g.team, g.pos, g.num].map((m) => SQUARE[m]).join(""));
  return [head, ...rows, opts.url].join("\n");
}

/**
 * Opens the share sheet on phones; copies to the clipboard elsewhere.
 * Returns what happened so the button can say so. If both are blocked, the
 * caller shows the text to copy by hand.
 */
export async function shareOrCopy(text: string): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ text });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled";
      // fall through to the clipboard
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return "copied";
  } catch {
    return "failed";
  }
}

/** Wires a Share button: shares or copies, says "Copied", or reveals the text to copy by hand. */
export function wireShareButton(button: HTMLButtonElement, fallback: HTMLTextAreaElement, text: () => string) {
  const label = button.textContent;
  button.onclick = async () => {
    const t = text();
    const r = await shareOrCopy(t);
    if (r === "copied") {
      button.textContent = "Copied!";
      setTimeout(() => (button.textContent = label), 2000);
    } else if (r === "failed") {
      fallback.value = t;
      fallback.hidden = false;
      fallback.rows = t.split("\n").length;
      fallback.focus();
      fallback.select();
    }
  };
}
