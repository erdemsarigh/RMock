import { hostOnlyCookie, renderTemplate, upstreamUrl, type RequestInfo } from "@bee/engine";
import type { Decision, Endpoint } from "./endpoint.ts";

export { Endpoint } from "./endpoint.ts";

type Env = { ENDPOINTS: DurableObjectNamespace<Endpoint>; MOCK_DOMAIN: string; MOCK_HOSTS: string; DAILY_REQUESTS: number };

const MAX_REQUEST_BODY = 1_000_000;
const MAX_UPSTREAM_BODY = 5_000_000;
const MAX_LOGGED_BODY = 64_000;
const UPSTREAM_TIMEOUT_MS = 10_000;
const SECRET_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "x-api-key"]);

export default {
  async fetch(request, env, ctx) {
    const started = Date.now();
    const url = new URL(request.url);
    const address = parseAddress(url, env.MOCK_DOMAIN);
    if (!address) return json(404, { error: "no endpoint in this address" });

    const bytes = await readLimited(request.body, MAX_REQUEST_BODY);
    if (!bytes) return finish(json(413, { error: "request body is larger than 1 MB" }));

    const req: RequestInfo = {
      method: request.method,
      path: address.path,
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(request.headers),
      body: new TextDecoder().decode(bytes),
    };
    const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(address.name));
    const decision = (await stub.decide(req)) as Decision;
    if (decision.kind === "missing") return finish(json(404, { error: "endpoint not found" }));
    if (decision.kind === "limited") {
      return finish(json(429, { error: decision.error }, { "retry-after": String(decision.retryAfter) }));
    }

    const isPreflight = req.method === "OPTIONS" && request.headers.has("access-control-request-method");
    let result: { response: Response; body: string; outcome: string };
    if (decision.kind === "unmatched") {
      result = isPreflight
        ? { response: new Response(null, { status: 204 }), body: "", outcome: "preflight" }
        : { ...withBody(json(404, { error: "no rule matched this request" }), ""), outcome: "unmatched" };
    } else if (decision.kind === "fallback") {
      result = await proxy(decision.target, address.path, url, request, bytes, env);
    } else if (decision.rule.action.type === "proxy") {
      result = await proxy(decision.rule.action.target, address.path, url, request, bytes, env);
    } else {
      result = await mock(decision.rule.action, req, decision.params, decision.state);
    }

    const response = finish(result.response, request);
    ctx.waitUntil(
      stub.record({
        at: started,
        method: req.method,
        path: req.path,
        query: req.query,
        headers: maskHeaders(req.headers),
        body: clip(req.body),
        outcome: result.outcome,
        ruleId: decision.kind === "rule" ? decision.rule.id : null,
        status: response.status,
        responseType: response.headers.get("content-type") ?? "",
        responseBody: clip(result.body),
        durationMs: Date.now() - started,
      }),
    );
    return response;
  },
} satisfies ExportedHandler<Env>;

/** `<name>.<MOCK_DOMAIN>/path`, or `/m/<name>/path` when no mock domain is set. */
export function parseAddress(url: URL, mockDomain: string): { name: string; path: string } | null {
  if (mockDomain) {
    const suffix = `.${mockDomain}`;
    if (!url.hostname.endsWith(suffix)) return null;
    const name = url.hostname.slice(0, -suffix.length);
    return name && !name.includes(".") ? { name, path: url.pathname } : null;
  }
  const m = /^\/m\/([a-z0-9-]+)(\/.*)?$/.exec(url.pathname);
  return m ? { name: m[1]!, path: m[2] ?? "/" } : null;
}

async function mock(
  action: { status: number; headers: Record<string, string>; body: string; delayMs: number },
  req: RequestInfo,
  params: Record<string, string>,
  state: Record<string, string | number>,
) {
  let body: string;
  try {
    body = await renderTemplate(action.body, req, params, state);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ...withBody(json(500, { error: "template failed", message }), message), outcome: "template-error" };
  }
  if (action.delayMs > 0) await new Promise((r) => setTimeout(r, action.delayMs));
  const headers = new Headers(action.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  const empty = action.status === 204 || action.status === 205 || action.status === 304;
  return { response: new Response(empty ? null : body, { status: action.status, headers }), body, outcome: "mock" };
}

async function proxy(target: string, path: string, url: URL, request: Request, bytes: Uint8Array, env: Env) {
  const resolved = upstreamUrl(target, path, url.search, [url.hostname, env.MOCK_DOMAIN, ...env.MOCK_HOSTS.split(" ")]);
  if ("error" in resolved) {
    return { ...withBody(json(502, { error: resolved.error }), resolved.error), outcome: "proxy-error" };
  }
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name === "host" || name === "x-real-ip" || name.startsWith("cf-") || name.startsWith("x-forwarded-")) {
      headers.delete(name);
    }
  }
  try {
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const upstream = await fetch(resolved.url, {
      method: request.method,
      headers,
      body: hasBody ? bytes : undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const body = await readLimited(upstream.body, MAX_UPSTREAM_BODY);
    if (!body) throw new Error("upstream response is larger than 5 MB");
    const out = new Headers(upstream.headers);
    for (const h of ["content-encoding", "content-length", "transfer-encoding", "set-cookie"]) out.delete(h);
    const empty = [101, 204, 205, 304].includes(upstream.status);
    return {
      response: new Response(empty ? null : body, { status: upstream.status, headers: out }),
      body: new TextDecoder().decode(body.subarray(0, MAX_LOGGED_BODY)),
      outcome: "proxy",
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ...withBody(json(502, { error: "upstream failed", message }), message), outcome: "proxy-error" };
  }
}

/**
 * Applied to everything a mock address returns. Browsers must never run or render
 * mock content as a page, otherwise endpoints could host phishing pages.
 */
function finish(response: Response, request?: Request): Response {
  const headers = new Headers(response.headers);
  const type = headers.get("content-type") ?? "";
  if (/html|svg|xml/i.test(type) && !/^(application|text)\/(soap\+)?xml\b/i.test(type)) {
    headers.set("content-type", "text/plain; charset=utf-8");
  }
  const cookies = headers.getSetCookie();
  headers.delete("set-cookie");
  for (const c of cookies) headers.append("set-cookie", hostOnlyCookie(c));
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "sandbox; default-src 'none'");
  if (!headers.has("access-control-allow-origin")) {
    headers.set("access-control-allow-origin", "*");
    headers.set("access-control-expose-headers", "*");
    const wanted = request?.headers.get("access-control-request-headers");
    if (request?.headers.has("access-control-request-method")) {
      headers.set("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS");
      if (wanted) headers.set("access-control-allow-headers", wanted);
    }
  }
  return new Response(response.body, { status: response.status, headers });
}

async function readLimited(stream: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array | null> {
  if (!stream) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

function maskHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, SECRET_HEADERS.has(k) ? "•••" : v]));
}

function clip(text: string): string {
  return text.length > MAX_LOGGED_BODY ? `${text.slice(0, MAX_LOGGED_BODY)}…` : text;
}

function json(status: number, value: unknown, headers?: Record<string, string>): Response {
  return Response.json(value, { status, headers });
}

function withBody(response: Response, body: string) {
  return { response, body };
}
