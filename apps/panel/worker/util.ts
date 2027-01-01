import type { Endpoint } from "../../mock/src/endpoint.ts";

export type Env = {
  ASSETS: Fetcher;
  ENDPOINTS: DurableObjectNamespace<Endpoint>;
  AUTH_LIMIT: RateLimit;
  MOCK_URL: string;
  NEON_AUTH_URL: string;
  /** Local runs point the database driver at a stand-in. Empty in production. */
  DATABASE_HTTP_URL?: string;
  DATABASE_URL: string;
  SESSION_SECRET: string;
};

export function json(status: number, value: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(value, { status, headers: { "cache-control": "no-store", ...headers } });
}

/** Picks the language the dashboard asked for. */
export const say = (request: Request, en: string, tr: string) =>
  request.headers.get("accept-language")?.toLowerCase().startsWith("tr") ? tr : en;

export const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sha256 = async (text: string) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
