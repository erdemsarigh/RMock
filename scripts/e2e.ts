/**
 * End-to-end check against running Workers, local or deployed.
 *   PANEL_URL=http://localhost:8787 CREATE_KEY=... npm run e2e
 */
import assert from "node:assert/strict";

const PANEL = process.env.PANEL_URL ?? "http://localhost:8787";
const CREATE_KEY = process.env.CREATE_KEY ?? "";
const UPSTREAM = process.env.UPSTREAM_URL ?? "https://registry.npmjs.org";
const name = `e2e-${Date.now().toString(36)}`;

const post = (path: string, body: unknown) => fetch(PANEL + path, { method: "POST", body: JSON.stringify(body) });

assert.equal((await post("/api/endpoints", { name, createKey: "wrong" })).status, 403);
const created = await post("/api/endpoints", { name, createKey: CREATE_KEY });
assert.equal(created.status, 201, await created.clone().text());
const { key } = await created.json() as { key: string };
assert.equal((await post("/api/endpoints", { name, createKey: CREATE_KEY })).status, 409);

const api = (what: string, init: RequestInit = {}, k = key) =>
  fetch(`${PANEL}/api/endpoints/${name}/${what}`, { ...init, headers: { authorization: `Bearer ${k}` } });
assert.equal((await api("config", {}, "nope")).status, 401);
const { url } = await (await api("config")).json() as { url: string };

const mock = (id: string, match: object, action: object, state: object[] = []) =>
  ({ id, match, state, action: { type: "mock", ...action } });
const config = {
  rules: [
    mock("hello", { method: "GET", path: "/hello/:name" }, { body: '{"hi":"{{ request.params.name }}"}' }),
    mock("count", { path: "/count" }, { body: "{{ state.hits }}" }, [{ key: "hits", op: "inc", value: 1 }]),
    mock("slow", { path: "/slow" }, { status: 503, delayMs: 400, body: "{}" }),
    mock("html", { path: "/html" }, { headers: { "content-type": "text/html" }, body: "<script>1</script>" }),
    mock("paid", { method: "POST", path: "/pay", body: [{ key: "card.type", op: "equals", value: "visa" }] }, { status: 201, body: "{{ request.json.card.type }}" }),
    { id: "inner", match: { path: "/inner" }, action: { type: "proxy", target: "https://169.254.169.254" } },
    { id: "upstream", match: { path: "/liquidjs/*" }, action: { type: "proxy", target: UPSTREAM } },
  ],
};
const saved = await api("config", { method: "PUT", body: JSON.stringify(config) });
assert.equal(saved.status, 200, await saved.clone().text());
assert.equal((await api("config", { method: "PUT", body: '{"rules":[{"id":"x"}]}' })).status, 400);

// Live stream: a wrong key is refused, the right one receives each request.
const wsUrl = `${PANEL.replace(/^http/, "ws")}/api/endpoints/${name}/live`;
await new Promise<void>((ok, bad) => {
  const ws = new WebSocket(wsUrl, ["beehive", "wrong"]);
  ws.onopen = () => bad(new Error("a wrong key opened the live stream"));
  ws.onerror = () => ok();
});
const ws = new WebSocket(wsUrl, ["beehive", key]);
await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
const seen = new Map<string, number>();
ws.onmessage = (e) => { seen.set(JSON.parse(e.data).entry.path, performance.now()); };

const hello = await fetch(`${url}/hello/Ada`, { headers: { authorization: "Bearer secret-token" } });
assert.deepEqual(await hello.json(), { hi: "Ada" });
assert.equal(hello.headers.get("access-control-allow-origin"), "*");

const counts = await Promise.all(Array.from({ length: 50 }, async () => Number(await (await fetch(`${url}/count`)).text())));
assert.deepEqual(counts.sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1), "counter lost an update");

const t0 = performance.now();
assert.equal((await fetch(`${url}/slow`)).status, 503);
assert.ok(performance.now() - t0 >= 400);

const html = await fetch(`${url}/html`);
assert.match(html.headers.get("content-type")!, /^text\/plain/);
assert.match(html.headers.get("content-security-policy")!, /sandbox/);

const pay = (type: string) => fetch(`${url}/pay`, { method: "POST", body: JSON.stringify({ card: { type } }) });
assert.equal(await (await pay("visa")).text(), "visa");
assert.equal((await pay("amex")).status, 404);
assert.equal((await fetch(`${url}/inner`)).status, 502);
assert.equal((await fetch(`${url}/big`, { method: "POST", body: "x".repeat(1_000_001) })).status, 413);
const preflight = await fetch(`${url}/any`, { method: "OPTIONS", headers: { origin: "https://a.example", "access-control-request-method": "PUT" } });
assert.equal(preflight.status, 204);
assert.match(preflight.headers.get("access-control-allow-methods")!, /PUT/);
const missing = new URL(url);
missing.pathname = "/m/no-such-endpoint-xyz/";
assert.equal((await fetch(missing)).status, 404);
const proxied = await fetch(`${url}/liquidjs/latest`);
assert.equal(((await proxied.json()) as { name: string }).name, "liquidjs");

// Latency: mock response time, and time from sending a request to seeing it live.
const times: number[] = [], liveTimes: number[] = [];
for (let i = 0; i < 20; i++) {
  const path = `/hello/t${i}`, start = performance.now();
  await (await fetch(url + path)).text();
  times.push(performance.now() - start);
  while (!seen.has(path)) {
    assert.ok(performance.now() - start < 5000, "request never reached the live stream");
    await new Promise((r) => setTimeout(r, 2));
  }
  liveTimes.push(seen.get(path)! - start);
}
ws.close();
const { requests } = await (await api("requests")).json() as { requests: { path: string; headers: Record<string, string> }[] };
assert.equal(requests.find((r) => r.path === "/hello/Ada")!.headers.authorization, "•••");
assert.equal((await api("requests", { method: "DELETE" })).status, 204);
assert.equal(((await (await api("requests")).json()) as { requests: unknown[] }).requests.length, 0);

const stat = (xs: number[]) => { xs.sort((a, b) => a - b); return `median ${xs[10]!.toFixed(0)} ms, max ${xs[19]!.toFixed(0)} ms`; };
console.log(`mock response: ${stat(times)}\nseen in panel: ${stat(liveTimes)}\nall checks passed`);
