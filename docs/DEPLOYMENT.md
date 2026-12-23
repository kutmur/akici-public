# Deployment

Production runs as a single Heroku web dyno with Heroku Postgres, Cloudflare (DNS, proxy, R2 storage, Turnstile) and
Clerk for sign-in. Replace `<app>` with your Heroku app name and `app.example.com` with your domain. Never write secret
values into files; set them with `heroku config:set` or the dashboard. Every variable is described in
[CONFIGURATION.md](CONFIGURATION.md). Where a vendor dashboard path may have changed, verify it in the dashboard.

## Topology and build

The default and only supported topology is same-origin and single dyno: the client uses relative URLs, there is no
CORS, and CSRF compares `Origin` with the request host. Run one dyno: rate limits, the per-user quota lock and the SSE
cap live in process memory (the daily credits and spend cap are in the database and stay exact).

```bash
npm run build   # tsc --noEmit, vite build to dist/client, tsup to dist-server
npm start       # node --enable-source-maps --import ./dist-server/instrument.js dist-server/main.js
```

- `dist/client` is the web app; `dist-server` holds `main.js`, `migrate.js`,
  `backfill-private-artifacts.js`, `instrument.js` and copies of `drizzle/` and `drizzle-contract/`. `STATIC_DIR` (default `dist/client`) is
  served by the same Hono process.
- Heroku runs `npm run build` with devDependencies installed, then prunes them. Anything needed at runtime must be in
  `dependencies`; `vite-node` and `tsx` are dev dependencies and are not on the dyno, which is why the scripts below
  have built `:prod` variants.
- `VITE_REPO_URL` is read at build time (source link in the footer, an AGPL obligation). Set it before the first deploy;
  changing it needs a new build.
- `Procfile`: `web` runs the server, `release` runs `node dist-server/migrate.js`.
- Node version: `engines.node` is `22.x` (`.nvmrc`).

An optional separate-origin client is off by default and not deployed: build with `VITE_API_BASE_URL`, and set
`CORS_ALLOWED_ORIGINS`, `API_PUBLIC_ORIGIN` and `CLERK_AUTHORIZED_PARTIES` on the server. The R2 public bucket then
needs a CORS rule for the client origin (methods `GET`, `HEAD`; allowed header `range`; exposed headers
`content-length`, `content-range`, `accept-ranges`).

## 1. Create the app

```bash
heroku create <app> --region eu
```

The repository uses the SHA-256 git object format, which Heroku's git server does not accept, so `git push heroku` does
not work. Deploys go through the Platform API with the repo script (see "Deploy command").

## 2. Database

```bash
heroku addons:create heroku-postgresql:essential-0 -a <app>
```

This sets `DATABASE_URL`. TLS is handled in code (`DATABASE_SSL=auto`: TLS everywhere except localhost, certificate not
verified, the Heroku Postgres convention). `DATABASE_SSL=false` stops the server on Heroku.

Backups:

```bash
heroku pg:backups:schedule DATABASE_URL --at '04:00 Europe/Istanbul' -a <app>
heroku pg:backups -a <app>
```

## 3. Config vars

Set the non-secret ones first:

```bash
heroku config:set -a <app> \
  NODE_ENV=production \
  PUBLIC_BASE_URL=https://app.example.com \
  TRUST_PROXY=1 TRUST_PROXY_HOPS=2 CLOUDFLARE_ONLY=1 \
  STORAGE_DRIVER=r2 CDN_BASE_URL=https://cdn.example.com \
  CLERK_AUTHORIZED_PARTIES=https://app.example.com
```

Set secrets (`R2_*`, `CLERK_*`, `TURNSTILE_*`, `EVREN_API_KEY`, `GEMINI_API_KEY`, `AZURE_TTS_*`, `ORIGIN_SECRET`,
`SENTRY_*`) from the Heroku dashboard (Settings, Reveal Config Vars) so they do not land in shell history. Each change
creates a release, re-runs the release phase and restarts dynos.

If a required variable is missing, the server does not start and `assertProductionConfig` (`src/server/startup.ts`)
lists them in one message; read it with `heroku logs --tail -a <app>`. Checked: `PUBLIC_BASE_URL` (https), Clerk keys
and authorized parties, Turnstile keys, `DATABASE_URL`, `STORAGE_DRIVER=r2` with the `R2_*` and `CDN_BASE_URL` values,
`TRUST_PROXY=1`, `TRUST_PROXY_HOPS`, `CLOUDFLARE_ONLY=1` when hops are 2 or more, and `ORIGIN_SECRET` (at least 16
characters). `EVREN_API_KEY` is checked when the configuration loads. `FAKE_VENDORS`, `ALLOW_FAKE_AUTH`,
`DISABLE_TURNSTILE`, `ALLOW_EPHEMERAL` and `DATABASE_SSL=false` are refused in production; do not set them.

Recommended extras: `ADMIN_USER_IDS` (your Clerk user id, so you can use `/admin`), `SENTRY_DSN`, `SENTRY_BROWSER_DSN`,
`SENTRY_ENVIRONMENT=production`, `QUOTA_DAILY`, `SPEND_CAP_USD_DAILY`.

## Deploy command

```bash
npm run deploy:heroku -- --app <app>
```

`scripts/heroku/deploy.ts` reads the session token from `heroku auth:token` at run time (never stored or logged),
refuses a dirty tree or a `HEAD` that is not `origin/main` (override with `--allow-branch`), archives `HEAD` with
`git archive`, uploads it through `POST /apps/<app>/sources`, starts a build with `POST /apps/<app>/builds`, streams the
build output and fails unless the build succeeds. Create Postgres and set config vars before the first deploy;
otherwise the release phase stops on a missing `DATABASE_URL`.

```bash
heroku ps:scale web=1:basic -a <app>
heroku releases -a <app>
heroku releases:output -a <app>
```

## Migrations

Every deploy and every config change runs `node dist-server/migrate.js` in the release phase. A non-zero exit blocks the
release and the old dyno keeps serving. Migrations are idempotent. With `DYNO` or `NODE_ENV=production` and no
`DATABASE_URL` the migration fails loudly instead of falling back to PGlite. Generate new migrations locally with
`npm run db:generate` and commit the SQL in `drizzle/`. Locally, `npm run db:migrate:dev` migrates the PGlite data
(both journals) and `npm run db:migrate` runs the built migrator against `DATABASE_URL`. Never run
`npm run db:migrate:dev` against a production `DATABASE_URL`: it applies the contract journal at once.

### Contract migrations

The release phase runs while the previous release's dynos are still serving, and the old code names every column it
selects. A migration that drops or renames something the previous release reads must therefore not run in the release
phase. Such steps live in `drizzle-contract/` (own journal, tracked in `drizzle.__drizzle_contract_migrations`) and run
only through `npm run db:migrate:contract` (`node dist-server/migrate.js --contract`), which first applies `drizzle/`
and refuses to run inside a release dyno (`DYNO=release.*`).

Runbook, once per release that ships a contract step (the first one drops `invites` and `users.invite_redeemed_at`):

1. Deploy as usual and wait until the new release is live and the old dynos have stopped (`heroku ps -a <app>` shows
   only the new release; with preboot enabled, wait until the preboot switch-over has finished).
2. Run it once: `heroku run npm run db:migrate:contract -a <app>`. It is idempotent.
3. A fresh environment runs it once right after its first deploy.

Rollback warning: after the contract step, rolling back to a release from before it breaks every user query on the old
code, which still selects the dropped column. Before such a rollback, re-add the column
(`ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_redeemed_at timestamptz;`) or restore the backup taken before the
deploy.

Adding a future contract step: change `schema.ts` and run `npm run db:generate` so the `drizzle/` snapshot stays in step;
replace the generated destructive SQL in `drizzle/` with `SELECT 1;`, put the real statements (with `IF EXISTS`) in a
new file in `drizzle-contract/` and add a matching entry to `drizzle-contract/meta/_journal.json`. Ship code that no
longer reads the object first, then run the contract step after that release is live.

## Domains, Cloudflare and TLS

```bash
heroku domains:add app.example.com -a <app>
heroku domains -a <app>
```

1. In Cloudflare DNS, point `@` and `www` CNAMEs at the DNS targets Heroku shows. Start with DNS only (grey cloud).
2. Enable Heroku automatic certificates and wait for "Cert Issued":

   ```bash
   heroku certs:auto:enable -a <app>
   heroku certs:auto -a <app>
   ```

3. Switch the records to Proxied, set Cloudflare SSL/TLS to Full (strict) and enable Always Use HTTPS.

Origin protection: `TRUST_PROXY_HOPS=2` with `CLOUDFLARE_ONLY=1` makes the server honour the forwarded-for chain only for
connections that come from Cloudflare addresses (the list is `src/server/http/cloudflare-ips.ts`; refresh it with
`npm run cf:ips` and commit). Because an attacker can still route through their own Cloudflare zone, `ORIGIN_SECRET` is
required on Heroku: create a Cloudflare Transform Rule (Modify Request Header, set static) that adds the header
`x-origin-secret` with the same value. Every request except `/healthz` without the header gets 403. When rotating,
update the Cloudflare rule first and the Heroku value right after (a brief 403 window).

## Cloudflare R2

1. Create two buckets: public (`R2_PUBLIC_BUCKET`) and private (`R2_PRIVATE_BUCKET`).
2. Attach a custom domain to the public bucket (`CDN_BASE_URL`, for example `https://cdn.example.com`) and keep the
   `r2.dev` URL disabled.
3. Create an R2 API token with Object Read and Write scoped to those two buckets; use its access key id and secret as
   `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. `R2_ACCOUNT_ID` is your Cloudflare account id.
4. CORS on the public bucket for your site origins, methods `GET` and `HEAD`. If playback shows `Range` CORS errors, add
   allowed header `range` and exposed headers `content-length`, `content-range`, `accept-ranges`.

## Clerk

1. Create a production instance for your domain and add the DNS records Clerk lists (DNS only, grey cloud); finish the
   certificate step.
2. Enable only the Google social connection and use your own OAuth credentials in production. Disable email and
   password and every other method.
3. Customize the session token and add the claim `{"email": "{{user.primary_email_address}}"}` so the server can store the
   email.
4. Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` (live keys) and `CLERK_AUTHORIZED_PARTIES` to your site origins.
   `CLERK_FRONTEND_API` is only needed for a custom Clerk domain.

## Turnstile

Create a Turnstile widget for the production hostnames only (do not reuse a development widget) and set
`TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. If Cloudflare is unreachable, job creation answers 503 by default
(`TURNSTILE_FAIL_OPEN` is `0` in production); set it to `1` to let requests through during an outage (logged as
`turnstile.fail_open`).

## Admin credits

Admins can grant credits with `POST /api/admin/users/:id/credits` or from the admin page (`/admin`, available to ids in
`ADMIN_USER_IDS`; see [ARCHITECTURE.md](ARCHITECTURE.md)).

## Backfill private artifacts

Generated files are stored privately first and copied to the public bucket only while an item is public. Items published
before that change keep their public copies until you run the backfill once per environment. It is idempotent and never
needed again afterwards. It copies every job's `explainer.xml` and `voice-manifest.json` to the private bucket and
removes the public copies of items that are not public.

```bash
npm run backfill:private-artifacts:prod -- --dry-run   # built copy: report only
npm run backfill:private-artifacts:prod                 # built copy: apply
heroku run node dist-server/backfill-private-artifacts.js -- --dry-run -a <app>
npm run backfill:private-artifacts -- --dry-run        # development, via vite-node
```

Flags: `--dry-run` reports what would change without writing to storage; `--pglite` uses the local PGlite database
instead of `DATABASE_URL` (development only); `--help` lists the options. Without `DATABASE_URL` and without `--pglite`
it refuses to run.

## Runtime behaviour worth knowing

- Shutdown: on SIGTERM the server stops taking jobs (503 `QUEUE_CLOSED`), closes the listener, waits up to 15 seconds
  for running jobs, aborts the rest (`cancelled`), closes the database and flushes Sentry, and force-exits at 28
  seconds, inside Heroku's 30 second grace. Idle connections close at once.
- Liveness: running jobs stamp a heartbeat every 10 seconds; recovery runs at boot and every 60 seconds and fails jobs idle
  for 45 seconds with `INTERRUPTED`; queued system jobs run again.
- `GET /healthz` returns `{ok, db, version}` with 200 when the database answers and 503 otherwise; use it for uptime
  monitoring. `GET /robots.txt` and `GET /sitemap.xml` (needs `PUBLIC_BASE_URL`) are served by the app.
- `SENTRY_DSN` is read by `instrument.js` before `.env` loads, so it must be a real environment variable.
- Legal pages and the contact addresses inside them are in `src/web/legal/`; changing the terms and raising
  `TERMS_VERSION` asks every user to accept again.

## Smoke test after a deploy

```bash
curl -fsS https://app.example.com/healthz
curl -fsS https://app.example.com/robots.txt
curl -fsS https://app.example.com/sitemap.xml | head
curl -sI https://app.example.com/ | grep -i "strict-transport\|content-security"
```

Then check: `/healthz` shows `"db":true`; logs show `server.listening`; Google sign-in works for a fresh account, which can generate after accepting the terms; `/admin` opens only
for `ADMIN_USER_IDS`; a generation passes Turnstile, progresses and plays audio from the CDN with no CORS errors;
`/a/<slug>` gives a share preview; Sentry receives events from server and browser.

One-time note for the deploy that adds Turnstile actions: browser tabs still running the old bundle send tokens
without the expected action and fail Turnstile until the page is reloaded. Expect a short burst of Turnstile failures
right after that deploy; it stops once open tabs reload.

## Go-live checklist

1. Review the legal texts and `TERMS_VERSION`.
2. `VITE_REPO_URL` set before the build, and the repository public (AGPL).
3. Heroku app, Postgres, config vars, then the first deploy, then `heroku ps:scale web=1:basic`.
4. R2 buckets, CDN domain, API token, CORS.
5. Cloudflare DNS (grey first), automatic certificate, then Proxied, Full (strict), Always Use HTTPS, plus the
   `x-origin-secret` rule.
6. Clerk production instance and Google OAuth; Turnstile widget.
7. Sentry DSNs; backups scheduled; uptime monitor on `/healthz`.
8. `ADMIN_USER_IDS` set; smoke test passed; `npm run db:migrate:contract` run after the release is live.
9. First days: watch `INTERRUPTED` and `cancelled` jobs, `turnstile.fail_open`, `client_ip.fallback` (wrong hop count),
   5xx rate, `PROVIDER_UNAVAILABLE` and `CAPACITY_EXHAUSTED` answers, and CSP or CORS errors in the browser.
10. After the deploy that adds Turnstile actions, tabs open on the old bundle fail Turnstile until reloaded (one-time).
