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
- **AGR-4 Writing one down** (persona: the portfolio manager who signs up an owner). The form
  shows only the fields of the model that was picked, and the units of the listing that was
  picked. A change starts from the terms in force, so nothing that was not touched is reset;
  amounts are typed in the listing's currency. While the terms are typed an example stands
  beside them: what one month of takings would leave the owner, worked out by the statement
  engine itself. What cannot be saved (an overlap, a number that is none) comes back as a
  sentence with everything that was typed still there. The owner's page and the portal
  (§17.5) read the same agreement back as sentences.
- **AGR-5 What counts per statement.** A fixed fee, a guaranteed rent and the limits of the
  revenue bands count once per *statement*: per month, or per half month where the owner is
  paid fortnightly. The form says so beside the field. The rate of a band applies to the
  whole basis, not only to the part above the limit.
- **AGR-6 A guaranteed rent is what the owner gets.** What the channel keeps, and whatever is
  above or below the rent, is the manager's; there is no fee on which VAT could be put.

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
± lines written by hand                 (STMT-10)
± owner stay charges/credits
+ balance carried forward               (PAY-3)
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
  a sent statement is never edited (INV-13).
  - A correction is worth exactly what the old statement would have paid differently, had it
    known: the accommodation less the channel's fee, the tax it withheld, the manager's
    commission and its VAT. (Until this rule a cancelled night was taken back at its full
    price, so the owner paid for the channel's fee and the manager's commission on it.)
  - There is one line per stay, not one per night. It names the guest, the channel, the
    statement it corrects and why: cancelled or moved, added, changed in price, a fee the
    channel reported afterwards, or back as it was. The parts of the sum are one click away.
  - The same stay may change again: every correction counts what the earlier ones already put
    right, so two rounds of changes come to the same as one.
  - A stay that comes in late for a month whose statement has gone out is paid with the next
    one, by the terms of its own days; so is an expense that was approved late (the terms of
    its day decide who pays it and with what markup). A fee that was only estimated is no
    news while the price of the night is the same.
- **STMT-5** Workflow: `draft` → (review, with a diff against the previous period
  and anomaly flags) → `approved` → `sent` (PDF + portal + email) → `paid`.
  Approval is `statement:approve`; sending can be automated after N days if the org
  enables it.
  - Generating a statement leads to it. A draft that was approved too early goes back to
    draft with one press, until it is sent.
  - *Month end in two presses* (persona: finance): the list approves every draft without a
    flag at once, then sends everything that is approved, each time after a dialog that says
    how many they are and what their owners get in all. A draft with a flag is never approved
    this way, whatever the page showed when the button was pressed: somebody has to have read
    it. A mail that is refused
    holds back its own statement and no other, by hand and in the nightly run alike, and the
    page says how many could not go out.
- **STMT-6** Statements render in the owner's locale and the agreement's currency;
  when property currency differs, the conversion date and rate are printed. English and
  French are written out; an owner who reads another language gets the page in it where the
  portal has it (Arabic) and the paper in English, because the paper's fonts carry Latin
  letters only.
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
- **STMT-10 A line by hand** (persona: finance, and the owner who was promised something). A
  statement is argued about in ways no ledger knows: a deposit paid back, a repair the manager
  shares. On a draft somebody with `statement:generate` writes a sentence and an amount, for the
  owner or at the owner's expense; the draft is worked out again at once and carries a flag, so
  it is not approved with the others unread. On a statement that has gone out the same form
  writes for the *next* one, and the line says which statement it is about; until then it is
  listed as waiting and can be taken back. Such a line moves the net and never a rate or a
  basis: AGR-3 stands.
- **STMT-11 One reading.** The manager's page, the owner's page and the paper are three
  renderings of one text (`statementPaper`): the same order, the same words, the same sums. Per
  stay: the nights in the period, accommodation, channel fee, what is left; then expenses with
  their receipts, owner stays, corrections with their reason, lines by hand; then the sum down
  to what the owner gets. Every single line stays one click away.

## 17.3 Expenses

- Captured in the field ([08 §8.8](./08-operations-and-turnover.md#88-maintenance))
  with photographed receipts, or entered by finance, or imported (CSV).
- Categorised; `rebillable` flag per the agreement's deductible rules, suggested
  automatically, overridable with a reason.
- **EXP-1** Approval (`expense:approve`) is required before an expense reaches a
  statement; the approver cannot be the submitter where the org enables four-eyes.
- **EXP-2** Markup rules (e.g. maintenance at cost + 10%) come from the agreement
  and are shown as separate lines — hidden markup is how managers lose owners.
- **EXP-3** The receipt itself is kept with the expense (`expense_receipt`: a photo, made smaller in
  the browser first, or a PDF, up to 8 MB), may be added later and replaced by a better one. The
  team opens it from the list, the owner beside the line of their statement and on their Expenses
  page: only what was billed to them. What a file is follows from how it begins, never from its name.

## 17.4 Payouts

- Via the `PayoutProvider` port: Stripe Connect transfers as the reference
  implementation; **manual bank-transfer recording is fully supported** and will be
  the majority case initially. Whop (ADR-0014) pays only Whop accounts, so on the hosted
  service, which runs on Whop without Stripe, every payout is a recorded bank transfer: an
  automatic transfer fails with that reason and is never reported as sent.
- **PAY-1** `payout:execute` is step-up gated; four-eyes above a configurable
  amount. Bank details are stored as provider tokens or encrypted references, never
  plain, and are never displayed in full after entry.
- **PAY-2** Payout state (`pending` → `in_transit` → `paid` / `failed`) reflects to
  the statement and the portal. Failures alert `finance` with the provider reason, in the
  reader's language where the reason is one of ours.
- **PAY-3** Minimum-threshold and hold-back rules from the agreement are applied
  and itemised on the statement.
  - What is below the minimum payout is not paid but carried forward, and the next statement
    begins with it ("Carried forward from September"); so does a statement that ends below
    zero. (Before, the words were there and the amount never reached any later statement.)
  - A statement with nothing to pay out says so, offers no payout form and is not listed as
    owed anywhere.

## 17.5 The owner portal

Scoped hard to the `owner` role (`⊙` rows only, RBAC-9). Mobile-first, magic-link
login, in the owner's language.

| Area | Contents |
|---|---|
| **Dashboard** | "Your property, this month", home by home: the month so far (projected net payable after the split, or gross until the statement is drafted), occupancy, ADR, the next payout (the latest sent, unpaid statement; "nothing is due" when there is none). Statements to the cent with status and PDF, the next 60 nights as booked/blocked tiles (as far as the agreement goes), keeping nights for themselves, upcoming stays (dates, nights, channel; no guest names). A YoY sparkline is not built. |
| **Calendar** | One home, one month: its stays as bars (guest first name, dates, channel — no contact details, no financial detail beyond their share basis), what is closed and why, and **self-service owner stays**: two taps on free nights, subject to agreement terms and existing reservations (PORT-3). Below it what is to come and what was. |
| **Statements** | Every statement with drill-down to line level; PDF download; a dispute button that opens a thread with the manager rather than an email into the void. The answer stands on the statement's page (PORT-2). |
| **Expenses** | Receipts and photos for everything billed to them. |
| **Maintenance** | Issues on their units, with photos and where each one stands, in words; ability to raise one. |
| **Reviews** | Guest reviews for their units. One the channel still hides (Airbnb, until both sides have written) is not shown before the channel shows it. |
| **Documents** | Their agreement in plain sentences, the terms in force first and the versions before them, insurance, tax documents. |

- **PORT-1** The portal never exposes: other owners' anything, guest contact
  details, staff identities beyond a display name, or manager-side margins beyond
  what the agreement discloses.
  - What is "theirs" is decided in one place and by every agreement for itself: the listing,
    the units it names (all of them when it names none), and only the days it is in force.
    Somebody who owns one flat of a building and a whole house elsewhere sees that flat and
    that house; a former owner keeps the stays of their own time and sees none after it.
- **PORT-2** Owner actions (block dates, raise issue, dispute a statement) notify
  the responsible manager and appear in the audit log like any other actor.
  - A question about a statement reaches the manager as a conversation in the inbox and stands
    on top of the statement's page in the console. The answer is written like any other: it
    goes to the owner by mail, as the manager wrote it, with the way to the statement, and
    stands on the statement's page in the portal, where the owner can write back; the manager
    marks the question as settled. Nothing of it goes to a booking channel. (Before, the box to
    answer was switched off, so an owner who asked was never answered.)
- **PORT-3** An owner blocking dates pushes availability changes through the normal
  ARI pipeline — an owner stay is distribution-relevant inventory, not a note. The
  portal asks for the first and the last night (the block ends the morning after the
  last night, like a stay); nights already booked or dates the wrong way round come
  back as a sentence on the form, with the dates kept.
  - The block goes on the owner's *own* unit, and a stay in another flat of the building is
    none of its business; a listing that is part of a combined one closes that one too
    ([06 §6.7b](./06-inventory-and-rates.md)). Nights after the end of the agreement are not the
    owner's to keep.
- **PORT-3a Giving nights back.** An owner takes back what they kept, on the same calendar: a stay
  that has not begun goes back on sale whole, one that has begun gives back the nights still to
  come. What the manager closed is the manager's to open.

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
- **Nights.** Revenue is attributed from `booking_room_day` (STMT-3). A booking's OTA commission
  and OTA-withheld taxes are allocated over all its nights by amount, so a night's share is the
  same whichever period bills it; the cleaning fee (a service named "clean…") sits on the first
  night. Commission is `actual` when the booking reports it; otherwise an `estimate` at the
  channel's usual rate (Booking.com 15 %, Airbnb 3 %, Expedia 18 %), labelled on the line and
  counted in the review flags.
- **Basis.** `net_of_tax` uses the taxes the OTA withheld from the price; inclusive taxes that we
  pay on are not yet separated. Up to 1.0.0 the tax and the cleaning fee of a booking from a
  channel were looked up under the wrong number and reached no statement: the first draft after the
  update carries the difference as correction lines (STMT-4), each with its stay.
- **Models.** `fixed_fee` and `guaranteed_rent` are prorated by the segment's share of the period's
  days; under guaranteed rent the fee line is whatever keeps the owner at the rent *after* the
  channel's fee and the withheld tax, positive when revenue falls short. `tiered` applies the band the
  basis falls in to the whole basis.
- **Corrections.** `corrections()` in `core/owners/restatement.ts` works the nights of every sent
  statement out twice, as it billed them (read back from its own lines) and as the reservations stand
  now, with the terms it was made with, and takes off what earlier corrections put right. Property
  tests: two rounds of changes come to the same as one; nothing changed means no line. The first draft
  after the update therefore gives owners back what a correction before it took too much. Lines
  by hand are rows of `owner_adjustment`; `statement-input.ts` gathers everything a statement is made of.
- **Once and only once.** `owner_statement_night` records every billed night with a unique index
  on (room, date); a draft is regenerated by rewriting its rows; a sent statement is frozen by
  triggers (INV-13) and restatements come from comparing that ledger with the current nights
  (STMT-4), keyed so each restatement is applied once.
- **Schedule.** `statements.sweep` (daily 04:00) drafts the period that ended before today for every
  active agreement (monthly or fortnightly) and refreshes drafts whose inputs changed;
  `statements.autosend` sends approved statements after `statement_auto_send_days` (default 7)
  unless `statement_auto_send` is `off` in the org settings.
- **PDF.** `statementPaper` (what is said) → `statementDocument` (where it stands on an A4 page, with
  page numbers and the columns repeated) → a dependency-free writer in `packages/jobs` (Helvetica,
  WinAnsi; other scripts fall back to `?`), stored inline in `pdf_ref` when the statement is sent and
  attached to the mail to the owner; object storage comes with the storage port. STMT-6 currency
  conversion is not implemented: the agreement currency is the property currency.
- **Payouts.** `PayoutProvider` port with `FakePayoutProvider` and a Stripe Connect adapter over
  the REST API (unit-tested with a fake transport; no live account). `payout:execute` is step-up
  gated by the matrix; above `payout_four_eyes_minor` (default 5,000.00) the payout waits for a
  second person. Manual bank transfers record a reference and mark the statement paid, on the day
  they were recorded. The worker carries a payout out within seconds of the click
  (`payout.execute`); an hourly sweep finds one whose event was lost. A transfer that was asked for
  more than two days ago is not sent any more, because the owner may have been paid by hand since: it
  is marked failed, finance is told, and a person starts it again if it is still owed. (Until
  2026-12-27 nothing took that event, so payouts stayed `pending`.)
- **Portal.** The `owner` role on the owner's own group (spec 02 §2.1), magic-link sign-in, every
  read scoped through `owner.user_id` (OWN-3) and through one predicate over the owner's agreements
  (`owner-homes.ts`, PORT-1). Owner stays go through `unit_block` and the ARI pipeline
  (`bookOwnerStay`, `giveOwnerStayBack`, PORT-3); disputes open an inbox thread tagged `dispute` and
  set `dispute_state` (ADR-0003), answers go out through `answerOwner`. Deferred: consolidated
  multi-property statements (STMT-7), currency conversion (STMT-6), expense CSV import, agreement
  templates, the owner acquisition report (§17.6). Known limit: a booking over two units that belong
  to different owners' agreements can stand on one statement only (`owner_statement_night`).
