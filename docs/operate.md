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

Times are UTC.

| Job                                                     | When         | What                                                                                                |
| ------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------- |
| `heartbeat`                                             | every minute | A line in the log: the worker is alive                                                              |
| `booking.ack_sweep`, `booking.poll`                     | every minute | Acknowledge stored revisions; pull the feed (BK-3, HOOK-6)                                          |
| `holds.expire`                                          | every minute | Release expired booking-engine holds (BE-5)                                                         |
| `automation.tick`                                       | every minute | Guest automation and the autopilot                                                                  |
| `ops.escalate`                                          | every minute | Turnovers that nobody has taken or begun                                                            |
| `phone.ring`                                            | every minute | Notices to phones: quiet hours that end, a second attempt                                           |
| `plugins.deliver`, `ops.jobs`                           | 30 s         | Signed plugin deliveries; operator-requested jobs                                                   |
| `provisioning.sweep`                                    | 30 s         | New listings on their way to Channex                                                                |
| `exports.run`                                           | every minute | Build requested data exports                                                                        |
| `messages.poll`, `requests.poll`                        | 2 min        | Mirror threads and booking requests for properties without webhooks                                 |
| `calendar.sweep`                                        | 2 min        | Read the calendars of other sites, each one every ten minutes                                       |
| `ari.sweep`                                             | 5 min        | Prices and free nights that waited too long to be sent                                              |
| `channel.health_poll`                                   | 5 min        | Is every channel still connected                                                                    |
| `payments.check`                                        | 5 min        | What became of a payment that was begun                                                             |
| `channel.prices`                                        | 10 min       | Prices that only one channel gets                                                                   |
| `rollups.fresh`                                         | 15 min       | The figures of every listing where something happened since they were worked out                    |
| `brief.morning`                                         | 15 min       | The morning brief, at the hour each reader asked for                                                |
| `alerts.compute`                                        | hourly       | Alerts: quiet channels, empty nights, cancellations, reviews, sync                                  |
| `reports.scheduled`                                     | hourly       | Reports by e-mail, from seven in the morning where the listings are                                 |
| `payments.collect`, `quotes.remind`, `holds.abandoned`  | hourly       | What guests still owe; offers and checkouts they left open                                          |
| `otb.snapshot`, `daily_close`                           | hourly       | On-the-books snapshots and the night audit, after midnight at each listing                          |
| `payouts.poll`, `reviews.sweep`, `double_booking.watch` | hourly       | Payouts, reviews, stays that overlap                                                                |
| `ops.tomorrow`                                          | hourly       | Who cleans tomorrow hears it in the evening                                                         |
| `horizon.extend`                                        | 02:15        | Roll the 730-day ARI horizon                                                                        |
| `rates.import`, `smart_pricing.nightly`                 | 02:40, 02:50 | Prices from a pricing engine; smart prices of the new day                                           |
| `rollups.nightly`                                       | 02:45        | Every figure of the last 45 days and the next 400 once more, further back where an old stay changed |
| `usage.meter`                                           | 02:45        | Active-unit metering (hosted)                                                                       |
| `audit.verify`                                          | Sunday 03:00 | Every organization's audit chain                                                                    |
| `tenants.purge`                                         | 03:15        | Purge tenants 30 days after they decided to leave                                                   |
| `reconcile.nightly`                                     | 03:30        | Read every cell back and repair drift                                                               |
| `ops.replan_nightly`                                    | 03:50        | Cleans that follow the bookings of the night                                                        |
| `statements.sweep`, `statements.autosend`               | 04:00, 04:30 | Owner statements that are due; those that go out by themselves                                      |
| `retention.purge`                                       | 04:40        | What is kept no longer than it is needed                                                            |
| `statements.reconcile`                                  | 04:50        | Sent owner statements against the revenue report; a difference is a critical alert                  |
| `billing.close`, `dunning.run`                          | 05:00, 05:30 | Period invoices, dunning and trial expiry (hosted)                                                  |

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

`trial → active → past_due → suspended → offboarding`. Suspension closes the console except
billing; **sync, ingestion and acknowledgements keep running**, also for a tenant that is leaving.
Offboarding produces a full JSON export and purges after 30 days, leaving the audit chain and an
organization tombstone; until then the tenant can stay after all from _Settings → Billing_. Trials and
the closing of the console belong to the hosted service: a self-hosted installation has neither.

## Security workflow

`.github/workflows/security.yml` runs secret scanning, the PAN scan over fixtures and seeds,
`pnpm audit`, an SBOM and CodeQL on every push. `SECURITY.md` is the disclosure policy.

## Load and soak

`load/k6/` holds the k6 scenarios for the spec 13 §13.7 budgets; `.github/workflows/load.yml`
runs them on demand and weekly against the FakeProvider with a seeded portfolio.
