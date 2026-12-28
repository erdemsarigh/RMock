import { DurableObject } from "cloudflare:workers";
import {
  applyStateOps, configSchema, matchRules,
  type EndpointConfig, type RequestInfo, type Rule, type State,
} from "@bee/engine";
import {
  CLOSE, decodeReply, encodeFrame, MAX_TUNNELED_BODY, TUNNEL_TIMEOUT_MS,
  type HeaderList, type Hello, type ReplyError, type TunnelRequest,
} from "@bee/tunnel";

const KEEP_REQUESTS = 500;
const MAX_REQUESTS_PER_MINUTE = 3000;
/** Durable Object storage holds 2 MB per value, and text can take two bytes per character. */
const MAX_CONFIG_LENGTH = 900_000;
const MAX_TUNNELED_AT_ONCE = 8;
/** Marks the CLI's socket. Every other socket is a live viewer in the panel. */
const TUNNEL = "tunnel";

export type Decision =
  | { kind: "rule"; rule: Rule; params: Record<string, string>; state: State }
  | { kind: "fallback"; target: string }
  | { kind: "tunnel" }
  | { kind: "tunnel-offline" }
  | { kind: "unmatched" }
  | { kind: "limited"; error: string; retryAfter: number }
  | { kind: "missing" };

export type LogEntry = {
  id: number;
  at: number;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  /** Content type of the response. Missing on entries recorded before it was added. */
  responseType?: string;
  outcome: string;
  ruleId: string | null;
  status: number;
  responseBody: string;
  durationMs: number;
};

/** Requests answered on one UTC day. */
export type Usage = { day: string; count: number; limit: number };

/** `enabled`: a token exists. `connected`: a CLI is on the other end right now. */
export type TunnelStatus = { enabled: boolean; connected: boolean };

export type TunnelResult =
  | { status: number; headers: HeaderList; body: Uint8Array }
  | { error: ReplyError | "busy" | "offline" };

type Pending = { ws: WebSocket; settle: (result: TunnelResult) => void };

export type SaveResult = { ok: true; config: EndpointConfig } | { ok: false; errors: string[] };

const EMPTY: EndpointConfig = { rules: [], fallbackTarget: null };

/**
 * One instance per endpoint: owns its published rules, state, request log and live viewers.
 * It trusts its callers: the panel Worker checks who owns the endpoint before calling it.
 */
export class Endpoint extends DurableObject<{ DAILY_REQUESTS: number }> {
  private config: EndpointConfig = EMPTY;
  private state: State = {};
  private active = false;
  private windowStart = 0;
  private windowCount = 0;
  private used = { day: "", count: 0 };
  private tunnelTokenHash: string | null = null;
  private pending = new Map<string, Pending>();

  constructor(ctx: DurableObjectState, env: { DAILY_REQUESTS: number }) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.active = (await ctx.storage.get<boolean>("active")) ?? false;
      if (!this.active) return;
      this.config = (await ctx.storage.get<EndpointConfig>("config")) ?? EMPTY;
      this.state = (await ctx.storage.get<State>("state")) ?? {};
      this.used = (await ctx.storage.get<{ day: string; count: number }>("used")) ?? this.used;
      this.tunnelTokenHash = (await ctx.storage.get<string>("tunnelTokenHash")) ?? null;
    });
  }

  /** Returns false when the name is taken. */
  async create(): Promise<boolean> {
    if (this.active) return false;
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)");
    this.active = true;
    await this.ctx.storage.put("active", true);
    return true;
  }

  /** Erases everything, so the name can be used again from scratch. */
  async destroy(): Promise<void> {
    this.active = false;
    this.config = EMPTY;
    this.state = {};
    this.used = { day: "", count: 0 };
    this.tunnelTokenHash = null;
    this.closeTunnel(CLOSE.deleted, "endpoint deleted");
    for (const ws of this.viewers()) ws.close(CLOSE.deleted, "endpoint deleted");
    await this.ctx.storage.deleteAll();
  }

  getConfig(): { config: EndpointConfig; state: State; usage: Usage; tunnel: TunnelStatus } {
    return { config: this.config, state: this.state, usage: this.usage(), tunnel: this.tunnelStatus() };
  }

  private usage(): Usage {
    const day = new Date().toISOString().slice(0, 10);
    if (this.used.day !== day) this.used = { day, count: 0 };
    return { ...this.used, limit: Number(this.env.DAILY_REQUESTS) };
  }

  async saveConfig(input: unknown): Promise<SaveResult> {
    if (!this.active) return { ok: false, errors: ["endpoint not found"] };
    const parsed = configSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    }
    if (JSON.stringify(parsed.data).length > MAX_CONFIG_LENGTH) {
      return { ok: false, errors: ["Kuralların toplamı çok büyük. Uzun yanıt gövdelerini kısalt."] };
    }
    this.config = parsed.data;
    await this.ctx.storage.put("config", parsed.data);
    return { ok: true, config: parsed.data };
  }

  /** Picks the rule and applies its state changes. Runs without awaiting, so counters stay exact. */
  decide(req: RequestInfo): Decision {
    if (!this.active) return { kind: "missing" };
    const now = Date.now();
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (++this.windowCount > MAX_REQUESTS_PER_MINUTE) {
      return { kind: "limited", error: "too many requests, try again in a minute", retryAfter: 60 };
    }
    const { count, limit } = this.usage();
    if (count >= limit) {
      const retryAfter = Math.ceil((86_400_000 - (now % 86_400_000)) / 1000);
      return { kind: "limited", error: `daily limit of ${limit} requests reached, resets at 00:00 UTC`, retryAfter };
    }
    this.used.count++;

    const match = matchRules(this.config.rules, req);
    if (!match) {
      if (this.tunnel()) return { kind: "tunnel" };
      if (this.tunnelTokenHash && !this.config.fallbackTarget) return { kind: "tunnel-offline" };
      return this.config.fallbackTarget
        ? { kind: "fallback", target: this.config.fallbackTarget }
        : { kind: "unmatched" };
    }
    if (match.rule.state.length > 0) {
      this.state = { ...this.state, ...applyStateOps(this.state, match.rule.state) };
      void this.ctx.storage.put("state", this.state);
    }
    return { kind: "rule", ...match, state: this.state };
  }

  record(entry: Omit<LogEntry, "id">): void {
    if (!this.active) return;
    const sql = this.ctx.storage.sql;
    const { id } = sql
      .exec<{ id: number }>("INSERT INTO requests (entry) VALUES (?) RETURNING id", JSON.stringify(entry))
      .one();
    sql.exec("DELETE FROM requests WHERE id <= ?", id - KEEP_REQUESTS);
    // Written here rather than in decide(), so counting does not slow the response down.
    void this.ctx.storage.put("used", this.used);
    this.broadcast({ type: "request", entry: { id, ...entry }, usage: this.usage() });
  }

  private viewers(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => !this.ctx.getTags(ws).includes(TUNNEL));
  }

  private broadcast(value: unknown): void {
    const message = JSON.stringify(value);
    for (const ws of this.viewers()) {
      try {
        ws.send(message);
      } catch {
        // The viewer is gone; the runtime drops the socket.
      }
    }
  }

  listRequests(limit = 100): LogEntry[] {
    if (!this.active) return [];
    return this.ctx.storage.sql
      .exec<{ id: number; entry: string }>("SELECT id, entry FROM requests ORDER BY id DESC LIMIT ?", limit)
      .toArray()
      .map((r) => ({ id: r.id, ...JSON.parse(r.entry) }));
  }

  clearRequests(): void {
    if (this.active) this.ctx.storage.sql.exec("DELETE FROM requests");
  }

  async resetState(): Promise<void> {
    if (!this.active) return;
    this.state = {};
    await this.ctx.storage.put("state", {});
  }

  /** Lets the CLI holding this token connect, and nobody who held an earlier one. Null turns the tunnel off. */
  async setTunnelToken(hash: string | null): Promise<void> {
    if (!this.active) return;
    this.tunnelTokenHash = hash;
    this.closeTunnel(CLOSE.revoked, "token revoked");
    this.broadcast({ type: "tunnel", tunnel: this.tunnelStatus() });
    if (hash) await this.ctx.storage.put("tunnelTokenHash", hash);
    else await this.ctx.storage.delete("tunnelTokenHash");
  }

  /** Sends one request to the CLI and waits for its reply. */
  forward(request: Omit<TunnelRequest, "id">, body: Uint8Array): Promise<TunnelResult> | TunnelResult {
    const ws = this.tunnel();
    if (!ws) return { error: "offline" };
    if (this.pending.size >= MAX_TUNNELED_AT_ONCE) return { error: "busy" };
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const settle = (result: TunnelResult) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(result);
      };
      const timer = setTimeout(() => settle({ error: "timeout" }), TUNNEL_TIMEOUT_MS);
      this.pending.set(id, { ws, settle });
      try {
        ws.send(encodeFrame({ id, ...request }, body));
      } catch {
        settle({ error: "offline" });
      }
    });
  }

  private tunnel(): WebSocket | undefined {
    return this.ctx.getWebSockets(TUNNEL).find((ws) => ws.readyState === WebSocket.OPEN);
  }

  private tunnelStatus(): TunnelStatus {
    return { enabled: this.tunnelTokenHash !== null, connected: this.tunnel() !== undefined };
  }

  private closeTunnel(code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets(TUNNEL)) {
      this.abandon(ws);
      if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
    }
  }

  /** Nobody will answer what was sent over this socket. */
  private abandon(ws: WebSocket): void {
    for (const p of [...this.pending.values()]) if (p.ws === ws) p.settle({ error: "offline" });
  }

  /** Live viewers, already checked by the panel Worker, and at `/tunnel` the CLI, whose token is checked here. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const isTunnel = new URL(request.url).pathname === "/tunnel";
    if (isTunnel && (!this.tunnelTokenHash || request.headers.get("x-token-hash") !== this.tunnelTokenHash)) {
      return new Response("invalid token", { status: 401 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    if (isTunnel) {
      this.closeTunnel(CLOSE.replaced, "another tunnel connected");
      this.ctx.acceptWebSocket(server, [TUNNEL]);
      server.send(JSON.stringify({ type: "hello", url: request.headers.get("x-public-url") ?? "" } satisfies Hello));
      this.broadcast({ type: "tunnel", tunnel: this.tunnelStatus() });
    } else {
      this.ctx.acceptWebSocket(server);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string" || !this.ctx.getTags(ws).includes(TUNNEL)) return;
    const reply = decodeReply(new Uint8Array(message));
    const waiting = reply && this.pending.get(reply.header.id);
    if (!waiting || waiting.ws !== ws) return;
    if ("error" in reply.header) waiting.settle({ error: reply.header.error });
    else if (reply.body.length > MAX_TUNNELED_BODY) waiting.settle({ error: "too-large" });
    // Copied out of the frame: sending a view would send the whole buffer behind it.
    else waiting.settle({ status: reply.header.status, headers: reply.header.headers, body: reply.body.slice() });
  }

  override webSocketClose(ws: WebSocket): void {
    this.tunnelGone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.tunnelGone(ws);
  }

  private tunnelGone(ws: WebSocket): void {
    if (!this.ctx.getTags(ws).includes(TUNNEL)) return;
    this.abandon(ws);
    this.broadcast({ type: "tunnel", tunnel: this.tunnelStatus() });
  }
}
