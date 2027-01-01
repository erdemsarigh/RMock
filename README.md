<h1 align="center">RMock</h1>

<p align="center">
  <b>A mock API on a real HTTPS address, with every request visible live.</b><br />
  Open source, built on Cloudflare Workers and Durable Objects.
</p>

<p align="center">
  <a href="https://github.com/erdemsarigh/RMock/actions/workflows/ci.yml"><img src="https://github.com/erdemsarigh/RMock/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
  <a href="https://github.com/erdemsarigh/RMock/stargazers"><img src="https://img.shields.io/github/stars/erdemsarigh/RMock" alt="GitHub stars" /></a>
</p>

<p align="center">
  <a href="https://www.rmock.app">Try it in your browser</a> ·
  <a href="https://app.rmock.app">Hosted version</a> ·
  <a href="docs/self-hosting.md">Self-hosting</a> ·
  <a href="docs/development.md">Development</a>
</p>

![Requests arriving live in the RMock dashboard, next to the rules that answer them](docs/images/demo.gif)

RMock is for the days when the API you need is not ready, fails in ways you cannot reproduce, or has to call *you*.
Give your app an RMock address, decide what each request gets back, and watch the traffic as it happens.

## Try it without an account

Get your own request back as JSON. Nothing is recorded:

```sh
curl "https://mock.rmock.app/echo/hello?from=readme"
```

The [landing page](https://www.rmock.app) also runs the real rule engine in your browser, so you can edit a rule and send requests to it.

## What you can do

**Mock an API**
- Match on method, path, query, headers or a field in the JSON body
- Build responses from the request with [Liquid](https://liquidjs.com) templates and random data
- Keep state between requests, so a payment is `pending` first and `completed` later
- Return any status from 200 to 599, and delay it by up to 30 seconds
- Import OpenAPI 3 or Swagger 2 and get a rule for every operation

**Debug a real API**
- Put RMock in front of it and see each request and response live
- Turn a recorded response into a rule, or make that request fail with a 401, 429, 500, 503 or slow 504
- Search the history, copy requests as cURL, export them as HAR

**Receive webhooks on your computer**
- A tunnel sends requests that match no rule to a service on your machine
- It is one file with nothing to install besides Node.js 22

## Quick start

1. Sign in at [app.rmock.app](https://app.rmock.app) with Google, GitHub or an email code, and name an endpoint, for example `my-shop`.
2. Choose **Edit as JSON**, paste this and choose **Publish**:

   ```json
   {
     "rules": [
       {
         "id": "order",
         "match": { "method": "GET", "path": "/orders/:id" },
         "action": { "type": "mock", "body": "{ \"id\": \"{{ request.params.id }}\", \"customer\": \"{{ 'name' | fake }}\" }" }
       },
       {
         "id": "declined",
         "match": { "method": "POST", "path": "/payments", "body": [{ "key": "amount", "op": "equals", "value": "13" }] },
         "action": { "type": "mock", "status": 402, "delayMs": 500, "body": "{ \"error\": \"card_declined\" }" }
       }
     ]
   }
   ```

3. Call it, with your endpoint's name in the address:

   ```sh
   curl https://mock.rmock.app/m/my-shop/orders/42
   curl -d '{"amount":13}' https://mock.rmock.app/m/my-shop/payments
   ```

To receive webhooks on your computer, turn on the tunnel on the endpoint's page and run the two commands it shows.

## How it works

Each endpoint is one [Durable Object](https://developers.cloudflare.com/durable-objects/) that holds its rules, state and request
history in its own SQLite database. Requests to an endpoint go through that one object, so counters do not lose updates and the
dashboard gets each request over a WebSocket. Mock traffic and the dashboard use separate addresses, which keeps mock content away
from the dashboard's session. More in [docs/development.md](docs/development.md).

## Limits

These apply to the hosted version, which is free to use. In your own copy you can change them.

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

## Run it locally

Needs Node.js 22. No Cloudflare or Neon account is required:

```sh
git clone https://github.com/erdemsarigh/RMock.git && cd RMock
npm install
cp apps/panel/.dev.vars.example apps/panel/.dev.vars
npm run dev:neon    # local stand-in for the database and sign-in
npm run dev:mock    # in a second terminal
npm run dev:panel   # in a third terminal, then open http://localhost:8787
```

Sign in with any email address; the code is always `123456`.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to run the checks.
Teams, API keys and a form for reporting abuse do not exist yet.

If RMock saves you some time, a star helps other developers find it.

## License

[MIT](LICENSE)
