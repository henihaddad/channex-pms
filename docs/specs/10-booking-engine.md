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

- **BE-1** Availability and price shown must be the price charged, from the first card of the
  results to the receipt: the total with fees and taxes, never a nightly price that grows. The
  lines are itemised before payment, never revealed at the last step.
- **BE-2** Restrictions are honoured in search: min/max stay, CTA/CTD, stop-sell,
  and the booking rules ([06 §6.4](./06-inventory-and-rates.md)).
- **BE-3** Multi-room and multi-room-type bookings in one transaction.
- **BE-4** Occupancy-aware pricing including children's ages, matching the rate
  plan configuration.
- **BE-5** A **hold** (default 15 min) reserves inventory during checkout and
  releases automatically on abandonment. Holds count against availability so we
  cannot double-sell the last room during a slow card entry.
  Nobody's card is charged before the room is known to be there: a guest whose time ran
  out gets it back while nobody else has it, and keeps it at least ten minutes to pay.
  While nobody knows what became of a payment the room is kept for 40 minutes from its start.
- **BE-6** Idempotent submission — one checkout is one payment and one booking, however often
  the button is pressed, the page is opened again, or an answer is lost on the way (PAY-10).
  A guest the host does not want back, recognised by their address or number and not by a name alone,
  is not taken: nothing is charged, the nights are free again within a minute, and the page asks them
  to contact the host directly, without a reason
  ([08 GST-5](./08-operations-and-turnover.md#812-guests)).
- **BE-7** Confirmation email in the guest's language with a portal magic link and
  an `.ics` attachment.
- **BE-8** Full audit trail from search to confirmation for dispute resolution.

## 10.2b What a direct stay costs

**Personas:** the guest who wants the whole price before booking, and the owner-operator who is
tired of adding the cleaning fee by hand.

One function in `packages/core` prices every direct stay (`priceStay`): the nights, one discount,
the property's fees, the extras and the taxes. The booking site, the staff form, a change of dates,
the answers in the inbox, `quote_stay` and the calendar's example all call it, so a guest is never
quoted one figure and charged another.

- **BE-12 Fees.** A property has up to twelve: cleaning, linen, pets, extra guests above a number
  the price covers, and any others by name. Each is charged per stay, night, guest or guest and
  night, as its kind allows, and can be kept to stays from or up to a number of nights (a smaller
  cleaning fee for one or two). A stored fee that does not read is dropped, never guessed at.
- **BE-13 One discount.** A stay earns the largest discount that applies: seven nights, 28 nights,
  booked early, or booked late. They never add up, and a promo code counts instead of them when it
  is worth more, so an owner who offers 10 % for a week and 15 % for booking early never finds a
  guest paying 25 % less. A code worth no more than the stay's own discount says so. The discount
  comes off the nights, which are stored with it already off.
- **Taxes.** VAT on nights, fees and extras, on top or already inside the prices; city tax per adult
  and night, up to a number of nights, which a booking can be exempt from.
- **BE-14 Sold on its own terms.** A booking keeps the fees, taxes, discount, payment plan and
  cancellation policy it was sold with (`booking_terms`), so a price change next month never reprices
  a stay that is sold, and a stricter policy never reaches a guest who accepted a milder one. Its
  charges are lines on its folio from the first day and follow the stay (BILL-1,
  [08 §8.9](./08-operations-and-turnover.md#89-folios-charges-and-invoices)). A channel booking has
  no such terms: what the channel charged is what the channel says.

**One page for all of it.** Calendar › Fees & discounts lists every place with what it charges in
words and what an example stay comes to. A panel per place edits fees, discounts and taxes beside a
worked example that follows what is typed; "Use for other places" copies the parts that are ticked;
every save can be undone, and a panel closed by accident keeps what was typed. Fees and discounts
need `yield_rule:update`, taxes `tax:manage`.

**The same on Airbnb.** A switch per place keeps the listing's cleaning, short-stay cleaning, linen,
pet and extra-guest fees and its weekly, monthly, early and last-minute discounts the same as ours.
What Airbnb cannot charge the way we do is named with the reason before saving (a fee with a name of
its own, cents, only some lengths of stay, a second fee of one kind), never bent into something
close. Changes go out with every save, are read back and compared, and the page says "the same",
"being sent" or why Airbnb refused. An imported listing brings its fees and discounts along. Taxes
stay as they are on Airbnb, where the host attests to them, and the other channels keep the fees set
there: their prices are matched with a markup ([06 §6.6](./06-inventory-and-rates.md)).

## 10.3 Distribution and embedding

- **Hosted page** at a per-property path or custom domain, server-rendered for SEO.
- **Embeddable widget** — one `<script>` tag plus a target element; renders in an
  iframe with `postMessage` resizing so it never breaks a hotel's WordPress theme.
- **Deep links** honouring dates, promo code, room type and language, so campaigns
  can land directly on results.
- **Portfolio storefront is the default**: multi-listing search by dates, guests,
  town and amenities — an STR manager sells a portfolio, not a property.
  Single-property pages exist per listing beneath it. The address names the manager, by the short
  name they chose (`/book?org=<name>`) or by the id. **An address without a manager shows nobody's
  places**: it answers "not found", except where somebody runs OTAbridge for themselves and has the
  only booking site on it (`storefrontOrg`).
- **The site wears the manager's brand**: the organization's name and initial in the
  header, and the colour chosen for it on every button, link and selected night, in the
  letters (09 §9.5a) and in the embed. Text on that colour turns black or white by contrast,
  and a colour too light for words is darkened for them, so no choice makes the site unreadable.
- **The list**: a search pill (dates, guests), with amenities behind "Filters" and the promo
  code behind "I have a promo code", since a box for a code tells everybody else they are paying
  too much. Filters work without dates. A row of towns with how many places each has. One card
  per place: photo, one badge (direct-only rate, rooms left on a multi-unit, or what draws people
  to this place and not to its neighbours: a pool, the beach, a garden), rating, town, who it
  sleeps, the whole price for the dates.
- **Claims are earned.** The headline says that the price here is better only while a channel has
  confirmed a dearer one for a place on the page (06 §6.6); the card and the place then say by how
  much ("€12.25 less than on Airbnb"), and checkout "You save €37 vs Airbnb". No confirmed markup,
  no comparison.
- **The place**: every photo in a gallery (keyboard, swipe, and a viewer that fills the
  screen), amenities in the guest's language (03 §3.2a), a month of nightly prices read from our own ARI
  (nights that cannot be booked are struck through, a night links to a stay starting there), "good to know" from
  the policy, fees and taxes, and a booking card whose price breakdown is the same `quote` the
  hold uses. On a phone the price and the way to book stay in reach at the bottom edge until the
  booking card is on screen. The exact spot is never shown before a booking.
- **BE-15 Taken dates are not a dead end.** When a place is not free on the dates asked for, it
  offers the nearest stays that are, each with its whole price and one press away: a little longer
  when only the minimum stay is in the way, the part of the dates that is free, and the same number
  of nights earlier and later, up to three weeks off. When no place at all is free the list does
  the same for each of them, nearest first, and says so in its heading.
- **BE-16 Any address opens.** Dates come from links people kept, shortened and typed. What cannot
  be read is left out; one date, a departure before the arrival and a day that is over say so in a
  sentence beside the form. A day that is over where the place is can be neither searched nor held.
- **BE-17 Too late, too far ahead and too many are said.** When the host's booking rules
  ([06 §6.4](./06-inventory-and-rates.md)) are what refuses the dates, the page says so ("It is too
  late to book an arrival on Mon 28 Dec", "These dates open for booking on 3 Feb 2027") instead of
  letting the guest think the place is taken, and offers the nearest stays as in BE-15. The date boxes
  offer only days that can be booked, "good to know" names the notice and the window, and the
  bottom bar on a phone says that the dates are not free instead of showing a price for them.
  Adults and children are picked one by one, as many as the place sleeps and also without
  JavaScript; a link that asks for more of them is told how many fit.
- **BE-18 Cancelled where it was booked, on the terms that were accepted.** The host chooses what
  cancelling costs in the settings of a place's booking site: free until so many days before arrival
  and then a share of the stay, the first night, or everything. The page of the place and the checkout
  say it with the date, the guest ticks it, and it is written down with the hold, so neither a change
  while they pay nor one next month moves it. On their page they cancel until the day of arrival and
  see the fee and what goes back before they press; when either has changed since the page was opened,
  the new figures are shown and nothing is cancelled until they press again. A guest who came through
  a channel is told to cancel there, with the channel's name: only the channel can take the booking
  back and return their money. The guest and the host pressing at the same moment cancel once.
- **White-label theming**: name and colour per property. Logo upload, fonts and custom CSS are not
  built.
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
With no processor configured in production no card is asked for: the stay is booked, and the guest
reads how to pay in the host's own words (PAY-5). The demo's fake provider never runs in production.

- Policy-driven guarantee: card-on-file, deposit (fixed or %), full prepayment, or
  pay-at-property, for a listing that no payment plan covers (§10.4c); where one does, the settings of
  the booking site say it in words and link to it. The settings form takes amounts in the property currency and
  percentages in % (deposit, extras, amount promo codes); the action converts
  them exactly to minor units and basis points, and a value that does not read is refused
  with the field named, before anything is saved. Fees, discounts and taxes are set on their own
  page (§10.2b); the booking site's settings show what they come to and link there.
- SCA / 3-D Secure where applicable; failures surface as recoverable, with a retry
  that does not lose the booking form. While their bank asks, the guest can go back and take
  another card. A refusal is told in words they can act on (not enough money, expired, wrong
  details, the bank could not confirm that it was them, nobody answered), never in the processor's
  code; whoever holds a card that was reported lost or stolen reads only that the bank refused it.
- **We never see a PAN.** Card fields are provider-hosted elements; our servers
  receive a token ([13](./13-nfr-security-compliance.md)).
- Refunds and cancellation fees are computed from the policy the guest accepted (BE-18) and executed
  under step-up auth; the money goes back to the card it came from (PAY-9).
- Multi-currency: display currency vs charge currency always stated explicitly.
- The checkout ("Almost there") is numbered sections — who is staying, payment, and
  the guest ticking that they accept the rate's cancellation policy, written out
  with its free-until date — beside a summary of the stay and the itemised quote with
  what is due now. Whoever books after that date reads what cancelling costs them from the first
  minute, never a date that has passed. The accept box is required; the pay button says the amount.

## 10.4b Money that follows the booking

What a guest who has booked still pays, and how it is taken. When and how much is the business of the
payment plan (§10.4c).

- **PAY-6 The plan follows the booking.** The amounts still to come (`payment_schedule`) are worked
  out again whenever the stay or its money changes: new dates, an extra, a charge written by hand,
  cash taken at the desk, a refund, a no-show. They are the rules read on what the stay costs now,
  less what was received or asked for in the meantime. A cheaper stay asks for less, a dearer one for
  more, and a guest who paid cash is not charged the same money again a week later. What a settled
  instalment lacks on the new price is asked for with the next one, not as eight euros today. Money
  that somebody writes down by hand is for what was to come first, by its day; exactly the amount
  they had asked for (PAY-7) settles that one. A request it covers in part asks for the rest.
- **PAY-7 A page to pay on.** Every open amount has an address of its own (`/pay/<token>`, the same
  each time it is asked for): what for, how much, what is still to come, and the card form or the
  hosted checkout. The token is stored hashed and sealed. The guest gets it when an amount falls due
  (PAY-12), the host can copy it, and the guest page opens it. The host can ask for an amount by hand
  at any time, with a note; what the rules still expect is asked for less it. An amount that is no
  longer owed says so on its page instead of taking money.
- **PAY-8 A card kept for the rest.** When something is due later, or the property only wants a card
  as a guarantee, the checkout says so and keeps the guest's card at the processor (a Stripe
  customer; only the reference is stored, sealed). It is charged on the day. Three days before, the
  guest reads which card, how much and when, with a way to pay differently; once more when the day or
  the amount has changed since; and not at all when they booked in those days and have just read it.
  A refused card is tried again one, two, three, four and five days after the refusal before, six
  tries in about two weeks, unless the reason says that it will never work: it has expired, its
  details are wrong, the bank wants to hear it from the guest. The guest is told at the first
  refusal, with the link to pay another way. Where the processor cannot keep cards (Whop) the guest
  gets the link.
- **PAY-9 Money back.** A refund is an entry of its own beside the payment it returns, never a change
  to it, so a part can go back today and the rest next week. Money that came by card goes back to
  that card through the processor; money that came another way is given back by hand and written down.
  Which payments an amount goes back from and what it does to the price is
  [08 BILL-4 and BILL-5](./08-operations-and-turnover.md#89-folios-charges-and-invoices).
  - *It is written down first* (`refunding`), then the processor is asked, outside any transaction, then
    what became of it is written down. The key of the request is made of the refund and the moment it was
    asked for: asked twice in the same moment it is one refund, and after a refusal, which a processor
    remembers under its key, it is a new request. From the moment it is decided it counts as gone, so
    nobody gives the same money back again.
  - *Nobody answers.* The reservation says "On its way back", and `payments.sweep` asks again with the
    same key. After twenty hours the processor has forgotten the key, and asking again could send the
    money twice: from then on it goes on only when somebody has looked in the processor's own office and
    says what they saw, "It has gone back" or "It has not gone back". The same holds when the processor
    says that it went back before.
  - *The processor refuses.* It counts for nothing any more: the guest has the money to come again, and
    every balance says so. Where there was not enough money in the host's account at the processor, or
    the reason is one that can pass, it is asked for again once a day for seven days. A closed card, or
    a payment the guest disputes at their bank, is not asked for again. The reservation and the
    Financials page say why in words, with "I have given it back myself" and, while it can help, "Try
    again now". When a part of the stay is still to be paid the next payment is that much smaller, and
    nothing is left to do.
  - *It comes back later.* A bank can send a refund back for weeks. `refunds.returned` reads once a day
    which ones did not arrive, and each is where it was before it went. Whop has no list of them.
  - The team is told by a notice (`refund_refused`, [09 §9.11](./09-messaging-and-inbox.md#911-notifications))
    and by an alert ([11 §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)), which ends
    when it is settled. Damage deposits and payments that came too late (PAY-10) follow the same rules.

## 10.4c Payment plans

**Personas:** the owner-operator and `finance` write a plan; the guest reads it as days and amounts.

Splitting a payment is common among the products we read. What their users complain about is the rest
of the story: the stay changes, and the payments that were planned for it do not. So one plan says
what a guest pays and when, with an example stay beside it that runs through the very code that asks
for the money, and what is still to come is worked out again whenever the stay changes (PAY-6).

- **PAY-1 One plan per booking, never two.** A plan has one to six payments (a share, a fixed amount
  or the rest), each due when they book, some days before arrival, on the day they arrive or some
  days after it. A plan written for a listing goes before one for all of them, one that names a
  channel before one that does not, then the order they stand in (`planFor`). A plan with fixed
  amounts applies only to stays in its currency. A plan that others always come before says so on its
  row. Where no plan covers a stay on the booking site, the guarantee of the listing does (§10.4).
- **PAY-2 An agreement, not a rule.** `planPayments` turns the plan into the days and amounts of this
  stay when it is booked: what is already past is due on the day of booking, no payment takes more
  than is left, and what they leave open is paid on arrival. The booking keeps those terms (BE-14), so
  a plan that changes later changes nothing for guests who have booked. A plan can ask for a damage
  deposit as well, or for nothing else: an amount, from how many days before arrival, and how many days
  after departure it goes back ([08 §8.9b](./08-operations-and-turnover.md#89b-damage-deposits)). It is
  no payment and in no sum. A payment due on the day they
  arrive is paid at the door: it is never charged or asked for by itself.
- **PAY-3 A card is kept only with a yes.** Where the plan has later payments and the processor can
  keep a card, the sentence above the pay button names each later day and amount, and that sentence is
  what the guest agrees to (`paymentSentences`). A plan that keeps the card without later payments
  keeps it as a guarantee, and says so. When the kept card will be used for a damage deposit, the
  sentence says that too: the day, the amount, and whether it is blocked or taken.
- **PAY-4 Channels.** Bookings from Booking.com, Vrbo, Expedia and the others follow a plan where the
  guest pays the host (Channex `payment_collect = property`). What the plan says on the day their
  booking comes in is written down as their terms (PAY-2), and they are asked where their channel lets a
  host write to them (PAY-12).
  - *The channel takes the price itself*, or sends a virtual card for it: nobody is asked for money they
    have paid already. Only a plan that names the channel asks these guests, and only for its damage
    deposit.
  - *The channel does not say who takes the price*: the days and amounts stand on the reservation, and
    nobody is written to until somebody here switches it on.
  - *The booking came along* with a place or a channel that was connected afterwards: nothing is agreed
    with this guest, whom nobody told about a plan. The reservation says so, and the switch agrees it
    from that day.
  - **Airbnb guests are never asked for money**: no plan can be made for Airbnb, and nobody can ask for
    an amount or a deposit by hand either.
- **PAY-5 It works without a card processor.** The plan says who owes what and when, and the host's own
  words on how to pay (bank details, say) stand where the card field would be: at the checkout, on the
  confirmation, on the guest's page, on the page a payment link opens and in the letters about a
  payment. A confirmation with those words counts as the first time a guest is asked for what is due
  that day. Without such words nobody is written to, and the plans page says so. Where cards are taken
  they stand under the card form, as other ways to pay. Changing them asks for the password, because
  whoever changes them says where guests send their money; saving a plan moves nothing and does not.

The page (Financials › Payment plans; `/financials/payment-rules` and `/booking-engine/payments`
redirect there) shows what was paid online, is late, is held as deposits and went back in 30 days, the plans in the
order they apply with a switch each, whether guests are written to by themselves, the words on how to
pay, and what happens by itself. Whoever has Booking.com connected reads there how to let our address
through, because it keeps back links it does not know (PAY-12). Ready-made plans start the first one. The
editor has four boxes (what and when, the damage deposit, for which bookings, the name) and an example
stay: the days as a timeline, the deposit among them, and the sentences the guest will read, both from
the code that runs. A deposit has to be written into the listing on every connected channel too, and
the editor names them: Expedia and Vrbo let a host ask only for what a guest could read before booking.

`packages/core/src/booking-engine/payment-plans.ts` and `payment-rules.ts` hold the rules, covered by
property tests: what is due adds up to the price, whatever the stay, the plan and the day of booking.

## 10.4d Collecting

**Personas:** the guest pays; `finance` and the front office only see what needs a person.

The `payments.collect` job runs every quarter of an hour. It asks for damage deposits
([08 DEP-3](./08-operations-and-turnover.md#89b-damage-deposits)), charges kept cards on their day (PAY-8),
and writes to guests (PAY-12) with a link to pay or, where no card can be charged, with the host's
words (PAY-5): on the day, three days later and four days after that, three times at most. All of it
happens between nine and eight in the evening where the stay is, so that nobody hears from their bank
at night, and never while the guest is paying. What was tried or sent by hand before the day does not
count. "Write to guests by itself" switches the messages off for the account, the ones about a card
included; cards are charged all the same, and the host can still ask with a button or copy the link. A
switch on the reservation does the same for one guest.

- **PAY-11 Whose turn it is.** One function says what happens next with an open amount (`nextSteps` in
  core): the day the card is charged or tried again, the day the guest is asked or hears of the charge,
  or that it is the host's turn, because nothing that still happens by itself is likely to bring the
  money. The job does what it says; the reservation, the Financials page
  ([11 FIN-8](./11-dashboards-and-analytics.md#115b-the-financials-page)) and Today say it in the same
  words, so that none of them promises what another does not do. "Your turn" always comes with its
  reason: the guest was asked three times and nothing came; they booked on Airbnb; the channel sent a
  virtual card that pays for it, or does not say who takes the price; the host has not said how to pay
  them; there is no address; the messages are off, for the account, at this place or for this guest; our
  message did not reach them; it is open for more than six weeks, when nobody expects a letter any more;
  it is paid at the door; they left without paying; or it is what a cancelled stay cost.
- **PAY-12 Asked where they are.** Whoever booked on Booking.com or Expedia reads everything about
  their payments in the conversation they have with the host there; whoever booked here, or on a channel
  that passes on no messages (Vrbo, Agoda and the others), in a letter. The reservation says which of
  the two, beside the switch and beside every button that writes.
  - *A message is the letter without its frame*: the same sentences, in the guest's language, signed
    with the host's name. It carries a link only where there is something to do, because Booking.com
    keeps back addresses it does not know. It stands in the inbox as an automatic message and does not
    count as an answer to what the guest asked.
  - *Nothing goes out by itself* in the first quarter of an hour after a channel's booking, which
    belongs to the channel's own confirmation; where it is not clear that the guest has to pay (PAY-4);
    and at a place that sends nothing by itself ([09 AUTO-6](./09-messaging-and-inbox.md#95-automatic-messages)).
    What somebody here sends with a button goes out all the same.
  - *A message that does not get through* does not count: the amount says that it is our turn, until it
    is sent again from the inbox.
- **PAY-13 "Ask them to pay".** Whoever names the guest and no amount, as an assistant does
  ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)), asks for all that is due;
  while nothing is, for the next payment; and where none is planned, for all that is open. It is one
  letter with one page to pay on: two payments and the tax at the door become one amount, which takes
  their place and goes on counting how often the guest was asked. A guest is not asked twice on one day
  this way, nor while they are paying. Where they can't be asked at all, the answer says why: Airbnb,
  a virtual card that pays the price, no address, no way to pay, or a stay that was cancelled.

- **PAY-10 Nobody pays twice, and no payment gets lost.** Before the processor is asked, the try is
  written down (`payment_attempt`): what it is for, how much, who began it. At most one is open for a
  checkout or an amount. Whoever presses twice, opens a second tab or comes back later goes on with
  that one. A new one begins only after it was refused, or let go of so that nobody can pay it any
  more.
  - *When no answer comes*, nobody knows whether the card was charged. The page says so, asks the
    guest not to pay again, looks again by itself, and tells them that they may close it: whoever has
    paid hears so by mail. The reservation says that a payment is under way, and neither the job nor
    the team can charge the card in the meantime.
  - *When nobody comes back*, `payments.sweep` finds out: it looks every minute at first, every ten
    minutes after a quarter of an hour, and once an hour after three. A guest who closed the page
    while their bank was asking gets their booking, and an amount its receipt, as if the answer had
    come at once. What nobody finished within two days (seven on a page of the processor's own) is
    let go of.
  - *When the room has gone*, because somebody else booked it while the payment was on its way, or
    when the same checkout was paid a second time on a page left open, the money goes back by itself.
    The guest reads so on the page and in a letter (`payment_returned`), and the team is told. What
    the processor refuses, or never answers, is seen to like any other money back (PAY-9): asked for
    again once a day for a week, with an alert and two buttons on the Financials page.

## 10.5 Direct-only commercial tools

- **Promo codes** — percentage or amount, date and stay constraints, usage caps,
  single-use codes. A code counts instead of the discount a stay earns by itself, never on top
  (BE-13). Its first and its last day are days at the property.
- **Stay discounts** — a week, a month, booked early, booked late (§10.2b).
- **Direct-only rate plans** — mapped to the direct channel and nowhere else, which
  is the entire point of parity-compliant direct discounting.
- **Upsells and extras** — breakfast, parking, transfers, early/late checkout,
  posted to the folio as charges.
- **Abandonment recovery** — an optional email to a guest who entered contact
  details and did not complete, subject to consent, throttled, and off by default. It says for how
  long and what the stay costs, and its button brings them back to the same dates.
- **News.** The box "send me offers" is never ticked beforehand. A yes stands on the guest's page with
  its day and counts for the person, whichever stay it was given with; the latest answer counts, and
  the host can write down a no at any time ([08 GST-4](./08-operations-and-turnover.md#812-guests)).
- **Best-rate messaging** — an honest comparison against the mapped OTA price for
  the same dates, using our own parity data rather than a scraped guess.

## 10.6 Guest portal

Magic-link authenticated, scoped to one booking, no account required. The link is in every letter
the guest gets (09 §9.5a).

- View and download the reservation and invoice.
- **How to reach the host and the place**: a button that calls, when a number is set; directions to
  the exact spot, when one is set (§10.9), else to the address. The spot is one field that takes two
  numbers or a link copied from Google Maps or OpenStreetMap.
- **A calendar file that follows the booking**: the same event is updated when the dates change and
  taken away when the stay is cancelled, instead of a second one beside it.
- **The bill**: everything the stay costs line by line, what was paid, what is due when, whether the
  kept card will be charged, and "Pay now" for each open amount (PAY-7). A guest who booked through a
  channel that took the money sees only what was added here.
- **Online pre-check-in**: guest details, ID/passport upload where legally
  required, arrival time, preferences — feeding the front desk board and cutting
  arrival queues. The hour becomes the expected arrival of the reservation, and what the guest asks
  for stands there beside what they wrote when booking; the form opens with what they said before, so
  nobody is asked twice ([05
  BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)).
- Purchase extras and upgrades.
- **Getting in** ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)): from the
  configured time before arrival the code of every door the guest passes with what it opens, or that
  somebody lets them in, and the host's words about it; plus arrival instructions and house manual —
  the portal is how guests reach an empty flat. Before that it says from when, on the clock of the
  place. A code no door knows yet is not shown: the page says that it is not ready. After the stay
  there is nothing there any more.
- **In the reader's language**: the page, the guide and the words about getting in follow the
  languages the reader's own device asks for, the first of them that was written, also ones the
  product itself does not speak; then the language of the booking. A letter goes to the guest who
  booked and is in theirs.
- The check-in form is there until the day of arrival, and for somebody who has arrived only while
  the names are missing.
- Message the property (creating a `direct` thread in the unified inbox). A photo sent on the channel
  is named there and not shown, and a reply is there once it has left (09 §9.2).
- Self-service cancellation of a stay that was booked here, until the day of arrival, with the fee and
  what goes back shown before confirming; the money goes back to the card (PAY-9). A guest who came
  through a channel is told to cancel there (BE-18). A change of dates is asked for in a message,
  and the host answers with a price (RES-8).
- Post-stay: invoice, review link.

Security: single-use, short-lived, rate-limited links; no enumeration of other
bookings; every portal action audited as an `actor_type = guest` entry.

**The check-in board** (Reservations › Check-in, design canvas November 2026; persona
`reservations_agent`) is the staff side of pre-check-in: tiles for arrivals in the next seven
days, forms done (with how many are missing), reminders a message before arrival (09 §9.5) will still
send, and registrations to file (shown as "—" until a filing integration exists: SEF, Alloggiati
and the like are not connected). The table lists everyone arriving within seven days or in
house, in the order they come: when that is and what they ask for, the form state (done, missing n guests, not started; a saved form with no names counts
the booker), guests listed of guests expected, whether an ID is on file (the portal has no
upload yet, so this reads "—"), the balance in words and how they get in ("Code sent", "Code ready",
"Code not on the door yet", "Room first, then the code", "Met at the door", "No way in yet"). Rows
that still need the form are amber.
**Send reminders · n** writes one staff message per unfinished arrival on the booking's thread,
in the guest's language, with a fresh portal link (`message:send`). **Export registrations**
downloads the named guests as CSV (`booking:read_pii`, audited). "What guests fill in" lists what
the portal actually asks; "Rules" states how the code release and reminders work today rather
than offering settings that do nothing. Hotel-kind portfolios reach the front desk from here.

Layout: the manager's brand and the booking reference in the header; a dark card
that greets the guest by first name and counts down to arrival, with the times, a
"Message <host>" jump to the thread, directions (a plain link to OpenStreetMap, no
embedded map, BE-11), an `.ics` download and the door-code panel; then pre-check-in,
the published guide sections, the house manual and check-out as tiles; then the bill
(paid and balance, extras, cancel with its fee) beside the messages. One column on a
phone.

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
  whatever exists. It can be written in each of the eight languages guests are written to in. A link
  to it that names none opens the one that is written, in the reader's language if there is one.
- **Sections are the product's, not the tenant's.** The set is fixed and ordered, each
  carrying the question it answers, so writing a guide is answering nine prompts rather
  than facing an empty editor. `wifi` and `emergency` also hold structured fields
  (network, password, phone); the rest are prose. A manager may retitle any section.
- **GUIDE-1 — publishing is a deliberate act.** A guide reaches no guest, through the portal
  or a message, until the manager publishes it. Saving never publishes; a draft in the
  guest's language never shadows a published guide in another.
- **GUIDE-2 — the Wi-Fi follows the door code.** A section marked sensitive (the Wi-Fi by
  default) appears only once the access window is open: `access_reveal_hours` before the code's
  first hour, which is one hour before the arrival, until one hour after the departure. That window
  belongs to the stay, not to a code, so it is the same where somebody meets the guests or nobody has
  said how they get in: nobody is left without the network. Whether the *code* is shown in it depends
  on the door (OPS-15). A stay that is off, cancelled or marked as a no-show, has no window, and its
  guest reads nothing of the guide or the house manual any more, also not in an answer to a message:
  hosts write the code of a key box into the open parts too, and it is still the code for the next
  guest.
- **The guide speaks in messages too.** Every section can be put into any saved reply or
  automatic message as `{{guide.<section>}}`, and every field as `{{guide.<section>_<field>}}`, so
  the message before arrival answers the question before it is asked. An unwritten section is
  never sent as a blank line: the message waits and names it, or leaves the line out where the host
  said "if any" ([09 §9.3](./09-messaging-and-inbox.md)).
- **Completeness is a list, not a score.** The editor leads with the questions the guide
  does *not* answer, because those are the ones the inbox will still get by hand.
- **One section at a time.** The editor lists the sections with Written or Empty and a
  progress bar, opens one section (the first empty one by default) and saves it alone
  (`withSection`), so editing the Wi-Fi never rewrites the house rules. Beside it, a guest
  preview of that section and the publish control. A guide has no separate draft copy:
  once published, a saved section is live for guests at once, and the publish card says so.
  The variable chips show the single-brace form `{guide.<section>}`, which the interpolator
  accepts as well as `{{…}}` ([09 §9.3](./09-messaging-and-inbox.md)).
- **A line at a time, also by the host's assistant.** "Tell the guests that the iron is in the hall
  cupboard" adds a sentence below what the section says and leaves the rest as it is
  (`write_in_guide`, [04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)). It shows how the
  section would read before it saves anything, says whether guests read it already, and names the
  guides in other languages that do not say it yet. The codes of doors and key boxes are not written
  there: they belong to the way in ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)).
  Publishing stays with people (GUIDE-1).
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
- **Confirm (BE-6, PAY-10)** is `packages/jobs/src/checkout.ts`, in three steps so that no card call
  happens inside a tenant transaction: lock the hold, make sure that it still has its room
  (`keepRoom`) and write the try down; ask the `PaymentProvider`, with the id of the try as the key
  that makes a repeated request the same payment; write the answer down and apply the booking on the
  one revision path (`applyDirectRevision`, shared with staff bookings). `settleCheckout` does the
  last step for everybody who may hear the answer first: the guest, the sweep of the holds,
  `payments.sweep`. What all tries have in common is in `attempts.ts` (`askFor`, `lookUp`, `goOn`,
  `letGo`), what an amount of a booking adds to it in `payments.ts`. A provider throws when nobody
  knows, and answers `failed` only when the processor decided; `find` looks a try up by the
  `attempt_id` in its metadata when not even its number arrived.
  Everything the guest typed (names, email, phone, requests, the marketing opt-in) comes back
  filled in, and the reason shows next to the confirm button in the guest's language (`cardRefusal`;
  an engine code never reaches the screen; an unknown one reads "We couldn't complete your booking
  and you haven't been charged"). `PaySteps` shows a payment on the checkout and on the page of a
  payment link alike. A checkout opened again after paying leads to its booking.
- **Payments (§10.4).** `StripePaymentProvider` speaks the PaymentIntents REST API over the
  `HttpTransport` port and is unit-tested with a fake transport; `FakePaymentProvider` drives
  tests and the demo (`tok_decline`, `tok_3ds`, `tok_lost` for an answer that never arrives,
  `tok_later` for a kept card that is refused later). The checkout marks a `data-payment-mount`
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
  which is the folio payment's reference and what refunds use. A page of Whop's cannot be taken
  back, so a try the guest left for another one stays under observation (`left`), and what is paid
  there after all goes back. A guest who paid and never came back still gets the booking: the sweep
  of the holds reads the payment of an expired hold before giving the room back and books a paid
  one at the price it quoted.
  A card for later amounts is kept through a Stripe customer (`setup_future_usage`, or a
  SetupIntent when nothing is due today) and charged with `off_session` (PAY-8, December 2026).
  *Deferred:* multi-room bookings in one transaction (BE-3, one room type per hold today).
- **Confirmation (BE-7).** Letter `booking_confirmation` in the guest's language with an
  `.ics` (`icsFor`: one UID per booking, a sequence that grows) and the portal link; sent again as
  "your stay has changed" with new dates, and `booking_cancelled` with what goes back when it ends
  (09 §9.5a). **Audit (BE-8):** hold, confirm, portal messages and
  cancellations are `actor_type = guest` audit entries on the org chain.
- **Storefront and embed (§10.3).** `/book` is the portfolio page, `/book/<property>` the property
  page with deep links, `/widget.js` (under 1 kB) the embed: an iframe plus `postMessage`
  resizing; `/book/*` sends `frame-ancestors *`, everything else `SAMEORIGIN`. The first version's
  map of the places (dots on an empty box) went in December 2026: a real one needs a third party
  (BE-11), and towns answer the question. The colour is one CSS variable set by `hostPalette()`
  (`packages/core/src/mail/colour.ts`). Other dates are `otherStays()` in
  `packages/core/src/booking-engine/other-dates.ts`, over the same `searchOffers` as the search, so
  they obey every restriction; `searchPortfolio` looks at twelve places at most. It asks the database
  the same few questions for two hundred places as for one (`storefront`, `searchableOf`). The spot is
  read by `parseSpot()`. BE-9 is checked in e2e as a
  navigation-timing budget on the storefront; BE-10 by a keyboard-only run of the funnel (an
  axe audit is on the M8 list, the tool is not vendored yet).
- **Direct-only tools (§10.5).** Promo codes (`promo_code`, percent or amount, validity, caps,
  single use), extras posted to the folio at confirm and from the portal (priced for the party and
  the nights, with VAT, and followed when the stay changes, BE-14), abandonment mails
  (`holds.abandoned`, hourly, consent and per-property opt-in required, one mail per checkout,
  `recovery_mailed_at`). Best-rate messaging against OTA parity is deferred.
- **Guest portal (§10.6).** `guest_session` tokens from the confirmation mail, cookie `pms_guest`,
  the `withGuestSession` action wrapper (recognised by the handler build check). Pre-check-in
  feeds `pre_checkin`; the way in is shown from `access_reveal_hours` before `valid_from` (`guestAccess`);
  messages land as inbound entries on the booking's `direct` thread; cancellation (BE-18) reads the
  policy kept in `booking_terms.cancellation` (`policyOfStay`; `cancellationPolicy` is what the place
  asks of whoever books now), under a lock on the place, with the fee shown first and the card
  refunded through the provider.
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

