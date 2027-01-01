# Self-hosting

RMock runs as two Cloudflare Workers and uses [Neon](https://neon.com) for Postgres and sign-in. You need an account with both.

1. **Neon.** Create a project and turn on its managed auth. Run the files in `apps/panel/migrations` in order. Create a database
   role for the app that can only reach those tables, and copy its connection string and the auth address.
2. **Settings.** Choose where the two Workers will live. They must be on separate hosts.
   - `apps/mock/wrangler.jsonc`: set `MOCK_HOSTS` to the mock Worker's host names, so rules cannot forward back to it. The daily limits are here too.
   - `apps/panel/wrangler.jsonc`: set `MOCK_URL` to `https://<mock host>/m/{name}` and `NEON_AUTH_URL` to your auth address.
   - Use your own names if `beehive-mock` and `beehive-panel` are taken in your account. `script_name` in the dashboard's settings must match the mock Worker's name.
3. **Secrets.** `SESSION_SECRET` is a long random value and `DATABASE_URL` is the connection string from step 1.

   ```sh
   npx wrangler login
   npx wrangler secret put SESSION_SECRET -c apps/panel/wrangler.jsonc
   npx wrangler secret put DATABASE_URL -c apps/panel/wrangler.jsonc
   ```
4. **Deploy.**

   ```sh
   npm install
   npm run deploy
   ```
5. **Sign-in.** Add the dashboard's address to the trusted domains in Neon Auth. Email codes work after that. For Google and GitHub,
   enter your own OAuth apps in Neon; the callback addresses are in [development.md](development.md#sign-in-and-permissions).

Anyone who can open your dashboard can sign up. Put it behind your own access control if that is not what you want.

If a step does not match what you see, please [open an issue](https://github.com/erdemsarigh/RMock/issues).
