/**
 * Stand-in for Neon and the Claude API in local runs and CI: Postgres over HTTP (PGlite), the four
 * auth calls the panel makes, and one canned rule draft. Every sign-in code is 123456. Keeps nothing on disk.
 */
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const db = new PGlite();
const dir = new URL("../apps/panel/migrations/", import.meta.url);
for (const file of readdirSync(dir).sort()) await db.exec(readFileSync(new URL(file, dir), "utf8"));

const users = new Map<string, { id: string; email: string }>();
const sessions = new Map<string, { id: string; email: string }>();
const COOKIE = "__Secure-neon-auth.session_token";

createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : {};
  const send = (status: number, value: unknown, headers = {}) =>
    res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
  const token = new RegExp(`${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1] ?? "";

  switch (req.url!.split("?")[0]) {
    case "/sql":
      try {
        const r = await db.query(body.query, body.params, { rowMode: "array" });
        send(200, { command: "", rowCount: r.rows.length, rowAsArray: true, fields: r.fields, rows: r.rows });
      } catch (e) {
        send(400, { message: (e as Error).message });
      }
      return;
    case "/auth/email-otp/send-verification-otp":
      return send(200, { success: true });
    case "/auth/sign-in/email-otp": {
      if (body.otp !== "123456") return send(400, { code: "INVALID_OTP" });
      const user = users.get(body.email) ?? { id: randomUUID(), email: body.email };
      users.set(body.email, user);
      const t = `${randomUUID()}.sig%3D`;
      sessions.set(t, user);
      return send(200, { user }, { "set-cookie": `${COOKIE}=${t}; Path=/; HttpOnly; Secure; SameSite=None` });
    }
    case "/auth/get-session":
      return send(200, sessions.has(token) ? { user: sessions.get(token) } : null);
    case "/auth/sign-out":
      sessions.delete(token);
      return send(200, { success: true });
    case "/anthropic/v1/messages": {
      const prompt = String(body.messages[0].content);
      const path = prompt === "bozuk" ? "no-slash" : "/taslak/:id";
      const draft = {
        rules: [{
          name: prompt, method: "GET", path, state: [], status: 200, headers: [], delayMs: 0,
          conditions: [{ source: "query", key: "dil", op: "equals", value: "tr" }],
          body: '{ "id": "{{ request.params.id }}" }',
        }],
        note: "Bu yerel bir denemedir.",
      };
      return send(200, {
        id: "msg_local", type: "message", role: "assistant", model: body.model, stop_sequence: null,
        stop_reason: prompt === "ret" ? "refusal" : "end_turn",
        content: prompt === "ret" ? [] : [{ type: "text", text: JSON.stringify(draft) }],
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    default:
      send(404, {});
  }
}).listen(8790, () => console.log("fake Neon on http://localhost:8790"));
