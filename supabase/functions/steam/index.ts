// GET /steam?path=/IPlayerService/GetOwnedGames/v1/&steamid=...&...
// Passes one Steam Web API call through, with the server's Steam key added.
// Only signed-in players, only the calls the app uses, and a daily limit per player
// (Steam allows 100,000 calls per day for the whole key). Blocked players get 403.
// Calls are counted per player per day in api_usage (also used for the admin panel's meters).

import { ACCOUNT_GONE, blockedMessage, dailyLimit, db, requirePlayer, serve, ServerError, steamGet } from "../_shared/common.ts";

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

serve(async (req) => {
  if (req.method !== "GET") throw new ServerError(405, "Use GET.");
  const steamId = await requirePlayer(req);
  const url = new URL(req.url);
  const path = url.searchParams.get("path") ?? "";
  if (!ALLOWED.has(path)) throw new ServerError(400, "The server does not pass on this Steam request.");

  const database = db();
  const { data: calls, error } = await database.rpc("bump_usage", { p_steam_id: steamId, p_calls: 1 });
  if (error) {
    if (error.code === "23503") throw new ServerError(401, ACCOUNT_GONE); // no players row anymore
    throw new ServerError(500, "The server could not count your Steam requests.");
  }
  if (typeof calls === "number" && calls < 0) {
    const { data } = await database.from("players").select("block_note").eq("steam_id", steamId).maybeSingle();
    throw new ServerError(403, blockedMessage(String(data?.block_note ?? "")));
  }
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
