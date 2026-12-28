import { neon, neonConfig } from "@neondatabase/serverless";
import type { Env } from "./util.ts";

function sql(env: Env) {
  if (env.DATABASE_HTTP_URL) neonConfig.fetchEndpoint = env.DATABASE_HTTP_URL;
  return neon(env.DATABASE_URL);
}

export async function hasAccess(env: Env, userId: string): Promise<boolean> {
  return (await sql(env)`SELECT 1 FROM beta_access WHERE user_id = ${userId}`).length > 0;
}

export async function grantAccess(env: Env, userId: string): Promise<void> {
  await sql(env)`INSERT INTO beta_access (user_id) VALUES (${userId}) ON CONFLICT DO NOTHING`;
}

export async function listEndpoints(env: Env, userId: string) {
  return sql(env)`SELECT name, created_at FROM endpoint WHERE owner_id = ${userId} ORDER BY created_at DESC`;
}

export async function countEndpoints(env: Env, userId: string): Promise<number> {
  const rows = await sql(env)`SELECT count(*)::int AS n FROM endpoint WHERE owner_id = ${userId}`;
  return rows[0]!.n as number;
}

export async function ownsEndpoint(env: Env, name: string, userId: string): Promise<boolean> {
  return (await sql(env)`SELECT 1 FROM endpoint WHERE name = ${name} AND owner_id = ${userId}`).length > 0;
}

/** Returns false when the name is taken. */
export async function insertEndpoint(env: Env, name: string, userId: string): Promise<boolean> {
  const rows = await sql(env)`
    INSERT INTO endpoint (name, owner_id) VALUES (${name}, ${userId}) ON CONFLICT DO NOTHING RETURNING name`;
  return rows.length > 0;
}

export async function deleteEndpoint(env: Env, name: string): Promise<void> {
  await sql(env)`DELETE FROM endpoint WHERE name = ${name}`;
}

/** Counts one AI draft for today (UTC). Returns false when the user or everyone together is out of drafts. */
export async function takeDraft(env: Env, userId: string, perUser: number, total: number): Promise<boolean> {
  const rows = await sql(env)`
    INSERT INTO ai_usage (user_id)
    SELECT ${userId} WHERE (
      SELECT coalesce(sum(drafts), 0) FROM ai_usage WHERE day = (now() AT TIME ZONE 'utc')::date
    ) < ${total}::int
    ON CONFLICT (user_id, day) DO UPDATE SET drafts = ai_usage.drafts + 1 WHERE ai_usage.drafts < ${perUser}::int
    RETURNING drafts`;
  return rows.length > 0;
}
