import { expect, it } from "vitest";
import type { LogEntry } from "./api.ts";
import { toHar } from "./har.ts";

const entry: LogEntry = {
  id: 1, at: 0, method: "POST", path: "/pay", query: { id: "2" }, headers: { "content-type": "application/json" }, body: "ş",
  outcome: "proxy", ruleId: null, status: 302, responseBody: "", durationMs: 50,
};

it("keeps repeated query names, redirects and timings", () => {
  const { log } = toHar([{ ...entry, search: "?id=1&id=2", responseHeaders: { location: "https://a.example/" }, upstreamMs: 30 }], "https://m.example/m/x");
  const [e] = log.entries;
  expect(e!.request.url).toBe("https://m.example/m/x/pay?id=1&id=2");
  expect(e!.request.queryString).toEqual([{ name: "id", value: "1" }, { name: "id", value: "2" }]);
  expect(e!.response.redirectURL).toBe("https://a.example/");
  expect(e!.timings).toEqual({ send: 0, wait: 30, receive: 20 });
});

it("reads entries recorded before the newer fields existed", () => {
  const [e] = toHar([entry], "https://m.example/m/x").log.entries;
  expect(e!.request.url).toBe("https://m.example/m/x/pay?id=2");
  expect(e!.request.bodySize).toBe(2);
  expect(e!.response.headers).toEqual([]);
});

it("says when a body was not recorded", () => {
  const [e] = toHar([{ ...entry, body: "", bodySize: 9, bodyState: "binary" }], "https://m.example/m/x").log.entries;
  expect(e!.request.postData!.comment).toMatch(/not text/);
  expect(e!.request.bodySize).toBe(9);
});
