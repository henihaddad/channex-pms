# 08 — Reservations, Turnover & Field Operations

**Status:** `accepted` (2026-09-02) — implemented in M3: reservation list with the shipped views, saved views and CSV export (RES-1..3); detail with revision timeline, acknowledgement, masked access credentials, audited PII and payment-instrument reveals; mapping resolution queue; turnover tasks generated and re-planned from revisions (OPS-1, OPS-3) with same-day windows, greedy routing (OPS-2), escalation (OPS-4), crews (OPS-5); the cleaner PWA with offline queue, photo-required checklists and issue reporting (OPS-6..8); maintenance with availability blocks and the rebill flag for M5; folios, charges, tourist tax, deposits, gapless invoices, daily close; front desk today board and room rack for hotel kinds; staff bookings and direct cancellations on the single booking path; blocks incl. owner stays; INV-14 within the revision's own job. Not yet built: map view, bulk actions on the list, registration cards and shift handover, recurring preventive maintenance (v1.1). Revised 2026-12-28: §8.4a, how guests get in, takes the place of the door codes M3 made up for a lock that did not exist. Revised 2026-12-29: somebody who cleans or repairs works with a link of their own (§8.7a), photos are kept (OPS-8), each clean has a page for the office (OPS-20), and a place has somebody whose cleans are theirs by themselves (CLN-2).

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

Shipped views: **Arrivals today**, **Departures today** and **In stay** (nobody who has cancelled),
**Same-day changeovers**, **Unassigned**, **Unmapped**, **Way in not ready** (§8.4a),
**Cancelled this week** (cancelled in the last seven days, whenever it was booked),
**Modified since yesterday**, **Payment action needed**.

The list opens with who is here and who comes next, the soonest arrival first; stays that are over
follow, the latest first. The views of what changed or was cancelled start with the latest change.
**Balance due** means owed today: a guest owes the whole stay from the day they arrive, or a fee
after a cancellation. A stay still ahead is not due, and what a channel collects never is. The
Financials page counts the same way (one SQL definition, `owedNow` in `packages/db`).

The list leads with four filters and their counts: **Arriving this week**, **In house**,
**Balance due** and **Cancelled**; the other shipped views, the date and channel filters,
free-text search and saved views sit behind **More filters**, next to **Export CSV**. Each row
reads in words, never in codes or ISO dates: the guest with "2 adults · reference", the
property (or **Needs a room** in amber when the booking is unmapped or unassigned), the stay
("Fri 14 → Mon 17 Nov" over "3 nights · arrives in 11 days"; what was noted counts before the
calendar: nobody who left early is in house, and nobody who did not come), the channel with its colour
dot, one status word (**Confirmed**, **Checked in**, **Checked out**, **Assign a room**,
**Changed · check** until acknowledged, **No-show**, **Cancelled**), the total and the balance
in words (**Paid by Airbnb** when the channel collected, **Paid**, **€450 due**). The room is
owed from the moment of booking, not from the daily close that posts it; a channel-collected
booking owes only what was charged locally; Channex leaves `payment_collect` empty on Airbnb
bookings, where Airbnb always collects, so an empty one from Airbnb counts as `ota`
(`collectedBy`); a cancelled booking owes only its fees (core
`owedMinor`, `bookingBalance`, `stayStatus`, `phaseShown`). **The total is everything the stay costs
the guest**, fees, extras and taxes inside, whoever collects it (`stayTotalMinor`): what is still to
pay is never more than the total beside it, here, on the calendar's card, beside a conversation, on
Today, in the CSV and in the API. The list shows 50 rows and loads 50 more on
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
| **Stay** | Room/unit, rate plan, occupancy (with children's ages), assigned unit, nightly price breakdown from `BookingRoomDay`. When the guests are expected, beside the hour check-in opens (in amber when they come before it), what they asked for when booking and on the arrival form, and what they booked on the channel: meals, promotions, what cancelling costs them there ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)). |
| **Access** | How this guest gets in (§8.4a): the code of every door they pass, since when the door knows it, its hours, whether they were told, and another code for them alone. Codes are covered until somebody with `access_credential:read` asks, which the activity log keeps; they cover themselves after a minute. What stays in sight is never more than a quarter of a code: of four digits the last one. |
| **Guest** | Who it is here: which of their stays this is, what the team noted about them, and whether they are not wanted back or look like somebody who is not (§8.12), with the way to their page. Contact, address and company are gated by `booking:read_pii`. |
| **Financials** | Room revenue, extras, taxes on top of them, **OTA-withheld taxes separately**, a sentence each for the tax inside the price and for the tax the channel pays itself (neither is added or taken off), OTA commission, who collects the payment (Channex `payment_collect`: the guest paid the OTA and there is nothing to collect, or we collect, by card on the booking or by bank transfer from the channel; `payment_type`), expected payout, folio balance, **owner attribution** (which agreement this revenue flows to). A booking the OTA collected never gets a payment schedule (spec 10 §10.4). |
| **Damage deposit** | Whether it is left, how, until when the bank keeps a block, the day it goes back, and what was kept with the reason (§8.9b). |
| **Payment** | Instrument metadata (masked card / VCC balance and window). Step-up gated, audited per view. |
| **Operations** | The linked turnover tasks: previous departure clean, pre-arrival inspection, states and photos. |
| **Revisions** | The timeline (§8.3). |
| **Messages** | The linked thread inline, sendable without leaving. |
| **Audit** | Every local action, with actor and surface. |

On screen (design canvas, November 2026) the detail is two columns under the crumb
"Reservations / guest / reference". The wide column holds a header card (property, stay, party,
status chips: status, channel and reference, "Updated by Airbnb today", "Check-in form done",
and the acknowledge button while a change is unacknowledged) with four tiles (**Check-in** with
the policy time and, until they are here, the hour the guests are expected, which one press changes,
**Check-out**, **Room**, **Getting in**: the covered code with "Code not on the door
yet", "Code ready" or "Code sent" under it, or "Met at the door"; "Details" opens every door) and
what the guests asked for, with **Tell the cleaners** beside it (OPS-19);
**Money** (nights × price, each extra and tax by the name the channel gives it, what the channel's
figures leave unexplained, commission, expected payout, and in words which taxes the price holds,
which it adds and which the guest paid to the channel (05 BK-8);
what was collected and charged here, a "Dates changed" callout after a date revision, and the
folio operations behind **Record payment**); **Conversation** (the last messages of the
booking's thread, read under `message:read` without marking it read, a reply box and "Open in
inbox"); **Stay and rooms** (rate plan, nightly prices, unit assignment, no-show, and under them the
meals, the promotions and what the channel says about the payment) and **Notes** (who wrote each and
when; one the cleaners read too says so, and one that is removed comes back with Undo, by whoever
wrote it and from when they did). The
narrow column holds **Guest** (which of their stays this is, country, language, what the team noted
about them, contact sealed behind an audited "Show", the way to their page (§8.12),
**Open as the guest**, which mints a one-hour portal
session for this booking under `booking:read_pii` because the mailed link is stored only as a
hash, and the check-in form state), **Actions** (Check in / Check out, Move to another room,
Change dates, Cancel reservation, with the OTA note when the change belongs to the channel and what
cancelling there costs the guest from which day on),
a readable **Timeline** (revisions and local events in words with dot bullets, never ISO
timestamps or staff ids) and **Turnover**. Single keys work when focus is not in a field:
**C** check in (or out), **D** change dates, **$** record a payment, **O** open the portal; each
presses the button that shows it. Direct bookings change dates here: the nights the booking holds
count as free for itself, new nights are priced from the rate plan, kept nights keep their price
(`booking:modify`, one booking path); dates that cannot be sold come back on the form with the
reasons in words, not as an error page. Cancel reservation, a refund (amount and method named,
reason typed in the dialog), a no-show and a new door code each ask first and name the consequence;
an action that is off says why under it, not only in a hover title. Hours in the timeline are those
of the place's clock, wherever the reader sits.

**Hours of a stay.** Under the tiles one line gives the arrival and departure hours: the house's
(the property's policy) until something else is agreed with the guest, then the agreed hour with the
house's beside it. "Change" sets either; a promise made in the inbox sets it too (MSG-11). There is
one answer to "from when may they come in", `houseTimes` plus `booking.agreed_checkin` and
`agreed_checkout`, and everything reads it: the turnover's window and same-day squeeze, the door
code's validity (from the arrival hour, an hour's grace after the departure hour), the guest page,
the templates (`{{property.check_in_time}}`, `{{property.check_out_time}}`), the room board and the
API. A changed hour raises `booking.times_agreed`; the worker re-plans the turnover and moves the
code's window. The hours stay with the booking when its dates change.

## 8.3 Revision timeline

- One entry per revision, newest first: type, received timestamp, OTA `system_id`.
- A **human-readable diff**: "Departure 14 Mar → 16 Mar (+2 nights, +€230)".
- Raw payload viewable by `property_manager`+ for disputes.
- An unacknowledged-change indicator until a human confirms they saw it.
- A new arrival time and a new wish from the channel are lines of the timeline too.
- **RES-4** A date or unit change automatically regenerates turnover tasks and moves the door codes
  with the stay (INV-14): another room has another code, other dates give the same code other hours.
  The timeline says so.

## 8.4 Actions

| Action | Notes |
|---|---|
| Assign / move unit | On the reservation, its card, and by dragging on the calendar (CAL-12). One rule for all of them, checked by the server under a lock on the property (RES-7). `single_unit` properties skip this entirely. |
| Move to another type or listing | See §8.4b. |
| Lock a room | "She asked for 201": the stay keeps its room until someone unlocks it; auto-assign and drags leave it alone. |
| Auto-assign | For `multi_unit`/`hotel`: gives a room to every stay that waits for one, back to back so long free stretches survive; nobody who has a room is moved; undoable. |
| How they get in | Nobody issues codes: they follow the stay (§8.4a). By hand, for one guest: another code, typed or made anew, and back to the usual way. |
| Check in / out | `hotel` kind: full desk flow. STR kinds: an arrival/departure confirmation that flips unit state and starts the turnover clock. |
| No-show | The policy's fee and nothing else, the nights left back on sale, Booking.com told on request, undo (RES-10, RES-12). |
| Modify (direct bookings) | Dates: built, priced with everything the guest pays (RES-8). Extras and charges: on the bill. Occupancy and rate plan: cancel and book again for now. **OTA bookings are modified at the OTA**; we say so plainly. |
| Cancel | The policy's fee, waived on request; the rest goes back to the guest's card (RES-11). Releases availability, revokes access, cancels turnover tasks, and writes to the guest when the box in the dialog says so: what was cancelled and what comes back ([09 §9.5a](./09-messaging-and-inbox.md)). |
| Add charge / payment, split folio | See §8.8. |
| Resolve unmapped | See §8.5. |

- **RES-5** Every action states its side effects before committing ("releases 2
  nights on Alfama 2B, revokes the door code, cancels Thursday's clean").
- **RES-6** Permission-blocked actions are visible but disabled with the reason.
- **RES-7** A stay moves to a room of its own type that is in service, not blocked and free on
  every one of its nights, unless its room is locked or the guest has left. Two stays may trade
  rooms in one step. A refusal names the guest or the block in the way. The turnover, its
  same-day window and the door code follow the guest: the code of the old room is revoked and
  the new one issued (INV-14), and the timeline says so.
- **RES-8** New dates for a stay sold here are quoted first, with everything the guest pays:
  nights, fees, extras and taxes, now and after, side by side. Nights the guest already had keep
  their agreed price; added nights take today's, less the discount the new length earns. Fees,
  extras and taxes are counted again on the terms the booking was sold on (BE-14), not on today's.
  The host takes the new price, keeps the old one or types another: a total is always everything
  the guest pays, is spread back over the nights to the cent, and cannot be less than what the stay
  owes besides its nights. The form says what the whole stay would cost booked today when that
  differs, the discount a shorter stay no longer earns, the rules of the rate plan the dates break,
  whether the room changes, what is due next, on which day and who asks for it (the kept card, a
  mail, nobody), and what has been paid too much. Saving writes a revision like any booking change,
  so availability, turnovers, door codes, the bill, the payments and every channel follow, and mails
  the guest the new dates and price when the box says so. Refused when the type is full on a night.
  Undo puts dates, price, discount and room back unless the booking changed again or a night was
  sold, and tells the guest again if they had been told. Persona: `reservations_agent`, with the
  guest on the phone.
- **RES-9** A revision from a channel keeps what belongs to the property: the room, its lock
  and the check-in state stay with each stay as long as its dates and room type still allow it.
  A stay whose new dates clash with the next guest gives up its room and waits for one, in
  sight, instead of overlapping silently.
- **RES-10** A guest who never came is marked room by room, from the day of arrival on. They owe
  what the policy they booked on asks of a cancellation once the arrival has passed, never more than
  their nights, and nothing when the host waives it; the nights not charged come off the bill on a
  line of their own. The nights left go back on sale on every channel at once, nobody cleans after
  them, and the door code stops with the last room of the booking. The dialog says the fee, what
  goes back to the guest and what stays owed before anything happens. When the channel took the
  money, any fee is between the guest and the channel, and nothing changes here. One press puts a
  guest who turns up at two in the morning back; if the room was sold meanwhile the stay waits for
  another one, in sight.
- **RES-11** Cancelling a stay sold here costs what the policy it was booked on
  ([10 BE-18](./10-booking-engine.md)) says of the nights not slept yet, or nothing when the host
  waives it. The stay's own fees, extras and taxes come off with it; what
  somebody charged by hand stays owed; a reduction given on nights that are cancelled ends with
  them, so a stay never costs more cancelled than kept. Whatever was paid beyond that goes back to
  the card it came from (PAY-9). Once a guest has checked in, a stay is shortened (RES-8) or checked
  out, never cancelled: the API answers 409 `already_arrived`.
- **RES-12** Booking.com can be told from the reservation page that a guest never came, that a
  guest's own card does not work, and, once the guest has had Booking.com's time to give another,
  that the booking is cancelled for it. Each appears only while Booking.com takes it (a no-show from
  midnight of the arrival day for 48 hours; a card until the end of the arrival day). The report is
  written down, sent, retried for half an hour when Booking.com cannot be reached, and its answer
  kept: accepted, or refused with the reason and a way to send it again. Told that no fee is asked
  for, Booking.com takes no commission on a no-show.

## 8.4a How guests get in

Personas: the `property_manager`, who is asked "how do we get in?" by every guest; the
`ops_coordinator` and the `reservations_agent`, who put codes on doors; the `cleaner` and the
`maintenance_tech`, who stand in front of them; the guest, at ten at night with a suitcase.

A place **says once how guests get in** (Properties → Getting in, one page for all places, the ones
nobody has said anything about on top). Where nobody has, no code is made up.

| How guests get in | What it means | Who puts the code on the door |
|---|---|---|
| **The same code for everybody** | a keypad or a key box with one code, until the host changes it | nobody, the door knows it |
| **A new code for each guest** | one for every stay, with four to eight digits (six to begin with) | the office, in the lock's app, which keeps a code for each guest with its days; or whoever cleans before the guest, where the keypad or the key box knows one code at a time |
| **Somebody lets them in** | no code; the host's words say who, where, and whom to call when they are late | |

With it goes what it opens (the door or a key box), what guests are told about it, per language and
without the code (we add it, so it changes when the code does), and a note only the host's own people
read. In a place with rooms, a room can have a code of its own on top: the guest is told both, the
front door's and "Room 102". Guests of several rooms come through one front door at any hour, so a
new code for each of them there needs a lock with an app; the page says why the cleaner is not
offered. What was said of one place can be used for others, never the code itself, and "Save and next
place" walks through the ones that are left.

**A stay has exactly the codes of the doors it passes** (INV-14). They come with the booking, on
whatever channel, and go with a cancellation or a no-show. Another room has another code; a guest who
is moved back gets the one they had there. New dates or another hour of arrival keep the code and
change its hours, and the guest is told again. When a place gets another code or another way in, the
guests who were told the old one hear the new one from the automatic message; without one the page
names them, because somebody has to write. One guest can have a code of their own: typed by hand, or
made anew because theirs does not work.

- **OPS-15 No guest is told a code the door does not know.** A code keeps since when the door knows
  it (`set_at`) and, in a lock's app, for which hours. The guest's own page, the automatic message
  (`access_window`) and the answer in the inbox all ask the same question; until the answer is yes the
  page says that the code is not ready yet, the message waits and says for whom (AUTO-8), and the
  inbox tells the host what is missing instead of writing a code. The same holds for a stay with two
  doors of which one does not know its code, and for a stay that has no room yet where rooms have
  codes.
- **OPS-16 What the doors still have to learn is a list**, on "Getting in" for the coming two weeks
  and on Today for the coming two days, the next guest first: the code, big, its hours, and "It is on
  the door", which can be taken back. A code whose hours are wrong for the stay is on it as well (it
  would not open in time, or half a day longer than it should). A code that still opens a door for
  somebody who does not come any more, or who has another one, is listed until somebody took it off.
  Where whoever cleans sets the code, the last clean before the guest shows it on the phone page. The
  clean is not done without it, unless the cleaner says that it could not be set: then the office has
  a problem to look at and the code is on its list again. A tick counts at once, not when the last bed
  is made; without a signal it waits like every other step (OPS-6). When no clean is left before the
  guest, the code is the office's.
- **OPS-17 Whoever works there gets in, too.** The phone page of cleaners and technicians says what
  opens the place today (the code for everybody, or the one that is on the door just now) and the
  note for the host's own people ("the spare key is with the café next door"): for their own open
  work only, from the day before to the day after, without any right to read codes. Nothing of it
  stays on the phone after signing out.
- **OPS-18 A code is a key.** One we make comes from a cryptographic random source,
  has the digits 1 to 9, each at most once, never in steps (3456, 2468), never starting with 12, and is
  not one a guest had at this place in the last 90 days. That fits keypads without a zero, key boxes
  whose buttons are pressed once, and Nuki, which takes six digits, no zero and nothing that starts
  with 12. Codes are sealed in the database, never logged, and covered on every page until somebody
  asks, which the activity log keeps. Who may see one, or say that a door knows it, is in the matrix
  ([02 §2.4](./02-personas-and-rbac.md)). None ever goes to an API key or to a language model: they
  learn that there is one.

`planAccess` in `@pms/jobs` keeps the codes in step, under the lock of the place, after a booking, a
change, another room, other hours, a no-show, another way in, and every night; asked twice it does
nothing the second time.

*Not built yet:* a connection to a lock, which would put codes on doors by itself: a third answer to
"who puts it on the door", beside the office and the cleaner. The integrations page says so
([12 §12.7b](./12-platform-admin-and-billing.md)).

## 8.4b Moving a stay

Personas: the `property_manager`, the `reservations_agent`, the owner-operator at eleven at night.
The boiler broke, two channels sold the same weekend, or a family would be happier in the bigger
flat. In most systems this is an hour of blocking, booking again and explaining; here it is one page.

- **MOVE-1 Where to.** "Move" lists every room type of the portfolio that is free on all the nights
  that are left, the likely choice first: a bed for everyone, then the same property, the same town
  and the nearest price. Each says what it sleeps, how many are free and what its own calendar asks
  for these nights next to what the guest pays. A place that is too small is offered last and says
  so. Places the person may not book are left out. Another room of the same type needs none of this:
  that is RES-7.
- **MOVE-2 What it changes is said before.** Which nights close and open where, that cleaning and
  the door code follow, and that the channel goes on showing the place it sold. "Keep the old place
  closed" is for when something is broken there: it blocks those nights in the same step.
- **MOVE-3 The guest keeps the dates and the price.** Bill, conversation, notes and payments stay
  with the reservation. The new place gets its cleaning in the same transaction, and the guest the
  way in of that place (§8.4a).
- **MOVE-4 In the middle of a stay** only the nights from tonight on move. The nights slept stay in
  the place they were slept in, for reports and for the owner's statement
  ([17 STMT-10](./17-owner-management.md#172-statement-generation)).
- **MOVE-5 Refused rather than wrong.** Somebody took the place in the meantime: nothing is
  written, the page names the nights and shows what is free now. One of several rooms cannot go to
  another property without the others. A guest who was promised a room (the lock of RES-7) moves only
  once somebody has switched that off. A stay that is over, cancelled or not matched to a room type
  says what has to happen first.
- **MOVE-6 The guest is told by a person.** The reservation shows where the stay came from, what
  the channel still shows and whether the guest knows. "Tell Ana" opens the conversation with the
  message written in the guest's language, below whatever was begun there already; it goes out when
  somebody presses Send.
- **MOVE-7 And back.** "Move back" is offered as long as the old place is free on the nights that
  are left. It restores the unit and the rate plan and opens what was kept closed.
- **MOVE-8** Every move is a row in `stay_move` and an event like any change of a booking, so
  plugins, messages and the activity log see it. What the channel changes later is applied where the
  guest is now ([05 BK-9](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)).

## 8.5 Mapping resolution queue

The operational face of [05 §5.7](./05-channex-integration.md#57-unmapped-bookings):
every booking whose room type or rate plan could not be resolved, with OTA codes,
ranked suggestions, one-click resolve, and a follow-up prompt to fix the channel
mapping so it cannot recur. Blocks arrival preparation until resolved; never blocks
messaging the guest. The page (Reservations → Needs a room) leads each stay with its nights and
channel, offers the place's rooms and rates by name, and links to the matching of rooms that would
have prevented it.

## 8.6 The turnover board

The `ops_coordinator`'s home screen. Portfolio-wide, realtime.

As drawn on the design canvas, the board shows four days side by side from the chosen date
(today by default), one card per task with its status ("Needs cleaner", "Scheduled", "In
progress", "Done"), what it is and its window, and who does it. Choosing a person on a card saves
itself, with an undo; a clean somebody has accepted can go to somebody else but not to nobody.
The last choice is "No clean needed", and each day has a line to add one (OPS-12). The place on a card
opens the page of that clean (OPS-20), and while somebody is at it the card says how far they are
("3 of 5 done").
Tiles above count the week's turnovers and how many are unassigned, open issues, inspections and
the team; under them one line offers people for every clean without anybody (OPS-9), the same line
as on Today. "List" shows the same seven days as a table. "By cleaner" shows each person's days in
the best order, with when to start, the minutes on the way, and "Too much for one day" where no
order fits; "Send" beside a day hands it to somebody with a link of their own as a message (CLN-3). Open issues, and those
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
  exists, mid-stay per configured cadence for long stays (OPS-13), but none the day before the
  guests leave. An arrival through another listing of the same rooms counts
  ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)): the flat that is
  left at 11 for the party that has the villa from 15:00 is a changeover. An owner's own stay and a stay of the team are followed by a clean like any other,
  and so is a guest of a site that only shares its calendar ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection));
  a room closed for a repair or a renovation is not, because nobody knows how it is left.
- **OPS-2** A cleaner's day is put in order when it is read, never stored: among all
  orders of the day's cleans (every one of them up to six, greedy by deadline beyond),
  the one that misses no deadline and spends least time on the way. Travel is an
  estimate from the places' positions (20 km/h for the first 8 km, 60 km/h beyond, five
  minutes to park and walk); unknown positions cost nothing and change no order. The
  coordinator sees that order in "By cleaner", the cleaner in their own day.
- **OPS-3** A booking modification or cancellation **re-plans affected tasks and
  tells the assignee** what changed, compared with what they were told before: a clean that is
  theirs, one that moved, one that is no longer theirs ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)).
- **OPS-4** A changeover of today that nobody has escalates: six hours before its window ends the
  coordinators are told, three hours before it everybody who gives cleans. It waits for no quiet
  hours, names the place, and stops when that place's day is over.
- **OPS-5** Crews (external cleaning companies) receive tasks under their own
  grants; their members see only their own assignments (`turnover:read_own`).
- **OPS-9** Every clean without anybody comes with a person who suits it, and the reason
  in words: they usually clean that place (from the last months), they are there that
  day, they are near, or they are free. Only somebody whose crew works in that town is
  suggested, and only while their day still has an order that meets every deadline
  within eight hours. When nobody fits, the line says which: no crew works there, or
  every day there is full. One press gives them all, any of them can be changed first,
  and it can be undone: only cleans still with that person and not accepted yet are
  taken back. A crew's towns are ticked from the towns the portfolio has; none ticked
  means anywhere, and no form asks where a crew sets out from. A clean can be given to anybody in a crew, anybody whose role is
  `cleaner`, and the person looking at the page: whoever is invited as a cleaner can start
  the same day. Somebody in no crew is suggested everywhere while there are no crews;
  beside crews, where no crew works and where they have cleaned before. Whoever said that they cannot
  do a clean is not suggested for it again (CLN-5).
  Persona `ops_coordinator` ([02](./02-personas-and-rbac.md)).
- **OPS-11** Every departure of the next 400 days has exactly one clean, whatever happened
  before it: a cancelled booking, a guest who came and went, dates that moved there and back. A
  cancelled clean stays for the record and never stands in the way of the next one. A clean that
  changes from "check-out" to "same-day turnover" or back is the same clean and keeps its person,
  its ticks and its notes. Besides the planning after every booking, all places are planned again
  every night, so that nothing that was missed stays missed. Finished cleans are never touched.
- **OPS-12** What a person decides, the planner MUST NOT undo. A clean can be added by hand to any
  room and day (a clean, a deep clean, an inspection, fresh linen) with its hours, a note and
  somebody to do it; the dialog says who is in the room that day, and proposes the hours from it and
  whoever cleans there regularly. It stays whatever the bookings do. "No clean needed" takes a planned clean off the board until
  another guest leaves that room that day; it can be put back, with whoever had it. A clean that has
  begun can be neither. The host's assistant counts as a person here.
- **OPS-13** How places are cleaned is set once for all of them and only where it differs for one:
  how long a clean after a stay takes (a clean during a stay counts half, a deep clean twice),
  every how many nights a long stay gets one, and who cleans there regularly (CLN-2). The hours, the order of a day and "Too much for one
  day" are worked out from it, and the coming cleans follow a change at once.
- **OPS-14** There is one checklist for each kind of clean, plus what only one place needs, which
  comes after it. A kind without its own list uses the one after a stay, so that no clean starts
  with an empty list by accident. A line can ask for a photo. The list is read when it is needed, so
  a change reaches every clean that is not finished.
- **OPS-15** to **OPS-18**: how guests, and whoever works there, get in: §8.4a.
- **OPS-19 A wish reaches whoever has to do something about it.** What a guest asked for
  ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)) stands
  on the reservation, on the check-in board, on Today, in the calendar's card, beside the
  conversation and in the arrivals report. Somebody with `note:create` presses **Tell the cleaners**
  and sends it on, as it is or in other words: a note of the reservation that says "Cleaners see
  this" (`note.visibility = 'cleaners'`). It then stands on the clean before the guests come, on the
  board and on the cleaner's phone, and on the clean after they leave, each under its own heading
  ("For the next guests", "About the guests who leave"). Nothing is passed on by itself: a wish may
  hold what a cleaner has no business reading. Whoever answers the telephone may write down when the
  guests come (the same permission); the hour is on the clean of the day they arrive. Personas: the
  `ops_coordinator`, the `reservations_agent` and the `cleaner`.
  - A clean says how much of a hurry it is in: "next guests about 18:30", or on the phone "next guest
    arrives 16:00", the hour check-in opens, when nobody knows. When nobody comes that day it names
    the day somebody does ("next guests Thu 31 Dec"), also in a place with one room that nobody
    numbers, and through another listing of the same rooms; for a hotel room that no arriving guest
    was given yet it says nothing.
- **OPS-20 Every clean has a page** (`/operations/cleans/<id>`): everything there is about it in one
  place, for whoever answers "is the loft ready?". Persona: the `ops_coordinator`.
  - Who does it, with the same choice as on the board, and what they answered; who said that they
    cannot, when and why. Somebody with a link who has not answered can be asked in a chat: the
    question is written in their language, and its link opens that day on their page.
  - The list with what is ticked and the photos of each step, the photos of the home, what is running
    out, and what was found broken, each leading to its repair. The phone sends the ticks a moment
    after the last one, so the page follows a clean while it goes on; the activity log is not told of
    single ticks.
  - The stays before and after it, and what the team wrote about them (OPS-19); a note for whoever
    cleans; and when each thing was said. What nobody said is left out: whoever only says "finished"
    did not say yes in the same second.
  - "Mark finished", from the clean's day on, for somebody who rings instead of pressing, and
    "Inspected". Twice is once. Whoever may give out cleans can put one marked "No clean needed" back
    here, and can delete a photo for good, also of a finished clean, because somebody may be in it: they
    are asked first, and the activity log says who did it.
  - The place on the board, the activity log, the reservation, a repair that was found there and the
    notices "cannot come" and "is ready" lead here.

**Crews and checklists** (`/operations/crews`) is one page: everybody who cleans, with or without a
crew; everybody who works with a link of their own (§8.7a); the towns of each crew, ticked and saved with an undo; how places are cleaned; and the
checklists, each with a ready-made list to start from, written in the person's language. Lines are
typed one after the other with Enter, moved with the mouse or the arrow keys.

## 8.7 The phone page of cleaners and technicians

One page (`/cleaner`) designed for a phone in a stairwell, in the person's language, for `cleaner`
and `maintenance_tech`: their cleans of the day and the repairs given to them. Whoever has an account
signs in; whoever has none opens the same page with a link of their own (§8.7a).

- **My day**: an ordered route of tasks (OPS-2) with addresses, how to get in (OPS-17),
  time windows and the minutes from the place before. One tap to navigate. The day is the places'
  day, whatever the phone's clock says; a step back or forward leads to the next one. A clean says
  when the next guest really comes ("next guest arrives about 18:30 (check-in from 16:00)", "… Wed
  30 Dec, 16:00") or that nobody is booked after.
- **What is coming**: the cleans of the next two months, a line each, so that weeks can be planned.
  Every clean can be answered from the day it is given: yes, "I can't do it" (CLN-5), or one "Yes to
  all" for the new ones that stood on the page when it was pressed, never for one that came since. On the day itself nobody has to say yes before they say that they are there.
- **My repairs**: what is wrong and since when, how urgent, and whether somebody is in the room
  ("Guests are there until Thu 31 Dec, 11:00", "Empty until …"), so that nobody knocks at the wrong
  hour. "I'm on it" and "It is repaired", the latter with what was done and what it cost. Urgent
  repairs stand above the cleans. A cost typed here goes to the owner where the agreement lets it,
  and still needs an approval (§8.8).
- Per task: a header with the place, the window and the next arrival, the manager's note, what the
  office passes on about the guests who come and those who leave (OPS-19), big checklist rows, one-tap "supplies to restock" chips (saved with the task's progress as
  `restock:<item>`, the item in the words the cleaner saw, and shown on the coordinator's card),
  and a "Mark clean · n left" button. Every control is at least 44px tall; going offline,
  coming back and the queue emptying are announced to screen readers. Where the clean puts the next
  guest's code on the door, it stands there big and counts among what is left (OPS-16). Checklist item keys are
  made from the label in any script, and fall back to the item's position when two would clash.
- Per task: checklist (photo-required items enforced; the home has photos of its own), supplies
  notes, "report issue" (creates a `MaintenanceIssue` with photos in ≤3 taps), guest-facing
  info they need (arrival time) and nothing they don't (no financials, no PII
  beyond first name).
- State flow: `assigned` → `accepted` → `on_site` → `done` → `inspected`
  (inspection optional per org). "Pressed by mistake? Go back" opens a finished clean again until the
  day after it, unless somebody inspected it meanwhile: the room is dirty again, and the notice that it
  is ready goes.
- A bell tells them of a clean or a repair that was given, moved or taken back, on the phone too
  when they allow it; a tap opens that day. The page can be put on the Home Screen under its own
  name, and has a small page of settings: language, notifications, quiet hours, signing out.
- **OPS-6** Fully offline-tolerant: the day's tasks and repairs are cached; every step shows at
  once, waits on the phone under the person's own name, and goes out when the signal is back, with the
  number of waiting updates in sight. Ticks survive the phone closing the page, and a photo that is
  still being read takes back nothing that was ticked or added meanwhile. Photos wait on the phone as
  well; one that the phone threw away before there was a signal is said so, to be taken again. An
  update that is refused stays on the page with the reason until it was read, and holds up only later
  ones of the same task; one that meets a lapsed sign-in
  is kept and goes out after signing in again. The service worker serves this page only and keeps
  nothing of the rest of the site.
- **OPS-7** Completing a changeover task flips unit status and can trigger the
  "your place is ready" guest message automatically. A finished inspection marks the room as
  inspected, fresh linen changes nothing. A room that is out of order or out of service stays so
  after a check-out and after a clean: only whoever put it there, or the end of its repair, puts it
  back on sale.
- **OPS-8 Photos are evidence**: the manager's defence in a dispute about damage, and the owner's
  assurance of quality. A photo belongs to a clean and shows a step of its list, the home as it was
  left, or a problem that was found; it says when it was taken and by whom. The phone draws each one
  anew and small (1.5 MB at most, 40 for one clean), so that it goes out over a weak signal and
  without the place a camera writes into a picture; no photo is asked for its position. The office
  sees them on the page of the clean and with the repair, whoever repairs sees those of the problem.
  Who took one by mistake deletes it until the clean is finished; after that only the office can
  (OPS-20). They are forgotten after 90 days, those of a problem a month after its repair ([13
  §13.4](./13-nfr-security-compliance.md#134-retention-schedule)). Owners do not see them in their
  portal yet.

## 8.7a A link of somebody's own

*Personas: the `cleaner` and the `maintenance_tech`, and the owner-operator or `ops_coordinator` who
gives out the work.*

Many hosts work with one person who has a phone, no company address and no wish for another password.
**Crews & checklists → Add somebody** asks for a name and gives them a link. They are on the team like
everybody else, so crews, cleans, repairs and notices know one kind of person only; what is different
is how they get in, and that the link opens the phone page and nothing else
([02 RBAC-13](./02-personas-and-rbac.md#29-requirements)).

- **CLN-1 The link is all it takes.** A name, what they do (clean or repair) and a language
  (English, French, Spanish, Portuguese or Arabic) are enough; a telephone number and an email
  address say where to reach them. The host sends the link by WhatsApp or SMS, from their own phone,
  with a message that is already written in the person's language; by email; copied; or as a code
  that the phone of somebody who stands beside them reads. A lost phone is answered with a new link,
  which ends the old one at once, together with the notifications of the phones that used it. The
  list says when they opened it last, what is ahead of them and how much of it waits for their yes;
  a look by the office or by the preview of a chat does not count. Taking them off the team ends the
  link and gives their open work back, and says how much that is.
- **CLN-2 A place has somebody.** "Who cleans regularly" is said once for all places and again where
  one differs, or from the person's side, with a list of places to tick. New cleans there are theirs
  by themselves, and so are those to come that nobody has when the name is saved. When it is
  somebody else from now on, what the one before had by itself and has not said yes to goes along;
  what was said yes to, or given out by a person, stays, and the line that says "saved" counts both
  and can be undone. Any clean can still go to somebody else. Nobody is asked again for one they
  turned down, inspections and linen are not theirs, and whoever leaves the team is taken off every
  place.
- **CLN-3 Who hears what.** Somebody hears at once, on their phone and, where they have an address,
  by email, of a clean that a person gave them, and when it moves or goes. What became theirs by
  itself is told once it is within two weeks; until then it stands on their page and in their
  calendar. In the evening before, between 17:00 and 20:00 by the clock of the place, one message
  has everything for tomorrow: in the order of the day, each with its hours, and how many still need
  a yes or no. It comes once for each person and day, and names only what is still theirs. Not every
  phone shows notifications: from "By cleaner" the office sends the same day as a chat message, with
  the link that opens it. Whoever gives out the cleans hears nothing of what became theirs by
  itself.
- **CLN-4 The page** is the one of §8.7, in five languages. The key stands in the address, so a phone
  with the links of two companies never mixes them up. It opens without a signal, goes on the Home
  Screen under the name of the company, and gets notifications without anybody signing in. How to get
  into a place stands on it from the day before to the day after (OPS-17), and never in a message, a
  calendar, the activity log or an answer of the API. A link that opens nothing says who can help.
- **CLN-5 "I can't do it."** Until the day of a clean is over, whoever has it can turn it down with a
  press, and with a reason if they like. It is nobody's again at once, whoever gives out the cleans is
  told who cannot and why, the board and the suggestions show who said no, and the same person is not
  suggested again. The reason may be about somebody's health: it stays out of the activity log and is
  forgotten after 90 days.
- **CLN-6 In the calendar of their own phone.** The page's settings hand an address to the phone's
  calendar (`/cleaner/<key>/calendar.ics`; Google Calendar takes it on a computer). It has the cleans
  of the last weeks and of the next two months, each with its hours, address and kind and when the next
  guests come, and follows changes by itself; one without an answer is marked as new. How to get in,
  what the office wrote and the names of guests are not in it, because calendars are shared easily. A
  calendar that asks does not count as somebody opening their link, and one that asks with a key that
  opens nothing any more is told that there is nothing there.

Assistants and scripts have `list_cleans`, `get_clean`, `assign_clean` and `set_regular_cleaner`
([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)); none of them returns a link, or
how to get in.

## 8.8 Maintenance

- Issues from cleaners, guests (via portal), owners (via portal) or staff, with
  severity and photos. The product calls them repairs everywhere.
- **The repairs page** (`/maintenance`) lists what is to be done, the most urgent first, then what
  was repaired in the last 30 days. Every line says where, who reported it, since when and who is in
  the room, and shows the photos that came with it; who repairs it is chosen on the line, saved at
  once, with undo.
- From a conversation (MSG-12): the job carries the thread and the booking, the conversation shows
  its state, and closing it offers the guest a "it is fixed" in their language.
- Triage on the coordinator's board: assign to `maintenance_tech` or vendor, block
  availability if needed (`UnitBlock`, pushed to channels), track cost.
- **Blocks & unit status** (`/operations/blocks`) lists the nights kept free of guests, now and
  ahead, and the state of every room. Blocks are entered as first and last night (the block is
  stored half-open, ending the morning after) with their reason. "Put back on sale" is one press
  with undo. Nights a guest has are refused, with the guest's name, by the page and by everything
  else that blocks a room. Nights another site keeps closed say so ("Closed on Vrbo") and lead to its
  linked calendar instead: they open here when they open there ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)).
- A room set to "out of order" leaves the sale on every night of the calendar until somebody changes
  it back, and the page says how many coming stays are still in it.
- A room kept off sale for a repair is never blocked over a guest: the page says who is in it. When
  the repair is done, the nights that are left go back on sale (a tick, on by default), and a repair
  that is done while its room is still off sale is shown at the top of the page until somebody
  decides.
- **A cost follows the owner's agreement.** Where repairs are deducted from the owner, saving a cost
  asks whether the owner pays and submits an `OwnerExpense`
  ([17 §17.3](./17-owner-management.md#173-expenses)); it reaches the statement after an approval.
  Another cost corrects the same expense, no cost or "we pay" withdraws it, and once it was approved
  or rejected the repair no longer touches it. Where the agreement leaves repairs to the manager, the
  page says so instead of asking.
- **OPS-10** A repair's cost, outcome and vendor MUST survive every later change of the repair.
- Recurring preventive tasks (boiler service, filter change) on a schedule. v1.1.

## 8.9 Folios, charges and invoices

Native to us; Channex has no billing concept.

- **Folio per booking**, splittable, transferable between folios.
- **BILL-1 The bill follows the stay.** For a stay sold here, its fees, extras and taxes are lines
  of their own from the day it is booked. When its dates, party or terms change, the open lines
  change with them. A line that is on an invoice is never touched: a second line carries the
  difference.
- **BILL-2 A night is posted once.** The daily close posts each night as it passes, under a key of
  its own. When the price of a posted night changes afterwards (another total is agreed during the
  stay, a guest leaves early, a channel corrects a booking), the line stays and a second line for
  the same night says the difference, so yesterday's report still adds up.
- **BILL-3 One card for the money.** The reservation page says what the stay costs and why, what was
  paid, what is still to come and when, and what can be done about it, with the reason when
  something cannot: record a payment, send a payment link, give a part back, add a charge, take
  something off, and the damage deposit with whatever is next for it (§8.9b). Lines the product writes are named in the reader's language; words
  somebody typed stand as typed. Writing down money that arrived another way, and asking for money,
  need `folio:update`; moving money on a card needs `payment:capture` or `payment:refund` and the
  password again, asked over the page ([02 §2.6](./02-personas-and-rbac.md#26-authentication-and-step-up)).
- **Charges**: nightly room revenue posting, extras, **tourist/city tax with
  per-jurisdiction rules** (per person per night, age exemptions, caps), cleaning
  fees, damage charges, cancellation and no-show fees.
- **Payments**: card via `PaymentProvider`, cash, bank transfer, OTA-collected,
  virtual cards. OTA-collected amounts and commission reconcile to expected payout.
- **Damage deposits**: blocked on the guest's card or taken and given back, without anybody having to
  think of it: §8.9b.
- **Virtual cards**: balance and charge window surfaced with a deadline reminder —
  a missed VCC window is unrecoverable revenue.
- **Invoices**: gapless sequential numbering per property (a legal requirement in
  most of Europe), templates, credit notes, PDF + email, multi-currency with the
  rate recorded at posting.
- **BILL-4 Which payments an amount goes back from.** Cards first, because that money arrives without
  anybody doing anything, then what somebody has to hand over; the newest payment first in each, and
  what was kept for damage last of all. So one amount can go back in parts, and the form says how much
  goes which way before the button is pressed. It never offers more than is left of what the guest
  paid. A card may be closed by now: everything can be handed over instead. It needs `payment:refund`,
  the password and, when the price changes with it, a reason
  ([10 §10.4b](./10-booking-engine.md#104b-money-that-follows-the-booking), PAY-9).
- **BILL-5 What it does to the price.** What the guest has paid too much goes back, and the price stays.
  Whatever goes back beyond that needs an answer from the host: the stay costs that much less from now
  on, or the guest pays it another way. The first writes a line on the bill with the reason, which the
  guest reads; without it the stay would cost the same as before and the guest would be asked for the
  money again. What was kept for damage comes off the damage.
- **Night audit** (`hotel` kind) / **daily close** (STR kinds): posts revenue,
  rolls the business date, flags unbalanced folios, feeds the daily report.
  Idempotent and re-runnable.

### 8.9b Damage deposits

**Personas:** the owner-operator asks for one, the guest leaves it, and whoever looks at the place
after them (`property_manager`, `front_desk`) settles it.

- **DEP-1 It is the guest's money the whole time.** A deposit is never counted as paid, never part of
  the price or the balance, and in no figure of revenue. Only what is kept for damage becomes a
  payment, beside the charge it pays (`damage`). What is held stands in a figure of its own above the
  payment plans.
- **DEP-2 Nobody has to choose between a block and a charge.** A bank keeps an amount that is only
  blocked for seven days when the guest leaves it themselves, and on a Visa they left with us earlier
  for four days and eighteen hours
  ([Stripe, "Place a hold on a payment method"](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)).
  We count on six days and on four (`HOLD_DAYS`). When that lasts until the day the deposit goes back,
  the card is blocked and nothing is taken; for a longer stay the amount is charged and given back.
  The editor says up to how many nights it stays a block, and the guest reads which of the two it is
  before they leave it. A processor that cannot block an amount (Whop) charges it.
- **DEP-3 It comes and goes by itself.** It opens two days before arrival and goes back the day after
  departure, in the evening (six o'clock where the place is), so that there was time to look around.
  Both days can be changed, for a plan and for one guest. A guest who left their card when they booked
  has nothing to do: that card is used once, as late as lets a block last and on the day they arrive at
  the latest, and the sentence above the booking button had said so with the day. Everybody else gets
  the link on the first day, and once more the day before they arrive; so does a guest whose bank
  refuses the card. Guests of Booking.com and Expedia get it in their conversation there, all others in
  a letter ([10 PAY-12](./10-booking-engine.md#104d-collecting)). Cards are blocked and guests written
  to by day (10 §10.4d).
- **DEP-4 Said before they book.** The deposit stands beside the price on the page of the place, at the
  checkout, in the confirmation and in the form of the team, never inside the sum, with what happens to
  it. Afterwards it is on the guest's page, where they leave it and see what became of it.
- **DEP-5 Keeping some of it needs an amount and a reason,** which the guest reads. It needs
  `payment:refund` and the password, and it cannot be taken back. Damage that costs more than the
  deposit goes on the bill as a whole; the rest is open there and is neither taken from a card nor
  asked for until somebody does so. Whoever does not know yet what the damage costs moves the day it
  goes back; a blocked card no further than the bank keeps it.
- **DEP-6 Cash works too.** A deposit handed over at the door, sent by transfer or left on the host's
  own terminal is written down with how it came. It waits for a person: what was left by hand is never
  given back by itself. When its day has come it stands under "Money to give back" on the Financials page
  ([11 FIN-7](./11-dashboards-and-analytics.md#115b-the-financials-page)). Where no card can be charged,
  the letter about the deposit has the host's own words on how to pay (10 PAY-5).
- **DEP-7 What was decided is carried out.** The decision is written down first, then the processor is
  asked, then what became of it is written down. What it refuses to give back is treated like any other
  money that did not reach a card (10 PAY-9): asked for again once a day for a week, an alert, and two
  buttons on the reservation and on the Financials page. When the bank had let go of a block before some
  of it was kept, the damage stays on the bill, and the reservation says that nothing was taken.
- **DEP-8 Airbnb guests are never asked for one.** "Most hosts are not allowed to charge a security
  deposit or credit card hold for incidentals"
  ([Airbnb help article 2799](https://www.airbnb.com/help/article/2799), text of October 2026).

A deposit comes with the payment plan of a booking ([10 PAY-1](./10-booking-engine.md#104c-payment-plans))
or is asked of one guest from their reservation; "Not needed" takes it back for this guest, and it can
be asked for after all. A stay that is cancelled and a guest who never came need none: one that was
waited for is not any more, one that is held goes back at once.

Core `operations/deposit.ts` holds the days and the rules, `packages/jobs/src/deposits.ts` what is done
(`payments.collect` asks and blocks, `payments.sweep` gives back), the table `deposit` the state:
`asked`, `held`, `settling`, then `returned`, `part_kept`, `kept`, `waived` or `lapsed`.

## 8.10 Front desk (hotel-kind properties)

Everything above applies; additionally, `hotel` properties get:

- **Today board**: arrivals, departures, in-house, with one-click check-in/out.
- **Room rack**: rooms × 14 days, occupied/arriving/departing/blocked/dirty. Moving a guest is
  done on the calendar, which has the same rows with prices above them (CAL-12).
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
**Full name** box split server-side into given name and surname, email, phone, language, about when
they arrive and what they ask for, which they find again on their own page) and
**3 · Price and payment** (rate plan, every fee, tax and discount the website would charge, each of
which can be left off this booking, a **Total** that stands for everything the guest pays and is
spread back over the nights in whole minor units, the source, how it is paid, and an internal
note), with a summary that stays in view: nightly lines, charges, total, when each amount is due,
**Create reservation** and **Cancel**. It is paid by the payment plan, all at once or not at all
until arrival, with a payment link mailed when an amount falls due or not, or it is written down as
already paid. The guest gets the same confirmation a booking on the website gets (BE-7), and
`quote_stay` gives Claude and the API the same price. The availability check under section 1 is the same check the
create runs ("Available. 3 nights · minimum stay 2 · …" or the reasons it is not). A night the
booking rules keep from guests ([06 §6.4](./06-inventory-and-rates.md)) is a remark, like a minimum
stay: the form names it and staff can go on. A reservation for exactly the nights of a guest of a
linked site ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection),
LINK-10) is taken to be theirs, and the form says so: "Vrbo has a guest on exactly these nights. This
reservation is taken to be theirs: you add the name and the price, and the nights count once." Typing a
name looks up returning guests (sealed names, so `booking:read_pii`, audited: that somebody looked,
not for whom), each with how often they came and what the team noted about them, and picking one
fills the contact and language (an ARIA combobox: Up/Down, Enter, Esc). A stay booked for a guest who
was picked is theirs, whatever is typed about them this time, and the form offers no address that a
channel lent for another stay. For a guest nobody wants back it says so, with the reason, and is sent
again only as **Create it anyway** (GST-5). Create is off while
the check says the stay cannot be sold; a failed create says why next to the button, field by
field, in the host's language. Where the type has several rooms, **Room number** lists them, free ones first, with "Choose
later"; a room that is taken is refused before anything is written, by name. The form is
prefilled from `propertyId`, `roomTypeId`, `unitId`, `arrivalDate`, `departureDate` and `guestId`
(or `guest`, a name) in the URL (the calendar, a room on it, the command palette and a guest's page),
and a `guest` that matches exactly one returning guest selects them. Persona: `reservations_agent`.

**Owner stays** are created as `UnitBlock`s of reason `owner_stay` (by staff or by
the owner from their portal, subject to agreement terms), reduce availability, and
appear on the statement per the agreement (free, at cost, or at a configured rate).

## 8.12 Guests

Everybody who books gets a page by themselves: **Reservations › Guests**. Persona:
`property_manager` (who are my regulars, whom do I not want back), `reservations_agent`
(who is this on the phone); what is on file is erased by the `org_owner` or an `org_admin`.

- **GST-1 Recognised when they come back.** A booking writes down who booked it exactly as the
  channel said, in a row of its own ([03 §3.5a](./03-domain-model.md#35a-who-a-guest-is)); the rows
  of one person are joined. It is the same person when the email address is the same, however it is
  written, or the last eight digits of the telephone number are, **and the name says nothing against
  it**: every word of the shorter name stands in the longer one, as itself or as an initial, whatever
  the accents, titles and small words between. A name alone joins nobody, and one address with another
  name is another person. What a channel lends for one stay is marked: an address at
  `guest.booking.com` or `guest.airbnb.com` and the number Airbnb shows stop working afterwards, so
  they are never offered for the next booking or for news. When the channel gives a booking to
  somebody else, it gets another guest and its conversation goes along; a cancellation that names
  nobody changes nothing.
- **GST-2 Who is whom is for people to say.** Where the rules cannot know, the list says how many
  guests may be here twice and shows them side by side, with what they booked: the same full name and
  no other country, or one address or number with a related name. **Same person** joins them;
  **Two people** keeps them apart, and nobody asks again. Both can be undone there and then. On a
  guest's page **Some of their stays are missing here** finds the others, and **Some of these stays
  were another person's** takes stays out again, also those the rules had joined. Joining destroys
  nothing: every stay keeps the name and the address it was booked with, and the page says when it was
  another one. What a person said wins over the rules, at night too.
- **GST-3 What is known about them.** The page shows every stay on every channel, with what they asked
  for each time, how many nights, what the stays are worth in each currency, whether they came,
  cancelled or did not turn up, when they were last here or come next, what the team wrote about them
  and about their stays, their reviews with the answers, their conversations, and whether they want
  news. An **address and number** are shown on request to whoever may read them, and each look is
  written down. What the team noted about a guest stands where it is needed: on every reservation of
  theirs, in the inbox above their conversation and in the command palette.
- **GST-4 The list.** Tiles for everybody, came back at least once, booked direct after a channel stay
  (booked on the day they left it, or later), and wants news; pills **All**, **Came back**,
  **Want news** (said yes, did not take it back, and has an address of their own), **With a note** and
  **Do not host again**; by the latest booking, the most stays or the most nights. A search finds the
  start of any word of a name in any order, a whole address, number or reservation code, a country by
  its two letters or by its name in the reader's language, and a part of an address or number for
  whoever may read them. **Export** is the list as it is filtered and needs `export:execute`; how to
  reach the guests is in it only for whoever may read that (`booking:read_pii`). "Invite them back,
  direct" counts the guests who came through a channel and said yes to news, and exports exactly
  those, for the mail program of the host (AUTO-7: never through a channel). Until a guest was asked,
  nothing says that they want news; the latest answer counts, and a host can write down a no but never
  a yes.
- **GST-5 Not wanted back.** **Do not host again** asks for the reason, because in a year nobody
  remembers it; the reason is encrypted, read by everybody who works with bookings, and part of what a
  guest may ask to see. From then on a booking of theirs on any channel raises an alert at once
  (`barred_guest_booked`, [11 §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)) that
  stays until the arrival day is over, the stay is cancelled, or somebody says that it is another
  person, and whoever looks after reservations hears of it in a notice; the reservation, the inbox and
  the palette say so with the reason; our own booking page does not take them, with neutral words, and
  the host hears that they tried; a colleague who books for them is stopped once and told why. By an
  address or a number they are recognised with certainty enough to be turned away. **The same name
  alone turns nobody away**: it is shown as "this may be". A channel sells a night without asking
  anybody, so the page also says how to keep them away there, for the stay it can still be done for:
  blocking their profile on Airbnb, reporting misconduct on Booking.com between check-in and seven days
  after check-out. **Host them again** deletes the reason, and Undo brings it back as it was.
- **GST-6 Forgotten.** On request, and by themselves some time after the last stay or the last message
  ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)). Before somebody erases a
  guest, one page says what goes, what stays and why, and who else has it. **What goes:** name,
  address, number and language on every reservation of theirs, the names of those who came along,
  messages and files, wishes and home address, arrival forms, notes about them, the words of reviews
  and answers, the digits of cards, the reason not to host them, the message the channel sent, and the
  links with which they paid or left a deposit; an amount that was still to be collected is not asked
  for any more. **What stays:** the stays with their dates, prices, codes and the country, payments,
  deposits and invoices, the ratings, and owner statements, whose lines say "Guest". A stay to come, a
  deposit that is still held and money the guest has to come (paid too much, or on its way back to
  their card, §8.9) stand against it, because afterwards nobody would know whose it is; money they owe
  is pointed out. What a channel repeats afterwards about an old stay is not taken in again, and
  somebody who books or writes anew starts anew. Everywhere a name would stand it says "Guest without a
  name". It asks for the password and is written down without the name.
- **GST-7 A copy for the guest.** Everything on file about a person, in the language they speak, on a
  page to print or save as a PDF, and as a file (JSON) for another program: stays with what they paid,
  deposits, messages, requests, reviews and what was written about them, where it comes from, who else
  has it and until when it is kept. Our own notes can be left out, and the page then says to the host
  that they are.

The same goes for programs and assistants that work for the host
([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)): they find guests, read and
write notes, and mark somebody as not wanted back. Joining two guests and erasing one are left to a
person.

## 8.13 Acceptance criteria

- An OTA booking is visible within 30 seconds, with turnover tasks generated and
  availability decremented, no manual step.
- A same-day changeover that loses its cleaner is escalated within minutes, not
  discovered at check-in: on the phone of the people who can give it to somebody.
- Somebody invited as a cleaner can be given a clean, and hears of it, without any other setup.
- Somebody who has a phone and nothing else is added by name in under a minute, and reads their cleans
  in their own language without choosing a password.
- With a regular cleaner for every place, a week of bookings is cleaned without anybody giving out a
  clean.
- A cleaner who falls ill presses one button; the clean stands under "nobody yet" before the next
  person looks, and nobody has to remember who said no.
- A booking that is cancelled and followed by another one leaves exactly one clean on the board, on
  the day the new guest leaves.
- "Water the plants" for one place is added in under a minute, by somebody who has never seen the
  page, and stands on the cleaner's phone at the next clean there.
- A cleaner with no signal for an hour loses zero updates and zero photos.
- A date modification regenerates tasks and rotates the door code without human
  intervention, and the timeline shows it did.
- A hotel-kind property can run a real front desk; an STR portfolio never sees one.
- Somebody who stayed through Booking.com and books again through Expedia with the same telephone
  number has one page with both stays, without anybody doing anything.
- After a guest was erased no column of any table holds a word of them, and every total is what it
  was.
