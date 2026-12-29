# 11 — Dashboards & Analytics

**Status:** `accepted` — implemented in M6 (v0.5, 2026-09-02); see §11.7 for what shipped and what is deferred. Revised 2026-08-21: owner-facing KPIs and statement reconciliation included.

Two rules keep this module honest:

1. **Every dashboard belongs to one persona and answers one question.** A screen
   full of charts that serves everybody serves nobody.
2. **Every number is defined once, in code, from the KPI dictionary below.** If
   two screens disagree about occupancy, the product has lost the user's trust and
   will not get it back.

## 11.1 KPI dictionary

| KPI | Definition | Notes |
|---|---|---|
| **Rooms available** | `Σ count_of_rooms − out_of_order` per night | Excludes OOO, includes OOS. Room types that are archived, and houses made only of rooms that are counted already ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), are not counted. Neither is a night sold on a site that only shares its calendar ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)): what it was sold for is not known here, and it is no night that nobody wanted. A property counts from the day it was added, or from its first stay when that was earlier: the months before it are missing, not empty. |
| **Rooms sold** | Confirmed room-nights (cancellations and no-shows excluded) | From `BookingRoomDay`, each night where it was slept. Two rooms on one booking are two; a house of seven rooms is seven. Of a booking whose guests came to one of its two rooms, that one counts. |
| **Occupancy %** | rooms sold ÷ rooms available | The single most-quoted number; must never disagree between screens. |
| **ADR** | room revenue ÷ rooms sold | Room revenue only — no extras, no taxes. |
| **RevPAR** | room revenue ÷ rooms available | = occupancy × ADR. |
| **TRevPAR** | total revenue (incl. extras) ÷ rooms available | Extras are what is charged on the bill for that day: fees, extras, and what a guest who never came still owes. VAT, city tax and deposits are not revenue: they are the state's, the town's or still the guest's. |
| **Net ADR** | (room revenue − commission − withheld taxes) ÷ rooms sold | The number that tells you whether a channel is worth it. Withheld is what the channel takes out of the price; a tax it collects on top and pays itself does not count ([05 BK-8](./05-channex-integration.md)). |
| **ALOS** | room-nights ÷ bookings | |
| **Booking lead time** | median days between booking and arrival | Per channel; drives yield windows. |
| **Pickup** | room-nights gained for a target period over the last N days | The pace metric revenue managers actually use. A property that joined within those days is left out: it gained nothing, it arrived. |
| **Pace / OTB vs STLY** | on-the-books vs the same time last year | From the nightly count of the same day last year, or worked out from the reservations where there is none (see §11.5). |
| **Cancellation rate** | cancelled bookings ÷ total bookings | Split by channel; correlates strongly with non-refundable mix. |
| **No-show rate** | no-shows ÷ arrivals | Bookings to which nobody came at all. |
| **Channel mix** | share of room-nights and revenue per channel | Direct is included as a channel. |
| **Commission cost** | Σ OTA commission | Booking.com and Airbnb report it; others are estimated at the channel's usual rate and **labelled as estimated**: 15 % for Booking.com, 15.5 % for Airbnb ([its single host fee](https://www.airbnb.com/resources/hosting-homes/a/simplifying-airbnb-service-fees-746)), 18 % for Expedia, 12 % for Vrbo and 5 % for a Vrbo booking made before 29 October 2026 ([what changed](https://www.rentalscaleup.com/platform-fees-2027/)). A channel we know nothing about has no estimate. |
| **Direct share** | direct room-nights ÷ total | The headline metric for the whole product. |
| **Forecast** | on-the-books + expected pickup − expected cancellations | Simple, explainable model in v1; extension point for better ones. |
| **Sync health** | pending / failed / drifted cells, unacked bookings | Operational, not commercial, but belongs on the manager dashboard. |
| **First response time** | median guest-message first reply | Per channel and per agent. |
| **Review score** | weighted average per channel, plus trend | |

Rules: all money is in the property's currency, and amounts in two currencies are never added: a
table has one line of totals for each, and the overview asks which one to read (a consolidated view
at snapshotted FX is not built). Every number says how it is counted and when; every comparison (the
days before, the same days last year, the budget) is shown only when both sides cover the same thing:
a month a property joined in, or one that has only begun, is not compared.

## 11.2 Role dashboards

Each is a default widget layout the user can rearrange; widgets respect
permissions, so a widget whose data the user cannot see does not render.

### `property_manager` — "Is my hotel OK today?"
Today's arrivals / departures / in-house · occupancy tonight and next 7 days ·
revenue today, MTD, vs budget · **action queue** (unmapped bookings, failed syncs,
overbookings, unassigned rooms, breaching messages) · channel health strip ·
last 24 h bookings feed · review score trend.

### `revenue_manager` — "What should I price?"
90-day occupancy vs pace heatmap · pickup last 7 days by arrival month ·
ADR/RevPAR trend with STLY · **low-occupancy dates needing attention** and
**high-demand dates worth raising** · rate parity table across channels ·
booking-window distribution · yield rule activity and impact · competitor set
(optional plugin).

### `portfolio_manager` — "Which properties need me?"
Property league table (occupancy, ADR, RevPAR, pickup, vs budget) sortable and
exportable · portfolio KPI roll-up · outlier flags (properties down >10% YoY) ·
consolidated action queue by property · channel mix comparison · staff activity.

### `reservations_agent` — "What do I do next?"
Arrivals to check in · departures · unassigned rooms · payment actions ·
messages needing reply · today's notes and shift handover.

### `housekeeping` — "Which rooms, in what order?"
My assigned rooms by priority · departures ready to clean · stayovers ·
inspections pending · out-of-order rooms · maintenance issues raised.

### `guest_relations` — "Who is waiting on me?"
Unanswered threads by SLA remaining · inquiries expiring · response-time trend vs
target · new reviews needing response · sentiment/tag breakdown · templates used.

### `finance` — "Does the money reconcile?"
Revenue by day/channel/property · commission and withheld taxes · **expected vs
received OTA payouts** · outstanding balances and aged debt · tax summary by
jurisdiction · virtual cards expiring soon · invoices issued and credit notes ·
export centre.

### `owner` (external) — served by the owner portal ([17 §17.5](./17-owner-management.md#175-the-owner-portal))

### `viewer` (investor/analyst) — "How is the portfolio doing?"
Occupancy, ADR, RevPAR vs last year and budget · revenue trend · channel mix ·
review score · a printable monthly owner statement. No guest PII, no operational
noise.

### `platform_operator` — "Is the platform healthy?"
See [12](./12-platform-admin-and-billing.md).

### 11.2a Today: the page that fixes itself

Today opens on what needs a person, not on figures. Persona: the host or `property_manager` with
ten minutes in the morning; `front_desk` and `ops_coordinator` see the part their role allows
([02](./02-personas-and-rbac.md)).

- **TOD-1** One line per matter, most pressing first, saying how many, where and since when, with
  the fix worked out beside it: guests waiting (the reply is already written, [09 §9.2a](./09-messaging-and-inbox.md)),
  cleans without anybody (who should take each, OPS-9), stays without a room (the free rooms,
  CAL-12), empty nights this week (a lower price, below), nights a channel refused, repairs
  nobody has, bookings without a rate, and what waits elsewhere (failed payouts, statements to
  approve, disputes, cards that expire). A guest who should have paid is a line once it is the host's
  turn ([10 PAY-11](./10-booking-engine.md#104d-collecting)) and a day has gone by, or the guest has:
  one by name, with the reason, several as a number; not when they pay at the door, and not when nobody
  keeps track of that money here. Rooms that two guests have on the same nights stand first of
  all, with who booked last and the free place that suits them best
  ([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)). Then an Airbnb request, because it
  runs out ([09 §9.12](./09-messaging-and-inbox.md#912-airbnb-requests)). Above the others too are, on the day they
  matter, a code its door does not know while the guest is on the way, and a place somebody comes to
  without anybody having said how they get in; both look two days ahead, and an old code that still
  opens a door is a line further down
  ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)). A matter that is clear is
  not listed. When nothing is left the page says so. While the account is still being set up, the
  page of first steps shows requests and guests who wait on top.
- **TOD-2** A fix is one press, or "look first": the panel under the line shows what will be done
  piece by piece, and every piece can be changed or left out before the press. "Settle at once"
  does the safe ones together (cleans, rooms, refused nights) after listing what it will do.
  Prices and replies are never part of it: each of those is a decision.
- **TOD-3** Every fix says what it did in the place where the line was and can be undone there.
  An undo takes back only what the fix did: a clean somebody else filled in, a room given
  meanwhile or a price changed since is left alone. A reply leaves after half a minute, so
  calling it back is real; when the guest writes in that time, it is held.
- **TOD-4** *Empty nights* are those of the coming seven where a rental is free, or at least half
  the rooms of a type are. Smart pricing's price is offered where it is lower (worked out on the
  spot where smart pricing is off, and nothing is switched on), with its strongest reason and a
  shorter minimum stay where that is what blocks the night; or 10, 15 or 20 % less; never below
  the host's lowest price. Places on autopilot are left to it, and a night somebody priced in the
  last 24 hours is left out for a day.
- **TOD-5** Arrivals, departures and who stays carry the hour agreed, the form, what the guest still
  has to pay and how they get in, with "Arrived" and "Left" on the line; leaving marks the room for
  cleaning. Both can be undone. Somebody who pays on arrival owes the whole stay when they stand
  there, not only the nights the daily close has posted.
- **TOD-6** A line can be put aside for the day ("Not today"), on this device only; it comes back
  tomorrow, or at once with "Show".
- **TOD-7** Today counts rooms, not bookings: a booking of two rooms is two rooms sold tonight.
  Rooms closed for repair or an owner's stay are not for sale and not counted. The day is the one
  at most of the places; when some have another one just now, the page says how many and which (§11.5).
- **TOD-8** Beside the week stands what would earn more: the three best kinds of Opportunities (§11.8),
  with what they can bring at most, for those who may take one up. It is apart from what needs a
  person, because nothing breaks when it waits, and says so in one line when there is nothing.

### 11.2b The Reports overview

*Personas: the portfolio manager who asks how it is going, and the bookkeeper who comes for one
file.*

One page answers the first question and leads to everything else. On top the period (the last 30
days to begin with, because a month that has just begun looks like a bad one), the property and,
where there is more than one, the currency. Then:

- occupancy, average nightly rate, revenue per available night, revenue and how early guests book,
  each against the same number of days before; when a property was not here for all of those days,
  the number stands alone. Six more numbers (direct share, length of stay, cancellations, revenue
  with extras, rate after fees, commission) are one press away, and so is what each of them means;
- occupancy week by week, and revenue by channel;
- **Booked ahead**: the next three months as they are booked now, what the last seven days added,
  and where the same months stood a year ago;
- the properties that earned most, against last year and their budget, with "Furthest behind last
  year" one press away;
- every report the reader may open, by what it is about, each with the question it answers; also in
  the command palette;
- the reports that go out by email, with who gets them and when the next one leaves.

All of it reads the rollups through `dashboardKpis` and `reportsOverview` (`@pms/jobs`), so a number
here is the number in the report behind it and in its files.

**Budgets.** What a property is meant to earn is set for the twelve months of a year on one page
(`/reports/budgets`), next to what the same month earned the year before and what is booked already;
"last year plus 5 %" fills in the months that are still empty. Budgets show in *Month by month* and
*Properties compared*; for part of a month a budget counts for that part. The page needs
`report:read_financial`.

## 11.3 Report catalogue

*Personas: portfolio manager, revenue manager, bookkeeper (`finance`), front desk (the lists of a
day), guest relations.*

Every report has a page of its own with an address that can be kept
(`/reports/city_tax?period=last_month`), a file (Excel or CSV; a PDF by its address) and a letter
that brings it every morning, every Monday or on the 1st.

| Report (`key`) | What it answers | Needs |
|---|---|---|
| **Performance** | | |
| Month by month (`by_month`) | Nights, occupancy, rates and revenue of every month, next to the year before and the budget | `report:read` |
| Day by day (`production_by_day`) | The same for every day | `report:read` |
| Properties compared (`kpi_summary`) | Every property with occupancy, rates, revenue, last year, budget, rate after fees, direct share, cancellations | `report:read` |
| Room types compared (`room_types`) | Which rooms sell, and at what rate | `report:read` |
| Channels compared (`channel_performance`) | Revenue, commission and what is left of it, per channel | `report:read` |
| Booked ahead (`pace_pickup`) | What is booked for the coming months, gained in seven days, and a year ago | `report:read` |
| How far ahead guests book (`booking_window`) | Days between booking and arrival, per channel | `report:read` |
| Cancellations (`cancellations`) | Each one: when, how long before arrival, what it was worth | `report:read` |
| **Money** | | |
| Revenue per day (`daily_revenue`) | Nights, extras, commission and withheld taxes per day and property | `report:read_financial` |
| Commission per reservation (`commission_reconciliation`) | What each channel took, reported or estimated | `report:read_financial` |
| Money in and out (`transactions`) | Every payment, refund, expense and owner payout, one line each, for whoever keeps the books: who, for what, how and how much (FIN-9) | `report:read_financial` |
| Payments by method (`payments_by_method`) | What came in and went back by card, cash, transfer, channel | `report:read_financial` |
| City tax to declare (`city_tax`) | Stays, adults, children, their nights and the tax, collected here or by the channel | `report:read_financial` |
| Invoices (`invoice_register`) | Every invoice and credit note with VAT and city tax | `report:read_financial` |
| Owner statements (`owner_statement_register`) | Every statement, checked against the revenue in these reports; "on the next statement" where a stay changed after it went out | `report:read_financial` |
| **Stays and channels** | | |
| Arrivals, Departures, Guests in house (`arrivals`, `departures`, `in_house`) | The lists of a day or a week; the arrivals with the hour they come and what they asked for (left out with the names for a reader without `booking:read_pii`: a wish may name somebody) | `report:read` |
| Trouble with channels (`sync_health_history`) | What the channels refused or warned about | `report:read` |
| Reservations that needed a room (`unmapped_history`) | What came without a matching room or rate, and whether it is solved | `report:read` |
| **Guests** | | |
| Returning guests (`guest_repeat`) | Who came back, how often, their first and latest stay | `report:read` |
| Guests by country (`guest_countries`) | Reservations, guests and guest nights by country, as statistics offices ask | `report:read` |
| Review scores (`review_scores`) | The average of every month, property and channel | `report:read` |
| Reply times (`message_response`) | How long guests wait for a first answer by a person | `report:read` |

- **REP-1 The days are the ones it says.** A period is two days and both are in it, on the page, in
  the file and in the letter. Named periods ("last month", "next 30 days") are seen from the day it
  is where the property is (§11.5); a file and a letter write their days out, because "last month"
  moves.
- **REP-2 It adds up.** Every table ends with its totals, worked out from what the rows are made of
  and never as an average of averages. Rows in two currencies have two lines of totals. A column that
  is empty in every row is not drawn, and one line under the table names it.
- **REP-3 It says how it was counted.** Under every table, on every file and at the end of every
  letter stands one short paragraph: what counts, on which day, and what is left out.
- **REP-4 Everybody reads what they may read.** The report's own permission holds on the page, in
  ⌘K, in the file and for the assistant. Files and letters need `export:execute` as well. Guests
  appear by name, never with contact details, and without the name for a reader who lacks
  `booking:read_pii`; the page says so.
- **REP-5 In the reader's language.** English, French and Arabic: names, columns, countries,
  payment methods, months, and the way amounts are written. An Excel file holds numbers as numbers
  and days as days, so it can be added up; the CSV writes plain decimals with the currency in a
  column of its own, and begins with the mark by which Excel reads accents and Arabic right. A
  program asks `run_report`, whose column names never change.
- **REP-6 A letter is a promise.** Whoever sets one up is told what the first one will hold and
  which morning it leaves. It goes out at six where the property is (for all properties: where most
  of them are), on Mondays with the week that is over and on the 1st with the month that is over;
  arrivals, departures and guests in house hold what is to come instead. The letter has the table in
  it and the file attached, in the language of the person who set it up. It can do no more than that
  person: when they leave, or may no longer read money, it stops and waits on the Reports page for
  somebody who may start it again. A refused address does not keep the others from theirs, and a
  letter that reached nobody because the mail service was away is tried again an hour later.
  Stopping one can be undone.
- **REP-7 On a phone** a row is a card with its main figures; every column is one press away.
  Printed, a report is a landscape sheet without the console around it.

Not built: rate plan performance, market segment, forecast against actual, promo code usage,
housekeeping productivity, room utilisation, OTA payout reconciliation, aged balances, owner
profitability per agreement, choosing columns, NPS. Staff activity is in the activity log
(`/settings/audit`). **Owner statements** are checked against the revenue report by a scheduled job
as well, with an alert when they do not agree (§11.7).

## 11.4 Alerts and anomalies

Threshold and anomaly alerts on the Alerts page, each with a link to the drill-down. They describe the business over days; what just happened and wants somebody now is a
notification ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)), and a channel that stopped is both:

- occupancy for a near date below a threshold ("next weekend at 40%, 6 days out");
- pickup significantly below the same point last year;
- a rate outside guard rails, or a suspected parity breach;
- cancellation spike on a channel;
- a channel producing zero bookings for N days after previously producing them —
  usually a silent mapping or connectivity failure, and the alert that saves the
  most money (not the booking site: it has no connection that could break unnoticed);
- sync degradation, drift growth, unacked bookings;
- a reservation that a channel sent and we could not take in, or reservations that another program
  acknowledged before we saw them ([05 BK-10, BK-11](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)):
  critical, raised by the poll that notices it and right behind double bookings on Today, because
  on the channel the guest has a room that the calendar here does not know about;
- the same rooms sold twice, or a night booked while it was closed
  ([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)): critical, raised with the booking
  that causes it and not by the hourly run;
- a listing that came here with a calendar that had stopped (`calendar_ended`,
  [05 MOVE-4](./05-channex-integration.md#53a-a-listing-that-lived-elsewhere-before)): its later nights
  stay closed until somebody opens them, and nobody would notice;
- a linked calendar that cannot be read (`calendar_unreadable`, [06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection) LINK-6): guests who book on
  that site close no nights here until it can;
- money that should have gone back to a guest's card and did not (`refund_refused`,
  [10 PAY-9](./10-booking-engine.md#104b-money-that-follows-the-booking)): raised with the refusal, with
  the reason in words and the amount, and over as soon as somebody has settled it or it went through on
  another day;
- a guest who is not wanted back has booked again
  ([08 GST-5](./08-operations-and-turnover.md#812-guests)): critical when their address or number says
  so, a warning when only the name does (`barred_guest_booked`), raised with the booking; and for two
  weeks, that our own booking page turned one away (`barred_guest_refused`). The alert names the
  listing and the night and never the guest;
- SLA breaches and review-score drops.

**ALRT-1** Alerts must be actionable and rate-limited. An alert nobody acts on is
trained-ignored within a week, so each alert type tracks its own action rate and
noisy types are flagged for tuning. One live alert per condition: when the facts
change (Monday's empty nights are not Thursday's) the open alert is updated, not
raised again.

**ALRT-2** An alert stores its facts (`params`), and its sentence is written from
them in the reader's language, with the reader's dates, money and channel names.
An alert that Today already lists with a fix is not repeated there.

**ALRT-3** An empty night is worth an alert only while it can still be sold. A night the owner took, one
that a repair or a booking rule closed, and the floors of a villa that was sold as a whole are no news. The
alert looks at tonight and the six nights after it; a place with several rooms is told which of them are
under 40 % sold. In a place with one room a night is sold or it is free, so there the week counts: the alert
comes when at least three nights are free and less than 40 % of those that could be sold are, and it says how
many.

**ALRT-4** An alert weighs what is usual. A flat that gets a booking every other day is quiet after two weeks,
a villa that gets one a month is not: a channel counts as quiet after five times the average wait between two
of its bookings in the year before the last one, after two weeks at the earliest, counted from the day it was
connected here if that was later, and with fewer than three bookings to go by it is never called quiet. One
cancelled stay out of five is no spike, it takes three; one bad review is read as it comes, it takes two to
speak of a month. Nights on their way to a channel are no news either: the alert speaks of the ones that were
refused, that read back different, and that have waited for half an hour.

## 11.5 Data architecture

Deliberately unfashionable, because a hotel is small data:

- **Nightly rollups** into `fact_room_night`, `fact_booking`, `fact_revenue`,
  `agg_daily_kpi`, computed in Postgres from operational tables. A 200-property
  portfolio produces a few million rows a year — no warehouse needed. During the
  day they follow what happens (§11.7), so that a report asked for at noon has the
  bookings of the morning.
- **On-the-books snapshots** written nightly per (property, stay_date,
  snapshot_date), from the first day. Pace and pickup read the count of the night they ask about, or
  of one a few days before when that night was missed (three days for pickup, six for the year
  before).
- **Where there is no count, it is worked out.** A reservation says when it was made and when it was
  cancelled, also one that a channel sent along when it was connected. So what was booked on a day
  in the past is every reservation made before it and not cancelled by then. That misses only stays
  whose dates were changed since, which is why the nightly count is kept and wins. Nobody has to
  wait a year for the comparison with last year; a month shows it when a property was here on every
  day of it.
- **Realtime deltas** for today's numbers straight off operational tables, so the
  dashboard is never stale by a day.
- **Materialised views** with scheduled refresh for expensive aggregates; every
  widget declares its freshness and shows it.
- **Timezone correctness**: a night belongs to the property's local date; a
  portfolio roll-up across timezones uses each property's local date and says so.
  For everything that says "today" that means:
  - What is about one property goes by the day there: the price of tonight, a double booking, the
    last evening of a promo code, a month that is over for its owner, a night kept in a linked
    calendar, the check-in link (`listingToday`, in SQL `todayThere`).
  - A page, a file or a job about several properties goes by the day where most of them are, the
    oldest of them deciding a tie (`portfolioToday`). When some of them have another day at that
    moment, the front page says how many and which day it is there.
  - What happened on a day (a booking, a cancellation, a payment, a repair) is counted on the day it
    was at the property (`dayThere`). A booking that came in with a channel connected later counts on
    the day the channel took it, not on the day it was imported.
  - A calendar that stays open turns to the new day by itself (`useToday`).
  - The platform's own invoices, trials and usage counts are in UTC, and so are the operators' pages.
  - A lint rule (`eslint.today.mjs`) refuses the shapes that mean the server's day: `today("UTC")`,
    the first ten characters of an instant, `current_date`, an instant cast to a date in SQL
    (`created_at::date`).
- **Cancellation restatement**: a cancellation restates history at the original
  stay date. Reports state which basis they use, because "revenue in March"
  silently changing is a support nightmare.
- **Extension point**: a documented read-only reporting schema so an operator can
  point Metabase or Superset at it. We do not try to be a BI tool.

## 11.5b The Financials page

**Persona:** `finance` and `portfolio_manager` (spec 02); a one-person manager wearing
both hats.

Folios belong to a stay and statements belong to an owner, which is the right place for
each — and it left a manager with nowhere to ask "what does money need from me today".
From the Guesty Lite walk ([research](../research/2026-09-competitors.md)), where
Financials is a section of its own; we have more to put in it than they do, and it was
scattered.

- **FIN-1 Only what waits.** Right under the tiles, "Waiting on you" says what money needs from a
  person today: guests who should have paid by now (FIN-8) and money to give back (FIN-7) on one side;
  statements to approve, statements approved but not sent, owners owed money and expenses to approve on
  the other. A list with nothing in it is not shown: one sentence names the ones that were looked at,
  so that a quiet page does not look like a broken one. A list shows its first five and leads to the
  rest. Every row links to the page that clears it; nothing is actioned from here, so there is one
  place each decision is made (what did not reach a card is the exception, FIN-7).
- **FIN-2 No second source of truth.** Every figure is read from the repository the linked
  page reads — a statement's net is its own `netDue`, and what guests owe is what the reservation
  list calls "Balance due" ([08 §8.1](./08-operations-and-turnover.md#81-reservation-list)): the
  whole stay from the day of arrival, less what was paid. A number here can disagree with
  its own page only if the page is wrong.
- **FIN-3 Currencies are not added.** A portfolio in one currency gets a total; a mixed
  one gets a count of stays, because adding EUR to GBP is the bug rule 4 exists to
  prevent.
- **FIN-4 "Owed" includes nothing recorded.** A statement the owner has seen with no
  payout row at all is listed as loudly as one that failed. The common way to not pay
  someone is to never start.

- **FIN-5 How money is doing, first (design canvas, November 2026).** The page opens with
  five tiles for the current month — room revenue for nights stayed (against the same days
  of the previous month), payments received, balance due from guests, expenses and what
  owners are owed — then what waits on somebody (FIN-1). Revenue by month follows, for seven months
  and stacked by channel (Airbnb, Booking.com, direct, the rest), and the latest transactions
  (payments, refunds, expenses and owner payouts, signed: money in positive), with the month's
  tourist tax as charged on folios and the commission each channel took on the right. Revenue comes
  from `fact_room_night`, the same
  rows as Reports; every sum is per currency (FIN-3). Composed in `@pms/jobs`
  (`financialOverview`), bucketed in core (`revenueByMonth`, `sumByCurrency`).
- **FIN-6 Tabs.** Overview, Transactions (every movement, FIN-9), Payment plans
  ([10 §10.4c](./10-booking-engine.md#104c-payment-plans); the old addresses redirect), Payouts and
  Expenses. Card processing fees are not recorded yet, so the fees card lists channel
  commission only; a tax report per municipality is not built.
- **FIN-7 Money to give back.** Whatever a guest has to come from the host, in one list,
  each amount once: what did not reach a card, a damage deposit that was taken by hand and whose
  day has come, and what was paid more than the stay costs. What a channel collected is not in it. A row
  names the guest, the place and the reason. What did not reach a card can be settled right there with
  the two buttons of PAY-9, because it may belong to somebody whose booking never came about and who has
  no reservation page (`moneyToGiveBack` in `@pms/jobs`).
- **FIN-8 Guests who should have paid by now.** What the list "Balance due" holds, with what happens
  next in each row, in the words of the reservation ([10 PAY-11](./10-booking-engine.md#104d-collecting)):
  the day their card is tried again or they are asked again, or "Your turn" and why. What the bank said
  to the card stands before it. Those whose turn is the host's come first, then whoever has owed it the
  longest; a stay for whose money nobody ever wrote anything down here, a channel's guest who pays at
  the desk, comes last. The tile "Balance due from guests" is the sum of the list (`guestsOwing` in
  `@pms/jobs`).
- **FIN-9 Transactions.** *Personas: the bookkeeper (`finance`), the owner-operator.* Payments, refunds,
  expenses and owner payouts are one list (`DrizzleTransactionRepository`), which the page, the latest
  ones on the overview, the files and the monthly report all read.
  - It reads like a bank statement: by day where the property is, who first, then what it was, how it
    was paid, where and the booking's code; money in positive. A word stands only where something is
    still open: a refund on its way or refused, an expense to approve, a payout that has not left.
  - It can be narrowed to a kind, a stretch of time or two days, a property and a way of paying, and
    searched: a guest, a booking code, a supplier, an owner, a listing, what an expense was for, or an
    amount as it stands on a bank statement, read in the currency of each. All of it is in the address.
  - What came in and what went out is added up over the whole filter and not over the rows on the
    screen, each currency by itself. A refund counts from the moment it is decided; one the bank refused
    and a payout that has not left count for nothing; an expense counts before it is approved, a rejected
    one is not there.
  - The same list as an Excel or CSV file holds only what moved money, the oldest first, in and out in
    columns of their own, and says on its second sheet what it was narrowed down to. It needs
    `export:execute`, and guests are named for whoever has `booking:read_pii`. "Email it monthly" sets the
    report *Money in and out* up as a letter (REP-6): that is how an accountant gets it without an
    account.

Acceptance: a manager opens one page on the first of the month and knows every statement,
expense and payout that needs them, and every guest who still owes.

## 11.6 Acceptance criteria

- Occupancy for any date is identical on every screen and in every export.
- Pace vs STLY shows for every month in which a property was here a year ago on all its days, from
  the nightly count or worked out from the reservations; for any other month the cell is empty
  rather than silently wrong.
- A report's page, its files and the letter show the same rows and totals for the same address.
- Two currencies are never in one sum.
- Any dashboard widget can be drilled through to the underlying bookings.
- A monthly owner statement can be produced and emailed without manual work.
- No dashboard query exceeds 2 s p95 at 200 properties and 3 years of history.

## 11.7 Implementation notes (M6, v0.5)

- **Dictionary as code.** `core/analytics/kpis.ts` holds `KPI_DICTIONARY` (name, formula, unit) and
  `kpis(rows)`, the one function every screen and export calls. Ratios are basis points so two
  screens can be compared for exact equality; money stays in minor units. Property tests cover
  order independence, additivity across ranges and RevPAR = occupancy × ADR within rounding.
- **Rollups.** `fact_room_night`, `fact_booking` and `agg_daily_kpi` are rebuilt from operational
  tables per org and date range: every night for all places (`rollups.nightly` at 02:50), every
  quarter of an hour for those where something happened since (`rollups.fresh`: a stay came, changed
  or went, nobody showed up, something was charged, rooms were closed, opened or added), and on
  "Refresh now". The rooms of a day are added up from what there is of each (rooms, sold nights,
  closed rooms), never by joining everything to every day: a new account has no statistics yet, and
  the database would read every booking for every day. With them come the place a guest was moved away
  from (spec 08 §8.4b) and whatever
  sells the same rooms (spec 06 §6.2a), because a night sold at one of them is a room less at the
  others. A place that a night left out is made up for in the same way; a charge that was taken off
  again is gone the next morning. The range is the last 45 days plus 400 ahead, and further
  back, up to three years, when an older stay came along with a new channel or was changed. A place's
  figures begin on the day it was added or with its first stay, whichever came first, so that it is
  no empty home in the months before; what an archived place earned stays. Because the range is
  recomputed, a cancellation restates its original stay dates and a no-show stops counting as a sold
  night. Rooms count one by one: a room nobody came to is no sold night, the other rooms of that
  booking are. Commission per night is allocated by amount; channels without a reported commission
  carry an estimate at the channel's usual rate (`USUAL_COMMISSION` in core, with the day a rate
  changed), flagged `commission_estimated` and labelled on every report. The day's sums are in the
  property's currency: a stay sold in another one adds its nights, not its amount.
- **Rooms available** = Σ `count_of_rooms` − maintenance/renovation blocks that reduce availability
  on that night (out of service is not deducted). Total revenue adds folio lines dated that day
  except the room itself, payments, deposits, VAT and city tax; of a guest who never came it takes
  the fee they owe.
- **Snapshots.** `DrizzleAnalyticsRepository.booked` answers "what is booked, a week ago, a year ago"
  per month and currency; it takes the nightly count where there is one and works it out from
  `fact_booking` where there is none. An integration test builds the books of two years, counts some
  nights and not others, and checks both ways against a count by hand (`books.int.test.ts`).
- **Speed.** The planner knows nothing about how much one organization owns behind row-level security,
  so the heavy reads look rows up by key (`cross join lateral`) and keep small lookups in one value
  instead of joining sets; compiling a query (JIT) is off in a tenant transaction, because it took
  longer than the queries.
- **Realtime today.** Arrivals, departures, in-house, tonight's occupancy and the last 24 h of
  bookings come straight off operational tables; every KPI card shows the rollup's freshness.
- **Dashboards.** One layout per persona chosen from the user's highest role in the org; widgets
  read the same numbers. Portfolio: league table sortable by RevPAR with outliers (room revenue
  down more than 10 % YoY), action queue, channel mix. Property: today board, next 7 days,
  MTD vs budget, action queue, sync strip. Revenue: 90-day occupancy strip, pickup, pace, low and
  high demand dates, booking window. Reservations and guest relations: queues. Finance: revenue,
  commission, withheld taxes, disputes, expiring cards. Viewer: KPIs vs last year, no PII.
  Widget rearrangement, the rate-parity table, yield rule activity and the competitor plugin are
  deferred.
- **Today.** Built as §11.2a describes (`loadTodayView` in the web app over
  `DrizzleTodayRepository`; the fixes themselves are the calls the calendar, the inbox and the
  cleaning board use). The four numbers each carry the line behind them (arrivals with the
  check-in form done, same-day changeovers, rooms sold tonight, revenue per currency against the
  same weekday last week); the next seven nights end with which nights are soft; Activity lists
  new, changed and cancelled bookings by the time the guest did it, with the dates they had
  before. Until the organization's first booking, and while its channel is not connected, Today
  is the first-run checklist instead. The month's KPIs and the league table are in Reports.
- **Reports.** The catalogue is data (`REPORTS` in core: group, permission, columns, the main ones for
  a phone, periods, what a letter holds); `runReport` in `@pms/jobs` fills a table of plain values
  from `DrizzleReportRepository`, and one set of functions in core turns it into the page's text,
  the CSV, the Excel file (written without a library, `shared/xlsx.ts`) and the letter. The words of
  each language are one file per language in core, because the worker needs them as well as the web.
  Every export is audited under `export:execute`, and the activity log names the report. The PDF is
  still the plain-text writer (main columns, western letters only, so an Arabic reader gets it in
  English): it stays for programs and for letters that were set up with one, and the page offers
  Excel and CSV.
- **For assistants and programs.** `list_reports` and `run_report` ([04 §4.7a](./04-architecture.md))
  return the same tables with the unit of every column, the totals per currency, how it was counted,
  and the address of the page to show the host.
- **Alerts.** Rules that run every quarter of an hour (empty nights this week, ALRT-3, a channel that has gone quiet, ALRT-4,
  cancellation spike, sync degradation, unacked revisions, SLA breaches, review-score drop,
  statement mismatch) raise one live alert per condition, resolve automatically when the condition
  clears, and track the action rate per type; types under 20 % are flagged noisy (ALRT-1).
  They are read on the Alerts page. A connection that stopped, a refused price or a changeover that
  nobody has also reaches people on their devices (09 §9.11). The nightly figures are made at 02:50
  (`rollups.nightly`); reports by mail are looked at every hour and leave at six in the morning where
  the property is (`reports.scheduled`, REP-6).
- **Reconciliation.** `statements.reconcile` (daily) compares each sent statement's booking-revenue
  lines net of later restatements with the confirmed room revenue of the same property over the days
  that the agreement covered. When a stay on it has changed since and the next statement carries all of
  the difference ([17 STMT-4](./17-owner-management.md#172-statement-generation)), this is a piece of
  news, and the owner statement register says "next statement". Any other difference is a critical
  alert: a stay that came in late is on no statement, a night is put right once, and an agreement that
  has ended has no next statement. Statements of the last 400 days are looked at; unit-scoped
  agreements are skipped.
- **BI extension point.** Migration 0015 creates the read-only `reporting` schema
  (`daily_kpi`, `room_night`, `booking` views) for Metabase or Superset.
- **Perf.** The portfolio dashboard on the 200-listing seed loads under 2 s in the e2e budget.
  Materialised views are not needed at this size and are deferred.

## 11.8 Opportunities

*Personas: the owner-operator with an hour a week for revenue, and the `property_manager` and
`revenue_manager` ([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)) who look after
more listings than they can read night by night.*

An alert says something is wrong, Today says what waits for an answer, smart pricing says what a night
should cost. An opportunity is what none of them says: free nights nobody can book, guests who could
stay on, channels that would sell. Each one says how much it can bring at most and has the button that
does it. Everything is found in the organization's own calendar, bookings and channels: there is no
market data here to be wrong about, and nothing leaves the account.

| Kind | What it finds | What the press does |
|---|---|---|
| `gap` | Up to 14 free nights between two stays, fewer than the minimum stay: nobody can book them | Accepts a stay that fits, on those nights only |
| `late_stay` | Free nights of the next ten days that ask for more nights than guests who book in the last week usually stay | Lowers the minimum stay to what those guests stay |
| `closed` | Up to three weeks closed by hand on every rate, within 90 days, with nothing booked and no private note saying why | Opens them |
| `extend` | A guest leaves within a week and up to three nights after are free | Opens the question to them, already written, to read and send |
| `channel_missing` | A channel that two or more of the other listings earn on, and at least half of them | Opens the wizard with place and channel filled in ([07 §7.2](./07-channels-and-mapping.md#72-connection-wizard)) |

- **OPP-1 One place for one thing.** The page does not list a second time what another one asks
  already: a better price is smart pricing's question ([06 §6.5c](./06-inventory-and-rates.md)), the
  empty nights of this week stand on Today (TOD-4), a channel that stopped is an alert (§11.4), a guest
  who owes money stands on Today and on Financials (§11.5b). It says how many prices and nights wait
  there and leads to them. A gap that smart pricing opens tonight by itself is left to it. The marks on
  the calendar (CAL-13) show the gaps of the nights on the screen; the page has every place and the
  next 180 nights.
- **OPP-2 A press never changes a price.** It accepts shorter stays or opens nights, so there is
  nothing the pricing engine would take back at night. Whoever set the price of the night stays who set
  it: a press does not make it a price by hand.
- **OPP-3 Every number says what it is.** The amount is the most a thing can bring: what the free rooms
  cost over those nights, and for a channel what each of the others makes there in a month. It is never
  called a forecast. A night is in one kind at most, the whole and its parts count once
  ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), and two currencies
  are never added. The order of the page also weighs how many nights that were still free this late went
  on to sell here in the last half year; with fewer than 30 nights of history it takes 40 %. Channels
  come last: nights pass, and a channel is as good an idea next week.
- **OPP-4 Only decisions are kept.** An opportunity is found again every time somebody looks, so there
  is nothing that could go stale. "Not now" holds: for good for nights and guests, 90 days for a
  channel. What people decided is kept for thirteen months
  ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)).
- **OPP-5 One press, one undo.** A press does one thing in one place; "Do all" does one kind, up to 25
  at once. Before anything is written everything is found again: a row whose nights, amount or rules
  are no longer what the person saw is left alone and counted. The write goes the calendar's own way
  (version check, undo record, derived rates, push to every channel) and stands in the history of the
  night (CAL-8). The way back is there for as long as one of the nights is ahead, here or on the
  calendar, and the opportunity comes back with it. After days somebody may have decided otherwise about
  a night: those stay as they are, and the answer says how many.
- **OPP-6 What came of it.** The page counts the nights that sold after somebody acted on them, for 90
  days, each night once whatever the number of presses, and only while the booking stands. A guest who
  was asked to stay on counts when they did, in the same booking or in a new one, and nobody else in
  their place.
- **OPP-7 A person asks the guest.** The question is written in the guest's language and goes nowhere
  before somebody has read it and pressed Send. It leaves after half a minute (TOD-3) and can be called
  back until then. A guest is asked once, also when two people press at the same moment; not at all when
  they are not wanted again ([08 GST-5](./08-operations-and-turnover.md#812-guests)) or never came; and
  where no message would arrive, the button opens the reservation instead.

The page needs `ari:read`, its buttons `ari:update_restriction`, writing to a guest `message:send`, a new
channel `channel:create`. A button a role may not use is not shown, and what a role may not read is not
brought up: a guest who leaves needs `booking:read`, a missing channel `channel:read`.

**How it is built.** The finders are pure functions over the positions of a calendar
(`packages/core/src/opportunities`), property-tested on random calendars against `checkSellable`: what a
press writes makes a stay possible that was not, and it never touches a night nobody can have.
`findOpportunities` in `@pms/jobs` reads what they need in about ten queries over sets, half a second
for 200 listings with 30,000 stays. The evidence is always read over the whole organization, also when
one listing is asked about. What a person decided is one row in `opportunity_decision`
([03 §3.9](./03-domain-model.md#39-reviews-insight-and-platform)), with the calendar's operation or the
message that went with it.

Programs and assistants have the same search, press and way back
([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)): `list_opportunities`,
`take_opportunity`, and `undo_change`, which takes back any change of the calendar.
