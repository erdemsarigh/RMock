import type { LogEntry } from "./api.ts";

const pairs = (value: Record<string, string>) => Object.entries(value).map(([name, value]) => ({ name, value }));

/** The query as sent, or rebuilt for entries recorded before it was kept. */
export function searchOf(e: LogEntry): string {
  const rebuilt = new URLSearchParams(e.query).toString();
  return e.search ?? (rebuilt && `?${rebuilt}`);
}

const NOTE = {
  cut: "Only the first 64,000 bytes were recorded.",
  binary: "The body is not text and was not recorded.",
};

/** HAR 1.2, readable by browser developer tools. `url` is the endpoint's public address. */
export function toHar(entries: LogEntry[], url: string) {
  return {
    log: {
      version: "1.2",
      creator: { name: "RMock", version: "1" },
      entries: entries.map((e) => {
        const search = searchOf(e);
        const size = (text: string) => new TextEncoder().encode(text).byteLength;
        const upstream = e.upstreamMs ?? 0;
        return {
          startedDateTime: new Date(e.at).toISOString(),
          time: e.durationMs,
          request: {
            method: e.method,
            url: url + e.path + search,
            httpVersion: e.httpVersion ?? "HTTP/1.1",
            cookies: [],
            headers: pairs(e.headers),
            queryString: [...new URLSearchParams(search)].map(([name, value]) => ({ name, value })),
            ...(e.body || e.bodyState
              ? { postData: { mimeType: e.headers["content-type"] ?? "", text: e.body, ...(e.bodyState && { comment: NOTE[e.bodyState] }) } }
              : {}),
            headersSize: -1,
            bodySize: e.bodySize ?? (e.bodyState ? -1 : size(e.body)),
          },
          response: {
            status: e.status,
            statusText: "",
            httpVersion: e.httpVersion ?? "HTTP/1.1",
            cookies: [],
            headers: pairs(e.responseHeaders ?? {}),
            content: {
              size: e.responseSize ?? size(e.responseBody),
              mimeType: e.responseType ?? "",
              text: e.responseBody,
              ...(e.responseBodyState && { comment: NOTE[e.responseBodyState] }),
            },
            redirectURL: e.responseHeaders?.location ?? "",
            headersSize: -1,
            bodySize: e.responseSize ?? size(e.responseBody),
          },
          cache: {},
          timings: { send: 0, wait: upstream || e.durationMs, receive: upstream ? Math.max(0, e.durationMs - upstream) : 0 },
        };
      }),
    },
  };
}
