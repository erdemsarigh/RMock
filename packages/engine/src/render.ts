import { Liquid } from "liquidjs";
import { parseJson } from "./match.ts";
import type { RequestInfo, StateOp } from "./schema.ts";

export type State = Record<string, string | number>;

// Liquid is interpreted, so user templates never become code. The limits stop a
// template from looping or allocating without bound.
const liquid = new Liquid({
  ownPropertyOnly: true,
  parseLimit: 300_000,
  renderLimit: 200,
  memoryLimit: 2_000_000,
  // No file access: {% include %}, {% render %} and {% layout %} find nothing.
  templates: {},
});

const pick = (items: string[]) => items[Math.floor(Math.random() * items.length)]!;
const FIRST = ["Ada", "Deniz", "Ekin", "Mert", "Zeynep", "Can", "Elif", "Kerem"];
const LAST = ["Yılmaz", "Kaya", "Demir", "Çelik", "Şahin", "Aydın", "Arslan"];
const CITY = ["İstanbul", "Ankara", "İzmir", "Bursa", "Antalya", "Trabzon"];

/** `{{ 'name' | fake }}`, `{{ 'int' | fake: 1, 100 }}` */
liquid.registerFilter("fake", (kind: unknown, a?: unknown, b?: unknown) => {
  const lo = Number(a ?? 0), hi = Number(b ?? 1000);
  switch (kind) {
    case "uuid": return crypto.randomUUID();
    case "name": return `${pick(FIRST)} ${pick(LAST)}`;
    case "city": return pick(CITY);
    case "email": return `user${Math.floor(Math.random() * 1e6)}@example.com`;
    case "int": return Math.floor(lo + Math.random() * (hi - lo + 1));
    case "bool": return Math.random() < 0.5;
    case "now": return new Date().toISOString();
    default: throw new Error(`unknown fake type: ${String(kind)}`);
  }
});

export async function renderTemplate(
  template: string,
  req: RequestInfo,
  params: Record<string, string>,
  state: State,
): Promise<string> {
  if (!template.includes("{{") && !template.includes("{%")) return template;
  return liquid.parseAndRender(template, {
    request: { ...req, json: parseJson(req.body), params },
    state,
  });
}

/** Returns the keys a rule changes, with their new values. */
export function applyStateOps(state: State, ops: StateOp[]): State {
  const changed: State = {};
  for (const { key, op, value } of ops) {
    const current = Object.hasOwn(changed, key) ? changed[key] : Object.hasOwn(state, key) ? state[key] : 0;
    if (op === "set") changed[key] = value;
    else if (op === "reset") changed[key] = 0;
    else changed[key] = (Number(current) || 0) + (Number(value) || 0);
  }
  return changed;
}
