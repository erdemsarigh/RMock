/**
 * Resolves where a proxied request goes, or explains why it may not go there.
 * Only public HTTPS host names are allowed: no IP literals, ports or internal names.
 */
export function upstreamUrl(
  base: string,
  path: string,
  search: string,
  blockedHosts: string[],
): { url: URL } | { error: string } {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return { error: "invalid upstream URL" };
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:") return { error: "upstream must use https" };
  if (url.port) return { error: "upstream must use the default port" };
  if (url.username || url.password) return { error: "upstream URL must not hold credentials" };
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || !host.includes(".")) {
    return { error: "upstream must be a public host name" };
  }
  if (/\.(localhost|local|internal|lan|home|corp|arpa|test|invalid)$/.test(host)) {
    return { error: "upstream must be a public host name" };
  }
  if (blockedHosts.some((b) => b && (host === b || host.endsWith(`.${b}`)))) {
    return { error: "upstream points back to a mock address" };
  }
  url.pathname = url.pathname.replace(/\/$/, "") + path;
  url.search = search;
  url.hash = "";
  return { url };
}
