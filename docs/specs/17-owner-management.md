# 17 — Owner Management & Statements

**Status:** `accepted` — implemented in M5 (v0.4, 2026-09-02); see §17.8 for what shipped and what is deferred. Added 2026-08-21 with the STR segment decision.

**Primary personas:** `org_owner`, `finance`, `property_manager`, and the external
`owner`.

Most STR managers run owner accounting in a spreadsheet, and it is the most
error-prone, most disputed, most time-consuming thing they do each month. It is
also the module no channel manager ships. Done well, it is the single strongest
reason to adopt this platform. The domain model lives in
[03 §3.8](./03-domain-model.md#38-owner-management); this spec covers behaviour.

## 17.1 Owners and agreements

- Owner records: individuals or companies, contacts, tax IDs, documents (contracts,
  insurance, tax forms) with expiry reminders, and an optional portal login
  (magic-link by default).
- An **agreement** binds an owner to a property (or specific units) for a date
  range, and encodes the commercial terms:

| Term | Options |
|---|---|
| Model | `commission_pct` (the norm), `fixed_fee`, `tiered` (rate varies by revenue band), `guaranteed_rent` |
| **Commission basis** | `gross` \| `net_of_ota_commission` \| `net_of_tax` — explicit, versioned, printed on every statement. This is the field every dispute is about. |
| Deductibles | Which costs pass through to the owner: cleaning, consumables, maintenance, linen — each with its own rule (at cost / marked up / absorbed). |
| Cleaning fees | Kept by manager \| passed to owner \| split. |
| Owner stays | Free \| at cost \| at a configured rate; annual allowance optional. |
| Payout schedule | Monthly / fortnightly, day-of-month, minimum payout threshold, hold-back percentage for future expenses. |
| VAT treatment | Whether the management fee carries VAT, and the rate. |

- **AGR-1** Agreements are versioned; a mid-month change produces two calculation
  segments in the same statement, each labelled with its version.
- **AGR-2** Overlapping agreements for the same unit and dates are refused
  (INV-12).
- **AGR-3** An agreement template can be applied when onboarding a new owner, and
  the platform's numbers are always derived from the *recorded* terms — never from
  a number typed into a statement.

## 17.2 Statement generation

Runs automatically on each agreement's schedule; regenerable on demand while draft.

```
gross booking revenue (nights in period, per BookingRoomDay)
− OTA commission                        (actual where reported, labelled-estimate otherwise)
− OTA-withheld taxes                    (`withheld_by_ota` and inside the price, 05 BK-8)
= revenue basis                         (per the agreement's commission_basis)
− management fee                        (per model, per segment)
− rebillable expenses                   (approved OwnerExpenses in period)
− cleaning fees per agreement rule
± adjustments                           (late cancellations, prior-period corrections)
± owner stay charges/credits
= net due to owner
```

- **STMT-1** Every line traces to a booking night, an expense with a receipt, or a
  signed adjustment. **No unexplained totals** — the statement is an argument, and
  it must be self-evidencing.
- **STMT-2** Statement arithmetic is pure and property-based tested; regenerating a
  draft for the same period is byte-identical (OWN-1).
- **STMT-3** Revenue attribution follows **nights in the period**, not booking
  totals: a stay spanning the month boundary splits by night. Cancellation
  restatement follows the same rule as reporting
  ([11 §11.5](./11-dashboards-and-analytics.md#115-data-architecture)).
- **STMT-4** A revision arriving after `sent` (late cancellation, OTA correction)
  creates an adjustment line on the **next** statement linking back to the origin —
  a sent statement is never edited (INV-13). Only the name of a guest who was
  forgotten becomes "Guest" in its lines
  ([08 GST-6](./08-operations-and-turnover.md#812-guests)): the stay, the nights and every
  amount stay, and the PDF the owner has is not touched.
- **STMT-5** Workflow: `draft` → (review, with a diff against the previous period
  and anomaly flags) → `approved` → `sent` (PDF + portal + email) → `paid`.
  Approval is `statement:approve`; sending can be automated after N days if the org
  enables it.
  The owner's email leaves once the statement is saved as sent, in the manager's name, with the
  period, the net amount and a button to the portal ([09 §9.5a](./09-messaging-and-inbox.md)).
- **STMT-6** Statements render in the owner's locale and the agreement's currency;
  when property currency differs, the conversion date and rate are printed.
- **STMT-7** Consolidated statements for owners with multiple properties, with
  per-property sections and a portfolio summary.
- **STMT-8 How it reads (design canvas, November 2026).** The console shows a statement
  per reservation — nights in the period, accommodation, channel fee (commission and tax
  the channel withheld) and net — then every other line, and totals down to the manager's
  and the owner's share, with approve, send and pay beside them and the agreement's earlier
  statements below. The grouping is `statementReservations()` in core and only regroups
  the per-night lines (STMT-3), so the rows always add back up to them; every line and the
  comparison with the previous period stay one click away.
- **STMT-9 The schedule is visible.** The Owners page lists each owner with properties,
  split, last month's payable, where that statement stands and portal access, explains how a
  statement adds up, and shows the schedule: drafts are generated nightly for every period
  that has ended (and on demand with "Generate <month> statements", the same sweep), and
  sending is either by hand or automatic N days after approval (`statement_auto_send`,
  `statement_auto_send_days` on the organization, read by `statements.autosend`).
- **STMT-10 Each owner is paid for the nights slept in their place.** A stay that was moved in the
  middle ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)) is on two statements: the
  nights before the move on the first owner's, the nights after it on the second's, each with its
  share of the commission. No night is on both, and none is lost.

## 17.3 Expenses

- Captured in the field ([08 §8.8](./08-operations-and-turnover.md#88-maintenance))
  with photographed receipts, or entered by finance, or imported (CSV). A repair has at most one
  expense, linked to it (`maintenance_issue_id`), which follows its cost until somebody approves or
  rejects it.
- Categorised; `rebillable` flag per the agreement's deductible rules, suggested
  automatically, overridable with a reason.
- **EXP-1** Approval (`expense:approve`) is required before an expense reaches a
  statement; the approver cannot be the submitter where the org enables four-eyes.
- **EXP-2** Markup rules (e.g. maintenance at cost + 10%) come from the agreement
  and are shown as separate lines — hidden markup is how managers lose owners.

## 17.4 Payouts

- Via the `PayoutProvider` port: Stripe Connect transfers as the reference
  implementation; **manual bank-transfer recording is fully supported** and will be
  the majority case initially. Whop (ADR-0014) pays only Whop accounts, so on the hosted
  service, which runs on Whop without Stripe, every payout is a recorded bank transfer: an
  automatic transfer fails with that reason and is never reported as sent.
- **PAY-1** `payout:execute` is step-up gated; four-eyes above a configurable
  amount: whoever started such a payout reads that somebody else has to approve it, and the button
  for that is there for the others. Bank details are stored as provider tokens or encrypted references, never
  plain, and are never displayed in full after entry.
- **PAY-2** Payout state (`pending` → `in_transit` → `paid` / `failed`) reflects to
  the statement and the portal. Failures alert `finance` with the provider reason.
- **PAY-3** Minimum-threshold and hold-back rules from the agreement are applied
  and itemised on the statement.
- **PAY-4** An order to pay stands for two days. One that nobody carried out by then (a worker that
  was off) MUST NOT be carried out later by itself, because the owner may have been paid another way:
  the payout fails with "never sent" and can be paid again from the statement. A transfer recorded by
  hand moves no money and is written down whenever its turn comes. A failed payout asks for somebody
  until a later one for the same statement takes its place.

## 17.5 The owner portal

Scoped hard to the `owner` role (`⊙` rows only, RBAC-9). Mobile-first, magic-link
login, in the owner's language. Which places are theirs comes from the grant on their own group,
read with every request, never from the browser.

| Area | Contents |
|---|---|
| **Dashboard** | "Your property, this month": the month so far (projected net payable after the split, or gross until the statement is drafted), occupancy, ADR, the next payout (the latest sent, unpaid statement). Statements to the cent with status and PDF, the next 60 nights as booked/blocked tiles, blocking nights for themselves, upcoming stays (dates, nights, channel; no guest names). YoY sparkline. |
| **Calendar** | Their units' bookings (guest first name, dates, channel — no contact details, no financial detail beyond their share basis), blocks, and **self-service owner-stay booking** subject to agreement terms and existing reservations. |
| **Statements** | Every statement with drill-down to line level; PDF download; a dispute button that opens a thread with the manager rather than an email into the void. |
| **Expenses** | Receipts and photos for everything billed to them. |
| **Maintenance** | Issues on their units, with photos and status; ability to raise one. |
| **Reviews** | Guest reviews for their units. |
| **Documents** | Their agreement, insurance, tax documents. |

- **PORT-1** The portal never exposes: other owners' anything, guest contact
  details, staff identities beyond a display name, or manager-side margins beyond
  what the agreement discloses.
- **PORT-2** Owner actions (block dates, raise issue, dispute a statement) notify
  the people who can act on them ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)) and appear in
  the audit log like any other actor.
- **PORT-3** An owner blocking dates pushes availability changes through the normal
  ARI pipeline — an owner stay is distribution-relevant inventory, not a note. The
  portal asks for the first and the last night (the block ends the morning after the
  last night, like a stay); nights already booked or dates the wrong way round come
  back as a sentence on the form, with the dates kept. Nights a linked site has taken
  ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)) are named after it, as a guest's or as closed there.

## 17.6 Owner acquisition surface (v1.1)

A shareable, white-labelled "owner report" — anonymised occupancy and ADR for a
prospective owner's area from the manager's own portfolio — as a sales tool.
Deferred, but the statement data model already supports it.

## 17.7 Acceptance criteria

- A 50-unit manager closes their month — statements generated, reviewed, sent, and
  payouts recorded — in under one hour, with zero spreadsheet steps.
- An owner can answer "why is my March payment €212 lower?" from the portal alone,
  down to the booking or receipt, without calling anyone.
- A late cancellation after statement send is visibly and automatically corrected
  on the next statement.
- No test can produce two statements paying out the same booking night twice.

## 17.8 Implementation notes (M5, v0.4)

- **Engine.** `computeStatement` in `core/owners` is pure over an explicit input (segments,
  nights, approved expenses, owner-stay nights, adjustments, released hold-back). Lines are
  sorted by a total order, negations never produce `-0`, and the same input serialises to the
  same bytes (OWN-1). Property tests cover: lines sum to net, only period nights appear,
  consecutive periods partition every night, exact allocation of booking-level amounts.
- **Nights.** Revenue is attributed from `booking_room_day` (STMT-3), room by room: a room whose
  guest never came is on no statement, the other rooms of that booking are. A booking's OTA
  commission and OTA-withheld taxes are allocated over all its nights by amount, so a night's
  share is the same whichever period bills it; the cleaning fee (a service named "clean…") sits on
  the first night. Commission is `actual` when the booking reports it; otherwise an `estimate` at the
  channel's usual rate on the day the stay was booked
  ([11 §11.1](./11-dashboards-and-analytics.md#111-kpi-dictionary)), labelled on the line and
  counted in the review flags. Nothing is taken off for a channel whose rate is unknown. For a stay
  sold here the cleaning fee and the taxes are read from the booking's own terms
  ([10 §10.2b](./10-booking-engine.md#102b-what-a-direct-stay-costs)). Until December 2026 no
  statement carried a cleaning fee or a withheld tax; the next statement of a period that was
  already sent says the difference as a restatement (STMT-4).
- **Basis.** `net_of_tax` uses the taxes the OTA withheld from the price; inclusive taxes that we
  pay on are not yet separated.
- **Models.** `fixed_fee` and `guaranteed_rent` are prorated by the segment's share of the period's
  days; under guaranteed rent the fee line is whatever keeps the owner at the rent, positive when
  revenue falls short. `tiered` applies the band the basis falls in to the whole basis.
- **Once and only once.** `owner_statement_night` records every billed night with a unique index
  on (room, date); a draft is regenerated by rewriting its rows; a sent statement is frozen by
  triggers (INV-13) and restatements come from comparing that ledger with the current nights
  (STMT-4), keyed so each restatement is applied once.
- **Schedule.** `statements.sweep` (daily 04:00) drafts the period that is over at the property for every
  active agreement (monthly or fortnightly) and refreshes drafts whose inputs changed;
  `statements.autosend` sends approved statements after `statement_auto_send_days` (default 7)
  unless `statement_auto_send` is `off` in the org settings.
- **PDF.** Rendered by a dependency-free writer in `packages/jobs` (Helvetica/Courier, WinAnsi;
  other scripts fall back to `?`) and stored inline in `pdf_ref`; object storage comes with the
  storage port. STMT-6 currency conversion is not implemented: the agreement currency is the
  property currency.
- **Payouts.** `PayoutProvider` port with `FakePayoutProvider` and a Stripe Connect adapter over
  the REST API (unit-tested with a fake transport; no live account). `payout:execute` is step-up
  gated by the matrix; above `payout_four_eyes_minor` (default 5,000.00) the payout waits for a
  second person. Manual bank transfers record a reference and mark the statement paid. The worker
  carries out an approved payout and tries again for half an hour when the provider cannot be
  reached (`payout.execute`); a payout that is no longer pending is left alone.
- **Portal.** The `owner` role on the owner's own group (spec 02 §2.1), magic-link sign-in, every
  read scoped through `owner.user_id` (OWN-3). Owner stays go through `unit_block` and the ARI
  pipeline (PORT-3); disputes open an inbox thread tagged `dispute` and set `dispute_state`
  (ADR-0003). Deferred: consolidated multi-property statements (STMT-7), currency conversion
  (STMT-6), expense CSV import, agreement templates, the owner acquisition report (§17.6).
