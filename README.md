# RMock

Create mock API addresses without writing code and watch incoming requests live. The code name is Beehive: the Workers
and the `workers.dev` addresses use it.

## Structure

| Folder | Contents |
| --- | --- |
| `packages/engine` | Rule schema, matching, Liquid templates, proxy target checks |
| `packages/openapi` | Builds rules from OpenAPI 3 and Swagger 2 documents, runs in the browser |
| `packages/tunnel` | Message and token formats shared by both ends of the tunnel |
| `apps/cli` | Local tunnel tool; the dashboard serves it as a single file at `/rmock-tunnel.mjs` |
| `apps/mock` | The `beehive-mock` Worker, one Durable Object per endpoint and one per user for counting traffic |
| `apps/panel` | The `beehive-panel` Worker: React interface, sign-in, management API and landing page |
| `apps/panel/migrations` | Neon tables, applied by hand and in order |

Mock traffic and the dashboard run on separate addresses, so mock content cannot reach the dashboard's data.

## Running locally

```sh
npm install
cp apps/panel/.dev.vars.example apps/panel/.dev.vars
npm run dev:neon    # local stand-in for Neon; the sign-in code is always 123456
npm run dev:mock    # http://localhost:8788, in a separate terminal
npm run dev:panel   # http://localhost:8787, in a separate terminal
npm run e2e
```

`npm test` runs the tests for the rule engine, OpenAPI import, tunnel messages and HAR files. `npm run typecheck` checks types.

## Sign-in and permissions

Users sign in with Google, GitHub or a code sent by email. Neon's managed auth service stores users and sessions.
Sign-up is open to everyone. Each endpoint belongs to a single user;
the dashboard Worker checks ownership, and the Durable Object trusts its caller.

The Client ID and Client Secret for Google and GitHub are kept in Neon under Settings > Auth, not in this repository or
the Worker. The callback addresses to register with the providers are `<NEON_AUTH_URL>/callback/google` and
`<NEON_AUTH_URL>/callback/github`. Accounts with an unverified email address cannot sign in.

## Deployment

Every push to `main` deploys both Workers through Cloudflare Workers Builds.

- **Dashboard:** https://app.rmock.app. The domain is attached to the `beehive-panel` Worker in the Cloudflare dashboard
  (Workers, Domains) and is not part of the deployment settings. If the address changes, also add it to Neon Auth's trusted domains.
- **Landing page:** https://www.rmock.app (`apps/panel/landing.html`). The same `beehive-panel` Worker serves only this page on that
  domain; the dashboard and API are not available there. `rmock.app` redirects to it (`apps/panel/worker/site.ts`). Locally it is at
  http://localhost:8787/landing. Keep the limits on the page in line with the table below.
- **Email:** Cloudflare Email Routing forwards mail sent to `rmock.app` addresses (Email, Email Routing). The public contact address is `info@rmock.app`.
- **Mock addresses:** `https://mock.rmock.app/m/<name>/`, attached to the `beehive-mock` Worker in the same way. They must not share
  an address with the dashboard, otherwise a mock response could change the dashboard's session cookie.

The old `mock.8ap.io`, `mocksrv.8ap.io` and `workers.dev` addresses still work. Other records under `8ap.io` belong to other apps.

`beehive-panel` expects these secrets:

| Name | Contents |
| --- | --- |
| `SESSION_SECRET` | Signs the session cookie; random and long |
| `DATABASE_URL` | Neon connection for a role that can only access the tables in `migrations` |

To use `name.example.com` addresses on your own domain, set `MOCK_DOMAIN` in `apps/mock/wrangler.jsonc` and add a wildcard
route. While it is empty, addresses take the form `/m/<name>/`.

## Local tunnel

Forwards requests that match no rule to a service on the developer's computer. Turn it on from the endpoint's page in the dashboard:

```sh
curl -O https://app.rmock.app/rmock-tunnel.mjs
node rmock-tunnel.mjs --port 3000 --token <token>
```

Add `--server http://localhost:8787` when testing locally. The token can also come from the `RMOCK_TUNNEL_TOKEN` variable.

- Order: rule, connected tunnel, fallback address. If the tunnel is on but not connected and there is no fallback address, the response is `502`.
- The token contains the endpoint name, and the Durable Object stores only its hash. Renewing it cuts off the old token and any open tunnel.
- The CLI connects to the dashboard address and sends requests only to the host and port given in the command. Each endpoint has one tunnel; a new connection replaces the previous one.
- Responses follow the same rules as other mock responses: HTML becomes plain text and cookies are removed. SSE and WebSocket are not supported.

## HTTP debugging

- **Watching a real API:** The card at the top of the dashboard forwards requests that match no rule to the real API. Any added delay
  comes on top of the API's own response time. Forwarding rules can also have their own delay.
- **Recording:** Response headers are stored as the real API sent them. Changes made to the response for security
  (a removed cookie, HTML turned into plain text) are noted separately. Authorization and cookie headers are masked, bodies are not.
- **Search and HAR:** Filtering runs inside the Durable Object. The browser builds the HAR file, with up to 1,000 requests per file.
- **Cleanup:** The object's daily alarm deletes expired records, so a record may be deleted up to one day late.
- **Echo:** `https://mock.rmock.app/echo` returns the incoming request as JSON. It needs no sign-in and records nothing.

## Templates

Response bodies are rendered with Liquid:

- `{{ request.params.id }}`, `{{ request.query.q }}`, `{{ request.json.user.name }}`
- `{{ state.hits }}`: counters and values changed by the rule's `state` operations
- `{{ 'name' | fake }}`: `uuid`, `name`, `city`, `email`, `int`, `bool`, `now`

## Limits

| Limit | Value | Location |
| --- | --- | --- |
| Requests per endpoint per day (UTC) | 10,000 | `DAILY_REQUESTS`, `apps/mock/wrangler.jsonc` |
| Traffic per user per day (UTC) | 500 MB | `DAILY_TRAFFIC`, `apps/mock/wrangler.jsonc` |
| Requests per endpoint per minute | 3,000 | `apps/mock/src/endpoint.ts` |
| Endpoints per user | 20 | `apps/panel/worker/index.ts` |
| Rules per endpoint | 500 | `packages/engine/src/plain.ts` |
| Request history | 15 days or the last 5,000 requests | `apps/mock/src/endpoint.ts` |
| Recorded size per body | first 64,000 bytes | `apps/mock/src/index.ts` |
| Real API response time and size | 30 seconds, 5 MB | `apps/mock/src/index.ts` |
| Echo requests per IP per minute | 60 | `ECHO_LIMIT`, `apps/mock/wrangler.jsonc` |
| Concurrent tunnel requests | 8 | `apps/mock/src/endpoint.ts` |
| Tunnel response time and size | 30 seconds, 5 MB | `packages/tunnel/src/index.ts` |

Whichever daily limit fills first stops the requests. Traffic is the request and the response as the caller
sees them, headers included, added up over all of a user's endpoints. A forwarded or tunneled request counts once, and the
dashboard's own traffic does not count. Endpoints report after they answer, so a total can pass the limit slightly before they stop.

## Not available yet

Teams, billing, API keys, abuse report form.

## License

[MIT](LICENSE)
