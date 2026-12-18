// POST /login  { params: { "openid.ns": ..., "openid.mode": "id_res", ... } }
// The app sends the answer Steam gave after "Sign in through Steam". This function asks
// Steam itself whether that answer is real, and then gives the app a sign-in token.
// The password is only ever typed on steamcommunity.com; it never reaches the app or here.

import {
  blockedMessage, checkSetup, CREATORS, db, json, makeToken, newPlayerCutoff, serve, ServerError, STEAM_ID, steamGet,
} from "../_shared/common.ts";

const STEAM_LOGIN = "https://steamcommunity.com/openid/login";
const CLAIMED = /^https:\/\/steamcommunity\.com\/openid\/id\/(7656119\d{10})$/;
// The app listens on this computer only: http://127.0.0.1:<port>/callback
const RETURN_TO = /^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/;
const MAX_AGE_SECONDS = 10 * 60;

serve(async (req) => {
  if (req.method !== "POST") throw new ServerError(405, "Use POST.");
  await checkSetup();
  const body = await req.json().catch(() => null);
  const params: Record<string, string> = body?.params ?? {};
  if (typeof params !== "object") throw new ServerError(400, "No sign-in answer was sent.");
  const get = (k: string) => (typeof params[k] === "string" ? params[k] : "");
  const invalid = (why: string) => new ServerError(400, `This Steam sign-in is not valid (${why}). Please try again.`);

  if (get("openid.mode") !== "id_res") throw invalid("cancelled");
  if (get("openid.op_endpoint") !== STEAM_LOGIN) throw invalid("not from Steam");
  if (!RETURN_TO.test(get("openid.return_to"))) throw invalid("not made for this app");
  const match = CLAIMED.exec(get("openid.claimed_id"));
  if (!match || get("openid.identity") !== get("openid.claimed_id")) throw invalid("no account id");
  const steamId = match[1];
  if (!STEAM_ID.test(steamId)) throw invalid("no account id");

  // Steam's signature must cover everything we rely on.
  const signed = new Set(get("openid.signed").split(","));
  for (const f of ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce"]) {
    if (!signed.has(f)) throw invalid("not signed");
  }

  // The answer must be fresh, and can be used only once.
  const nonce = get("openid.response_nonce");
  const when = Date.parse(nonce.slice(0, 20)); // "2026-12-16T10:11:12Z..."
  if (!Number.isFinite(when) || Math.abs(Date.now() - when) > MAX_AGE_SECONDS * 1000) throw invalid("too old");
  const database = db();
  const { error: nonceError } = await database.from("login_nonces").insert({ nonce });
  if (nonceError) {
    if (nonceError.code === "23505") throw invalid("already used");
    throw new ServerError(500, "The server could not save the sign-in.");
  }

  // Ask Steam: is this answer really from you?
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k.startsWith("openid.") && k !== "openid.mode" && typeof v === "string") form.append(k, v);
  }
  form.append("openid.mode", "check_authentication");
  const check = await fetch(STEAM_LOGIN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form,
  }).catch(() => null);
  if (!check || !check.ok) throw new ServerError(502, "Could not check the sign-in with Steam. Try again in a minute.");
  const answer = await check.text();
  if (!answer.split("\n").some((line) => line.trim() === "is_valid:true")) throw invalid("Steam said no");

  // A blocked account gets no new sign-in (the creator can never be blocked).
  const { data: known } = await database.from("players").select("blocked, block_note").eq("steam_id", steamId).maybeSingle();
  if (known?.blocked && !CREATORS.has(steamId)) throw new ServerError(403, blockedMessage(String(known.block_note ?? "")));

  // A very busy day: a new account's first load costs hundreds of Steam requests, so new
  // accounts wait until tomorrow and the players who are already here keep working.
  if (!known && !CREATORS.has(steamId)) {
    const { data: today } = await database.rpc("steam_today");
    if (Number(today ?? 0) > newPlayerCutoff()) {
      throw new ServerError(503,
        "Lots of new players today: the Completionist server can't take new accounts until tomorrow. " +
        "You can start right now without an account: choose \"No account: use your own Steam key\".");
    }
  }

  // Name and picture (nice to have; sign-in still works without them).
  let name = "", avatar = "";
  try {
    const r = await steamGet("/ISteamUser/GetPlayerSummaries/v2/", new URLSearchParams({ steamids: steamId }));
    const p = (await r.json())?.response?.players?.[0];
    name = typeof p?.personaname === "string" ? p.personaname : "";
    avatar = typeof p?.avatarfull === "string" ? p.avatarfull : "";
  } catch { /* ignore */ }

  const now = new Date().toISOString();
  const row: Record<string, unknown> = { steam_id: steamId, last_seen: now };
  if (name) row.name = name;
  if (avatar) row.avatar = avatar;
  if (name || avatar) row.profile_at = now;
  if (CREATORS.has(steamId)) row.role = "creator";
  const { error } = await database.from("players").upsert(row, { onConflict: "steam_id" });
  if (error) throw new ServerError(500, "The server could not save your account.");

  // Old sign-in answers are not needed anymore (they are too old to be used again anyway).
  await database.from("login_nonces").delete().lt("used_at", new Date(Date.now() - 86400_000).toISOString());

  const { token, expires } = await makeToken(steamId);
  return json({ steamId, token, expires, name, avatar });
}, "login");
