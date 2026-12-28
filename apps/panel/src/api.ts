import type { EndpointConfig, State } from "@bee/engine";

export type Session = { name: string; key: string };
export type LogEntry = {
  id: number; at: number; method: string; path: string;
  query: Record<string, string>; headers: Record<string, string>; body: string;
  outcome: string; ruleId: string | null; status: number; responseBody: string; durationMs: number;
};
export type Loaded = { config: EndpointConfig; state: State; url: string };

async function call<T>(path: string, init: RequestInit = {}, key?: string): Promise<T> {
  const headers = new Headers(init.headers);
  if (key) headers.set("authorization", `Bearer ${key}`);
  if (init.body) headers.set("content-type", "application/json");
  const res = await fetch(path, { ...init, headers });
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(data?.errors?.join("\n") ?? data?.error ?? `HTTP ${res.status}`);
  return data as T;
}

const at = (s: Session, what: string) => `/api/endpoints/${s.name}/${what}`;

export const createEndpoint = (name: string, createKey: string) =>
  call<Session>("/api/endpoints", { method: "POST", body: JSON.stringify({ name, createKey }) });
export const loadConfig = (s: Session) => call<Loaded>(at(s, "config"), {}, s.key);
export const saveConfig = (s: Session, config: EndpointConfig) =>
  call<{ config: EndpointConfig }>(at(s, "config"), { method: "PUT", body: JSON.stringify(config) }, s.key);
export const listRequests = (s: Session) => call<{ requests: LogEntry[] }>(at(s, "requests"), {}, s.key);
export const clearRequests = (s: Session) => call<void>(at(s, "requests"), { method: "DELETE" }, s.key);
export const resetState = (s: Session) => call<void>(at(s, "state"), { method: "DELETE" }, s.key);

/** Keeps a live connection open, reconnecting with growing delays. Returns a stop function. */
export function watch(s: Session, onEntry: (e: LogEntry) => void, onStatus: (live: boolean) => void): () => void {
  let stopped = false;
  let attempt = 0;
  let ws: WebSocket;
  let timer: ReturnType<typeof setTimeout>;
  const connect = () => {
    ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}${at(s, "live")}`, ["beehive", s.key]);
    ws.onopen = () => {
      attempt = 0;
      onStatus(true);
    };
    ws.onmessage = (e) => onEntry(JSON.parse(e.data).entry);
    ws.onclose = () => {
      if (stopped) return;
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
