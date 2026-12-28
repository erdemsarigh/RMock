/**
 * What the endpoint object and the tunnel CLI say to each other over one WebSocket.
 *
 * Binary frames carry requests down and replies up: a 4-byte header length, the header as JSON, then the
 * body as raw bytes. Webhook signatures are computed over those bytes, so they are never decoded on the way.
 * The one text frame is Hello, sent when the tunnel opens.
 */

export type HeaderList = [name: string, value: string][];

/** `path` includes the query string. It never names a host: the CLI alone decides where requests go. */
export type TunnelRequest = { id: string; method: string; path: string; headers: HeaderList };
export type ReplyError = "refused" | "timeout" | "too-large" | "failed";
export type TunnelReply = { id: string; status: number; headers: HeaderList } | { id: string; error: ReplyError };
export type Hello = { type: "hello"; url: string };

export const TUNNEL_TIMEOUT_MS = 30_000;
export const MAX_TUNNELED_BODY = 5_000_000;

/** Close codes after which the CLI must stop instead of reconnecting. */
export const CLOSE = { revoked: 4401, deleted: 4404, replaced: 4409 } as const;

const TOKEN = /^mock_([a-z0-9-]{3,32})_[A-Za-z0-9_-]{43}$/;

/** The token names its endpoint, so the object that must check it can be found without a lookup. */
export function newToken(endpoint: string): string {
  const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  return `mock_${endpoint}_${secret.replaceAll("+", "-").replaceAll("/", "_").replace("=", "")}`;
}

export function tokenEndpoint(token: string): string | null {
  return TOKEN.exec(token)?.[1] ?? null;
}

export function encodeFrame(header: TunnelRequest | TunnelReply, body: Uint8Array = new Uint8Array()): Uint8Array<ArrayBuffer> {
  const head = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + head.length + body.length);
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  out.set(body, 4 + head.length);
  return out;
}

export function decodeRequest(frame: Uint8Array): { header: TunnelRequest; body: Uint8Array } | null {
  const parts = split(frame);
  const h = parts?.header;
  if (!h || typeof h.id !== "string" || typeof h.method !== "string" || !isHeaderList(h.headers)) return null;
  if (typeof h.path !== "string" || !h.path.startsWith("/")) return null;
  return { header: h as TunnelRequest, body: parts.body };
}

/** Anything can be running on the other end, so a reply is checked before it is used. */
export function decodeReply(frame: Uint8Array): { header: TunnelReply; body: Uint8Array } | null {
  const parts = split(frame);
  const h = parts?.header;
  if (!h || typeof h.id !== "string") return null;
  if (typeof h.error === "string") return { header: h as TunnelReply, body: new Uint8Array() };
  const status = h.status;
  if (!Number.isInteger(status) || (status as number) < 200 || (status as number) > 599 || !isHeaderList(h.headers)) return null;
  return { header: h as TunnelReply, body: parts.body };
}

function split(frame: Uint8Array): { header: Record<string, unknown>; body: Uint8Array } | null {
  if (frame.length < 4) return null;
  const end = 4 + new DataView(frame.buffer, frame.byteOffset).getUint32(0);
  if (end > frame.length) return null;
  try {
    const header: unknown = JSON.parse(new TextDecoder().decode(frame.subarray(4, end)));
    if (typeof header !== "object" || header === null) return null;
    return { header: header as Record<string, unknown>, body: frame.subarray(end) };
  } catch {
    return null;
  }
}

function isHeaderList(value: unknown): value is HeaderList {
  return Array.isArray(value)
    && value.every((h) => Array.isArray(h) && h.length === 2 && typeof h[0] === "string" && typeof h[1] === "string");
}
