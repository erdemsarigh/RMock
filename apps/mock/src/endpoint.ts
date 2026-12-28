import { DurableObject } from "cloudflare:workers";
import {
  applyStateOps, configSchema, matchRules,
  type EndpointConfig, type RequestInfo, type Rule, type State,
} from "@bee/engine";

const KEEP_REQUESTS = 500;
const MAX_REQUESTS_PER_MINUTE = 3000;

export type Decision =
  | { kind: "rule"; rule: Rule; params: Record<string, string>; state: State }
  | { kind: "fallback"; target: string }
  | { kind: "unmatched" }
  | { kind: "limited" }
  | { kind: "missing" };

export type LogEntry = {
  id: number;
  at: number;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  outcome: string;
  ruleId: string | null;
  status: number;
  responseBody: string;
  durationMs: number;
};

export type SaveResult = { ok: true; config: EndpointConfig } | { ok: false; errors: string[] };

const EMPTY: EndpointConfig = { rules: [], fallbackTarget: null };

/** One instance per endpoint: owns its published rules, state, request log and live viewers. */
export class Endpoint extends DurableObject {
  private config: EndpointConfig = EMPTY;
  private state: State = {};
  private keyHash: string | null = null;
  private windowStart = 0;
  private windowCount = 0;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.blockConcurrencyWhile(async () => {
      this.keyHash = (await ctx.storage.get<string>("keyHash")) ?? null;
      if (!this.keyHash) return;
      this.config = (await ctx.storage.get<EndpointConfig>("config")) ?? EMPTY;
      this.state = (await ctx.storage.get<State>("state")) ?? {};
    });
  }

  /** Returns false when the name is taken. */
  async create(keyHash: string): Promise<boolean> {
    if (this.keyHash) return false;
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, entry TEXT NOT NULL)");
    this.keyHash = keyHash;
    await this.ctx.storage.put("keyHash", keyHash);
    return true;
  }

  authorize(keyHash: string): boolean {
    return this.keyHash !== null && this.keyHash === keyHash;
  }

  getConfig(): { config: EndpointConfig; state: State } {
    return { config: this.config, state: this.state };
  }

  async saveConfig(input: unknown): Promise<SaveResult> {
    const parsed = configSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
    }
    this.config = parsed.data;
    await this.ctx.storage.put("config", parsed.data);
    return { ok: true, config: parsed.data };
  }

  /** Picks the rule and applies its state changes. Runs without awaiting, so counters stay exact. */
  decide(req: RequestInfo): Decision {
    if (!this.keyHash) return { kind: "missing" };
    const now = Date.now();
    if (now - this.windowStart > 60_000) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (++this.windowCount > MAX_REQUESTS_PER_MINUTE) return { kind: "limited" };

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
    if (!this.keyHash) return;
    const sql = this.ctx.storage.sql;
    const { id } = sql
      .exec<{ id: number }>("INSERT INTO requests (entry) VALUES (?) RETURNING id", JSON.stringify(entry))
      .one();
    sql.exec("DELETE FROM requests WHERE id <= ?", id - KEEP_REQUESTS);
    const message = JSON.stringify({ type: "request", entry: { id, ...entry } });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // The viewer is gone; the runtime drops the socket.
      }
    }
  }

  listRequests(limit = 100): LogEntry[] {
    return this.ctx.storage.sql
      .exec<{ id: number; entry: string }>("SELECT id, entry FROM requests ORDER BY id DESC LIMIT ?", limit)
      .toArray()
      .map((r) => ({ id: r.id, ...JSON.parse(r.entry) }));
  }

  clearRequests(): void {
    this.ctx.storage.sql.exec("DELETE FROM requests");
  }

  async resetState(): Promise<void> {
    this.state = {};
    await this.ctx.storage.put("state", {});
  }

  /** Live viewers only. The caller has already checked the key. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "beehive" },
    });
  }

  override webSocketMessage(): void {}
}
