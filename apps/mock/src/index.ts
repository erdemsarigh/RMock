import { hostOnlyCookie, parseJson, renderTemplate, upstreamUrl, type RequestInfo } from "@bee/engine";
import type { HeaderList } from "@bee/tunnel";
import type { Decision, Endpoint, TunnelResult } from "./endpoint.ts";
import type { BodyState } from "./log.ts";

export { Account } from "./account.ts";
export { Endpoint } from "./endpoint.ts";

type Env = { ENDPOINTS: DurableObjectNamespace<Endpoint>; MOCK_DOMAIN: string; MOCK_HOSTS: string; ECHO_LIMIT: RateLimit };

type Result = {
  response: Response;
  body: string | Uint8Array;
  outcome: string;
  /** Headers of a relayed response, before unsafe ones were taken out. */
  original?: Headers;
};

const MAX_REQUEST_BODY = 1_000_000;
const MAX_UPSTREAM_BODY = 5_000_000;
const MAX_LOGGED_BODY = 64_000;
const UPSTREAM_TIMEOUT_MS = 30_000;
/** Describe one connection, not the message, so they are not passed on. */
const HOP_HEADERS = new Set([
  "connection", "keep-alive", "transfer-encoding", "content-length", "upgrade", "te", "trailer", "expect",
  "proxy-connection",
]);
const TUNNEL_ERRORS: Record<Extract<TunnelResult, { error: string }>["error"], [status: number, message: string]> = {
  busy: [429, "too many requests are waiting in the tunnel"],
  timeout: [504, "the local service did not answer in time"],
  offline: [502, "the tunnel is not connected"],
  refused: [502, "the local service is not running"],
  "too-large": [502, "the local response is larger than 5 MB"],
  failed: [502, "the local service failed to answer"],
};
const SECRET_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key"]);

export default {
  async fetch(request, env, ctx) {
    const started = Date.now();
    const url = new URL(request.url);
    if (!env.MOCK_DOMAIN && /^\/echo(\/|$)/.test(url.pathname)) return echo(request, url, env);
    const address = parseAddress(url, env.MOCK_DOMAIN);
    if (!address) return json(404, { error: "no endpoint in this address" });

    const bytes = await readLimited(request.body, MAX_REQUEST_BODY);

    const req: RequestInfo = {
      method: request.method,
      path: address.path,
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(request.headers),
      body: new TextDecoder().decode(bytes ?? undefined),
    };
    const stub = env.ENDPOINTS.get(env.ENDPOINTS.idFromName(address.name));
    const decision = (await stub.decide(bytes ? req : null)) as Decision;
    if (decision.kind === "missing") return finish(json(404, { error: "endpoint not found" }));
    if (decision.kind === "limited") {
      return finish(json(429, { error: decision.error }, { "retry-after": String(decision.retryAfter) }));
    }

    const isPreflight = req.method === "OPTIONS" && request.headers.has("access-control-request-method");
    let result: Result;
    let delayMs = 0;
    let upstreamMs: number | undefined;
    const timed = async (work: Promise<Result>) => {
      const start = Date.now();
      const done = await work;
      upstreamMs = Date.now() - start;
      return done;
    };
    if (decision.kind === "too-large" || !bytes) {
      result = { ...withBody(json(413, { error: "request body is larger than 1 MB" }), ""), outcome: "too-large" };
    } else if (decision.kind === "tunnel") {
      const sent = { method: req.method, path: address.path + url.search, headers: tunnelHeaders(request, url) };
      result = await timed((async () => fromTunnel((await stub.forward(sent, bytes)) as TunnelResult))());
    } else if (decision.kind === "unmatched" || (decision.kind === "tunnel-offline" && isPreflight)) {
      result = isPreflight
        ? { response: new Response(null, { status: 204 }), body: "", outcome: "preflight" }
        : { ...withBody(json(404, { error: "no rule matched this request" }), ""), outcome: "unmatched" };
    } else if (decision.kind === "tunnel-offline") {
      result = fromTunnel({ error: "offline" });
    } else if (decision.kind === "fallback") {
      result = await timed(proxy(decision.target, address.path, url, request, bytes, env));
      delayMs = decision.delayMs;
    } else if (decision.rule.action.type === "proxy") {
      result = await timed(proxy(decision.rule.action.target, address.path, url, request, bytes, env));
      delayMs = decision.rule.action.delayMs ?? 0;
    } else {
      result = await mock(decision.rule.action, req, decision.params, decision.state);
      delayMs = decision.rule.action.delayMs;
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));

    const original = result.original ?? new Headers(result.response.headers);
    const response = finish(result.response, request);
    const sent = logged(bytes ?? new Uint8Array(), request.headers.get("content-type"));
    const answered = logged(
      typeof result.body === "string" ? new TextEncoder().encode(result.body) : result.body,
      original.get("content-type"),
    );
    const traffic = headSize(request.url, req.headers) + (bytes?.byteLength ?? MAX_REQUEST_BODY)
      + headSize("", Object.fromEntries(response.headers)) + (response.body && req.method !== "HEAD" ? answered.size : 0);
    ctx.waitUntil(
      stub.record({
        at: started,
        method: req.method,
        path: req.path,
        query: req.query,
        headers: maskHeaders(req.headers),
        body: sent.text,
        bodySize: bytes ? sent.size : undefined,
        bodyState: bytes ? sent.state : "cut",
        search: url.search,
        httpVersion: request.cf?.httpProtocol as string | undefined,
        outcome: result.outcome,
        ruleId: decision.kind === "rule" ? decision.rule.id : null,
        status: response.status,
        responseType: response.headers.get("content-type") ?? "",
        responseHeaders: maskHeaders(Object.fromEntries(result.original ?? response.headers)),
        responseBody: answered.text,
        responseSize: answered.size,
        responseBodyState: answered.state,
        changes: [
          ...(result.original?.has("set-cookie") ? ["cookies" as const] : []),
          ...(original.get("content-type") !== null && original.get("content-type") !== response.headers.get("content-type") ? ["html" as const] : []),
        ],
        upstreamMs,
        delayMs,
        durationMs: Date.now() - started,
      }, traffic),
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
  action: { status: number; headers: Record<string, string>; body: string },
  req: RequestInfo,
  params: Record<string, string>,
  state: Record<string, string | number>,
): Promise<Result> {
  let body: string;
  try {
    body = await renderTemplate(action.body, req, params, state);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ...withBody(json(500, { error: "template failed", message }), message), outcome: "template-error" };
  }
  const headers = new Headers(action.headers);
  if (!headers.has("content-type")) headers.set("content-type", "application/json; charset=utf-8");
  const empty = action.status === 204 || action.status === 205 || action.status === 304;
  return { response: new Response(empty ? null : body, { status: action.status, headers }), body, outcome: "mock" };
}

async function proxy(target: string, path: string, url: URL, request: Request, bytes: Uint8Array, env: Env): Promise<Result> {
  const resolved = upstreamUrl(target, path, url.search, [url.hostname, env.MOCK_DOMAIN, ...env.MOCK_HOSTS.split(" ")]);
  if ("error" in resolved) {
    return { ...withBody(json(502, { error: resolved.error }), resolved.error), outcome: "proxy-error" };
  }
  const headers = new Headers([...request.headers].filter(([name]) => !isEdgeHeader(name)));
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
    return { ...relayed(upstream.status, new Headers(upstream.headers), body), outcome: "proxy" };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return { ...withBody(json(502, { error: "upstream failed", message }), message), outcome: "proxy-error" };
  }
}

/** Added by Cloudflare on the way in. */
function isEdgeHeader(name: string): boolean {
  return name === "host" || name === "x-real-ip" || name.startsWith("cf-") || name.startsWith("x-forwarded-");
}

/** A response that came from somewhere else, ready to send on and to log. */
function relayed(status: number, headers: Headers, body: Uint8Array) {
  const original = new Headers(headers);
  for (const h of ["content-encoding", "set-cookie", ...HOP_HEADERS]) headers.delete(h);
  const empty = [101, 204, 205, 304].includes(status);
  return {
    response: new Response(empty ? null : body, { status, headers }),
    body,
    original,
  };
}

function tunnelHeaders(request: Request, url: URL): HeaderList {
  const kept = [...request.headers].filter(([name]) => !isEdgeHeader(name) && !HOP_HEADERS.has(name) && name !== "accept-encoding");
  return [...kept, ["x-forwarded-host", url.host], ["x-forwarded-proto", url.protocol.slice(0, -1)]];
}

function fromTunnel(result: TunnelResult): Result {
  if (!("error" in result)) {
    try {
      return { ...relayed(result.status, new Headers(result.headers), result.body), outcome: "tunnel" };
    } catch {
      result = { error: "failed" }; // A header that is not valid HTTP.
    }
  }
  const [status, error] = TUNNEL_ERRORS[result.error] ?? TUNNEL_ERRORS.failed;
  return { ...withBody(json(status, { error }), error), outcome: "tunnel-error" };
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

/** Roughly what the first line and the headers take up, without what Cloudflare added. */
function headSize(line: string, headers: Record<string, string>): number {
  return Object.entries(headers).reduce((n, [k, v]) => (isEdgeHeader(k) && k !== "host" ? n : n + k.length + v.length + 4), line.length);
}

function maskHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, SECRET_HEADERS.has(k) ? "•••" : v]));
}

/** What the log keeps of a body. */
function logged(bytes: Uint8Array, type: string | null): { text: string; size: number; state?: BodyState } {
  const size = bytes.byteLength;
  const kept = bytes.subarray(0, MAX_LOGGED_BODY);
  if (!/^text\/|json|xml|urlencoded/i.test(type ?? "") && !isText(kept)) return { text: "", size, state: "binary" };
  // `stream` leaves out a character that was cut in half at the end.
  const text = new TextDecoder().decode(kept, { stream: true });
  return { text, size, state: size > MAX_LOGGED_BODY ? "cut" : undefined };
}

function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/** Answers with the request itself. Open to everyone and recorded nowhere. */
async function echo(request: Request, url: URL, env: Env): Promise<Response> {
  const { success } = await env.ECHO_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "" });
  if (!success) return finish(json(429, { error: "too many requests, try again in a minute" }, { "retry-after": "60" }), request);
  if (request.method === "OPTIONS" && request.headers.has("access-control-request-method")) {
    return finish(new Response(null, { status: 204 }), request);
  }
  const bytes = await readLimited(request.body, MAX_REQUEST_BODY);
  if (!bytes) return finish(json(413, { error: "request body is larger than 1 MB" }), request);
  const text = isText(bytes) ? new TextDecoder().decode(bytes) : null;
  const query = Object.fromEntries([...new Set(url.searchParams.keys())].map((key) => {
    const all = url.searchParams.getAll(key);
    return [key, all.length > 1 ? all : all[0]!];
  }));
  return finish(json(200, {
    method: request.method,
    path: url.pathname.slice("/echo".length) || "/",
    query,
    headers: Object.fromEntries([...request.headers].filter(([name]) => name === "host" || !isEdgeHeader(name))),
    /** Null when the body is not text. */
    body: text,
    json: text === null ? undefined : parseJson(text),
    bodySize: bytes.byteLength,
  }), request);
}

function json(status: number, value: unknown, headers?: Record<string, string>): Response {
  return Response.json(value, { status, headers });
}

function withBody(response: Response, body: string) {
  return { response, body };
}
