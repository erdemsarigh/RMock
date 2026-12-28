export type Obj = Record<string, unknown>;

const MAX_DEPTH = 8;
/** Values created for one response. Schemas that fan out widely stop growing here. */
const MAX_VALUES = 2000;

const FORMATS: Record<string, string> = {
  "date-time": "2026-01-15T09:30:00Z", date: "2026-01-15", time: "09:30:00Z", email: "user@example.com",
  uuid: "3fa85f64-5717-4562-b3fc-2c963f66afa6", uri: "https://example.com", url: "https://example.com",
  hostname: "example.com", ipv4: "192.0.2.1", ipv6: "2001:db8::1", byte: "bW9jaw==",
};

/** Follows local `$ref` pointers. Other files are not loaded, so those give undefined. */
export function resolve(doc: Obj, value: unknown): unknown {
  for (let hops = 0; hops < 20; hops++) {
    if (!isObj(value) || typeof value.$ref !== "string") return value;
    if (!value.$ref.startsWith("#/")) return undefined;
    let cur: unknown = doc;
    for (const part of value.$ref.slice(2).split("/")) {
      const key = decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~");
      cur = typeof cur === "object" && cur !== null && Object.hasOwn(cur, key) ? (cur as Obj)[key] : undefined;
    }
    value = cur;
  }
  return undefined;
}

export type Media = { type: string; schema: unknown; example: unknown; examples: unknown };

/** The JSON body if the response has one, otherwise the first body listed. */
export function pickMedia(doc: Obj, response: unknown): Media | null {
  if (!isObj(response)) return null;
  if (isObj(response.content)) {
    const types = Object.keys(response.content);
    const type = types.find((t) => /[/+]json\b/i.test(t)) ?? types[0];
    if (!type) return null;
    const media = resolve(doc, response.content[type]);
    const { schema, example, examples } = isObj(media) ? media : {};
    return { type: type.includes("*") ? "application/json" : type, schema, example, examples };
  }
  // Swagger 2 puts the schema on the response and maps examples by media type.
  if (response.schema === undefined && !isObj(response.examples)) return null;
  const examples = isObj(response.examples) ? response.examples : {};
  return { type: "application/json", schema: response.schema, example: examples["application/json"], examples: undefined };
}

export function mediaExample(doc: Obj, media: Media): unknown {
  if (media.example !== undefined) return media.example;
  if (isObj(media.examples)) {
    for (const entry of Object.values(media.examples)) {
      const example = resolve(doc, entry);
      if (isObj(example) && example.value !== undefined) return example.value;
    }
  }
  const budget = { left: MAX_VALUES };
  return media.schema === undefined ? undefined : sample(doc, media.schema, 0, budget);
}

function sample(doc: Obj, input: unknown, depth: number, budget: { left: number }): unknown {
  const schema = resolve(doc, input);
  if (!isObj(schema) || depth > MAX_DEPTH || --budget.left < 0) return null;

  if (schema.example !== undefined) return schema.example;
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0];

  if (Array.isArray(schema.allOf)) {
    const { allOf, ...rest } = schema;
    const parts = [...allOf, ...(rest.properties ? [rest] : [])].map((s) => sample(doc, s, depth + 1, budget));
    const objects = parts.filter(isObj);
    return objects.length > 0 ? Object.assign({}, ...objects) : (parts[0] ?? null);
  }
  const variants = [schema.oneOf, schema.anyOf].find((v) => Array.isArray(v) && v.length > 0) as unknown[] | undefined;
  if (variants) {
    const real = variants.find((v) => !(isObj(v) && v.type === "null")) ?? variants[0];
    return sample(doc, real, depth + 1, budget);
  }

  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
  if (type === "object" || isObj(schema.properties)) {
    const out: Obj = {};
    for (const [key, value] of Object.entries(isObj(schema.properties) ? schema.properties : {})) {
      const property = resolve(doc, value);
      if (isObj(property) && property.writeOnly === true) continue;
      // defineProperty, because assigning a key named __proto__ would be lost.
      Object.defineProperty(out, key, { value: sample(doc, property, depth + 1, budget), enumerable: true });
    }
    return out;
  }
  if (type === "array" || schema.items !== undefined) {
    const item = depth < MAX_DEPTH ? sample(doc, schema.items, depth + 1, budget) : null;
    return item === null ? [] : [item];
  }
  if (type === "integer" || type === "number") return number(schema, type === "integer");
  if (type === "boolean") return true;
  if (type === "string") return text(schema);
  return null;
}

function number(schema: Obj, integer: boolean): number {
  const lowest = typeof schema.minimum === "number" ? schema.minimum
    : typeof schema.exclusiveMinimum === "number" ? schema.exclusiveMinimum + 1 : 1;
  const highest = typeof schema.maximum === "number" ? schema.maximum : Infinity;
  const value = Math.min(Math.max(lowest, 1), highest);
  return integer ? Math.ceil(value) : value;
}

function text(schema: Obj): string {
  const known = FORMATS[String(schema.format)];
  if (known) return known;
  const min = typeof schema.minLength === "number" ? Math.min(schema.minLength, 200) : 0;
  const max = typeof schema.maxLength === "number" ? schema.maxLength : Infinity;
  return "metin".padEnd(min, "x").slice(0, max);
}

export function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
