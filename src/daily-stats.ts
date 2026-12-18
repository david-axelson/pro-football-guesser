/**
 * Daily puzzle results kept on this device (no accounts), and the stats built from them.
 * A new phone or cleared browser data starts over, like most daily word games.
 */

const HISTORY_KEY = "pfg.daily.history";
const FIRST_DAY = "2026-12-18"; // puzzle #1; must match public.daily_number()
const ZONE = "America/Chicago"; // the day turns over at midnight Central, as on the server

export type DayResult = { number: number; solved: boolean; guesses: number };
type History = Record<string, DayResult>; // keyed by YYYY-MM-DD

export function loadHistory(): History {
  try {
    const h = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "{}");
    return h && typeof h === "object" ? h : {};
  } catch {
    return {};
  }
}

export function recordResult(day: string, r: DayResult) {
  const h = loadHistory();
  if (h[day]) return; // the first finish of a day counts
  h[day] = r;
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h));
}

/** Today's date in Central time, YYYY-MM-DD. The server decides on the daily page; this is for the banner. */
export function todayCentral(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;

export function puzzleNumber(day: string): number {
  return dayNum(day) - dayNum(FIRST_DAY) + 1;
}

export function stats(h: History = loadHistory(), today = todayCentral()) {
  const days = Object.keys(h).sort();
  const played = days.length;
  const wins = days.filter((d) => h[d].solved).length;
  const dist = Array.from({ length: 8 }, (_, i) => days.filter((d) => h[d].solved && h[d].guesses === i + 1).length);

  // Best streak: the longest run of solved puzzles on consecutive days.
  let best = 0;
  let run = 0;
  let prev = -Infinity;
  for (const d of days) {
    const n = dayNum(d);
    run = h[d].solved ? (n === prev + 1 ? run + 1 : 1) : 0;
    best = Math.max(best, run);
    prev = n;
  }

  // Current streak: solved days running back from today (or yesterday, if today isn't played yet).
  let current = 0;
  let n = dayNum(today);
  if (!h[today]) n -= 1;
  for (;;) {
    const d = new Date(n * 86_400_000).toISOString().slice(0, 10);
    if (!h[d]?.solved) break;
    current++;
    n--;
  }

  return { played, winPct: played ? Math.round((wins / played) * 100) : 0, current, best, dist };
}

/** "5h 12m" until a time. */
export function untilText(at: Date, now = new Date()): string {
  const mins = Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 60_000));
  const h = Math.floor(mins / 60);
  return h ? `${h}h ${mins % 60}m` : `${mins}m`;
}
