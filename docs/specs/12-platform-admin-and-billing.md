# 12 — Platform Administration & Billing

**Status:** `accepted` — implemented in M8 (v1.0, 2026-09-02); see [§12.10](#1210-implementation-notes-m8). Revised 2026-08-21: hosted SaaS ships at launch (D4), so billing and quotas are v1 scope. The parity guarantee is unchanged.

This spec covers the operator's side: the console, tenant lifecycle, quotas,
support tooling, plugins, and — for anyone running the SaaS mode — billing.

**Parity guarantee:** nothing in this spec may cripple the self-hosted build. A
self-hoster gets the full product; the billing module is simply unconfigured and
its UI absent. Feature flags exist for rollout and experiments, **never** to
paywall functionality in the open-source distribution. There is no trial there
either: where no plan is sold, an organization is active from the first day and
no sweep ever closes its console (`isHosted`, `stateHere`).

## 12.1 Operator console

Lives outside tenancy, accessible only to `platform_operator`, with every action
audited into both the operator log and the affected tenant's log.

| Area | Contents |
|---|---|
| **Fleet health** | Queue depths, job failure rates, DLQ sizes, provider error/429 rates, webhook processing lag, worst-N properties by pending ARI cells or unacked bookings. |
| **Tenants** | Search, plan, property count, state, connectivity provider and environment, last activity, open incidents. |
| **Sync inspector** | Per property: recent provider calls with redacted payloads, response codes, timings; retry, force-resync, replay-webhook actions. This is the tool that resolves 80% of support tickets. |
| **DLQ management** | Inspect, requeue, bulk-replay, discard with a reason. |
| **Webhook explorer** | Inbound webhooks of the last 90 days with dedupe keys and processing state; replay individual events. A replayed `ari` notice has given up its list of nights, so it compares the calendar as a whole. |
| **Provider status** | Circuit-breaker state per org, adaptive rate-limit level, credential validity. |
| **Feature flags** | Per-tenant and percentage rollout, with an audit of who flipped what. |
| **Announcements** | In-app banners for maintenance and incidents, targetable by tenant. |
| **Impersonation** | Request, approval state, active sessions, full transcript ([02 §2.7](./02-personas-and-rbac.md#27-impersonation-and-break-glass)). |
| **Jobs** | Manually trigger reconciliation, rollups, night audit, retention purges ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)). |

**OPCON-1** No operator screen may display guest PII or message bodies by default.
Reaching that data requires an approved impersonation session, and the screens are
designed so support can diagnose without it — errors, states and IDs, not names.

## 12.2 Runbooks

`docs/runbooks/` is part of the deliverable, not documentation debt. Minimum set:

`ari-drift-detected` · `channel-disconnected` · `bookings-not-arriving` ·
`unacked-bookings-growing` · `provider-429-storm` · `provider-outage` ·
`webhook-endpoint-down` · `overbooking-incident` · `night-audit-failed` ·
`payment-provider-failure` · `restore-from-backup` · `rotate-channex-key` ·
`gdpr-erasure-request` · `security-incident` · `upgrade-and-rollback`.

Each states: symptom, how to confirm, blast radius, immediate mitigation, root-cause
steps, and who to tell.

## 12.3 Tenant lifecycle

```mermaid
stateDiagram-v2
  [*] --> trial: sign-up
  trial --> active: plan chosen
  trial --> expired: trial ends
  active --> past_due: payment fails
  past_due --> active: payment recovered
  past_due --> suspended: dunning exhausted
  expired --> active: converts
  suspended --> active: reactivated
  trial --> offboarding: requested
  active --> offboarding: requested
  past_due --> offboarding: requested
  expired --> offboarding: requested or retention expired
  suspended --> offboarding: requested or retention expired
  offboarding --> trial: kept, back to whatever it was
  offboarding --> [*]: purged after 30 days
```

- **Onboarding** — sign-up, org creation, Channex credential entry (or a guided
  Channex account creation), property wizard, first channel connected, first ARI
  push. A visible checklist with progress, because time-to-first-value is the whole
  adoption story. Then what takes work off the host: how guests get in
  ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)) comes before the messages
  that tell them, and whoever cleans is added by name, with a link and without an account
  ([08 §8.7a](./08-operations-and-turnover.md#87a-a-link-of-somebodys-own)); a crew is no step, one
  person who cleans needs none.
- **Suspension** — degraded, not destroyed: **ARI sync keeps running and bookings
  keep being ingested and acknowledged**, while UI access is restricted. Suspending
  sync would cause overbookings and harm guests who did nothing wrong. This is a
  deliberate, non-negotiable choice.
- **A closed console leads to the page that opens it.** Where a trial is over, an invoice is unpaid or
  the account is closing, every page goes to Settings › Billing, which says why and has the button.
- **Offboarding** — a full data export, a 30-day grace period, then hard purge with a
  certificate of deletion. **No hostage data, ever** — it is the reason to choose an
  open platform.

  The export (Settings › Billing) is one JSON file with a list per kind of record: everything the
  host made or received, from properties, prices and bookings to guests, messages, folios, payments,
  owners, tasks and the activity log. Encrypted columns come out readable, because the host takes them
  somewhere else. What stays behind, and why, stands beside the list in `account-export.ts`: what signs
  somebody in, opens a door or charges a card; what is worked out from the rest; how this product does
  its work. A table in neither list fails a test. The file is kept encrypted, can be downloaded for
  30 days, and is then deleted.

**Closing an account** (Settings › Billing, `org:delete`: the `org_owner` only, with their password)
works in every state, a free trial and an unpaid account included. The page says beforehand what
follows, and on which day everything is deleted. For the 30 days in between:

| | While the account is closing |
|---|---|
| Rooms | A night sold on one channel still closes on the others: a guest who finds two bookings for one bed has done nothing wrong |
| Prices | Stay on the channels as they were, and what the host changes there from now on is not put back: they are moving, and the next program takes over |
| Bookings | Still come in and are acknowledged. Guests who booked keep their page, their messages and their codes |
| Booking site | Takes no new bookings, and is not found any more |
| Money | Nothing is metered, charged or reported to a plugin |
| Console | Leads everybody to Billing, with the export and the day of the deletion |

Every `org_owner` hears of it by mail, whoever closed the account: until when it can be kept, and
where. **"Keep the account"** needs no password. It gives back exactly the state the account had (a
suspended one is suspended again, so closing is no way around an unpaid invoice) and sends the prices
to the channels again. What the account was, and since when it is closing, stand in
`organization.settings.closing`.

When the 30 days are over, the hosted service takes the account's channels and properties down at the
channel manager first, because a connection that stays behind keeps the prices of a listing frozen and
takes bookings that nobody reads. Where the channel manager does not answer, the deletion waits for up
to five more nights; what is left even then stands in the operator log with the certificate, to be
taken down by hand. On a server of one's own nothing is taken down there: that account is the
operator's own, and other programs may work with it.

## 12.3b The sample company

A new user judges a PMS by what it looks like with their business in it, and on the first day it is
empty. `pnpm sample` ([install.md](../install.md#try-it-with-a-sample-portfolio)) fills an account with
an invented one: Saudade Stays, nine homes and a guest house with seven rooms in Portugal, a year
behind it and five months ahead. Personas: whoever looks at the product before they decide, the
manager who shows it to a colleague, the contributor who needs data behind a page.

- **SMP-1 Every page has something to show, on the first day as well.** 1,500 stays of 1,400 people
  from four channels, some of whom come again, on another channel or directly; a team of six with
  their roles, and one who cleans by a link; two months of cleans with their photos, repairs and what
  they cost; owners with agreements, a year of expenses and statements in every state, one of them
  questioned and one payout that waits for a second person; budgets, seasons, codes, booking rules and
  three months of smart prices; two hundred conversations, a hundred reviews, an activity log that
  goes back to the day the company began, and its own plan with six invoices.
- **SMP-2 The product has made it.** What stands in the sample is what its jobs would have written, by
  the same functions: payment plans (`agreeWithPlan`), automatic messages (`ruleApplies`, `momentOf`,
  `messageStep`), what the guide answered at night (`lookAtConversation`), statements
  (`generateStatement`), door codes, cleans (`replan`). `showcase.int.test.ts` runs the job that
  follows the money over all of it once more, and nothing changes.
- **SMP-3 Oversights included.** A company in which everything is right shows nothing of what the
  product finds. One guest who is not wanted back has booked again, one never came, two pay late, a card
  was refused; cleans have nobody, a boiler is broken, an owner asks about a statement; one place has
  prices nobody has looked at, nights closed without a reason and a channel less than the others.
- **SMP-4 Its day is as far as the clock is.** Whoever opens it at nine finds guests who are packing
  and cleaners who have said yes; at seven in the evening the rooms are done and most guests are in.
- **SMP-5 It is there quickly**: about fifteen seconds for all of it, twenty on the database in memory.
  It is written in few statements, because behind the hosted service every one of them is a way to the
  database and back.
- **SMP-6 Nobody in it exists.** Names are put together by chance, addresses end in `example.com` or
  `.example`, no country has numbers like theirs, and the photographs are drawn
  (`/api/v1/sample/photos/<name>.svg`).

## 12.4 Quotas and fair use (SaaS mode)

Per plan: properties, rooms, users, API requests/minute, webhook endpoints,
retention window, storage for attachments and exports.

**QUOTA-1** Exceeding a quota never breaks connectivity. We warn, then throttle
non-critical work (reports, exports, bulk operations); ARI sync, booking ingest and
ack are exempt. Losing a booking to a quota would be indefensible.

## 12.5 Billing (hosted service; v1 scope)

The console header carries an upgrade pill wherever the plan can grow: during the trial it
reads "N days left in trial · Upgrade" (the trial ends on the subscription's date, else the
starter plan's trial length after sign-up, as the expiry sweep counts it), and on Starter it
names the plan with "Upgrade". It links to Settings › Billing and is hidden on Growth, Scale,
the complimentary plan and self-hosted installs.

- **Plan model** — **per active unit per month** with volume tiers (STR managers
  count units, not properties), plus optional add-ons (priority support). The
  booking engine and owner portal are included in every plan — they are product,
  not upsells. Annual discount.
- **Metering** — nightly `UsageRecord`s of active units; billed on the peak within
  the period, which matches how portfolios actually grow.
- **Provider** — a `BillingProvider` port so the processor can be substituted: **Whop** on
  the hosted service (ADR-0014), Stripe Billing as the alternative. With no processor in
  production, no card can be added and nothing is charged or reported paid.
- **Invoicing** — automatic, with VAT/GST handling and reverse charge for EU B2B,
  tax IDs, and PDF delivery.
- **Dunning** — retry schedule, escalating notices, grace period, then suspension
  per §12.3. The notices are letters in the account's language with a button to the billing page
  ([09 §9.5a](./09-messaging-and-inbox.md)).
- **Self-service** — plan changes with proration, payment method updates, invoice
  history, cancellation with an export prompt (never a retention dark pattern).
- **Complimentary plan** — a zero-priced plan (`complimentary`, unlimited quotas, no trial)
  that self-service never lists; the operator grants it from the tenants page ("Give free
  plan") for developers and design partners. The grant moves the tenant to `active` from
  trial, expired, past-due or suspended, clears dunning, and needs no billing customer: a
  period that totals zero is recorded as paid without a provider call.
- **BILL-1** Billing failures must never affect connectivity or data integrity.
- **BILL-2** Every charge is explainable from usage records the customer can see.

## 12.6 Support tooling

Cross-cutting audit search (actor, subject, action, time, property), a per-tenant
timeline mixing audit + sync + channel events, a "diagnostics bundle" a tenant can
generate and attach to an issue (redacted config, health snapshot, recent errors,
trace IDs), and in-app support context so a report arrives with the property, trace
and version already attached.

## 12.7 Plugins and extensibility

The pressure valve that keeps core small ([01 §1.5](./01-vision-and-scope.md#15-what-we-are-explicitly-not)).

- **Extension points:** domain event subscribers, scheduled jobs, custom dashboard
  widgets, report definitions, message-template functions, provider
  implementations (payment, notification, connectivity), settings pages,
  webhook transformers.
- **Manifest** declares permissions requested, extension points used, config
  schema, and compatible core versions. Installation shows the permission grant
  explicitly, and the page of each plugin keeps saying what it hears about and what it may read, how
  its last deliveries went, and why one failed.
- **Isolation:** plugins run out-of-process (v1: server-side webhooks and
  containerised workers) with scoped API tokens, per-plugin rate limits, timeouts
  and circuit breakers. **A misbehaving plugin may never delay an ARI push or a
  booking ack.** The cursor of a plugin (`cursor_at`) follows the time an event was published, not
  the time it happened, and the last five minutes are read again: an event that waited in a queue
  still arrives, and arrives once (`plugin_delivery` is unique per plugin and event).
- **Registry:** a signed, versioned index; self-hosters may point at their own.
- Reference plugins we ship: accounting export (Xero/QuickBooks CSV), Slack
  notifications, door-lock integration example, competitor rate shopper stub.
- **The directory (§12.7b).** Every extension point and vendor we connect to, listed with
  how far it is built, so a prospect can tell what is real before they buy.

### 12.7b The integrations directory

Every competitor's integrations page is a wall of logos a manager cannot verify. Ours
names each connection and its state — `built` (a real adapter ships, covered by tests),
`partial` (some of it works without a vendor), `port` (the interface and a working
stand-in exist; a vendor adapter is a plugin) or `planned` (named in the roadmap, not
written) — and for the ones that need configuration it reads the running container and
says whether *this deployment* has it. Honesty is the differentiator here: a port listed
as a port costs us a logo and buys the trust that the `built` ones are true.

The list lives in `packages/core/src/platform/integrations.ts`, so the console, the
marketing site and the docs cannot drift from each other.

The console page (Settings → Integrations, design canvas November 2026) groups the entries
as Distribution, Money and Guest & operations and gives each card one state a manager can
act on: **Connected** (built, keyed on this deployment and in use by this organisation —
a channel connection made, a booking site switched on, a pricing import set up, a plugin
installed), **Available** (can be set up today, including interfaces whose only adapter is
the built-in stand-in) or **Planned**. `integrationState()` decides; filter chips count each.
**Door codes, for any lock** is `partial`: codes are planned, handed to whoever puts them on the door
and told to the guest ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)), and no lock
is spoken to yet; it counts as connected once a place has said how guests get in.
Claude in the inbox ([09 §9.3a](./09-messaging-and-inbox.md)) is listed as built and counts as
connected once the organization has connected its key. WhatsApp and Home Assistant are listed as planned.
Linked calendars (iCal in both directions, [06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)) are listed as built and count as connected once one is linked.

## 12.8 Upgrades and operations

- **SemVer** for the API and plugin interfaces; breaking changes only on major
  releases, with a deprecation window of two minor versions.
- **Forward-only migrations**, tested against a production-shaped dataset, run as an
  explicit job; every release documents its expected migration duration.
- **Backups** — nightly full plus WAL/PITR, restore tested quarterly, and a
  documented one-command restore for self-hosters. An untested backup is not a
  backup. A restore is all or nothing and gives the app's role its rights back
  (`packages/db/rights.sql`): an archive carries none, and a new server has never
  heard of that role.
- **Zero-downtime deploys** for the API; workers drain gracefully so no job is
  killed mid-push.
- **Version and trace visible in the UI footer**, so bug reports are actionable.

## 12.9 Acceptance criteria

- An operator can diagnose "my rates are not updating" from the console without
  database access and without seeing guest data.
- A suspended tenant still has correct availability on every OTA.
- A tenant can export everything they own and leave, unaided, in under an hour.
- Installing a plugin cannot degrade sync latency.

### 12.9b The tenants page

The operator's Tenants page (design canvas, November 2026) leads with tenants, live
properties, MRR (each billed tenant's plan tiers at its active units, `tenantMonthlyMinor`;
trials, suspended and complimentary tenants pay nothing), trials ending within seven days
and billed units; filters for paying, trials and tenants needing attention; a row per tenant
with plan, monthly price, state, last activity and properties live; then platform health
from the fleet counters and the Channex environment, and the latest sign-ups. Host-level
health (the web host, the worker host, the database's compute) is not measured by the
product and is not shown.

## 12.10 Implementation notes (M8)

- **Operator console** (`/ops`, `withOperator` chokepoint, `platform_operator` table, bootstrap with
  `pnpm --filter @pms/db operator:grant <email>`): fleet health, tenants, sync inspector, dead
  letters (requeue / discard with reason), webhook explorer with replay, feature flags (per
  tenant or percentage), announcements, impersonation, job triggers, operators and the operator
  audit log. Every tenant-touching action is written to the operator log and to the tenant's own
  audit chain. OPCON-1 holds by construction: the repository methods behind the console return
  states, ids, codes and timings; guest names and message bodies have no column in those reads.
  Provider status is derived from operations and connections; the worker's in-memory breaker
  state is not yet surfaced (post-v1).
- **Runbooks**: the fifteen of §12.2 in `docs/runbooks/`.
- **Tenant lifecycle** (`nextTenantState`, `transitionTenant`): the diagram of §12.3 as code, illegal
  transitions refused. Suspension and expiry close the console except billing and export
  (`withPermission` gate), and a page that is closed leads to the billing page, where it is opened
  again. Trials end only on the hosted service (`expireTrials`); elsewhere `trial` and `expired` count
  as active, so an installation that closed itself before is open again after the update. The
  onboarding checklist sits in the console shell until the first push. Offboarding produces the
  documented JSON bundle (`channex-pms-export/1`, sealed columns opened). While an account is closing,
  `ari.push` sends its rooms and no prices, `reconcile` compares nothing, and metering, invoices and
  plugin deliveries leave it out (`syncingOrgIds`); bookings are ingested and acknowledged as for
  everybody. `tenants.purge` lets go of the channels (`letGoOfChannels`, only where the account at the
  channel manager is the operator's) and then deletes tenant tables children-first from the
  foreign-key graph, leaving the audit chain and a tombstone; the certificate is the operator-log row.
- **Quotas** (`quotaCheck`, `assertQuota`): warnings from 80 %, throttling of reports, exports and
  bulk past a limit; `ari.push`, `booking.*`, `webhook.ingest` and `reconcile` are exempt by the
  type itself (QUOTA-1, property-tested). API request-rate and storage quotas are declared in the
  plan but not yet metered.
- **Billing** (`packages/core/src/platform`, `StripeBillingProvider`, `FakeBillingProvider`): the
  launch plans (starter, growth, scale) with marginal volume tiers, the priority-support add-on
  and an annual discount; nightly `usage_record` of active units (rooms of live properties),
  billed on the period peak; invoices built from the stored usage and kept with their draft
  (BILL-2); EU VAT with reverse charge and OSS; proration helper; dunning on days 3, 5, 7 then
  a 14-day grace (tests drive it with a fake clock); a billing outage leaves the invoice open and
  the tenant untouched (BILL-1). Self-service: plan choice, card through Stripe's hosted Card
  Element and a SetupIntent (`startCardSetup`), so the one 3-D Secure challenge a European card
  needs is answered at the desk and the invoices that follow are charged off-session. With Whop
  (`WhopBillingProvider`, ADR-0014) "Add a card" opens Whop's setup checkout tagged with the
  organization; Whop sends the host back to `/settings/billing?card=saved`, where the card saved
  for that organization is recorded (the Whop member becomes the customer reference) and each
  period's invoice, still our own draft, is charged off-session to it. A tenant whose customer
  reference belongs to another processor gets a new one and its old card is dropped. Invoices
  with an explainer, cancel at period end, export, leave. *Deferred:* invoice
  PDFs of our own (the provider's PDF link is shown), tax-id validation against VIES.
- **Support tooling** (§12.6): pre-granted time-boxed support access, impersonation approvals,
  the diagnostics bundle (config as set/absent, health, recent errors, request ids). The
  cross-cutting audit search stays the tenant audit page.
- **Plugins** (§12.7, ADR-0004): out-of-process signed webhooks with manifest, permission display,
  per-plugin cursor over the outbox, timeouts, exponential retries, a circuit breaker and a
  dedicated job (`plugins.deliver`), so a slow plugin never touches `ari.push`. Reference plugins
  `plugins/accounting-csv` and `plugins/slack-notify`; verification helpers in `@channex-pms/sdk`.
- **Operations** (§12.8): backup and restore scripts, the drills workflow (backup → restore on a
  server that has never seen the app, upgrade from the previous tag → rollback, `docker compose up`
  from the README followed by a backup, its restore and a sign-in), the security
  workflow (gitleaks, PAN scan, `pnpm audit`, SBOM, CodeQL) and k6 scenarios for the §13.7
  budgets. Version and request id are in the diagnostics bundle; the UI footer shows them from
  `PMS_VERSION` when set.

