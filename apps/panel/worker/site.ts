/** The public landing page, served by the same Worker on its own host names. */
const SITE = "www.intercede.tech";
const APEX = "intercede.tech";

/** Returns null when the request is for the panel. */
export async function site(url: URL, assets: Fetcher): Promise<Response | null> {
  if (url.hostname === APEX) return Response.redirect(`https://${SITE}${url.pathname}${url.search}`, 301);
  if (url.hostname !== SITE) return null;
  if (url.pathname.startsWith("/assets/") || url.pathname === "/og.png") return assets.fetch(url);
  // The panel and its API stay off this host. Unknown paths show the page with a 404.
  const page = await assets.fetch(new URL("/landing", url));
  return url.pathname === "/" ? page : new Response(page.body, { status: 404, headers: page.headers });
}
