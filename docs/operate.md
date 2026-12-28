# Operate

What to watch, what runs when, and where to look when something is off.

## Health

- `GET /api/health` on the web service; the worker logs a `heartbeat` every minute.
- **Sync Health** (console) per organization; the **operator console** (`/ops`, hosted mode or
  any operator account) for the fleet: queue depths, dead letters, webhook lag, unacked
  bookings, pending ARI cells, provider 429s, worst properties.
- Metrics named per spec 04 §4.9 are logged as structured events; `ari_drift_cells` and
  `booking_unacked_count` are the two that page.

## Scheduled jobs (worker)

| Job                                                            | When          | What                                                                               |
| -------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------- |
| `booking.ack_sweep`, `booking.poll`                            | every minute  | Acknowledge stored revisions; pull the feed (BK-3, HOOK-6)                         |
| `holds.expire`                                                 | every minute  | Release expired booking-engine holds (BE-5)                                        |
| `messages.poll`                                                | 2 min         | Mirror threads for properties without webhooks                                     |
| `automation.tick`, `ops.escalate`                              | every minute  | Guest automation, turnover escalation                                              |
| `plugins.deliver`, `ops.jobs`                                  | 30 s          | Signed plugin deliveries; operator-requested jobs                                  |
| `exports.run`                                                  | every minute  | Build requested data exports                                                       |
| `otb.snapshot`, `daily_close`, `payouts.poll`, `reviews.sweep` | hourly        | Snapshots, night audit, payouts, reviews                                           |
| `horizon.extend`                                               | 02:15         | Roll the 730-day ARI horizon                                                       |
| `usage.meter`                                                  | 02:45         | Active-unit metering (hosted)                                                      |
| `reconcile.nightly`                                            | 03:30         | Read every cell back and repair drift                                              |
| `tenants.purge`                                                | 03:15         | Purge tenants 30 days into offboarding                                             |
| `rollups.nightly`                                              | 02:45         | Rebuild the analytics facts (45 days back, 400 ahead)                              |
| `yield.evaluate`                                               | 5 min         | Price rules on the listings where something changed                                |
| `rollups.changed`                                              | hourly, :35   | Refresh the days touched by bookings since the last hour                           |
| `alerts.compute`                                               | hourly, :40   | Raise and close alerts from the fresh numbers                                      |
| `statements.sweep`, `statements.autosend`                      | 04:00, 04:30  | Owner statements                                                                   |
| `retention.purge`                                              | 04:40         | What was kept long enough goes; guests who came in twice become one                |
| `statements.reconcile`                                         | 04:50         | Check sent statements against their bookings                                       |
| `reports.scheduled`                                            | hourly        | Reports by email, at six in the morning where the property is                      |
| `payments.collect`                                             | hourly, :15   | Payments due today, reminders, deposits (9 to 20 h local)                          |
| `payments.sweep`                                               | every minute  | Card payments and refunds whose answer never came                                  |
| `channel.health_poll`, `channel_reports.send`                  | 5 min         | State of the channels; no-shows and refused cards Booking.com has not answered yet |
| `ari.sweep`, `events.sweep`                                    | 5 min, 15 min | Nights and booking events nobody took care of                                      |
| `requests.poll`                                                | 2 min         | Requests to book                                                                   |
| `provisioning.sweep`                                           | 30 s          | Set-ups of new properties that stopped half way                                    |
| `bookings.compare`                                             | hourly, :50   | Bookings another program acknowledged; every listing at 02:50                      |
| `holds.abandoned`                                              | hourly, :25   | One reminder to a guest who did not finish booking                                 |
| `rates.import`                                                 | 02:40         | Prices from a pricing engine or a file address                                     |
| `availability.recount`, `ops.replan`                           | 03:10, 03:20  | Count every place again; plan every turnover again                                 |
| `audit.verify`                                                 | Sun 03:00     | Check the hash chain of the activity log                                           |
| `billing.close`, `dunning.run`                                 | 05:00, 05:30  | Period invoices, dunning and trial expiry (hosted)                                 |

On Cloudflare (ADR-0008) the same table applies with one difference: the worker has a single
Cron Trigger every minute and `dueJobs()` decides what is due, so anything scheduled more often
than a minute runs once a minute. Every due job is its own `system` queue message; failures
retry with backoff and land in `otabridge-dlq` after the configured attempts.

## Runbooks

`docs/runbooks/` holds the fifteen runbooks of spec 12 §12.2, one per failure the system is
designed to survive. Start with the symptom you see.

## Tenant lifecycle (hosted)

`trial → active → past_due → suspended → offboarding`. Suspension closes the console except
billing; **sync, ingestion and acknowledgements keep running**. Offboarding produces a full
JSON export and purges after 30 days, leaving the audit chain and an organization tombstone.

## Security workflow

`.github/workflows/security.yml` runs secret scanning, the PAN scan over fixtures and seeds,
`pnpm audit`, an SBOM and CodeQL on every push. `SECURITY.md` is the disclosure policy.

## Load and soak

`load/k6/` holds the k6 scenarios for the spec 13 §13.7 budgets; `.github/workflows/load.yml`
runs them on demand and weekly against the FakeProvider with a seeded portfolio.
