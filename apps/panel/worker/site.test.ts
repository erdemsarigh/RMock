import { expect, test } from "vitest";
import { site } from "./site.ts";

const assets = { fetch: async (url: URL) => new Response(url.pathname) } as unknown as Fetcher;
const visit = async (address: string) => {
  const res = await site(new URL(address), assets);
  return res && [res.status, res.headers.get("location") ?? (await res.text())];
};

test("the landing host serves only the landing page", async () => {
  expect(await visit("https://www.intercede.tech/")).toEqual([200, "/landing"]);
  expect(await visit("https://www.intercede.tech/assets/a.js")).toEqual([200, "/assets/a.js"]);
  expect(await visit("https://www.intercede.tech/api/me")).toEqual([404, "/landing"]);
  expect(await visit("https://www.intercede.tech/index.html")).toEqual([404, "/landing"]);
});

test("the bare domain redirects, and other hosts get the panel", async () => {
  expect(await visit("https://intercede.tech/?a=1")).toEqual([301, "https://www.intercede.tech/?a=1"]);
  expect(await visit("https://app.intercede.tech/")).toBeNull();
});
