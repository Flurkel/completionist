// Your own data on the server (privacy rights: see it, delete it).
//   GET    /account   everything the server has about you
//   DELETE /account   deletes your account, your game times and your request counts
// After DELETE your sign-in token is useless (there is no account for it anymore), and the
// game times you shared no longer count in the players' middle values.

import { db, json, requirePlayer, serve, ServerError } from "../_shared/common.ts";

serve(async (req) => {
  const steamId = await requirePlayer(req);
  const database = db();

  if (req.method === "GET") {
    const [player, times, usage] = await Promise.all([
      database.from("players").select("steam_id, name, avatar, role, created_at, last_seen").eq("steam_id", steamId).maybeSingle(),
      database.from("game_times").select("appid, main_minutes, extras_minutes, full_minutes, updated_at").eq("steam_id", steamId).order("appid"),
      database.from("api_usage").select("day, calls").eq("steam_id", steamId).order("day", { ascending: false }),
    ]);
    if (player.error || times.error || usage.error) throw new ServerError(500, "The server could not read your data.");
    return json({ account: player.data, gameTimes: times.data ?? [], steamRequestsPerDay: usage.data ?? [] });
  }

  if (req.method === "DELETE") {
    // game_times and api_usage are deleted with the player (on delete cascade).
    const { error } = await database.from("players").delete().eq("steam_id", steamId);
    if (error) throw new ServerError(500, "The server could not delete your data. Try again later.");
    return json({ deleted: true });
  }

  throw new ServerError(405, "Use GET or DELETE.");
});
