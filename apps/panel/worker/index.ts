import type { RequestFilter } from "../../mock/src/log.ts";
import { newToken, tokenEndpoint } from "@bee/tunnel";
import { finishSocial, requestCode, sessionUser, signIn, signOut, startSocial } from "./auth.ts";
import { countEndpoints, deleteEndpoint, grantAccess, hasAccess, insertEndpoint, listEndpoints, ownsEndpoint } from "./db.ts";
import { site } from "./site.ts";
import { json, sha256, type Env } from "./util.ts";

const NAME = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const RESERVED = new Set(["www", "api", "app", "admin", "mail", "login", "auth", "status"]);
const MAX_ENDPOINTS = 20;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // The session cookie is only accepted over HTTPS. Local runs use plain HTTP.
    if (url.protocol === "http:" && url.hostname !== "localhost") {
      url.protocol = "https:";
      return Response.redirect(url.href, 308);
    }
    const page = await site(url, env.ASSETS);
    if (page) return page;
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    // The CLI proves itself with a token rather than a cookie, so the Origin check below does not apply.
    if (url.pathname === "/api/tunnel") return openTunnel(request, env);

    // Other Workers on the account share this site, so SameSite alone does not stop
    // them from sending requests with the user's cookie. The Origin check does.
    const isLive = request.headers.get("Upgrade") === "websocket";
    if ((request.method !== "GET" || isLive) && request.headers.get("Origin") !== url.origin) {
      return json(403, { error: "İstek panelin kendi adresinden gelmiyor." });
    }
    return route(request, env, url);
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const at = `${request.method} ${url.pathname}`;
  if (at === "POST /api/auth/code") return requestCode(request, env);
  if (at === "POST /api/auth/sign-in") return signIn(request, env);
  if (at === "POST /api/auth/social") return startSocial(request, env);
  if (at === "GET /api/auth/callback") return finishSocial(request, env);
  if (at === "POST /api/auth/sign-out") return signOut(request, env);

  const user = await sessionUser(request, env);
  if (!user) return json(401, { error: "Önce giriş yap." });
  const access = await hasAccess(env, user.id);
  if (at === "GET /api/me") return json(200, { email: user.email, access });
  if (at === "POST /api/access") return redeemInvite(request, env, user.id);
  if (!access) return json(403, { error: "Davet kodu gerekli." });

  if (at === "GET /api/endpoints") return json(200, { endpoints: await listEndpoints(env, user.id) });
  if (at === "POST /api/endpoints") return create(request, env, user.id);


  const m = /^\/api\/endpoints\/([a-z0-9-]+)(?:\/(config|requests|state|live|tunnel))?$/.exec(url.pathname);
  // The same answer for "not yours" and "does not exist" keeps names private.
  if (!m || !NAME.test(m[1]!) || !(await ownsEndpoint(env, m[1]!, user.id))) return json(404, { error: "Endpoint bulunamadı." });
  return manage(request, env, url, m[1]!, m[2] ?? "");
}

async function manage(request: Request, env: Env, url: URL, name: string, what: string): Promise<Response> {
  const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(name));
  const done = () => new Response(null, { status: 204 });
  switch (`${request.method} ${what}`) {
    case "DELETE ":
      // Erase first: if the second step fails, the owner still sees the endpoint and can retry.
      await stub.destroy();
      await deleteEndpoint(env, name);
      return done();
    case "GET live":
      return stub.fetch(request);
    case "GET config":
      return json(200, { ...(await stub.getConfig()), url: env.MOCK_URL.replace("{name}", name) });
    case "PUT config": {
      const saved = await stub.saveConfig(await request.json().catch(() => null));
      return json(saved.ok ? 200 : 400, saved);
    }
    case "GET requests":
      return json(200, await stub.listRequests(requestFilter(url.searchParams)));
    case "DELETE requests":
      await stub.clearRequests();
      return done();
    case "DELETE state":
      await stub.resetState();
      return done();
    case "POST tunnel": {
      // Shown once. Only its hash is kept, and making a new one cuts off the old one.
      const token = newToken(name);
      await stub.setTunnelToken(await sha256(token));
      return json(201, { token });
    }
    case "DELETE tunnel":
      await stub.setTunnelToken(null);
      return done();
    default:
      return json(405, { error: "Bu işlem desteklenmiyor." });
  }
}

function requestFilter(params: URLSearchParams): RequestFilter {
  const number = (key: string) => {
    const value = params.get(key);
    return value && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
  };
  const text = (key: string) => params.get(key)?.slice(0, 200) || undefined;
  return {
    before: number("before"), limit: number("limit"), from: number("from"), to: number("to"), status: number("status"),
    method: text("method"), outcome: text("outcome"), text: text("text"),
  };
}

async function openTunnel(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Upgrade") !== "websocket") return json(426, { error: "expected websocket" });
  const token = /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  const name = tokenEndpoint(token);
  if (!name) return json(401, { error: "invalid token" });
  return env.ENDPOINTS.get(env.ENDPOINTS.idFromName(name)).fetch("https://endpoint/tunnel", {
    headers: {
      Upgrade: "websocket",
      "x-token-hash": await sha256(token),
      "x-public-url": env.MOCK_URL.replace("{name}", name),
    },
  });
}

async function create(request: Request, env: Env, userId: string): Promise<Response> {
  const input = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = input?.name;
  if (typeof name !== "string" || !NAME.test(name) || RESERVED.has(name)) {
    return json(400, { error: "Ad 3-32 karakter olmalı; küçük harf, rakam ve tire içerebilir." });
  }
  if ((await countEndpoints(env, userId)) >= MAX_ENDPOINTS) {
    return json(409, { error: `En fazla ${MAX_ENDPOINTS} endpoint açabilirsin.` });
  }
  if (!(await insertEndpoint(env, name, userId))) return json(409, { error: "Bu ad kullanılıyor." });
  // The database row decides who owns the name, so an object that is already active is a leftover.
  const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(name));
  try {
    if (!(await stub.create())) {
      await stub.destroy();
      await stub.create();
    }
  } catch (e) {
    await deleteEndpoint(env, name);
    throw e;
  }
  return json(201, { name });
}

/** Sign-up is open but creating endpoints needs an invite, until abuse protection is in place. */
async function redeemInvite(request: Request, env: Env, userId: string): Promise<Response> {
  const input = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const { success } = await env.AUTH_LIMIT.limit({ key: `invite:${userId}` });
  if (!success) return json(429, { error: "Çok fazla deneme yapıldı, bir dakika sonra yeniden dene." });
  if (typeof input?.code !== "string" || (await sha256(input.code.trim())) !== (await sha256(env.CREATE_KEY))) {
    return json(403, { error: "Davet kodu yanlış." });
  }
  await grantAccess(env, userId);
  return json(200, { access: true });
}
