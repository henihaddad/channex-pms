# Install (self-hosted)

Sixty minutes from `docker compose up` to the first OTA booking on screen is the target; the
steps below are everything that stands between you and it.

## Requirements

- A Linux host with Docker 24+ and Compose v2, 4 vCPU and 8 GB for the reference load
  (200 properties, spec 13 §13.7), a public hostname with DNS pointing at it.
- A Channex account and API key (production or staging).
- Outbound HTTPS to `channex.io`, your mail transport and, if you use one, Whop or Stripe.

## Steps

```sh
git clone https://github.com/henihaddad/channex-pms.git && cd channex-pms
cp .env.example .env
# set PMS_MASTER_KEY (64 hex), PMS_SESSION_KEY (32+ chars), CHANNEX_API_KEY, CHANNEX_ENV,
# PUBLIC_URL (https://pms.example) and PUBLIC_HOST (pms.example) in .env
docker compose -f compose.selfhost.yml up -d
```

Compose doesn't start while one of the three keys is missing, and says which. On your own computer
leave `PUBLIC_URL` and `PUBLIC_HOST` out and open `https://localhost`; the browser warns once, because
nobody has signed that certificate. To look around with invented data and no account anywhere, use the
quick start in the [README](../README.md) instead.

The `migrate` service runs every migration once and exits; `web` and `worker` start when it
has finished; Caddy obtains a certificate for `PUBLIC_HOST`. Open `https://pms.example/signup`,
create the organization, add a property, connect a channel. The onboarding checklist on the
console tracks the five steps to the first pushed rate.

## Environment reference

| Variable                         | Purpose                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`, `REDIS_URL`      | Postgres 16 and Redis 7 (set by Compose)                                                            |
| `PMS_MASTER_KEY`                 | Wraps every tenant's data-encryption key (PRIV-1). Losing it loses the data. Back it up separately. |
| `PMS_SESSION_KEY`                | Signs access tokens                                                                                 |
| `CHANNEX_API_KEY`, `CHANNEX_ENV` | Provider credentials; without a key the in-memory FakeProvider runs (development only)              |
| `NEXT_PUBLIC_APP_URL`            | Public base URL used in mails and the booking widget                                                |
| `MAIL_TRANSPORT`, `SMTP_URL`     | `console` or `smtp`                                                                                 |
| `VAPID_PRIVATE_KEY`              | Optional: the key notifications are signed with; without it one is made from `PMS_MASTER_KEY`       |
| `STRIPE_SECRET_KEY`              | Enables Stripe for guest payments, owner payouts and (hosted mode) billing                          |
| `WHOP_API_KEY`                   | Whop company key: guest payments and billing through Whop instead of Stripe (ADR-0014)              |
| `PMS_MODE`                       | `hosted` (web and worker) turns on plans, trials, quotas and billing; unset: everything is included |
| `PMS_SELLER_COUNTRY`             | Hosted mode: the operator's VAT country                                                             |

The Postgres of a hosting provider (RDS, Cloud SQL, Neon and the like) works as well as the one of
Compose. Give the app a database that its role owns, version 16 or later, and let the role make other
roles (`CREATEROLE`), because the first migration makes `pms_app`, which every request takes on. It need
not be a superuser: `db:migrate` gives it what else it has to be able to do and says so.

Notifications on phones need no account anywhere. The worker calls the push services of the browsers
(`fcm.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`), so
allow those when outgoing traffic is filtered, and serve the app over HTTPS: browsers refuse
notifications without it.

## Vercel (fallback, ADR-0009)

Until 2026-11-26 the hosted web app ran on Vercel (ADR-0009); it now runs on Cloudflare
(ADR-0013, next section) and the Vercel project is kept as a fallback. The web app runs on Vercel as the plain Node build, pinned to the region of the Neon database;
the job worker, its queues and the landing page stay on Cloudflare (next section). Nothing here
changes self-hosting.

1. Vercel project `otabridge-app` with root directory `apps/web`, Node 22, functions region
   `cle1` (Ohio, where Neon ran until 2026-12-03; switch it to `fra1`, Frankfurt, next to the
   database, before using the fallback); `apps/web/vercel.json` carries the install and build commands
   (`pnpm turbo run build --filter=@pms/web` from the repository root) and `.vercelignore` keeps
   generated output out of the upload.
2. Environment variables (production and preview): `DATABASE_URL` (the Neon **pooled**
   endpoint), `PMS_ENV=production`, `PMS_MODE=hosted`, `PMS_MASTER_KEY` and `PMS_SESSION_KEY`
   (the same values as the Cloudflare Workers, so sessions and sealed data stay valid),
   `CHANNEX_API_KEY`, `CHANNEX_ENV`, `NEXT_PUBLIC_APP_URL`, `MAIL_TRANSPORT` (`resend` with
   `RESEND_API_KEY`, or `console`), `OUTBOX_KICK_URL` (the jobs Worker's `/outbox/drain`) and
   `OUTBOX_KICK_SECRET` (the same value as the Worker secret), `PMS_SELLER_COUNTRY`.
3. Deploy: `vercel deploy --prod` from the repository root (the project is linked in `.vercel/`,
   which is git-ignored), or connect the GitHub repository in the Vercel dashboard so pushes to
   `main` deploy after CI.
4. Domain: to serve `app.otabridge.com` from Vercel again, replace the Worker custom domain with
   a DNS-only CNAME to `cname.vercel-dns.com` in the Cloudflare zone; the domain stays attached
   to the Vercel project, which issues the certificate.
5. Migrations still run from a machine that reaches Neon (`db:migrate:neon`), never on boot.

## Hosted on Cloudflare (ADR-0008)

The hosted service runs the same code on Cloudflare Workers: `apps/web` built with vinext
(`apps/web/vite.config.mts`, ADR-0013) on the custom domain `app.otabridge.com`, the job worker as `apps/worker-cf` on Queues and a Cron Trigger, and
Postgres on Neon in AWS eu-central-1 (Frankfurt) behind Hyperdrive. Both Workers are placed next
to the database (`placement.region` = `aws:eu-central-1`, ADR-0012). Nothing here changes
self-hosting.

1. Create the resources once: a Hyperdrive config pointing at the Neon database (caching
   disabled), the queues named in `apps/worker-cf/wrangler.jsonc` (`otabridge-*` plus
   `otabridge-dlq`), and the custom domain on the zone. Put the Hyperdrive id in both
   `wrangler.jsonc` files.
2. Migrate from a machine that can reach Neon (CI or a laptop):
   `NEON_DIRECT_URL=… pnpm --filter @pms/db db:migrate:neon`. The script speaks the wire protocol
   over a WebSocket, so it also works behind an HTTPS proxy; it grants `pms_app` to the connecting
   role on first run.
3. Secrets, per Worker (`wrangler secret put <NAME>` in `apps/web` and `apps/worker-cf`):
   `PMS_MASTER_KEY` and `PMS_SESSION_KEY` (the same values in both; the boot check requires them),
   `CHANNEX_API_KEY`, `RESEND_API_KEY` (mail). Payments and billing run on Whop: put the company
   key in the account's Secrets Store as `WHOP_API_KEY` (scope Workers); both `wrangler.jsonc`
   files bind it (`secrets_store_secrets`, the store id is in them). Stripe instead:
   `STRIPE_SECRET_KEY` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`. With neither, production takes no
   card payments and pays owners by bank transfer only. Plain settings
   live in the `vars` block of each `wrangler.jsonc`.
4. Build and deploy: `pnpm --filter @pms/web build:cf && pnpm --filter @pms/web deploy:cf` and
   `pnpm --filter @pms/worker-cf deploy`. `.github/workflows/deploy-cloudflare.yml` does the same
   from `main` once CI is green, when the `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and
   `NEON_DIRECT_URL` repository secrets exist.
   `pnpm --filter @pms/web upload:cf` uploads a build as a preview version
   (`https://next-otabridge-app.<account>.workers.dev`) without sending it traffic.
5. Local run on the real runtime: start a Postgres on `127.0.0.1:5433` (the Hyperdrive
   `localConnectionString`), migrate it, put development values in `apps/web/dist/server/.dev.vars`
   (next to the generated Worker config), then
   `pnpm --filter @pms/web build:cf && pnpm --filter @pms/web preview:cf --port 8787`.
   The end-to-end suite runs against it with `E2E_BASE_URL=http://localhost:8787`. Start
   `wrangler dev` with `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` (wrangler otherwise loads the
   repository `.env`, and a real `CHANNEX_API_KEY` would put the fake-provider suite on staging).

Operational differences from the compose deployment: jobs scheduled more often than a minute run
once a minute; the realtime grid polls (no Redis); the mail transport is Resend over HTTPS; the
outbox is published by the request that wrote it and by the worker's minute tick.

## First operator (hosted mode only)

```sh
docker compose -f compose.selfhost.yml exec web pnpm --filter @pms/db operator:grant you@example.com
```

## Backups

`scripts/backup.sh` writes the database to `backups/` (a `pg_dump` archive) and lets go of archives
older than 35 days (spec 13 §13.4). Everything is in it: photos, receipts and sent statements are kept
in the database too. Have cron run it every night, and copy the archives to another machine:

```
15 3 * * *  cd /srv/channex-pms && scripts/backup.sh
```

`PMS_MASTER_KEY` is not in the archive and has to be kept apart from it. Without that key the guests'
details in an archive stay sealed, for you too.

To go back to a backup:

```sh
docker compose -f compose.selfhost.yml stop web worker
# the database as it is now stays there under another name until you are sure
docker compose -f compose.selfhost.yml exec postgres psql -U pms postgres \
  -c 'alter database pms rename to pms_damaged' -c 'create database pms'
scripts/restore.sh backups/pms-….dump
docker compose -f compose.selfhost.yml up -d
```

On a new server, take the old `.env` along and start the database alone
(`docker compose -f compose.selfhost.yml up -d --wait postgres`), then run `scripts/restore.sh` and
start the rest. A restore is all or nothing: an archive that is damaged leaves the database empty. The
same scripts work with a Postgres of your own when `DATABASE_URL` is set and its client tools are
installed.

CI rehearses both on every push to `main` (`.github/workflows/drills.yml`), and signs in to what was
restored.

## Upgrades

Releases are tagged, and every release notes its migration duration in the CHANGELOG. Make a backup, then:

```sh
git fetch --tags && git checkout vX.Y
docker compose -f compose.selfhost.yml up -d --build
```

`docs/runbooks/upgrade-and-rollback.md` has the way back.
