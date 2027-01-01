import type { EndpointConfig, State } from "@bee/engine";
import type { BodyState, LogEntry } from "../../mock/src/log.ts";
import { language, t } from "./i18n.ts";

export type Me = { email: string };
export type Provider = "google" | "github";
export type Endpoint = { name: string; created_at: string };
export type { BodyState, LogEntry };
export type Loaded = { config: EndpointConfig; state: State; usage: Usage; traffic: Usage; url: string; tunnel: TunnelStatus };
/** `enabled`: a token exists. `connected`: a CLI is on the other end right now. */
export type TunnelStatus = { enabled: boolean; connected: boolean };
/** Used today (UTC): `usage` in requests of this endpoint, `traffic` in bytes through all of the user's endpoints. */
export type Usage = { day: string; count: number; limit: number };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method,
    headers: { "accept-language": language, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = res.status === 204 ? undefined : await res.json().catch(() => undefined);
  if (!res.ok) throw new Error(data?.errors?.join("\n") ?? data?.error ?? `${t("Server error", "Sunucu hatası")} (${res.status})`);
  return data as T;
}

/** Null when nobody is signed in. */
export async function loadMe(): Promise<Me | null> {
  const res = await fetch("/api/me");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`${t("Server error", "Sunucu hatası")} (${res.status})`);
  return res.json();
}
export const sendCode = (email: string) => call<void>("POST", "auth/code", { email });
export const signIn = (email: string, code: string) => call<void>("POST", "auth/sign-in", { email, code });
/** Returns the provider's address, where the user approves the sign-in. */
export const startSocial = (provider: Provider) => call<{ url: string }>("POST", "auth/social", { provider });
export const signOut = () => call<void>("POST", "auth/sign-out");

export const listEndpoints = () => call<{ endpoints: Endpoint[] }>("GET", "endpoints");
export const createEndpoint = (name: string) => call<{ name: string }>("POST", "endpoints", { name });
export const deleteEndpoint = (name: string) => call<void>("DELETE", `endpoints/${name}`);
export const loadConfig = (name: string) => call<Loaded>("GET", `endpoints/${name}/config`);
export const saveConfig = (name: string, config: EndpointConfig) =>
  call<{ config: EndpointConfig }>("PUT", `endpoints/${name}/config`, config);
/** Empty values are left out. See the Worker's `requestFilter` for what each one means. */
export type RequestFilter = Partial<Record<"before" | "from" | "to" | "method" | "status" | "outcome" | "text", string>>;
/** One page, newest first. */
export const listRequests = (name: string, filter: RequestFilter) =>
  call<{ requests: LogEntry[]; more: boolean }>("GET", `endpoints/${name}/requests?${new URLSearchParams(Object.entries(filter).filter(([, v]) => v))}`);
export const clearRequests = (name: string) => call<void>("DELETE", `endpoints/${name}/requests`);
export const resetState = (name: string) => call<void>("DELETE", `endpoints/${name}/state`);
/** The token is shown once; making a new one cuts off the old one. */
export const createTunnelToken = (name: string) => call<{ token: string }>("POST", `endpoints/${name}/tunnel`);
export const disableTunnel = (name: string) => call<void>("DELETE", `endpoints/${name}/tunnel`);

const ENDPOINT_DELETED = 4404;

type Watcher = {
  onEntry: (e: LogEntry, usage: Usage, traffic: Usage) => void;
  onTunnel: (tunnel: TunnelStatus) => void;
  onStatus: (live: boolean) => void;
};

/** Keeps a live connection open, reconnecting with growing delays. Returns a stop function. */
export function watch(name: string, { onEntry, onTunnel, onStatus }: Watcher): () => void {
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
      const message = JSON.parse(e.data);
      if (message.type === "tunnel") onTunnel(message.tunnel);
      else onEntry(message.entry, message.usage, message.traffic);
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
