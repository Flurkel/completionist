// The app's own server features (for everyone who signed in through Steam).
//   POST   /app/hello                { version, channel, os }  answers role, switches, messages from
//                                    the team and new replies. Without a sign-in: switches + messages.
//   GET    /app/tickets              your tickets (bug reports, ideas, questions)
//   POST   /app/tickets              { kind, title, body, public?, appInfo?, shot? }  a new ticket
//   GET    /app/tickets/<id>         one of your tickets, with the replies
//   POST   /app/tickets/<id>/reply   { body }
//   DELETE /app/tickets/<id>         deletes your ticket
//   GET    /app/ideas                the idea board (no names)
//   POST   /app/ideas/<id>/vote      { on }
//   POST   /app/feedback             { items: [{ version, change, title, vote, note, time }] }  (testers)
//   POST   /app/errors               { version, os, items: [{ kind, message, detail }] }
//   POST   /app/redeem               { code }  a tester code

import {
  ACCOUNT_GONE, type Account, blockedMessage, cleanText, CREATORS, db, json, rank, readBody, requireAccount, requirePlayer, route, rpc,
  scrub, serve, ServerError, type SupabaseClient, switchOn,
} from "../_shared/common.ts";

const SHOT = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const SHOT_MAX_BYTES = 2_000_000;
const KINDS = ["bug", "idea", "question"];

const notFound = (what = "This ticket doesn't exist anymore.") => new ServerError(404, what);

serve(async (req) => {
  const [what, id, action] = route(req, "app");
  const method = req.method;
  const database = db();

  if (what === "hello" && method === "POST") return await hello(req, database);

  if (what === "tickets") {
    // Reading and deleting your own tickets also works when your account is blocked.
    const me = await requireAccount(req, database, method !== "POST");
    if (!id) {
      if (method === "GET") return json(await rpc(database, "my_tickets", { p_steam_id: me.steamId }));
      if (method === "POST") return json(await newTicket(req, database, me), 201);
    } else {
      const ticket = Number(id);
      if (!Number.isSafeInteger(ticket) || ticket <= 0) throw notFound();
      if (!action && method === "GET") {
        const detail = await rpc(database, "ticket_detail", { p_id: ticket, p_viewer: me.steamId, p_admin: false });
        if (!detail) throw notFound();
        return json(detail);
      }
      if (action === "reply" && method === "POST") {
        const text = cleanText((await readBody(req)).body, 4000, true);
        if (!text) throw new ServerError(400, "Write your answer first.");
        const result = await rpc<{ error?: string }>(database, "ticket_reply",
          { p_id: ticket, p_steam_id: me.steamId, p_admin: false, p_body: text });
        if (result?.error === "limit") throw new ServerError(429, "You sent a lot of answers today. Please wait until tomorrow.");
        if (result?.error) throw notFound();
        return json(await rpc(database, "ticket_detail", { p_id: ticket, p_viewer: me.steamId, p_admin: false }));
      }
      if (!action && method === "DELETE") {
        const { error } = await database.from("tickets").delete().eq("id", ticket).eq("steam_id", me.steamId);
        if (error) throw new ServerError(500, "The server could not delete this ticket. Try again later.");
        return json({ deleted: true });
      }
    }
  }

  if (what === "ideas") {
    const me = await requireAccount(req, database, method === "GET");
    if (!await switchOn(database, "ideas", me.role)) throw new ServerError(403, "The idea board is turned off right now.");
    if (!id && method === "GET") return json(await rpc(database, "idea_board", { p_steam_id: me.steamId }));
    const ticket = Number(id);
    if (Number.isSafeInteger(ticket) && ticket > 0 && action === "vote" && method === "POST") {
      const on = (await readBody(req)).on !== false;
      const result = await rpc<{ error?: string }>(database, "vote_idea", { p_id: ticket, p_steam_id: me.steamId, p_on: on });
      if (result?.error) throw notFound("This idea is not on the board anymore.");
      return json(result);
    }
  }

  if (what === "feedback" && method === "POST") {
    const me = await requireAccount(req, database);
    if (rank(me.role) < 1) throw new ServerError(403, "Only testers can rate the changes of a beta.");
    return json(await saveFeedback(database, me, await readBody(req)));
  }

  if (what === "errors" && method === "POST") {
    const me = await requireAccount(req, database);
    if (!await switchOn(database, "error_reports", me.role)) return json({ added: 0, off: true });
    const body = await readBody(req);
    const items = (Array.isArray(body.items) ? body.items : []).slice(0, 10).map((it) => {
      const item = it && typeof it === "object" ? it as Record<string, unknown> : {};
      return {
        kind: cleanText(item.kind, 30) || "app",
        message: scrub(cleanText(item.message, 500)),
        detail: scrub(cleanText(item.detail, 4000, true)),
      };
    }).filter((it) => it.message);
    if (!items.length) return json({ added: 0 });
    const added = await rpc<number>(database, "add_errors", {
      p_steam_id: me.steamId, p_version: cleanText(body.version, 40), p_os: cleanText(body.os, 60), p_items: items,
    });
    return json({ added });
  }

  if (what === "redeem" && method === "POST") {
    const me = await requireAccount(req, database);
    const typed = cleanText((await readBody(req)).code, 40).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (typed.length !== 12) throw new ServerError(400, "A tester code looks like ABCD-EFGH-JKLM (12 letters and numbers).");
    const code = `${typed.slice(0, 4)}-${typed.slice(4, 8)}-${typed.slice(8)}`;
    const result = await rpc<string>(database, "redeem_invite", { p_steam_id: me.steamId, p_code: code });
    if (result === "ok") return json({ ok: true, role: "tester" });
    if (result === "already") return json({ ok: true, already: true, role: me.role });
    if (result === "expired") throw new ServerError(410, "This tester code has expired. Ask for a new one.");
    if (result === "used") throw new ServerError(409, "This tester code was already used.");
    throw new ServerError(404, "This tester code doesn't exist. Check the letters and try again.");
  }

  throw new ServerError(404, "The server doesn't know this request. Update the app.");
}, "app");

/** The app starts (and checks again every few minutes). */
async function hello(req: Request, database: SupabaseClient): Promise<Response> {
  const body = await readBody(req);
  if (!req.headers.get("authorization")) {
    // Players who only use their own Steam key: switches and messages, nothing is saved.
    const open = await rpc<Record<string, unknown>>(database, "app_public");
    return json({ connected: false, role: "player", ...open });
  }
  const steamId = await requirePlayer(req);
  const args = {
    p_steam_id: steamId,
    p_version: cleanText(body.version, 40),
    p_channel: cleanText(body.channel, 10),
    p_os: cleanText(body.os, 60),
  };
  let answer = await rpc<Record<string, unknown> | null>(database, "app_hello", args);
  if (!answer) throw new ServerError(401, ACCOUNT_GONE);
  if (CREATORS.has(steamId) && (answer.role !== "creator" || answer.blocked)) {
    // The creator is always the creator (the database is fixed if someone changed it).
    await database.from("players").update({ role: "creator", blocked: false }).eq("steam_id", steamId);
    answer = await rpc<Record<string, unknown> | null>(database, "app_hello", args) ?? answer;
  }
  if (answer.blocked) {
    const { data } = await database.from("players").select("block_note").eq("steam_id", steamId).maybeSingle();
    answer.blockedText = blockedMessage(String(data?.block_note ?? ""));
  }
  return json({ connected: true, ...answer });
}

/** A new bug report, idea or question. */
async function newTicket(req: Request, database: SupabaseClient, me: Account) {
  if (!await switchOn(database, "tickets", me.role)) {
    throw new ServerError(403, "Sending reports is turned off right now. Please try again later.");
  }
  const body = await readBody(req);
  const kind = typeof body.kind === "string" && KINDS.includes(body.kind) ? body.kind : "";
  if (!kind) throw new ServerError(400, "Choose what you want to send: a bug, an idea or a question.");
  const title = cleanText(body.title, 120);
  const text = cleanText(body.body, 4000, true);
  if (!title) throw new ServerError(400, "Give it a short title.");
  if (!text) throw new ServerError(400, "Write a few words about it.");

  let mime: string | null = null, data: string | null = null;
  if (body.shot != null && body.shot !== "") {
    if (typeof body.shot !== "string") throw new ServerError(400, "The screenshot must be a picture.");
    if (body.shot.length > SHOT_MAX_BYTES * 1.37 + 100) throw new ServerError(413, "The screenshot is too big (2 MB at most).");
    const m = SHOT.exec(body.shot);
    if (!m) throw new ServerError(400, "The screenshot must be a JPEG, PNG or WebP picture.");
    const padding = m[2].endsWith("==") ? 2 : m[2].endsWith("=") ? 1 : 0;
    const bytes = Math.floor(m[2].length * 3 / 4) - padding;
    if (bytes > SHOT_MAX_BYTES) throw new ServerError(413, "The screenshot is too big (2 MB at most).");
    if (bytes >= 100) {
      mime = m[1];
      data = m[2];
    }
  }

  const onBoard = kind === "idea" && body.public === true && await switchOn(database, "ideas", me.role);
  const result = await rpc<{ id?: number; error?: string }>(database, "create_ticket", {
    p_steam_id: me.steamId, p_kind: kind, p_title: title, p_body: text, p_public: onBoard,
    p_app_info: cleanInfo(body.appInfo), p_shot_mime: mime, p_shot_b64: data,
  });
  if (result?.error === "limit") throw new ServerError(429, "You sent 10 reports today. Please wait until tomorrow.");
  return result;
}

/** App info sent with a ticket (the player saw it before sending): short values only. */
function cleanInfo(value: unknown): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, v] of Object.entries(value).slice(0, 20)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,30}$/.test(key)) continue;
    if (typeof v === "string") out[key] = scrub(cleanText(v, key === "lastError" ? 600 : 160, key === "lastError"));
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
  }
  return out;
}

/** Tester feedback (thumbs and notes in What's new). A change without vote and note is removed. */
async function saveFeedback(database: SupabaseClient, me: Account, body: Record<string, unknown>) {
  const items = Array.isArray(body.items) ? body.items.slice(0, 300) : [];
  const now = Date.now();
  const save: Record<string, unknown>[] = [];
  const drop: { version: string; change: string }[] = [];
  const seen = new Set<string>();
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const item = it as Record<string, unknown>;
    const version = cleanText(item.version, 40), change = cleanText(item.change, 80);
    if (!version || !change || seen.has(`${version}\n${change}`)) continue;
    seen.add(`${version}\n${change}`);
    const vote = typeof item.vote === "number" && Number.isFinite(item.vote) ? Math.sign(item.vote) : 0;
    const note = cleanText(item.note, 500, true);
    if (!vote && !note) {
      drop.push({ version, change });
      continue;
    }
    const time = typeof item.time === "string" ? Date.parse(item.time) : NaN;
    save.push({
      steam_id: me.steamId, version, change_id: change, title: cleanText(item.title, 200), vote, note,
      updated_at: new Date(Number.isFinite(time) && time <= now ? time : now).toISOString(),
    });
  }
  if (save.length) {
    const { error } = await database.from("feedback").upsert(save, { onConflict: "steam_id,version,change_id" });
    if (error) throw new ServerError(500, "The server could not save your feedback. Try again later.");
  }
  await Promise.all(drop.slice(0, 50).map((d) =>
    database.from("feedback").delete().eq("steam_id", me.steamId).eq("version", d.version).eq("change_id", d.change)
  ));
  return { saved: save.length, removed: Math.min(drop.length, 50) };
}
