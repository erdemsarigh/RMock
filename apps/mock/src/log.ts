export type LogEntry = {
  id: number;
  at: number;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
  responseType?: string;
  outcome: string;
  ruleId: string | null;
  status: number;
  responseBody: string;
  /** Total, including `upstreamMs` and `delayMs`. */
  durationMs: number;
  // Everything optional is missing on entries recorded before it was added.
  /** The query as it was sent, with its `?`. `query` keeps only the last of repeated names. */
  search?: string;
  httpVersion?: string;
  bodySize?: number;
  bodyState?: BodyState;
  responseSize?: number;
  responseBodyState?: BodyState;
  /** As the real API or the local service sent them, before `changes`. */
  responseHeaders?: Record<string, string>;
  /** What was altered for safety before the response went out. */
  changes?: ("cookies" | "html")[];
  /** Time the real API or the tunnel took. */
  upstreamMs?: number;
  /** Time added by the rule or the forwarding setting. */
  delayMs?: number;
};

/** `cut`: only the beginning was kept. `binary`: not text, so nothing was kept. */
export type BodyState = "cut" | "binary";

/** All given conditions must hold. `before` is an entry id, for reading the next page. */
export type RequestFilter = {
  before?: number;
  limit?: number;
  from?: number;
  to?: number;
  method?: string;
  outcome?: string;
  /** An exact status, or its first digit for the whole class. */
  status?: number;
  /** Looked for in the path, query, headers and bodies. Ignores case for ASCII letters. */
  text?: string;
};
