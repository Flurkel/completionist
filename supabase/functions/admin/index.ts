// The admin panel (only for players with the role admin or creator; checked here, not in the app).
//   GET    /admin/overview                    numbers, charts, server usage, things to look at
//   GET    /admin/players                     every player (names and pictures refreshed from Steam)
//   GET    /admin/players/<steamid>           one player with everything the server has
//   POST   /admin/players/<steamid>           { role?, blocked?, blockNote?, resetLimit? }
//   DELETE /admin/players/<steamid>           deletes the player's server data
//   GET    /admin/tickets                     all tickets
//   GET    /admin/tickets/<id>                one ticket (marks it as read)
//   POST   /admin/tickets/<id>                { status?, kind?, onBoard? }
//   POST   /admin/tickets/<id>/reply          { body, status? }
//   DELETE /admin/tickets/<id>
//   GET    /admin/errors                      error reports, grouped (marks them as seen)
//   POST   /admin/errors/delete               { message? }  one group, or all
//   GET    /admin/versions                    per app version: players, tickets, errors, feedback
//   GET    /admin/feedback?version=           tester feedback for one version
//   GET    /admin/switches                    POST /admin/switches/<key> { state }
//   GET    /admin/announcements               POST /admin/announcements { text, style, audience, days }
//   POST   /admin/announcements/<id>/end      DELETE /admin/announcements/<id>
//   GET    /admin/invites                     POST /admin/invites { count, maxUses, note, days }
//   DELETE /admin/invites/<code>
//   GET    /admin/times?odd=1                 game times players typed in
//   POST   /admin/times/delete                { steamId, appid? , all? }
// Only the creator can make or change admins. Nobody can change the creator.

import {
  type Account, chunks, cleanText, CREATORS, dailyLimit, db, json, rank, readBody, requireAccount, route, rpc, serve,
  ServerError, STEAM_ID, steamGet, type SupabaseClient,
} from "../_shared/common.ts";

const STATUSES = ["new", "working", "done", "wontfix"];
const KINDS = ["bug", "idea", "question"];
const ROLES = ["player", "tester", "admin"];
const SWITCH_STATES = ["off", "testers", "all"];
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 letters: no I, O, 0 or 1

const notFound = (what = "Not found. Maybe it was deleted.") => new ServerError(404, what);
const failed = (what: string) => new ServerError(500, `The server could not ${what}. Try again later.`);
const str = (v: unknown) => (typeof v === "string" ? v : "");

serve(async (req) => {
  const database = db();
  const me = await requireAccount(req, database);
  if (rank(me.role) < 2) throw new ServerError(403, "Only admins can open the admin panel.");
  const [what, id, action] = route(req, "admin");
  const m = req.method;
  const query = new URL(req.url).searchParams;

  switch (what) {
    case "overview":
      if (m === "GET") {
        await database.rpc("admin_cleanup"); // old error reports, days, sign-in answers (best effort)
        const data = await rpc<Record<string, unknown>>(database, "admin_overview");
        return json({
          ...data,
          limits: {
            steamPerDay: 100000, // Steam Web API: calls per day for one key
            playerPerDay: dailyLimit(),
            functionsPerMonth: 500000, // Supabase free plan
            databaseBytes: 500 * 1024 * 1024, // Supabase free plan
          },
        });
      }
      break;

    case "players":
      if (!id && m === "GET") {
        await refreshProfiles(database);
        return json(await rpc(database, "admin_players"));
      }
      if (id) {
        if (!STEAM_ID.test(id)) throw notFound("This is not a SteamID.");
        if (m === "GET") return json(await playerDetail(database, id));
        if (m === "POST") return json(await changePlayer(database, me, id, await readBody(req)));
        if (m === "DELETE") {
          await guardPlayer(database, me, id, "delete");
          const { error } = await database.from("players").delete().eq("steam_id", id);
          if (error) throw failed("delete this player's data");
          return json({ deleted: true });
        }
      }
      break;

    case "tickets":
      if (!id && m === "GET") return json(await rpc(database, "admin_tickets"));
      if (id) {
        const ticket = Number(id);
        if (!Number.isSafeInteger(ticket) || ticket <= 0) throw notFound();
        if (!action && m === "GET") return json(await ticketDetail(database, me, ticket));
        if (!action && m === "POST") {
          await changeTicket(database, ticket, await readBody(req));
          return json(await ticketDetail(database, me, ticket));
        }
        if (action === "reply" && m === "POST") {
          const body = await readBody(req);
          const text = cleanText(body.body, 4000, true);
          if (!text) throw new ServerError(400, "Write your answer first.");
          const result = await rpc<{ error?: string }>(database, "ticket_reply",
            { p_id: ticket, p_steam_id: me.steamId, p_admin: true, p_body: text });
          if (result?.error) throw notFound();
          if (body.status !== undefined) await changeTicket(database, ticket, { status: body.status });
          return json(await ticketDetail(database, me, ticket));
        }
        if (!action && m === "DELETE") {
          const { error } = await database.from("tickets").delete().eq("id", ticket);
          if (error) throw failed("delete this ticket");
          return json({ deleted: true });
        }
      }
      break;

    case "errors":
      if (!id && m === "GET") {
        const list = await rpc(database, "admin_errors");
        await database.from("admin_marks").upsert({ key: "errors_seen", seen_at: new Date().toISOString() });
        return json(list);
      }
      if (id === "delete" && m === "POST") {
        const message = (await readBody(req)).message;
        const remove = typeof message === "string" && message
          ? database.from("error_reports").delete().eq("message", message)
          : database.from("error_reports").delete().gte("id", 0);
        const { error } = await remove;
        if (error) throw failed("delete the error reports");
        return json({ deleted: true });
      }
      break;

    case "versions":
      if (m === "GET") return json(await rpc(database, "admin_versions"));
      break;

    case "feedback":
      if (m === "GET") return json(await rpc(database, "admin_feedback", { p_version: cleanText(query.get("version"), 40) }));
      break;

    case "switches":
      if (!id && m === "GET") return json(await listSwitches(database));
      if (id && m === "POST") {
        const state = str((await readBody(req)).state);
        if (!SWITCH_STATES.includes(state)) throw new ServerError(400, "A switch is off, on for testers, or on for everyone.");
        const { data, error } = await database.from("switches")
          .update({ state, updated_at: new Date().toISOString(), updated_by: me.steamId }).eq("key", id).select("key");
        if (error) throw failed("change this switch");
        if (!data?.length) throw notFound("This switch doesn't exist.");
        return json(await listSwitches(database));
      }
      break;

    case "announcements":
      if (!id && m === "GET") return json(await listAnnouncements(database));
      if (!id && m === "POST") {
        const body = await readBody(req);
        const text = cleanText(body.text, 300);
        if (!text) throw new ServerError(400, "Write the message first.");
        const style = ["info", "warning", "good"].includes(str(body.style)) ? str(body.style) : "info";
        const audience = body.audience === "testers" ? "testers" : "all";
        const days = Math.min(365, Math.max(0, Math.round(Number(body.days) || 0)));
        const { error } = await database.from("announcements").insert({
          text, style, audience, created_by: me.steamId,
          ends_at: days ? new Date(Date.now() + days * 86400_000).toISOString() : null,
        });
        if (error) throw failed("save the message");
        return json(await listAnnouncements(database), 201);
      }
      if (id) {
        const n = Number(id);
        if (!Number.isSafeInteger(n) || n <= 0) throw notFound();
        if (action === "end" && m === "POST") {
          const { error } = await database.from("announcements").update({ ends_at: new Date().toISOString() }).eq("id", n);
          if (error) throw failed("end the message");
          return json(await listAnnouncements(database));
        }
        if (!action && m === "DELETE") {
          const { error } = await database.from("announcements").delete().eq("id", n);
          if (error) throw failed("delete the message");
          return json(await listAnnouncements(database));
        }
      }
      break;

    case "invites":
      if (!id && m === "GET") return json(await listInvites(database));
      if (!id && m === "POST") {
        const body = await readBody(req);
        const count = Math.min(20, Math.max(1, Math.round(Number(body.count) || 1)));
        const maxUses = Math.min(100, Math.max(1, Math.round(Number(body.maxUses) || 1)));
        const days = Math.min(365, Math.max(0, Math.round(Number(body.days) || 0)));
        const note = cleanText(body.note, 100);
        const expires = days ? new Date(Date.now() + days * 86400_000).toISOString() : null;
        const rows = Array.from({ length: count }, () => ({
          code: newCode(), max_uses: maxUses, note, expires_at: expires, created_by: me.steamId,
        }));
        const { error } = await database.from("invite_codes").insert(rows);
        if (error) throw failed("make the codes");
        return json({ codes: rows.map((r) => r.code), list: await listInvites(database) }, 201);
      }
      if (id && m === "DELETE") {
        const { error } = await database.from("invite_codes").delete().eq("code", id.toUpperCase());
        if (error) throw failed("delete the code");
        return json(await listInvites(database));
      }
      break;

    case "times":
      if (!id && m === "GET") {
        await fillGameNames(database);
        return json(await rpc(database, "admin_times", { p_odd: query.get("odd") === "1" }));
      }
      if (id === "delete" && m === "POST") {
        const body = await readBody(req);
        const steamId = str(body.steamId);
        if (!STEAM_ID.test(steamId)) throw new ServerError(400, "Which player?");
        let remove = database.from("game_times").delete().eq("steam_id", steamId);
        const appid = Number(body.appid);
        if (Number.isInteger(appid) && appid > 0) remove = remove.eq("appid", appid);
        else if (body.all !== true) throw new ServerError(400, "Which game?");
        const { error } = await remove;
        if (error) throw failed("delete the game time");
        return json({ deleted: true });
      }
      break;
  }
  throw new ServerError(404, "The server doesn't know this request. Update the app.");
}, "admin");

// ---------- Players ----------

/** Name and picture from Steam for players not checked in 3 days (100 at a time, best effort). */
async function refreshProfiles(database: SupabaseClient) {
  const old = new Date(Date.now() - 3 * 86400_000).toISOString();
  const never = await database.from("players").select("steam_id").is("profile_at", null)
    .order("last_seen", { ascending: false }).limit(100);
  let ids = (never.data ?? []).map((r) => String(r.steam_id));
  if (ids.length < 100) {
    const stale = await database.from("players").select("steam_id").lt("profile_at", old)
      .order("last_seen", { ascending: false }).limit(100 - ids.length);
    ids = ids.concat((stale.data ?? []).map((r) => String(r.steam_id)));
  }
  if (!ids.length) return;
  try {
    const answer = await steamGet("/ISteamUser/GetPlayerSummaries/v2/", new URLSearchParams({ steamids: ids.join(",") }));
    if (!answer.ok) {
      await answer.body?.cancel();
      return;
    }
    const found = new Map<string, Record<string, unknown>>();
    for (const p of (await answer.json())?.response?.players ?? []) found.set(String(p.steamid), p);
    const now = new Date().toISOString();
    for (const part of chunks(ids, 20)) {
      await Promise.all(part.map((id) => {
        const p = found.get(id);
        const update: Record<string, unknown> = { profile_at: now };
        if (p && str(p.personaname)) update.name = str(p.personaname).slice(0, 100);
        if (p && str(p.avatarfull)) update.avatar = str(p.avatarfull).slice(0, 300);
        return database.from("players").update(update).eq("steam_id", id);
      }));
    }
  } catch (e) {
    console.error("refreshProfiles", e instanceof Error ? e.message : e); // names stay as they are
  }
}

async function playerDetail(database: SupabaseClient, id: string) {
  const player = await rpc<Record<string, unknown> | null>(database, "admin_player", { p_steam_id: id });
  if (!player) throw notFound("This player has no account on the server.");
  return { ...player, creator: CREATORS.has(id), limit: dailyLimit() };
}

/** Who may change whom: nobody changes the creator or themselves; only the creator changes admins. */
async function guardPlayer(database: SupabaseClient, me: Account, id: string, what: string): Promise<{ role: string; blocked: boolean }> {
  if (CREATORS.has(id)) throw new ServerError(403, "The creator's account can't be changed.");
  if (id === me.steamId) throw new ServerError(403, `You can't ${what} your own account here.`);
  const { data, error } = await database.from("players").select("role, blocked").eq("steam_id", id).maybeSingle();
  if (error) throw failed("read this player");
  if (!data) throw notFound("This player has no account on the server.");
  if (rank(String(data.role)) >= 2 && me.role !== "creator") throw new ServerError(403, "Only the creator can change an admin.");
  return { role: String(data.role), blocked: data.blocked === true };
}

async function changePlayer(database: SupabaseClient, me: Account, id: string, body: Record<string, unknown>) {
  const target = await guardPlayer(database, me, id, "change");
  const update: Record<string, unknown> = {};
  if (body.role !== undefined) {
    const role = str(body.role);
    if (!ROLES.includes(role)) throw new ServerError(400, "Unknown role.");
    if (role === "admin" && me.role !== "creator") throw new ServerError(403, "Only the creator can make someone an admin.");
    update.role = role;
  }
  if (body.blocked !== undefined) {
    update.blocked = body.blocked === true;
    if (!update.blocked) update.block_note = "";
  }
  if (body.blockNote !== undefined && (update.blocked ?? target.blocked) === true) {
    update.block_note = cleanText(body.blockNote, 200);
  }
  if (Object.keys(update).length) {
    const { error } = await database.from("players").update(update).eq("steam_id", id);
    if (error) throw failed("change this player");
  }
  if (body.resetLimit === true) {
    // Today's Steam calls so far don't count anymore (the player gets a full day again).
    const today = new Date().toISOString().slice(0, 10);
    const { data } = await database.from("api_usage").select("calls").eq("steam_id", id).eq("day", today).maybeSingle();
    if (data) {
      const { error } = await database.from("api_usage").update({ allowance: data.calls }).eq("steam_id", id).eq("day", today);
      if (error) throw failed("reset the daily limit");
    }
  }
  return await playerDetail(database, id);
}

// ---------- Tickets ----------

async function ticketDetail(database: SupabaseClient, me: Account, ticket: number) {
  const detail = await rpc(database, "ticket_detail", { p_id: ticket, p_viewer: me.steamId, p_admin: true });
  if (!detail) throw notFound("This ticket doesn't exist anymore.");
  return detail;
}

async function changeTicket(database: SupabaseClient, ticket: number, body: Record<string, unknown>) {
  const { data: current, error: readError } = await database.from("tickets").select("kind, status").eq("id", ticket).maybeSingle();
  if (readError) throw failed("read this ticket");
  if (!current) throw notFound("This ticket doesn't exist anymore.");
  const update: Record<string, unknown> = {};
  const now = new Date().toISOString();
  if (body.status !== undefined) {
    const status = str(body.status);
    if (!STATUSES.includes(status)) throw new ServerError(400, "Unknown status.");
    if (status !== current.status) {
      update.status = status;
      update.admin_at = now; // the player sees that something changed
      update.admin_seen = now;
    }
  }
  const kind = body.kind !== undefined ? str(body.kind) : String(current.kind);
  if (!KINDS.includes(kind)) throw new ServerError(400, "Unknown kind.");
  if (kind !== current.kind) {
    update.kind = kind;
    if (kind !== "idea") update.on_board = false; // only ideas can be on the idea board
  }
  if (typeof body.onBoard === "boolean") update.on_board = body.onBoard && kind === "idea";
  if (!Object.keys(update).length) return;
  const { error } = await database.from("tickets").update(update).eq("id", ticket);
  if (error) throw failed("change this ticket");
}

// ---------- Switches, messages, tester codes ----------

async function listSwitches(database: SupabaseClient) {
  const { data, error } = await database.from("switches").select("key, label, about, state, sort, updated_at").order("sort");
  if (error) throw failed("read the switches");
  return (data ?? []).map((s) => ({ key: s.key, label: s.label, about: s.about, state: s.state, updatedAt: s.updated_at }));
}

async function listAnnouncements(database: SupabaseClient) {
  const { data, error } = await database.from("announcements")
    .select("id, text, style, audience, starts_at, ends_at, created_at").order("created_at", { ascending: false }).limit(50);
  if (error) throw failed("read the messages");
  const now = Date.now();
  return (data ?? []).map((a) => ({
    id: a.id, text: a.text, style: a.style, audience: a.audience, startsAt: a.starts_at, endsAt: a.ends_at,
    createdAt: a.created_at,
    live: Date.parse(a.starts_at) <= now && (!a.ends_at || Date.parse(a.ends_at) > now),
  }));
}

function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const letters = Array.from(bytes, (b) => CODE_LETTERS[b % 32]).join(""); // 256 is a multiple of 32: no bias
  return `${letters.slice(0, 4)}-${letters.slice(4, 8)}-${letters.slice(8)}`;
}

async function listInvites(database: SupabaseClient) {
  const [codes, uses] = await Promise.all([
    database.from("invite_codes").select("code, max_uses, uses, note, expires_at, created_at").order("created_at", { ascending: false }).limit(200),
    database.from("invite_uses").select("code, steam_id, used_at").order("used_at", { ascending: false }).limit(1000),
  ]);
  if (codes.error || uses.error) throw failed("read the tester codes");
  const ids = [...new Set((uses.data ?? []).map((u) => String(u.steam_id)))];
  const names = new Map<string, { name: string; avatar: string }>();
  for (const part of chunks(ids, 200)) {
    const { data } = await database.from("players").select("steam_id, name, avatar").in("steam_id", part);
    for (const p of data ?? []) names.set(String(p.steam_id), { name: str(p.name), avatar: str(p.avatar) });
  }
  const now = Date.now();
  return (codes.data ?? []).map((c) => ({
    code: c.code, maxUses: c.max_uses, uses: c.uses, note: c.note, expiresAt: c.expires_at, createdAt: c.created_at,
    expired: c.expires_at ? Date.parse(c.expires_at) < now : false,
    usedBy: (uses.data ?? []).filter((u) => u.code === c.code).map((u) => ({
      steamId: u.steam_id, usedAt: u.used_at, ...(names.get(String(u.steam_id)) ?? { name: "", avatar: "" }),
    })),
  }));
}

// ---------- Game times ----------

/** Store names for games in the game times list (once per game, best effort). */
async function fillGameNames(database: SupabaseClient) {
  const { data: rows } = await database.from("game_times").select("appid").limit(10000);
  const ids = [...new Set((rows ?? []).map((r) => Number(r.appid)))];
  if (!ids.length) return;
  const known = new Set<number>();
  for (const part of chunks(ids, 1000)) {
    const { data } = await database.from("app_names").select("appid").in("appid", part);
    for (const r of data ?? []) known.add(Number(r.appid));
  }
  const missing = ids.filter((id) => !known.has(id)).slice(0, 300);
  for (const part of chunks(missing, 100)) {
    try {
      const input = JSON.stringify({
        ids: part.map((appid) => ({ appid })),
        context: { language: "english", country_code: "US" },
        data_request: {},
      });
      const answer = await steamGet("/IStoreBrowseService/GetItems/v1/", new URLSearchParams({ input_json: input }));
      if (!answer.ok) {
        await answer.body?.cancel();
        continue;
      }
      const names = new Map<number, string>();
      for (const item of (await answer.json())?.response?.store_items ?? []) names.set(Number(item.appid), str(item.name));
      const now = new Date().toISOString();
      await database.from("app_names").upsert(
        part.map((appid) => ({ appid, name: (names.get(appid) ?? "").slice(0, 200), fetched_at: now })),
        { onConflict: "appid" },
      );
    } catch (e) {
      console.error("fillGameNames", e instanceof Error ? e.message : e);
    }
  }
}
