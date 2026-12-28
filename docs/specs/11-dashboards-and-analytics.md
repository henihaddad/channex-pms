# 11 — Dashboards & Analytics

**Status:** `accepted` — implemented in M6 (v0.5, 2026-09-02); see §11.7 for what shipped and what is deferred. Revised 2026-08-21: owner-facing KPIs and statement reconciliation included. Revised 2026-12-28: the morning brief (§11.2a), figures that keep up during the day (§11.5), alerts that weigh what is usual (ALRT-4).

Two rules keep this module honest:

1. **Every dashboard belongs to one persona and answers one question.** A screen
   full of charts that serves everybody serves nobody.
2. **Every number is defined once, in code, from the KPI dictionary below.** If
   two screens disagree about occupancy, the product has lost the user's trust and
   will not get it back.

## 11.1 KPI dictionary

| KPI | Definition | Notes |
|---|---|---|
| **Rooms available** | `Σ count_of_rooms − out_of_order` per night | Excludes OOO, includes OOS. |
| **Rooms sold** | Confirmed room-nights (cancellations and no-shows excluded) | From `BookingRoomDay`. |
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

### 11.2a The morning brief

*Personas: `org_owner` who runs their homes alone, `property_manager`, `ops_coordinator`: whoever
looks at the day on a phone before they open a console.*

One e-mail a day with what waits for a person, who comes and goes, the cleaning, what was booked and
cancelled, and what the product did without them. Everybody who can open Today can have one, at
*Today → Morning brief*; nobody gets it before they asked for it.

- **DAY-1 The mail and the page say the same.** The things that need somebody are the rows of the
  Today page: double bookings, Airbnb requests that wait for a yes or a no (with the hour until which
  they can be answered, on the home's own clock), bookings without a room, guests waiting for an answer, quotes that end
  today, cleans of today and tomorrow that nobody is down for, arrivals without a unit, stays to
  report to an authority, failed payouts, statements to review, nights a channel refused, calendars
  that cannot be read. They come from the same queries, and each one is a link to where it is
  solved. A list shows eight rows and says how many more there are.
- **DAY-2 At the reader's hour.** The hour (05:00 to 11:00) and the days are read on the reader's own
  clock, which the page takes from their browser, and move with summer time. A worker that was down
  at the hour still sends it up to four hours late, never twice for one day (`morning_brief.made_for`
  is claimed in the transaction that queues the mail), and one that waited six hours in a queue is not
  sent any more.
- **DAY-3 Nothing on a quiet day.** Nobody arrives or leaves, nothing to clean, nothing new, nothing
  that waits: no mail. A mail that comes every day with nothing in it is soon not opened on the day
  it matters. What the product did by itself is no reason to write.
- **DAY-4 No more than the console shows, and nothing they can't do.** The reader's grants are evaluated
  again every morning: amounts only with `folio:read`, the inbox only with `message:read`, and so on, and
  nothing at all for somebody who left the team. A thing waits for whoever can put it right: finance reads
  an Airbnb request and is not asked to answer it. Which rights those are stands in one place
  (`PUT_RIGHT_BY` in `packages/core/src/brief`), for the mail and for Today. A mail lies in an inbox that others may see, so it names homes,
  hours and channels and never a guest.
- **DAY-5 "New" means since the last one.** Bookings and cancellations count from the last brief, at
  most a week back, so that a brief on weekdays only tells on Monday what the weekend brought.
- **DAY-6 See it first.** The page shows this morning's mail exactly as it would arrive, says when
  the next one comes, and sends one on request.
- **DAY-7 Cleans without anybody** are listed only where the team gives cleans to people (one was
  given in the last sixty days). Somebody who cleans their own homes is not asked every morning who
  does it. A check-in form counts as unfinished only when the guest was asked for it or their door
  code waits for it.

Core decides whose morning it is and whether the day is quiet (`packages/core/src/brief`), the job
`brief.morning` runs every quarter of an hour and collects the facts (`briefFor` in `@pms/jobs`), and
the mail goes out like any other notice ([09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails))
in English, French or Arabic (`packages/runtime/src/mail/brief.ts`).

*Not in this version:* a brief for one property or group, and any channel other than e-mail.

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
scheduled job, alerting on mismatch) ·
owner profitability per agreement.

**Guest** — guest history & repeat rate · nationality/language mix ·
message response performance · review scores and trends · NPS (if collected).

Whoever exports a report needs the right to read it as well as the right to export: a financial report
needs `report:read_financial` in the file and at `/api/v1/reports/<key>` just as on the screen, and the
transactions file needs `statement:read`. A report that lists bookings one by one (arrivals, departures,
in-house, unmapped bookings, commission) takes `booking:read` as well, and the statement register
`statement:read`. A schedule sends a file out of the house, so it takes `export:execute` and whatever its
report takes. Everybody finds the reports they may run, and no others.

## 11.4 Alerts and anomalies

Threshold and anomaly alerts, delivered per user preference (in-app, email, push,
Slack/webhook), each with a link to the drill-down. On the Alerts page the way to the fix ("Open") is
the main button of a row, beside "Mark as seen" and "Dealt with", and a word says how bad it is. Closing an
alert closes it for everybody, so it takes `booking:read`; a `viewer` reads them. What raises one:

- occupancy for a near date below a threshold ("next weekend at 40%, 6 days out");
- pickup significantly below the same point last year;
- a rate outside guard rails, or a suspected parity breach;
- cancellation spike on a channel;
- a channel producing zero bookings for N days after previously producing them —
  usually a silent mapping or connectivity failure, and the alert that saves the
  most money (not the booking site: it has no connection that could break unnoticed);
- sync degradation, drift growth, unacked bookings;
- SLA breaches and review-score drops.

**ALRT-1** Alerts must be actionable and rate-limited. An alert nobody acts on is
trained-ignored within a week, so each alert type tracks its own action rate and
noisy types are flagged for tuning.

**ALRT-2** An alert keeps what it is about (the home, the nights, the counts), and every reader gets it
in their own language. While its condition lasts it stays one alert, and it says how things are today:
the nights that are weak now, not the ones that were weak when it was raised.

**ALRT-3** An empty night is worth an alert only while it can still be sold. A night the owner took, one
that another site's calendar closed, and the floors of a villa that was sold as a whole are no news. The
alert looks at tonight and the six nights after it; a listing with several rooms is told which of them are
under 40 % sold. In a home with one room a night is sold or it is free, so there the week counts: the alert
comes when at least three nights are free and less than 40 % of those that could be sold are, and it says how
many. Single empty nights are on the Opportunities page, with a button each ([§11.8](#118-opportunities)).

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
    calendar, the check-in link.
  - A page, a file or a job about several properties goes by the day where most of them are, the
    oldest of them deciding a tie (`portfolioToday`). When some of them have another day at that
    moment, the front page says how many and which day it is there.
  - What happened on a day (a booking, a cancellation, a payment, a repair) is counted on the day it
    was at the property. A booking that came in with a channel connected later counts on the day the
    channel took it, not on the day it was imported.
  - A page that stays open turns to the new day by itself (`useToday`).
  - The platform's own invoices, trials and usage counts are in UTC, and so are the operators' pages.
  - A lint rule (`eslint.today.mjs`) refuses the shapes that mean the server's day: `today("UTC")`,
    the first ten characters of an instant, `current_date`.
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

- **FIN-1 An action queue, not a dashboard.** Seven lists, each one thing waiting on a
  person: statements to approve, statements approved but not sent, owners owed money,
  expenses to approve, instalments due today or earlier, payment links that are not paid yet with
  the day they were sent or opened, and stays whose folio still owes.
  Every row links to the page that clears it; nothing is actioned from here, so there is
  one place each decision is made. A row names the guest and the home, or the owner and the home:
  a reservation code says nothing to the person who has to act. A guest who has left and still
  owes stays on the list. "Owners owed money" counts what is payable, so a statement below the
  minimum payout or below zero is not on it.
- **FIN-2 No second source of truth.** Every figure is read from the repository the linked
  page reads — a statement's net is its own `netDue`, and what a guest owes is `BOOKING_DUE`,
  the one rule of [08 §8.9](./08-operations-and-turnover.md#89-folios-charges-and-invoices) (FOL-1).
  A number here can disagree with its own page only if the page is wrong. So a direct stay that has
  not begun counts with its nights, and one the channel collected only with what was charged here.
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
  tourist tax as charged on folios and the commission each channel took. The seven lists of
  FIN-1 follow under "Waiting on you". Revenue comes from `fact_room_night`, the same
  rows as Reports; every sum is per currency (FIN-3). Composed in `@pms/jobs`
  (`financialOverview`), bucketed in core (`revenueByMonth`, `sumByCurrency`).
- **FIN-6 Tabs.** Overview, Transactions (every movement, newest first), Payment rules
  (§10.4b, moved here from the booking site; the old address redirects), Payouts and
  Expenses. *Transactions* (persona: `finance`, who matches the bank account at the end of a month)
  can be narrowed to a month, a listing and a kind (payments, refunds, expenses, payouts to
  owners); it adds up what came in, what went out and what is left per currency over everything
  that was found, not only over the page that is shown, and gives the same rows as a CSV file. The
  filter is in the address, so a month can be sent to the bookkeeper. Card processing fees are not recorded yet, so the fees card lists channel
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
  tables per org and date range: every night for all listings (`rollups.nightly` at 02:45), every
  quarter of an hour for those where something happened since (`rollups.fresh`: a stay came, changed
  or went, nobody showed up, something was charged, rooms were closed or added), and on "Refresh now".
  A listing that a night left out is made up for in the same way. The range is the last 45 days plus 400
  ahead, and further back, up to three years, when an older stay came along with a new channel or was
  changed. A listing's figures begin on the day it was added or with its first stay, whichever came
  first, so that it is no empty home in the months before; what an archived listing earned stays.
  Because the range is recomputed, a cancellation restates its
  original stay dates and a no-show stops counting as a sold night. Commission per night is
  allocated by amount; channels without a reported commission carry an estimate at the channel's
  usual rate, flagged `commission_estimated` and labelled on every report.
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
- **Today (design canvas, November 2026).** The console's front page keeps to the day: the four
  numbers each carry the line behind them (arrivals with the check-in form done, same-day
  changeovers, units sold tonight, revenue against the same weekday last week); "Needs you" is
  one row per thing that names the booking, owner or property and carries the button that
  clears it, quotes that end today among them ([10 §10.5b](./10-booking-engine.md#105b-quotes)). An
  open Airbnb request stands right below a double booking, with the guest, the home, the hour until
  which it can be answered and the time that is left, because Airbnb drops it whatever else waits;
  "Arriving today" shows each guest's arrival time, form, balance and door-code
  state; Activity lists new, changed and cancelled bookings and alerts since yesterday; the next
  seven nights end with which nights are soft. Until the organization's first booking, and while
  its channel is not connected, Today is the first-run checklist instead. The month's KPIs and the
  league table moved to Reports, where the design puts occupancy, ADR and RevPAR.
- **Reports.** Seventeen catalogue reports run through one `runReport`, export as CSV or PDF (the
  dependency-free writer; XLSX deferred) with the basis printed on every file, and can be
  scheduled daily, weekly or monthly by email. They are sent from seven in the morning on the clock
  most listings live by (`reports.scheduled`, every hour); an address that takes no mail keeps nobody
  else from theirs. Financial reports need `report:read_financial`;
  every export is audited under `export:execute`.
- **Alerts.** Hourly rules (`alerts.compute`: low occupancy within 7 days, a channel that has gone quiet,
  cancellation spike, sync degradation, unacked revisions, SLA breaches, review-score drop,
  statement mismatch), and the watches that run after every booking and calendar reading (a double
  booking, [08 §8.11a](./08-operations-and-turnover.md#811a-double-bookings-and-the-way-out), and a linked calendar that
  cannot be read), raise one live alert per condition, resolve automatically when the condition
  clears, and track the action rate per type; types under 20 % are flagged noisy (ALRT-1).
  Delivery is in-app; what is also a team notice (a double booking, a calendar that cannot be read)
  comes by mail and on the phone ([09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails),
  [§9.13](./09-messaging-and-inbox.md#913-on-the-phone)). Slack comes later.
- **Reconciliation.** `statements.reconcile` (daily) compares each sent statement's booking-revenue
  lines, put right by what later corrections did to the accommodation (a correction itself is worth what the
  owner gets, [17 STMT-4](./17-owner-management.md#172-statement-generation)), with the confirmed room revenue of the same property over the
  days that the agreement covered. When a stay has changed since the statement went out and another
  statement will come, that one puts it right: this is a piece of news, and the register says "next
  statement". Any other difference is a critical alert. Statements of the last 400 days are looked at;
  unit-scoped agreements are skipped.
- **BI extension point.** Migration 0015 creates the read-only `reporting` schema
  (`daily_kpi`, `room_night`, `booking` views) for Metabase or Superset.
- **Perf.** The portfolio dashboard on the 200-listing seed loads under 2 s in the e2e budget.
  Materialised views are not needed at this size and are deferred.

## 11.8 Opportunities

*Personas: the owner-operator who has ten minutes a day, the `revenue_manager` and the
`portfolio_manager` ([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status:
shipped, 2026-12.*

A report says what happened. This list says what to do about it, what it is worth, and does it.
It is *Today → Opportunities*, the "Worth doing today" card on the front page (the first three),
and `list_opportunities` for the host's assistant.

**What it looks for** in the next 120 nights (`core/opportunities/find.ts`), for live properties
and the plans that are sold:

| Kind | When | Fix |
|---|---|---|
| `blocked_nights` | Free nights between two stays (1 to 13 of them) that no search can return, because of the minimum stay, an arrival or a departure rule, or a closed night. `bookableNights` applies the same rules as `checkSellable`; a property test holds the two equal. | The smallest rule change that lets the gap sell, on those nights only. |
| `closed_nights` | A run of up to 30 closed nights with bookings or open nights on both sides, and no block on the unit. | Open them. |
| `smart_prices` | Smart pricing in Suggest mode holds prices the calendar does not have ([06 §6.5](./06-inventory-and-rates.md)). | Write them, or review them first. |
| `behind_others` | Occupancy of the next 30 nights is 25 points under the median of the account's other listings (at least three), with 5 or more open nights, and smart pricing is off. | 10 % off the open nights, in whole units, never below the property's minimum price. |
| `balance_due` | A guest is in house or arrives within 7 days and still owes. | Open the booking. |
| `no_price` | A sold plan has open nights without a price. | Open the calendar. |
| `reviews` | Reviews that can still be answered and are not. | Open the reviews. |
| `missing_channel` | A channel brings at least 15 % of the bookings (10 or more) of two other listings, and this one is not on it. | Start the connection. |
| `no_guide` | Arrivals within 14 days and no published guest guide. | Write the guide. |

**What each is worth is a fact, never a forecast.** `asking` is the sum of the prices already in
the calendar for the nights a fix would open; `increase` is smart price less calendar price;
`behind` is the median less this listing's booked nights at its own average price; `due` is
money owed. The page says which of the four a number is. Reviews, a missing channel and a guide
carry no number, because any number would be made up.

**Order.** Value × urgency: ×3 when the first night, arrival or deadline is within 7 days, ×2
within 14, ×1.5 within 45. Things without a number come last. One card per kind, one line per
listing, currencies never added together.

**Fixing.** The list is worked out again before anything is written, so a night that sold in the
meantime is left alone and the answer says so. The change is an ordinary bulk operation with
source `opportunity` ([06 §6.3](./06-inventory-and-rates.md)): pushed to every channel, in the
history, undone in one step from the note, from "What you fixed" or from the calendar. A
property's fix needs `ari:bulk_execute` on that property; reading needs `report:read`. "Not now"
hides a line for 7 days, "Never show it again" for good, and both can be brought back.

**What it brought.** "What you fixed" counts bookings made after the fix on the nights it freed,
and nothing else: a cheaper price or a new price is listed without a claim, because nobody can
know what the old one would have done.

**Storage.** The list is computed, never stored: `DrizzleOpportunityRepository.facts` reads the
portfolio in set-based queries (about 60 ms for nine listings and 870 bookings).
Table `opportunity_action` (migration `0033_opportunities`) keeps what a person did with a line:
applied with its operation and the nights it freed, or put aside until a day. Undone is read from
the operation, so an undo made anywhere counts.

- **OPP-1** A night `checkSellable` would sell is never listed as blocked, and after a fix every
  night of the gap can be booked.
- **OPP-2** No price falls below the property's minimum price through this list.
- **OPP-3** The same fix is offered in the console, over REST and as an MCP tool, with the same
  permission, audit and undo.
- **OPP-4** The front page repeats nothing: an alert whose subject is already a row above
  is not listed a second time.
