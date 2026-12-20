import "./style.css";
import { supabase } from "./supabase";
import { loadPlayers, loadTeams } from "./data";
import { buildIndex } from "./search";
import { ensureSession } from "./game";
import type { Ctx } from "./ctx";
import { mountSolo } from "./views/solo";
import { mountHost } from "./views/host";
import { mountPlay } from "./views/play";
import { mountDaily } from "./views/daily";
import { mountHome } from "./views/home";
import { mountFriends } from "./views/friends";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="hero"><div class="wrap">
    <h1><a href="/" data-link>Pro Football Guesser</a></h1>
    <p>Find the secret player. Each guess tells you if the conference, division, team and position match, and whether the jersey number is higher or lower.</p>
    <nav class="topnav" aria-label="Ways to play" hidden>
      <a href="/daily" data-link data-nav="daily">Daily</a>
      <a href="/solo" data-link data-nav="solo">Solo</a>
      <a href="/friends" data-link data-nav="friends">Friends</a>
    </nav>
  </div></header>
  <div id="view"></div>`;
const view = document.querySelector<HTMLDivElement>("#view")!;
const nav = document.querySelector<HTMLElement>(".topnav")!;

type Base = Omit<Ctx, "signal" | "go">;
let base: Base | null = null;
/** Set when loading failed; pages that need the data show it with a retry button. */
let bootError: string | null = null;
let current: AbortController | null = null;

function go(path: string) {
  if (path !== location.pathname + location.search) history.pushState(null, "", path);
  route();
}

/** Which top-nav tab a path belongs to; null on the home menu. */
function section(path: string): string | null {
  if (path === "/") return null;
  if (path === "/solo") return "solo";
  if (path === "/friends" || path === "/host" || /^\/g\//.test(path)) return "friends";
  return "daily";
}

function route() {
  current?.abort();
  current = new AbortController();
  const signal = current.signal;
  let path = location.pathname;
  window.scrollTo(0, 0);

  const known = path === "/" || path === "/daily" || path === "/solo" || path === "/host" || path === "/friends";
  const game = path.match(/^\/g\/([A-Za-z]{4,5})\/?$/);
  if (!known && !game) {
    history.replaceState(null, "", "/");
    path = "/";
  }

  const tab = section(path);
  nav.hidden = !tab;
  nav.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
    if (a.dataset.nav === tab) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });

  // The menu and the friends page need no game data, so they never wait for it.
  if (path === "/") {
    document.title = "Pro Football Guesser";
    mountHome(view);
    return;
  }
  if (path === "/friends") {
    document.title = "Play with friends · Pro Football Guesser";
    mountFriends(view, go, signal);
    return;
  }

  if (!base) {
    showBoot();
    return; // start() routes again once the data is in
  }
  const ctx: Ctx = { ...base, signal, go };
  if (game) {
    document.title = `Game ${game[1].toUpperCase()} · Pro Football Guesser`;
    mountPlay(view, ctx, game[1]);
  } else if (path === "/solo") {
    document.title = "Solo game · Pro Football Guesser";
    mountSolo(view, ctx);
  } else if (path === "/host") {
    document.title = "Host a game · Pro Football Guesser";
    mountHost(view, ctx);
  } else {
    mountDaily(view, ctx);
  }
}

/** Shown in place of a page that needs the data before it has arrived (or after loading failed). */
function showBoot() {
  view.innerHTML = `<main class="wrap"><p class="mute" id="boot">Loading players…</p></main>`;
  if (!bootError) return;
  const boot = view.querySelector<HTMLParagraphElement>("#boot")!;
  boot.textContent = bootError + " ";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "pri";
  retry.textContent = "Try again";
  retry.onclick = () => location.reload();
  boot.append(retry);
}

// In-app links: <a href="/…" data-link> navigate without reloading.
document.addEventListener("click", (e) => {
  const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-link]");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  go(a.getAttribute("href")!);
});
window.addEventListener("popstate", route);

async function start() {
  if (!supabase) {
    bootError = "The game isn't connected to its database yet.";
  } else {
    try {
      const uid = await ensureSession(supabase);
      const [teams, players] = await Promise.all([loadTeams(supabase), loadPlayers(supabase)]);
      base = { db: supabase, uid, teams, players, index: buildIndex(players, teams) };
    } catch (e) {
      bootError = `Couldn't load the game. ${(e as Error).message}`;
    }
  }
  // Pages that were waiting on the data (showing "Loading players…") can draw now.
  if (view.querySelector("#boot")) route();
}

// Draw the page at once; the data loads behind it.
route();
start();
