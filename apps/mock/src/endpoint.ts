import { DurableObject } from "cloudflare:workers";
import {
  applyStateOps, configSchema, matchRules,
  type EndpointConfig, type RequestInfo, type Rule, type State,
} from "@bee/engine";

const KEEP_REQUESTS = 500;
const MAX_REQUESTS_PER_MINUTE = 3000;
/** Durable Object storage holds 2 MB per value, and text can take two bytes per character. */
const MAX_CONFIG_LENGTH = 900_000;

export type Decision =
  | { kind: "rule"; rule: Rule; params: Record<string, string>; state: State }
  | { kind: "fallback"; target: string }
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

  constructor(ctx: DurableObjectState, env: { DAILY_REQUESTS: number }) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.active = (await ctx.storage.get<boolean>("active")) ?? false;
      if (!this.active) return;
      this.config = (await ctx.storage.get<EndpointConfig>("config")) ?? EMPTY;
      this.state = (await ctx.storage.get<State>("state")) ?? {};
      this.used = (await ctx.storage.get<{ day: string; count: number }>("used")) ?? this.used;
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
    for (const ws of this.ctx.getWebSockets()) ws.close(4404, "endpoint deleted");
    await this.ctx.storage.deleteAll();
  }

  getConfig(): { config: EndpointConfig; state: State; usage: Usage } {
    return { config: this.config, state: this.state, usage: this.usage() };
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
    const message = JSON.stringify({ type: "request", entry: { id, ...entry }, usage: this.usage() });
    for (const ws of this.ctx.getWebSockets()) {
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

  /** Live viewers only. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(): void {}
}
