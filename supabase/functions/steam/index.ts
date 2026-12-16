// GET /steam?path=/IPlayerService/GetOwnedGames/v1/&steamid=...&...
// Passes one Steam Web API call through, with the server's Steam key added.
// Only signed-in players, only the calls the app uses, and a daily limit per player
// (Steam allows 100,000 calls per day for the whole key).

import { db, requirePlayer, serve, ServerError, steamGet } from "../_shared/common.ts";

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

function dailyLimit(): number {
  const n = Number(Deno.env.get("DAILY_LIMIT") ?? "");
  return Number.isFinite(n) && n > 0 ? n : 10000;
}

serve(async (req) => {
  if (req.method !== "GET") throw new ServerError(405, "Use GET.");
  const steamId = await requirePlayer(req);
  const url = new URL(req.url);
  const path = url.searchParams.get("path") ?? "";
  if (!ALLOWED.has(path)) throw new ServerError(400, "The server does not pass on this Steam request.");

  const { data: calls, error } = await db().rpc("bump_usage", { p_steam_id: steamId, p_calls: 1 });
  if (error) throw new ServerError(500, "The server could not count your Steam requests.");
  if (typeof calls === "number" && calls > dailyLimit()) {
    throw new ServerError(429, "You used the server's Steam connection a lot today. Try again tomorrow, or add your own Steam API key in Settings.");
  }

  const params = new URLSearchParams();
  for (const [k, v] of url.searchParams) {
    if (k !== "path" && k !== "key") params.append(k, v);
  }
  let answer: Response;
  try {
    answer = await steamGet(path, params);
  } catch {
    throw new ServerError(502, "The server could not reach Steam. Try again in a minute.");
  }
  // Steam's own answer, unchanged (status code included): the app handles it like before.
  return new Response(answer.body, {
    status: answer.status,
    headers: { "content-type": answer.headers.get("content-type") ?? "application/json" },
  });
});
