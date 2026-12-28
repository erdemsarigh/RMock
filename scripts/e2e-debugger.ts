/** Forwarding with delays, what the log keeps, searching it, and the echo address. Part of scripts/e2e.ts. */
import assert from "node:assert/strict";
import type { LogEntry } from "../apps/mock/src/log.ts";

type Call = (path: string, method?: string, body?: unknown) => Promise<Response>;

export async function checkDebugger(me: Call, upstream: string, name: string): Promise<void> {
  assert.equal((await me("/api/endpoints", "POST", { name })).status, 201);
  const api = (what: string, method = "GET", body?: unknown) => me(`/api/endpoints/${name}/${what}`, method, body);
  const { url } = await (await api("config")).json() as { url: string };
  const rules = [
    { id: "slow", match: { path: "/is-odd/latest" }, action: { type: "proxy", target: upstream, delayMs: 700 } },
    { id: "fail", match: { path: "/is-even" }, action: { type: "mock", status: 500, body: '{"why":"Simulated"}' } },
    { id: "page", match: { path: "/page" }, action: { type: "mock", headers: { "content-type": "text/html", "set-cookie": "sid=secret" }, body: "<p>" } },
  ];
  const put = await api("config", "PUT", { rules, fallbackTarget: upstream, fallbackDelayMs: 500 });
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal((await api("config", "PUT", { rules, fallbackDelayMs: 30_001 })).status, 400);

  const search = async (query = "") => (await (await api(`requests?${query}`)).json()) as { requests: LogEntry[]; more: boolean };
  /** Entries are written after the response is sent. */
  const logged = async (path: string): Promise<LogEntry> => {
    for (let i = 0; i < 100; i++) {
      const found = (await search()).requests.find((r) => r.path === path);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`${path} was not logged`);
  };

  // Forwarded responses wait for the added delay, and a rule still comes before forwarding.
  for (const [path, delay] of [["/is-odd/latest", 700], ["/is-number/latest", 500]] as const) {
    const start = performance.now();
    assert.equal((await fetch(url + path)).status, 200);
    assert.ok(performance.now() - start >= delay, `${path} came back too early`);
    const entry = await logged(path);
    assert.equal(entry.delayMs, delay);
    assert.ok(entry.durationMs >= entry.upstreamMs! + delay - 5);
    assert.match(entry.responseHeaders!["content-type"]!, /json/);
  }
  assert.equal((await fetch(`${url}/is-even`)).status, 500);
  assert.equal((await logged("/is-even")).upstreamMs, undefined, "an overridden request reached the real API");

  // The log shows what was sent, what was altered and what could not be kept.
  await fetch(`${url}/page?id=1&id=2`);
  const page = await logged("/page");
  assert.equal(page.search, "?id=1&id=2");
  assert.deepEqual(page.changes, ["html"]);
  assert.equal(page.responseHeaders!["set-cookie"], "•••");
  const send = (path: string, body: BodyInit) => fetch(url + path, { method: "POST", body });
  await send("/is-even?binary", new Uint8Array([0, 255, 1]));
  await fetch(`${url}/page/ş`, { method: "POST", body: "ş".repeat(40_000) });
  assert.equal((await send("/huge", "x".repeat(1_000_001))).status, 413);
  assert.equal((await logged("/huge")).outcome, "too-large");
  const cut = await logged("/page/%C5%9F");
  assert.deepEqual([cut.bodyState, cut.bodySize, cut.body.length], ["cut", 80_000, 32_000]);
  const [binary] = (await search("text=binary")).requests;
  assert.deepEqual([binary!.bodyState, binary!.bodySize, binary!.body], ["binary", 3, ""]);

  // Searching.
  const paths = async (query: string) => (await search(query)).requests.map((r) => r.path);
  assert.deepEqual(await paths("status=5&method=GET"), ["/is-even"]);
  assert.deepEqual(await paths("status=413"), ["/huge"]);
  assert.deepEqual(await paths("text=simulated&method=GET"), ["/is-even"], "ignores case and looks in responses");
  assert.deepEqual(await paths("outcome=proxy&text=is-odd%2Flatest"), ["/is-odd/latest"]);
  assert.deepEqual(await paths(`from=${Date.now() + 60_000}`), []);
  assert.deepEqual(await paths(`text=${encodeURIComponent("' OR 1=1 --")}`), []);
  const all = await search();
  assert.equal(all.more, false);
  const first = await search("limit=2");
  assert.equal(first.more, true);
  const second = await search(`limit=2&before=${first.requests[1]!.id}`);
  assert.deepEqual([...first.requests, ...second.requests].map((r) => r.id), all.requests.slice(0, 4).map((r) => r.id));

  // Echo.
  const echo = new URL("/echo", url).href;
  const res = await fetch(`${echo}/a/b?x=1&x=2&y=3`, { method: "PUT", headers: { "x-test": "1", "content-type": "text/html" }, body: '{"a":"<script>"}' });
  assert.match(res.headers.get("content-type")!, /^application\/json/);
  assert.match(res.headers.get("content-security-policy")!, /sandbox/);
  const said = await res.json() as { method: string; path: string; query: object; headers: Record<string, string>; json: object };
  assert.deepEqual([said.method, said.path, said.query, said.json], ["PUT", "/a/b", { x: ["1", "2"], y: "3" }, { a: "<script>" }]);
  assert.equal(said.headers["x-test"], "1");
  const many = await Promise.all(Array.from({ length: 70 }, async () => (await fetch(echo)).status));
  assert.ok(many.includes(429), "echo has no limit");

  assert.equal((await me(`/api/endpoints/${name}`, "DELETE")).status, 204);
}
