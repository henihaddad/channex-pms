# 08 — Reservations, Turnover & Field Operations

**Status:** `accepted` (2026-09-02) — implemented in M3: reservation list with the shipped views, saved views and CSV export (RES-1..3); detail with revision timeline, acknowledgement, masked access credentials, audited PII and payment-instrument reveals; mapping resolution queue; turnover tasks generated and re-planned from revisions (OPS-1, OPS-3) with same-day windows, greedy routing (OPS-2), escalation (OPS-4), crews (OPS-5); the cleaner PWA with offline queue, photo-required checklists and issue reporting (OPS-6..8); maintenance with availability blocks and the rebill flag for M5; folios, charges, tourist tax, deposits, gapless invoices, daily close; front desk today board and room rack for hotel kinds; staff bookings and direct cancellations on the single booking path; blocks incl. owner stays; INV-14 within the revision's own job. Not yet built: map view, bulk actions on the list, registration cards and shift handover, recurring preventive maintenance (v1.1), automated code delivery (M4 automation).

**Primary personas:** `ops_coordinator`, `cleaner`, `maintenance_tech`,
`reservations_agent`, `property_manager`.

For an STR manager the operational unit of work is not a check-in desk — it is the
**turnover**: guest leaves at 10:00, cleaner arrives, unit is cleaned, photographed
and inspected, access code rotates, next guest arrives at 15:00. Same-day
changeovers across a city are the hardest thing these companies do, and no channel
manager helps them do it. That is the gap this module fills.

## 8.1 Reservation list

Virtualised table, server-side filtered, saved views per user, portfolio-wide by
default with property/group filters.

Filters: date type (arrival / departure / stay / booked) · date range · property /
group · channel · status · mapping state · payment state · unit · unassigned ·
access-credential state · flagged · free text (guest, email, OTA reference, phone).

Shipped views: **Arrivals today**, **Departures today**, **In stay**,
**Same-day changeovers**, **Unassigned**, **Unmapped**, **No access code issued**,
**Cancelled this week**, **Modified since yesterday**, **Payment action needed**.

The list leads with four filters and their counts: **Arriving this week**, **In house**,
**Balance due** and **Cancelled**; the other shipped views, the date and channel filters,
free-text search and saved views sit behind **More filters**, next to **Export CSV**. Each row
reads in words, never in codes or ISO dates: the guest with "2 adults · reference", the
property (or **Needs a room** in amber when the booking is unmapped or unassigned), the stay
("Fri 14 → Mon 17 Nov" over "3 nights · arrives in 11 days"), the channel with its colour
dot, one status word (**Confirmed**, **Checked in**, **Checked out**, **Assign a room**,
**Changed · check** until acknowledged, **No-show**, **Cancelled**), the total and the balance
in words (**Paid by Airbnb** when the channel collected, **Paid**, **€450 due**). The room is
owed from the moment of booking, not from the daily close that posts it; a channel-collected
booking owes only what was charged locally; a cancelled one only its fees (core
`bookingBalance`, `stayStatus`, `stayPhase`). The list shows 50 rows and loads 50 more on
request. On a phone each reservation is a card (guest, property, stay, status, balance); the
table starts at tablet width. The channel filter lists the organization's own channels, and an
empty result offers **Clear filters**. Persona: `reservations_agent`, `property_manager`.

The Reservations section's tabs are **All · Check-in · Guests · Requests · n · Needs a room ·
n** (the counts are open Airbnb requests and unmapped bookings). The hotel front desk (§8.10)
is reached from Check-in.

**Guests** (Reservations › Guests; persona `property_manager`, `reservations_agent`) lists
every guest once (guests are deduplicated per org): tiles for guests, returned at least once,
booked direct after an OTA stay (a direct booking created on or after the departure of a
channel stay) and marketing consent (said yes on a direct checkout); pills **All**,
**Returning**, **Can be emailed** (consent and an email), **Flagged** (a pinned note on one of
their bookings); search by name or country; a table of the guest with which contact details are
on file (never the values), stays, properties, lifetime value per currency, what is happening
now (in house, arrives, the pinned note, the last review score) and the channels they booked
through; and "Win them back direct", which counts who a post-stay direct offer would reach and
links to Automation. **Export** includes contact details and so needs `booking:read_pii`
(audited).

- **RES-1** Bulk actions where safe: assign units, issue access codes, export, tag.
- **RES-2** Every list exportable (CSV/XLSX) under `export:execute`.
- **RES-3** A `modified` badge persists until a human acknowledges it — a silently
  missed date change strands a guest at a locked door.

## 8.2 Reservation detail

| Section | Contents |
|---|---|
| **Header** | Guest, channel logo, OTA reference, status, dates, nights, total, balance, flags, actions bar. |
| **Stay** | Room/unit, rate plan, occupancy (with children's ages), assigned unit, nightly price breakdown from `BookingRoomDay`. |
| **Access** | Issued credentials: type, validity window, delivery state, rotate/revoke actions. Gated by `access_credential:read`; values masked by default. |
| **Guest** | Contact, language, country, stay history, notes, preferences. Gated by `booking:read_pii`. |
| **Financials** | Room revenue, extras, taxes, **OTA-withheld taxes separately**, OTA commission, who collects the payment (Channex `payment_collect`: the guest paid the OTA and there is nothing to collect, or we collect, by card on the booking or by bank transfer from the channel; `payment_type`), expected payout, folio balance, **owner attribution** (which agreement this revenue flows to). A booking the OTA collected never gets a payment schedule (spec 10 §10.4). |
| **Payment** | Instrument metadata (masked card / VCC balance and window). Step-up gated, audited per view. |
| **Operations** | The linked turnover tasks: previous departure clean, pre-arrival inspection, states and photos. |
| **Revisions** | The timeline (§8.3). |
| **Messages** | The linked thread inline, sendable without leaving. |
| **Audit** | Every local action, with actor and surface. |

On screen (design canvas, November 2026) the detail is two columns under the crumb
"Reservations / guest / reference". The wide column holds a header card (property, stay, party,
status chips: status, channel and reference, "Updated by Airbnb today", "Check-in form done",
and the acknowledge button while a change is unacknowledged) with four tiles (**Check-in** with
the policy time, **Check-out**, **Room**, **Door code**: masked until revealed, issued from the
tile when there is none); **Money** (nights × price, extras, taxes, commission, expected payout,
what was collected and charged here, a "Dates changed" callout after a date revision, and the
folio operations behind **Record payment**); **Conversation** (the last messages of the
booking's thread, read under `message:read` without marking it read, a reply box and "Open in
inbox"); **Stay and rooms** (rate plan, nightly prices, unit assignment, no-show, issued
credentials) and **Notes**. The narrow column holds **Guest** (stays count, country, language,
contact sealed behind an audited "Show", **Open as the guest**, which mints a one-hour portal
session for this booking under `booking:read_pii` because the mailed link is stored only as a
hash, and the check-in form state), **Actions** (Check in / Check out, Move to another room,
Change dates, Cancel reservation, with the OTA note when the change belongs to the channel),
a readable **Timeline** (revisions and local events in words with dot bullets, never ISO
timestamps or staff ids) and **Turnover**. Single keys work when focus is not in a field:
**C** check in (or out), **D** change dates, **$** record a payment, **O** open the portal; each
presses the button that shows it. Direct bookings change dates here: the nights the booking holds
count as free for itself, new nights are priced from the rate plan, kept nights keep their price
(`booking:modify`, one booking path); dates that cannot be sold come back on the form with the
reasons in words, not as an error page. Cancel reservation, a refund (amount and method named,
reason typed in the dialog), a no-show and revoking a door code each ask first in a dialog that
names the consequence; an action that is off says why under it, not only in a hover title.

## 8.3 Revision timeline

- One entry per revision, newest first: type, received timestamp, OTA `system_id`.
- A **human-readable diff**: "Departure 14 Mar → 16 Mar (+2 nights, +€230)".
- Raw payload viewable by `property_manager`+ for disputes.
- An unacknowledged-change indicator until a human confirms they saw it.
- **RES-4** A date or unit change automatically regenerates turnover tasks and
  revokes/reissues access credentials (INV-14), and says so in the timeline.

## 8.4 Actions

| Action | Notes |
|---|---|
| Assign / move unit | Only units that are free on every night of the stay are offered: not one that another guest has, that is blocked or out of order; the server checks again when it is saved. Cleaning and the door code follow at once, with the property's own hours. `single_unit` properties skip this entirely. |
| Move to another room type or listing | See §8.4b. |
| Auto-assign | For `multi_unit`/`hotel`: keeps stays contiguous, minimises moves; previewable. |
| Issue / rotate / revoke access | Generates a `AccessCredential` via the `LockProvider` port or manual code entry; schedules delivery by automation. |
| Check in / out | `hotel` kind: full desk flow. STR kinds: an arrival/departure confirmation that flips unit state and starts the turnover clock. |
| No-show | Applies policy fee, releases the unit, records the reason. |
| Modify (direct bookings) | Dates, occupancy, rate plan, extras — reprices and recalculates availability. **OTA bookings are modified at the OTA**; we say so plainly. |
| Cancel | Policy-driven fees, releases availability, notifies guest, revokes access, cancels turnover tasks. |
| Add charge / payment, split folio | See §8.8. |
| Resolve unmapped | See §8.5. |

- **RES-5** Every action states its side effects before committing ("releases 2
  nights on Alfama 2B, revokes the door code, cancels Thursday's clean").
- **RES-6** Permission-blocked actions are visible but disabled with the reason.

### 8.4b Moving a stay

Personas: `property_manager`, `reservations_agent`, the owner-operator at eleven at night. The
boiler broke, two channels sold the same weekend, or a family would be happier in the bigger flat.
In most systems this is an hour of blocking, re-booking and explaining; here it is one page.

- **MOVE-1 Where to.** "Move" lists every room type of the portfolio that is free on all the nights
  that are left, the likely choice first: a bed for everyone, then the same property, the same town
  and the nearest price. Each says what it sleeps, how many are free and what its own calendar asks
  for these nights next to what the guest paid. A place that is too small is offered last and says so.
  Listings the person may not book are left out. Dragging the stay on the calendar opens the same
  page ([06 CAL-2d](./06-inventory-and-rates.md#62-the-calendar-grid)).
- **MOVE-2 What it changes is said before.** Which nights close and open where, that cleaning and
  the door code follow, and that the channel goes on showing the place it sold. "Keep the old place
  closed" is for when something is broken there: it blocks those nights in the same step.
- **MOVE-3 The guest keeps the dates and the price.** Bill, conversation, notes and payments stay
  with the reservation. The new place gets its cleaning and its door code in the same transaction;
  the old code stops, or on the day itself works until the guest is out (`revoke_after`).
- **MOVE-4 In the middle of a stay** only the nights from tonight on move. The nights slept stay in
  the listing they were slept in, for reports and for the owner's statement
  ([17 STMT-10](./17-owner-management.md#172-statement-generation)).
- **MOVE-5 Refused rather than wrong.** Somebody took the place in the meantime: nothing is
  written, the page names the nights and shows what is free now. One of several rooms cannot go to
  another property without the others. A stay that is over, cancelled or not matched to a room type
  says what has to happen first.
- **MOVE-6 The guest is told by a person.** The reservation shows where the stay came from, what
  the channel still shows and whether the guest knows. "Tell Ana" opens the conversation with the
  message written in the guest's language (eight of them); it goes out when somebody presses Send.
- **MOVE-7 And back.** "Move back" is offered as long as the old place is free on the nights that
  are left. It restores the unit and the rate plan and opens what was kept closed.
- **MOVE-8** Every move is a row in `stay_move` and an event like any change of a booking, so
  plugins, automation and the audit log see it. What the channel changes later is applied where the
  guest is now ([05 BK-9](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)).

## 8.5 Mapping resolution queue

The operational face of [05 §5.7](./05-channex-integration.md#57-unmapped-bookings):
every booking whose room type or rate plan could not be resolved, with OTA codes,
ranked suggestions, one-click resolve, and a follow-up prompt to fix the channel
mapping so it cannot recur. Blocks arrival preparation until resolved; never blocks
messaging the guest.

## 8.6 The turnover board

The `ops_coordinator`'s home screen. Portfolio-wide, realtime.

As drawn on the design canvas, the board shows four days side by side from the chosen date
(today by default), one card per task with its status ("Needs cleaner", "Scheduled", "In
progress", "Done"), what it is and its window, and who does it. Tiles above count the week's
turnovers and how many are unassigned, open issues, inspections and the team. "List" and "By
cleaner" show the same seven days as a table and grouped per cleaner. Open issues, and those
closed in the last week, sit below the board. Departures and arrivals for a day live on the
reservation lists (Arrivals, Departures) rather than on this board.

**Layout** — a time-windowed board:

- **Departures lane** — each with checkout time, unit, and the turnover task it
  spawns.
- **Turnovers lane** — tasks ordered by deadline pressure; **same-day changeovers
  pinned to the top with a countdown** (time until check-in minus estimated clean
  duration + travel).
- **Arrivals lane** — check-in time, access-credential state, unit readiness.
- **Map view** — tasks plotted across the city with crew positions (opt-in),
  because routing five cleaners through fourteen apartments is a geography problem.

**Scheduling:**

- **OPS-1** Tasks generate automatically from booking diffs the moment a revision
  lands: departure clean on checkout date, changeover when a same-day arrival
  exists, mid-stay per configured cadence for long stays. An arrival through another listing of the
  same rooms counts ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)):
  the flat that is left at 11 for the party that has the villa from 15:00 is a changeover.
- **OPS-2** Assignment: manual drag, or **suggested routing** that orders each
  cleaner's day by geography and deadline (simple greedy + travel estimates in v1 —
  no route-optimisation research project).
- **OPS-3** A booking modification or cancellation **re-plans affected tasks and
  notifies the assignee** of exactly what changed. Leaving and leaving in a hurry are one clean of
  one unit: when another guest books or gives up the same night, the clean keeps its cleaner, its
  checklist and its notes, and only its window changes. A finished clean is never touched, and a
  cancelled one never stands in the way of the same clean being needed again. Every property is
  planned again each night (`ops.replan`), so a missed event costs hours, not a turnover.
- **OPS-4** Unassigned same-day changeovers within N hours escalate: push to the
  coordinator, then to the property manager.
- **OPS-5** Crews (external cleaning companies) receive tasks under their own
  grants; their members see only their own assignments (`turnover:read_own`).

## 8.7 The cleaner app

A PWA designed for a phone in a stairwell, in the cleaner's language.

- **My day**: an ordered route of tasks with addresses, access instructions, and
  time windows. One tap to navigate.
- Per task: a header with the place, the window and the next arrival, the manager's note,
  big checklist rows, one-tap "supplies to restock" chips (saved with the task's progress as
  `restock:<item>`, the item in the words the cleaner saw, and shown on the coordinator's card),
  and a "Mark clean · n left" button. Every control is at least 44px tall; going offline,
  coming back and the queue emptying are announced to screen readers. Checklist item keys are
  made from the label in any script, and fall back to the item's position when two would clash.
- Per task: checklist (photo-required items enforced), supplies notes, "report
  issue" (creates a `MaintenanceIssue` with photos in ≤3 taps), guest-facing
  info they need (arrival time) and nothing they don't (no financials, no PII
  beyond first name).
- State flow: `assigned` → `accepted` → `on_site` → `done` → `inspected`
  (inspection optional per org).
- **OPS-6** Fully offline-tolerant: the day's tasks are cached; state updates,
  photos and issues queue locally and sync on reconnect with visible pending state.
- **OPS-7** Completing a changeover task flips unit status and can trigger the
  "your place is ready" guest message automatically.
- **OPS-8** Photo evidence is timestamped, geotagged (opt-in), stored per task, and
  retained per the org's dispute-window policy — it is the manager's defence in
  damage disputes and the owner's assurance of quality.

## 8.8 Maintenance

- Issues from cleaners, guests (via portal), owners (via portal) or staff, with
  severity, category, photos.
- Triage on the coordinator's board: assign to `maintenance_tech` or vendor, block
  availability if needed (`UnitBlock`, pushed to channels), track cost.
- Blocks are entered as first and last night (the block is stored half-open, ending the morning
  after) on the unit picked, whose property and room type travel with the choice; removing a
  block asks first.
- Closing an issue with a cost prompts: **rebill to owner?** → creates an
  `OwnerExpense` with the receipt attached, flowing to the next statement.
- Recurring preventive tasks (boiler service, filter change) on a schedule. v1.1.

## 8.9 Folios, charges and invoices

Native to us; Channex has no billing concept.

- **Folio per booking**, splittable, transferable between folios.
- **Charges**: nightly room revenue posting, extras, **tourist/city tax with
  per-jurisdiction rules** (per person per night, age exemptions, caps), cleaning
  fees, damage charges, cancellation and no-show fees.
- **Payments**: card via `PaymentProvider`, cash, bank transfer, OTA-collected,
  virtual cards. OTA-collected amounts and commission reconcile to expected payout.
- **Security deposits**: pre-authorisation hold via the payment provider, release
  or capture with a reason; the STR damage-deposit flow, first-class.
- **Virtual cards**: balance and charge window surfaced with a deadline reminder —
  a missed VCC window is unrecoverable revenue.
- **Invoices**: gapless sequential numbering per property (a legal requirement in
  most of Europe), templates, credit notes, PDF + email, multi-currency with the
  rate recorded at posting.
- **Refunds** require step-up auth and a reason.
- **Night audit** (`hotel` kind) / **daily close** (STR kinds): posts revenue,
  rolls the business date, flags unbalanced folios, feeds the daily report.
  Idempotent and re-runnable.

## 8.10 Front desk (hotel-kind properties)

Everything above applies; additionally, `hotel` properties get:

- **Today board**: arrivals, departures, in-house, with one-click check-in/out.
- **Room rack**: rooms × 14 days, occupied/arriving/departing/blocked/dirty, with
  drag-and-drop moves.
- Registration cards, walk-in creation at the desk, shift handover notes with
  acknowledgement.
- Housekeeping runs on the same `TurnoverTask` model with corridor-style boards
  (by floor) instead of city routing.

## 8.11 Direct and staff bookings

Staff can create bookings directly: availability-checked, priced from the rate
plan, guest created or matched, availability pushed everywhere, confirmation
emailed. Same domain path as the booking engine ([10](./10-booking-engine.md)) —
one booking-creation code path, ever.

The staff form (design canvas, November 2026) has three numbered sections, **1 · Where and
when** (property, room / unit with its sleeping capacity, dates, party), **2 · Guest** (one
**Full name** box split server-side into given name and surname, email, phone, language) and
**3 · Price and payment** (rate plan, a **Total** that overrides the rate plan's price, spread
over the nights in proportion and in whole minor units, the source, whether the money is
already in, recorded on the folio as a payment, and an internal note), with a summary that
stays in view: nightly lines, total, what the payment rules ask for now, **Create
reservation** and **Cancel**. The availability check under section 1 is the same check the
create runs ("Available. 3 nights · minimum stay 2 · …" or the reasons it is not). Typing a
name looks up returning guests (sealed names, so `booking:read_pii`, audited) and picking one
fills the contact and language (an ARIA combobox: Up/Down, Enter, Esc). Create is off while
the check says the stay cannot be sold; a failed create says why next to the button, field by
field, in the host's language. The form is prefilled from `propertyId`, `arrivalDate`,
`departureDate` and `guest` in the URL (the calendar and the command palette), and a `guest`
that matches exactly one returning guest selects them. Persona: `reservations_agent`.

**Owner stays** are created as `UnitBlock`s of reason `owner_stay` (by staff or by
the owner from their portal, subject to agreement terms), reduce availability, and
appear on the statement per the agreement (free, at cost, or at a configured rate).

## 8.12 Acceptance criteria

- An OTA booking is visible within 30 seconds, with turnover tasks generated and
  availability decremented, no manual step.
- A same-day changeover that loses its cleaner is escalated within minutes, not
  discovered at check-in.
- A cleaner with no signal for an hour loses zero updates and zero photos.
- A date modification regenerates tasks and rotates the door code without human
  intervention, and the timeline shows it did.
- A hotel-kind property can run a real front desk; an STR portfolio never sees one.
