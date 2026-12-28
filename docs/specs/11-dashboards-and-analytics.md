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
| **Rooms available** | `Σ count_of_rooms − out_of_order` per night | Excludes OOO, includes OOS. Room types that are archived, and houses made only of rooms that are counted already ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), are not counted. A property counts from the day it was added, or from its first stay when that was earlier: the months before it are missing, not empty. |
| **Rooms sold** | Confirmed room-nights (cancellations and no-shows excluded) | From `BookingRoomDay`, each night where it was slept. Two rooms on one booking are two; a house of seven rooms is seven. Where nobody came for one of two rooms, the other one counts. |
| **Occupancy %** | rooms sold ÷ rooms available | The single most-quoted number; must never disagree between screens. |
| **ADR** | room revenue ÷ rooms sold | Room revenue only — no extras, no taxes. |
| **RevPAR** | room revenue ÷ rooms available | = occupancy × ADR. |
| **TRevPAR** | total revenue (incl. extras) ÷ rooms available | Extras are the charges on the folio dated that day. VAT, city tax and deposits are not revenue: they are the state's, the town's or still the guest's. |
| **Net ADR** | (room revenue − commission − withheld taxes) ÷ rooms sold | The number that tells you whether a channel is worth it. |
| **ALOS** | room-nights ÷ bookings | |
| **Booking lead time** | median days between booking and arrival | Per channel; drives yield windows. |
| **Pickup** | room-nights gained for a target period over the last N days | The pace metric revenue managers actually use. A property that joined within those days is left out: it gained nothing, it arrived. |
| **Pace / OTB vs STLY** | on-the-books vs the same time last year | From the nightly count of the same day last year, or worked out from the reservations where there is none (see §11.5). |
| **Cancellation rate** | cancelled bookings ÷ total bookings | Split by channel; correlates strongly with non-refundable mix. |
| **No-show rate** | no-shows ÷ arrivals | A booking is one when nobody came for any of its rooms ([08 §8.4c](./08-operations-and-turnover.md#84c-a-guest-who-never-came)), also after the channel has cancelled it. |
| **Channel mix** | share of room-nights and revenue per channel | Direct is included as a channel. |
| **Commission cost** | Σ OTA commission | Booking.com and Airbnb report it; others are estimated at the channel's usual rate and **labelled as estimated**: 15 % for Booking.com, 15.5 % for Airbnb ([its single host fee](https://www.airbnb.com/resources/hosting-homes/a/simplifying-airbnb-service-fees-746)), 18 % for Expedia, 12 % for Vrbo and 5 % for a Vrbo booking made before 29 October 2026 ([what changed](https://www.rentalscaleup.com/platform-fees-2027/)). A channel we know nothing about has no estimate. |
| **Direct share** | direct room-nights ÷ total | The headline metric for the whole product. |
| **Forecast** | on-the-books + expected pickup − expected cancellations | Simple, explainable model in v1; extension point for better ones. |
| **Sync health** | pending / failed / drifted cells, unacked bookings | Operational, not commercial, but belongs on the manager dashboard. |
| **First response time** | median guest-message first reply | Per channel and per agent. |
| **Review score** | weighted average per channel, plus trend | |

Rules: all money is in the property's currency, and amounts in two currencies are never added:
a table has one line of totals for each, and the overview asks which one to read (a consolidated
view at snapshotted FX is not built). Every number says how it is counted and when; every
comparison (the period before, the same days last year, budget) is shown only when both sides cover
the same thing: a month a property joined in, or one that has only begun, is not compared.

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

### 11.2b The Reports overview

*Personas: the portfolio manager who asks how it is going, and the bookkeeper who comes for one
file.*

One page answers the first question and leads to everything else. On top the period (the last 30
days to begin with, because a month that has just begun looks like a bad one), the property and,
where there is more than one, the currency. Then:

- occupancy, average nightly rate, revenue per available night, revenue and how early guests book,
  each against the same number of days before; when a property was not here for all of those days,
  the number stands alone. Six more numbers (length of stay, direct share, cancellations, extras,
  rate after fees, commission) are one press away;
- occupancy week by week, and revenue by channel;
- **Booked ahead**: the next three months as they are booked now, what the last seven days added,
  and where the same months stood a year ago;
- the properties that earned most, against last year and their budget, with "who is behind" one
  press away;
- every report the reader may open, by what it is about, each with the question it answers; also in
  the command palette;
- the reports that go out by email, with who gets them and when the next one leaves.

All of it reads the rollups through `dashboardKpis` and `reportsOverview` (`@pms/jobs`), so a number
here is the number in the report behind it and in its files.

**Budgets.** What a property is meant to earn is set for the twelve months of a year on one page
(`/reports/budgets`), next to what the same month earned the year before and what is booked already;
"last year plus 5 %" fills them in. Budgets show in *Month by month* and *Properties compared*; for
part of a month a budget counts for that part. The page needs `report:read_financial`.

## 11.3 Report catalogue

*Personas: portfolio manager, revenue manager, bookkeeper (`finance`), front desk (the lists of a
day), guest relations.*

Every report has a page of its own with an address that can be kept (`/reports/city_tax?period=
last_month`), a file (Excel, CSV, PDF) and a letter that brings it every morning, every Monday or
on the 1st.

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
| Payments by method (`payments_by_method`) | What came in and went back by card, cash, transfer, channel | `report:read_financial` |
| City tax to declare (`city_tax`) | Stays, adults, children, their nights and the tax, collected here or by the channel | `report:read_financial` |
| Invoices (`invoice_register`) | Every invoice and credit note with VAT and city tax | `report:read_financial` |
| Owner statements (`owner_statement_register`) | Every statement, checked against the revenue in these reports | `report:read_financial` |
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
  is where the property is; a file and a letter write their days out, because "last month" moves.
- **REP-2 It adds up.** Every table ends with its totals, worked out from what the rows are made of
  and never as an average of averages. Rows in two currencies have two lines of totals. A column that
  is empty in every row is not drawn, and one line under the table names it.
- **REP-3 It says how it was counted.** Under every table, on every file and at the end of every
  letter stands one short paragraph: what counts, on which day, and what is left out.
- **REP-4 Everybody reads what they may read.** The report's own permission holds on the page, in
  ⌘K, in the file and for the assistant. Files and letters need `export:execute` as well. Names of
  guests are left out for a reader without `booking:read_pii`, and the page says so.
- **REP-5 In the reader's language.** English, French and Arabic: names, columns, countries,
  payment methods, months, and the way amounts are written. An Excel file holds numbers as numbers
  and days as days, so it can be added up; the CSV writes plain decimals with the currency in a
  column of its own.
- **REP-6 A letter is a promise.** Whoever sets one up is told what the first one will hold and
  which morning it leaves. It goes out at six where the property is (for all properties: where the
  oldest is), on Mondays with the week that is over and on the 1st with the month that is over;
  arrivals, departures and guests in house hold what is to come instead. The letter has the table in
  it and the file attached, in the language of the person who set it up. It can do no more than that
  person: when they leave, or may no longer read money, it stops and waits on the Reports page for
  somebody who may start it again. A refused address does not keep the others from theirs, and a
  letter that reached nobody is tried again an hour later.
- **REP-7 On a phone** a row is a card with its main figures; every column is one press away.
  Printed, a report is a landscape sheet without the console around it.

Not built: rate plan performance, market segment, forecast against actual, promo code usage,
housekeeping productivity, room utilisation, OTA payout reconciliation, aged balances, owner
profitability per agreement, choosing columns, NPS. Staff activity is in the activity log
(`/settings/audit`). **Owner statements** are checked against the revenue report by a scheduled job
as well, with an alert when they do not agree (§11.7).

## 11.4 Alerts and anomalies

Threshold and anomaly alerts, delivered per user preference (in-app, email, push,
Slack/webhook), each with a link to the drill-down:

- occupancy for a near date below a threshold ("next weekend at 40%, 6 days out");
- pickup significantly below the same point last year;
- a rate outside guard rails, or a suspected parity breach;
- cancellation spike on a channel;
- a channel producing zero bookings for N days after previously producing them —
  usually a silent mapping or connectivity failure, and the alert that saves the
  most money;
- sync degradation, drift growth, unacked bookings;
- a reservation that a channel sent and we could not take in, or reservations that another program
  acknowledged before we saw them ([05 BK-10, BK-11](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)):
  critical, raised by the poll that notices it and among the first things on Today, because on the
  channel the guest has a room that the calendar here does not know about;
- what Booking.com should know and does not ([05
  BK-13](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)): a no-show
  that was marked on the evening itself and is not reported the next day (`no_show_not_told`), a
  report that it refused or never answered when whoever pressed the button had left the page
  (`channel_not_told`), and a guest whose time to give another card is over (`card_not_replaced`).
  Each leads to the reservation, where one press settles it, and goes away by itself once it is
  settled;
- a guest who is not wanted back has booked again ([08
  GST-5](./08-operations-and-turnover.md#812-guests)): critical when their address or number says
  so, a warning when only the name does (`barred_guest_booked`), raised with the booking; and for two
  weeks, that our own booking page turned one away (`barred_guest_refused`). The alert names the
  listing and the night and never the guest;
- the same rooms sold twice, or a night booked while it was closed
  ([06 §6.2b](./06-inventory-and-rates.md#62b-double-bookings)): critical, raised with the booking
  that causes it, not by the hourly run;
- SLA breaches and review-score drops.

**ALRT-0** An alert is about something unusual *for this business*. A channel counts as quiet only
when it brought at least five bookings in the last year and has now been silent for four times its
usual pause, never less than two weeks: a channel that books once a month is not broken after
fourteen days. Direct bookings have no connection that could break. One cancelled booking is not a
spike; two or more are.

**ALRT-1** Alerts must be actionable and rate-limited. An alert nobody acts on is
trained-ignored within a week, so each alert type tracks its own action rate and
noisy types are flagged for tuning. One problem is one alert while it lasts. An alert that was over
and is true again opens again, on the same day too, unless a person had already dealt with it; one
that a person accepted ("it is fine, leave it") stays quiet until what it is about changes.

**ALRT-2** An alert stores what it found as facts (`alert.facts`: the nights, the channel, the
amounts), not only an English sentence, so everybody reads it in their own language with their own
way of writing money and dates. While the condition lasts, its numbers follow it: an alert that said
"3 nights nearly empty" on Monday does not still say three on Thursday.

## 11.5 Data architecture

Deliberately unfashionable, because a hotel is small data:

- **Nightly rollups** into `fact_room_night`, `fact_booking`, `fact_revenue`,
  `agg_daily_kpi`, computed in Postgres from operational tables. A 200-property
  portfolio produces a few million rows a year — no warehouse needed.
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

- **FIN-1 An action queue, not a dashboard.** Six lists, each one thing waiting on a
  person: guests who should have paid by now, money to give back, statements to approve, statements
  approved but not sent, owners owed money, and expenses to approve. Every row links to the page
  that clears it; nothing is actioned from here, so there is one place each decision is made. Only
  lists with something in them are shown. One sentence names the ones without, so an empty page
  still says what was looked at.
- **FIN-2 No second source of truth.** Every figure is read from the repository the linked
  page reads — a statement's net is its own `netDue`, and what a guest owes comes from the one
  definition every screen, message and job uses (`stayMoney`,
  [10 §10.4c](./10-booking-engine.md#104c-payment-plans)). A number here can disagree with
  its own page only if the page is wrong.
- **FIN-3 Currencies are not added.** A portfolio in one currency gets a total; a mixed
  one gets a count of stays, because adding EUR to GBP is the bug rule 4 exists to
  prevent.
- **FIN-4 "Owed" includes nothing recorded.** A statement the owner has seen with no
  payout row at all is listed as loudly as one that failed. The common way to not pay
  someone is to never start.

- **FIN-5 How money is doing, first (design canvas, November 2026).** The page opens with
  five tiles for the current month — room revenue for nights stayed (against the same days
  of the previous month), payments received, what guests owe by now (a payment whose day is still to
  come is not owed yet), expenses and what owners are owed — then "Waiting on you", the lists of
  FIN-1, because it is what the page is opened for; then revenue by month for seven months stacked by channel (Airbnb,
  Booking.com, direct, the rest), the latest transactions (payments, refunds, expenses and
  owner payouts, signed: money in positive), and on the right the month's
  tourist tax as charged on folios and the commission each channel took. Revenue comes from `fact_room_night`, the same
  rows as Reports; every sum is per currency (FIN-3). Composed in `@pms/jobs`
  (`financialOverview`), bucketed in core (`revenueByMonth`, `sumByCurrency`).
- **FIN-6 Tabs.** Overview, Transactions (FIN-8), Payment plans
  ([10 §10.4c](./10-booking-engine.md#104c-payment-plans); the old addresses redirect), Payouts and
  Expenses. Card processing fees are not recorded yet, so the fees card lists channel
  commission only; a tax report per municipality is not built.
- **FIN-7 Whose turn it is.** "Should have been paid" says for every guest since when it is due, how
  often they were asked, and what happens next: their card is tried on Tuesday, they get a message on
  Wednesday, or it is your turn because nobody asks by itself any more. A person's turn stands first.
  "Money to give back" says why: paid too much, a deposit in cash whose day has come, or a deposit the
  card processor did not return ([08 §8.9b](./08-operations-and-turnover.md#89b-damage-deposits)).
  Today, the list of reservations ("Payments to follow up") and the API's `GET /money-due` read the
  same two functions (`guestsToChase`, `guestsToPayBack`).
- **FIN-8 Transactions add up.** Every payment, refund, expense and owner payout, newest first, by
  kind, listing and month, with a search over guests, booking codes, suppliers and owners. Above the
  list stands what came in and what went out for exactly the rows of the filter, per currency; what
  was refused, is only blocked on a card or is still on its way moves nothing. **Export CSV** gives
  the same rows with the same filter under `export:execute`.

Acceptance: a manager opens one page on the first of the month and knows every statement,
expense and payout that needs them, every guest who still owes, and every guest who gets money back.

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
  tables per org and date range (`rollups.nightly` at 02:45, last 45 days plus 400 ahead, on the 1st
  of a month the last 400 as well; "Count again" on Reports). One organization that fails does not
  keep the others from theirs. Because the range is recomputed, a cancellation restates its
  original stay dates and a no-show stops counting as a sold night, room by room: a night of
  `fact_room_night` holds the rooms somebody has, and one that nobody has keeps what it would have
  been under `no_show` or `cancelled`. Commission per night is
  allocated by amount; channels without a reported commission carry an estimate at the channel's
  usual rate (`USUAL_COMMISSION` in core, with the day a rate changed), flagged
  `commission_estimated` and labelled on every report. The day's sums are in the property's
  currency: a stay sold in another one adds its nights, not its amount. Between two nights,
  `rollups.changed` (hourly) refreshes the days touched by bookings that changed in the last 65
  minutes, so a morning's bookings are in the reports before noon; `alerts.compute` runs five
  minutes later on those numbers.
- **Rooms available** = Σ `count_of_rooms` − maintenance/renovation blocks that reduce availability
  on that night (out of service is not deducted). Total revenue adds folio lines dated that day
  except the room itself, payments, deposits, VAT and city tax.
- **Snapshots.** `DrizzleAnalyticsRepository.booked` answers "what is booked, a week ago, a year ago"
  per month and currency; `stoodOn` takes the nightly count where there is one and works it out from
  `fact_booking` where there is none. An integration test builds the books of two years, counts some
  nights and not others, and checks both ways against a count by hand.
- **Speed.** Measured on 201 properties with 20,000 stays: every read of the reports takes 30 to 250
  ms, a rebuild of 445 days 5 to 7 s, on a freshly loaded database too. The planner knows nothing
  about how much one organization owns behind row-level security, so the heavy reads look rows up by
  key (`cross join lateral`) and keep small lookups in one value instead of joining sets; compiling
  a query (JIT) is off in a tenant transaction, because it took longer than the queries.
- **Realtime today.** Arrivals, departures, in-house, tonight's occupancy and the last 24 h of
  bookings come straight off operational tables; every KPI card shows the rollup's freshness.
- **Dashboards.** One layout per persona chosen from the user's highest role in the org; widgets
  read the same numbers. Portfolio: league table sortable by RevPAR with outliers (room revenue
  down more than 10 % YoY), action queue, channel mix. Property: today board, next 7 days,
  MTD vs budget, action queue, sync strip. Revenue: 90-day occupancy strip, pickup, pace, low and
  high demand dates, booking window. Reservations and guest relations: queues. Finance: revenue,
  commission, withheld taxes, disputes, expiring cards. Viewer: KPIs vs last year, no PII.
  Widget rearrangement, the rate-parity table and the competitor plugin are deferred; what the
  price rules do has a page of its own ([06 §6.5](./06-inventory-and-rates.md)).
- **Today (design canvas, November 2026).** The console's front page keeps to the day: the four
  numbers each carry the line behind them (arrivals with the check-in form done, same-day
  changeovers, units sold tonight, revenue against the same weekday last week); "Needs you" is
  one row per thing that names the booking, owner or property and carries the button that
  clears it; "Arriving today" shows each guest's arrival time, form, balance and door-code
  state; Activity lists new, changed and cancelled bookings and alerts since yesterday; the next
  seven nights end with which nights are soft. "Leaving today" says who cleans, by when, and which
  door has a guest the same day. "Worth doing" names the four most useful opportunities (§11.8).
  Problems of one kind are one row ("8 guest messages past the reply target"), so ten warnings about
  one cause never push the others off the screen. A guest who gets money back is named with the
  amount and the reason. Money in two currencies is written side by side
  and never added. Until the organization's first booking, and while
  its channel is not connected, Today is the first-run checklist instead. The month's KPIs and the
  league table moved to Reports, where the design puts occupancy, ADR and RevPAR.
- **Reports.** The catalogue is data (`REPORTS` in core: group, permission, columns, the main ones for
  a phone, periods, what a letter holds); `runReport` in `@pms/jobs` fills a table of plain values
  from `DrizzleReportRepository`, and one set of functions in core turns it into the page's text,
  the CSV, the Excel file (written without a library, `shared/xlsx.ts`) and the letter. The words of
  each language are one file per language in core, because the worker needs them as well as the web.
  Every export is audited under `export:execute`. The PDF is still the plain-text writer
  (main columns, no Arabic letters); it comes with the owner statement's.
- **For assistants and programs.** `list_reports` and `run_report` ([04 §4.7a](./04-architecture.md))
  return the same tables with the unit of every column, the totals per currency, how it was counted,
  and the address of the page to show the host.
- **Alerts.** Hourly rules (low occupancy within 7 days, a channel quiet for longer than its own rhythm,
  cancellation spike, sync degradation, unacked revisions, SLA breaches, review-score drop,
  statement mismatch) raise one live alert per condition, resolve automatically when the condition
  clears, and track the action rate per type; types under 20 % are flagged noisy (ALRT-1).
  Delivery is in-app; email, push and Slack channels come with the notification transport.
- **Reconciliation.** `statements.reconcile` (daily) compares each sent statement's booking-revenue
  lines net of later restatements with the confirmed room revenue of the same property and period;
  a mismatch is a critical alert and shows on the owner statement register. Unit-scoped
  agreements are skipped.
- **BI extension point.** Migration 0015 creates the read-only `reporting` schema
  (`daily_kpi`, `room_night`, `booking` views) for Metabase or Superset.
- **Perf.** The portfolio dashboard on the 200-listing seed loads under 2 s in the e2e budget.
  Materialised views are not needed at this size and are deferred.

## 11.8 Opportunities

*Personas: the owner-operator with an hour a week for revenue, and the `property_manager` and
`revenue_manager` ([02 §2.2](./02-personas-and-rbac.md)) who look after more listings than they can
read night by night.*

An alert says something is wrong. An opportunity says what would make money, how much at most, and
has the button that does it. Everything is found in the organization's own calendar, bookings and
channels; there is no market data here to be wrong about, and nothing leaves the account.

| Kind | What it finds | What the press does |
|---|---|---|
| `gap` | Free nights between two stays, fewer than the minimum stay: nobody can book them | Accepts a stay that fits, on those nights only |
| `late_stay` | Nights within reach of late bookers, who usually stay shorter than the minimum | Lowers the minimum stay to what late guests stay |
| `closed` | Nights closed by hand, with no private note saying why | Opens them |
| `soon` | This week's free nights at their full price | Lowers them by 15 %, never under the plan's floor |
| `low_price` | Nights under four fifths of what the same weeks sold for a year ago | Raises them to last year's price, never over the ceiling |
| `busy` | The last free nights when four fifths of the city or the property is sold, at their usual price | Raises them by 10 % |
| `weekend` | Weekends that sell well ahead of weekdays at the same price | Opens the weekend rule, filled in ([06 §6.5](./06-inventory-and-rates.md)) |
| `extend` | A guest leaves and up to three nights after are free | Opens the conversation with the question written, in the guest's language |
| `rules` | Changes the price rules propose and nobody has looked at | Opens them |
| `channel_off` | A channel this listing earned on is switched off or broken | Opens the connection |
| `channel_missing` | A channel most of the other listings earn on | Opens the wizard with listing and channel chosen |
| `unpaid` | A guest who is in, or arrives within three days, owes the host money | Opens the reservation |

- **OPP-1** Every number says what it is. The amount is the most a thing can bring: what the free
  rooms cost over those nights, or the difference the change makes; per month for a channel. It is
  never called a forecast. How likely it is comes separately, from what happened here: "In your last
  six months, 16 % of the nights still free this late went on to sell". With fewer than 30 nights of
  history the sentence is left out.
- **OPP-2** A night is in one kind at most, so the total on the page adds up. Amounts of two
  currencies are listed side by side.
- **OPP-3** One press does one thing on one listing; "Do all" does one kind on up to 25. Before
  writing, everything is found again: a row whose nights, amount or values no longer match what the
  person saw is left alone and counted ("2 others had changed"). The write goes through the
  calendar's own path (undo record, derived plans, push queue).
- **OPP-4** One press is one undo, on the page or with the calendar's Undo. Either way the
  opportunity comes back.
- **OPP-5** "Not now" holds: for good for nights, 7 days for price rule suggestions, 30 for a broken
  channel, 90 for a weekend rule or a missing channel. What a listing's price rules already look
  after is not brought up at all.
- **OPP-6** The page says what came of it: nights sold after somebody acted on them, once per night
  whatever the number of presses, and only while the booking stands.
- **OPP-7** Asking a guest to stay longer is always a message a person reads and sends. Once sent, the
  same guest is not suggested again.

**How it is built.** Finders are pure functions over positions in a calendar
(`packages/core/src/opportunities`), property-tested on random calendars against `checkSellable`:
what a press writes makes a stay possible that was not, never touches a sold night, and never
crosses a floor or ceiling. `findOpportunities` in `@pms/jobs` reads the calendar ahead (200 nights),
the last half year and last year's prices in a handful of set-based queries; nothing about an
opportunity is stored, so nothing can go stale. Only decisions are kept
(`opportunity_decision`, [03](./03-domain-model.md)). Evidence is always read over the whole
organization, also when one listing is asked about. The page needs `report:read`, the buttons
`ari:bulk_execute`, writing to a guest `message:send`, adding a rule `yield_rule:create`; a button a
role may not use is not shown.

The same three operations serve the API and the assistant ([04 §4.7a](./04-architecture.md)):
`list_opportunities`, `take_opportunity` and `undo_change`.
