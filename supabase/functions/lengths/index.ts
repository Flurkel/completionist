// POST /lengths
//   { appids: [10, 20, ...],                 games to get lengths for
//     mine?: { "10": { full: 2400 }, ... },  your own times in MINUTES (added or changed)
//     remove?: [20, ...] }                   your own 100% times to remove
// Answer:
//   { games: { "10": { players: { main, mainCount, extras, extrasCount, full, fullCount } | null,
//                      igdb: { main, extras, full, votes } | null } },   (all in minutes)
//     mine: { "10": { main, extras, full } } }
// "players" is the middle value (median) of what all players filled in.
// "igdb" comes from IGDB.com (free for non-commercial use), saved here for 30 days.

import { db, env, json, requireAccount, serve, ServerError } from "../_shared/common.ts";

const MAX_APPIDS = 5000;
const IGDB_PER_REQUEST = 1000; // ask IGDB about at most this many new games per call
const IGDB_DAYS = 30;
const MAX_MINUTES = 600000;

type Times = { main?: number | null; extras?: number | null; full?: number | null };

serve(async (req) => {
  if (req.method !== "POST") throw new ServerError(405, "Use POST.");
  const database = db();
  const { steamId } = await requireAccount(req, database);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") throw new ServerError(400, "Nothing was sent.");
  const appids = uniqueIds(body.appids).slice(0, MAX_APPIDS);

  // 1. Save your own times.
  const mine = body.mine && typeof body.mine === "object" ? body.mine as Record<string, Times> : {};
  const rows = Object.entries(mine).flatMap(([id, t]) => {
    const appid = Number(id);
    if (!Number.isInteger(appid) || appid <= 0 || !t || typeof t !== "object") return [];
    const row: Record<string, unknown> = { steam_id: steamId, appid, updated_at: new Date().toISOString() };
    let any = false;
    for (const [key, col] of [["main", "main_minutes"], ["extras", "extras_minutes"], ["full", "full_minutes"]] as const) {
      const v = t[key];
      if (typeof v === "number" && Number.isFinite(v)) {
        row[col] = Math.min(MAX_MINUTES, Math.max(1, Math.round(v)));
        any = true;
      }
    }
    return any ? [row] : [];
  }).slice(0, MAX_APPIDS);
  if (rows.length) {
    const { error } = await database.from("game_times").upsert(rows, { onConflict: "steam_id,appid" });
    if (error) throw new ServerError(500, "The server could not save your game times.");
  }
  const remove = uniqueIds(body.remove);
  if (remove.length) {
    await database.from("game_times").update({ full_minutes: null }).eq("steam_id", steamId).in("appid", remove);
    await database.from("game_times").delete().eq("steam_id", steamId).in("appid", remove)
      .is("main_minutes", null).is("extras_minutes", null).is("full_minutes", null);
  }

  // 2. IGDB data we don't have yet (or that is old).
  const igdb = await igdbTimes(database, appids);

  // 3. What all players say (median) and your own times.
  const games: Record<string, unknown> = {};
  for (const id of appids) games[id] = { players: null, igdb: igdb.get(id) ?? null };
  for (const chunk of chunks(appids, 1000)) {
    const { data, error } = await database.rpc("player_times", { p_appids: chunk });
    if (error) throw new ServerError(500, "The server could not read the game times.");
    for (const r of data ?? []) {
      (games[r.appid] as Record<string, unknown>).players = {
        main: r.main_minutes, mainCount: r.main_count,
        extras: r.extras_minutes, extrasCount: r.extras_count,
        full: r.full_minutes, fullCount: r.full_count,
      };
    }
  }
  const own: Record<string, Times> = {};
  const { data: mineRows } = await database.from("game_times")
    .select("appid, main_minutes, extras_minutes, full_minutes").eq("steam_id", steamId);
  for (const r of mineRows ?? []) own[r.appid] = { main: r.main_minutes, extras: r.extras_minutes, full: r.full_minutes };

  return json({ games, mine: own });
}, "lengths");

function uniqueIds(list: unknown): number[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 2 ** 31))];
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const minutes = (seconds: number | null | undefined) =>
  typeof seconds === "number" && seconds > 0 ? Math.round(seconds / 60) : null;

// ---------- IGDB ----------

type IgdbRow = { appid: number; igdb_id: number | null; hastily: number | null; normally: number | null; completely: number | null; votes: number | null; fetched_at: string };

/** IGDB times (in minutes) for these games: from our table, asking IGDB for missing ones. */
async function igdbTimes(database: ReturnType<typeof db>, appids: number[]) {
  const result = new Map<number, { main: number | null; extras: number | null; full: number | null; votes: number }>();
  const known = new Map<number, IgdbRow>();
  for (const chunk of chunks(appids, 1000)) {
    const { data } = await database.from("igdb_times").select("*").in("appid", chunk);
    for (const r of (data ?? []) as IgdbRow[]) known.set(r.appid, r);
  }
  const old = Date.now() - IGDB_DAYS * 86400_000;
  const missing = appids.filter((id) => !known.has(id) || Date.parse(known.get(id)!.fetched_at) < old)
    .slice(0, IGDB_PER_REQUEST);
  if (missing.length && Deno.env.get("IGDB_CLIENT_ID") && Deno.env.get("IGDB_CLIENT_SECRET")) {
    try {
      const fresh = await askIgdb(missing);
      const { error } = await database.from("igdb_times").upsert(fresh, { onConflict: "appid" });
      if (error) console.error("igdb_times upsert", error.message);
      for (const r of fresh) known.set(r.appid, r);
    } catch (e) {
      console.error("IGDB", e instanceof Error ? e.message : e); // try again next time
    }
  }
  for (const [appid, r] of known) {
    if (r.igdb_id == null || !(r.hastily || r.normally || r.completely)) continue;
    result.set(appid, { main: minutes(r.hastily), extras: minutes(r.normally), full: minutes(r.completely), votes: r.votes ?? 0 });
  }
  return result;
}

let twitch: { token: string; until: number } | null = null;
let steamSource: number | null = null;

async function igdb(endpoint: string, query: string): Promise<any[]> {
  if (!twitch || twitch.until < Date.now()) {
    const r = await fetch("https://id.twitch.tv/oauth2/token?" + new URLSearchParams({
      client_id: env("IGDB_CLIENT_ID"), client_secret: env("IGDB_CLIENT_SECRET"), grant_type: "client_credentials",
    }), { method: "POST" });
    if (!r.ok) throw new Error(`Twitch login failed (${r.status})`);
    const t = await r.json();
    twitch = { token: t.access_token, until: Date.now() + (t.expires_in - 3600) * 1000 };
  }
  const r = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
    method: "POST",
    headers: { "Client-ID": env("IGDB_CLIENT_ID"), "Authorization": `Bearer ${twitch.token}`, "Accept": "application/json" },
    body: query,
  });
  if (!r.ok) throw new Error(`IGDB ${endpoint} answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return await r.json();
}

/** Looks up Steam games on IGDB: Steam app id → IGDB game → time to beat. */
async function askIgdb(appids: number[]): Promise<IgdbRow[]> {
  if (steamSource == null) {
    const sources = await igdb("external_game_sources", 'fields id,name; where name = "Steam"; limit 5;');
    steamSource = sources[0]?.id ?? 1;
  }
  const gameOf = new Map<number, number>(); // Steam app id → IGDB game id
  for (const chunk of chunks(appids, 500)) {
    const uids = chunk.map((id) => `"${id}"`).join(",");
    const found = await igdb("external_games", `fields game,uid; where external_game_source = ${steamSource} & uid = (${uids}); limit 500;`);
    for (const e of found) {
      const appid = Number(e.uid);
      if (Number.isInteger(appid) && typeof e.game === "number" && !gameOf.has(appid)) gameOf.set(appid, e.game);
    }
  }
  const times = new Map<number, any>(); // IGDB game id → times
  for (const chunk of chunks([...new Set(gameOf.values())], 500)) {
    const found = await igdb("game_time_to_beats", `fields game_id,hastily,normally,completely,count; where game_id = (${chunk.join(",")}); limit 500;`);
    for (const t of found) times.set(t.game_id, t);
  }
  const now = new Date().toISOString();
  return appids.map((appid) => {
    const game = gameOf.get(appid) ?? null;
    const t = game != null ? times.get(game) : null;
    return {
      appid, igdb_id: game,
      hastily: t?.hastily ?? null, normally: t?.normally ?? null, completely: t?.completely ?? null,
      votes: t?.count ?? null, fetched_at: now,
    };
  });
}
