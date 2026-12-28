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
| **Rooms available** | `Σ count_of_rooms − out_of_order` per night | Excludes OOO, includes OOS. Room types that are archived, and houses made only of rooms that are counted already ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)), are not counted. |
| **Rooms sold** | Confirmed room-nights (cancellations and no-shows excluded) | From `BookingRoomDay`, each night where it was slept. Two rooms on one booking are two; a house of seven rooms is seven. |
| **Occupancy %** | rooms sold ÷ rooms available | The single most-quoted number; must never disagree between screens. |
| **ADR** | room revenue ÷ rooms sold | Room revenue only — no extras, no taxes. |
| **RevPAR** | room revenue ÷ rooms available | = occupancy × ADR. |
| **TRevPAR** | total revenue (incl. extras) ÷ rooms available | |
| **Net ADR** | (room revenue − commission − withheld taxes) ÷ rooms sold | The number that tells you whether a channel is worth it. |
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
report for the same basis — asserted by a scheduled job, alerting on mismatch) ·
owner profitability per agreement.

**Guest** — guest history & repeat rate · nationality/language mix ·
message response performance · review scores and trends · NPS (if collected).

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
  snapshot_date). This is the only way pace and pickup can ever be computed
  correctly, and it must exist from day one because the data cannot be
  reconstructed later.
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
  tables per org and date range (`rollups.nightly` at 02:45, last 45 days plus 400 ahead;
  "Refresh now" on the dashboard). Because the range is recomputed, a cancellation restates its
  original stay dates and a no-show stops counting as a sold night. Commission per night is
  allocated by amount; channels without a reported commission carry an estimate at the channel's
  usual rate, flagged `commission_estimated` and labelled on every report. Between two nights,
  `rollups.changed` (hourly) refreshes the days touched by bookings that changed in the last 65
  minutes, so a morning's bookings are in the reports before noon; `alerts.compute` runs five
  minutes later on those numbers.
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
- **Reports.** Seventeen catalogue reports run through one `runReport`, export as CSV or PDF (the
  dependency-free writer; XLSX deferred) with the basis printed on every file, and can be
  scheduled daily, weekly or monthly by email. Financial reports need `report:read_financial`;
  every export is audited under `export:execute`.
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
