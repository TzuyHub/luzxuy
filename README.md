# LUZxUZUY AI Account System

## Files
- `index.html`: frontend
- `worker.js`: account + chat gateway
- `schema.sql`: D1 schema
- `wrangler.toml`: Wrangler configuration template

## Deploy
1. Create a Cloudflare D1 database named `luzxuzuy-db`.
2. Run `schema.sql` against the database:
   `npx wrangler d1 execute luzxuzuy-db --remote --file=./schema.sql`
3. Put the actual database ID in `wrangler.toml`.
4. Deploy the Worker:
   `npx wrangler deploy`
5. In Cloudflare Worker settings, verify:
   - D1 binding name: `DB`
   - `AI_WORKER_URL`: `https://luau-agent.duy889652.workers.dev/`
   - `FRONTEND_ORIGIN`: `https://tzuyhub.github.io`
6. Copy the deployed gateway URL and replace `YOUR-ACCOUNT-GATEWAY` in `index.html`.
7. Upload `index.html` to the GitHub Pages repository root.

## Important
- This gateway expects the AI Worker to accept POST JSON and return JSON.
- It recognizes response fields: `answer`, `response`, `output`, `text`, `result`, `content`, or OpenAI-style `choices[0].message.content`.
- Source fields recognized: `sources`, `references`, `citations`, `search_results`.
- Sessions are opaque bearer tokens. The browser stores the session token in localStorage because GitHub Pages and workers.dev are cross-site; this is less resistant to XSS than a same-origin HttpOnly cookie. Use a custom domain with same-site deployment and HttpOnly cookie sessions for stronger browser-side token protection.
- Configure Cloudflare rate limiting / Turnstile before exposing public registration at scale. This starter does not implement email verification, password reset, MFA, or per-IP login throttling.
- The worker checks ownership on every conversation operation. Do not expose D1 credentials to the frontend.
