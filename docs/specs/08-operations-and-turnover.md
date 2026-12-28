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
access-credential state · flagged · free text (who booked, by the start of any word of their name,
in any order, or by their whole email address or phone number; who comes along; a part of the
reservation code). Part of an address or a number finds nobody here: somebody who may not read them
could spell one out, letter by letter.

Shipped views: **Arrivals today**, **Departures today**, **In stay**,
**Same-day changeovers**, **Unassigned**, **Unmapped**, **No access code issued**,
**Cancelled this week**, **Modified since yesterday**, **Not fully paid**, **Payments to follow up**,
**No-shows** (§8.4c).

The list leads with four filters and their counts: **Arriving this week**, **In house**,
**Payments to follow up** and **Cancelled**; the other shipped views, the date and channel filters,
free-text search and saved views sit behind **More filters**, next to **Export CSV**. Payments to
follow up are the stays whose money needs a look today: something is due by now, a virtual card is
about to run out, a guest has paid too much, or a deposit has to be handed back (§8.9b). A payment
whose day is still to come is not one of them. Stays that are going on or still to come stand first,
the next arrival on top; what is over follows, the latest first; a list by the day of booking starts
with the newest. Each row
reads in words, never in codes or ISO dates: the guest with "2 adults · reference", the
property (or **Needs a room** in amber when the booking is unmapped or unassigned), the stay
("Fri 14 → Mon 17 Nov" over "3 nights · arrives in 11 days"), the channel with its colour
dot, one status word (**Confirmed**, **Checked in**, **Checked out**, **Assign a room**,
**Changed · check** until acknowledged, **No-show**, **Cancelled**), the total and the balance
in words (**Paid by Airbnb** when the channel collected, **Paid**, **€450 due** in amber once its
day has come and in grey before, **€120 to give back**). A flat with one unit is named once, not as
property, room type and unit. The room is owed from the moment of booking, not from the daily close
that posts it; a stay costs its price or the nights already posted, whichever is more, plus what was
added; a channel-collected booking owes only what was charged locally; a cancelled one the nights
that were slept, its fees and what was added (core `bookingBalance`, `stayStatus`, `stayPhase`). The
list, the reservation, the check-in board, Today, Financials, the export and the API all read this
one function, so no two of them disagree. The list shows 50 rows and loads 50 more on
request. On a phone each reservation is a card (guest, property, stay, status, balance); the
table starts at tablet width. The channel filter lists the organization's own channels, and an
empty result offers **Clear filters**. Persona: `reservations_agent`, `property_manager`.

The Reservations section's tabs are **All · Check-in · Guests · Requests · n · Needs a room ·
n** (the counts are open Airbnb requests and unmapped bookings). The hotel front desk (§8.10)
is reached from Check-in.

**Guests** (Reservations › Guests) lists the people behind the reservations, each once: §8.12.

- **RES-1** Bulk actions where safe: assign units, issue access codes, export, tag.
- **RES-2** Every list exportable (CSV/XLSX) under `export:execute`.
- **RES-3** A `modified` badge persists until a human acknowledges it — a silently
  missed date change strands a guest at a locked door.

## 8.2 Reservation detail

| Section | Contents |
|---|---|
| **Header** | Guest, channel logo, OTA reference, status, dates, nights, total, balance, flags, actions bar. |
| **Stay** | Room/unit, rate plan, occupancy (with children's ages), assigned unit, nightly price breakdown from `BookingRoomDay`. When the guests are expected, next to the hour check-in opens (in amber when they come before it), what they asked for when booking and on the arrival form, and the meals that are included ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)). |
| **Access** | Issued credentials: type, validity window, delivery state, rotate/revoke actions. Gated by `access_credential:read`; values masked by default. |
| **Guest** | Who it is here: how often they came, what the team noted about them, and whether they are not wanted back or look like somebody who is not (§8.12), with the way to their page. Contact, address and company are gated by `booking:read_pii`. |
| **Money** | What the stay costs and is made of: nights, each service and tax by the name the channel gives it, **taxes the OTA withheld out of the price separately**, whatever the channel's figures do not explain, and in words which taxes are inside the price, left to us to collect or paid to the channel on top (05 BK-8); OTA commission, who collects the payment (Channex `payment_collect`: the guest paid the OTA and there is nothing to collect, or we collect, by card on the booking or by bank transfer from the channel; `payment_type`), the promotions behind a lower price, what the channel says about getting the money, and what cancelling on the channel costs the guest from which day on, every payment that came in, went back or is still to come with its day, what happens next and by whom, the damage deposit (§8.9b), **owner attribution** (which agreement this revenue flows to). A booking the OTA collected never follows a payment plan (spec 10 §10.4c). |
| **Payment** | Metadata of the cards the channel sent, the newest first (masked card / VCC balance and window); one that was reported to it says so (§8.9 FOL-7). Step-up gated, audited per view. The card a guest let us keep is not one of these: it is named on the Money card and can only be charged or forgotten. |
| **Operations** | The linked turnover tasks: previous departure clean, pre-arrival inspection, states and photos. |
| **Revisions** | The timeline (§8.3). |
| **Messages** | The linked thread inline, sendable without leaving. |
| **Audit** | Every local action, with actor and surface. |

On screen (design canvas, November 2026) the detail is two columns under the crumb "Reservations /
guest / reference". The wide column holds a header card (property, stay, party, status chips:
status, channel and reference, "Updated by Airbnb today", "Check-in form done", and the acknowledge
button while a change is unacknowledged) with four tiles (**Check-in** with the policy time and the
hour the guests are expected, which one press changes, **Check-out**, **Room**, **Door code**:
masked until revealed, issued from the tile when there is none) and what the guests asked for, with
**Tell the cleaners** beside it (OPS-9); **Money** (nights × price, extras, taxes, commission, what
was added, the bill; the payments as a list with their days; one box that says what happens next;
the buttons, the first of which is the one that moves this stay on; the damage deposit; a "Dates
changed" callout after a date revision; and **Charges and invoices** folded away, §8.9);
**Conversation** (the last messages of the booking's thread, read under `message:read` without
marking it read, a reply box and "Open in inbox"); **Stay and rooms** (rate plan, nightly prices,
unit assignment, no-show and back, issued credentials) and **Notes** (who wrote each and when; one the
cleaners read too says so, and every note can be taken back). The narrow column holds **Guest**
(which of their stays this is, country, language, what the team noted about them, contact sealed
behind an audited "Show", the way to their page, **Open as the guest**,
which mints a one-hour portal session for this booking under `booking:read_pii` because the mailed
link is stored only as a hash, and the check-in form state), **Actions** (Check in / Check out, Move
to another room, Change dates, Cancel reservation, with the OTA note when the change belongs to the
channel), a readable **Timeline** (revisions and local events in words with dot bullets, never ISO
timestamps or staff ids) and **Turnover**. Single keys work when focus is not in a field: **C**
check in (or out), **D** change dates, **M** move the stay, **$** record a payment, **O** open the
portal; each presses the button that shows it. On a phone the stay comes first, then the guest, the
money, the actions and the conversation. Direct bookings change dates here: the nights the booking
holds count as free for itself, new nights are priced from the rate plan, kept nights keep their
price (`booking:modify`, one booking path); dates that cannot be sold come back on the form with the
reasons in words, not as an error page. Cancel reservation, a no-show and revoking a door code each
ask first in a dialog that names the consequence, with the fee and what goes back (§8.4); giving
money back and settling a deposit are pages of their own (§8.9); an action that is off says why
under it, not only in a hover title.

## 8.3 Revision timeline

- One entry per revision, newest first: type, received timestamp, OTA `system_id`.
- A **human-readable diff**: "Departure 14 Mar → 16 Mar (+2 nights, +€230)".
- Raw payload viewable by `property_manager`+ for disputes.
- An unacknowledged-change indicator until a human confirms they saw it.
- **RES-4** A date or unit change automatically regenerates turnover tasks and
  revokes/reissues access credentials (INV-14), and says so in the timeline.
- A new arrival time and a new wish from the channel are lines of the timeline too, and so are what
  Booking.com was told and another card that came (05 BK-13).

## 8.4 Actions

| Action | Notes |
|---|---|
| Assign / move unit | Only units that are free on every night of the stay are offered: not one that another guest has, that is blocked or out of order; the server checks again when it is saved. Cleaning and the door code follow at once, with the property's own hours. `single_unit` properties skip this entirely. |
| Move to another room type or listing | See §8.4b. |
| Auto-assign | For `multi_unit`/`hotel`: keeps stays contiguous, minimises moves; previewable. |
| Issue / rotate / revoke access | Generates a `AccessCredential` via the `LockProvider` port or manual code entry; schedules delivery by automation. |
| Check in / out | `hotel` kind: full desk flow. STR kinds: an arrival/departure confirmation that flips unit state and starts the turnover clock. |
| No-show, and back | From the day of arrival on, for each room whose guests have not come: charges the fee of the policy, which staff can change or waive before confirming, puts the nights that are left back on sale, stops the door code and the cleaning, gives back what was paid beyond the fee, and tells Booking.com in the same press (NS-9). **They came after all** takes it back. See §8.4c. |
| Modify (direct bookings) | Dates, occupancy, rate plan, extras — reprices and recalculates availability. **OTA bookings are modified at the OTA**; we say so plainly. |
| Cancel | Charges what the policy asks for on that day (staff can change or waive it), gives the rest back by the way it came, releases the nights, revokes access, cancels turnover tasks. Only for bookings made here: see RES-7. |
| Add charge / payment, split folio, give money back | See §8.9. |
| Resolve unmapped | See §8.5. |

- **RES-5** Every action states its side effects before committing ("releases 2
  nights on Alfama 2B, revokes the door code, cancels Thursday's clean").
- **RES-6** Permission-blocked actions are visible but disabled with the reason.
- **RES-7** An action that makes no sense any more is not offered, and one sentence says why (core
  `stayChoices`, used by the page, the actions and the API alike). Moving and cancelling need nights
  that are left; dates can change until the guest has left; a door code can be issued only while
  somebody may still use it. A guest who leaves early is a change of dates, not a cancellation. A
  request to cancel a stay whose nights are over is refused with 409 `stay_over`.
- **RES-8** A reservation that a channel sold is cancelled and changed on that channel, by us and by
  the guest: the page names the channel instead of showing a button (core `ownBooking`). Cancelled
  only here, the channel would still send the guest.

Cancelling and marking a no-show happen in one dialog. It says what the policy asks for today, lets
staff type another amount, and says under it, with every key, what follows: how much goes back to the
card by itself, how much somebody has to hand over because it came in cash or by bank transfer, and
what is still to be paid. The same function decides it on the page, in the action and for the guest
who cancels on their own page (`cancellationFee`, `stayEnding`).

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

### 8.4c A guest who never came

Personas: `reservations_agent` and `property_manager` at the desk; `ops_coordinator` and `finance`
feel it afterwards. A booking nobody turns up for is a stay that does not take place, and every part
of the product has to hear of it. Otherwise the room stays closed on every channel, somebody cleans
a clean flat, and the guest is asked how they liked it.

- **NS-1 Per room, from the day of arrival on.** Each room whose guests have not come can be marked
  once their day has begun where the property is; a room somebody has checked in to cannot. The
  dialog says before anybody confirms which nights go back on sale, that the door code stops and
  that nobody cleans, what the policy asks for, and what goes back by which way (§8.4). Rooms that
  are alike are told apart ("Double room (2 of 2)"). Permission `booking:check_in_out`; nobody else
  sees the buttons.
- **NS-2 The nights say so themselves.** `stay_state.state = 'no_show'` and the status `no_show` of
  the room's nights are written together, by one function and nowhere else. Whatever counts nights
  counts the `confirmed` ones, so a night nobody comes for is free on every channel and on every
  listing that shares the rooms ([06
  §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), and is no sold night
  in a report or on an owner's statement. Where only some rooms of a booking are no-shows, the
  others go on like any stay.
- **NS-3 Nobody works for them.** The clean after them is planned again for who really comes and
  goes, the unit is free for another guest, the door code is revoked, and no automated message goes
  out any more, except the one that says a booking is cancelled. Today, the check-in board, the
  front desk, the calendar, the guest-registration file and the reports of who comes leave them out.
  The view **No-shows** in the list of reservations has them.
- **NS-4 The bill.** Where we collect the price, the nights of the room come off and the fee goes
  on, so nobody owes both. When it was the last room of the stay, extras, tax and cleaning that were
  never used come off too. Nights that the daily close has posted already are taken off with a line
  for the difference: a line that stands on a bill is never changed, so an invoice stays what it
  was. Whoever marks the same room again corrects the fee; nothing is charged twice. What a channel
  collected is between it and its guest.
- **NS-5 The fee is for a person to collect.** Nothing is charged to a kept card and nobody is
  written to by itself, as with a cancellation: a charge for a stay that did not happen is one a
  guest disputes, so somebody decides about it. The box of FOL-1 says so and offers the card, the
  link or writing down the money. The days and amounts that were agreed ([10
  §10.4c](./10-booking-engine.md#104c-payment-plans)) rest as they are.
- **NS-6 They came after all.** One press takes it back, for as long as the channel has neither
  cancelled the booking nor heard of the no-show (NS-9). The dialog first says what it found: nights
  that somebody else has booked since, a unit that is somebody else's by now, what is then to be
  paid, that they need a new door code. It goes ahead even when the nights are gone, because the
  guest is standing at the door: that is a double booking, with everything that helps to solve one
  ([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)). The nights close again on every
  channel, the cleaning is planned, the fee comes off, what was agreed goes on, and a new code is
  made.
- **NS-7 What the channel says afterwards.** A cancellation leaves a no-show a no-show, with its
  fee. Other dates, another room type or a cancellation that is taken back mean that the guest comes
  after all, and everything of NS-6 follows by itself. A channel that takes one room off the booking
  takes the one nobody came for, not the one somebody sleeps in ([05
  BK-9](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)).
- **NS-8 The guest can read it.** Their page says that the host did not see them arrive and asks
  them to write at once if they are still on their way, shows what is owed for it, and no longer how
  to get in ([10 GUIDE-3](./10-booking-engine.md#106b-guest-guide)).
- **NS-9 Booking.com hears it in the same press.** When the last room of its reservation is marked,
  the dialog has the box "Tell Booking.com now". It is ticked once the day of arrival is over. On
  that evening it is not, because they may still come; the alert of the next day is what reminds of
  it ([11 §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)). The dialog says what
  follows: Booking.com cancels the reservation, writes to the guest and takes commission on the fee,
  and none when there is no fee. Where Booking.com collected the price, a second box waives its fee
  instead. One room of several cannot be reported this way, and the dialog says that its extranet
  can. Afterwards the reservation says since when Booking.com knows, or what it answered, and has
  the button for whoever did not tick the box. Once it knows, NS-6 is over: whoever comes all the
  same gets a new reservation, one press away with the nights and the name filled in. Times and
  rules: [05 BK-13](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop).

Core `nobodyCame`, `stayStatus`, `stayMoney`; `markNoShow`, `takeBackNoShow` and `wayBackOf` in
`packages/jobs/src/no-show.ts`; `writeAbsence`, `comesSql` and `nobodyCameSql` in `@pms/db`. A room
that was marked before December 2026 kept its nights closed: the night job (`availability.recount`)
opens what is left of them and takes them off the bill, once.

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
  no route-optimisation research project). A listing stands where the settings of its booking page
  put it, a crew where it was said to start. Where one of the two is not known, the way counts
  20 minutes: guessed as somewhere far away it would leave the clean without anybody. A person has
  one working day, whatever the number of crews they belong to, and stands once in the list.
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
- **OPS-9 A wish reaches whoever has to do something about it.** What a guest asked for
  ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)) stands
  on the reservation, on the check-in board, on Today, beside the conversation and in the arrivals
  report. Somebody with `note:create` presses **Tell the cleaners** and sends it on, as it is or in
  other words: a note of the reservation that says "Cleaners see this" (`note.visibility =
  'cleaners'`). It then stands on the clean before the guests come, on the board and in the cleaner
  app, and on the clean after they leave, each under its own heading ("For the next guests", "About
  the guests who leave"). Nothing is passed on by itself: a wish may hold what a cleaner has no
  business reading. Whoever answers the telephone may write down when the guests come (the same
  permission); the hour is on the board and in the cleaner app, on the clean of the day they arrive.
- A clean says how much of a hurry it is in: "next guests about 18:30", or "next check-in from
  15:00" when nobody knows the hour. When nobody comes that day it names the day somebody does
  ("next guests Thu 31 Dec"), through another listing of the same rooms too; for a hotel room that
  no arriving guest was given yet it says nothing.

## 8.7 The cleaner app

A PWA designed for a phone in a stairwell, in the cleaner's language.

- **My day**: an ordered route of tasks with addresses, access instructions, and
  time windows. One tap to navigate.
- Per task: a header with the place, the window and when the next guests come (§8.6), what the
  office passes on about the guests who come and those who leave (OPS-9), big checklist rows,
  one-tap "supplies to restock" chips (saved with the task's progress as `restock:<item>`, the item
  in the words the cleaner saw, and shown on the coordinator's card), and a "Mark clean · n left"
  button. Every control is at least 44px tall; going offline,
  coming back and the queue emptying are announced to screen readers. Checklist item keys are
  made from the label in any script, and fall back to the item's position when two would clash.
- Per task: checklist (photo-required items enforced), supplies notes, "report
  issue" (creates a `MaintenanceIssue` with photos in ≤3 taps), guest-facing
  info they need (arrival time) and nothing they don't (no financials, no PII
  beyond first name).
- State flow: `assigned` → `accepted` → `on_site` → `done` → `inspected`
  (inspection optional per org).
- **OPS-6** Fully offline-tolerant: the day's tasks are cached; every step and every tick is
  kept on the phone the moment it is made, so closing the app or a slow answer of the
  server loses none of them, and goes out when there is a signal. Updates of one task
  arrive in the order they were made: a later one waits for one that did not get through.
  An update stays on the phone, with a visible pending state, until the server has taken
  or refused it; a session that lapsed meanwhile is renewed with the refresh token (spec 02
  §2.6), and somebody who has to sign in again finds everything still waiting. The server
  takes an update that comes twice, late, or after the office assigned the task anew, and
  says in the cleaner's words why it refuses one. Issues still need a signal to be sent.
- **OPS-7** Completing a changeover task flips unit status and can trigger the
  "your place is ready" guest message automatically.
- **OPS-8** Photo evidence is timestamped, geotagged (opt-in), stored per task, and
  retained per the org's dispute-window policy — it is the manager's defence in
  damage disputes and the owner's assurance of quality.

## 8.8 Maintenance

- Issues from cleaners, guests (via portal), owners (via portal) or staff, with
  severity, category, photos.
- Triage on the coordinator's board: assign to `maintenance_tech` or vendor, block
  availability if needed (`UnitBlock`, pushed to channels; it takes `block:manage`), track cost.
- Blocks are entered as first and last night (the block is stored half-open, ending the morning
  after) on the unit picked, whose property and room type travel with the choice; removing a
  block asks first.
- **OPS-10 Whose repair it is.** The office gives a repair to one of its people or to
  a company; giving it away makes an open repair assigned, taking it back opens it
  again. A contractor (`maintenance_tech`) sees the repairs they were given and
  nothing else: what is wrong, where, who sleeps there until when and who comes next.
  They say that they are on it and what they did, never the price and never a step
  back; anything else answers "not found" (RBAC-10). Whoever hears of a problem from a
  guest (`reservations_agent`) can write it down without seeing the board.
- **OPS-11 Who pays.** Closing a repair with a cost that the owner pays makes one
  `OwnerExpense`, dated by the listing's own day, that waits for an approval like any
  other ([17 EXP-1](./17-owner-management.md)) and flows to the next statement. When
  the agreement says that the manager bears repairs, the owner pays only with a
  reason, which goes along. A repair that is opened and closed again makes no second
  expense.
- Recurring preventive tasks (boiler service, filter change) on a schedule. v1.1.

## 8.9 Folios, charges and invoices

Native to us; Channex has no billing concept.

- **Folio per booking**, splittable, transferable between folios.
- **Charges**: nightly room revenue posting, extras, **tourist/city tax with
  per-jurisdiction rules** (per person per night, age exemptions, caps), cleaning
  fees, damage charges, cancellation and no-show fees.
- **Payments**: card via `PaymentProvider`, cash, bank transfer, OTA-collected,
  virtual cards. OTA-collected amounts and commission reconcile to expected payout.
- **Damage deposits**: §8.9b.
- **Virtual cards**: balance and charge window surfaced with a deadline reminder —
  a missed VCC window is unrecoverable revenue.
- **Invoices**: gapless sequential numbering per property (a legal requirement in
  most of Europe), templates, credit notes, PDF + email, multi-currency with the
  rate recorded at posting.
- **Refunds** require step-up auth, and a reason unless the guest simply paid too much; see FOL-3.
- **Night audit** (`hotel` kind) / **daily close** (STR kinds): posts revenue,
  rolls the business date, flags unbalanced folios, feeds the daily report.
  Idempotent and re-runnable.

**What the desk does with money** (personas: `reservations_agent`, `finance`, owner-operator). What a
guest agreed to pay, when, and how it is collected by itself is
[10 §10.4c and §10.4d](./10-booking-engine.md#104c-payment-plans); this is what a person does on the
reservation.

- **FOL-1 One box says what happens next, and whose turn it is.** "We charge €210.00 to Visa ••••
  4242 on Mon 11 May. Ana hears about it on Fri 8 May." It turns amber when it is a person's turn, and
  says why: the guest was asked three times, there is no address to write to, reminders are switched
  off. The first button is the one that moves this stay on: give back what is theirs before collecting
  what is ours, charge a kept card before asking.
- **FOL-2 Collecting.** Charge the kept card (the dialog names the card and the amount; a receipt goes
  out), ask the guest with one press (a message in their language with a link to their payment page),
  copy that link, record cash, a bank transfer or a card terminal, or put a stay from a channel on the
  payment plan that covers it. An amount above what is open is saved only after a tick that says it
  is right. Asked for before its day, the message says that it is still open, not that it is due, and
  the guest's page opens with the payment.
- **FOL-3 Giving back** is a page, not a dialog. It says how much can go back and which payments it is
  from. The money goes to the card it came from, the latest payment first; what came in cash, by bank
  transfer or through a terminal is handed back by a person, and the page says how much of each
  before anything happens. "The stay gets cheaper" lowers the price so that nobody asks for the money
  again; "the price stays" is for a guest who used the wrong card. Money that belongs to a channel
  cannot be given back here. A refund the processor refuses stays owed to the guest and is said so on
  the reservation, on Today and in Financials.
- **FOL-4 Nothing is lost on the way.** A refund is written down before the processor is asked and is
  finished by the sweep when the answer got lost, with the same key, once
  ([10 §10.4d](./10-booking-engine.md#104d-collecting), COL-3).
- **FOL-5 Charges and invoices** are folded away under the money. A guest reads "Breakfast × 2" as
  one line, however often it was pressed; a discount and its reason are lines too, so the bill
  explains its own total. An invoice names what is on it before it is issued. What the product
  charges by its own rules (VAT, city tax, the fee of a cancellation or a no-show; core
  `OUR_CHARGES`) is written in the language of whoever reads it; what somebody typed stays in their
  words.
- **FOL-6 A line is never changed.** A charge that is posted by rule has a key, and whatever is
  posted under the same key corrects it: a second line for the difference, dated the day it was
  found out (`chargeExactly`, keys `…`, `…#2`, `…#3`). So a night, a fee or an extra that comes off,
  goes on and comes off again adds up to what it should, an invoice that was issued stays as it is,
  and the next one carries the difference.
- **FOL-7 A card that does not work.** Beside the card that came with a reservation of Booking.com
  stands "Report invalid card" (`payment:capture`), until the day of arrival begins. Booking.com
  asks the guest for another one, and the page says until when they have time, that another one
  came, or that none did. Then, and not before, it offers "Cancel because of the card"
  (`booking:cancel`), which ends the reservation over there; the nights open when its cancellation
  is here. Neither moves money of ours, so neither asks for the password. Not for a virtual card,
  nor where the channel collects. Times and rules: [05
  BK-13](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop).

### 8.9b Damage deposits

**Personas:** the owner-operator asks, the guest leaves it, whoever looks at the place after them
settles it.

- **DEP-1 It is the guest's money the whole time.** A deposit is never counted as paid, never in the
  revenue, never in the balance. Only what is kept for damage becomes a payment, beside the charge it
  pays.
- **DEP-2 The host never has to choose between a hold and a charge.** A bank keeps a hold for about a
  week, so we count on six days (`HOLD_DAYS`): when that lasts until the day the deposit goes back, the
  card is only blocked and nothing is taken; for a longer stay the amount is charged and given back.
  The editor says how long a stay can be before that changes (three nights with the days we start
  from), and the guest reads which of the two it is before they leave it.
- **DEP-3 It opens and goes back by itself.** The guest can leave it from two days before arrival and
  gets it back the day after departure; both days can be changed. Where no card processor is connected,
  or the guest prefers, it is left in cash and given back by hand.
- **DEP-4 Keeping some of it needs an amount and a reason,** which the guest reads. Damage that costs
  more than the deposit goes on the bill, and the rest is asked for like any other money. Settling is
  final and needs step-up auth.
- **DEP-5 A deposit is never forgotten.** One in cash whose day has come, and one the processor did not
  return (tried again every day), stand under "Money to give back" in Financials, on Today and under
  "Payments to follow up" in the list of reservations.
- **DEP-6 Airbnb guests are never asked for one.** "Most hosts are not allowed to charge a security
  deposit or credit card hold for incidentals"
  ([Airbnb help article 2799](https://www.airbnb.com/help/article/2799), text of October 2026).

A deposit comes with the payment plan (PAY-1) or is asked of one guest from their reservation. A
cancelled stay and a no-show need none any more. Core `operations/deposit.ts` holds the rules, table
`deposit` the state (`asked`, `held`, `settling`, `returned`, `part_kept`, `kept`, `waived`, `lapsed`).

## 8.10 Front desk (hotel-kind properties)

Everything above applies, no-shows included (§8.4c); additionally, `hotel` properties get the
following.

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
already in, recorded on the folio as a payment, or how it comes in: by the payment plan of the
listing, whose days and amounts are written out under the choice, or collected by hand; and an
internal note), with a summary that
stays in view: nightly lines, total, what the plan asks for now, **Create
reservation** and **Cancel**. The availability check under section 1 is the same check the
create runs ("Available. 3 nights · minimum stay 2 · …" or the reasons it is not). Typing a
name looks up returning guests (sealed names, so `booking:read_pii`, audited: that somebody looked,
not for whom), each with how often they came and what the team noted about them, and picking one
fills the contact and language (an ARIA combobox: Up/Down, Enter, Esc). Create is off while
the check says the stay cannot be sold; a failed create says why next to the button, field by
field, in the host's language. The form is prefilled from `propertyId`, `arrivalDate`,
`departureDate` and `guestId` (or `guest`, a name) in the URL, which is how the calendar, the
command palette and a guest's page open it. A stay booked for a guest who was picked is theirs,
whatever is typed about them this time. The form offers no address that a channel lent for another
stay. For a guest nobody wants back it says so, with the reason, and is sent again only as **Create
it anyway** (GST-5). Persona: `reservations_agent`.

**Owner stays** are created as `UnitBlock`s of reason `owner_stay` (by staff or by
the owner from their portal, subject to agreement terms), reduce availability, and
appear on the statement per the agreement (free, at cost, or at a configured rate).

## 8.12 Guests

Everybody who books gets a page by themselves: **Reservations › Guests**. Persona:
`property_manager` (who are my regulars, whom do I not want back), `reservations_agent`
(who is this on the phone); what is on file is erased by the `org_owner` or an
`org_admin`.

- **GST-1 Recognised when they come back.** A booking writes down who booked it exactly
  as the channel said, in a row of its own ([03
  §3.5a](./03-domain-model.md#35a-who-a-guest-is)); the rows of one person are joined.
  It is the same person when the e-mail address is the same, however it is written, or
  the last eight digits of the telephone number are, **and the name says nothing against
  it**: every word of the shorter name stands in the longer one, as itself or as an
  initial, whatever the accents, titles and small words between. A name alone joins
  nobody, and one address with another name is another person. What a channel lends for
  one stay is marked: an address at `guest.booking.com` or `guest.airbnb.com` and the
  number Airbnb shows stop working afterwards, so they are never offered for the next
  booking or for news. When the channel gives a booking to somebody else, it gets
  another guest and its conversation goes along; a cancellation that names nobody
  changes nothing.
- **GST-2 Who is whom is for people to say.** Where the rules cannot know, the list says
  how many guests may be here twice and shows them side by side, with what they booked:
  the same full name and no other country, or one address or number with a related name.
  **Same person** joins them; **Two people** keeps them apart, and nobody asks again.
  Both can be undone there and then. On a guest's page **Some of their stays are missing
  here** finds the others, and **Some of these stays were another person's** takes stays
  out again, also those the rules had joined. Joining destroys nothing: every stay keeps
  the name and the address it was booked with, and the page says when it was another
  one. What a person said wins over the rules, at night too.
- **GST-3 What is known about them.** The page shows every stay on every channel, with
  what they asked for each time, how many nights, what the stays are worth in each
  currency, whether they came, cancelled or did not turn up, when they were last here or
  come next, what the team wrote about them and about their stays, their reviews with
  the answers, their conversations, and whether they want news. An **address and
  number** are shown on request to whoever may read them, and each look is written down.
  What the team noted about a guest stands where it is needed: on every reservation of
  theirs, in the inbox above their conversation and in the command palette.
- **GST-4 The list.** Tiles for everybody, came back at least once, booked direct after
  a channel stay, and wants news; pills **All**, **Came back**, **Want news** (said yes,
  did not take it back, and has an address of their own), **With a note** and **Do not
  host again**; by the latest booking, the most stays or the most nights. A search finds
  the start of any word of a name in any order, a whole address, number or reservation
  code, and a part of an address or number for whoever may read them. **Export** holds
  contact details, so it needs `booking:read_pii` and `export:execute`, and is the list
  as it is filtered. "Win them back direct" counts who one letter after a channel stay
  would reach. Until a guest was asked, nothing says that they want news; the latest
  answer counts, and a host can write down a no but never a yes.
- **GST-5 Not wanted back.** **Do not host again** asks for the reason, because in a
  year nobody remembers it; the reason is encrypted, read by everybody who works with
  bookings, and part of what a guest may ask to see. From then on: a booking of theirs
  on any channel raises an alert at once (`barred_guest_booked`, [11
  §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)) that stays until the arrival day
  is over, the stay is cancelled, or somebody says that it is another person; the
  reservation, the inbox and the palette say so with the reason; our own booking page
  does not take them, with neutral words, and the host hears that they tried; a
  colleague who books for them is stopped once and told why. By an address or a number
  they are recognised with certainty enough to be turned away. **The same name alone
  turns nobody away**: it is shown as "this may be". A channel sells a night without
  asking anybody, so the page also says how to keep them away there, for the stay it can
  still be done for: blocking their profile on Airbnb, reporting misconduct on
  Booking.com between check-in and seven days after check-out. **Host them again**
  deletes the reason.
- **GST-6 Forgotten.** On request, and by themselves some time after the last stay or
  the last message ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)).
  Before somebody erases a guest, one page says what goes, what stays and why, and who
  else has it. **What goes:** name, address, number and language on every reservation of
  theirs, the names of those who came along, messages and files, wishes and home
  address, arrival forms, notes about them, the words of reviews and answers, the digits
  of cards, the reason not to host them, the message the channel sent. **What stays:**
  the stays with their dates, prices, codes and the country, payments and invoices, the
  ratings, and owner statements, whose lines say "Guest". A stay to come and a deposit
  that is still held stand against it; open money is pointed out. What a channel repeats
  afterwards about an old stay is not taken in again, and somebody who books or writes
  anew starts anew. Everywhere a name would stand it says "Guest without a name". It
  asks for the password and is written down without the name.
- **GST-7 A copy for the guest.** Everything on file about a person, in the language
  they speak, on a page to print or save as a PDF, and as a file (JSON) for another
  program: stays with what they paid, messages, requests, reviews and what was written
  about them, where it comes from, who else has it and until when it is kept. Our own
  notes can be left out, and the page then says to the host that they are.

The same goes for programs and assistants that work for the host ([04
§4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)): they find guests, read
and write notes, and mark somebody as not wanted back. Joining two guests and erasing
one are left to a person.

## 8.13 Acceptance criteria

- An OTA booking is visible within 30 seconds, with turnover tasks generated and
  availability decremented, no manual step.
- A same-day changeover that loses its cleaner is escalated within minutes, not
  discovered at check-in.
- A cleaner with no signal for an hour loses zero updates and zero photos.
- A date modification regenerates tasks and rotates the door code without human
  intervention, and the timeline shows it did.
- A hotel-kind property can run a real front desk; an STR portfolio never sees one.
- Somebody who stayed through Booking.com and books again through Expedia with the same telephone
  number has one page with both stays, without anybody doing anything.
- After a guest was erased no column of any table holds a word of them, and every total is what it
  was.
