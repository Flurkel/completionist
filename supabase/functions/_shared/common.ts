// Shared code for the Completionist server functions.
//
// Secrets (set them in the Supabase dashboard: Edge Functions > Secrets, never in git):
//   SESSION_SECRET      long random text, signs the app's sign-in tokens
//   STEAM_API_KEY       the one Steam Web API key the server uses for everybody
//   IGDB_CLIENT_ID      Twitch developer app (for game lengths from IGDB)
//   IGDB_CLIENT_SECRET
//   DAILY_LIMIT         optional: Steam calls per player per day (default 10000)
//   SERVER_BUDGET       optional: Steam calls for the whole server per day (default 90000)
//   NEW_PLAYER_CUTOFF   optional: above this many calls today, no new accounts (default 60000)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are given to every function by Supabase itself.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export type { SupabaseClient };

export const STEAM_ID = /^7656119\d{10}$/;
const TOKEN_DAYS = 365;

/** Always the creator, whatever the database says (same SteamID as release::CREATORS in the app). */
export const CREATORS = new Set(["76561199045347775"]);
const RANKS: Record<string, number> = { player: 0, tester: 1, admin: 2, creator: 3 };
/** player 0, tester 1, admin 2, creator 3. */
export const rank = (role: string): number => RANKS[role] ?? 0;

/** Steam allows 100,000 calls a day for the whole key; one player may use this many a day. */
export function dailyLimit(): number {
  return numberEnv("DAILY_LIMIT", 10000);
}

/** Steam calls the whole server may make a day (a little under Steam's 100,000 per key). */
export function serverBudget(): number {
  return numberEnv("SERVER_BUDGET", 90000);
}

/**
 * Above this many Steam calls today, NEW players can't sign in until tomorrow (their first
 * load costs hundreds of calls); players who already have an account keep working.
 */
export function newPlayerCutoff(): number {
  return numberEnv("NEW_PLAYER_CUTOFF", 60000);
}

function numberEnv(name: string, fallback: number): number {
  const n = Number(Deno.env.get(name) ?? "");
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Database access with full rights. Only ever used inside these functions. */
export function db(): SupabaseClient {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function env(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new ServerError(500, `The server is not set up yet (${name} is missing).`);
  return value;
}

/** An error with a message the app can show to the user. */
export class ServerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * Runs a function and turns errors into answers. The app reads the header
 * `x-completionist-error` to tell server problems apart from Steam's own answers.
 * With a name, every call is counted for the server meters in the admin panel.
 */
export function serve(handler: (req: Request) => Promise<Response>, name = "") {
  Deno.serve(async (req) => {
    if (name) countCall(name);
    try {
      return await handler(req);
    } catch (e) {
      const status = e instanceof ServerError ? e.status : 500;
      const message = e instanceof ServerError ? e.message : "Something went wrong on the server.";
      if (!(e instanceof ServerError)) console.error(e);
      return json({ error: message }, status, { "x-completionist-error": encodeURIComponent(message) });
    }
  });
}

/** Counts one call of a function. Never slows down or breaks the answer. */
function countCall(name: string) {
  try {
    const done = db().rpc("bump_fn", { p_fn: name }).then(() => {}, () => {});
    // Keeps the function alive until the count is saved (the answer doesn't wait for it).
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(done);
  } catch { /* not set up: nothing to count */ }
}

/** The parts of the address after the function's name: /app/tickets/5 → ["tickets", "5"]. */
export function route(req: Request, fn: string): string[] {
  const decode = (p: string) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  };
  const parts = new URL(req.url).pathname.split("/").filter(Boolean).map(decode);
  const i = parts.indexOf(fn);
  return i >= 0 ? parts.slice(i + 1) : parts;
}

/** The JSON object that was sent ({} when nothing or something else was sent). */
export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

/**
 * Text from the app, cleaned: no control characters (new lines kept when `lines`),
 * trimmed, at most `max` characters. Anything that isn't text becomes "".
 */
export function cleanText(value: unknown, max: number, lines = false): string {
  if (typeof value !== "string") return "";
  let s = value.replace(/\r\n?/g, "\n");
  s = lines
    ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/\n{4,}/g, "\n\n\n")
    : s.replace(/[\u0000-\u001f\u007f]/g, " ");
  s = s.trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("").trimEnd() : s;
}

/**
 * Removes things that must never be stored: Steam API keys (32 hex characters), sign-in
 * tokens, and the Windows user name in file paths.
 */
export function scrub(text: string): string {
  return text
    .replace(/\b[0-9A-Fa-f]{32}\b/g, "[hidden]")
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[hidden]")
    .replace(/([A-Za-z]:\\+Users\\+)[^\\/\s"']+/gi, "$1[user]")
    .replace(/(\/(?:Users|home)\/)[^\/\s"']+/g, "$1[user]");
}

/** Calls a database function; a failure becomes a plain server error. */
export async function rpc<T = unknown>(database: SupabaseClient, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await database.rpc(name, args);
  if (error) {
    console.error(name, error.code, error.message);
    throw new ServerError(500, "The server could not do that right now. Try again later.");
  }
  return data as T;
}

export function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// ---------- Accounts ----------

export const ACCOUNT_GONE = "There is no account for you on the server anymore. Sign out and sign in with Steam again.";

export function blockedMessage(note: string): string {
  return "The Completionist server blocked your account" + (note ? ` (${note})` : "") +
    ". The app still works with your own Steam API key (Settings → App → Steam connection).";
}

export type Account = { steamId: string; role: string; blocked: boolean; blockNote: string };

/**
 * The signed-in player and their account. 401 when there is no account, 403 when it is
 * blocked (unless `allowBlocked`: seeing and deleting your own things always works).
 */
export async function requireAccount(req: Request, database: SupabaseClient, allowBlocked = false): Promise<Account> {
  const steamId = await requirePlayer(req);
  const { data, error } = await database.from("players").select("role, blocked, block_note").eq("steam_id", steamId).maybeSingle();
  if (error) throw new ServerError(500, "The server could not read your account.");
  if (!data) throw new ServerError(401, ACCOUNT_GONE);
  const creator = CREATORS.has(steamId);
  const account: Account = {
    steamId,
    role: creator ? "creator" : String(data.role ?? "player"),
    blocked: creator ? false : data.blocked === true,
    blockNote: String(data.block_note ?? ""),
  };
  if (account.blocked && !allowBlocked) throw new ServerError(403, blockedMessage(account.blockNote));
  return account;
}

/** Whether a switch (admin panel > Switches) is on for this role. Unknown switches are on. */
export async function switchOn(database: SupabaseClient, key: string, role: string): Promise<boolean> {
  const { data } = await database.from("switches").select("state").eq("key", key).maybeSingle();
  const state = data?.state ?? "all";
  return state === "all" || (state === "testers" && rank(role) >= 1);
}

// ---------- Sign-in tokens (a small JWT signed with HMAC-SHA256) ----------

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text: string): Uint8Array {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function hmacKey(): Promise<CryptoKey> {
  const secret = env("SESSION_SECRET");
  if (secret.length < 32) throw new ServerError(500, "The server is not set up yet (SESSION_SECRET is too short).");
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Fails early (before using up a Steam sign-in answer) when secrets are missing. */
export async function checkSetup(): Promise<void> {
  await hmacKey();
  env("STEAM_API_KEY");
}

export async function makeToken(steamId: string): Promise<{ token: string; expires: number }> {
  const now = Math.floor(Date.now() / 1000);
  const expires = now + TOKEN_DAYS * 86400;
  const head = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64url(enc.encode(JSON.stringify({ sub: steamId, iat: now, exp: expires })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(`${head}.${body}`)));
  return { token: `${head}.${body}.${b64url(sig)}`, expires };
}

/** The SteamID of the player who sent this request (from "Authorization: Bearer <token>"). */
export async function requirePlayer(req: Request): Promise<string> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const parts = token.split(".");
  const signedOut = new ServerError(401, "Your sign-in has expired. Sign out and sign in with Steam again.");
  if (parts.length !== 3) throw signedOut;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(), fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  } catch (e) {
    if (e instanceof ServerError) throw e;
  }
  if (!ok) throw signedOut;
  let claims: { sub?: string; exp?: number };
  try {
    claims = JSON.parse(new TextDecoder().decode(fromB64url(parts[1])));
  } catch {
    throw signedOut;
  }
  if (!claims.sub || !STEAM_ID.test(claims.sub) || !claims.exp || claims.exp < Date.now() / 1000) throw signedOut;
  return claims.sub;
}

/** Calls the Steam Web API with the server's key. Returns Steam's own answer. */
export async function steamGet(path: string, params: URLSearchParams, signal?: AbortSignal): Promise<Response> {
  const url = new URL(`https://api.steampowered.com${path}`);
  for (const [k, v] of params) url.searchParams.append(k, v);
  url.searchParams.set("key", env("STEAM_API_KEY"));
  // Never log or return this URL: it contains the key.
  return await fetch(url, { headers: { "user-agent": "completionist-server" }, signal });
}
