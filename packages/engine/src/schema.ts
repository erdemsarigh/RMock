import { z } from "zod";
import { MAX_RULES } from "./plain.ts";

const condition = z.object({
  /** Header/query name, or a dot path into the JSON body (`user.id`, `items.0.sku`). */
  key: z.string().min(1).max(200),
  op: z.enum(["equals", "contains", "exists", "absent"]),
  value: z.string().max(2000).default(""),
});

const stateOp = z.object({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,49}$/),
  op: z.enum(["inc", "set", "reset"]),
  /** `inc`: amount to add. `set`: value to store. Ignored by `reset`. */
  value: z.union([z.number(), z.string().max(1000)]).default(1),
});

const mockAction = z.object({
  type: z.literal("mock"),
  status: z.number().int().min(200).max(599).default(200),
  headers: z.record(z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/), z.string().max(4000).regex(/^[^\r\n\0]*$/)).default({}),
  body: z.string().max(256_000).default(""),
  delayMs: z.number().int().min(0).max(30_000).default(0),
});

/** Added on top of the time the real API takes. Missing in configs saved before it existed. */
const extraDelay = z.number().int().min(0).max(30_000).optional();

const proxyAction = z.object({ type: z.literal("proxy"), target: z.string().max(2000), delayMs: extraDelay });

export const ruleSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(200).default(""),
  enabled: z.boolean().default(true),
  match: z.object({
    method: z.enum(["ANY", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]).default("ANY"),
    /** Exact path; `:name` captures one segment, a final `*` matches the rest. */
    path: z.string().startsWith("/").max(1000),
    query: z.array(condition).max(20).default([]),
    headers: z.array(condition).max(20).default([]),
    body: z.array(condition).max(20).default([]),
  }),
  state: z.array(stateOp).max(20).default([]),
  action: z.discriminatedUnion("type", [mockAction, proxyAction]),
});

export const configSchema = z.object({
  rules: z.array(ruleSchema).max(MAX_RULES)
    .refine((r) => new Set(r.map((x) => x.id)).size === r.length, "rule ids must be unique"),
  /** Base URL that receives requests no rule matched. Null answers 404 instead. */
  fallbackTarget: z.string().max(2000).nullable().default(null),
  fallbackDelayMs: extraDelay,
});

export type Condition = z.infer<typeof condition>;
export type StateOp = z.infer<typeof stateOp>;
export type Rule = z.infer<typeof ruleSchema>;
export type EndpointConfig = z.infer<typeof configSchema>;

export type RequestInfo = {
  method: string;
  path: string;
  query: Record<string, string>;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: string;
};
