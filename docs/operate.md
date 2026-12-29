# Operate

What to watch, what runs when, and where to look when something is off.

## Health

- `GET /api/health` on the web service: 200 when it is set up and its database answers, 503 when
  nobody could work with it (the log says why). The worker logs a `heartbeat` every minute.
- **Sync Health** (console) per organization; the **operator console** (`/ops`, hosted mode or
  any operator account) for the fleet: queue depths, dead letters, webhook lag, unacked
  bookings, pending ARI cells, provider 429s, worst properties.
- Metrics named per spec 04 §4.9 are logged as structured events; `ari_drift_cells` and
  `booking_unacked_count` are the two that page.

## Scheduled jobs (worker)

| Job                                                                                  | When (UTC)   | What                                                                             |
| ------------------------------------------------------------------------------------ | ------------ | -------------------------------------------------------------------------------- |
| `heartbeat`, `booking.ack_sweep`, `booking.poll`                                     | every minute | Life sign; acknowledge stored revisions; pull the feed (BK-3, HOOK-6)            |
| `holds.expire`                                                                       | every minute | Release expired booking-engine holds (BE-5)                                      |
| `payments.sweep`                                                                     | every minute | What became of payments whose answer never came; refunds and deposits            |
| `automation.tick`, `ops.escalate`                                                    | every minute | Automatic messages and answers; changeovers nobody has (OPS-4)                   |
| `notify.tick`                                                                        | every minute | Notifications that are due, and what no event announced (NOTIFY-5)               |
| `exports.run`                                                                        | every minute | Build requested data exports                                                     |
| `provisioning.sweep`, `plugins.deliver`, `ops.jobs`                                  | 30 s         | Properties still being set up; signed plugin deliveries; operator-requested jobs |
| `messages.poll`, `requests.poll`                                                     | 2 min        | Threads and Airbnb requests for properties without webhooks                      |
| `calendar.sweep`                                                                     | 2 min        | Reads each linked calendar once in ten minutes (LINK-1)                          |
| `channel.health_poll`, `booking_rules.tick`                                          | 5 min        | Connections that stopped; nights that open or close by a booking rule            |
| `ari.sweep`                                                                          | 5 min        | Sends again what is still on its way to the channels and was asked for by nobody |
| `rollups.fresh`, `alerts.compute`, `payments.collect`                                | 15 min       | Figures where something happened; alerts; payments and deposits that fall due    |
| `events.sweep`                                                                       | 15 min       | Bookings of the last day whose nights, cleans or codes nobody has followed yet   |
| `otb.snapshot`, `payouts.poll`, `daily_close`, `holds.abandoned`, `reviews.sweep`    | hourly       | Snapshots, payouts, night audit, abandoned checkouts, reviews                    |
| `reports.scheduled`                                                                  | hourly       | Reports by mail whose morning (six o'clock) has come where the property is       |
| `horizon.extend`, `rates.import`                                                     | 02:15, 02:40 | Roll the 730-day ARI horizon; prices from an outside engine                      |
| `bookings.compare`                                                                   | hourly at 50 | Bookings another program took first (BK-11): each listing at 02:50, else a few   |
| `usage.meter`, `rollups.nightly`, `smart_pricing.nightly`                            | 02:45–02:55  | Active units (hosted); the nightly figures; price suggestions                    |
| `tenants.purge`, `reconcile.nightly`                                                 | 03:15, 03:30 | Purge tenants 30 days into offboarding; read every cell back and repair drift    |
| `cleaning.nightly`                                                                   | 03:20        | The cleans of the next 400 days, planned again for every place (OPS-11)          |
| `statements.sweep`, `statements.autosend`, `retention.purge`, `statements.reconcile` | 04:00–04:45  | Owner statements; retention; statements checked against the books                |
| `refunds.returned`                                                                   | 05:20        | Refunds that had gone through and that a bank sent back since                    |
| `billing.close`, `dunning.run`                                                       | 05:00, 05:30 | Period invoices, dunning and trial expiry (hosted)                               |
| `audit.verify`                                                                       | Sunday 03:00 | The audit log's hash chain                                                       |

A job that works for every organization goes through them one after the other: what goes wrong at one
is tried once more at the end, then logged with its `orgId` as `<job>.failed`, and holds up nobody
else. Only when it went wrong at every one of them does the job itself fail. One with a time of day is
then tried again after 1, 2, 4, 8 and 16 minutes, so a database that restarts at night costs no night.

On Cloudflare (ADR-0008) the same table applies with one difference: the worker has a single
Cron Trigger every minute and `dueJobs()` decides what is due, so anything scheduled more often
than a minute runs once a minute. Every due job is its own `system` queue message; failures
retry with backoff and land in `otabridge-dlq` after the configured attempts.

## Runbooks

`docs/runbooks/` holds the fifteen runbooks of spec 12 §12.2, one per failure the system is
designed to survive. Start with the symptom you see.

## Tenant lifecycle (hosted)

`trial → active → past_due → suspended`, and from each of them `→ offboarding` and back. Suspension
closes the console except billing; **sync, ingestion and acknowledgements keep running**. While an
account is closing, rooms are still taken off sale where they are sold and bookings still come in; its
prices stay as they are on the channels. After 30 days `tenants.purge` takes its channels and
properties down at Channex (hosted only) and deletes it, leaving the audit chain and an organization
tombstone. A deletion waits up to five nights for Channex; if something is still there after that, the
operator log names it under `leftAtChannelManager`: take it down there by hand.

## Security workflow

`.github/workflows/security.yml` runs secret scanning, the PAN scan over fixtures and seeds,
`pnpm audit`, an SBOM and CodeQL on every push. `SECURITY.md` is the disclosure policy.

## Load and soak

`load/k6/` holds the k6 scenarios for the spec 13 §13.7 budgets; `.github/workflows/load.yml`
runs them on demand and weekly against the FakeProvider with a seeded portfolio.
