import { describe, expect, it } from "vitest";
import { hostOnlyCookie,
  applyStateOps, configSchema, matchPath, matchRules, renderTemplate, ruleSchema, upstreamUrl,
  type RequestInfo,
} from "../src/index.ts";

const req = (over: Partial<RequestInfo> = {}): RequestInfo => ({
  method: "GET", path: "/users/42", query: {}, headers: {}, body: "", ...over,
});
const rule = (id: string, match: object, action: object = { type: "mock" }) =>
  ruleSchema.parse({ id, match, action });

describe("matchPath", () => {
  it.each([
    ["/users", "/users", {}],
    ["/users", "/users/", {}],
    ["/", "/", {}],
    ["/users/:id", "/users/42", { id: "42" }],
    ["/users/:id", "/users/a%20b", { id: "a b" }],
    ["/files/*", "/files/a/b", {}],
    ["/*", "/", {}],
    ["/users/:id", "/users", null],
    ["/users/:id", "/users/", null],
    ["/users", "/users/42", null],
    ["/users", "/Users", null],
  ])("%s against %s", (pattern, path, expected) => {
    expect(matchPath(pattern, path)).toEqual(expected);
  });
});

describe("matchRules", () => {
  it("takes the first enabled match", () => {
    const off = { ...rule("off", { path: "/*" }), enabled: false };
    const rules = [off, rule("a", { path: "/users/:id" }), rule("b", { path: "/*" })];
    expect(matchRules(rules, req())?.rule.id).toBe("a");
    expect(matchRules(rules, req({ path: "/x" }))?.rule.id).toBe("b");
  });
  it("checks method, query, headers and JSON body together", () => {
    const rules = [rule("r", {
      method: "POST", path: "/pay",
      query: [{ key: "mode", op: "equals", value: "live" }],
      headers: [{ key: "X-Tenant", op: "exists" }],
      body: [{ key: "items.0.sku", op: "equals", value: "A1" }, { key: "total", op: "equals", value: "5" }],
    })];
    const ok = req({
      method: "POST", path: "/pay", query: { mode: "live" }, headers: { "x-tenant": "t" },
      body: '{"items":[{"sku":"A1"}],"total":5}',
    });
    expect(matchRules(rules, ok)?.rule.id).toBe("r");
    expect(matchRules(rules, { ...ok, method: "GET" })).toBeNull();
    expect(matchRules(rules, { ...ok, headers: {} })).toBeNull();
    expect(matchRules(rules, { ...ok, body: "not json" })).toBeNull();
  });
  it("does not see inherited properties", () => {
    const rules = [rule("r", { path: "/*", query: [{ key: "constructor", op: "exists" }] })];
    expect(matchRules(rules, req())).toBeNull();
  });
});

describe("renderTemplate", () => {
  it("reads the request, path params and state", async () => {
    const out = await renderTemplate(
      '{"id":"{{ request.params.id }}","name":"{{ request.json.name }}","n":{{ state.hits }}}',
      req({ body: '{"name":"Ada"}' }), { id: "42" }, { hits: 3 },
    );
    expect(JSON.parse(out)).toEqual({ id: "42", name: "Ada", n: 3 });
  });
  it("supports conditions and loops", async () => {
    const out = await renderTemplate("{% if state.n > 1 %}{% for i in (1..3) %}{{ i }}{% endfor %}{% endif %}", req(), {}, { n: 2 });
    expect(out).toBe("123");
  });
  it("stops runaway templates", async () => {
    await expect(renderTemplate("{% for i in (1..100000000) %}x{% endfor %}", req(), {}, {})).rejects.toThrow();
  });
  it("cannot reach prototypes or files", async () => {
    expect(await renderTemplate("{{ request.constructor.name }}", req(), {}, {})).toBe("");
    await expect(renderTemplate("{% include 'x' %}", req(), {}, {})).rejects.toThrow();
  });
});

it("applyStateOps applies operations in order", () => {
  expect(applyStateOps({ a: 2, s: "x" }, [
    { key: "a", op: "inc", value: 3 }, { key: "a", op: "inc", value: 1 },
    { key: "s", op: "reset", value: 1 }, { key: "t", op: "set", value: "hi" },
  ])).toEqual({ a: 6, s: 0, t: "hi" });
});

describe("upstreamUrl", () => {
  it("joins the base path", () => {
    const r = upstreamUrl("https://api.example.com/v1/", "/users", "?a=1", []);
    expect("url" in r && r.url.href).toBe("https://api.example.com/v1/users?a=1");
  });
  it.each([
    "http://example.com", "https://127.0.0.1", "https://2130706433", "https://0x7f.1", "https://[::1]",
    "https://localhost", "https://metadata.google.internal", "https://example.com:8443",
    "https://u:p@example.com", "https://x.mock.dev", "https://mock.dev.", "nope",
  ])("rejects %s", (base) => {
    expect(upstreamUrl(base, "/", "", ["mock.dev"])).toHaveProperty("error");
  });
});

it("configSchema rejects duplicate ids and header injection", () => {
  const r = { id: "a", match: { path: "/" }, action: { type: "mock" } };
  expect(configSchema.safeParse({ rules: [r, r] }).success).toBe(false);
  expect(configSchema.safeParse({ rules: [{ ...r, action: { type: "mock", headers: { a: "x\r\ny: z" } } }] }).success).toBe(false);
});

it("a cookie loses its Domain attribute and nothing else", () => {
  expect(hostOnlyCookie("a=1; Domain=.8ap.io; Path=/; Secure")).toBe("a=1; Path=/; Secure");
  expect(hostOnlyCookie("a=domain;DOMAIN = x.io")).toBe("a=domain");
  expect(hostOnlyCookie("a=1; Path=/domain=x")).toBe("a=1; Path=/domain=x");
});
