/**
 * Daily puzzle results kept on this device (no accounts), and the stats built from them.
 * Easy and Hard are separate puzzles with separate stats and streaks.
 * A new phone or cleared browser data starts over, like most daily word games.
 */

export type DailyMode = "easy" | "hard";
export const MODES: DailyMode[] = ["easy", "hard"];
export const MODE_LABEL: Record<DailyMode, string> = { easy: "Easy", hard: "Hard" };

const HISTORY_KEY = "pfg.daily.v2";
const OLD_HISTORY_KEY = "pfg.daily.history"; // before Easy/Hard; those puzzles were Hard
const FIRST_DAY = "2026-12-18"; // puzzle #1; must match public.daily_number()
const ZONE = "America/Chicago"; // the day turns over at midnight Central, as on the server

export type DayResult = { number: number; solved: boolean; guesses: number };
type History = Record<string, DayResult>; // keyed by YYYY-MM-DD
type AllHistory = Record<DailyMode, History>;

function loadAll(): AllHistory {
  let all: AllHistory = { easy: {}, hard: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "null");
    if (raw && typeof raw === "object") all = { easy: raw.easy ?? {}, hard: raw.hard ?? {} };
  } catch {
    /* start fresh */
  }
  const old = localStorage.getItem(OLD_HISTORY_KEY);
  if (old) {
    try {
      all.hard = { ...JSON.parse(old), ...all.hard };
    } catch {
      /* ignore */
    }
    localStorage.setItem(HISTORY_KEY, JSON.stringify(all));
    localStorage.removeItem(OLD_HISTORY_KEY);
  }
  return all;
}

export function loadHistory(mode: DailyMode): History {
  return loadAll()[mode];
}

export function recordResult(mode: DailyMode, day: string, r: DayResult) {
  const all = loadAll();
  if (all[mode][day]) return; // the first finish of a day counts
  all[mode][day] = r;
  localStorage.setItem(HISTORY_KEY, JSON.stringify(all));
}

/** Today's date in Central time, YYYY-MM-DD. The server decides on the daily page; this is for the banner. */
export function todayCentral(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86_400_000;

export function puzzleNumber(day: string): number {
  return dayNum(day) - dayNum(FIRST_DAY) + 1;
}

export function stats(h: History, today = todayCentral()) {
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

export const dailyPath = (mode: DailyMode) => (mode === "hard" ? "/daily?mode=hard" : "/daily");
