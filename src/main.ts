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

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="hero"><div class="wrap">
    <h1><a href="/" data-link>Pro Football Guesser</a></h1>
    <p>Find the secret player. Each guess tells you if the conference, division, team and position match, and whether the jersey number is higher or lower.</p>
  </div></header>
  <div id="view"><main class="wrap"><p class="mute" id="boot">Loading players…</p></main></div>`;
const view = document.querySelector<HTMLDivElement>("#view")!;

type Base = Omit<Ctx, "signal" | "go">;
let base: Base | null = null;
let current: AbortController | null = null;

function go(path: string) {
  if (path !== location.pathname + location.search) history.pushState(null, "", path);
  route();
}

function route() {
  if (!base) return;
  current?.abort();
  current = new AbortController();
  const ctx: Ctx = { ...base, signal: current.signal, go };
  const path = location.pathname;
  const game = path.match(/^\/g\/([A-Za-z]{4,5})\/?$/);
  window.scrollTo(0, 0);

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
    // The site opens straight into today's daily puzzle; /daily and unknown paths land here too.
    if (path !== "/" && path !== "/daily") history.replaceState(null, "", "/");
    mountDaily(view, ctx);
  }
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
  const boot = document.querySelector<HTMLParagraphElement>("#boot")!;
  if (!supabase) {
    boot.textContent = "The game isn't connected to its database yet.";
    return;
  }
  try {
    const uid = await ensureSession(supabase);
    const [teams, players] = await Promise.all([loadTeams(supabase), loadPlayers(supabase)]);
    base = { db: supabase, uid, teams, players, index: buildIndex(players, teams) };
  } catch (e) {
    boot.innerHTML = "";
    boot.append(`Couldn't load the game. ${(e as Error).message} `);
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "pri";
    retry.textContent = "Try again";
    retry.onclick = () => location.reload();
    boot.append(retry);
    return;
  }
  route();
}

start();
