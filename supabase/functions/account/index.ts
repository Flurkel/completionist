// Your own data on the server (privacy rights: see it, delete it). Works for blocked accounts too.
//   GET    /account   everything the server has about you
//   DELETE /account   deletes your account and everything that belongs to it: game times, request
//                     counts, days you used the app, app versions, tickets (with replies and
//                     screenshots), idea votes, tester feedback, error reports, tester code uses
// After DELETE your sign-in token is useless (there is no account for it anymore), and the
// game times you shared no longer count in the players' middle values.

import { db, json, requirePlayer, rpc, serve, ServerError } from "../_shared/common.ts";

serve(async (req) => {
  const steamId = await requirePlayer(req);
  const database = db();

  if (req.method === "GET") {
    return json(await rpc(database, "my_data", { p_steam_id: steamId }));
  }

  if (req.method === "DELETE") {
    // Everything else is deleted with the player (on delete cascade).
    const { error } = await database.from("players").delete().eq("steam_id", steamId);
    if (error) throw new ServerError(500, "The server could not delete your data. Try again later.");
    return json({ deleted: true });
  }

  throw new ServerError(405, "Use GET or DELETE.");
}, "account");
