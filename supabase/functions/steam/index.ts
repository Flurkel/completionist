// Passes Steam Web API calls through, with the server's Steam key added.
//   GET  /steam?path=/IPlayerService/GetOwnedGames/v1/&steamid=...   one call (older app versions)
//   POST /steam  { calls: [{ path, params: { steamid: "...", ... } }, ...] }   up to 25 calls
//        → { results: [{ status, body }] }, body = Steam's JSON answer (or its text)
// Only signed-in players, only the calls the app uses, a daily limit per player, and a
// daily budget for the whole server (Steam allows 100,000 calls a day for the one key).
// Blocked players get 403. Calls are counted per player per day in api_usage and for the
// whole server in steam_days; every request is counted in fn_calls ("steam").

import {
  ACCOUNT_GONE, blockedMessage, dailyLimit, db, json, readBody, requirePlayer, serve, ServerError, steamGet,
  serverBudget,
} from "../_shared/common.ts";

const ALLOWED = new Set([
  "/ISteamUser/ResolveVanityURL/v1/",
  "/ISteamUser/GetPlayerSummaries/v2/",
  "/ISteamUser/GetFriendList/v1/",
  "/IPlayerService/GetOwnedGames/v1/",
  "/IPlayerService/GetSteamLevel/v1/",
  "/ISteamUserStats/GetPlayerAchievements/v1/",
  "/ISteamUserStats/GetSchemaForGame/v2/",
  "/ISteamUserStats/GetGlobalAchievementPercentagesForApp/v2/",
  "/IStoreBrowseService/GetItems/v1/",
  "/IStoreQueryService/Query/v1/",
  "/IStoreService/GetTagList/v1/",
]);
const MAX_CALLS = 25;
const AT_ONCE = 6;

const SERVER_FULL =
  "The Completionist server has used all its Steam requests for today. Add your own free Steam API key " +
  "(Settings → App → Steam connection) to keep going right now: then the app talks to Steam directly. " +
  "Or try again tomorrow.";

/** Counts `n` Steam calls; throws when blocked, over the player's limit or over the server's budget. */
async function count(steamId: string, n: number) {
  const database = db();
  const { data, error } = await database.rpc("use_steam", { p_steam_id: steamId, p_calls: n });
  if (error) {
    if (error.code === "23503") throw new ServerError(401, ACCOUNT_GONE); // no players row anymore
    throw new ServerError(500, "The server could not count your Steam requests.");
  }
  const used = Number(data?.used ?? 0), total = Number(data?.total ?? 0);
  if (used < 0) {
    const { data: p } = await database.from("players").select("block_note").eq("steam_id", steamId).maybeSingle();
    throw new ServerError(403, blockedMessage(String(p?.block_note ?? "")));
  }
  if (used > dailyLimit()) {
    throw new ServerError(429, "You used the server's Steam connection a lot today. Try again tomorrow, or add your own Steam API key in Settings.");
  }
  if (total > serverBudget()) throw new ServerError(429, SERVER_FULL);
}

function cleanParams(source: Iterable<[string, string]>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [k, v] of source) {
    if (k !== "path" && k !== "key") params.append(k, v);
  }
  return params;
}

serve(async (req) => {
  const steamId = await requirePlayer(req);

  if (req.method === "GET") {
    const url = new URL(req.url);
    const path = url.searchParams.get("path") ?? "";
    if (!ALLOWED.has(path)) throw new ServerError(400, "The server does not pass on this Steam request.");
    await count(steamId, 1);
    let answer: Response;
    try {
      answer = await steamGet(path, cleanParams(url.searchParams));
    } catch {
      throw new ServerError(502, "The server could not reach Steam. Try again in a minute.");
    }
    // Steam's own answer, unchanged (status code included): the app handles it like before.
    return new Response(answer.body, {
      status: answer.status,
      headers: { "content-type": answer.headers.get("content-type") ?? "application/json" },
    });
  }

  if (req.method !== "POST") throw new ServerError(405, "Use GET or POST.");
  const body = await readBody(req);
  const calls = Array.isArray(body.calls) ? body.calls : [];
  if (calls.length === 0 || calls.length > MAX_CALLS) throw new ServerError(400, `Send 1 to ${MAX_CALLS} Steam requests.`);
  const jobs = calls.map((c) => {
    const call = (c ?? {}) as { path?: unknown; params?: unknown };
    const path = typeof call.path === "string" ? call.path : "";
    if (!ALLOWED.has(path)) throw new ServerError(400, "The server does not pass on this Steam request.");
    const raw = call.params && typeof call.params === "object" ? call.params as Record<string, unknown> : {};
    const pairs = Object.entries(raw).filter(([, v]) => typeof v === "string") as [string, string][];
    return { path, params: cleanParams(pairs) };
  });
  await count(steamId, jobs.length);

  const results: { status: number; body: unknown }[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      try {
        const answer = await steamGet(jobs[i].path, jobs[i].params, AbortSignal.timeout(25_000));
        const text = await answer.text();
        let parsed: unknown = text;
        try {
          parsed = JSON.parse(text);
        } catch { /* not JSON: keep the text */ }
        results[i] = { status: answer.status, body: parsed };
      } catch {
        results[i] = { status: 504, body: "" }; // the app asks this one again by itself
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, jobs.length) }, worker));
  return json({ results });
}, "steam");
