import { hex, json, type Env } from "./util.ts";

/**
 * Sign-in with a code sent by email. Neon's managed auth service keeps users and
 * sessions; this Worker talks to it and holds its session token in a first-party cookie.
 */
export type User = { id: string; email: string };

const COOKIE = "__Host-beehive";
const UPSTREAM_COOKIE = "__Secure-neon-auth.session_token";
const MAX_AGE = 60 * 60 * 24 * 30;
const CACHE_MS = 30_000;

// Saves a call to the auth service on every request. Signing out clears it only in
// this isolate, so elsewhere a session can live up to CACHE_MS longer.
const cache = new Map<string, { user: User; until: number }>();

function upstream(env: Env, path: string, origin: string, init: { body?: unknown; token?: string } = {}) {
  const headers = new Headers({ origin });
  if (init.body) headers.set("content-type", "application/json");
  if (init.token) headers.set("cookie", `${UPSTREAM_COOKIE}=${init.token}`);
  return fetch(env.NEON_AUTH_URL + path, {
    method: init.body ? "POST" : "GET",
    headers,
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
}

export async function requestCode(request: Request, env: Env): Promise<Response> {
  const email = await readEmail(request);
  if (!email) return json(400, { error: "E-posta adresi geçersiz." });
  if (!(await allowed(request, env, email))) return json(429, { error: "Çok fazla deneme yapıldı, bir dakika sonra yeniden dene." });
  const res = await upstream(env, "/email-otp/send-verification-otp", new URL(request.url).origin, {
    body: { email, type: "sign-in" },
  });
  if (!res.ok) {
    console.error("send code failed", res.status, (await res.text()).slice(0, 500));
    return json(502, { error: "Kod gönderilemedi, biraz sonra yeniden dene." });
  }
  return json(200, { sent: true });
}

export async function signIn(request: Request, env: Env): Promise<Response> {
  const input = (await request.clone().json().catch(() => null)) as { code?: unknown } | null;
  const email = await readEmail(request);
  if (!email || typeof input?.code !== "string") return json(400, { error: "E-posta veya kod geçersiz." });
  if (!(await allowed(request, env, email))) return json(429, { error: "Çok fazla deneme yapıldı, bir dakika sonra yeniden dene." });
  const res = await upstream(env, "/sign-in/email-otp", new URL(request.url).origin, {
    body: { email, otp: input.code.trim() },
  });
  const token = res.ok ? readSetCookie(res.headers) : null;
  if (!token) {
    if (res.status >= 500 || res.ok) console.error("sign-in failed", res.status);
    return json(401, { error: "Kod yanlış veya süresi dolmuş." });
  }
  return json(200, { ok: true }, { "set-cookie": cookie(`${token}~${await sign(env, token)}`, MAX_AGE) });
}

export async function signOut(request: Request, env: Env): Promise<Response> {
  const token = await readToken(request, env);
  if (token) {
    cache.delete(token);
    await upstream(env, "/sign-out", new URL(request.url).origin, { body: {}, token });
  }
  return json(200, { ok: true }, { "set-cookie": cookie("", 0) });
}

export async function sessionUser(request: Request, env: Env): Promise<User | null> {
  const token = await readToken(request, env);
  if (!token) return null;
  const hit = cache.get(token);
  if (hit && hit.until > Date.now()) return hit.user;
  const res = await upstream(env, "/get-session", new URL(request.url).origin, { token });
  if (!res.ok) return null;
  const data = (await res.json()) as { user?: { id: string; email: string } } | null;
  if (!data?.user) return null;
  const user = { id: data.user.id, email: data.user.email };
  if (cache.size > 1000) cache.clear();
  cache.set(token, { user, until: Date.now() + CACHE_MS });
  return user;
}

/**
 * The cookie carries our signature, so only sessions that began with an emailed code
 * count. The auth service is public and also takes passwords without checking who owns
 * the address; a session made there directly must not open an account here.
 */
async function readToken(request: Request, env: Env): Promise<string | null> {
  const value = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];
  const [token, signature] = value?.split("~") ?? [];
  if (!token || !signature) return null;
  const expected = new TextEncoder().encode(await sign(env, token));
  const actual = new TextEncoder().encode(signature);
  return expected.length === actual.length && crypto.subtle.timingSafeEqual(expected, actual) ? token : null;
}

async function sign(env: Env, token: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token)));
}

function readSetCookie(headers: Headers): string | null {
  for (const c of headers.getSetCookie()) {
    if (c.startsWith(`${UPSTREAM_COOKIE}=`)) return c.slice(UPSTREAM_COOKIE.length + 1).split(";")[0] || null;
  }
  return null;
}

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

async function readEmail(request: Request): Promise<string | null> {
  const input = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof input?.email === "string" ? input.email.trim().toLowerCase() : "";
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

async function allowed(request: Request, env: Env, email: string): Promise<boolean> {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  const results = await Promise.all([`ip:${ip}`, `email:${email}`].map((key) => env.AUTH_LIMIT.limit({ key })));
  return results.every((r) => r.success);
}
