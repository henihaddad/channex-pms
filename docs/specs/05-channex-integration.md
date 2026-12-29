# 05 — Channex Integration & Sync Engine

**Status:** `accepted` (2026-09-02) — sync engine, webhook receiver, ingestion and ack loop implemented in M1 against `FakeProvider` and docs-sourced fixtures; the certification suite (§5.11) ran against staging.channex.io on 2026-09-02 (provisioning, PROV-3 idempotency, ARI round trip, property import, adapter descriptor) and its recorded fixtures live in `packages/connectivity/fixtures/recorded/`. Staging corrections: property address fields are flat (`address`, `city`, `zip_code`, `country`), a plain `min_stay` is refused by default (sent as `min_stay_arrival` + `min_stay_through`), webhook callback hosts must resolve, and adapter descriptors carry their fields in `data.params`. §5.8 IDs renamed `CXMSG-n`.

This is the spec that decides whether the platform is trustworthy. Everything
here exists to satisfy two promises from [01](./01-vision-and-scope.md): *never
silently lose a booking*, and *never let inventory drift without saying so*.

## 5.1 What Channex provides, and where it lands

| Channex collection | Our module | Direction |
|---|---|---|
| Properties, Groups, Property/Group Users | `properties`, `identity` | push (we provision), pull on reconcile |
| Room Types, Rate Plans | `inventory` | push |
| Availability and Rates (ARI), Availability Rules | `inventory` + `sync` | push, pull for drift check |
| Bookings (+ revisions feed, `/ack`) | `reservations` | pull |
| Webhooks | `connectivity` | inbound |
| Channel API (adapters, mapping, activate) | `channels` | both |
| Messages | `messaging` | both |
| Reviews | `reviews` | pull + respond |
| Photos, Hotel Policy, Facilities, Taxes/Tax Sets | `properties` | push |
| Applications API, Payment Application, Stripe tokenisation | `billing_ops` | both |
| Booking CRS API, Open Channel API, Shopping API | `booking_engine` (later) | both |
| Channel IFrame | `channels` (fallback UI) | embed |

**Base URLs:** production `https://channex.io`, sandbox
`https://staging.channex.io`. **Auth:** the `user-api-key` header.
**Pagination:** `pagination[page]` / `pagination[limit]`, limit max 100, default
page size 10 — so every list call in our adapter MUST paginate explicitly;
forgetting this silently truncates to ten rows, which is the single easiest way to
corrupt a mapping screen.

## 5.2 Credentials and environments

- One Channex API key per **organization**, stored encrypted (envelope encryption,
  per-tenant DEK). Optionally per-property keys for large portfolios.
- `channex_environment` is per-organization: `staging` | `production`. The UI shows
  an unmissable banner in staging, and staging tenants may not send guest
  messages to real inboxes.
- Keys are validated on save (a cheap authenticated call) and re-validated hourly;
  a revoked key raises a P1 tenant alert, pauses the ARI queue for that org rather
  than burning retries, and surfaces a "reconnect" action.
- `channex:read_credentials` gates viewing them ([02](./02-personas-and-rbac.md)).
- Every provider call is logged with request ID, endpoint, duration, status and a
  **redacted** payload digest — enough to debug, never enough to leak.

## 5.3 Provisioning a property

Channex requires a property to belong to a group, so the wizard always creates or
picks one. Ordering matters: content before inventory, inventory before channels.

```mermaid
sequenceDiagram
  participant U as User (wizard)
  participant P as Platform
  participant CX as Channex

  U->>P: property basics (name, address, currency, timezone)
  P->>CX: ensure group → POST /groups (if none)
  P->>CX: POST /properties
  CX-->>P: property_id
  U->>P: room types (+ occupancy, count of rooms)
  P->>CX: POST /room_types  (one per type)
  U->>P: rate plans (+ occupancy pricing, derived options)
  P->>CX: POST /rate_plans
  U->>P: policies, taxes, photos, facilities
  P->>CX: POST /hotel_policies, /taxes, /photos, /facilities
  P->>CX: POST /webhooks (register our endpoint + event mask)
  P->>P: seed 730 days of AvailabilityDay + RateDay (sync_state=pending)
  P->>CX: initial full ARI push (chunked)
  P->>P: property.state = live
```

Rules:

- **PROV-1** Provisioning is a resumable state machine persisted per property. A
  failure at step 4 must not orphan the Channex-side rows created in steps 1–3.
- **PROV-2** Every created resource records its `channex_id` in the same
  transaction that marks the step complete. The property step also writes down that it is about
  to ask (`refs.propertyAsked`) before it does, so that a request whose answer never came back is
  known as one.
- **PROV-3** Re-running provisioning is idempotent, and nobody else's property is ever taken for
  ours. A name is nobody's key: two hosts on one Channex account may both have a "Loft", and one
  host may have two. So a property is created without looking for one of its name. Only when an
  earlier request for this listing may have gone through unheard (PROV-2) is one looked for, and it
  is taken up only when it has the same title and currency, no rooms yet, and no listing of any
  organization is linked to it (`remote_property_linked`, a `SECURITY DEFINER` function that answers
  yes or no and nothing else). Adopting a Channex property by its ID refuses one that is already
  linked. Two listings can ask in the same moment, so the link is checked again when it is written:
  the `property_remote_once` trigger lets one writer at a time through per Channex property and
  refuses the second, which then looks again and gets a property of its own. It is a trigger and not
  a unique index because an old database may already hold such a pair.
  Room types and rate plans are looked for by name before they are created, inside their own
  property, so a retry never duplicates one. For the same reason two room types of a property, and
  two rates of a room, may not have the same name, however it is spaced or capitalised
  (`property.same_room`, `property.same_rate`, `rate_plan.same_name`): both would be given the one
  Channex counterpart.
  Channex requires rate plan titles to be unique per property (a duplicate is a
  422), while here the same title recurs on every room type; a property with more
  than one room type therefore names its plans `<title> · <room type>` on Channex,
  and reconciliation matches either that or the plain title. Adoption strips the
  suffix back off. A per-room plan is created with its room type's maximum adult
  occupancy as the primary option (Channex: "Occupancy Options"), and a derived
  plan is created with every `inherit_*` flag off, because derivation is ours
  ([06](./06-inventory-and-rates.md)) and Channex would otherwise overwrite the
  child's cells whenever the parent changes.
- **PROV-4** We register exactly one webhook endpoint per property, with the full
  event mask we handle (§5.5), and `send_data` enabled where it saves a round
  trip — but handlers never *depend* on payload contents (§5.5.3).
- **PROV-5** The default seeded horizon is **730 days**, configurable. Channex
  documents property size limits; the wizard warns before creating inventory that
  would exceed them. Channex keeps a property's state for `settings.state_length`
  days (its default is 500), so the property is created with `state_length` equal
  to the horizon and existing properties are updated with `PUT /properties/{id}`;
  otherwise the last 230 days of the calendar are pushed and silently dropped.
- **PROV-6** `ari.push` sends nothing for a property that is not `syncing` or `live`. While one is
  being set up its calendar here is not the truth yet; a price changed meanwhile goes out with the
  initial push.

Implementation notes (M2): the state machine runs one step per job iteration and
records provider ids in the same transaction as the step (`property_provisioning`);
a property is `syncing` from the initial push until the first push leaves nothing
pending, then `live`. Provider ids are translated at the connectivity boundary
(`withIdMap`), so the domain only ever sees local ids. Policies, taxes and photos are pushed by
their own actions rather than by the provisioning job.

### 5.3a A listing that lived elsewhere before

Personas: the owner-operator and the `property_manager` who move here with a full calendar. A listing
is taken over from Channex by its property ID (Properties › Adopt, Q7), or read from Airbnb
([07 CH-5](./07-channels-and-mapping.md)). Either way **what guests could book there they can book
here, for the same price, and nothing else**: no price is made up, and no night goes on sale because
the listing moved.

- **MOVE-1** From Channex come the rooms and rates with their names, the money each rate is in, the
  address and the time zone, every night of its table with price, stays and closings, the reservations
  (also those another program has long confirmed, BK-11), and the channels with their mappings and with
  what they add to the price. A rate that follows another one there follows it here. Two rooms of one
  name get names of their own ("Suite", "Suite 2"), because names tell them apart here (PROV-3). A
  property that says no time zone gets the one most people of its country live in.
- **MOVE-2** Everything is read before anything is written, the nights before the reservations, so
  that a night booked in between does not look closed. It is written in one transaction whose last step
  says that it is done (`refs.adopted`): broken off, it starts again, and nothing is taken over twice.
- **MOVE-3** **Closed nights.** A night with a free room, by the reservations we know, that nobody
  could book there is closed here the way the calendar closes one, and "Open" opens it. It may turn out
  that a guest is in it, whose reservation comes later (Airbnb closes a night for a guest and for the
  host in the same way): then the night is open again underneath, and on sale if that guest cancels.
  Rooms that were kept back while others of their type were on sale become a block, "Closed before it
  came here". A night without a price is closed and shows the nearest price, for whoever opens it.
- **MOVE-4** **The end of the calendar.** One that was open for eleven months or more, with nothing
  written behind it, belonged to a program that opens a night every day: it goes on here, with the
  price of the same weekday a year earlier and a booking window as long as it was. One that stopped
  earlier, or that had prices for nights nobody could book, was closed by a person: later nights stay
  closed, and the alert `calendar_ended` says from which day. It is over when somebody opens one.
- **MOVE-5** What Channex closed by itself (`cut_off_time` and `cut_off_days`, `max_day_advance`) and
  what an Airbnb listing asks for (`booking_lead_time`, `max_days_notice`, `turnover_days`) become
  [booking rules](./06-inventory-and-rates.md) here. Where the calendar shows a night on sale that the
  settings would close, the calendar is right.
- **MOVE-6** From the initial push on our calendar is the one that counts. No rate follows another at
  Channex any more (its `inherit_*` flags and its derivation are switched off), and the property's own
  cut-offs are taken away: two programs that close the same night would undo each other. What is there
  already is not sent again. Nights that differ go out with prices and closings first and rooms after
  them (§5.4.1).
- **MOVE-7** A channel that comes along is asked for the reservations it already had (CH-11). What it
  adds to the price is taken as the host's wish for that channel, unless the host has said something
  else here, and then that is sent.

## 5.4 The ARI sync engine

The heart of the system. Channex splits the write path exactly as we do:

- `POST /api/v1/availability` — inventory, per **room type**, per date.
- `POST /api/v1/restrictions` — `rate`, `min_stay`, `min_stay_arrival`,
  `min_stay_through`, `max_stay`, `closed_to_arrival`, `closed_to_departure`,
  `stop_sell`, per **rate plan**, per date. (`availability_offset` and
  `max_availability` are read-only.)

### 5.4.1 Pipeline

```mermaid
flowchart LR
  A[Change source] --> B[Write desired value<br/>sync_state=pending]
  B --> C[Outbox event ari.changed]
  C --> D[Coalescer<br/>shared per property while it waits]
  D --> E[Batch builder<br/>compress to date ranges]
  E --> F[Rate-limited pusher<br/>token bucket per org]
  F --> G{Response}
  G -->|200| H[sync_state=synced<br/>mirror synced_* values]
  G -->|200 with warnings| I[per-entry: synced or failed<br/>+ operator notice]
  G -->|422| J[sync_state=failed<br/>surface validation error]
  G -->|429| K[backoff + requeue<br/>lower token rate]
  G -->|5xx / timeout| L[retry w/ jitter<br/>circuit breaker per org]
  H --> M[Nightly drift check<br/>read back and compare]
  M -->|mismatch| B
  N[Sweep every 5 min<br/>nights nobody asks for any more] --> C
```

Change sources: calendar cell edits, bulk edits, yield rules, booking-driven
availability recalculation, imports, public API, plugins.

**Rooms before prices, but not on the first day.** Rooms go first, because a sold night must close at
once. While a property is being set up (`syncing`) it is the other way round: nothing is on sale yet,
and a night must have its price, or be closed, before its rooms are there.

**A change is never forgotten on its way.** All changes at a place that are made before its push
leaves share that push; a change made after it has left asks for its own, however short after
([04 §4.5](./04-architecture.md#45-queues)). A push that cannot get through (throttle, outage) tries
for a quarter of an hour and then gives its place in the queue back. `ari.sweep` looks every five
minutes for nights that still wait and that nobody has asked for in that quarter of an hour, whatever
the reason (a queue that lost its jobs, a worker that died), and asks for them again. A night of a
rate plan the channel manager does not know yet waits for the setup.

### 5.4.2 Availability is derived, not typed

Staff never type an availability number for a date with bookings. We compute:

```
available(room_type, date) =
    count_of_rooms
  - confirmed_booked_units(room_type, date)   # and live holds of guests at the checkout
  - out_of_order_rooms(room_type, date)
  - blocks(room_type, date)

open_direct(…)   = available - kept                  # offered on the host's own site
open_channels(…) = available - kept - kept_direct    # sent to Channex
```

`kept` and `kept_direct` are what the booking rules hold back ([06 §6.4](./06-inventory-and-rates.md)):
too late, too far ahead, preparation between two stays, rooms for direct guests. They stand beside
the count and never change it, so the host can still book a room that guests are not offered.

One function counts (`nightsOnOffer` in `packages/core`, fed by `roomUse`), and one writes the
result (`recomputeAvailability`). Everything that changes the use of a room goes through it: a
booking revision, a hold, a room's status, a block, the number of rooms, saved rules, and the clock
that moves them. It locks the place first, and with it every place that shares rooms with it
([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), always in the same
order and all at once, so two of these at the same moment wait for each other: a guest and the host
on the phone cannot both get the last room, and no recount misses a booking that is being written.
A unit counts once a night however many reasons take it out.

**The calendar is as long as the bookings.** A stay booked beyond the days we have opened is counted
when those days open, and a room out of order takes its nights to the end of the calendar.
`availability.recount` counts every place again each night and corrects what it finds.

**Overbooking is allowed but never silent.** If the computed value goes negative
we clamp the pushed value to 0, keep by how many on the night (`availability_day.overbooked`),
raise a critical alert with the nights and the guests in the same transaction, and show both stays
one above the other on the calendar with a way out
([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)).

### 5.4.3 Batch construction

Channex processes batch entries **FIFO**, which is a genuinely useful property: a
broad range can be written first and then overridden by narrower entries in the
same payload. Our builder exploits that.

- **RLE compression.** Contiguous dates with identical values collapse into one
  `date_from`/`date_to` entry. A year of one price becomes one entry, not 365.
- **Weekday extraction.** When a pattern is weekday-periodic we emit a range plus
  the `days` filter (`mo`,`tu`,…) rather than enumerating dates. Channex documents
  `days` for rates and restrictions only; on availability it is undocumented but
  honoured (verified on staging 2026-09-17), so both endpoints use it.
- **Past dates.** Channex refuses dates before today on `/restrictions` (on staging
  it moves `date_from` forward and warns). Each push first settles what still waits for
  a night before the property-local today, or was refused for it, as `past`: it is never
  sent, and it counts neither as waiting nor as refused. Whatever marks a whole calendar
  for sending (an activated channel, a new rate plan, a forced resync) starts with today.
- **Warnings.** A 200 lists only the entries Channex rejected and echoes each one
  (rate plan or room type, dates, `days`) with no index; a warning is matched back
  to the sent entry by those keys, never by position.
- **Base + override layering.** Write the dominant value across the full range
  first, then the exceptions, relying on FIFO. Typically cuts payload size by
  10–50× for seasonal pricing.
- **Chunking.** Payloads are capped by a configurable entry count and byte size,
  chunks pushed sequentially within one property's serialised job.
- **Grouping.** Same-property, same-endpoint changes always merge into one call.
- **Determinism.** The builder is pure and property-tested: for any set of cells,
  applying the generated payload to an empty state must reproduce those cells
  exactly. This test has caught more real bugs than any other in the design.

### 5.4.4 Concurrency, ordering and rate limits

- **One in-flight ARI job per property** (`ari.push` concurrency 1 per property
  key). Prevents two batches racing to opposite values.
- **Token bucket per property and endpoint** for ARI calls, with **adaptive**
  refill: sustained `429`s halve the rate, a clean window restores it. Channex
  documents the quota (Rate Limits): 10 restriction-and-price requests and 10
  availability requests a minute per property, so the bucket is keyed
  `<property>:<availability|restrictions>` at that rate with a burst of 10; the
  self-tuning stays for the day the quota changes. A `429` that does not say how long counts as a
  minute, which is what Channex asks for.
- **Backoff** is exponential with full jitter, capped, and bounded by attempt
  count; exhausted operations land in a visible DLQ, never a silent drop.
- **Circuit breaker per organization.** Open on repeated 5xx: stop calling, keep
  accepting local edits (they stay `pending`), show a clear degraded-mode banner,
  half-open probe on a timer. Local editing must never be blocked by provider
  downtime. Only whoever is about to call asks for leave, any answer closes the breaker again (a `429`
  too), and a probe that never reports back blocks nobody for longer than the cooldown.
- **Priority lanes.** A stop-sell or availability drop (risk of overbooking) jumps
  ahead of a rate increase for next November. Selling a room we do not have is
  expensive; a delayed price change is not.

### 5.4.5 Per-cell sync state machine

```
pending → in_flight → synced
                ↘ failed → (retry) → in_flight
                ↘ conflicted (drift detected) → pending
anything but synced → past, once the night is over
```

Every ARI cell carries `sync_state`, `synced_at`, `attempts`, `last_error`, and
its `synced_*` mirror value. The calendar renders these states directly, so a user
can always tell the difference between "saved locally" and "live on Booking.com".
That distinction is the thing every closed competitor hides, and hiding it is how
properties get burned.

### 5.4.6 Drift detection and reconciliation

Because Channex is a mirror, we verify it:

1. **Nightly full reconcile** per property, off-peak in property-local time: read
   ARI back for 365 days, compare against desired values, and record
   `ari_drift_cells`. Only nights the channel had taken are compared, as they stood before the read:
   one that is still on its way is no difference, and one the channel refused keeps its reason until
   somebody edits it. Only what we hold is compared, in the channel's own terms (`disagreement`): we
   send one minimum stay as both of Channex's (arrival and through), a field that Channex leaves out
   restricts nothing, and a maximum stay of 0 is none. What differs becomes `conflicted`, and the check itself asks for the push that
   puts it right. A night that keeps coming back different is sent again after 10 minutes, then 20,
   40 and so on, in the end once a day, so that a value a channel never takes does not use up the
   place's requests; an edit starts it over. A check that finds the channel busy or away waits and
   asks again for an hour; after that the next night asks.
2. **Post-push verification** — sampled read-back (default 5% of batches, 100% for
   the first week of a new property or channel) to catch silent no-ops. Read-back
   rates are decimal strings in the plan's currency, parsed with that currency's
   exponent (the push job passes plan → currency; the provider looks it up
   otherwise). Per-occupancy `rates` cannot be read back (`GET /restrictions` has
   no such value), so a cell priced by occupancy is compared on everything else.
3. **`ari` webhook** as a change signal: somebody edits prices in the Channex dashboard, or another
   program is still connected. Every push of our own comes back as such a webhook as well, so a notice
   is first held against what the channel last took from us (`changedElsewhere`: the nights that were
   `synced` before the notice was written; what went out later, or still waits to go, is newer than
   what it says). Only when it says something else is the calendar compared, once a minute per
   property and at the end of the minute, so one check sees everything reported in it. A notice too
   long to be kept counts as a change. Our values win and go back out: at once when our last push is
   more than ten minutes old, else with the next sweep after that.
4. **Force resync** — an operator action (`ari:force_resync`) that marks a
   date range and rate-plan set as `pending` and re-pushes everything. This is the
   "just make it right" button every support conversation eventually needs.
5. **Drift budget alerting** — sustained drift above a threshold is a P2 alert,
   because it usually means a mapping or adapter problem, not a race.

## 5.5 Inbound webhooks

### 5.5.1 Endpoint and security

`POST /webhooks/channex/{property_token}` — HTTPS only.

Channex does **not** HMAC-sign webhooks, so we layer our own defences:

- a high-entropy `{property_token}` in the path, unique per property, rotatable;
- a required shared-secret header (`X-Channex-Webhook-Secret`), compared in
  constant time, with distinct secrets per environment;
- optional source-IP allowlisting;
- strict body size limits and a schema check;
- **treat every payload as untrusted input** and pull authoritative state from the
  API before acting;
- **keep only which record it is about**: `inbound_webhook` holds the ids, the dates and the state a
  notice names (`readNotice`), never a guest's words. The list of an `ari` notice goes once it has
  been compared.

Channex redelivers on 5xx only, so an authenticated delivery is never refused: a
body over 256 KB is stored as its event name and size alone (which still triggers
the pull or the check the event asks for) and answered `200`; an unknown token or a bad secret
is a `404`/`401` logged as an alert, since that delivery is lost until the poll
catches up.

### 5.5.2 Handling contract

- **HOOK-1** Respond `200` in under 100 ms after a single durable insert into
  `inbound_webhook`. All processing is asynchronous. What is inserted is what says where to look: the
  event, its time and the ids it names (`readNotice` in `packages/core`). Channex sends a guest's
  message, name and e-mail along; a notice is a trigger and never the truth (HOOK-3), so they are not
  kept a second time here. Notices about a connection or a listing keep their text, which is the news
  and speaks of nobody, and an `ari` notice keeps its list of nights until it has been held against
  ours.
- **HOOK-2** Deduplicate on `dedupe_key = hash(event, property_id, entity_id,
  timestamp)`. An `ari` notice has no entity: its list of changes stands in, because two notices
  about different nights can carry the same second; for one too large to take apart, its whole text
  does. Channex retries failed deliveries up to 11 times over ~24 h
  (1 m → 2 m → 4 m → 8 m → 15 m → 30 m → 1 h → 2 h → 4 h → 6 h → 10 h), so
  duplicates are normal traffic, not an anomaly.
- **HOOK-3** Never trust ordering. Channex explicitly warns that webhooks may
  arrive out of sequence and recommends using them as triggers to pull current
  state. Handlers are therefore *pull-based* and idempotent.
- **HOOK-4** An unknown event type is persisted and counted, never rejected — new
  Channex events must not cause delivery failures or retry storms.
- **HOOK-5** Poison messages retry with backoff, then land in an operator-visible
  DLQ with replay.
- **HOOK-6** A **polling reconciler** runs regardless of webhooks (bookings every
  minute, messages every 2 minutes, reviews hourly). Webhooks are an optimisation;
  correctness never depends on them arriving.

### 5.5.3 Event catalogue and our response

| Event | Our handling |
|---|---|
| `booking`, `booking_new`, `booking_modification`, `booking_cancellation` | Pull revisions feed → apply → ack → recalc availability → notify → link message thread. §5.6 |
| `booking_unmapped_room`, `booking_unmapped_rate` | Ingest the booking anyway, flag `mapping_state`, open a **P1 resolution task**. §5.7 |
| `non_acked_booking` | Escalate: something in our ack loop is broken. Page the operator; auto-run the ack sweep. |
| `ari` | Hold it against what the channel last took from us; when it says something else, compare the calendar and put our values back (§5.4.6). |
| `message` | Pull thread + messages, update inbox, start response-time SLA timer, run automation. |
| `message_thread_booking_assigned` | Re-link thread to booking; merge any provisional thread created from an inquiry. |
| `new_channel`, `updated_channel`, `activate_channel`, `deactivate_channel` | Refresh connection state; audit who/what changed it (including changes made in Channex directly). |
| `disconnect_channel`, `disconnect_listing` | **P1 tenant alert** — inventory is no longer selling. Show a fix-it card with the reconnect flow. The event carries the time the notice came. One that is read more than a day later changes nothing: the health poll has asked for the channel's state every five minutes since. |
| `channel_removal_warning`, `property_removal_warning` | P1 alert with deadline and required action. The payload is the news here (`removal_date`, `days_left`, `channel_id`): the date is stored on the connection or the property and shown on the health board and the property page; the health poll also reads `expected_removal_date` from `GET /channels/{id}` so a deactivation made in Channex is announced without the webhook. |
| `sync_error`, `sync_warning`, `rate_error` | Append to `ChannelEvent`, surface on the channel health board with a plain-language explanation and remedy. The docs give no payload example for the last two; `channel_id`, `channel_name` and `error_type` are read the same way and missing ones stay null. |
| `review`, `updated_review` | Upsert review, notify guest-relations, start response SLA. |
| `reservation_request`, `alteration_request` (Airbnb) | Create an actionable task with accept/decline; enforce the OTA's response deadline with reminders. |
| `accepted_reservation`, `declined_reservation` (Airbnb) | Update state, close the task, log the actor. |
| `inquiry` (Airbnb) | Create a booking-less message thread ([09](./09-messaging-and-inbox.md)), with the requested dates/price parsed from the system message. |

## 5.6 Booking ingestion and the acknowledgement loop

Channex normalises every OTA message into a **booking revision**, serves unacked
revisions from a feed, and stops serving them once we `POST /ack`. Unacked
revisions trigger warnings after 30 minutes. This is the most safety-critical loop
in the platform.

The feed pages by offset over the unacked set, so acking a page shrinks it and the
next page number would skip a hundred revisions: after a page that brought new
revisions the feed is read from page 1 again, and a page of only known revisions
(acks that failed) moves on by offset. `system_id` is the per-revision message id;
when Channex omits it the revision id stands in, never `unique_id`, which every
revision of a booking shares. `GET /bookings/:id` answers a Booking (its id is the
booking's, the revision under `revision_id`); `GET /booking_revisions/:id` answers
a revision; both are parsed by their own shape. Taxes and `collected_taxes` (the
OTA's, withheld) sit on each room and are flattened onto the revision; room-level
services join the booking-level ones; the guarantee keeps `is_virtual` and the
virtual card's currency, balance and effective window (BK-7).

```mermaid
flowchart TD
  T1[Trigger: webhook] --> P[Pull revisions feed<br/>paginated]
  T2[Trigger: 60s poll] --> P
  T3[Trigger: manual resync] --> P
  P --> L{Revision system_id<br/>already stored?}
  L -->|yes, acked| SKIP[Skip - duplicate delivery]
  L -->|yes, not acked| ACK[Re-ack only]
  L -->|no| TX[TRANSACTION:<br/>insert revision<br/>upsert projection<br/>outbox event]
  TX --> OK{Committed?}
  OK -->|yes| ACK2[POST /ack]
  OK -->|no| RETRY[Do NOT ack.<br/>Retry with backoff]
  ACK2 --> FAN[Fan-out: availability, notify,<br/>thread link, housekeeping, KPI]
```

- **BK-1** Ack **only** after the local transaction commits. Never before.
- **BK-2** `BookingRevision.system_id` and the revision's own id are both unique, and a revision
  known by either is a duplicate delivery and an idempotent no-op (a booking read by its id does
  not carry the `system_id`). One that the feed still serves two minutes after we marked it as
  acknowledged is acknowledged again.
- **BK-3** Unacked revisions older than **5 minutes** are swept and re-acked; older
  than **10 minutes** raises an internal alert — well inside Channex's 30-minute
  warning, so we find our own bugs before our users do.
- **BK-4** What the channel sent is stored word for word, encrypted (`raw_sealed`), without the card,
  and never rewritten: a trigger refuses it. Normalisation bugs are then replayable rather than
  fatal. What we read in it (`normalised`) names no guest: who they are stands in `guest`, once.
- **BK-5** Out-of-order revisions are ordered by `(inserted_at, system_id)`; a
  stale revision updates history without regressing the projection.
- **BK-6** Cancellations keep the booking row and may carry a cancellation-fee
  service line; availability is released and revenue reporting keeps the
  cancellation visible.
- **BK-7** Card data is metadata-only: masked number, type, expiry, plus virtual-card balance and
  effective window. Whose card it is is not stored: no screen needs it. Channex enforces a retention
  window on card data; we never copy it beyond that, and never store a PAN
  ([13](./13-nfr-security-compliance.md)).
- **BK-8** OTA commission (available for Booking.com and Airbnb) and *collected*
  taxes withheld by the OTA are stored distinctly from ordinary taxes — the payout
  reconciliation in [11](./11-dashboards-and-analytics.md) depends on that
  distinction. `channelCharges` in `core/reservations` is the one place that says what a
  reported line does to the money:
  - `is_inclusive` means that the price of the nights holds it. Only a withheld tax that is
    in the price comes off it: we never see it. One the channel collects on top and pays
    itself (Booking.com's city tax) was never in any amount of ours, and nothing comes off.
  - An Airbnb booking carries what Airbnb pays out, so what it withheld is gone from the
    amounts already, whatever the line's `is_inclusive` says.
  - A line of type `fee` among the taxes (an extra guest, the cleaning) is an extra and ours.

  `priceMakeup` beside it splits the total of a booking, by the names the channel gives: the nights,
  every service, every tax the total adds, and a remainder nothing explains, which always add up to
  the total. Whether the total holds the taxes on top is said nowhere, so the total itself tells: when
  it has no room for them, the guest pays them here. A virtual card's balance has the number of
  decimals its own `virtual_card_decimal_places` names, and one nobody can read keeps no booking out.
- **BK-9 A change from the channel leaves alone what people decided.** Each room of a revision is
  matched to the room we already have (the same room type and dates first, then the same room type,
  then what is left in order), and that row is kept: with its assigned unit, its lock, its check-in,
  and where a person put the guest. When a stay was moved here
  ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)), `booking_room.placement` remembers
  the room type the channel sold; a revision that still names it is applied where the guest is now,
  and one that names another room type wins, because then the guest changed it. Nights already slept
  stay in the listing they were slept in (`booking_room.here_since`). The projection is written only
  over the state it was worked out from: if somebody edited the booking meanwhile, it is read and
  worked out again.
- **BK-10 One reservation never holds up another.** Every revision is taken in on its own. One that
  does not read as a revision, or that the database refuses, stays in the feed unacknowledged, is
  tried once more after the others and again with every poll. What can be repaired is: an amount
  with more decimals than its currency has is rounded, stay dates missing from the booking are read
  from its rooms. On the channel that guest has a room, so until the reservation is in, the host
  sees a critical alert `booking_not_taken` with the channel, the code and the nights as far as they
  can be read ([11 §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)), at the top of
  Today and as a notification ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)); of several
  refused revisions the last one says how it stands. It closes itself when the reservation is in.
- **BK-11 The feed is not the only witness.** A revision is acknowledged once, for everybody. A
  second program on the same property, usually the one the host is moving away from, can
  acknowledge a booking before we have seen it, and the feed never mentions it again. So
  `bookings.compare` reads the property's bookings (`GET /bookings`, departures from today on, in the
  property's own day), then the feed, and takes in what is listed, not known here and not in the
  feed, through `GET /booking_revisions/:id`, as made on the day the guest booked (`BOOKED_AT`, the
  one definition of that day in every report). The list is read
  before the feed, so a booking made in between is never taken for one that somebody else took; a
  list that answers with another property's bookings is refused as a whole. Every listing is
  compared once a night (02:50 UTC); every hour those that moved here in the last seven days
  (`property.moved_here_at`) and those with a live alert of this kind or of BK-10; and all of a host's listings when they press
  "Verify now" (CX-8). What was found raises `bookings_taken_elsewhere`, which counts further ones
  and closes itself after seven days without another. Personas: the owner-operator and the
  reservations agent ([02](./02-personas-and-rbac.md)).
- **BK-12 What the guest said is not lost.** A booking carries more than rooms and prices, and all of
  it is kept with the reservation. Personas: the `reservations_agent`, the `ops_coordinator` and the
  owner-operator who answers at the door.
  - *When they come* (`arrival_hour`) and *what they ask for* (`notes`; Booking.com's `room_remarks`
    and Expedia's `bed_preferences`, `smoking_preferences` and `free_text` on the room), a wish per
    line, once each. A field that only holds "." is empty. Airbnb writes its own accounts into
    `notes` ("Listing Base Price: 300.00"); those lines are figures, not wishes. A card number typed
    into a wish, a message or the arrival form is masked before it is stored.
  - *Where they live and for which company they travel* (`customer.address`, `zip`, `city`,
    `company` with its number).
  - *What they bought* (on each room's `meta`): the meals (`meal_plan`), the promotions that made it
    cheaper than the calendar (`promotion`, `days_breakdown`), what cancelling costs them from which
    day on (`cancel_penalties`; nothing is shown when one of the rooms does not say), and what the
    channel tells the property about its money (`payment_instruction`).

  A revision that does not say it again takes nothing away, and one that only repeats its old arrival
  time does not undo what the guest or somebody here has said since; a new time or new wishes are a
  change like any other and stand in the timeline. The time is `booking.arrival_hour`; wishes and
  address are sealed (`wishes_enc`, `address_enc`). A booking made here or on the booking site fills
  the same places, the arrival form writes the time and keeps its wishes beside those of the booking,
  and "we will be there around 18:30" in a message is noted with the reply
  ([09 MSG-11](./09-messaging-and-inbox.md#92a-what-the-guest-asked-and-the-answer)).

  The time is when they are *expected*. It agrees nothing: the hour that cleaning and door codes
  follow is the agreed one ([08 §8.2](./08-operations-and-turnover.md#82-reservation-detail)). An
  hour before five is the night after ("00:30, after midnight"): it stands last among that day's
  arrivals and is never taken for an early one. Where it is shown:
  [08 OPS-19](./08-operations-and-turnover.md#86-the-turnover-board).

## 5.7 Unmapped bookings

When Channex cannot resolve an OTA room or rate to our inventory, `room_type_id` /
`rate_plan_id` arrive `null` (with `meta.parent_rate_plan_id` sometimes offering a
hint for derived or occupancy-based plans). A booking on a room or a rate plan that somebody made
on Channex's own screen carries an id we have never seen; it is treated the same way (`withIdMap`
turns the id into `null`), instead of stopping the feed.

Rules: **never reject the booking.** The guest has a confirmed reservation
regardless of our data model.

1. Ingest with `mapping_state = unmapped_room | unmapped_rate`.
2. Create a P1 task in the **Mapping Resolution Queue** with the OTA codes, the
   guest, the dates, and the amount.
3. Suggest the most likely room type / rate plan from the OTA codes, prior
   resolutions, and price similarity — one-click accept.
4. On resolution: attach inventory, recompute availability, and offer to fix the
   channel mapping so it cannot recur.
5. Block check-in until resolved (front desk needs a real room), but never block
   messaging the guest.
6. Alert immediately: an unmapped booking is unsold-inventory risk *and* an
   overbooking risk.

## 5.8 Messaging sync

Channex unifies **Booking.com, Expedia and Airbnb** guest chat (with the noted
exception that Expedia EPS/EAN bookings have no Messages API support). The
**Messages application must be installed on the property** in Channex before any
of it works. Guests of every other channel are written to by email
([09 §9.5a](./09-messaging-and-inbox.md#95a-letters-the-emails-that-go-out)).

- **CXMSG-1** The onboarding wizard checks for the Messages app and, if missing,
  tells the user exactly what to enable — a silent empty inbox is a support ticket.
  Implemented 2026-09-09 on the sync side: Channex answers `403` on
  `GET /message_threads` while the application is not installed; the 2-minute poll
  turns that into one open `messages_app_missing` channel event per property
  (p2, with the remedy: Applications → install *Channex Messages*), the inbox shows
  it as a banner, and the first successful sync closes it. The application can
  also be installed by API (`POST /applications/install` with
  `application_installation: { property_id, application_code: "channex_messages" }`);
  it is billable on production, so it stays a person's decision.
- **CXMSG-2** Threads and messages are mirrored locally so the inbox is fast,
  searchable, and readable during a provider outage.
- **CXMSG-3** Inbound: `message` webhook triggers a thread pull; a 2-minute poll
  backstops it. Channex lists a message's attachments as relative links, completed
  with the environment's `/api/v1/` base; the link is kept as the provider
  reference, and the file is read through it when somebody opens it
  ([09 MSG-30](./09-messaging-and-inbox.md#92-conversation-view)). Since November 2025 that
  address leads on to a temporary one on Channex's CDN: it is followed over https to a
  public site only, without our key, and a file of more than 25 MB is refused. A name
  that is not encoded ("100%.jpg") is a name like any other.
- **CXMSG-4** Outbound sends are queued with `delivery_state`; failures are retried
  and, if terminal, surfaced in-thread as a failed bubble with a retry button. We
  never show a message as delivered when it was not.
  A send whose answer got lost may have reached the guest: before a message goes out a
  second time the conversation is read, and a message of ours that stands there with the
  same words is the one that waits.
- **CXMSG-5** Provider capabilities are declared per channel and drive the UI:
  attachments, thread closing, and Booking.com's **"no reply needed"** flag (which
  protects the property's response-time score) only appear where supported.
- **CXMSG-6** Airbnb **inquiries** are threads without bookings; the parsed system
  message (dates, guests, price) is displayed as a structured card with
  pre-booking quote actions.
- **CXMSG-7** Message bodies are guest PII: encrypted at rest, gated by
  `message:read`, excluded from logs and analytics payloads.

## 5.9 Reviews

Pull reviews on the `review` / `updated_review` webhooks plus an hourly sweep.
Store rating, sub-scores, text, and OTA. Respond where the channel allows it, with
a response SLA timer and templates. Feed reputation KPIs in
[11](./11-dashboards-and-analytics.md).

The list is ordered by `received_at` and read whole, page by page; the sync filters
on `updated_at` (accepted on staging, undocumented) so a review revealed, replied to
elsewhere or whose reply Channex later refused (`reply_error`) is read again and its
text, score, hidden flag and reply state refreshed. A refused reply marks our
response failed with the OTA's reason.

## 5.10 Error taxonomy

Every provider failure is classified, because the right response differs wildly:

| Class | Examples | Response |
|---|---|---|
| **Auth** | 401 invalid key, revoked key | Pause org queue, P1 tenant alert, reconnect CTA. Do not retry blindly. |
| **Authorization** | 403 insufficient permission | Surface required Channex permission; no retry. |
| **Validation** | 422 bad rate plan, invalid date, unknown restriction | Mark cells failed with a human-readable reason; no retry until edited. Exception: a rejection naming a property, rate plan or room type the provider does not know yet (a push racing provisioning) puts the cells back to pending and retries after 15 s. A force resync re-enters failed cells too. |
| **Partial** | 200 with per-entry warnings | Split: valid entries `synced`, invalid ones `failed` with reasons. Channex validates partially by design — we must not treat a 200 as blanket success. |
| **Throttle** | 429 | Adaptive backoff, requeue, reduce token rate. Not an error to the user. |
| **Transient** | 5xx, timeout, connection reset | Retry with jitter; circuit breaker; degraded-mode banner. |
| **Mapping** | unmapped room/rate, missing mapping item | Resolution queue task (§5.7). |
| **Channel-side** | disconnect, credential expiry, OTA rejection | Channel health board + tenant alert with the specific remedy. |
| **Contract** | unexpected schema, unknown enum | Persist raw, alert us (not the tenant), never crash the handler. |

Every class maps to: a metric, a log shape, a user-facing message in plain
language, and a runbook entry. "Sync failed" with no explanation is a bug.

## 5.11 Limits, retention and certification

- **Property size and retention limits** are documented by Channex; the adapter
  encodes them as configuration and the UI warns *before* a user hits them.
- **Card-data retention** follows Channex's window; a scheduled job purges local
  payment metadata on the same schedule.
- **PMS certification tests** are a release gate. `apps/api` ships a
  `certification` test suite runnable against `staging.channex.io`, and no
  production release is tagged without it passing.
- **Staging first.** Contributors develop against `FakeProvider`; maintainers
  validate against staging; production keys are never used in CI.

## 5.12 Requirements summary

- **CX-1** No domain or UI module may import the Channex client directly.
- **CX-2** Every provider call is idempotent or carries a dedupe key.
- **CX-3** Every provider call is traced, timed, rate-limited and audited.
- **CX-4** Local edits always succeed while the provider is down; they queue.
- **CX-5** Every ARI cell knows whether it is live, and the UI shows it.
- **CX-6** No booking revision is acked before it is durably stored.
- **CX-7** Reconciliation runs on a schedule and is manually triggerable per
  property.
- **CX-8** A tenant-visible **Sync Health** page shows queue depth, last successful
  push per channel, pending/failed cells, drift count, unacked bookings, and the
  last 100 provider errors in plain language.

  The page leads with the host's questions (design canvas "Sync health"): is everything
  healthy, how many nights differ from a channel and when we last checked, how many changes
  went out and bookings came in during the last 24 hours, and how many nights the nightly
  check covers (365, rolling). Below sit the nights that differ, grouped into date ranges,
  with what we hold, what the channel last accepted, and whether the night was re-sent or
  failed (with the provider's reason); "every night matches" is said only once a check has run,
  before that the page says that nothing was compared yet. "Verify now" (`ari:force_resync`) queues the same
  reconciliation the nightly job runs (CX-7) for the organization's live properties, and
  compares their bookings with Channex's own list (BK-11); the
  worker records `lastVerifiedAt` and the drift it found on each property. A chart shows
  changes sent per hour. Queue counters per property and the connection's environment
  (staging or production) stay under "Technical details"; the hint to switch environments
  shows on self-hosted installations only. A night that failed carries "Try again"
  (`ari:force_resync`, the property's force resync) and the provider's full reason behind a
  disclosure. The per-property counters are three organization-wide grouped queries, not
  three per property.

- **CX-9** The Channels page is a board with one card per channel (Airbnb, Booking.com,
  Expedia, Vrbo, Direct, and "Other" for anything else Channex carries): its status, how many
  properties and rooms use it, which rooms are not assigned yet, and the one action the card
  needs (connect, assign rooms, manage). "Rooms per channel" lists every room with the
  channel room it maps to. For channels we do not connect, each property publishes a
  read-only iCal feed of its closed nights at an unguessable address derived from the
  property's webhook token (persona: the independent host who also lists on a site Channex
  does not cover). "Any other site" is a card as well: it links the calendar such a site shares, in
  both directions ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)).
