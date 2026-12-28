import type { EndpointConfig, State } from "@bee/engine";

export type Me = { email: string; access: boolean };
export type Provider = "google" | "github";
export type Endpoint = { name: string; created_at: string };
export type LogEntry = {
  id: number; at: number; method: string; path: string;
  query: Record<string, string>; headers: Record<string, string>; body: string;
  responseType?: string; outcome: string; ruleId: string | null; status: number; responseBody: string; durationMs: number;
};
export type Loaded = { config: EndpointConfig; state: State; usage: Usage; url: string };
/** Requests answered today (UTC). */
export type Usage = { day: string; count: number; limit: number };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(data?.errors?.join("\n") ?? data?.error ?? `Sunucu hatası (${res.status})`);
  return data as T;
}

/** Null when nobody is signed in. */
export async function loadMe(): Promise<Me | null> {
  const res = await fetch("/api/me");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Sunucu hatası (${res.status})`);
  return res.json();
}
export const sendCode = (email: string) => call<void>("POST", "auth/code", { email });
export const signIn = (email: string, code: string) => call<void>("POST", "auth/sign-in", { email, code });
/** Returns the provider's address, where the user approves the sign-in. */
export const startSocial = (provider: Provider) => call<{ url: string }>("POST", "auth/social", { provider });
export const signOut = () => call<void>("POST", "auth/sign-out");
export const redeemInvite = (code: string) => call<void>("POST", "access", { code });

export const listEndpoints = () => call<{ endpoints: Endpoint[] }>("GET", "endpoints");
export const createEndpoint = (name: string) => call<{ name: string }>("POST", "endpoints", { name });
export const deleteEndpoint = (name: string) => call<void>("DELETE", `endpoints/${name}`);
export const loadConfig = (name: string) => call<Loaded>("GET", `endpoints/${name}/config`);
export const saveConfig = (name: string, config: EndpointConfig) =>
  call<{ config: EndpointConfig }>("PUT", `endpoints/${name}/config`, config);
export const listRequests = (name: string) => call<{ requests: LogEntry[] }>("GET", `endpoints/${name}/requests`);
export const clearRequests = (name: string) => call<void>("DELETE", `endpoints/${name}/requests`);
export const resetState = (name: string) => call<void>("DELETE", `endpoints/${name}/state`);

const ENDPOINT_DELETED = 4404;

/** Keeps a live connection open, reconnecting with growing delays. Returns a stop function. */
export function watch(name: string, onEntry: (e: LogEntry, usage: Usage) => void, onStatus: (live: boolean) => void): () => void {
  let stopped = false;
  let attempt = 0;
  let ws: WebSocket;
  let timer: ReturnType<typeof setTimeout>;
  const connect = () => {
    ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/endpoints/${name}/live`);
    ws.onopen = () => {
      attempt = 0;
      onStatus(true);
    };
    ws.onmessage = (e) => {
      const { entry, usage } = JSON.parse(e.data);
      onEntry(entry, usage);
    };
    ws.onclose = (e) => {
      if (stopped || e.code === ENDPOINT_DELETED) return;
      onStatus(false);
      timer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 30_000));
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ws.close();
  };
}
