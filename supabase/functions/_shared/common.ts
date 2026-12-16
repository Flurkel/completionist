// Shared code for the Completionist server functions.
//
// Secrets (set them in the Supabase dashboard: Edge Functions > Secrets, never in git):
//   SESSION_SECRET      long random text, signs the app's sign-in tokens
//   STEAM_API_KEY       the one Steam Web API key the server uses for everybody
//   IGDB_CLIENT_ID      Twitch developer app (for game lengths from IGDB)
//   IGDB_CLIENT_SECRET
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are given to every function by Supabase itself.

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

export const STEAM_ID = /^7656119\d{10}$/;
const TOKEN_DAYS = 365;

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
 */
export function serve(handler: (req: Request) => Promise<Response>) {
  Deno.serve(async (req) => {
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
export async function steamGet(path: string, params: URLSearchParams): Promise<Response> {
  const url = new URL(`https://api.steampowered.com${path}`);
  for (const [k, v] of params) url.searchParams.append(k, v);
  url.searchParams.set("key", env("STEAM_API_KEY"));
  // Never log or return this URL: it contains the key.
  return await fetch(url, { headers: { "user-agent": "completionist-server" } });
}
