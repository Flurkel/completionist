// GET /health
// Says whether the server is set up: database reachable, secrets present, Steam key and
// IGDB (Twitch) login working. Answers only true/false, never a secret.
// The answer is kept for 10 minutes so this can't be used to burn Steam calls.

import { db, json, serve, ServerError } from "../_shared/common.ts";

let cached: { at: number; body: Record<string, unknown> } | null = null;
const KEEP_MS = 10 * 60 * 1000;

serve(async (req) => {
  if (req.method !== "GET") throw new ServerError(405, "Use GET.");
  if (cached && Date.now() - cached.at < KEEP_MS) return json({ ...cached.body, cached: true });

  const secret = Deno.env.get("SESSION_SECRET") ?? "";
  const body: Record<string, unknown> = {
    session_secret: secret.length >= 32,
    steam_key: false,
    igdb: false,
    database: false,
  };

  try {
    const { error } = await db().from("players").select("steam_id", { head: true, count: "exact" });
    body.database = !error;
    if (error) body.database_error = error.message || error.code || "unknown";
  } catch (e) {
    body.database_error = e instanceof Error ? e.message : "unknown";
  }

  const key = Deno.env.get("STEAM_API_KEY");
  if (key) {
    try {
      // Valve's own test account; any public SteamID works. 403 = key not accepted.
      const url = new URL("https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/");
      url.searchParams.set("steamids", "76561197960435530");
      url.searchParams.set("key", key);
      const r = await fetch(url);
      body.steam_key = r.ok;
      if (!r.ok) body.steam_status = r.status;
      await r.body?.cancel();
    } catch { /* stays false */ }
  }

  const id = Deno.env.get("IGDB_CLIENT_ID"), sec = Deno.env.get("IGDB_CLIENT_SECRET");
  if (id && sec) {
    try {
      const r = await fetch("https://id.twitch.tv/oauth2/token?" + new URLSearchParams({
        client_id: id, client_secret: sec, grant_type: "client_credentials",
      }), { method: "POST" });
      body.igdb = r.ok;
      if (!r.ok) body.igdb_status = r.status;
      await r.body?.cancel();
    } catch { /* stays false */ }
  } else {
    body.igdb = "not set";
  }

  cached = { at: Date.now(), body };
  return json(body);
});
