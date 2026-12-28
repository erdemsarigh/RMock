import { parseArgs } from "node:util";
import { CLOSE, decodeRequest, encodeFrame, tokenEndpoint, type Hello } from "@bee/tunnel";
import WebSocket from "ws";
import { callLocal, type Target } from "./local.ts";

const USAGE = `Sends requests from your Mock endpoint to a service on this computer.

  node mock-tunnel.mjs --port 3000 --token <token>

  -p, --port <port>    port of the local service
  -t, --token <token>  tunnel token from the panel; MOCK_TUNNEL_TOKEN works too
  -h, --host <host>    host of the local service (default: localhost)
      --https          the local service speaks HTTPS
      --server <url>   panel address (default: https://app.intercede.tech)
      --help           show this text`;

const PING_MS = 25_000;
const MAX_WAIT_MS = 30_000;

const { target, token, server } = readOptions();
let attempt = 0;
connect();

function readOptions(): { target: Target; token: string; server: string } {
  let values;
  try {
    values = parseArgs({
      options: {
        port: { type: "string", short: "p" },
        token: { type: "string", short: "t", default: process.env.MOCK_TUNNEL_TOKEN ?? "" },
        host: { type: "string", short: "h", default: "localhost" },
        https: { type: "boolean", default: false },
        server: { type: "string", default: "https://app.intercede.tech" },
        help: { type: "boolean", default: false },
      },
    }).values;
  } catch (e) {
    return fail(`${(e as Error).message}\n\n${USAGE}`);
  }
  if (values.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fail(`Give the port of your local service, such as --port 3000.\n\n${USAGE}`);
  if (!tokenEndpoint(values.token)) return fail("The token is missing or incomplete. Copy it from the endpoint's page in the panel.");
  return { target: { host: values.host, port, https: values.https }, token: values.token, server: values.server };
}

function connect(): void {
  const url = new URL("/api/tunnel", server);
  url.protocol = url.protocol.replace("http", "ws");
  const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });

  // A connection can die without a word, for example when a laptop sleeps. A missed pong ends it.
  let alive = true;
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, PING_MS);
  ws.on("pong", () => { alive = true; });

  ws.on("unexpected-response", (_req, res) => {
    if (res.statusCode === 401) fail("The token is not valid. It may have been renewed; copy the new one from the panel.");
    console.error(`The server answered ${res.statusCode}.`);
    ws.terminate();
  });
  ws.on("error", (e) => {
    if (e.message) console.error(`Connection problem: ${e.message}`);
  });
  ws.on("message", (data: Buffer, isBinary) => {
    if (isBinary) return void answer(ws, data);
    const hello = JSON.parse(data.toString()) as Hello;
    if (hello.type !== "hello") return;
    attempt = 0;
    console.log(`Tunnel is open. Ctrl+C stops it.\n${hello.url} -> ${target.https ? "https" : "http"}://${target.host}:${target.port}\n`);
  });
  ws.on("close", (code) => {
    clearInterval(ping);
    if (code === CLOSE.revoked) fail("The token was renewed or the tunnel was turned off in the panel.");
    if (code === CLOSE.deleted) fail("The endpoint was deleted.");
    if (code === CLOSE.replaced) fail("Another tunnel connected to this endpoint, so this one stopped.");
    const wait = Math.min(1000 * 2 ** attempt++, MAX_WAIT_MS) * (0.75 + Math.random() / 4);
    console.error(`Disconnected. Trying again in ${Math.ceil(wait / 1000)} s.`);
    setTimeout(connect, wait);
  });
}

async function answer(ws: WebSocket, frame: Uint8Array): Promise<void> {
  const request = decodeRequest(frame);
  if (!request) return;
  const { header } = request;
  const started = performance.now();
  const { reply, body } = await callLocal(target, header, request.body);
  if (ws.readyState === WebSocket.OPEN) ws.send(encodeFrame(reply, body));
  const outcome = "error" in reply ? reply.error : reply.status;
  console.log(`${header.method} ${header.path} ${outcome} ${Math.round(performance.now() - started)} ms`);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
