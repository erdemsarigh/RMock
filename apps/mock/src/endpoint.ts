import { DurableObject } from "cloudflare:workers";
import {
  applyStateOps, configSchema, matchRules,
  type EndpointConfig, type RequestInfo, type Rule, type State,
} from "@bee/engine";
import {
  CLOSE, decodeReply, encodeFrame, MAX_TUNNELED_BODY, TUNNEL_TIMEOUT_MS,
  type HeaderList, type Hello, type ReplyError, type TunnelRequest,
} from "@bee/tunnel";
import { today, type Account, type Usage } from "./account.ts";
import type { LogEntry, RequestFilter } from "./log.ts";

const KEEP_REQUESTS = 5000;
const KEEP_MS = 15 * 86_400_000;
const CLEANUP_EVERY_MS = 86_400_000;
const MAX_PAGE = 50;
const MAX_REQUESTS_PER_MINUTE = 3000;
/** Durable Object storage holds 2 MB per value, and text can take two bytes per character. */
const MAX_CONFIG_LENGTH = 900_000;
/** How old the user's traffic total may be. Their other endpoints add to it too. */
const USAGE_FRESH_MS = 10_000;
const MAX_TUNNELED_AT_ONCE = 8;
/** Marks the CLI's socket. Every other socket is a live viewer in the panel. */
const TUNNEL = "tunnel";

export type Decision =
  | { kind: "rule"; rule: Rule; params: Record<string, string>; state: State }
  | { kind: "fallback"; target: string; delayMs: number }
  | { kind: "tunnel" }
  | { kind: "tunnel-offline" }
  | { kind: "unmatched" }
  | { kind: "too-large" }
  | { kind: "limited"; error: string; retryAfter: number }
  | { kind: "missing" };

/** `usage`: requests this endpoint answered. `traffic`: bytes through all of the user's endpoints. */
type Used = { usage: Usage; traffic: Usage };

type Env = { ACCOUNTS: DurableObjectNamespace<Account>; DAILY_REQUESTS: number; DAILY_TRAFFIC: number };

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
export class Endpoint extends DurableObject<Env> {
  private config: EndpointConfig = EMPTY;
  private state: State = {};
  private active = false;
  private windowStart = 0;
  private windowCount = 0;
  private used = { day: "", count: 0 };
  /** The user this endpoint's traffic counts towards. Null on endpoints made before it was kept, until the panel opens them. */
  private owner: string | null = null;
  /** The user's total as last heard, and this endpoint's bytes that are not in it yet. */
  private total: Usage | null = null;
  private totalAt = 0;
  private unreported = 0;
  private syncing: Promise<void> | null = null;
  private tunnelTokenHash: string | null = null;
  private pending = new Map<string, Pending>();
  private cleanupPlanned = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.active = (await ctx.storage.get<boolean>("active")) ?? false;
      if (!this.active) return;
      this.config = (await ctx.storage.get<EndpointConfig>("config")) ?? EMPTY;
      this.state = (await ctx.storage.get<State>("state")) ?? {};
      this.used = (await ctx.storage.get<{ day: string; count: number }>("used")) ?? this.used;
      this.owner = (await ctx.storage.get<string>("owner")) ?? null;
      this.tunnelTokenHash = (await ctx.storage.get<string>("tunnelTokenHash")) ?? null;
    });
  }

  /** Returns false when the name is taken. */
  async create(owner?: string): Promise<boolean> {
    if (this.active) return false;
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)");
    this.active = true;
    await this.ctx.storage.put("active", true);
    if (owner) await this.setOwner(owner);
    return true;
  }

  /** Erases everything, so the name can be used again from scratch. */
  async destroy(): Promise<void> {
    if (this.unreported > 0) await this.syncUsage();
    this.active = false;
    this.config = EMPTY;
    this.state = {};
    this.used = { day: "", count: 0 };
    this.owner = null;
    this.total = null;
    this.unreported = 0;
    this.tunnelTokenHash = null;
    this.cleanupPlanned = false;
    this.closeTunnel(CLOSE.deleted, "endpoint deleted");
    for (const ws of this.viewers()) ws.close(CLOSE.deleted, "endpoint deleted");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async getConfig(owner?: string): Promise<{ config: EndpointConfig; state: State; tunnel: TunnelStatus } & Used> {
    if (this.active && owner && !this.owner) await this.setOwner(owner);
    await this.syncUsage();
    return { config: this.config, state: this.state, ...this.usedToday(), tunnel: this.tunnelStatus() };
  }

  private usedToday(): Used {
    const day = today();
    if (this.used.day !== day) this.used = { day, count: 0 };
    const count = this.total?.day === day ? this.total.count : 0;
    return {
      usage: { ...this.used, limit: Number(this.env.DAILY_REQUESTS) },
      traffic: { day, count: count + this.unreported, limit: Number(this.env.DAILY_TRAFFIC) },
    };
  }

  private async setOwner(owner: string): Promise<void> {
    this.owner = owner;
    this.total = null;
    await this.ctx.storage.put("owner", owner);
  }

  /** Reports traffic and hears the user's total. One call at a time, so nothing is reported twice. */
  private syncUsage(): Promise<void> {
    return (this.syncing ??= this.exchangeUsage().finally(() => { this.syncing = null; }));
  }

  private async exchangeUsage(): Promise<void> {
    try {
      do {
        const sent = this.unreported;
        const account = this.env.ACCOUNTS.idFromName(this.owner ?? `endpoint:${this.ctx.id}`);
        this.total = await this.env.ACCOUNTS.get(account).add(sent);
        this.totalAt = Date.now();
        this.unreported -= sent;
      } while (this.unreported > 0);
    } catch (e) {
      // Keep answering. The bytes stay in `unreported` and go out with the next call.
      console.error("traffic was not counted", e);
    }
  }

  async saveConfig(input: unknown): Promise<SaveResult> {
    if (!this.active) return { ok: false, errors: ["endpoint not found"] };
    const parsed = configSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    }
    if (JSON.stringify(parsed.data).length > MAX_CONFIG_LENGTH) {
      return { ok: false, errors: ["The rules are too large in total. Shorten long response bodies."] };
    }
    this.config = parsed.data;
    await this.ctx.storage.put("config", parsed.data);
    return { ok: true, config: parsed.data };
  }

  /**
   * Picks the rule and applies its state changes. Awaits nothing from there on, so counters stay exact.
   * Null stands for a request whose body was too large to read: it counts, but no rule sees it.
   */
  async decide(req: RequestInfo | null): Promise<Decision> {
    if (!this.active) return { kind: "missing" };
    const now = Date.now();
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (++this.windowCount > MAX_REQUESTS_PER_MINUTE) {
      return { kind: "limited", error: "too many requests, try again in a minute", retryAfter: 60 };
    }
    if (this.total?.day !== today() || now - this.totalAt > USAGE_FRESH_MS) await this.syncUsage();
    if (!this.active) return { kind: "missing" };
    const { usage, traffic } = this.usedToday();
    if (usage.count >= usage.limit || traffic.count >= traffic.limit) {
      const retryAfter = Math.ceil((86_400_000 - (now % 86_400_000)) / 1000);
      const which = usage.count >= usage.limit ? `limit of ${usage.limit} requests` : `traffic limit of ${traffic.limit / 1_000_000} MB`;
      return { kind: "limited", error: `daily ${which} reached, resets at 00:00 UTC`, retryAfter };
    }
    this.used.count++;
    if (!req) return { kind: "too-large" };

    const match = matchRules(this.config.rules, req);
    if (!match) {
      if (this.tunnel()) return { kind: "tunnel" };
      if (this.tunnelTokenHash && !this.config.fallbackTarget) return { kind: "tunnel-offline" };
      return this.config.fallbackTarget
        ? { kind: "fallback", target: this.config.fallbackTarget, delayMs: this.config.fallbackDelayMs ?? 0 }
        : { kind: "unmatched" };
    }
    if (match.rule.state.length > 0) {
      this.state = { ...this.state, ...applyStateOps(this.state, match.rule.state) };
      void this.ctx.storage.put("state", this.state);
    }
    return { kind: "rule", ...match, state: this.state };
  }

  /** `traffic`: bytes of the request and its response, headers included. */
  async record(entry: Omit<LogEntry, "id">, traffic: number): Promise<void> {
    if (!this.active) return;
    this.unreported += traffic;
    const sql = this.ctx.storage.sql;
    const { id } = sql
      .exec<{ id: number }>("INSERT INTO requests (entry) VALUES (?) RETURNING id", JSON.stringify(entry))
      .one();
    sql.exec("DELETE FROM requests WHERE id <= ?", id - KEEP_REQUESTS);
    if (!this.cleanupPlanned) void this.planCleanup();
    // Written here rather than in decide(), so counting does not slow the response down.
    void this.ctx.storage.put("used", this.used);
    this.broadcast({ type: "request", entry: { id, ...entry }, ...this.usedToday() });
    await this.syncUsage();
  }

  private async planCleanup(): Promise<void> {
    this.cleanupPlanned = true;
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + CLEANUP_EVERY_MS);
  }

  /** Drops old requests once a day, for as long as there are any. */
  override async alarm(): Promise<void> {
    this.cleanupPlanned = false;
    if (!this.active) return;
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM requests WHERE json_extract(entry, '$.at') < ?", Date.now() - KEEP_MS);
    if (sql.exec("SELECT 1 FROM requests LIMIT 1").toArray().length > 0) await this.planCleanup();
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

  /** Newest first. `more` tells whether older matches remain. */
  listRequests(filter: RequestFilter = {}): { requests: LogEntry[]; more: boolean } {
    if (!this.active) return { requests: [], more: false };
    const where: string[] = [];
    const values: (string | number)[] = [];
    const add = (sql: string, ...bound: (string | number)[]) => {
      where.push(sql);
      values.push(...bound);
    };
    const { before, from, to, method, outcome, status, text } = filter;
    if (before !== undefined) add("id < ?", before);
    if (from !== undefined) add("json_extract(entry, '$.at') >= ?", from);
    if (to !== undefined) add("json_extract(entry, '$.at') <= ?", to);
    if (method) add("json_extract(entry, '$.method') = ?", method);
    if (outcome) add("json_extract(entry, '$.outcome') = ?", outcome);
    if (status !== undefined) add(`json_extract(entry, '$.status') ${status < 10 ? "/ 100 " : ""}= ?`, status);
    if (text) {
      const fields = ["path", "search", "headers", "body", "responseHeaders", "responseBody"];
      add(`(${fields.map((f) => `instr(lower(json_extract(entry, '$.${f}')), lower(?)) > 0`).join(" OR ")})`, ...fields.map(() => text));
    }
    const limit = Math.min(filter.limit ?? MAX_PAGE, MAX_PAGE);
    const rows = this.ctx.storage.sql
      .exec<{ id: number; entry: string }>(
        `SELECT id, entry FROM requests ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`,
        ...values, limit + 1,
      )
      .toArray();
    return { requests: rows.slice(0, limit).map((r) => ({ id: r.id, ...JSON.parse(r.entry) })), more: rows.length > limit };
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
