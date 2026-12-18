import "./style.css";
import { supabase } from "./supabase";

const app = document.querySelector<HTMLDivElement>("#app")!;

app.innerHTML = `
  <header class="hero">
    <h1>Pro Football Guesser</h1>
    <p>Find the secret player. Each guess tells you if the conference, division, team and position match, and whether the jersey number is higher or lower.</p>
  </header>
  <main class="wrap">
    <p class="soon">Multiplayer is on the way. For now this page just proves the site deploys.</p>
    <p class="status" id="db-status">Checking the database connection…</p>
  </main>
`;

const status = document.querySelector<HTMLParagraphElement>("#db-status")!;

if (!supabase) {
  status.textContent = "Database not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing).";
} else {
  // Any response from the API, even an error about a missing table, means the URL and key work.
  supabase
    .from("teams")
    .select("abbr", { head: true, count: "exact" })
    .then(({ error, status: httpStatus }) => {
      status.textContent =
        httpStatus > 0
          ? `Database reachable${error ? " (tables not created yet)" : ""}.`
          : "Couldn't reach the database.";
    });
}
