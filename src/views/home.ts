import { LAST_GAME_KEY } from "../ctx";
import { esc } from "../search";
import {
  dailyPath,
  loadHistory,
  MODE_LABEL,
  puzzleNumber,
  stats,
  todayCentral,
  type DailyMode,
  type DayResult,
} from "../daily-stats";

/** The daily mode this device last guessed in; the menu's daily button opens that one. */
export const LAST_MODE_KEY = "pfg.daily.mode";

/**
 * The home menu at /. It needs no game data, so it shows at once while sign-in and
 * the player list load in the background.
 */
export function mountHome(root: HTMLElement) {
  const day = todayCentral();
  const n = puzzleNumber(day);
  const res: Record<DailyMode, DayResult | undefined> = {
    easy: loadHistory("easy")[day],
    hard: loadHistory("hard")[day],
  };
  const how = (m: DailyMode) => {
    const r = res[m];
    if (!r) return `${MODE_LABEL[m]}: not played yet`;
    const streak = stats(loadHistory(m)).current;
    return `${MODE_LABEL[m]}: ${r.solved ? `solved in ${r.guesses}` : "not solved"}${
      streak > 1 ? ` · ${streak}-day streak` : ""
    }`;
  };
  // Open the mode still to play; with both or neither done, the one played last.
  const last: DailyMode = localStorage.getItem(LAST_MODE_KEY) === "hard" ? "hard" : "easy";
  const target: DailyMode = res.easy && !res.hard ? "hard" : res.hard && !res.easy ? "easy" : last;
  const played = res.easy || res.hard;
  const rejoin = localStorage.getItem(LAST_GAME_KEY);

  root.innerHTML = `
    <main class="wrap narrow home">
      <h2 class="sr-only">Choose a game</h2>
      <a class="menu-card daily" href="${dailyPath(target)}" data-link>
        <span class="menu-title">Daily puzzle <span class="menu-num">#${n}</span></span>
        ${
          played
            ? `<span class="menu-sub">${esc(how("easy"))}<br>${esc(how("hard"))}</span>`
            : `<span class="menu-sub">Same player for everyone today. Easy or Hard, one try each.</span>`
        }
        <span class="menu-go">${
          res.easy && res.hard ? "See your stats" : played ? `Play ${MODE_LABEL[target]}` : "Play today's puzzle"
        } →</span>
      </a>
      <a class="menu-card" href="/solo" data-link>
        <span class="menu-title">Solo game</span>
        <span class="menu-sub">Unlimited games. Pick how hard the secret player is.</span>
        <span class="menu-go">Play solo →</span>
      </a>
      <a class="menu-card" href="/friends" data-link>
        <span class="menu-title">Play with friends</span>
        <span class="menu-sub">Host a game and send the link, or join with a code.</span>
        <span class="menu-go">Play with friends →</span>
      </a>
      ${rejoin ? `<p class="rejoin-line"><a href="/g/${esc(rejoin)}" data-link>Back to game ${esc(rejoin)}</a></p>` : ""}
    </main>`;
}
