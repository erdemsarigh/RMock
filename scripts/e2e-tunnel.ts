/** Tunnel checks, run by e2e.ts with a signed-in client: the built CLI in front of a real local server. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connect, createServer as createRelay, type AddressInfo, type Socket } from "node:net";
import { gzipSync } from "node:zlib";

type Call = (path: string, method?: string, body?: unknown) => Promise<Response>;
type Status = { enabled: boolean; connected: boolean };
type Log = { path: string; outcome: string; responseBody: string; headers: Record<string, string> };

const CLI = new URL("../apps/panel/dist/rmock-tunnel.mjs", import.meta.url).pathname;
const SECRET = "webhook-secret";
const sign = (body: Buffer) => createHmac("sha256", SECRET).update(body).digest("hex");

export async function checkTunnel(me: Call, other: Call, panel: string, cookie: string, name: string): Promise<void> {
  assert.equal((await me("/api/endpoints", "POST", { name })).status, 201);
  const api = (what: string, method = "GET", body?: unknown) => me(`/api/endpoints/${name}/${what}`, method, body);
  const config = async () => (await (await api("config")).json()) as { url: string; tunnel: Status };
  const { url, tunnel } = await config();
  assert.deepEqual(tunnel, { enabled: false, connected: false });
  assert.equal((await fetch(`${url}/x`)).status, 404, "an endpoint without a tunnel must behave as before");

  // The local service.
  const paths: string[] = [];
  const held: (() => void)[] = [];
  const local = createServer(async (req, res) => {
    paths.push(req.url!);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    if (req.url === "/hold") return void held.push(() => res.end("held"));
    if (req.url === "/never") return;
    if (req.url === "/gzip") return void res.writeHead(200, { "content-encoding": "gzip", "content-type": "text/plain" }).end(gzipSync("zipped"));
    if (req.url === "/page") return void res.writeHead(200, { "content-type": "text/html", "set-cookie": "a=1" }).end("<script>1</script>");
    if (req.url === "/away") return void res.writeHead(302, { location: "https://example.com/" }).end();
    if (req.url === "/huge") return void res.end(Buffer.alloc(5_000_001));
    if (req.url === "/bytes") return void res.writeHead(200, { "content-type": "application/octet-stream" }).end(body);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, valid: req.headers["x-signature"] === sign(body) }));
  });
  await new Promise<void>((ok) => local.listen(0, "localhost", ok));
  const port = (local.address() as AddressInfo).port;

  const start = (token: string, server = panel) => {
    const child = spawn(process.execPath, [CLI, "--port", String(port), "--server", server], { env: { ...process.env, RMOCK_TUNNEL_TOKEN: token } });
    let output = "";
    child.stdout.on("data", (d) => { output += d; });
    child.stderr.on("data", (d) => { output += d; });
    const exit = new Promise<number | null>((ok) => child.on("exit", ok));
    return { child, exit, output: () => output, open: () => until(() => output.includes("Tunnel is open"), () => `CLI did not connect: ${output}`) };
  };
  const newToken = async () => ((await (await api("tunnel", "POST")).json()) as { token: string }).token;

  // Tokens: only the owner makes them, and only the current one connects.
  assert.equal((await other(`/api/endpoints/${name}/tunnel`, "POST")).status, 404);
  assert.equal((await other(`/api/endpoints/${name}/tunnel`, "DELETE")).status, 404);
  const old = await newToken();
  const token = await newToken();
  for (const bad of [old, token.replace(name, "someone-else"), `${token.slice(0, -4)}AAAA`]) {
    const cli = start(bad);
    assert.equal(await cli.exit, 1);
    assert.match(cli.output(), /token is not valid/);
  }
  assert.equal((await fetch(`${url}/x`)).status, 502, "tunnel on but nobody connected");

  const viewer = new WebSocket(`${panel.replace("http", "ws")}/api/endpoints/${name}/live`, { headers: { origin: panel, cookie } } as never);
  await new Promise((ok) => { viewer.onopen = ok; });
  const messages: { type: string; tunnel?: Status }[] = [];
  viewer.onmessage = (e) => {
    assert.equal(typeof e.data, "string", "a viewer received a tunnel frame");
    messages.push(JSON.parse(e.data));
  };

  const cli = start(token);
  await cli.open();
  assert.ok(cli.output().includes(url));
  assert.deepEqual((await config()).tunnel, { enabled: true, connected: true });
  await until(() => messages.some((m) => m.tunnel?.connected), () => "the panel never saw the tunnel connect");

  // What arrives is what was sent: signed bytes that are not valid text, headers, the raw query.
  const body = randomBytes(200_000);
  const hook = await fetch(`${url}/hook?a=1&a=2&b=%20`, {
    method: "POST", body, headers: { "x-signature": sign(body), authorization: "Bearer app", "content-type": "application/octet-stream" },
  });
  assert.equal(hook.status, 201);
  const echoed = (await hook.json()) as { method: string; url: string; headers: Record<string, string>; valid: boolean };
  assert.deepEqual([echoed.method, echoed.url, echoed.valid], ["POST", "/hook?a=1&a=2&b=%20", true]);
  assert.equal(echoed.headers.authorization, "Bearer app");
  assert.equal(echoed.headers["x-forwarded-host"], new URL(url).host);
  assert.equal(echoed.headers.host, `localhost:${port}`);
  const bytes = await fetch(`${url}/bytes`, { method: "POST", body });
  assert.ok(Buffer.from(await bytes.arrayBuffer()).equals(body));
  assert.equal(await (await fetch(`${url}/gzip`)).text(), "zipped");
  assert.equal((await fetch(`${url}/head`, { method: "HEAD" })).status, 201);
  const page = await fetch(`${url}/page`);
  assert.match(page.headers.get("content-type")!, /^text\/plain/);
  assert.deepEqual(page.headers.getSetCookie(), []);
  assert.equal((await fetch(`${url}/away`, { redirect: "manual" })).status, 302);
  assert.equal((await fetch(`${url}/huge`)).status, 502);
  assert.equal(await (await fetch(`${url}//example.com/x`)).json().then((r) => (r as { url: string }).url), "//example.com/x");

  // Rules answer first, and their requests stay off this computer.
  const rule = { id: "r", match: { path: "/mocked" }, action: { type: "mock", body: "{}" } };
  assert.equal((await api("config", "PUT", { rules: [rule] })).status, 200);
  assert.equal((await fetch(`${url}/mocked`)).status, 200);
  assert.ok(!paths.includes("/mocked"));

  // Eight at once; the ninth is turned away and the eight still finish.
  const waiting = Array.from({ length: 8 }, () => fetch(`${url}/hold`));
  await until(() => held.length === 8, () => `only ${held.length} requests arrived`);
  assert.equal((await fetch(`${url}/ninth`)).status, 429);
  for (const release of held.splice(0)) release();
  assert.deepEqual((await Promise.all(waiting)).map((r) => r.status), Array(8).fill(200));

  const t0 = performance.now();
  assert.equal((await fetch(`${url}/never`)).status, 504);
  assert.ok(performance.now() - t0 < 35_000);

  await until(() => messages.filter((m) => m.type === "request").length >= 10, () => "requests missing from the live view");
  const { requests } = (await (await api("requests")).json()) as { requests: Log[] };
  const logged = requests.find((r) => r.path === "/hook")!;
  assert.deepEqual([logged.outcome, logged.headers.authorization], ["tunnel", "•••"]);
  assert.equal(requests.find((r) => r.path === "/never")!.outcome, "tunnel-error");

  // A second CLI takes over; the first says why it stopped. Losing the CLI frees its callers at once.
  const second = start(token);
  await second.open();
  assert.equal(await cli.exit, 1);
  assert.match(cli.output(), /Another tunnel connected/);
  assert.equal((await fetch(`${url}/again`)).status, 201);
  const cut = fetch(`${url}/hold`);
  await until(() => held.length === 1, () => "the held request never arrived");
  second.child.kill("SIGKILL");
  assert.equal((await cut).status, 502);
  await until(() => messages.at(-1)?.tunnel?.connected === false || messages.some((m, i) => i > 0 && m.tunnel?.connected === false), () => "the panel never saw the tunnel drop");

  // The network drops and comes back: the CLI returns on its own.
  const lines = new Set<Socket>();
  const relay = createRelay((near) => {
    const far = connect(Number(new URL(panel).port), "localhost");
    for (const s of [near, far]) lines.add(s.on("error", () => {}));
    near.pipe(far).pipe(near);
  });
  await new Promise<void>((ok) => relay.listen(0, "localhost", ok));
  const roaming = start(token, `http://localhost:${(relay.address() as AddressInfo).port}`);
  await roaming.open();
  for (const s of lines) s.destroy();
  await until(() => roaming.output().split("Tunnel is open").length === 3, () => `CLI did not come back: ${roaming.output()}`);
  assert.equal((await fetch(`${url}/back`)).status, 201);
  roaming.child.kill();
  await roaming.exit;
  relay.close();

  // A local service that is down, then turning the tunnel off.
  const third = start(token);
  await third.open();
  local.closeAllConnections();
  await new Promise((ok) => local.close(ok));
  assert.equal((await fetch(`${url}/down`)).status, 502);
  assert.equal((await api("tunnel", "DELETE")).status, 204);
  assert.equal(await third.exit, 1);
  assert.match(third.output(), /turned off/);
  assert.equal((await fetch(`${url}/x`)).status, 404);

  // Deleting the endpoint stops the CLI, and its token does not work for the next owner of the name.
  const last = await newToken();
  const fourth = start(last);
  await fourth.open();
  assert.equal((await me(`/api/endpoints/${name}`, "DELETE")).status, 204);
  assert.equal(await fourth.exit, 1);
  assert.match(fourth.output(), /endpoint was deleted/);
  assert.equal((await other("/api/endpoints", "POST", { name })).status, 201);
  assert.equal(await start(last).exit, 1);
  viewer.close();
}

async function until(done: () => boolean, problem: () => string): Promise<void> {
  const start = performance.now();
  while (!done()) {
    if (performance.now() - start > 10_000) assert.fail(problem());
    await new Promise((r) => setTimeout(r, 10));
  }
}
