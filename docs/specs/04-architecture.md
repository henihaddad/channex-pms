# 04 — Architecture

**Status:** `review` — revised 2026-08-21 to match the D3 stack decision (full-stack Next.js + worker; no separate api app in v1) and the owners/operations modules.

## 4.1 System context

```mermaid
flowchart LR
  subgraph Users
    STAFF[Staff console<br/>web + mobile web]
    GUEST[Guest: booking engine<br/>and stay portal]
    OPS[Platform operator]
  end

  subgraph Platform["Channex PMS"]
    WEB[Web app<br/>SSR + SPA]
    API[REST API<br/>+ authz + realtime gateway]
    WORK[Workers<br/>sync · automation · reports]
    DB[(PostgreSQL)]
    REDIS[(Redis<br/>queues · cache · locks)]
    OBJ[(Object storage<br/>photos · attachments · exports)]
  end

  subgraph External
    CHANNEX[Channex API<br/>+ webhooks]
    STRIPE[Payments<br/>Stripe / Channex payment app]
    MAIL[Email / SMS / push]
    OTA[(OTAs: Booking.com,<br/>Airbnb, Expedia, Agoda…)]
  end

  STAFF --> WEB --> API
  GUEST --> WEB
  OPS --> API
  API --> DB
  API --> REDIS
  API --> OBJ
  WORK --> DB
  WORK --> REDIS
  WORK -->|ARI push · mapping · messages| CHANNEX
  CHANNEX -->|webhooks: bookings, ARI,<br/>messages, sync errors| API
  CHANNEX <--> OTA
  WORK --> STRIPE
  WORK --> MAIL
```

## 4.2 Shape: modular monolith + workers

**Decision (ADR-0001): one deployable API application organised into strict
modules, plus a separate worker process. Not microservices.**

Why: the hard problems here are correctness (never lose a booking, never let ARI
drift) and contributor throughput, not independent scaling of thirty services. A
single Postgres transaction spanning "persist revision, recompute projection,
enqueue availability recalculation" removes an entire class of distributed bugs
that a small OSS team cannot afford to chase.

Modules — each owns its tables, exposes a typed service interface, and may not
import another module's internals:

| Module | Owns |
|---|---|
| `identity` | users, orgs, groups, grants, sessions, SSO |
| `authz` | permission catalogue, evaluation, policy tests |
| `properties` | property, content, policies, taxes, photos, rooms |
| `inventory` | room types, rate plans, availability, rates, restrictions, yield rules |
| `channels` | connections, adapter descriptors, mappings, health |
| `connectivity` | the provider port + Channex adapter + sync engine |
| `reservations` | bookings, revisions, projections, unmapped queue |
| `operations` | turnover tasks, crews, cleaner app, maintenance, blocks, access credentials; front-desk surfaces for hotel-kind |
| `billing_ops` | folios, charges, payments, invoices *(guest-facing money)* |
| `owners` | owners, agreements, statements, expenses, payouts, owner portal |
| `messaging` | threads, messages, templates, automation |
| `reviews` | reviews, responses |
| `insight` | reports, KPI aggregates, exports, saved views |
| `notify` | who is told what, their devices, choices and quiet hours ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)) |
| `audit` | append-only log, hash chain |
| `platform` | plans, subscriptions, quotas, operator console *(hosted service; v1)* |
| `plugins` | registry, installation, sandboxed execution |

Cross-module communication is **either** a direct typed call within a request
transaction **or** a domain event via the outbox — never a shared table read.

The escape hatch is deliberate: because modules communicate over interfaces and
events, any one of them can be extracted into its own service later without
rewriting callers. We just refuse to pay that cost on day one.

## 4.3 Ports and adapters

Domain code depends on interfaces; infrastructure implements them.

```ts
interface ConnectivityProvider {
  // provisioning
  ensureGroup(g: GroupSpec): Promise<ProviderRef>
  ensureProperty(p: PropertySpec): Promise<ProviderRef>
  ensureRoomType(rt: RoomTypeSpec): Promise<ProviderRef>
  ensureRatePlan(rp: RatePlanSpec): Promise<ProviderRef>

  // ARI
  pushAvailability(batch: AvailabilityBatch): Promise<PushResult>
  pushRatesAndRestrictions(batch: RestrictionBatch): Promise<PushResult>
  readAri(query: AriQuery): Promise<AriSnapshot>       // for drift detection

  // channels
  getAdapterDescriptor(code: string): Promise<AdapterDescriptor>
  testConnection(s: ConnectionSettings): Promise<TestResult>
  readChannelMappingOptions(s: ConnectionSettings): Promise<MappingOptions>
  createChannel(c: ChannelSpec): Promise<ProviderRef>
  checkReadiness(ref: ProviderRef): Promise<Readiness>
  setChannelActive(ref: ProviderRef, active: boolean): Promise<void>
  mapListing(ref: ProviderRef, m: ListingMapping): Promise<ProviderRef>       // Airbnb, with its markup
  setMarkup(ref: ProviderRef, changes: MarkupChange[]): Promise<RemoteMapping[]>   // spec 07 §7.4b
  setListingPricing(ref: ProviderRef, mapping: string, next: ListingPricing): Promise<ListingPricing>

  // reservations
  listBookingRevisions(cursor?: string): Promise<BookingRevisionPage>
  ackBookingRevisions(ids: string[]): Promise<void>
  getBooking(ref: ProviderRef): Promise<BookingPayload>
  reportBooking(ref: ProviderRef, report: BookingReport): Promise<void>       // no-show, invalid card

  // messaging + reviews
  listThreads(q: ThreadQuery): Promise<ThreadPage>
  sendMessage(m: OutboundMessage): Promise<ProviderRef>
  uploadAttachment(a: AttachmentUpload): Promise<ProviderRef>
  closeThread(ref: ProviderRef, reason: CloseReason): Promise<void>
  listReviews(q: ReviewQuery): Promise<ReviewPage>
  respondToReview(ref: ProviderRef, body: string): Promise<void>
}
```

Also ported: `PaymentProvider`, `Mailer`, `WebPush`, `ObjectStorage`,
`SearchIndex`, `GeoLookup`.

Three implementations of `ConnectivityProvider` ship in-repo:

1. **`ChannexProvider`** — production.
2. **`ChannexStagingProvider`** — same code, `staging.channex.io`, used for the
   PMS certification tests.
3. **`FakeProvider`** — an in-memory simulator that models the behaviours that
   actually break us: `429`s, out-of-order webhooks, duplicate revisions,
   partially-valid ARI batches, unmapped bookings, thread assignment races. The
   entire test suite and the demo seed run against it, so contributors need no
   Channex account to work on the platform.

## 4.4 Request and event flows

### Inbound: an OTA booking

```mermaid
sequenceDiagram
  participant CX as Channex
  participant API as API (webhook endpoint)
  participant DB as Postgres
  participant Q as Queue
  participant W as Worker
  participant UI as Staff UI

  CX->>API: POST /webhooks/channex (booking_new)
  API->>API: verify secret header + source IP
  API->>DB: INSERT inbound_webhook (dedupe_key) 
  API-->>CX: 200 OK (fast, under 100ms)
  API->>Q: enqueue process_webhook
  W->>Q: dequeue
  W->>CX: GET booking revisions feed (pull current state)
  W->>DB: BEGIN
  W->>DB: INSERT booking_revision (system_id unique)
  W->>DB: UPSERT booking projection + rooms + days + guest
  W->>DB: INSERT outbox_event booking.revision_applied
  W->>DB: COMMIT
  W->>CX: POST /ack (revision ids)
  W->>Q: fan-out: recalc availability · notify.look · message-thread link · KPI
  Q-->>UI: notice on the open page, else on the phone (spec 09 §9.11)
```

Non-negotiables in this flow:

- **Acknowledge the HTTP request before doing work.** A slow webhook handler
  causes retries and duplicates.
- **Persist before working on it.** What a notice is about is stored first, a booking's message
  together with what we read in it (sealed, [13 §13.3](./13-nfr-security-compliance.md#133-privacy-gdpr-and-equivalents)). A parse bug must never lose data.
- **Treat the webhook as a trigger, not as truth** — Channex documents that
  webhooks can arrive out of order, so we always pull current state.
- **Ack only after the transaction commits.** Channex stops re-serving an
  acknowledged revision; acking early is how bookings vanish.

### Outbound: a rate change

```mermaid
sequenceDiagram
  participant UI as Calendar UI
  participant API as API
  participant DB as Postgres
  participant Q as Queue (per-property)
  participant W as Sync worker
  participant CX as Channex

  UI->>API: PATCH /rate-days (bulk cells)
  API->>DB: BEGIN · authz · validate · write RateDay(desired) · sync_state=pending
  API->>DB: INSERT outbox_event ari.changed · INSERT audit_log
  API->>DB: COMMIT
  API-->>UI: 200 + optimistic state (cells show "pending")
  W->>Q: dequeue coalesced ARI job for property
  W->>DB: read all pending cells, compress into date ranges
  W->>CX: POST /api/v1/restrictions (batched values[])
  CX-->>W: 200 (with per-entry warnings) | 422 | 429
  W->>DB: sync_state=synced + synced_* mirror, or sync_state=failed + reason
  W-->>UI: realtime cell state update
```

## 4.5 Queues

Redis-backed (BullMQ), all jobs idempotent, all with a `dedupe_key`.

| Queue | Concurrency | Notes |
|---|---|---|
| `webhook.ingest` | high | Tiny, fast, never calls Channex synchronously. |
| `ari.push` | **1 per property** | Serialised per property so pushes cannot race. Changes made before a push leaves share it ([05 §5.4.1](./05-channex-integration.md#541-pipeline)). |
| `booking.process` | medium | Revision application + ack. `booking.compare` runs here too: every hour at :50 for the listings that need it, for all of them at 02:50 ([05 BK-11](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)). |
| `booking.ack_sweep` | 1 | Safety net: re-ack anything unacked after 5 min. |
| `messages.sync` | medium | Thread/message pull, send retries. |
| `automation.run` | medium | Scheduled guest messaging, yield rules. |
| `reconcile.ari` | low | Comparing a property's calendar with the channel's: every night, on request, and when a webhook reports a change that was not ours ([05 §5.4.6](./05-channex-integration.md#546-drift-detection-and-reconciliation)). |
| `reports.build` | low | Aggregate rollups and reports by email: `reports.scheduled` runs every hour and sends those whose morning has come where the property is ([11 §11.3](./11-dashboards-and-analytics.md#113-report-catalogue) REP-6). |
| `system` | low | What runs on the clock, such as `availability.recount` (03:10, every place counted again, [05 §5.4.2](./05-channex-integration.md#542-availability-is-derived-not-typed)), and the calls below. Also the net under the other queues: `ari.sweep` (every five minutes) and `events.sweep` (every fifteen). |
| `notify.deliver` | high | Who has to be told what, then pushes and mails ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)). |
| `dlq.*` | — | Dead letters, operator-visible and replayable from the UI. |

**Calls somebody waits for** go through the outbox to the `system` queue, first in line and tried
again for about half an hour when the other side cannot be reached: `payment.refund` and
`payout.execute` (processor, bank), `guest.confirmation` and `account.mail` (letters,
[09 §9.5a](./09-messaging-and-inbox.md)), `channel.report` (a no-show or a
card that does not work, to Booking.com), `listing.fees` and `channel.markup` (what a channel
charges on top of our prices, [07 §7.4b](./07-channels-and-mapping.md)). Each keeps the outcome in
a table of its own, so a page can say "on its way", "done" or "refused, because …".

**Nothing disappears between the outbox and a queue.** An event a queue refuses is logged and does
not hold up the ones behind it; every event is tried as often as its queue allows (`TRIES`,
`packages/jobs/src/worker/route.ts`), with a doubling wait. What an event written by a job asks for
is taken up right after that job, not at the next tick.

**And what disappeared all the same is found.** A worker can be killed and a queue can be emptied, so
two sweeps read the database and not the queue. `ari.sweep` asks again for the push of nights that
still wait ([05 §5.4.6](./05-channex-integration.md#546-drift-detection-and-reconciliation)).
`events.sweep` sends a booking event of the last 24 hours again when somebody who has to follow it
(`FOLLOWERS`: availability, cleaning, door codes) has not done so 15 minutes later; whoever has
followed it already passes over it.

**A job for every organization** goes through them one after the other (`eachOrg`): trouble at one
holds up nobody behind it. That one is tried once more at the end, when a deadlock or a lost
connection is over, and then logged with its id as `<job>.failed`; only when it was trouble at every
one has the job failed. Work by listing, hold, statement or payout goes the same way (`oneByOne`).

**"Look at this again" is asked for once, and never dropped.** Prices that changed, a channel that
has news: one event is enough for all that happened before somebody looks, so an asking that still
waits in the outbox is shared (`enqueueCoalesced`). One that has left is not shared: whoever took it
may have read the old state already. The shared event stays locked until the change it stands for is
committed, and the publisher passes over locked rows, so it cannot leave too early. A window of time
("one push every three seconds") must not be used for this: what falls into the window behind a push
that has left is lost.

**Priority rule:** anything that can lose money (booking ingest, ack, ARI push)
outranks anything cosmetic (reports, thumbnails). Under saturation we shed
report jobs, never sync jobs.

## 4.6 Multi-tenancy enforcement

Defence in depth, because a cross-tenant leak is the one bug that ends the project:

1. **Postgres row-level security** on every tenant table, keyed on `org_id` from a
   session variable set per transaction. The connection takes on the role `pms_app` for that,
   which owns nothing and passes no policy. As itself it signs people in and looks for
   organizations with something to do; on a server whose owner is a role like any other,
   `packages/db/rights.sql` lets it, and changes nothing for `pms_app`.
2. **A repository layer** that refuses to build a query without a tenant context.
3. **A CI test** that enumerates routes and asserts each rejects a foreign-tenant
   ID with `403`/`404`.
4. **Object storage keys** prefixed `org/{org_id}/…` with signed, short-lived URLs.
5. **Per-tenant encryption keys** for the PII and credentials columns.

## 4.7 API surface

- **REST, versioned by path** (`/v1/…`), JSON, `application/problem+json` errors.
  We choose REST over GraphQL: it caches, it is trivial to consume from a shell
  script, and it keeps authorisation checks on obvious boundaries.
- **Cursor pagination** everywhere (`?cursor=&limit=`, max 200).
- **Idempotency:** all unsafe endpoints accept `Idempotency-Key`.
- **Optimistic concurrency:** `ETag`/`If-Match` on entities; ARI cell writes carry
  a client-side `expected_version` so two revenue managers editing the same
  weekend get a conflict, not a silent overwrite.
- **Our own outbound webhooks** so third parties can build on us, with the
  signing we wish we had received: `X-Signature: sha256=…` HMAC over the raw
  body, plus timestamp and replay window.
- **OpenAPI 3.1 generated from code**, published, and used to generate the TS
  client the web app itself consumes. Dogfooding keeps it honest.
- **Realtime:** WebSocket (SSE fallback) channels scoped
  `org:{id}:property:{id}:{topic}` for calendar cells, inbox, booking feed,
  sync/channel health.

## 4.7a API keys and the operations API

*Persona: the host who runs the business through Claude ([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)), and any script.*

- **Authentication.** `Authorization: Bearer otab_…` on any `/api/v1` route.
  `withPermission` resolves the key before looking for a session: its SHA-256 goes to the
  `SECURITY DEFINER` function `resolve_api_key` (migration `0030_api_key_resolver`), which
  returns the organization, key and service account and stamps `last_used_at` at most once
  a minute in the same round trip. The request then runs in that organization's tenant
  transaction with the service account's grants, evaluated by the same engine as a person's;
  no step-up ([02 §2.8](./02-personas-and-rbac.md#28-service-accounts)); audit
  `surface = api`. Unknown, revoked or expired: `401 invalid_api_key`.
- **Operations.** What a host does every day is described once, in
  `apps/web/src/server/agent/ops.ts`: permission, scope, input schema (Zod), code. The REST
  route and the MCP tool are two doors onto the same operation; each REST route is a
  one-line `withPermission.route("<permission>", restOptions(op), …)`, and a unit test
  checks that the route's literal permission is the op's own. Writes that change a property
  take its `propertyId` and are scoped to that property.

  | Method and path | Permission | MCP tool |
  |---|---|---|
  | `GET /api/v1/today` | `booking:read` | `get_today` |
  | `GET /api/v1/properties/inventory` | `property:read` | `list_properties` |
  | `GET /api/v1/ari/calendar?firstNight&lastNight&propertyId` (≤ 62 nights; `available` is what guests can book, `heldBack` the free rooms the booking rules keep and why) | `ari:read` | `get_calendar` |
  | `PUT /api/v1/ari/prices` | `ari:update_rate` | `set_prices` |
  | `PUT /api/v1/ari/availability` (open/close = stop-sell) | `ari:update_restriction` | `set_availability` |
  | `PUT /api/v1/ari/min-stay` | `ari:update_restriction` | `set_min_stay` |
  | `GET /api/v1/ari/booking-rules?propertyId` (how late and how far ahead guests may book, nights between stays, rooms for direct guests, the first and last night on offer) | `yield_rule:read` | `get_booking_rules` |
  | `PUT /api/v1/ari/booking-rules` (says what the rules would close and open unless `confirm`) | `yield_rule:update` | `set_booking_rules` |
  | `GET /api/v1/pricing/suggestions?propertyId&firstNight&lastNight` | `yield_rule:read` | `get_price_suggestions` |
  | `GET /api/v1/pricing/explain?propertyId&ratePlanId&date` (every change of the night in thirteen months, with who or what made it, and what smart pricing thinks of its price; [06 CAL-8](./06-inventory-and-rates.md)) | `ari:read` | `explain_price` |
  | `POST /api/v1/pricing/put-back` (one of those changes, for a `night` or as a whole; says what would go back unless `confirm`) | `ari:update_rate` | `put_prices_back` |
  | `POST /api/v1/pricing/apply` | `ari:update_rate` | `apply_price_suggestions` |
  | `PUT /api/v1/pricing/settings` (mode, strategy, limits) | `yield_rule:update` | `set_smart_pricing` |
  | `GET /api/v1/opportunities?propertyId&kind&limit` (what is worth doing next, with what it can bring at most and, for a guest who could stay on, the message; [11 §11.8](./11-dashboards-and-analytics.md#118-opportunities)) | `ari:read` | `list_opportunities` |
  | `POST /api/v1/opportunities/take` (one of them, by `opportunityId`; 409 `opportunity_changed` when the calendar has moved since) | `ari:update_restriction` | `take_opportunity` |
  | `POST /api/v1/ari/bulk/{id}/undo?propertyId` (takes back any change of prices or stay rules, by the `undoId` it returned) | `ari:bulk_execute` | `undo_change` |
  | `GET /api/v1/pricing/fees?propertyId` (fees, discounts, taxes of direct stays; whether Airbnb has the same; per channel what it adds, what it keeps and the markup that covers it) | `yield_rule:read` | `get_fees` |
  | `PUT /api/v1/pricing/fees` (taxes also need `tax:manage`, `sameOnAirbnb` also `channel:update_settings`; a channel named in `channelMarkups` is told at once) | `yield_rule:update` | `set_fees` |
  | `GET /api/v1/reservations` (views, filters, `q`) | `booking:read` | `list_reservations` |
  | `GET /api/v1/reservations/{id}` (with when the guests come, what they asked for and on which terms they booked, [05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop); `guest` with who they are here; `payments` with what came in and what is still to come, for `folio:read`) | `booking:read` | `get_reservation` |
  | `GET /api/v1/pricing/quote` (what a direct stay costs, all in, and what stands in the way; `guestOfLinkedCalendar` when a linked site has a guest on exactly these nights) | `ari:read` | `quote_stay` |
  | `POST /api/v1/reservations` (direct booking, priced like the website; `expectedAt`, `askedFor`, `guestId` for a guest on file; 409 `guest_not_wanted` with the reason unless `evenIfNotWanted`) | `booking:create` | `create_reservation` |
  | `GET /api/v1/money-due?propertyId&limit` (who should have paid by now, whose turn it is and why, and money to give back; [11 §11.5b](./11-dashboards-and-analytics.md#115b-the-financials-page)) | `folio:read` | `list_money_due` |
  | `POST /api/v1/reservations/{id}/ask-to-pay` (one letter about all that is due; 409 with the reason when they can't be asked, or were today; [10 PAY-13](./10-booking-engine.md#104d-collecting)) | `folio:update` | `ask_guest_to_pay` |
  | `PUT /api/v1/reservations/{id}/arrival-time` (when the guests come, `expectedAt` "HH:MM" or null; agrees nothing) | `note:create` | `set_arrival_time` |
  | `POST /api/v1/reservations/{id}/cleaner-notes` ([08 OPS-19](./08-operations-and-turnover.md#86-the-turnover-board)) | `note:create` | `tell_cleaners` |
  | `GET /api/v1/guests?q&show&sort&limit&offset` ([08 §8.12](./08-operations-and-turnover.md#812-guests)) | `booking:read` | `find_guests` |
  | `GET /api/v1/guests/{id}` (stays, notes, reviews, whether they are wanted back; no address and no number) | `booking:read` | `get_guest` |
  | `GET /api/v1/guests/{id}/contact` (audited) | `booking:read_pii` | `get_guest_contact` |
  | `POST /api/v1/guests/{id}/notes` | `note:create` | `add_guest_note` |
  | `PUT /api/v1/guests/{id}/do-not-host-again` (`doNotHostAgain`, `why`) | `booking:modify` | `set_do_not_host_again` |
  | `POST /api/v1/reservations/{id}/room` (a room of the same type, by its name) | `booking:assign_unit` | `assign_room` |
  | `POST /api/v1/reservations/{id}/dates` (direct only; quotes everything the guest pays, now and after, unless `confirm`; `totalMinor` is everything the guest pays, `sendConfirmation` mails them the new dates) | `booking:modify` | `change_reservation_dates` |
  | `POST /api/v1/reservations/{id}/hours` (an agreed arrival or departure hour) | `booking:modify` | `agree_hours` |
  | `POST /api/v1/reservations/{id}/cancel` (direct only; `waiveFee`, `sendConfirmation`) | `booking:cancel` | `cancel_reservation` |
  | `GET /api/v1/double-bookings` ([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)) | `booking:read` | `list_double_bookings` |
  | `GET /api/v1/reservations/{id}/places` ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)) | `booking:read` | `find_other_places` |
  | `POST /api/v1/reservations/{id}/move` (another type or property: `roomTypeId`, or `back`; the answer has the message for the guest) | `booking:modify` | `move_reservation` |
  | `POST /api/v1/combined-listings` (`dryRun` by default, [06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)) | `room_type:update` | `combine_listings` |
  | `GET /api/v1/requests?filter=waiting\|answered` (Airbnb guests who ask first: what it is worth, whether the nights are free, the minutes left) | `booking:read` | `list_booking_requests` |
  | `POST /api/v1/requests/{id}/answer` (final on Airbnb, so nothing is sent without `confirm`; `totalMinor` for an offer) | `booking:modify` | `answer_booking_request` |
  | `GET /api/v1/conversations?filter=needs_reply\|all…` | `message:read` | `list_conversations` |
  | `GET /api/v1/conversations/{id}` (audited; a message names its photos and files, each with its address) | `message:read` | `read_conversation` |
  | `GET /api/v1/attachments/{id}` (a photo or a document out of a conversation, as the file itself) | `message:read` | |
  | `POST /api/v1/reservations/{id}/conversation` (opens it for a guest who has not written yet) | `message:send` | `start_conversation` |
  | `POST /api/v1/conversations/{id}/messages` (now, or at `sendAt`; `askedToStayLongerFor` when it asks the guest of an opportunity to stay on) | `message:send` | `send_message` |
  | `POST /api/v1/messages/{id}/cancel` (a reply still waiting) | `message:send` | `cancel_message` |
  | `POST /api/v1/conversations/{id}/problems` (opens a repair) | `maintenance:create` | `report_problem` |
  | `POST /api/v1/conversations/{id}/notes` | `message:send` | `add_note` |
  | `POST /api/v1/conversations/{id}/automatic-answer` (`what`: `stop`, `resume`, `by_hand`, `by_itself`; 409 when it has gone out or somebody has answered; [09 §9.2b](./09-messaging-and-inbox.md#92b-answers-that-go-out-by-themselves)) | `message:send` | `hold_automatic_answer` |
  | `GET /api/v1/answers?propertyId&questions` (what each property answers by itself, how the last 30 days went and why, what is written nowhere, the last questions; [09 §9.2c](./09-messaging-and-inbox.md#92c-seeing-it-before-it-is-switched-on-and-afterwards)) | `message:read` | `get_automatic_answers` |
  | `PUT /api/v1/answers` (one property; plays the last 30 days with these rules unless `confirm`; `standingAnswers` also needs `template:manage`) | `automation:manage` | `set_automatic_answers` |
  | `GET /api/v1/answers/try?propertyId&text&asker` (what a guest who writes this now would get; nothing is sent or kept) | `template:read` | `try_automatic_answer` |
  | `PUT /api/v1/properties/{id}/guide` (a line below what a section says, or `instead` of it; shows how it would read unless `confirm`; [10 §10.6b](./10-booking-engine.md#106b-guest-guide)) | `property:publish_content` | `write_in_guide` |
  | `GET /api/v1/reviews?filter=needs_reply\|all` | `review:read` | `list_reviews` |
  | `POST /api/v1/reviews/{id}/reply` | `review:respond` | `reply_to_review` |
  | `GET /api/v1/reports` (the ones this key may read) | `report:read` | `list_reports` |
  | `GET /api/v1/reports/{id}/rows?period\|firstDay&lastDay&propertyId&sort&limit` ([11 §11.3](./11-dashboards-and-analytics.md#113-report-catalogue)) | `report:read`, and the report's own | `run_report` |
  | `GET /api/v1/cleans?firstDay&lastDay&propertyId&filter=all\|open` (a week unless asked otherwise; for a clean without anybody, who suits it and why; when the next guests come and what the cleaner was told about them; at which properties somebody cleans regularly) | `turnover:read` | `list_cleans` |
  | `GET /api/v1/cleans/{id}` (one clean in full: the list as far as it is ticked, the photos, what was found broken, who could not and why, when each thing happened) | `turnover:read` | `get_clean` |
  | `POST /api/v1/cleans` (one more clean, in a room by its name; without `cleanerId` it is for whoever cleans there regularly) | `turnover:assign` | `add_clean` |
  | `POST /api/v1/cleans/{id}/assign` (`cleanerId`, or null for nobody) | `turnover:assign` | `assign_clean` |
  | `POST /api/v1/cleans/{id}/skip` (no clean needed; `needed: true` puts it back) | `turnover:assign` | `skip_clean` |
  | `PUT /api/v1/properties/{id}/regular-cleaner` (`cleanerId`, or null: whose new cleans of a property are theirs by themselves, spec 08 CLN-2) | `turnover:assign` | `set_regular_cleaner` |
  | `GET /api/v1/repairs?propertyId&filter=open\|all` | `maintenance:read` | `list_repairs` |
  | `POST /api/v1/repairs` (`assignTo` also needs `maintenance:assign`, `offSale` also `block:manage`) | `maintenance:create` | `open_repair` |
  | `POST /api/v1/repairs/{id}` (who, what was done, the cost and whether the owner pays, fixed; only what is given changes) | `maintenance:update` | `update_repair` |
  | `GET /api/v1/channels` | `channel:read` | `list_channels` |
  | `GET /api/v1/channels/calendars?propertyId` (sites linked by their calendar only, both directions, and the listings one can be linked to, [06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)) | `channel:read` | `list_calendar_links` |
  | `POST /api/v1/channels/calendars` (reads the address and says what it would close here; `confirm` links it and answers with the address the host pastes there) | `channel:create` | `add_calendar_link` |
  | `GET /api/v1/sync-health` | `ari:read` | `get_sync_health` |
  | `GET /api/v1/channels/airbnb/connect-link?propertyId` | `channel:read` | `connect_airbnb` |
  | `GET /api/v1/channels/airbnb/listings?connectionId` (reads Airbnb live) | `channel:read` | `list_airbnb_listings` |
  | `POST /api/v1/channels/airbnb/import` (organization scope: may create the property) | `channel:create` | `import_airbnb_listing` |
  | `POST /api/v1/channels/{id}/activate` | `channel:activate` | `activate_channel` |
  | `POST /api/v1/channels/{id}/pause` | `channel:deactivate` | `pause_channel` |
  | `POST /api/v1/channels/{id}/resume` | `channel:activate` | `resume_channel` |
  | `POST /api/v1/channels/{id}/earlier-reservations` (asks the channel; the reservations follow) | `channel:activate` | `load_earlier_reservations` |

  `run_report` answers "how was last month?" with the same rows and totals as the page, so an
  assistant does not add reservations up by itself. Every column says its unit (minor units of the
  row's currency, basis points, minutes), totals come per currency, `countedAs` says what is in the
  numbers, and `link` is the page to show the host. What a page would quietly correct (a day that
  does not exist, a column the report does not have) is refused here with what is allowed. The same
  report as a file is `GET /api/v1/reports/{id}.xlsx`, `.csv` or `.pdf` (`export:execute`).

  The channel operations (added 2026-11-11) let the assistant run the whole Airbnb path.
  Airbnb's consent is the one step it cannot take: `connect_airbnb` returns a console link
  (`/channels/airbnb/connect`, so a lapsed session signs in first) that the host opens in their
  browser; it starts the CH-5 authorisation under the host's own session, so the key never
  needs `channel_account:manage`. `list_airbnb_listings` shows every listing on the account,
  which property links it and with what connection state, and the closest property by name.
  `import_airbnb_listing` is the console's match-or-create import (shared code,
  `server/airbnb.ts`) for one listing. It lands on the organization rather than one property
  (`orgWide`), as only what is said about a guest does besides; a new property is provisioned by the
  worker, so
  `activate_channel` answers "still being set up, try again in a minute" until the property
  and its plans exist on the channel manager. The connection tools take `propertyId` with the
  connection id, and refuse a connection of another property, so a key scoped to one property
  cannot reach another.

  A guest is a person, not a stay: `find_guests` finds them by a name, a whole address or number, a
  country or a reservation code, and by a part of an address or number only for a key that may read
  them. Their address and number have an operation of their own, so that an answer never carries them
  unasked and each look is written down. Joining two guests, writing down that somebody wants no news,
  and erasing somebody have no operation: they are said by a person, on the guest's page
  (`guest:erase` is one of the permissions a key can never hold).

  Range edits take `firstNight` and `lastNight`, both included, because that is how a host
  says it; core `nightRange` turns them into the half-open `DateRange` (rule 5), refuses
  more than 366 nights or 2,000 cells rather than truncating, and the edits go through the
  calendar's own path (`applyCellEdits`: version check, undo record, push queue) with source
  `manual`, so a rate import never overwrites what the host's assistant set. Money is
  integer minor units (`priceMinor`, `totalMinor`). A reservation's `totalMinor` is everything the
  stay costs the guest, fees, extras and taxes inside, whoever collects it; `balanceMinor` is what
  the guest still owes the host, which is nothing where the channel took the money. Until 2026-12-28
  `totalMinor` was the nights alone and `balanceMinor` only what the daily close had posted. A guest message goes out through the
  same queue as the console's composer (the channel, or email for a direct booking); an
  internal note needs `message:send` here (the console's note composer sits under
  `message:read`) so a read-only key never writes. Reading a conversation does not mark it
  read for the team. It also says what the inbox knows (spec 09 §9.2a): under `open`, each
  question with the guest's sentence, the fact from the calendar, the booking or the guide,
  the possible answers in the guest's language, whether the host has to decide, the whole
  reply already written, and whether an answer goes out by itself and when, or why it is left to a
  person, so the assistant answers from facts and not from a guess. A promise
  is its own call: `agree_hours` moves the cleaning and the door code, `report_problem` opens
  the repair. A door code is never in an answer to a key ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)):
  the fact says that the door knows one, and no reply is written with it. `sendAt` keeps a reply until its moment, and holds it back when the guest writes
  first unless `holdIfGuestWrites` is false. Searching reservations by `q` finds what the console's
  search finds ([08 §8.1](./08-operations-and-turnover.md#81-reservation-list)). The existing per-cell routes
  (`PATCH /api/v1/ari/rates`, `/restrictions`, `POST /api/v1/ari/bulk`, `GET
  /api/v1/ari/grid`, `GET|POST /api/v1/properties`) stay as they were. The OpenAPI document
  lists the operations from the same table; `@channex-pms/sdk` has a method for each, which a
  test checks against the table.
- **Settings → Connect Claude & API** (`/settings/api`): create a key (name, access level,
  Read only preselected so a new key can change nothing until someone chooses more), shown once
  with a copy button; the list shows name, access, visible prefix, created, last used and
  creator, with Revoke, which asks first and names the key and its prefix; and how to connect
  Claude Code, Claude Desktop, claude.ai and curl, with copy buttons, built on
  `NEXT_PUBLIC_APP_URL` and filled with the new key right after creation. Until a key exists the
  snippets that need one show `YOUR_KEY` and their Copy button is disabled ("Create a key first").
- **Decision (2026-11-10): writes execute directly while the product is in test.** No preview
  or confirm step between the assistant and the calendar, the inbox or a booking: what
  Claude calls happens, permission-checked and audited, as if the host had clicked it. The
  MCP tools carry `readOnlyHint`/`destructiveHint` annotations so the client asks the person
  before a destructive one, and the server instructions tell the model to act only on the
  host's request. A preview mode (dry run returned to the model, a person confirms in the
  console) is the candidate for general availability. Where a change is hard to see through or
  cannot be taken back (booking rules, a stay's dates, an answer to an Airbnb request, combined
  listings, the calendar of another site, answers that go out without a person, a line in the guest
  guide), the operation first answers with what it would do, and does it when it is called
  again with `confirm: true` (`dryRun: false` for combined listings). A call that only asked is
  not in the activity log: nobody has done anything.

## 4.7b MCP server for AI assistants

*Persona: the host who runs the business through Claude.*

- **Endpoint** `POST /api/mcp`: the Model Context Protocol over Streamable HTTP, stateless
  (a fresh `McpServer` and `WebStandardStreamableHTTPServerTransport` per request from
  `@modelcontextprotocol/sdk`, JSON responses, no session id). Auth: `Authorization: Bearer
  otab_…`; for clients that cannot send a header (a claude.ai custom connector without
  OAuth), the key may be the last path segment, `/api/mcp/<key>`. That URL is a secret and
  the settings page says so in red. No key, or a dead one: `401 invalid_api_key` with
  `WWW-Authenticate: Bearer`. The route is `publicRoute("mcp")` because the transport itself
  carries no permission; the key is resolved once per request and every tool runs inside
  `withPermission` as that key, so permission, scope, audit (`surface = mcp`) and tenant
  isolation are exactly the REST path's. The 401 carries `WWW-Authenticate: Bearer
  realm="otabridge", resource_metadata="<app>/.well-known/oauth-protected-resource/api/mcp"`
  (plus `error="invalid_token"` when a bearer was sent), which starts the sign-in below.
- **Tools** are the operations of §4.7a, one each, with descriptions written for the model
  (ids come from `list_properties` and `get_today`; money in minor units; dates YYYY-MM-DD).
  A refusal is a tool result with `isError: true` that names the missing permission, the
  key's access level and the level that would allow it, so the model can tell the host what
  to change, never a protocol error. Validation and domain errors come back the same way.
- **Sign in with OTAbridge** (OAuth 2.1, the MCP authorization spec of 2025-06-18). OTAbridge
  is both the resource server and the authorization server; the issuer is
  `NEXT_PUBLIC_APP_URL`. Rules in `@pms/core` (`agent/oauth.ts`), endpoints in
  `apps/web/src/server/oauth.ts` behind `publicRoute("oauth")` adapters.
  - *Discovery.* `GET /.well-known/oauth-protected-resource` and
    `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728): `resource` =
    `<app>/api/mcp`, `authorization_servers` = [`<app>`], `bearer_methods_supported`
    [`header`], `scopes_supported` [`mcp`]. `GET /.well-known/oauth-authorization-server`
    (RFC 8414): authorization, token, registration and revocation endpoints; response type
    `code`; grants `authorization_code`, `refresh_token`; PKCE `S256` only; client
    authentication `none` (public clients), `client_secret_post` or `client_secret_basic`;
    `authorization_response_iss_parameter_supported`. Both are rewrites (next.config.ts) onto
    `/oauth/metadata/*`. Metadata, registration, token and revocation answer CORS (`*`).
  - *Registration* `POST /oauth/register` (RFC 7591, JSON): redirect URIs must be `https`, or
    `http` on `localhost`/`127.0.0.1`/`[::1]` (desktop and CLI clients); no fragment, no
    credentials, at most ten; no allowlist of hosts (`https://claude.ai/api/mcp/auth_callback`
    and `https://claude.com/api/mcp/auth_callback` pass the rule like any other). Returns
    `client_id` (`otab_client_…`), and a `client_secret` only for a client that asked for a
    secret-based method (stored as its SHA-256). At most 20 registrations per address per
    hour (429). Table `oauth_client` (global).
  - *Authorization* `GET /oauth/authorize`, a page in the sign-in layout. An unknown
    `client_id` or a `redirect_uri` that is not exactly a registered one (a loopback URI may
    change port, OAuth 2.1 §8.4.2) shows an error and never redirects. Otherwise protocol
    errors go back to the client: `response_type` must be `code`, `code_challenge` with
    `code_challenge_method=S256` is required, `resource` (RFC 8707), when sent, must be
    `<app>/api/mcp` (`invalid_target`). `state` is echoed whenever sent; it is optional,
    because PKCE carries the CSRF protection and some SDK clients omit it. Not signed in: the
    proxy (or the page) sends the person to `/login?next=…` and back; the login and two-factor
    forms follow `next` only when it is a same-site path. The consent screen names the client
    and its redirect host ("Claude (claude.ai)", or "on this computer" for loopback), lets the
    person pick the organization (only those where they hold `api_key:create`) and the access
    level (the four of §4.7a, Full access preselected). Approve is
    `withPermission("api_key:create")` in the picked organization (the `org` option of
    `withPermission`, a person only; membership is still the grant check): it creates a
    service account named after the client with the level's permissions narrowed to the
    approver's own, the consent row `oauth_grant` (org-scoped, RLS), and a single-use code
    (`otab_oac_…`, SHA-256 at rest, 5 minutes, table `oauth_code`, global) bound to client,
    redirect URI, PKCE challenge, resource and service account; the browser then goes to
    `redirect_uri?code&state&iss`. Deny goes to `redirect_uri?error=access_denied&state&iss`.
  - *Token* `POST /oauth/token` (form-encoded). `authorization_code`: the code is consumed
    atomically on first presentation; then client, redirect URI, expiry, resource and
    `BASE64URL(SHA256(code_verifier)) = code_challenge` are checked. Any failure is
    `invalid_grant` and withdraws the consent (the code is burned); a second presentation is a
    replay and also revokes every token the first one issued. Success returns `access_token`
    (`otab_oat_…`: an `api_key` row with `expires_at` one hour on, so `resolve_api_key` and
    `withPermission` take it unchanged), `token_type` `Bearer`, `expires_in` 3600,
    `refresh_token` (`otab_ort_…`, SHA-256 at rest, 60 days, table `oauth_refresh_token`,
    global) and `scope` `mcp`, with `Cache-Control: no-store`. `refresh_token`: one-time
    rotation; a rotated token presented again revokes the connection (OAuth 2.1 §4.3.1).
    Errors are RFC 6749 JSON; an unknown client or a bad secret is `401 invalid_client`.
    Issuing a token clears that connection's expired access tokens.
  - *Audience.* An access token is for the MCP server only (RFC 8707): `/api/v1` answers
    `401 invalid_api_key` to one, and `/api/mcp/<key>` refuses one in the path (tokens never
    travel in a URL).
  - *Revocation* `POST /oauth/revoke` (RFC 7009): a refresh token ends the whole connection, an
    access token ends itself; unknown tokens and another client's tokens get the same 200.
  - *Settings → Connect Claude & API › Connected apps*: name, access, connected on, last used,
    approved by, and Disconnect (`withPermission("api_key:revoke")`, confirmed first), which revokes the consent, the
    service account and its grant, every access token and every refresh token at once. The
    connections' access tokens are not listed as keys. The activity log reads "via Claude
    (claude.ai)" (the audit actor carries `via: "app"`); a refused tool tells the model to
    disconnect and connect again with the access that would allow it.
- **Connecting.** claude.ai (recommended): Settings → Connectors → custom connector with
  `<app>/api/mcp`, then sign in and approve. Claude Code: `claude mcp add --transport http
  otabridge <app>/api/mcp --header "Authorization: Bearer <key>"`. Claude Desktop:
  `mcp-remote` in `claude_desktop_config.json` with the header from an environment variable.
  The key-in-URL form `<app>/api/mcp/<key>` stays, documented as a fallback only.

## 4.8 Deployment topology

| Target | Contents |
|---|---|
| **Docker Compose** (default, self-host) | `web`, `worker`, `migrate`, `postgres`, `redis`, `caddy` (ADR-0002: no separate `api` app). One `.env`, one command, seedable demo data. |
| **Helm chart** (portfolio / SaaS) | Separately scaled `web` and `worker` deployments, HPA, managed Postgres/Redis/S3, external secrets. |
| **Single-container demo** | For evaluation only; SQLite is explicitly *not* supported — the ARI model needs Postgres. |
| **Cloudflare Workers** (hosted service, ADR-0008, ADR-0013) | `apps/web` built with vinext (Vite) on the custom domain `app.otabridge.com`, placed next to the database (`aws:eu-central-1`, Frankfurt), `apps/worker-cf` on Queues + Cron Trigger + a Durable Object lease, Neon Postgres in AWS eu-central-1 (Frankfurt, since 2026-12-03) behind Hyperdrive, Resend for mail. Same packages, no Redis; realtime polls. The jobs Worker is pinned next to the database (`placement.region` = `aws:eu-central-1`) and runs its cron and queue work through its own placed fetch handler (ADR-0012). |

Configuration is environment variables only (12-factor), validated at boot with a
schema; the process refuses to start on invalid config rather than failing at 3am.
Migrations run as an explicit job, never implicitly on boot.

## 4.9 Observability

- **OpenTelemetry** traces across HTTP → queue → provider call. A trace ID is
  shown in the UI on every error so a hotelier can paste it into an issue.
- **Metrics that matter** (all labelled by property):
  `ari_push_latency_seconds`, `ari_cells_pending`, `ari_drift_cells`,
  `booking_ingest_lag_seconds`, `booking_unacked_count`,
  `webhook_processing_failures`, `channel_state`, `message_first_response_seconds`,
  `queue_depth`, `provider_429_total`, `provider_error_total`.
- **SLOs:** ARI push p95 < 60 s · booking visible in UI p95 < 30 s from webhook ·
  unacked revisions older than 10 min = 0 · webhook endpoint availability 99.9%.
- **Alerts** route to the operator console *and* the affected tenant when the
  cause is tenant-side (expired OTA credentials, a channel disconnected by the
  OTA, mapping gaps).
- **Structured logs** with `request_id`, `org_id`, `property_id`, `actor`. PII is
  never logged; a CI check greps for known-sensitive field names in log calls.

## 4.10 Repository layout

```
apps/
  web/            Next.js — staff console, booking engine, guest portal,
                  owner portal, webhook receiver, public REST API v1
  worker/         queue consumers, schedulers, realtime gateway
packages/
  core/           domain entities, value objects, money, dates
  authz/          permission catalogue + evaluator (generated from spec 02)
  db/             schema, migrations, repositories, RLS policies
  connectivity/   provider port + channex adapter + fake provider
  sync/           ARI diffing, coalescing, drift detection
  ui/             (superseded: the kit lives in apps/web/src/components/ui, ADR-0011)
  sdk/            generated public API client (Apache-2.0)
  testkit/        fixtures, property-based generators, scenario runner
docs/
  specs/          this directory
  adr/            architecture decision records
  runbooks/       operator procedures (see spec 12)
```

## 4.11 Testing strategy

| Layer | Approach |
|---|---|
| Domain | Unit tests; **property-based tests** for ARI diffing, date-range compression, derived-rate computation and money maths. These are where the subtle bugs live. |
| Authz | A generated matrix test: every (role × permission × scope) combination asserted against spec 02. |
| Integration | Real Postgres + Redis in containers; `FakeProvider` for connectivity. |
| Contract | Recorded fixtures of real Channex responses, replayed; a scheduled job runs the live suite against `staging.channex.io` to catch upstream drift. |
| Chaos | Scenario runner injects duplicate webhooks, out-of-order revisions, `429` storms, mid-batch `422`s, and provider outages. Asserted invariant: **no booking lost, no ARI cell permanently wrong**. |
| E2E | Playwright over the critical journeys: onboard property → map channel → change rate → receive booking → message guest → check in. |
| Certification | The Channex PMS certification tests are a first-class CI target before any production release. |
