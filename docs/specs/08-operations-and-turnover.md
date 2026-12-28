# 08 — Reservations, Turnover & Field Operations

**Status:** `accepted` (2026-09-02) — implemented in M3: reservation list with the shipped views, saved views and CSV export (RES-1..3); detail with revision timeline, acknowledgement, masked access credentials, audited PII and payment-instrument reveals; mapping resolution queue; turnover tasks generated and re-planned from revisions (OPS-1, OPS-3) with same-day windows, greedy routing (OPS-2), escalation (OPS-4), crews (OPS-5); the cleaner PWA with offline queue, photo-required checklists and issue reporting (OPS-6..8); maintenance with availability blocks and the rebill flag for M5; folios, charges, tourist tax, deposits, gapless invoices, daily close; front desk today board and room rack for hotel kinds; staff bookings and direct cancellations on the single booking path; blocks incl. owner stays; INV-14 within the revision's own job. Revised 2026-12-28: cleaners without an account, photos that are really kept, and notifications on their phone (§8.7, §8.7a). Not yet built: map view, bulk actions on the list, registration cards and shift handover, recurring preventive maintenance (v1.1), automated code delivery (M4 automation).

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
**Cancelled this week** (cancelled in the last seven days, whenever it was booked),
**Modified since yesterday**, **Payment action needed**.

The list leads with four filters and their counts: **Arriving this week**, **In house**,
**Balance due** and **Cancelled**; the other shipped views, the date and channel filters,
free-text search and saved views sit behind **More filters**, next to **Export CSV**. The search takes
a booking code, a part of a guest's name (accents and case do not count) or a whole e-mail address or
phone number; parts of the last two find nothing, because the list does not show them and must not
give them away bit by bit. Each row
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

The Reservations section's tabs are **All · Online check-in · Guests · Requests · n · Extras · n ·
Needs a room · n** (the counts are open Airbnb requests, open requests for extras and unmapped
bookings). The hotel front desk (§8.10) is reached from Online check-in, which is the board of who
arrives, what they still have to answer and which guests an authority has to hear of
([10 §10.6a](./10-booking-engine.md#106a-online-check-in)).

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
- **RES-2** Every list exportable (CSV/XLSX) under `export:execute`. A text that a spreadsheet would run
  as a formula (a guest's name is typed by the guest) is written so that it stays a text, and amounts
  carry the decimals of their currency.
- **RES-3** A `modified` badge persists until a human acknowledges it — a silently
  missed date change strands a guest at a locked door.

## 8.2 Reservation detail

| Section | Contents |
|---|---|
| **Header** | Guest, channel logo, OTA reference, status, dates, nights, total, balance, flags, actions bar. |
| **Stay** | Room/unit, rate plan, occupancy (with children's ages), assigned unit, nightly price breakdown from `BookingRoomDay`. |
| **Access** | Issued credentials: type, validity window, delivery state, rotate/revoke actions. Gated by `access_credential:read`; values masked by default. |
| **Guest** | Contact, language, country, stay history, notes, preferences. Gated by `booking:read_pii`. |
| **Financials** | Room revenue, extras, taxes on top of them, **OTA-withheld taxes separately**, a sentence each for the tax inside the price and for the tax the channel pays itself (neither is added or taken off), OTA commission, who collects the payment (Channex `payment_collect`: the guest paid the OTA and there is nothing to collect, or we collect, by card on the booking or by bank transfer from the channel; `payment_type`), expected payout, folio balance, **owner attribution** (which agreement this revenue flows to). A booking the OTA collected never gets a payment schedule (spec 10 §10.4). |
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
hash), **Online check-in** (each step with what is missing, why the door code waits and *Let them in
anyway*, what was left out because of the channel's rules, the report to the authority and the
sheets to print), **Actions** (Check in / Check out, Move to another room,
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
  revokes/reissues access credentials (INV-14), and says so in the timeline. A stay that only grew
  keeps its door code with new hours; hours that were agreed for a day it no longer has lapse
  ([10 §10.5a](./10-booking-engine.md#105a-extras-around-a-stay), UP-6).

## 8.4 Actions

| Action | Notes |
|---|---|
| Assign / move unit | Availability-aware; warns on attribute mismatch and on moving an in-stay guest. `single_unit` properties skip this entirely. |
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
  exists, mid-stay per configured cadence for long stays. A unit has **one clean a day** after its
  guests: the changeover is the departure clean with a deadline, not a second one.
- **OPS-1a** Hours agreed with a guest ([10 §10.5a](./10-booking-engine.md#105a-extras-around-a-stay))
  are the clean's hours: a later check-out opens its window later, an earlier check-in closes it
  earlier, and the assignee is told like for any other change (OPS-3). When two promises leave less
  than the clean needs, the window keeps its full length and the team gets a notice (UP-5).
- **OPS-1b** Guests who booked on a site that only shares a calendar
  ([06 §6.7a](./06-inventory-and-rates.md#67a-calendar-links-with-sites-that-have-no-connection)) leave a
  flat to clean like anybody else, and a house that is sold in more than one way
  ([06 §6.7b](./06-inventory-and-rates.md#67b-combined-listings)) is ready for whoever comes next under any
  of its listings.
- **OPS-2** Assignment: manual drag, or **suggested routing** that orders each
  cleaner's day by geography and deadline (simple greedy + travel estimates in v1 —
  no route-optimisation research project).
  - Where a home is comes from its place on the map (*Booking site* tab of the listing), and
    where a day starts from the crew's starting place, picked as one of the listings. Two flats of
    one listing are five minutes apart, and a home that is not on the map counts as twenty minutes
    from anywhere.
  - Everybody who cleans is planned with: the members of the crews, cleaners who have only a link
    (§8.7a), and whoever has a clean that day already. Hours are read on the clock of each home.
  - A clean that has somebody stays theirs and only gets its place in the order; what nobody has
    goes to whoever is nearest with time left; nobody is asked again for one they declined. The
    board shows "stop 3" on each clean, and the person finds the same order in the cleaner app or
    behind their link.
- **OPS-3** A booking modification or cancellation **re-plans affected tasks and
  notifies the assignee** of exactly what changed, by mail in their language, for jobs from
  today on ([09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails)). When somebody books
  the day the guests leave, or cancels that booking again, it stays the same task with the same person
  and another deadline. A cancelled task is history and never keeps a new one from being planned; a
  finished one is the clean of its day. Moving a stay to another unit plans the same way, at the
  house's own hours. Every home is planned again once a night, so a clean that went missing comes
  back without waiting for the next booking.
- **OPS-4** Unassigned same-day changeovers within N hours escalate: push to the
  coordinator, then to the property manager.
- **OPS-4b** When the guests have gone, the clean can start before its window does: a departure
  that was checked out, or a guest who wrote "we just left"
  ([09 §9.11](./09-messaging-and-inbox.md#911-inbox-autopilot), AP-9), shows as *Guests left* with
  the time on the turnover board and in the cleaner's app. A message never checks anybody out.
- **OPS-4c** Every clean has a page of its own (`/operations/cleans/<id>`, a click on its name on the
  board): who does it and whether they said yes, the list with what is ticked and photographed, what
  is running out, the problems found, a note for whoever cleans, and when each thing happened. The
  host can mark it finished for somebody who forgot, or as checked. A clean that was accepted or
  started can still be given to somebody else.
- **OPS-5** Crews (external cleaning companies) receive tasks under their own
  grants; their members see only their own assignments (`turnover:read_own`).

## 8.7 The cleaner app

A PWA designed for a phone in a stairwell, in the cleaner's language. It is for people who have an
account; who has none uses their link (§8.7a) and sees the same things.

- **My day**: an ordered route of tasks with addresses, access instructions (CLN-4), and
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
  photos and issues queue locally and sync on reconnect with visible pending state. The service
  worker keeps the two pages for cleaners and what they are built from, and nothing else: no page of
  the console, no photo and no calendar stays on a phone. The page can be put on the Home Screen, and
  tells at once about a job that is new, moved or gone
  ([09 §9.13](./09-messaging-and-inbox.md#913-on-the-phone)).
- **OPS-7** Completing a changeover task flips unit status and can trigger the
  "your place is ready" guest message automatically.
- **OPS-8** Photo evidence is timestamped and stored per task — it is the manager's defence in
  damage disputes and the owner's assurance of quality. The phone makes each photo smaller (1280
  pixels, JPEG) before it is sent, which also takes out where and with what it was taken. Only real
  JPEG files are kept, at most 40 for a clean, in the database (`clean_photo`), and served to
  signed-in people with `turnover:read` or to the cleaner whose job it is. They go after 90 days
  (`retention.purge`); those of an open problem stay until it is solved.
  *Not in this version:* geotags, and a period of one's own.

## 8.7a A cleaner without an account

*Personas: the `cleaner`, and the owner-operator or `ops_coordinator` who hands out the work.*

Many hosts work with one person who has a phone, no company e-mail and no wish for another
password. **Operations → Cleaners** gives them a page behind a personal link.

- **CLN-1 The link is all it takes.** A cleaner is a name, a language (English, French, Spanish,
  Portuguese, Arabic) and, if there is one, a phone number and an e-mail address. The host sends the
  link in WhatsApp or by SMS with a sentence that is already written in the cleaner's language, by
  e-mail, or copied; to somebody who stands beside them they show it as a code to scan. Whoever has the link has the page, so a lost phone is answered with a new link,
  which ends the old one at once. The address holds a random key; the database keeps its hash, and
  the key itself sealed, so that the host can send the same link again. No search engine and no
  other site gets to see it. The host sees when it was last opened; their own look does not count.
- **CLN-2 Every home has somebody.** *Who cleans what* names the regular cleaner of each home: a
  person with a link, or somebody of the team. New cleans there are theirs by themselves, and so are
  the open ones nobody has when the name is saved. Any single clean can still go to somebody else.
  How many cleans of the next two weeks have nobody stands next to each home.
- **CLN-3 Who hears what, by mail and on the phone.** A job for the next 14 days is told at once; later ones are on
  the page and in the calendar. A change, a cancellation, a job that went to somebody else, and
  guests who left early are told too. In the evening before (17:00 to 20:00 where the home is) one
  mail lists everything for tomorrow, in order. When a home gets a regular cleaner, only the jobs of
  today and tomorrow are worth a mail each. Who takes a clean for themselves is not told about it.
  One button on the page brings the same news as a notification, for who has no address or reads no
  mail ([09 §9.13](./09-messaging-and-inbox.md#913-on-the-phone)).
- **CLN-4 The page.** Today's jobs first, then tomorrow's as cards; what is later is one line each.
  A job says from when until when, the address with the way there, when the guests left, when the
  next ones arrive and how many they are, the host's note, and **how to get in**: from the day before
  until the clean is finished or its day is over, and never in a mail, in the calendar, in the
  audit log or through the API. Guests' names are nowhere on it. One button is the next step: *I'll do
  it*, *I'm there*, *Finished*. Steps can be skipped, pressed twice, and taken back. The list,
  its photos and what is running out are as in §8.7. The page opens without a signal, and what was
  done in a cellar is sent by itself later, in the order in which it was done. With several new jobs one
  button says yes to all of them: to those that stood on the page when it was pressed, and to none that
  came since (`acceptCleans`).
- **CLN-5 "I can't do it."** Until the day is over, a job can be refused with one touch and, if they
  like, a reason. It is nobody's again at once, the team hears it at once (`clean_declined`), the
  board shows who said no and why, and the same person is not asked again by itself.
- **CLN-6 In their own calendar.** A calendar feed behind the same key (`/clean/<key>/calendar.ics`)
  shows the jobs in the phone's calendar, with address and hours, without how to get in.
- **Problems** found while cleaning become a maintenance issue with their photos, and the team is
  told (`cleaner_problem`).

A cleaner with a link is not a user: they have no role, cannot sign in, take none of the plan's
user seats and see only what is theirs. Their id stands in `TurnoverTask.assignee_id` like a
user's. Removing them ends the link, leaves what they did on record and says how many cleans have
nobody now. Assistants and scripts have `list_cleans`, `assign_clean` and `list_cleaners`
([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)); none of them returns a link
or how to get in.

## 8.8 Maintenance

*Personas: the `ops_coordinator`, who gives repairs out and decides who pays; the `maintenance_tech`, who
does them; `finance`, who approves what an owner is billed; and whoever at the desk hears of a problem.*

- Issues from cleaners, guests (via portal), owners (via portal) or staff, with
  severity, category, photos. All of them come together on `/maintenance`, the urgent and the oldest first.
- **MNT-1 With somebody.** A repair is given to somebody of the team who may say how it goes
  (`maintenance:update`; technicians first), to a company that comes, or to both. It is to do, in progress or
  done, and one that is with nobody says so. Whoever gets one hears of it at once, in their language
  (`notify.repair_given`, [09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails)), unless they
  took it themselves. A problem written down by somebody who may not give repairs out is told to whoever may
  (`notify.problem_reported`).
- **MNT-2 A technician sees their own**: what is wrong, where it is with a map, and when nobody is there, with
  one press to start and one when it is done. Nobody else's, and nothing about the owner or a bill.
- **MNT-3 When nobody sleeps there.** A repair in one home says until when the home is empty, or until when
  guests are there and how long it is empty after them. Stays of that unit count, nights taken on another
  site and nights the owner keeps; guests who change on the same day leave no day between.
- **MNT-4 Off sale until it is repaired.** Whoever holds `block:manage` takes the home off sale from tonight
  on while they write the problem down, for so many nights, or a whole house with all its units
  (`UnitBlock`, pushed to channels). The repair says until when, with a button that puts it back on sale.
  Nights that are still closed when the repair is done are named, not freed: only a person knows whether the
  paint is dry.
- **MNT-5 The cost reaches the owner once.** It is written in the currency of the listing and stays as it was
  written until somebody changes it. "Bill it to …" is offered where today's agreement lets the owner pay
  for repairs; where it does not, the repair says that the cost stays with the manager. Once the repair is
  done, the cost becomes an `OwnerExpense` that waits for approval (EXP-1), and its receipt is added there
  (EXP-3). From then on the amount is changed under Expenses, not behind the back of whoever approves it. A
  bill that was refused goes out again when the cost was put right. The owner reads "billed to you" once it
  stands on a statement they were sent, not before.
- Blocks are entered as first and last night (the block is stored half-open, ending the morning
  after) on the unit picked, whose property and room type travel with the choice; removing a
  block asks first.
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
- **Refunds** require step-up auth and a reason (FOL-2, FOL-3 below).
- **Night audit** (`hotel` kind) / **daily close** (STR kinds): posts revenue,
  rolls the business date, flags unbalanced folios, feeds the daily report.
  Idempotent and re-runnable.

The money rules (*personas: `finance`, `reservations_agent`, `owner_operator`, and the guest who
reads the same bill; [02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)*):

- **FOL-1 One answer to what a guest owes.** `bookingBalance` in core and `BOOKING_DUE` in SQL are
  the same rule, and nothing does its own sum: the reservation and the list, Today, the check-in
  board, the conversation, Financials, the guest's page, the export and the API. The nights are
  owed from the booking on, not from the daily close that posts them; until then the folio shows
  them as *Nights to come*. A stay the channel collected owes only what was charged here, and the
  channel's payout written down on it (`ota_collected`, `virtual_card`) pays for none of that.
  Channex leaves `payment_collect` empty on Airbnb bookings, where Airbnb always collects, so an
  empty one from Airbnb counts as `ota`. A cancelled stay owes its fees and the nights that were
  slept. Below zero, the guest is owed something, and every place says so: *€80 to give back*.
- **FOL-2 A refund is money that went.** It is a row of its own below zero that names its payment
  (`refund_of`); the payment stays what it was. A payment taken by the payment service goes back
  through it, whole or in part, never more than is left of it, and a second press is not a second
  refund. When the service refuses, nothing is written down and the page says so. Cash, a transfer
  or a payment recorded by hand can only be written down as given back, and the dialog says that no
  money moves.
- **FOL-3 A cancellation settles the bill.** The dialog names the sums before anybody presses the
  button: what the guest has paid, the fee of this home's own policy, and what goes back or is still
  owed with that fee and without it, because a host may let somebody go. The charges of a stay that
  never began (extras, city tax, VAT) come off again, each with a line of its own; the fee goes on.
  A guest who cancels on their own page gets the rest back at once, over all the cards they paid
  with; what no service can send back (cash, or a refund that was refused) goes to finance as a
  notice, with the amount. When the team cancels, no money moves by itself: cancelling and refunding
  are two permissions, and the reservation offers the second. A stay that has begun keeps its
  charges, because only a person knows which of them were used.

## 8.10 Front desk (hotel-kind properties)

Everything above applies; additionally, `hotel` properties get:

- **Today board**: arrivals, departures, in-house, with one-click check-in/out.
- **Room rack**: rooms × 14 days, occupied/arriving/departing/blocked/dirty, with
  drag-and-drop moves.
- Registration cards (the printed sheet of the online check-in, with the rules and the lines to
  sign), walk-in creation at the desk, shift handover notes with acknowledgement (not built yet).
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
stays in view: nightly lines, total, what the payment rules ask for and when, with a box that lets
them ask the guest by themselves ([10 §10.4b](./10-booking-engine.md#104b-payment-rules)), **Create
reservation** and **Cancel**. The availability check under section 1 is the same check the
create runs ("Available. 3 nights · minimum stay 2 · …" or the reasons it is not). Typing a
name looks up returning guests (sealed names, so `booking:read_pii`, audited) and picking one
fills the contact and language (an ARIA combobox: Up/Down, Enter, Esc). Create is off while
the check says the stay cannot be sold; a failed create says why next to the button, field by
field, in the host's language. The form is prefilled from `propertyId`, `arrivalDate`,
`departureDate` and `guest` in the URL (the calendar and the command palette), and a `guest`
that matches exactly one returning guest selects them. A guest who has not said yes yet gets a
price by a link: *Send a quote instead* under the summary takes along what was typed
([10 §10.5b](./10-booking-engine.md#105b-quotes)). Persona: `reservations_agent`.

**Owner stays** are created as `UnitBlock`s of reason `owner_stay` (by staff or by
the owner from their portal, subject to agreement terms), reduce availability, and
appear on the statement per the agreement (free, at cost, or at a configured rate).

## 8.11a Double bookings and the way out

*Personas: the owner-operator on the worst morning of their year, and the `reservations_agent` who
has to make the call ([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status:
shipped, 2026-12.*

Whatever closes the calendar in time, a booking can slip through: two channels sell the last night
in the same minute, a site that only shares a calendar tells us an hour late
([06 §6.7a](./06-inventory-and-rates.md#67a-calendar-links-with-sites-that-have-no-connection)), an
owner blocks nights somebody just booked. How bad it gets is decided by how soon the host knows and
by how quickly somebody has another bed. *Reservations → Double bookings*
(`/reservations/double-bookings`) appears in the menu only when there is one.

- **DBL-1 Looked for in one place, whatever it came from.** After every booking, every calendar
  reading that changed something, every combination of listings and once an hour, one pure function
  (`doubleBookings`, property-tested) counts who wants which bed: bookings, stays in linked
  calendars and closed nights, across combined listings. Each is told once, as a critical alert, at
  the top of the front page and in a notice to the team ([09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails)),
  and the alarm goes away by itself when one of the stays has gone somewhere else. Nights the host
  closed after a stay was booked are the host's own doing, not a second guest.
- **DBL-2 Everybody is shown, with who came last.** Each party has its dates, its channel, when it
  booked or was first seen, and what it paid. The proposal is to move whoever came last; any other
  can be picked with *Move this stay instead*, and whoever somebody has begun to move stays the one
  until another is picked.
- **DBL-3 Another bed, best first.** Up to five of the host's own homes that are free on all of the
  guest's nights and big enough: the same house, then the same town, then elsewhere; a price near
  what they paid, and rather a bit more than less. When nobody said how many they are, homes as big
  as the one they booked come first and a smaller one says so. *Keep it free* closes those nights
  (a `UnitBlock` with the reason `rebooking`) before anybody writes to the guest.
- **DBL-4 The letter is a draft.** *Write to them* opens the conversation with a letter in the
  guest's language: that they were booked twice, that the mistake is the host's, what is offered,
  and that they can cancel at no cost. It says *I am keeping X free for you* only while X really is
  kept free; without a home it asks about other dates. A person reads it, changes it and sends it.
  For a guest only another site can reach, the page gives the text to copy.
- **DBL-5 One step to the other home.** *Make the booking there* opens the form with the guest, the
  dates and the price they agreed to; saving it opens the nights that were kept for them in the
  same transaction, so nobody can slip in between. A booking that came through a channel is moved
  or cancelled by that channel: the page says so and clears itself when the channel does.
- **DBL-6 No fee for the host's mistake.** A direct stay is ended here without the cancellation fee
  the policy would ask for.
- **DBL-7 It may be the same guest.** A stay in a site's calendar and one the host typed in with
  slightly different dates can be one person: *It's the same guest* settles it for good. *Leave it
  as it is* ends the reminders and keeps the case on the page; whoever reads bookings can press it, as with
  any alert ([11 §11.4](./11-dashboards-and-analytics.md)).
- **DBL-8 Nothing is forgotten.** Homes kept for a double booking that is solved are listed as
  *Still kept free* until somebody puts them back on sale.

**For the assistant and scripts:** `list_double_bookings` reads who wants the same bed, who came last
and which homes are free ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).
Moving a guest is left to people.

## 8.12 Acceptance criteria

- An OTA booking is visible within 30 seconds, with turnover tasks generated and
  availability decremented, no manual step.
- A same-day changeover that loses its cleaner is escalated within minutes, not
  discovered at check-in.
- A cleaner with no signal for an hour loses zero updates and zero photos.
- Somebody who never saw the product says yes to a clean, does it and proves it with photos from a
  link in a chat, without an account, a password or an app.
- A date modification regenerates tasks and rotates the door code without human
  intervention, and the timeline shows it did.
- A hotel-kind property can run a real front desk; an STR portfolio never sees one.
- Two stays in one bed are known within an hour whatever let them in, and in most cases within
  seconds; from the alarm to a home kept free and a letter to read takes three clicks.
