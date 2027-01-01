import { escapeTemplate, type Rule } from "@bee/engine";
import { parse } from "yaml";
import { isObj, mediaExample, pickMedia, resolve, type Obj } from "./sample.ts";

export const MAX_SPEC_SIZE = 5_000_000;
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;

/** Picks the language of a message. */
type Say = (en: string, tr: string) => string;

/**
 * Turns an OpenAPI 3 or Swagger 2 document (JSON or YAML) into one rule per operation,
 * answering with the operation's success response. Throws an Error with a message for the user.
 */
export function rulesFromOpenApi(text: string, say: Say = (en) => en): Rule[] {
  if (text.length > MAX_SPEC_SIZE) throw new Error(say("The file is over the 5 MB limit.", "Dosya 5 MB sınırını aşıyor."));
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    throw new Error(`${say("The file could not be read", "Dosya okunamadı")}: ${(e as Error).message.split("\n")[0]}`);
  }
  if (!isObj(doc) || !(isText(doc.openapi, "3.") || isText(doc.swagger, "2."))) {
    throw new Error(say("This is not an OpenAPI 3 or Swagger 2 document.", "Bu bir OpenAPI 3 veya Swagger 2 belgesi değil."));
  }

  const rules: Rule[] = [];
  for (const [path, value] of Object.entries(isObj(doc.paths) ? doc.paths : {})) {
    const item = resolve(doc, value);
    if (!path.startsWith("/") || !isObj(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (isObj(operation)) rules.push(toRule(doc, method, path, operation));
    }
  }
  if (rules.length === 0) throw new Error(say("The document has no operations.", "Belgede hiç işlem bulunamadı."));
  return rules.sort((a, b) => bySpecificity(a.match.path, b.match.path));
}

function toRule(doc: Obj, method: string, path: string, operation: Obj): Rule {
  const { status, response } = successResponse(doc, operation.responses);
  const media = pickMedia(doc, response);
  const example = media && status !== 204 ? mediaExample(doc, media) : undefined;
  const plain = typeof example === "string" && !isJson(media!.type);
  const body = example === undefined ? "" : plain ? example : JSON.stringify(example, null, 2);
  const name = [operation.summary, operation.operationId].find((n) => typeof n === "string" && n) as string | undefined;
  return {
    id: crypto.randomUUID(),
    name: (name ?? "").slice(0, 200),
    enabled: true,
    match: { method: method.toUpperCase() as Rule["match"]["method"], path: toPattern(path), query: [], headers: [], body: [] },
    state: [],
    action: {
      type: "mock", status, delayMs: 0, body: escapeTemplate(body),
      headers: body && !isJson(media!.type) ? { "content-type": media!.type } : {},
    },
  };
}

/** The lowest 2xx response, then `default`, then whatever is listed first. */
function successResponse(doc: Obj, responses: unknown): { status: number; response: unknown } {
  const all = isObj(responses) ? responses : {};
  const codes = Object.keys(all);
  const code = codes.filter((c) => /^2(\d\d|XX)$/i.test(c)).sort()[0] ?? (codes.includes("default") ? "default" : codes[0]);
  if (code === undefined) return { status: 200, response: undefined };
  const status = Number(code.replace(/XX$/i, "00"));
  return { status: status >= 200 && status <= 599 ? status : 200, response: resolve(doc, all[code]) };
}

/** `/users/{id}/files/{name}.json` becomes `/users/:id/files/:name`: a parameter takes its whole segment. */
function toPattern(path: string): string {
  return path.split("/").map((s) => {
    const param = /\{([^}]+)\}/.exec(s);
    return param ? `:${param[1]}` : s;
  }).join("/");
}

/** The first matching rule wins, so `/users/me` has to come before `/users/:id`. */
function bySpecificity(a: string, b: string): number {
  const x = a.split("/"), y = b.split("/");
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const diff = Number(x[i]!.startsWith(":")) - Number(y[i]!.startsWith(":"));
    if (diff !== 0) return diff;
  }
  return 0;
}

const isText = (v: unknown, prefix: string) => typeof v === "string" && v.startsWith(prefix);
const isJson = (type: string) => /[/+]json\b/i.test(type);
