import type { Player, Team } from "./data";

/** Lowercase, accents and punctuation stripped: "Jaxon Smith-Njigba" ~ "jaxon smith njigba". */
export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f.']/g, "")
    .replace(/-/g, " ");

export const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type SearchIndex = { players: Player[]; words: string[][] };

/**
 * Each player is searchable by name, team abbreviation, team name and position ("cowboys qb").
 * Every typed word must match the start of one of those words, so "te" finds tight ends
 * (and names like Terrell) but not the "te" inside "Winchester".
 */
export function buildIndex(players: Map<string, Player>, teams: Map<string, Team>): SearchIndex {
  const list = [...players.values()];
  return {
    players: list,
    words: list.map((p) => norm(`${p.name} ${p.team} ${teams.get(p.team)?.name ?? ""} ${p.pos}`).split(/\s+/)),
  };
}

export function search(index: SearchIndex, query: string, exclude: Set<string>, limit = 12): Player[] {
  const q = norm(query.trim());
  if (!q) return [];
  const words = q.split(/\s+/);
  const hits: Player[] = [];
  for (let i = 0; i < index.players.length; i++) {
    const p = index.players[i];
    if (exclude.has(p.id)) continue;
    const own = index.words[i];
    if (words.every((w) => own.some((t) => t.startsWith(w)))) hits.push(p);
  }
  const starts = (p: Player) => (norm(p.name).startsWith(q) ? 0 : 1);
  // Starters first, then names that begin with what was typed, then alphabetical.
  hits.sort((a, b) => a.tier - b.tier || starts(a) - starts(b) || a.name.localeCompare(b.name));
  return hits.slice(0, limit);
}

/**
 * Wires an input + listbox as an accessible autocomplete.
 * Arrow keys move, Enter or a tap picks, Escape closes.
 */
export function wireSearch(opts: {
  input: HTMLInputElement;
  list: HTMLUListElement;
  index: () => SearchIndex;
  teams: () => Map<string, Team>;
  exclude: () => Set<string>;
  onPick: (p: Player) => void;
  signal?: AbortSignal;
}) {
  const { input, list } = opts;
  let hits: Player[] = [];
  let sel = 0;

  const close = () => {
    hits = [];
    list.innerHTML = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const mark = () => {
    [...list.children].forEach((li, k) => {
      li.setAttribute("aria-selected", String(k === sel));
      if (k === sel) {
        input.setAttribute("aria-activedescendant", li.id);
        li.scrollIntoView({ block: "nearest" });
      }
    });
  };
  const draw = () => {
    hits = search(opts.index(), input.value, opts.exclude());
    sel = 0;
    const teams = opts.teams();
    list.innerHTML = hits
      .map(
        (p, k) =>
          `<li role="option" id="opt-${esc(p.id)}" data-id="${esc(p.id)}" aria-selected="${k === 0}">` +
          `<span>${esc(p.name)}</span>` +
          `<small>${esc(teams.get(p.team)?.name ?? p.team)} · ${esc(p.pos)} · #${p.num}</small></li>`,
      )
      .join("");
    input.setAttribute("aria-expanded", String(hits.length > 0));
    if (hits.length) mark();
  };
  const pick = (p: Player | undefined) => {
    if (!p) return;
    input.value = "";
    close();
    opts.onPick(p);
  };

  input.addEventListener("input", draw);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && hits.length) {
      sel = (sel + 1) % hits.length;
      mark();
      e.preventDefault();
    } else if (e.key === "ArrowUp" && hits.length) {
      sel = (sel - 1 + hits.length) % hits.length;
      mark();
      e.preventDefault();
    } else if (e.key === "Enter" && hits.length) {
      pick(hits[sel]);
      e.preventDefault();
    } else if (e.key === "Escape") {
      close();
    }
  });
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest("li");
    if (!li) return;
    pick(hits.find((p) => p.id === li.dataset.id));
    input.focus();
  });
  document.addEventListener(
    "click",
    (e) => {
      if (!(e.target as HTMLElement).closest(".search")) close();
    },
    { signal: opts.signal },
  );

  return { close };
}
