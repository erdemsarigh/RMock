import { expect, test } from "vitest";
import { decodeReply, decodeRequest, encodeFrame, newToken, tokenEndpoint } from "../src/index.ts";

const every = Uint8Array.from({ length: 256 }, (_, i) => i);
const text = (s: string) => new TextEncoder().encode(s);
/** A frame with any header, including ones the types forbid. */
const raw = (header: unknown) => encodeFrame(header as never);

test("a request keeps its header and every byte of its body", () => {
  const header = { id: "1", method: "POST", path: "/a?b=ç", headers: [["x-a", "1"]] as [string, string][] };
  const got = decodeRequest(encodeFrame(header, every))!;
  expect(got.header).toEqual(header);
  expect([...got.body]).toEqual([...every]);
});

test("frames are read from the middle of a larger buffer, as Node hands them over", () => {
  const frame = encodeFrame({ id: "1", status: 200, headers: [] }, every);
  const pool = new Uint8Array(frame.length + 20);
  pool.set(frame, 10);
  expect([...decodeReply(pool.subarray(10, 10 + frame.length))!.body]).toEqual([...every]);
});

test("an error reply has no status", () => {
  expect(decodeReply(encodeFrame({ id: "1", error: "refused" }))!.header).toEqual({ id: "1", error: "refused" });
});

test("broken frames are refused", () => {
  for (const bad of [new Uint8Array(), text("abc"), Uint8Array.of(0, 0, 0, 200, 1), Uint8Array.of(0, 0, 0, 1, 1)]) {
    expect(decodeReply(bad)).toBeNull();
    expect(decodeRequest(bad)).toBeNull();
  }
  for (const status of [101, 600, "200", 200.5]) expect(decodeReply(raw({ id: "1", status, headers: [] }))).toBeNull();
  expect(decodeReply(raw({ id: "1", status: 200, headers: [["a"]] }))).toBeNull();
  expect(decodeReply(raw(null))).toBeNull();
  expect(decodeRequest(raw({ id: "1", method: "GET", path: "http://other/", headers: [] }))).toBeNull();
});

test("a token names its endpoint", () => {
  const token = newToken("my-api-2");
  expect(tokenEndpoint(token)).toBe("my-api-2");
  expect(newToken("my-api-2")).not.toBe(token);
  for (const bad of ["", "mock_my-api_short", `${token}x`, token.replace("mock_", "")]) expect(tokenEndpoint(bad)).toBeNull();
});
