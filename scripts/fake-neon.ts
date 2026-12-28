/**
 * Stand-in for Neon in local runs and CI: Postgres over HTTP (PGlite) and the auth calls the panel
 * makes. Every sign-in code is 123456. Google sign-in succeeds at once; GitHub is not set up. Keeps nothing on disk.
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
const CHALLENGE = "__Secure-neon-auth.session_challange";
/** Verifiers handed out after a social sign-in, with the challenge they belong to. */
const verifiers = new Map<string, { challenge: string; user: { id: string; email: string; emailVerified: boolean } }>();

createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : {};
  const send = (status: number, value: unknown, headers = {}) =>
    res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(value));
  const token = new RegExp(`${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? "")?.[1] ?? "";

  const url = new URL(req.url!, "http://localhost:8790");
  switch (url.pathname) {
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
    case "/auth/sign-in/social": {
      if (body.provider !== "google") return send(400, { code: "PROVIDER_NOT_SUPPORTED" });
      const challenge = randomUUID();
      const next = new URL("/provider", url);
      next.search = new URLSearchParams({ challenge, back: body.callbackURL }).toString();
      return send(200, { url: next.href, redirect: false }, { "set-cookie": `${CHALLENGE}=${challenge}; Path=/; HttpOnly; Secure; SameSite=None` });
    }
    case "/provider": {
      // The provider's page and Neon's callback in one step. Tests pick the account with ?email= and ?unverified=.
      const email = url.searchParams.get("email") ?? "google@example.com";
      const verifier = randomUUID();
      const user = { id: users.get(email)?.id ?? randomUUID(), email, emailVerified: !url.searchParams.has("unverified") };
      users.set(email, user);
      verifiers.set(verifier, { challenge: url.searchParams.get("challenge")!, user });
      const back = new URL(url.searchParams.get("back")!);
      back.searchParams.set("neon_auth_session_verifier", verifier);
      return res.writeHead(302, { location: back.href }).end();
    }
    case "/auth/get-session":
      if (url.searchParams.has("neon_auth_session_verifier")) {
        const verifier = url.searchParams.get("neon_auth_session_verifier")!;
        const found = verifiers.get(verifier);
        if (!found) return send(400, { code: "VERIFICATION_NOT_FOUND" });
        if (!req.headers.cookie?.includes(`${CHALLENGE}=${found.challenge}`)) return send(400, { code: "SESSION_CHALLENGE_VALIDATION_FAILED" });
        verifiers.delete(verifier);
        const t = `${randomUUID()}.sig%3D`;
        sessions.set(t, found.user);
        return send(200, { user: found.user }, { "set-cookie": `${COOKIE}=${t}; Path=/; HttpOnly; Secure; SameSite=None` });
      }
      return send(200, sessions.has(token) ? { user: sessions.get(token) } : null);
    case "/auth/sign-out":
      sessions.delete(token);
      return send(200, { success: true });
    default:
      send(404, {});
  }
}).listen(8790, () => console.log("fake Neon on http://localhost:8790"));
