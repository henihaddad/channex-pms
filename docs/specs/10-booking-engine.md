# 10 — Direct Booking Engine

**Status:** `accepted` — implemented in M7 (v0.6, 2026-09-02); see [§10.9](#109-implementation-notes-m7). Revised 2026-08-21: multi-property portfolio search is the default storefront.

**Primary personas:** the **guest**, plus `property_manager` and `revenue_manager`
who configure it.

Every OTA booking costs 15–25% commission. A direct channel is the highest-margin
inventory a property has, and in closed channel managers it is usually an
afterthought sold as an add-on. Here it is a first-class channel.

## 10.1 Architectural stance

**The direct channel is modelled as a `ChannelConnection` with
`adapter_code = "direct"`.** Availability, rates and restrictions therefore flow
through the same pipeline as any OTA, and a direct booking enters through the same
`Booking`/`BookingRevision` path as an OTA booking.

Consequences we want:

- one booking-creation code path for OTA, direct, and staff/walk-in
  ([08 §8.11](./08-operations-and-turnover.md#811-direct-and-staff-bookings));
- availability decrements identically, so direct sales cannot overbook the OTAs;
- channel-mix reporting includes direct without special-casing;
- rate parity is visible against real OTA prices in one table.

Search reads **our own** `AvailabilityDay` / `RateDay` tables — we are the source
of truth, so a direct search is a local query, fast and unaffected by provider
latency. Channex's **Booking CRS API**, **Open Channel API** and **Shopping API**
remain available for the inverse case (an operator who wants their engine
registered as a Channex channel, or wants to shop other inventory); the provider
port keeps that door open without complicating v1.

## 10.2 Guest booking flow

```mermaid
flowchart LR
  A[Search: dates, guests,<br/>promo code] --> B[Results: room types<br/>with rate plan options]
  B --> C[Extras: breakfast, parking,<br/>early check-in]
  C --> D[Guest details<br/>+ special requests]
  D --> E[Payment / guarantee<br/>per policy]
  E --> F[Confirmation<br/>+ email + calendar file]
  F --> G[Guest portal link]
```

Requirements:

- **BE-1** Availability and price shown must be the price charged. Taxes and fees
  are itemised before payment, never revealed at the last step.
- **BE-2** Restrictions are honoured in search: min/max stay, CTA/CTD, stop-sell,
  cut-off and release rules.
- **BE-3** Multi-room and multi-room-type bookings in one transaction.
- **BE-4** Occupancy-aware pricing including children's ages, matching the rate
  plan configuration.
- **BE-5** A **hold** (default 15 min) reserves inventory during checkout and
  releases automatically on abandonment. Holds count against availability so we
  cannot double-sell the last room during a slow card entry.
- **BE-6** Idempotent submission — a double-clicked confirm button creates one
  booking.
- **BE-7** Confirmation email in the guest's language with a portal magic link and
  an `.ics` attachment.
- **BE-8** Full audit trail from search to confirmation for dispute resolution.

## 10.3 Distribution and embedding

- **Hosted page** at a per-property path or custom domain, server-rendered for SEO.
- **Embeddable widget** — one `<script>` tag plus a target element; renders in an
  iframe with `postMessage` resizing so it never breaks a hotel's WordPress theme.
- **Deep links** honouring dates, promo code, room type and language, so campaigns
  can land directly on results.
- **Portfolio storefront is the default**: multi-listing search with a map, dates,
  guests and attribute filters (pets, pool, workspace) — an STR manager sells a
  portfolio, not a property. Single-property pages exist per listing beneath it.
- **The site wears the manager's brand** (organization name in the header) with a
  hero, a search pill (dates, guests, promo code; attribute filters behind a
  "Filters" disclosure), one card per place (photo or tint, a badge — direct-only
  rate, rooms left on a multi-unit, or the first attribute — visible review rating,
  city, who it sleeps, the average nightly price for the dates) and a "why book
  direct" band. When the place is live on an OTA whose per-channel markup (spec 06
  §6.6) makes it dearer there, the card strikes through that price and the property
  page and checkout say "€122 on Airbnb" / "You save €37 vs Airbnb"; no listed
  channel with a markup, no comparison. The property page shows a month of nightly
  prices read from our own ARI (taken or stop-sold nights greyed, a night links to a
  stay starting there), "good to know" from the policy and taxes, and a booking card
  whose price breakdown is the same `quote` the hold uses.
- **White-label theming**: logo, colours, fonts, custom CSS, per property.
- **Localisation**: full i18n, RTL, per-locale currency display with a clear
  statement of the charge currency.

Non-functional:

- **BE-9** LCP < 2.0 s on a mid-range mobile over 4G; the widget's initial JS
  payload under 100 kB gzipped.
- **BE-10** WCAG 2.2 AA on the entire funnel, keyboard-completable end to end.
- **BE-11** No third-party trackers by default. Analytics and pixels are opt-in per
  property with a consent banner, and the engine works fully with consent denied.

## 10.4 Payments

Through the `PaymentProvider` port. The hosted service takes guest payments through **Whop**
(ADR-0014): the guest pays on Whop's hosted checkout and comes back to the confirmation, so no
card data reaches us. **Stripe** remains supported for self-hosted installs, and Channex's
payment application / Stripe tokenisation app is supported for properties already using it.
With no processor configured in production, a payment is declined with "online payment is not
available" (pay-at-property rates still book); the demo's fake provider never runs in production.

- What a guest pays, when, and which card pays it is one agreement: the **payment plan** of the
  listing (§10.4c). A listing that no plan covers falls back to the guarantee of its engine
  settings: card-on-file, part of the price (fixed or %), full prepayment, or pay-at-property. The
  settings form takes amounts in the property currency and percentages in % (deposit, VAT, city
  tax, extras, amount promo codes); the action converts them exactly to minor units and basis
  points, and a value that does not read is refused with the field named, before anything is saved.
- SCA / 3-D Secure where applicable; failures surface as recoverable, with a retry
  that does not lose the booking form.
- **We never see a PAN.** Card fields are provider-hosted elements; our servers
  receive a token ([13](./13-nfr-security-compliance.md)).
- Refunds reach the card they came from by themselves. Cancellation fees are computed from the
  policy, and staff give money back or settle a deposit under step-up auth
  ([08 §8.9](./08-operations-and-turnover.md#89-folios-charges-and-invoices)).
- Multi-currency: display currency vs charge currency always stated explicitly.
- The checkout ("Almost there") is numbered sections — who is staying, payment, and
  the guest ticking that they accept the rate's cancellation policy, written out
  with its free-until date — beside a summary of the stay and the itemised quote with
  what is due now and every later payment with its day. The accept box is required; the pay button
  says the amount, and right above it stands what the card pays later (PAY-3).
- A guest who paid for a room that is gone by then (the hold ran out while their bank thought) gets
  the money back at once and is told so; the booking is never made afterwards.

## 10.4b Payment rules

Payment rules, one instalment each, became payment plans (§10.4c) in December 2026. A workspace that
still has rules reads them as plans, those with the same reach together, and writes them as plans
the first time one is saved. `/financials/payment-rules` and `/booking-engine/payments` redirect.

## 10.4c Payment plans

**Personas:** the owner-operator and `finance` write a plan; the guest reads it as days and amounts.

Splitting a payment is common among the products we read. What their users complain about is the rest
of the story: "You change a reservation amount but the scheduled payment does not automatically
update" ([research](../research/2026-12-competitors-version-a.md), section 3). So one plan says
everything a guest pays, the damage deposit included, with an example stay beside it that runs through
the very code that asks for the money, and the days and amounts of a stay are worked out again
whenever the stay changes.

- **PAY-1 One plan per booking, never two.** A plan has one or more parts (a share, a fixed amount,
  or the rest) due when they book, some days before arrival, on the day they arrive or some days
  after it, and optionally a damage deposit
  ([08 §8.9b](./08-operations-and-turnover.md#89b-damage-deposits)). A plan written for a listing goes
  before one for all of them, one that names a channel before one that does not, then the order they
  stand in (`planFor`). A plan with fixed amounts applies only to stays in its currency. A plan that
  others always come before says so on its row.
- **PAY-2 An agreement, not a rule.** `planPayments` turns the plan into the days and amounts of
  this stay when it is booked: what is already past is due on the day of booking, no part takes more
  than is left, and what the parts leave open is paid on arrival. The booking keeps those terms
  (`payment_schedule`), so a plan that changes later changes nothing for guests who have booked.
  When the stay itself changes (dates, an extra, a discount), `stayMoney` works the same terms
  through again: what was paid counts first, the rest follows the plan. A part due on the day they
  arrive is paid at the door and is never charged or asked for by itself. A stay that is cancelled,
  or that nobody came for ([08 §8.4c](./08-operations-and-turnover.md#84c-a-guest-who-never-came)),
  owes its fee and what was used, at once; collecting that is for a person, and the agreement rests
  as it stands in case the guest comes after all.
- **PAY-3 A card is kept only with a yes.** Where the plan has later parts and the card processor can
  keep a card, the sentence above the pay button names each later day and amount, and that sentence
  is what the guest agrees to (`paymentSentences`). With nothing to pay today the card is only
  checked. We store the processor's reference and the last four digits, never a number.
  The guest can take the card back at any time on their own page, and staff can too.
- **PAY-4 Channels.** Bookings from Booking.com, Vrbo, Expedia and the others follow a plan where the
  guest pays the host (Channex `payment_collect = property`). Where the channel collects, or does not
  say, nobody is asked for money they may have paid already. **Airbnb guests are never asked for
  money**: no plan can be made for Airbnb. Stays a channel hands over on the day it is connected were
  agreed long ago and stay as they are; staff can put a single stay on the plan from its page.
- **PAY-5 It works without a card processor.** The plan still says who owes what and when, Today and
  Financials still show who is late, and the host's own words on how to pay (bank details, say)
  stand where the card field would be.
- **The page** (Financials › Payment plans) shows what the plans did in the last 30 days, the plans
  in the order they apply with a switch each, whether guests are written to by themselves, and the
  words on how to pay. Ready-made plans start the first one. The editor has four boxes (what
  and when, the deposit, for which bookings, the name) and an example stay: the days as a timeline,
  and the sentences the guest will read, both from the code that runs.

`packages/core/src/booking-engine/payment-plans.ts` and `stay-money.ts` hold the rules, covered by
property tests: the parts always add up to the price, whatever was paid, changed or refunded.

## 10.4d Collecting

**Personas:** the guest pays; `finance` and the front office only see what needs a person.

- **COL-1 What falls due is collected by itself.** The hourly job (`payments.collect`) works between
  nine and eight in the evening where the property is. A kept card is charged on its day, after a
  notice three days before and with a receipt. A bank that refuses is tried again after 1, 2, 3, 4
  and 5 days. The guest is asked for another way to pay in the same minute as the first refusal, and
  then like everybody without a card: on the day, three days later and four days after that.
- **COL-2 Then a person takes over, and knows it.** After the third ask nothing is sent any more:
  the reservation, Today and Financials say "your turn". Until then every one of them says what
  happens next and when, from the same function the job uses (`nextSteps`).
- **COL-3 Nobody pays twice and nothing is forgotten.** Every try is written down before the card
  processor is asked (`payment_attempt`), with a key that makes the same question safe to repeat. An
  answer that got lost is looked up by the sweep every minute (`payments.sweep`): a charge that went
  through is recorded, one that never arrived is let go. Refunds and deposits work the same way; one
  that nobody heard of for 20 hours goes to a person, because the processor forgets its keys.
- **COL-4 The guest's own page** (`/guest/pay`) is where every message about money leads: what the
  stay costs, what came in, what is due and when, a card for what is due or for all of it, the
  deposit, the card we keep with a way to take it back, and the host's words on other ways to pay.
  The browser never sends an amount. A check by the bank, the processor's own page and an answer
  that is late all come back to one sentence above the button.
- **COL-5 Messages** are written in the guest's language (eight of them), go out on the channel the
  guest writes on, name the amount and the day, and are not counted against the automation limits of
  [09 §9.4](./09-messaging-and-inbox.md). "Reminders" switches them off for the workspace; a silenced
  listing stays silent. Links to our own page never go to Airbnb guests.
- **COL-6 By hand.** On the reservation: charge the kept card now, ask to pay (message with a link),
  copy a link to pay, record a payment, put the stay on the plan, ask for a deposit
  ([08 §8.9](./08-operations-and-turnover.md#89-folios-charges-and-invoices)).

## 10.5 Direct-only commercial tools

- **Promo codes** — percentage or amount, date and stay constraints, usage caps,
  single-use codes.
- **Direct-only rate plans** — mapped to the direct channel and nowhere else, which
  is the entire point of parity-compliant direct discounting.
- **Upsells and extras** — breakfast, parking, transfers, early/late checkout,
  posted to the folio as charges.
- **Abandonment recovery** — an optional email to a guest who entered contact
  details and did not complete, subject to consent, throttled, and off by default.
- **News.** The box "send me offers" is never ticked beforehand. A yes stands on the guest's page
  with its day and counts for the person, whichever stay it was given with; the latest answer
  counts, and the host can write down a no at any time ([08
  GST-4](./08-operations-and-turnover.md#812-guests)).
- **Best-rate messaging** — an honest comparison against the mapped OTA price for
  the same dates, using our own parity data rather than a scraped guess.

## 10.6 Guest portal

Magic-link authenticated, scoped to one booking, no account required.

- View and download the reservation and invoice.
- **Online pre-check-in**: guest details, ID/passport upload where legally required, arrival time,
  preferences — feeding the front desk board and cutting arrival queues. The hour becomes the
  expected arrival of the reservation, and what the guest asks for stands there beside what they
  wrote when booking; the form opens with what they said before, so nobody is asked twice ([05
  BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)).
- Purchase extras and upgrades.
- **Access code reveal** at the configured time before arrival, plus arrival
  instructions and house manual — the portal is how guests reach an empty flat.
- Message the property (creating a `direct` thread in the unified inbox).
- The money (§10.4d): what is due and when, a payment, the deposit, the card we keep.
- Self-service cancellation or date change **only where the policy allows it**, with the fee and
  what comes back shown before confirming. A stay that a channel sold is cancelled on that channel,
  and the page says so by name: cancelled only here, the guest would lose a room the channel still
  thinks they have.
- Post-stay: invoice, review link.

Security: single-use, short-lived, rate-limited links; no enumeration of other
bookings; every portal action audited as an `actor_type = guest` entry.

**The check-in board** (Reservations › Check-in, design canvas November 2026; persona
`reservations_agent`) is the staff side of pre-check-in: tiles for arrivals in the next seven days,
forms done (with how many are missing), reminders a before-arrival automation will still send, and
registrations to file (shown as "—" until a filing integration exists: SEF, Alloggiati and the like
are not connected). The table lists everyone arriving within seven days or in house: when they come
and what they ask for, the form state (done, missing n guests, not started; a saved form with no
names counts the booker), guests listed of guests expected, whether an ID is on file (the portal has
no upload yet, so this reads "—"), the balance in words and the door code (code ready from its
validity start, sent once delivered, not issued). Rows that still need the form are amber. **Send
reminders · n** writes one staff message per unfinished arrival on the booking's thread, in the
guest's language, with a fresh portal link (`message:send`). **Export registrations** downloads the
named guests as CSV (`booking:read_pii`, audited). "What guests fill in" lists what the portal
actually asks; "Rules" states how the code release and reminders work today rather than offering
settings that do nothing. Hotel-kind portfolios reach the front desk from here.

Layout: the manager's brand and the booking reference in the header; a dark card
that greets the guest by first name and counts down to arrival, with the times, a
"Message <host>" jump to the thread, directions (a plain link to OpenStreetMap, no
embedded map, BE-11), an `.ics` download and the door-code panel; then pre-check-in,
the published guide sections, the house manual and check-out as tiles; then the bill
(the price as it was booked, what was added since, what is paid and what is still to come with its
day, extras, cancel with its fee) beside the messages. When something is due or a deposit can be
left, a tile above everything says so and leads to the payment page. One column on a phone.

## 10.6b Guest guide

**Persona:** the `property_manager` writes it; the guest reads it.

The guide is the nine questions every guest asks, answered once per property instead of
once per guest, in the order a stay meets them: how to get in, where to park, the Wi-Fi,
the house rules, how the appliances work, how the heating and hot water work, what is worth
going to, how to check out, who to call. The sections read "Arrival & access", "Parking",
"Wi-Fi", "House rules", "Appliances", "Heating & hot water", "Neighbourhood", "Check-out"
and "Emergencies" (`heating` was added in November 2026; a guide written before it gains it
empty). It is the cheapest thing a
PMS can do about repetitive guest messages, and it needs no AI: the guide *is* the answer
([research](../research/2026-09-competitors.md), gap 4).

- **One guide per property and per locale.** A guest reads it in their own language, and a
  locale that is not written falls back exactly as a message template's variant does
  ([09 §9.3](./09-messaging-and-inbox.md)): the guest's language, then the org default, then
  whatever exists.
- **Sections are the product's, not the tenant's.** The set is fixed and ordered, each
  carrying the question it answers, so writing a guide is answering nine prompts rather
  than facing an empty editor. `wifi` and `emergency` also hold structured fields
  (network, password, phone); the rest are prose. A manager may retitle any section.
- **GUIDE-1 — publishing is a deliberate act.** A guide reaches no guest, through the portal
  or a template, until the manager publishes it. Saving never publishes; a draft in the
  guest's language never shadows a published guide in another.
- **GUIDE-2 — the Wi-Fi follows the door code.** A section marked sensitive (the Wi-Fi by
  default) appears only once the access window is open — the window that reveals the code
  (§10.6). A stay with no access credential uses the stay's own window instead, opening
  `access_reveal_hours` before arrival and closing at departure, so the guest is never
  left without the network.
- **GUIDE-3 — a guest who does not come reads nothing about getting in.** Once a stay is cancelled,
  or marked as one nobody came for ([08
  §8.4c](./08-operations-and-turnover.md#84c-a-guest-who-never-came)), the page shows no guide, no
  house manual and no door code, whatever the hour: by then the key safe and the Wi-Fi they describe
  belong to the next guests. The page says instead what happened, what is still open and how to
  write to the host. If they come after all, everything is back.
- **The guide is template variables.** Every section is readable from any message template
  as `{{guide.<section>}}`, and every field as `{{guide.<section>_<field>}}`, so the
  pre-arrival message answers the question before it is asked. Unwritten sections are
  reported as missing by the interpolator, never sent as a blank line
  ([09 §9.3](./09-messaging-and-inbox.md)).
- **Completeness is a list, not a score.** The editor leads with the questions the guide
  does *not* answer, because those are the ones the inbox will still get by hand.
- **One section at a time.** The editor lists the sections with Written or Empty and a
  progress bar, opens one section (the first empty one by default) and saves it alone
  (`withSection`), so editing the Wi-Fi never rewrites the house rules. Beside it, a guest
  preview of that section and the publish control. A guide has no separate draft copy:
  once published, a saved section is live for guests at once, and the publish card says so.
  The variable chips show the single-brace form `{guide.<section>}`, which the interpolator
  accepts as well as `{{…}}` ([09 §9.3](./09-messaging-and-inbox.md)).
- **The reply assistant** maps heating and hot-water questions to the `heating` section; a
  heater that "is not working" still also raises `emergency`.

Acceptance: a manager fills the guide in under ten minutes; a guest arriving at an empty
flat finds the code, the Wi-Fi and the bins without messaging anyone; the pre-arrival
template carries the same words as the portal.

## 10.7 Roadmap beyond v1

Metasearch and Google Hotel Ads free booking links (via the Channex adapters where
available), corporate/negotiated-rate portals with company logins, gift vouchers,
and a multi-property loyalty/member rate scheme.

## 10.8 Acceptance criteria

- A guest can book a room on a phone in under 90 seconds, keyboard-only if needed.
- A direct booking decrements OTA availability within seconds, through the same
  path as an OTA booking.
- A restriction set in the calendar is immediately respected by the engine.
- The property pays 0% commission, and the channel-mix report shows the saving in
  money.

## 10.9 Implementation notes (M7)

What v0.6 ships, where it lives, and where it deliberately stops short of the text above.

- **Direct channel.** `enableDirectChannel` creates a `channel_connection` with
  `adapter_code = "direct"` (state `active`) and links it from `booking_engine_settings`.
  Rate plans marked `direct_only` are excluded from OTA mappings by the search query, so
  "mapped to the direct channel and nowhere else" is a column, not a convention (§10.5).
- **Search** is `searchOffers()` in `packages/core/src/booking-engine/search.ts`: local ARI only,
  occupancy pricing from `rates[party]` (BE-4), every restriction through the same
  `checkSellable` the staff path uses (BE-2). A fast-check property proves no offer ever
  violates a restriction or a held/booked night.
- **Holds (BE-5).** `booking_hold` rows count against availability: `recomputeAvailability`
  subtracts live holds next to bookings and blocks, so the decrement reaches every OTA through
  the ordinary push. Expiry is 15 minutes, swept every minute by `holds.expire`.
- **Confirm (BE-6)** runs in three phases so no card call happens inside a tenant transaction:
  claim the hold under the confirm button's idempotency key, talk to the `PaymentProvider`,
  then apply the booking on the one revision path (`applyDirectRevision`, shared with staff
  bookings). A second confirm with the same key returns the same booking; a decline keeps the
  hold and hands the guest a new attempt key. Everything the guest typed (names, email, phone,
  requests, the marketing opt-in) comes back filled in, and the reason shows next to the confirm
  button in the guest's language (an engine code never reaches the screen; an unknown one reads
  "We couldn't complete your booking and you haven't been charged"). A guest the host does not want
  back, recognised by their address or number and not by a name alone, is not taken: before anything
  is charged the nights are free again, and the page asks them to contact the host directly, without
  a reason ([08 GST-5](./08-operations-and-turnover.md#812-guests)).
- **Payments (§10.4).** `StripePaymentProvider` speaks the PaymentIntents REST API over the
  `HttpTransport` port and is unit-tested with a fake transport; `FakePaymentProvider` drives
  tests and the demo (`tok_decline`, `tok_3ds`). The checkout marks a `data-payment-mount`
  element; when `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is set, `CardField` mounts Stripe's hosted
  Card Element there, loading `js.stripe.com` only on that page, and exchanges it for a `pm_…`
  on submit, so no card data reaches our DOM or our servers. Without the key the field takes a
  token, which is what the fake provider expects, and nothing from a payment provider loads
  (BE-11). A challenge comes back as the intent's client secret: `CardChallenge` runs
  `handleNextAction` in place and submits again, and `confirmIntent` reads the intent before
  confirming so an intent the browser already carried through is not confirmed twice.
  `WhopPaymentProvider` (ADR-0014) is a redirect checkout (`checkout = "redirect"`): the
  confirm creates a one-time Whop checkout for exactly the amount due, with its own price, and
  answers `requires_action` with the checkout URL; the page goes there, and Whop sends the
  guest back to `…/checkout/<hold>?paid=1`, which confirms again by itself. `confirmIntent`
  finds the checkout's payments by its price; a paid one answers with the Whop payment id,
  which is the folio payment's reference and what refunds use. A guest who paid and never came
  back still gets the booking: the hold sweep reads the payment of an expired hold before
  giving the room back, converts a paid one at the price it quoted, and keeps one still being
  paid for 30 minutes past its expiry.
  Stripe keeps a card with the payment itself (`setup_future_usage`) or, with nothing to pay today,
  through a SetupIntent, and holds an amount with `capture_method = manual`; Whop can do neither
  here yet, so its guests get a link for the later parts and deposits are charged and refunded.
  *Deferred:* multi-room bookings in one transaction (BE-3, one room type per hold today).
- **Confirmation (BE-7).** Mail template `booking_confirmation` in the guest's locale with an
  `.ics` (`icsFor`) and the portal link. **Audit (BE-8):** hold, confirm, portal messages and
  cancellations are `actor_type = guest` audit entries on the org chain.
- **Storefront and embed (§10.3).** `/book` is the portfolio page (dates, guests, attribute
  filters, a dependency-free SVG map from stored coordinates), `/book/<property>` the property
  page with deep links, `/widget.js` (under 1 kB) the embed: an iframe plus `postMessage`
  resizing; `/book/*` sends `frame-ancestors *`, everything else `SAMEORIGIN`. Theming is a
  per-property colour in v0.6; fonts and custom CSS are deferred. BE-9 is checked in e2e as a
  navigation-timing budget on the storefront; BE-10 by a keyboard-only run of the funnel (an
  axe audit is on the M8 list, the tool is not vendored yet).
- **Direct-only tools (§10.5).** Promo codes (`promo_code`, percent or amount, validity, caps,
  single use), extras posted to the folio at confirm and from the portal, abandonment mails
  (`holds.abandoned`, hourly, consent and per-property opt-in required, one mail per checkout,
  `recovery_mailed_at`). Best-rate messaging against OTA parity is deferred.
- **Guest portal (§10.6).** `guest_session` tokens from the confirmation mail, cookie `pms_guest`,
  the `withGuestSession` action wrapper (recognised by the handler build check). Pre-check-in
  feeds `pre_checkin`; the door code is revealed `access_reveal_hours` before `valid_from`;
  messages land as inbound entries on the booking's `direct` thread; cancellation follows the
  property policy with the fee shown first and the card refunded through the provider.
  *Deferred:* ID upload, invoice download, the review link.
- **Guest guide (§10.6b).** `packages/core/src/guides` holds the section list, the
  completeness measure, the variable projection and the two guest-facing readers —
  `guestGuide` for the portal and `guestGuideVariables` for templates, both applying
  GUIDE-1 before the locale choice. Stored in `property_guide` keyed by
  `(property_id, locale)`, sections as written JSON because the set is ours and a guide is
  always read and written whole. The editor is `/properties/<id>/guide`
  (`property:publish_content`); the portal renders it under the access card; the variables
  reach every automated message through `templateContext`. *Deferred:* photos and map pins
  per section, a printable version, and AI-drafted first versions from the property's
  content.

