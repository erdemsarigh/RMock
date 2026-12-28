import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import {
  MAX_TUNNELED_BODY, TUNNEL_TIMEOUT_MS,
  type HeaderList, type ReplyError, type TunnelReply, type TunnelRequest,
} from "@bee/tunnel";

/** Chosen on the command line. Nothing that arrives through the tunnel can change it. */
export type Target = { host: string; port: number; https: boolean };

const DECODERS: Record<string, typeof gunzipSync> = { gzip: gunzipSync, br: brotliDecompressSync, deflate: inflateSync };

/** Runs one tunneled request against the local service. Redirects go back to the caller unfollowed. */
export async function callLocal(target: Target, req: TunnelRequest, body: Uint8Array): Promise<{ reply: TunnelReply; body: Uint8Array }> {
  try {
    const res = await send(target, req, body);
    const raw = await readBody(res);
    const decode = DECODERS[res.headers["content-encoding"] ?? ""];
    const headers: HeaderList = [];
    for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push([res.rawHeaders[i]!, res.rawHeaders[i + 1]!]);
    return {
      reply: { id: req.id, status: res.statusCode!, headers },
      body: decode && raw.length > 0 ? decode(raw, { maxOutputLength: MAX_TUNNELED_BODY }) : raw,
    };
  } catch (e) {
    return { reply: { id: req.id, error: reason(e) }, body: new Uint8Array() };
  }
}

function send(target: Target, req: TunnelRequest, body: Uint8Array): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = Object.fromEntries(req.headers);
    if (body.length > 0 || !["GET", "HEAD", "OPTIONS"].includes(req.method)) headers["content-length"] = String(body.length);
    const out = (target.https ? httpsRequest : httpRequest)({
      host: target.host, port: target.port, method: req.method, path: req.path, headers,
      signal: AbortSignal.timeout(TUNNEL_TIMEOUT_MS),
      // Local services use self-signed certificates.
      rejectUnauthorized: false,
    });
    out.on("response", resolve);
    out.on("error", reject);
    out.end(body);
  });
}

async function readBody(res: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_TUNNELED_BODY) throw Object.assign(new Error("too large"), { code: "ERR_BUFFER_TOO_LARGE" });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function reason(e: unknown): ReplyError {
  const { name, code } = e as { name?: string; code?: string };
  if (name === "AbortError" || name === "TimeoutError") return "timeout";
  if (code === "ERR_BUFFER_TOO_LARGE") return "too-large";
  if (code === "ECONNREFUSED" || code === "ENOTFOUND") return "refused";
  return "failed";
}
