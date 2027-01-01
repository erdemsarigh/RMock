import { configSchema, matchRules, renderTemplate, type RequestInfo, type Rule } from "@bee/engine";
import { describe, expect, it } from "vitest";
import { rulesFromOpenApi } from "../src/index.ts";

const doc = (paths: object, components: object = {}) =>
  JSON.stringify({ openapi: "3.1.0", info: { title: "t", version: "1" }, paths, components });
const get = (schema: object, extra: object = {}) =>
  ({ get: { responses: { 200: { description: "", content: { "application/json": { schema, ...extra } } } } } });
const body = (r: Rule) => (r.action.type === "mock" ? JSON.parse(r.action.body) : null);
const request = (path: string): RequestInfo => ({ method: "GET", path, query: {}, headers: {}, body: "" });

describe("rulesFromOpenApi", () => {
  it("reads YAML with refs and gives rules the engine accepts", () => {
    const rules = rulesFromOpenApi(`
openapi: 3.0.3
paths:
  /pets/{petId}:
    get:
      summary: Bir hayvan
      responses:
        '404': { description: yok }
        '200':
          description: ok
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Pet' }
    delete:
      responses: { '204': { description: silindi } }
  /pets:
    post:
      responses:
        '201':
          description: ok
          content: { application/json: { example: { id: 7 } } }
components:
  schemas:
    Pet:
      type: object
      properties:
        id: { type: integer }
        name: { type: string, example: Boncuk }
        tags: { type: array, items: { type: string } }
        born: { type: string, format: date }
`);
    expect(configSchema.safeParse({ rules }).success).toBe(true);
    const seen = Object.fromEntries(rules.map((r) => [`${r.match.method} ${r.match.path}`, r]));
    expect(Object.keys(seen).sort()).toEqual(["DELETE /pets/:petId", "GET /pets/:petId", "POST /pets"]);
    expect(seen["GET /pets/:petId"]!.name).toBe("Bir hayvan");
    expect(body(seen["GET /pets/:petId"]!)).toEqual({ id: 1, name: "Boncuk", tags: ["metin"], born: "2026-01-15" });
    expect(seen["DELETE /pets/:petId"]!.action).toMatchObject({ status: 204, body: "" });
    expect(seen["POST /pets"]!.action).toMatchObject({ status: 201 });
  });

  it("puts fixed paths before parameters", () => {
    const rules = rulesFromOpenApi(doc({ "/users/{id}": get({ type: "object" }), "/users/me": get({ type: "object" }) }));
    expect(matchRules(rules, request("/users/me"))!.rule.match.path).toBe("/users/me");
    expect(matchRules(rules, request("/users/5"))!.params).toEqual({ id: "5" });
  });

  it("stops on schemas that contain themselves", () => {
    const node = { type: "object", properties: { next: { $ref: "#/components/schemas/Node" }, kids: { type: "array", items: { $ref: "#/components/schemas/Node" } } } };
    const [r] = rulesFromOpenApi(doc({ "/n": get({ $ref: "#/components/schemas/Node" }) }, { schemas: { Node: node } }));
    expect(body(r!)).toHaveProperty("next.next");
    const loop = { A: { $ref: "#/components/schemas/B" }, B: { $ref: "#/components/schemas/A" } };
    expect(body(rulesFromOpenApi(doc({ "/n": get({ $ref: "#/components/schemas/A" }) }, { schemas: loop }))[0]!)).toBeNull();
  });

  it.each([
    [{ allOf: [{ type: "object", properties: { a: { type: "boolean" } } }, { type: "object", properties: { b: { const: 2 } } }] }, { a: true, b: 2 }],
    [{ anyOf: [{ type: "null" }, { type: "string", enum: ["x", "y"] }] }, "x"],
    [{ type: ["null", "integer"], minimum: 10 }, 10],
    [{ type: "string", maxLength: 2 }, "me"],
    [{ type: "object", properties: { password: { type: "string", writeOnly: true }, id: { type: "number", maximum: 0 } } }, { id: 0 }],
    [{ $ref: "other.yaml#/X" }, null],
  ])("samples %j", (schema, expected) => {
    expect(body(rulesFromOpenApi(doc({ "/x": get(schema) }))[0]!)).toEqual(expected);
  });

  it("keeps template marks in examples as plain text", async () => {
    const example = { text: "Merhaba {{ ad }} {% if x %} {{{raw}}}" };
    const [r] = rulesFromOpenApi(doc({ "/x": get({}, { example }) }));
    const out = await renderTemplate(r!.action.type === "mock" ? r!.action.body : "", request("/x"), {}, {});
    expect(JSON.parse(out)).toEqual(example);
  });

  it("reads Swagger 2 and named examples", () => {
    const [swagger] = rulesFromOpenApi(JSON.stringify({
      swagger: "2.0", paths: { "/a": { get: { responses: { 200: { schema: { $ref: "#/definitions/A" } } } } } },
      definitions: { A: { type: "object", properties: { ok: { type: "boolean" } } } },
    }));
    expect(body(swagger!)).toEqual({ ok: true });
    const [named] = rulesFromOpenApi(doc({ "/a": get({}, { examples: { one: { value: [1] } } }) }));
    expect(body(named!)).toEqual([1]);
  });

  it("sends other content types as they are", () => {
    const [r] = rulesFromOpenApi(doc({ "/x": { get: { responses: { default: { content: { "text/csv": { example: "a,b" } } } } } } }));
    expect(r!.action).toMatchObject({ status: 200, body: "a,b", headers: { "content-type": "text/csv" } });
  });

  it.each([["{", /could not be read/], ["hello", /is not an OpenAPI/], [doc({}), /no operations/], ['{"openapi":"3.0.0"}', /no operations/]])("explains bad input %#", (text, message) => {
    expect(() => rulesFromOpenApi(text)).toThrow(message);
  });
});
