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
| **Rooms available** | `Σ count_of_rooms − out_of_order` per night | Excludes OOO, includes OOS. Room types that are archived, and houses made only of rooms that are counted already ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), are not counted. Neither is a night sold on a site that only shares its calendar ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)): what it was sold for is not known here, and it is no night that nobody wanted. |
| **Rooms sold** | Confirmed room-nights (cancellations and no-shows excluded) | From `BookingRoomDay`, each night where it was slept. Two rooms on one booking are two; a house of seven rooms is seven. |
| **Occupancy %** | rooms sold ÷ rooms available | The single most-quoted number; must never disagree between screens. |
| **ADR** | room revenue ÷ rooms sold | Room revenue only — no extras, no taxes. |
| **RevPAR** | room revenue ÷ rooms available | = occupancy × ADR. |
| **TRevPAR** | total revenue (incl. extras) ÷ rooms available | |
| **Net ADR** | (room revenue − commission − withheld taxes) ÷ rooms sold | The number that tells you whether a channel is worth it. Withheld is what the channel takes out of the price; a tax it collects on top and pays itself does not count ([05 BK-8](./05-channex-integration.md)). |
| **ALOS** | room-nights ÷ bookings | |
| **Booking lead time** | median days between booking and arrival | Per channel; drives yield windows. |
| **Pickup** | room-nights gained for a target period over the last N days | The pace metric revenue managers actually use. |
| **Pace / OTB vs STLY** | on-the-books vs the same time last year | Requires snapshotting on-the-books nightly (see §11.5). |
| **Cancellation rate** | cancelled bookings ÷ total bookings | Split by channel; correlates strongly with non-refundable mix. |
| **No-show rate** | no-shows ÷ arrivals | |
| **Channel mix** | share of room-nights and revenue per channel | Direct is included as a channel. |
| **Commission cost** | Σ OTA commission | Booking.com and Airbnb report it; others are estimated from a configured rate and **labelled as estimated**. |
| **Direct share** | direct room-nights ÷ total | The headline metric for the whole product. |
| **Forecast** | on-the-books + expected pickup − expected cancellations | Simple, explainable model in v1; extension point for better ones. |
| **Sync health** | pending / failed / drifted cells, unacked bookings | Operational, not commercial, but belongs on the manager dashboard. |
| **First response time** | median guest-message first reply | Per channel and per agent. |
| **Review score** | weighted average per channel, plus trend | |

Rules: all money in property currency with an org-level consolidated view at
snapshotted FX; every KPI carries a tooltip with its formula and data freshness;
every chart supports "compare to" (previous period, same period last year, budget).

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
  approve, disputes, cards that expire). Rooms that two guests have on the same nights stand first of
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

### 11.2b The Reports overview

Reports opens (design canvas, November 2026) with the dictionary's occupancy, ADR, RevPAR,
room revenue and median lead time for a trailing 7, 30, 90 or 365 days, each against the
window before it; occupancy per ISO week for the last thirteen weeks; and revenue by
channel. Then the reports a manager reaches for most as cards (KPI summary, channel
performance, daily revenue, owner statement register, response time, pace, booking window,
and the full data export), with the rest of the catalogue one click away. A card runs its
report on the same page with the filters, CSV/PDF export and email schedule. This month's
overview and the league table follow. All of it reads the rollups through `dashboardKpis`
(`reportsOverview` in `@pms/jobs`, `weeklyOccupancy` in core), so the tiles agree with the
exports.

## 11.3 Report catalogue

Every report is filterable, saveable as a view, exportable (CSV/XLSX/PDF), and
schedulable by email.

A cell of a report has a kind (a date, an amount in its currency, a share, a channel, a place, a
person, a word from a list), so the page writes it in the reader's language and the files keep plain
values under stable English headings. "Until" includes the day chosen, and a report knows whether it
speaks of days that were or days to come, so a daily list of arrivals is today's, on the clock of
the places. Guests appear by name, never with contact details. Sending a report by mail is an export
and needs `export:execute`, like the download.

**Commercial** — production by day/month · KPI summary · pace & pickup · booking
window · channel performance (incl. net ADR after commission) · rate plan
performance · room type performance · market segment · forecast vs actual · budget
variance · promo code usage.

**Operational** — arrivals/departures/in-house manifests · housekeeping
productivity · room utilisation & OOO history · overbooking incidents · sync health
history · unmapped booking history · staff activity & audit extract.

**Financial** — daily revenue (daily close / night audit) · tax by jurisdiction ·
payments by method · commission reconciliation · OTA payout reconciliation · aged
balances · invoice register · **owner statement register with statement-to-report
reconciliation** (the sum of statement lines for a period must equal the revenue
report for the same basis, over the days the agreement covered — asserted by a
scheduled job, alerting on mismatch) · owner profitability per agreement.

**Guest** — guest history & repeat rate · nationality/language mix ·
message response performance · review scores and trends · NPS (if collected).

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
  snapshot_date). This is the only way pace and pickup can ever be computed
  correctly, and it must exist from day one because the data cannot be
  reconstructed later.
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

- **FIN-1 An action queue, not a dashboard.** Six lists, each one thing waiting on a
  person: statements to approve, statements approved but not sent, owners owed money,
  expenses to approve, instalments due today or earlier, and stays whose folio still owes.
  Every row links to the page that clears it; nothing is actioned from here, so there is
  one place each decision is made.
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
  owners are owed — then revenue by month for seven months stacked by channel (Airbnb,
  Booking.com, direct, the rest), the latest transactions (payments, refunds, expenses and
  owner payouts, signed: money in positive), and on the right who owes what, the month's
  tourist tax as charged on folios and the commission each channel took. The six lists of
  FIN-1 follow under "Waiting on you". Revenue comes from `fact_room_night`, the same
  rows as Reports; every sum is per currency (FIN-3). Composed in `@pms/jobs`
  (`financialOverview`), bucketed in core (`revenueByMonth`, `sumByCurrency`).
- **FIN-6 Tabs.** Overview, Transactions (every movement, newest first), Payment plans
  ([10 §10.4c](./10-booking-engine.md#104c-payment-plans); the old addresses redirect), Payouts and
  Expenses. Card processing fees are not recorded yet, so the fees card lists channel
  commission only; a tax report per municipality is not built.

Acceptance: a manager opens one page on the first of the month and knows every statement,
expense and payout that needs them, and every guest who still owes.

## 11.6 Acceptance criteria

- Occupancy for any date is identical on every screen and in every export.
- Pace vs STLY is available after 12 months of snapshots, and clearly marked as
  unavailable before that rather than silently wrong.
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
  "Refresh now". With them come the place a guest was moved away from (spec 08 §8.4b) and whatever
  sells the same rooms (spec 06 §6.2a), because a night sold at one of them is a room less at the
  others. A place that a night left out is made up for in the same way; a charge that was taken off
  again is gone the next morning. The range is the last 45 days plus 400 ahead, and further
  back, up to three years, when an older stay came along with a new channel or was changed. A place's
  figures begin on the day it was added or with its first stay, whichever came first, so that it is
  no empty home in the months before; what an archived place earned stays. Because the range is
  recomputed, a cancellation restates its original stay dates and a no-show stops counting as a sold
  night. Commission per night is
  allocated by amount; channels without a reported commission carry an estimate at the channel's
  usual rate (`usualCommissionBps`, December 2026: Airbnb 15.5 %, Booking.com 15 %, Vrbo 12 %,
  Expedia 18 %), flagged `commission_estimated` and labelled on every report. Vrbo is a channel of
  its own; it was counted as Expedia.
- **Rooms available** = Σ `count_of_rooms` − maintenance/renovation blocks that reduce availability
  on that night (out of service is not deducted). Total revenue adds folio lines other than room,
  payment and deposit lines dated that day.
- **Snapshots.** The nightly on-the-books job now has a real source; `pickup` and `pace` read
  `otb_snapshot`. Pace reports `available: false` with a reason until a snapshot from the same
  date last year exists, and the report prints "needs a year of snapshots" rather than a number.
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
- **Reports.** Seventeen catalogue reports run through one `runReport`, export as CSV or PDF (the
  dependency-free writer; XLSX deferred) with the basis printed on every file, and can be
  scheduled daily, weekly or monthly by email, the CSV attached; one address that bounces does not
  stop the others. Financial reports need `report:read_financial`;
  every export is audited under `export:execute`.
- **Alerts.** Rules that run every quarter of an hour (empty nights this week, ALRT-3, a channel that has gone quiet, ALRT-4,
  cancellation spike, sync degradation, unacked revisions, SLA breaches, review-score drop,
  statement mismatch) raise one live alert per condition, resolve automatically when the condition
  clears, and track the action rate per type; types under 20 % are flagged noisy (ALRT-1).
  They are read on the Alerts page. A connection that stopped, a refused price or a changeover that
  nobody has also reaches people on their devices (09 §9.11). The nightly figures are made at 02:50
  (`rollups.nightly`), scheduled reports leave from 06:00.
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
