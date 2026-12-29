/**
 * End-to-end check against the Workers running locally with scripts/fake-neon.ts.
 */
import assert from "node:assert/strict";
import { checkDebugger } from "./e2e-debugger.ts";
import { checkTunnel } from "./e2e-tunnel.ts";

const PANEL = "http://localhost:8787";
const UPSTREAM = process.env.UPSTREAM_URL ?? "https://registry.npmjs.org";
const run = Date.now().toString(36);
const name = `e2e-${run}`;

/** Calls the panel the way a browser on the panel's own origin would. */
function client(cookie = "", origin = PANEL) {
  return (path: string, method = "GET", body?: unknown) =>
    fetch(PANEL + path, { method, headers: { origin, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
}
const guest = client();
async function signIn(email: string): Promise<string> {
  assert.equal((await guest("/api/auth/code", "POST", { email })).status, 200);
  const res = await guest("/api/auth/sign-in", "POST", { email, code: "123456" });
  assert.equal(res.status, 200, await res.clone().text());
  const header = res.headers.getSetCookie()[0]!;
  assert.match(header, /^__Host-.*HttpOnly; Secure; SameSite=Lax$/);
  return header.split(";")[0]!;
}

// Accounts: codes, forged cookies and foreign origins.
assert.equal((await guest("/api/me")).status, 401);
assert.equal((await guest("/api/auth/sign-in", "POST", { email: `a-${run}@example.com`, code: "000000" })).status, 401);
const cookie = await signIn(`a-${run}@example.com`);
const me = client(cookie);
assert.deepEqual(await (await me("/api/me")).json(), { email: `a-${run}@example.com` });
assert.equal((await client(cookie.split("~")[0])("/api/me")).status, 401, "accepted an unsigned session");
assert.equal((await client(`${cookie.slice(0, -1)}x`)("/api/me")).status, 401, "accepted a forged signature");
assert.equal((await client(cookie, "http://localhost:8788")("/api/endpoints", "POST", { name })).status, 403);

// Social sign-in: the browser that started it gets the session, and only with a verified address.
const social = (provider: string) => guest("/api/auth/social", "POST", { provider });
assert.equal((await social("github")).status, 503);
assert.equal((await social("facebook")).status, 400);
const provider = async (extra: string) => {
  const started = await social("google");
  const { url } = await started.json() as { url: string };
  const back = (await fetch(url + extra, { redirect: "manual" })).headers.get("location")!;
  return { pending: started.headers.getSetCookie()[0]!.split(";")[0]!, back: back.replace(PANEL, "") };
};
const follow = async (as: string, path: string) => {
  const res = await fetch(PANEL + path, { headers: { cookie: as }, redirect: "manual" });
  assert.equal(res.status, 302);
  const session = res.headers.getSetCookie().find((c) => c.startsWith("__Host-beehive=") && !c.includes("Max-Age=0"));
  return { to: res.headers.get("location"), session: session?.split(";")[0] };
};
const good = await provider(`&email=g-${run}@example.com`);
assert.deepEqual(await follow("", good.back), { to: "/?giris=hata", session: undefined }, "a stolen link signed someone in");
assert.deepEqual(await follow((await provider("")).pending, good.back), { to: "/?giris=hata", session: undefined });
const viaGoogle = await follow(good.pending, good.back);
assert.equal(viaGoogle.to, "/");
assert.deepEqual(await (await client(viaGoogle.session)("/api/me")).json(), { email: `g-${run}@example.com` });
assert.equal((await follow(good.pending, good.back)).to, "/?giris=hata", "a verifier worked twice");
const unverified = await provider(`&email=u-${run}@example.com&unverified`);
assert.deepEqual(await follow(unverified.pending, unverified.back), { to: "/?giris=dogrulanmamis", session: undefined });
assert.equal((await follow(good.pending, "/api/auth/callback?error=access_denied")).to, "/?giris=hata");

// Endpoints belong to the account that made them.
assert.equal((await me("/api/endpoints", "POST", { name: "Bad Name" })).status, 400);
assert.equal((await me("/api/endpoints", "POST", { name })).status, 201);
assert.equal((await me("/api/endpoints", "POST", { name })).status, 409);
const otherCookie = await signIn(`b-${run}@example.com`);
const other = client(otherCookie);
assert.deepEqual(await (await other("/api/endpoints")).json(), { endpoints: [] });
for (const [path, method] of [["/config", "GET"], ["/config", "PUT"], ["/requests", "GET"], ["/state", "DELETE"], ["", "DELETE"]]) {
  assert.equal((await other(`/api/endpoints/${name}${path}`, method, method === "PUT" ? {} : undefined)).status, 404, `${method} ${path}`);
}

const api = (what: string, method = "GET", body?: unknown) => me(`/api/endpoints/${name}/${what}`, method, body);
const { url } = await (await api("config")).json() as { url: string };

// Runs beside the checks below, because it has to wait out the tunnel's 30-second limit.
const tunnel = checkTunnel(me, other, PANEL, cookie, `tun-${run}`);
await checkDebugger(me, UPSTREAM, `dbg-${run}`);

const mock = (id: string, match: object, action: object, state: object[] = []) =>
  ({ id, match, state, action: { type: "mock", ...action } });
const config = {
  rules: [
    mock("hello", { method: "GET", path: "/hello/:name" }, { body: '{"hi":"{{ request.params.name }}"}' }),
    mock("count", { path: "/count" }, { body: "{{ state.hits }}" }, [{ key: "hits", op: "inc", value: 1 }]),
    mock("slow", { path: "/slow" }, { status: 503, delayMs: 400, body: "{}" }),
    mock("html", { path: "/html" }, { headers: { "content-type": "text/html", "set-cookie": "a=1; Domain=example.com; Path=/" }, body: "<script>1</script>" }),
    mock("paid", { method: "POST", path: "/pay", body: [{ key: "card.type", op: "equals", value: "visa" }] }, { status: 201, body: "{{ request.json.card.type }}" }),
    { id: "inner", match: { path: "/inner" }, action: { type: "proxy", target: "https://169.254.169.254" } },
    { id: "upstream", match: { path: "/liquidjs/*" }, action: { type: "proxy", target: UPSTREAM } },
  ],
};
const saved = await api("config", "PUT", config);
assert.equal(saved.status, 200, await saved.clone().text());
assert.equal((await api("config", "PUT", { rules: [{ id: "x" }] })).status, 400);

// Requests per day are counted and capped. dev:mock sets a limit of 200.
const capped = `cap-${run}`;
assert.equal((await me("/api/endpoints", "POST", { name: capped })).status, 201);
const cappedUrl = url.replace(name, capped);
const statuses: number[] = [];
for (let i = 0; i < 11; i++) {
  statuses.push(...(await Promise.all(Array.from({ length: 20 }, () => fetch(cappedUrl)))).map((r) => r.status));
}
assert.deepEqual([statuses.filter((s) => s === 404).length, statuses.filter((s) => s === 429).length], [200, 20]);
assert.ok(Number((await fetch(cappedUrl)).headers.get("retry-after")) > 0);
const { usage } = await (await me(`/api/endpoints/${capped}/config`)).json() as { usage: { count: number; limit: number } };
assert.deepEqual([usage.count, usage.limit], [200, 200]);

// Traffic per day is counted for the user, across endpoints. dev:mock sets a limit of 30 MB.
const heavy = client(viaGoogle.session);
const trafficOf = async (of: string) =>
  ((await (await heavy(`/api/endpoints/${of}/config`)).json()) as { traffic: { count: number; limit: number } }).traffic;
const [first, second] = [`cap1-${run}`, `cap2-${run}`];
for (const n of [first, second]) assert.equal((await heavy("/api/endpoints", "POST", { name: n })).status, 201);
const push = (to: string) => fetch(url.replace(name, to), { method: "POST", body: "x".repeat(1_000_000) });
let passed = 0;
while ((await push(passed % 2 ? first : second)).status === 404) assert.ok(++passed < 60, "traffic has no limit");
// The total from the other endpoint can be up to 10 seconds old, so a little more than 30 may pass.
assert.ok(passed >= 29, `stopped after ${passed} MB`);
await new Promise((r) => setTimeout(r, 10_500));
for (const n of [first, second]) {
  const refused = await push(n);
  assert.equal(refused.status, 429, "the limit is not shared between endpoints");
  assert.ok(Number(refused.headers.get("retry-after")) > 0);
  const { count, limit } = await trafficOf(n);
  assert.ok(count >= limit && limit === 30_000_000);
}
assert.equal((await heavy(`/api/endpoints/${first}`, "DELETE")).status, 204);
assert.ok((await trafficOf(second)).count >= 30_000_000, "deleting an endpoint gave traffic back");
assert.equal((await fetch(url)).status, 404, "one user's limit stopped another user");

// Live stream: only the owner, and only from the panel's own origin.
const connect = (headers: Record<string, string>) => new Promise<WebSocket>((ok, bad) => {
  // Node's WebSocket takes headers as an extension of the standard constructor.
  const ws = new WebSocket(`${PANEL.replace("http", "ws")}/api/endpoints/${name}/live`, { headers } as never);
  ws.onopen = () => ok(ws);
  ws.onerror = () => bad(new Error("refused"));
});
await assert.rejects(connect({ origin: PANEL, cookie: otherCookie }));
await assert.rejects(connect({ origin: "http://localhost:8788", cookie }));
const ws = await connect({ origin: PANEL, cookie });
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
assert.deepEqual(html.headers.getSetCookie(), ["a=1; Path=/"], "a mock cannot set a cookie for the parent domain");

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
const { requests } = await (await api("requests?text=hello/Ada")).json() as { requests: { path: string; headers: Record<string, string>; responseType: string }[] };
assert.equal(requests.find((r) => r.path === "/hello/Ada")!.headers.authorization, "•••");
assert.match(requests.find((r) => r.path === "/hello/Ada")!.responseType, /json/);
assert.equal((await api("requests", "DELETE")).status, 204);
assert.equal(((await (await api("requests")).json()) as { requests: unknown[] }).requests.length, 0);

await tunnel;

// Deleting closes viewers, erases data and frees the name.
const closed = new Promise<number>((ok) => { ws.onclose = (e) => ok(e.code); });
assert.equal((await me(`/api/endpoints/${name}`, "DELETE")).status, 204);
assert.equal(await closed, 4404);
assert.equal((await fetch(`${url}/hello/x`)).status, 404);
assert.equal((await api("config")).status, 404);
assert.equal((await other("/api/endpoints", "POST", { name })).status, 201);
const reused = await (await other(`/api/endpoints/${name}/config`)).json() as { config: { rules: unknown[] }; state: object };
assert.deepEqual([reused.config.rules, reused.state], [[], {}], "old data survived deletion");

const out = await me("/api/auth/sign-out", "POST");
assert.match(out.headers.getSetCookie()[0]!, /Max-Age=0/);
assert.equal((await me("/api/me")).status, 401);

const stat = (xs: number[]) => { xs.sort((a, b) => a - b); return `median ${xs[10]!.toFixed(0)} ms, max ${xs[19]!.toFixed(0)} ms`; };
console.log(`mock response: ${stat(times)}\nseen in panel: ${stat(liveTimes)}\nall checks passed`);
