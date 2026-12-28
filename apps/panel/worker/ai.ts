import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { renderTemplate, ruleSchema, type Rule } from "@bee/engine";
import { z } from "zod";
import { takeDraft } from "./db.ts";
import { json, type Env } from "./util.ts";

const MAX_PROMPT = 4000;
const DRAFTS_PER_USER = 20;
/** For all users together, so the daily AI bill has a ceiling. */
const DRAFTS_IN_TOTAL = 100;

/** The parts of a rule the model fills in. Structured output has no free-form maps, so headers are a list. */
const draftSchema = z.object({
  rules: z.array(z.object({
    name: z.string(),
    method: z.enum(["ANY", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
    path: z.string(),
    conditions: z.array(z.object({
      source: z.enum(["query", "headers", "body"]),
      key: z.string(),
      op: z.enum(["equals", "contains", "exists", "absent"]),
      value: z.string(),
    })),
    state: z.array(z.object({ key: z.string(), op: z.enum(["inc", "set", "reset"]), value: z.union([z.number(), z.string()]) })),
    status: z.number(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })),
    body: z.string(),
    delayMs: z.number(),
  })),
  note: z.string(),
});

const SYSTEM = `You write rules for a mock HTTP API from a user's description. The user reviews your draft before it is published.

How rules work:
- Rules are tried in order and the first match wins, so put specific rules before general ones.
- path starts with "/" and is relative to the mock's own address. ":name" captures one segment and a final "*" matches the rest.
- conditions must all hold. source "body" reads a JSON body by dot path, such as "user.id" or "items.0.sku". "value" is ignored by exists and absent; use "".
- state changes run when the rule matches: inc adds a number, set stores a value, reset stores 0. Keys use letters, digits and "_". State is shared by all rules of the mock.
- status is 200-599 and delayMs is 0-30000.
- body is a Liquid template. It can read request.params, request.query, request.headers, request.json (the JSON request body) and state, for example {"id": "{{ request.params.id }}", "visit": {{ state.visits }}}.
- {{ 'uuid' | fake }} makes sample data. The kinds are uuid, name, city, email, now, bool, and int with a range: {{ 'int' | fake: 1, 100 }}.
- Responses are JSON by default. Add a content-type header only for something else.

What rules cannot do: choose a rule by state or at random, store a list of created items, or call another API. A template can still change the body with {% if %} based on state.

Write realistic sample data and complete, valid JSON. Cover the cases the user describes and add no others. Write rule names and sample text in the user's language.

"note" is one or two plain sentences in the user's language, only for something the user should know: a part of the request that rules cannot do, or an assumption that changes the result. Otherwise it is "". If the request does not describe an API, return no rules and say so in the note.`;

export async function draftRules(request: Request, env: Env, userId: string): Promise<Response> {
  if (!env.ANTHROPIC_API_KEY) return json(503, { error: "AI taslağı henüz kurulmadı: panelin Anthropic API anahtarı eksik." });
  const input = (await request.json().catch(() => null)) as { prompt?: unknown } | null;
  const prompt = typeof input?.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_PROMPT) return json(400, { error: `Tarif 1-${MAX_PROMPT} karakter olmalı.` });
  if (!(await takeDraft(env, userId, DRAFTS_PER_USER, DRAFTS_IN_TOTAL))) {
    return json(429, { error: "Bugünkü AI taslağı hakkı doldu. Yarın yeniden deneyebilirsin." });
  }

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL, timeout: 90_000, maxRetries: 1 });
  try {
    const message = await client.beta.messages.parse({
      model: "claude-opus-5-6",
      max_tokens: 16_000,
      // If a safety filter declines the request, the API retries it on another model.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content: prompt }],
      output_config: { effort: "low", format: zodOutputFormat(draftSchema) },
    });
    if (message.stop_reason === "refusal") return json(422, { error: "AI bu isteği yanıtlamadı. Tarifi değiştirip yeniden dene." });
    if (message.stop_reason !== "end_turn" || !message.parsed_output) throw new Error(`no draft: ${message.stop_reason}`);
    const { rules, note } = message.parsed_output;
    return json(200, { rules: await Promise.all(rules.map(toRule)), note });
  } catch (e) {
    console.error("draft failed", e instanceof Error ? e.message : e);
    if (e instanceof Anthropic.AuthenticationError) return json(503, { error: "Panelin Anthropic API anahtarı geçersiz." });
    if (e instanceof Anthropic.RateLimitError) return json(503, { error: "AI şu anda yoğun, birazdan yeniden dene." });
    return json(502, { error: "AI geçerli bir taslak üretemedi. Yeniden dene veya tarifi değiştir." });
  }
}

/** Throws when the engine would refuse the rule or its template. */
async function toRule(d: z.infer<typeof draftSchema>["rules"][number]): Promise<Rule> {
  const from = (source: string) => d.conditions.filter((c) => c.source === source).map(({ key, op, value }) => ({ key, op, value }));
  const rule = ruleSchema.parse({
    id: crypto.randomUUID(),
    name: d.name.slice(0, 200),
    match: { method: d.method, path: d.path, query: from("query"), headers: from("headers"), body: from("body") },
    state: d.state,
    action: {
      type: "mock", status: d.status, delayMs: d.delayMs, body: d.body,
      headers: Object.fromEntries(d.headers.map((h) => [h.name, h.value])),
    },
  });
  await renderTemplate(d.body, { method: "GET", path: "/", query: {}, headers: {}, body: "" }, {}, {});
  return rule;
}
