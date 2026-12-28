import type { Condition, RequestInfo, Rule } from "./schema.ts";

export type Match = { rule: Rule; params: Record<string, string> };

/** Rules are tried top to bottom; the first one that matches wins. */
export function matchRules(rules: Rule[], req: RequestInfo): Match | null {
  let parsed: { value: unknown } | undefined;
  const json = () => (parsed ??= { value: parseJson(req.body) }).value;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const m = rule.match;
    if (m.method !== "ANY" && m.method !== req.method) continue;
    const params = matchPath(m.path, req.path);
    if (!params) continue;
    if (!m.query.every((c) => test(c, own(req.query, c.key)))) continue;
    if (!m.headers.every((c) => test(c, own(req.headers, c.key.toLowerCase())))) continue;
    if (!m.body.every((c) => test(c, toText(lookup(json(), c.key))))) continue;
    return { rule, params };
  }
  return null;
}

export function matchPath(pattern: string, path: string): Record<string, string> | null {
  const want = segments(pattern);
  const got = segments(path);
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    if (w === "*" && i === want.length - 1) return params;
    const g = got[i];
    if (g === undefined) return null;
    if (w.startsWith(":") && w.length > 1) {
      if (g === "") return null;
      params[w.slice(1)] = decode(g);
    } else if (w !== g && w !== decode(g)) return null;
  }
  return got.length === want.length ? params : null;
}

export function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function segments(path: string): string[] {
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(1).split("/");
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function own<T>(obj: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function lookup(value: unknown, path: string): unknown {
  let cur = value;
  for (const part of path.split(".")) {
    if (typeof cur !== "object" || cur === null || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function toText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function test(c: Condition, actual: string | undefined): boolean {
  switch (c.op) {
    case "exists": return actual !== undefined;
    case "absent": return actual === undefined;
    case "equals": return actual === c.value;
    case "contains": return actual !== undefined && actual.includes(c.value);
  }
}
