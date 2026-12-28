import type { Endpoint } from "../../mock/src/endpoint.ts";

type Env = {
  ASSETS: Fetcher;
  ENDPOINTS: DurableObjectNamespace<Endpoint>;
  MOCK_URL: string;
  CREATE_KEY?: string;
};

const NAME = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
const RESERVED = new Set(["www", "api", "app", "admin", "mail", "login", "auth", "status"]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    if (url.pathname === "/api/endpoints" && request.method === "POST") return create(request, env);

    const m = /^\/api\/endpoints\/([a-z0-9-]+)\/(config|requests|state|live)$/.exec(url.pathname);
    if (!m || !NAME.test(m[1]!)) return json(404, { error: "not found" });
    const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(m[1]!));

    const live = m[2] === "live";
    const key = live
      // Browsers cannot set headers on a WebSocket, so the key travels as a subprotocol
      // instead of in the URL, where it would end up in logs.
      ? request.headers.get("Sec-WebSocket-Protocol")?.split(",")[1]?.trim()
      : request.headers.get("Authorization")?.replace(/^Bearer /, "");
    if (!key || !(await stub.authorize(await sha256(key)))) return json(401, { error: "wrong endpoint name or key" });

    switch (`${request.method} ${m[2]}`) {
      case "GET live":
        return stub.fetch(request);
      case "GET config":
        return json(200, { ...(await stub.getConfig()), url: env.MOCK_URL.replace("{name}", m[1]!) });
      case "PUT config": {
        const input = await request.json().catch(() => null);
        const saved = await stub.saveConfig(input);
        return json(saved.ok ? 200 : 400, saved);
      }
      case "GET requests":
        return json(200, { requests: await stub.listRequests() });
      case "DELETE requests":
        await stub.clearRequests();
        return new Response(null, { status: 204 });
      case "DELETE state":
        await stub.resetState();
        return new Response(null, { status: 204 });
      default:
        return json(405, { error: "method not allowed" });
    }
  },
} satisfies ExportedHandler<Env>;

async function create(request: Request, env: Env): Promise<Response> {
  const input = (await request.json().catch(() => null)) as { name?: unknown; createKey?: unknown } | null;
  if (!env.CREATE_KEY) return json(503, { error: "CREATE_KEY is not configured" });
  if (typeof input?.createKey !== "string" || (await sha256(input.createKey)) !== (await sha256(env.CREATE_KEY))) {
    return json(403, { error: "wrong creation key" });
  }
  const name = input.name;
  if (typeof name !== "string" || !NAME.test(name) || RESERVED.has(name)) {
    return json(400, { error: "name must be 3-32 lower-case letters, digits or hyphens" });
  }
  const key = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(name));
  if (!(await stub.create(await sha256(key)))) return json(409, { error: "this name is taken" });
  return json(201, { name, key });
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(status: number, value: unknown): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store" } });
}
