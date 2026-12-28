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
  ([08 §8.9](./08-operations-and-turnover.md#89-direct-and-walk-in-bookings));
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

- **BE-1** Availability and price shown must be the price charged, night by night: the
  booking takes the prices that the hold was made with, also when the calendar changed
  while the guest was typing. Taxes and fees are itemised before payment, never revealed
  at the last step.
- **BE-2** Restrictions are honoured in search: min/max stay, CTA/CTD, stop-sell,
  cut-off and release rules.
- **BE-3** Multi-room and multi-room-type bookings in one transaction.
- **BE-4** Occupancy-aware pricing including children's ages, matching the rate
  plan configuration.
- **BE-5** A **hold** (default 15 min) reserves inventory during checkout and
  releases automatically on abandonment. Holds count against availability so we
  cannot double-sell the last room during a slow card entry. Whoever takes a room counts
  what is left while nobody else does, so of two guests who press at the same moment one is
  told that the room is gone. Nobody's card is charged before the room is known to be there.
- **BE-6** Idempotent submission — a double-clicked confirm button creates one
  booking.
- **BE-7** Confirmation email in the guest's language with a portal magic link and
  an `.ics` attachment.
- **BE-8** Full audit trail from search to confirmation for dispute resolution.
- **BE-12 Only dates that work** (persona: the guest with a phone in one hand). On the property page a
  stay is picked with two taps on the nightly prices: first the day of arrival, then the day of
  departure. The first tap is only offered on days a stay can begin, and after it only the days that
  stay can end on, so a minimum stay or a day without arrivals never comes as a refusal at the end.
  When the shortest stay is longer than one night, it stands above the calendar as one more press.
  Every day is a link: this works before the page's script has loaded, "back" undoes a tap, and the
  address can be sent to whoever comes along. The calendar offers exactly the stays that the
  search sells (a property test holds the two against each other).
- **BE-13 Taken dates lead somewhere.** When the wished nights are gone, the page says so and offers the
  nearest free stays of the same length, one before and one after, within 45 days; when they are free but
  too few, it offers the shortest stay from that day. One press takes them. The nights that cannot
  be booked are marked on the calendar and never look like a booking.
- **BE-14 As many guests as the place sleeps.** Adults and children are chosen up to what the listing
  sleeps. Whoever comes with more is told how many it sleeps, and no price is shown.
- **BE-15 A mistyped address is no error.** A date, a month or a number in the address that makes no
  sense counts as not given; the page opens without it.
- **BE-16 The price stays in sight.** On a phone a bar at the bottom of the property page carries the
  price (or the total, once there are dates) and leads to the calendar or to the booking card, and
  the checkout shows place, dates, guests and total *above* the form, with a way to the details.

## 10.3 Distribution and embedding

- **Hosted page** at a per-property path or custom domain, server-rendered for SEO.
- **Embeddable widget** — one `<script>` tag plus a target element; renders in an
  iframe with `postMessage` resizing so it never breaks a hotel's WordPress theme.
- **Deep links** honouring dates, promo code, room type and language, so campaigns
  can land directly on results.
- **Portfolio storefront is the default**: multi-listing search with dates, guests,
  towns and attribute filters (pets, pool, workspace) — an STR manager sells a
  portfolio, not a property. Single-property pages exist per listing beneath it. The towns are
  buttons with the number of places in each, shown when there is more than one; a town that was
  chosen stays chosen while dates and filters change. The address names the manager, by the short name
  they chose (`/book?org=<name>`) or by the id. **An address without a manager shows nobody's places**: it
  answers "not found", except where somebody runs OTAbridge for themselves and has the only booking site
  on it (`storefrontOrg`). (There was a small map without streets or
  names. It said nothing a guest could use, and a real map would load somebody else's script, BE-11.)
- **The site wears the manager's brand** (organization name in the header) with a
  hero, a search pill (dates, guests, promo code; attribute filters behind a
  "Filters" disclosure), one card per place (photo or tint, a badge — direct-only
  rate, rooms left on a multi-unit, or the first attribute — visible review rating,
  city, who it sleeps, the average nightly price for the dates) and a "why book
  direct" band. When the place is live on an OTA that has our markup ([06 §6.6a](./06-inventory-and-rates.md#66a-prices-on-each-channel);
  what was sent there, not what is planned), the card, the property page and checkout say
  "€122 on Airbnb" / "You save €37 vs Airbnb"; no markup on the channel, no comparison, and
  none for a week or more, where the channel may give a discount we cannot see. The property page shows a month of nightly
  prices read from our own ARI on which a stay is picked (BE-12; taken or stop-sold nights greyed),
  "good to know" from the policy and taxes, and a booking card whose price breakdown is the same
  `quote` the hold uses.
- **Photos** (`Gallery`, on the property page and on a quote's page): on a phone a strip to swipe through
  with "3 / 12" on it, from a tablet on a mosaic of up to five; a press opens all of them, one at a time, to
  swipe or to go through with the arrow keys. Each photo is a link to itself, so they are all there
  without the script and inside an embed. A phone used to show the first photo only.
- **Where it is** is a plain link to OpenStreetMap that shows the area and not the door: coordinates are
  rounded to two decimals, about a kilometre, and there is no marker. The address goes to guests who booked.
- **What is there** is shown in the guest's language when it is one of the usual amenities (a closed list
  in `lib/amenities.ts`), otherwise in the host's words.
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

- Policy-driven guarantee: card-on-file, deposit (fixed or %), full prepayment, or
  pay-at-property. The settings form takes amounts in the property currency and
  percentages in % (deposit, VAT, city tax, extras, amount promo codes); the action converts
  them exactly to minor units and basis points, and a value that does not read is refused
  with the field named, before anything is saved.
- SCA / 3-D Secure where applicable; failures surface as recoverable, with a retry
  that does not lose the booking form.
- **We never see a PAN.** Card fields are provider-hosted elements; our servers
  receive a token ([13](./13-nfr-security-compliance.md)).
- Refunds and cancellation fees are computed from the policy ([08 §8.9](./08-operations-and-turnover.md#89-folios-charges-and-invoices),
  FOL-2 and FOL-3). A refund by the team needs step-up auth; a guest's own cancellation sends back
  what is theirs without anybody's help.
- **Money never gets lost on the way.** A payment that was begun is asked about again, often at
  first and for a week in all, whether or not the guest comes back from their bank. If it did
  arrive, it becomes the booking they paid for as long as the nights are free; if somebody else has
  them by now, finance is told at once how much came in for which nights and under which reference
  (notice `paid_too_late`), because only a person can decide between another home and sending the
  money back.
- Multi-currency: display currency vs charge currency always stated explicitly.
- The checkout ("Almost there") is numbered sections — who is staying, payment, and
  the guest ticking that they accept the rate's cancellation policy, written out
  with its free-until date — beside a summary of the stay and the itemised quote with
  what is due now. The accept box is required; the pay button says the amount.

## 10.4b Payment rules

An organisation collects a direct booking in named instalments (`payment_rule`): a share of the
stay, a fixed amount, or everything still owed, due at booking confirmation or a number of days
before or after arrival, scoped to properties and channels and applied in `position` order. A
rule never overshoots the stay: each takes at most what is unallocated, and a `remainder` rule
closes the plan exactly. A moment already past is due on the day of booking, never in the past.

*Personas: the owner-operator and `finance`, who otherwise chase the balance by hand, and the
guest, who should be asked once, for the right sum, before arrival
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Reworked 2026-12.*

- **RULE-1 The checkout decides what is paid at the checkout.** On the booking site that is the
  listing's own guarantee (§10.4), because that is what the guest was told; rules "at booking
  confirmation" have had their turn there. The other rules take their share of the *whole* stay out
  of what was not paid yet (`planAfterCheckout`), and one whose day has passed is due on the day of
  booking. A reservation the team makes has no checkout: the form shows what every rule asks and
  when, with a box, ticked, to **ask the guest for them on these days** (`askByRules` in the API,
  off there unless asked for).
- **RULE-2 Instalments follow the bill and the dates.** Each keeps the terms it came from (trigger,
  days, share or sum). When the stay is changed, or something is added, taken off or paid another
  way, `replanInstalments` works out what they ask now: a share and the remainder follow the new
  bill, days counted from the arrival move with it, and money that came in otherwise covers the
  earliest instalments first. Together they never ask for more than is open. It runs on
  `booking.revision_applied`, before anything is collected, and before anybody pays.
- **RULE-3 They ask for themselves.** `payments.collect` runs every hour and takes a stay between
  9:00 and 20:00 at the listing. With a stored card it charges it (`schedule:<id>:<try>` as the
  idempotency key), once a day and at most six times. Without one, which is every booking of our own
  checkout, the guest gets a **payment link** (§10.4c) in their language. What neither can do (no
  payment service, no email address, Airbnb, six refusals) goes to finance as a notice that names
  the sum, the stay and the reason, once.
- **RULE-4** A cancelled stay has no instalments left.

`planPayments()`, `planAfterCheckout()` and `replanInstalments()` in
`packages/core/src/booking-engine/payment-rules.ts` are pure and covered by property tests;
`packages/jobs/src/{instalments,payments}.ts` do the rest. The console page is Financials → Payment
rules (`/booking-engine/payments` redirects there): what the rules collected and refunded in 30
days, failed charges and deposits held, the rules in the order they run with an editor under each
row, how the money is collected, and the rules worked on a 1 000.00 stay and on the same stay grown
to 1 500.00, instalment by instalment.

## 10.4c Payment links

*Personas: the `reservations_agent` and the owner-operator, who are asked "how can I pay the rest?"
every day, `finance`, and the guest ([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)).
Status: shipped, 2026-12.*

A balance, a deposit, an instalment, a broken lamp: one link the guest opens on their phone and
pays. It asks for what is **open now**, not for what was open when it was sent. The established
tools freeze the sum when the link is made
([research](../research/2026-12-competitor-landscape.md#quotes-and-payment-links)).

- **PAY-1 Three things to ask for.** Everything that is open on the bill (the sum follows the bill
  until it is paid; there is one such link for a stay, and asking again gives the same address), a
  part of it, or something new that is put on the bill first. Never more than is open (`askedNow`).
- **PAY-2 See it before it goes.** The form on the reservation shows the very message, in the
  guest's language, while it is typed, and says what is wrong before the button is pressed. The
  host sends it in the conversation of the booking, copies the address and passes it on, or writes
  `{{stay.pay}}` into their own templates ([09 §9.3](./09-messaging-and-inbox.md)); a message that
  was delivered with the address in it counts as sent.
- **PAY-3 What became of it.** Sent, opened, reminded, paid, each with its day on the listing's
  calendar. *Opened* means that a person's browser opened it: a link preview and the team's own
  look do not count. One reminder goes out after three days unless it was switched off; two days
  later, or the day before arrival, whoever asked is told that it is still open. Whoever asked is
  also told when it is paid, and the guest gets a receipt with what is still open.
- **PAY-4 The guest's own page.** `/pay/<token>`, no sign-in, in the guest's language: the sum, what
  it is for, the whole bill and what is open after it. Paid, settled another way, taken back and
  unknown each say so, and what to do. The guest portal has the same thing as a button, **Pay
  €290.00 now**, and says on which days the next instalments are asked for.
- **PAY-5 Paid once.** The same card for the same sum is the same payment however often the button
  is pressed, and a second tab says that it is paid, also when the first one was quicker by a
  moment; while one card is being charged, another one has to wait; a try whose guest never came
  back from their bank is looked up again (`payments.check`), and money that arrives through an old
  page is always recorded. If two did pay, the reservation says that the guest paid too much. A
  link takes at most ten tries a day.
- **PAY-6 Not on Airbnb.** Airbnb wants money for a stay asked for in its
  [Resolution Center](https://www.airbnb.com/help/article/3591); the reservation says so and links
  there.
- **PAY-7 Taking one back** closes the address; what the guest owes stays on the bill.

Permissions: `charge:create` to ask, send and take back (an ask can put a charge on the bill),
`folio:read` to list. The token is stored as a hash and sealed; the page is not indexed and passes no
referrer on. Data: `payment_request` and `payment_attempt`. Core decides
(`booking-engine/payment-requests.ts`), `packages/jobs/src/payment-requests.ts` carries out, and the
payment service is never called inside a tenant transaction. API and assistant:
`list_payment_requests`, `request_payment` ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).

## 10.5 Direct-only commercial tools

- **Promo codes** — percentage or amount, date and stay constraints, usage caps,
  single-use codes. The first and the last day of a code are days at the property.
- **Direct discounts** (BE-12; persona: the owner-operator, and the guest who stays longer) — a week
  or more (7 nights), a month or more (28), early bird and last minute, set per listing under
  *Pricing & availability → Discounts*. A stay gets the largest one it earns, and discounts never
  add up: neither with each other nor with a promo code, where the larger of the two counts. The
  card, the booking panel, checkout and the confirmation name it ("10% off for a week or more"),
  show the price before it, and say so when a code was worth less; a code that was beaten is not
  used up. `bestDirectDiscount` decides, `quote` counts it, and the hold keeps the quote, so the
  price a guest sees is the price they pay.
- **Direct-only rate plans** — mapped to the direct channel and nowhere else, which
  is the entire point of parity-compliant direct discounting.
- **Upsells and extras** — breakfast, parking, transfers, early/late checkout,
  posted to the folio as charges; the hours and nights around a stay in §10.5a.
- **Abandonment recovery** — an optional email to a guest who entered contact
  details and did not complete, subject to consent, throttled, and off by default.
- **Best-rate messaging** — an honest comparison against the mapped OTA price for
  the same dates, using our own parity data rather than a scraped guess.

## 10.5a Extras around a stay

*Personas: the owner-operator and the `property_manager` who answer "can we check in earlier?"
several times a week, and the guest, who would rather pick a time than write a message
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status: shipped, 2026-12.*

An earlier check-in, a later check-out and extra nights are the easiest things a host sells, and
the easiest to promise by mistake: another guest arrives at three, the clean takes two hours, and
the yes was sent from a phone. Here an offer exists **only when it can be kept**. Where it cannot,
the reason takes its place, the same one for the guest, the team and the autopilot.

**What can be offered**, worked out by one pure function (`offersFor`, `core/upsells`) from the
calendar, the other guests' hours and the time a clean takes:

| Offer | When it is open | Closed because |
|---|---|---|
| Earlier check-in | Whole hours before the house check-in, down to the host's limit, never before the guests who leave that day have gone and the home is ready. | Other guests leave at 11:00 and the place is ready at 13:00; the calendar is closed; the moment has passed. |
| Later check-out | Whole hours after the house check-out, up to the host's limit, never so late that the clean could not end before the next arrival. | Other guests arrive at 15:00, so the clean has to start by 13:00; and so on. |
| Extra nights | Free, sellable nights that touch the stay, before or after it, up to the host's maximum, at the calendar's price less the host's discount. Rules on arrival and departure days hold. | The nights next to the stay are taken. |
| The host's own extras | Breakfast, a transfer, a cot: per stay, night or person. | Switched off. |

**Three modes for each:** *Off* (the default), *Ask me first*, *Right away*. An hour costs a share
of the stay's own average night or a fixed amount, never more than a whole night. Each offer opens
a number of days before (3 for an early check-in, 2 for a late check-out, 7 for nights) and the
settings hold for all listings, or for one that needs its own.

- **UP-1 One answer everywhere.** The guest page, the reservation, the conversation, the
  autopilot, the messages, the API and the settings preview all call `offersFor`. What one of them
  shows as possible, all of them do.
- **UP-2 Checked again when it is taken.** An order locks the listing and works the offer out
  again; so does the host's yes to a request. A yes that can no longer be kept is refused, says
  what is in the way and lists the hours that would still do.
- **UP-3 The price the guest saw is the price on the bill**, taxes included, also when the host
  changes the settings before answering. VAT and city tax follow the booking engine's settings for
  direct bookings and are listed as their own lines. Hours priced as a share of a night are rounded
  to a whole unit with the taxes in them. A night without a price, or a price in another currency,
  closes the offer; nothing is ever given away because a number was missing.
- **UP-4 A yes does the work.** The turnover window moves and the assigned cleaner is told
  ([08](./08-operations-and-turnover.md) OPS-1a), the door code keeps its digits and gets the new
  hours (INV-14), the bill gets its lines, a night that could no longer be cleaned for goes off
  sale (a block with the reason *guest extra*), and the guest gets a message in their language.
  Calling it off undoes the same things.
- **UP-5 A clash is said out loud.** When a channel sells a night next to hours that were agreed,
  the booking stands, the clean keeps its full time, and the team gets one notice that names the
  day, so that a person decides whom to call.
- **UP-6 What no longer fits falls away.** Hours belong to a day. When the stay moves or is
  cancelled, what was agreed for the old day lapses, its charge comes off the bill, and an open
  request closes.
- **UP-6a Every neighbour counts.** Nights taken on a site that only shares a calendar, and nights
  taken through another listing of the same house, close an offer like any other booking
  ([06 §6.7a and §6.7b](./06-inventory-and-rates.md#67a-calendar-links-with-sites-that-have-no-connection)).
- **UP-7 A channel's dates are changed on the channel.** Extra nights of a booking from Airbnb or
  Booking.com can only be asked for. The host's yes holds the nights, the page lists *Agreed here,
  still to change on the channel* until the longer booking comes in, and the money is the channel's.
- **UP-8 The channels' own rules.** On an Airbnb stay the price of an extra is asked for in
  Airbnb's Resolution Center and the page and the card say so; messages there carry no link to the
  guest page, and the autopilot only drafts. The reasons are Airbnb's off-platform policy (help
  articles 2799 and 2827, read in December 2026; the two disagree about optional fees, and we follow
  the stricter one).

**For the guest** the page of the stay shows *Come earlier, stay longer*: times and nights as
buttons with their price, nothing chosen in advance, plain forms that work before the script has
loaded, and one line that says whether it is confirmed at once or the host answers. A request can
be taken back until it is answered.

**For the host** there is *Reservations → Extras*, with a badge for open requests: the requests,
each with what a yes sets going or why it is no longer possible; what still has to be changed on a
channel; the three offers side by side with their mode, limit, price and days; and under them the
next eight stays, exactly as those guests would see them with the numbers just typed, before
anything is saved. Each offer says how many stays of the last 90 days could have had it, and what
one in ten taking an hour would have brought: past stays and the host's own prices, not a
forecast. The reservation and the conversation carry the same list for one stay, where the team can
also give something at another price or for free, with or without a message to the guest.

**Telling guests about it** takes one switch each: *Before they arrive* (3 days before, 10:00) and
*Before they leave* (the day before, 17:00). They are ordinary automation rules around the variable
`{{stay.offers}}` ([09 §9.3](./09-messaging-and-inbox.md#93-composing)), which is written in the
guest's language with what is possible and what it costs. A guest who can have nothing gets no
message; the run is logged as held back.

**The host's own extras** are kept with the booking engine's settings (*Add it at once*, *Ask me
first*, *Not on sale*). One that needs a yes is not sold while booking, only on the page of the
stay, because the checkout takes the money at once.

API and assistant tools: `get_stay_extras`, `add_stay_extra`, `list_extra_requests`,
`answer_extra_request` ([04 §4.7a](./04-architecture.md)).

**Storage.** `stay_offer_settings` (one row for all listings, one per listing with its own) and
`stay_extra` (what was asked for or agreed, with the price, its taxes, the night it closed and who
decided), migration `0035_stay_extras`. States: `requested` to `confirmed`, `declined`,
`withdrawn` or `lapsed`; `confirmed` to `cancelled` or `lapsed`; nothing ever comes back.

*Not in this version:* paying for an extra online at the moment it is agreed (it goes on the bill),
half hours, and prices that depend on the season.

## 10.5b Quotes

*Personas: the owner-operator and the `reservations_agent`, who answer "can you do something about
the price?" on the telephone and by mail, and the guest who wants to think it over until tomorrow
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status: shipped, 2026-12.*

A quote is a price for one guest and one stay, behind a link. The guest opens it, sees the place,
the dates and the sum, and books it in the ordinary checkout. The established tools freeze a quote
when it is sent, so another price means another quote, and more time cannot be given
([research](../research/2026-12-competitor-landscape.md#quotes-and-payment-links)). Here the link
stays the same and the host can still change what is behind it. A listing needs no booking site for
it. *Reservations → Quotes* (`/reservations/quotes`), `Q` or the menu on a night of the calendar,
or *Send a quote instead* on the form for a new reservation, which takes over what was typed.

- **QUO-1 The host decides.** The form starts from the listing's own direct price for the nights,
  with its discounts, and says which of the host's own rules the stay breaks (a minimum stay, a
  closed arrival, more guests than the plan is for). None of them stands in the way; only a night
  that somebody else has cannot be offered. Then the other homes that are free on these dates are
  one click away, with their prices. A price is typed, or five, ten or fifteen percent are taken
  off. Extras of the listing can be added, or given for free, and the price is shared out over the
  nights in proportion to what each is worth.
- **QUO-2 Everything is on the screen before it goes.** The sum with taxes, what is paid when
  booking (the listing's guarantee, nothing, a share or everything), until when the offer is good
  and whether the dates are kept free are worked out while the host types.
- **QUO-3 An offer ends with a day, not after some hours.** "Today", or one to fourteen days from
  now, always until 23:59 at the listing and never past the day of arrival. The mail and the page
  say the day.
- **QUO-4 Keeping the dates free is a choice.** Kept nights are an ordinary hold (BE-5) that names
  the quote: they are closed on every channel, and drawn on the calendar as *Quote for Clara* with
  the way back to it. When the offer ends or is taken back, they go on sale again by themselves.
  When they are not kept, the page says so, and it says so again when somebody else was faster.
- **QUO-5 The same link, whatever changes.** Price, dates, home, extras or time can be changed after
  the guest has the link, also after the offer has ended. The guest is written to again only if the
  host wants that. A changed quote gets a hold of its own, so a checkout that was still open with
  the old price ends instead of charging another sum. While the guest is paying nothing can be
  changed.
- **QUO-6 One way to a booking.** *Book this stay* leads to the checkout of §10.2, with the name
  filled in and enough time to pay. The booking has the quoted price night by night, the extras on
  the bill (a free one at 0) and the guest's language. A guest who said yes on the telephone is
  booked by the team with one button, with the confirmation mail if they have an address.
- **QUO-7 What became of it.** Sent, opened, reminded, accepted, ended, each with its moment.
  *Opened* means a person's browser: a link preview and the team's own look do not count. One
  reminder goes out in the last day of the offer, by day where the guest is going, and none when
  the offer is for today only. Quotes that end today are a row in *Needs you* on the front page
  ([11 §11.7](./11-dashboards-and-analytics.md#117-implementation-notes-m6-v05)), with whether they
  were opened.
- **QUO-8 Honest about the price.** Another price is crossed out only while the listing's booking
  site is on and asks it for these very nights at the moment when the page is opened.
- **QUO-9 The guest's page** `/offer/<token>` needs no sign-in, is not indexed and passes no referrer
  on. In a chat the link unfolds with the place and the dates and names nobody. Accepted, ended,
  taken back, gone and unknown each say so, and what the guest can do.

Permissions: `booking:create` to make, change, extend, take back and book, `booking:read` to look.
Guest, words and token are sealed; the guest is forgotten half a year after the offer ended. Data:
`stay_quote`, and `booking_hold.stay_quote_id` with at most one live hold for a quote. Core decides
(`booking-engine/stay-quotes.ts`), `packages/jobs/src/stay-quotes.ts` carries out; `quote.send`
delivers the mail, `quotes.remind` runs every hour. API and assistant: `list_quotes`,
`create_quote`, `update_quote` ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api));
a quote for taken dates is refused with the names of the homes that are free.

*Not in this version:* several homes to choose from in one quote, and a contract to sign with it
(the house rules are signed in the online check-in, §10.6a).

## 10.6 Guest portal

Magic-link authenticated, scoped to one booking, no account required.

- View and download the reservation and invoice.
- **Online check-in** (§10.6a): when they arrive, who comes, what the country's authority wants to
  know, and the house rules to sign. It feeds the front desk's board and cuts arrival queues.
- Purchase extras: earlier and later hours, extra nights, the host's own (§10.5a).
- **Access code reveal** at the configured time before arrival, plus arrival
  instructions and house manual — the portal is how guests reach an empty flat.
- Message the property (creating a `direct` thread in the unified inbox).
- The bill: the nights, or *Paid on Airbnb* when the channel has the money (what a channel pays the
  host is not the guest's price, so it is not shown), what was added, what was paid and given back,
  and one last line: still to pay, all paid, or what comes back to the guest. Lines the software
  writes (VAT, city tax, fees, agreed hours) are in the guest's language. What is open can be paid
  there and then, and the days of the next instalments are listed (§10.4c).
- Self-service cancellation or date change **only where the policy allows it**, with the fee and
  what comes back shown before confirming, and whether that goes to the card or through the host.
  **Only a booking made here can be cancelled here**: a guest who booked on a channel is told to go
  there, because cancelling our copy would open the nights again while the channel still expects
  them.
- Post-stay: invoice, review link.

Security: single-use, short-lived, rate-limited links; no enumeration of other
bookings; every portal action audited as an `actor_type = guest` entry.

Small things that save a message to the host: the Wi-Fi password has a button that copies it, the
emergency number is a link that calls, an address in a message is shown short, without the key it
carries, while the link stays whole, every tax is one line on the bill however many things it was charged on,
an extra charged per person says for how many ("€101.76 for 8 guests"), and the messages open at the newest.

Layout: the manager's brand and the booking reference in the header; a dark card
that greets the guest by first name and counts down to arrival, with the times, a
"Message <host>" jump to the thread, what is still to pay with a jump to the bill, directions (a plain link to OpenStreetMap, no
embedded map, BE-11), an `.ics` download and the door-code panel; then the online check-in
(§10.6a), first as long as something of it is open; the published guide sections, the house
manual and check-out as tiles; then what can be added to the stay (§10.5a); then the bill (paid
and balance, cancel with its fee) beside the messages. One column on a phone. The times on the
card are the agreed ones.

## 10.6a Online check-in

*Personas: the owner-operator who does the paperwork in the evening, the `reservations_agent` who
chases missing guests, and the guest, who has a flight to catch
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status: shipped, 2026-12.*

In Portugal, Spain, Italy and France the law wants to know who sleeps in a rental, within hours or
days, with fines for whoever forgets. Hosts collect passport photos over WhatsApp, type them into a
government page at night, or pay a third tool per booking for it. Here the guest answers once, on
the page of their stay; the host gets the authority's own file, or the finished sheet to print; and
the door code can wait until it is done.

**What a listing asks** is five switches, for all listings or for one that needs its own
(*Reservations → Online check-in → What guests are asked*): when they arrive; who comes; what the
authority wants to know; the house rules, with a signature if the host wants one drawn; and whether
the way in waits for all of it. Without any settings a guest is asked for the hour and the names.
Beside the switches the page shows, for each kind of guest, exactly what that person will be asked,
worked out by the rules of the form itself, while the switches still move.

**Which authority** follows from the country of the listing's address, and with it who is reported,
which questions they get, what goes out and until when:

| Country | Who is reported | What the host gets | Due |
|---|---|---|---|
| Portugal, SIBA | Everyone without Portuguese nationality, children too. | The XML file for one unit, to upload at SIBA. | Three working days after arrival. |
| Spain, SES.Hospedajes | Everyone. Guests over 14 sign; a child's data comes from the adult they are with, and the form asks how they are related. | The XML file for one establishment, and a sheet to sign. | 24 hours after arrival. |
| Italy, Alloggiati Web | Everyone, as a family or a group with one head; the others need no document. | The text file for one listing, with the Ministry's own codes for towns and countries. | 24 hours after arrival, six when the stay is that short. |
| France, *fiche de police* | Every guest who is not French; children under 15 can stand on an adult's form. | The sheet to print and sign, to keep for the police to ask for. | On arrival. |

Elsewhere the names are kept and nothing more is asked, and the page says that we know no form for
that country. Nothing is sent to an authority by itself: none of the three file portals lets a third
party do that without the host's own access, and the page says so instead of implying it. The host
uploads the file, presses *Mark as sent*, and the stay is off the list.

- **CHK-1 Only what the law wants, and why.** Each question is there because the authority of this
  country needs it for this person: choose *Portugal* as nationality in Lisbon and the passport
  fields go away. Under every step stand who sees the answers and when they are deleted. The form
  never asks for a photo or a copy of an identity document. Spain's and Italy's data protection
  authorities object to them, and nothing here has a place to put one.
- **CHK-2 One set of rules.** The form in the browser, the server that saves, the board, the file
  and the API all call `checkPeople` (`core/check-in`), so a guest whose form says *done* is one the
  authority's file accepts: letters outside the Latin alphabet, lengths, check digits, towns and
  documents that do not fit the nationality are said at the field, in the guest's language.
- **CHK-3 Nothing typed is lost.** Every guest has a page of their own that is saved with what is
  there, also when something is missing; the form lists what is still open and goes on to the next
  open question. It is plain HTML forms with a URL for each step, and a guest can stop and come
  back from the same link.
- **CHK-4 A change asks again for what it touched.** When the dates move, the agreement signed for
  the old dates no longer counts and is asked for again, with a word about why. When more people
  come, the new ones are open. A changed answer after the file was sent puts the stay back on the
  list as *changed since you sent it*.
- **CHK-5 The way in waits, and never for long.** With the last switch on, the door code, the
  sensitive sections of the guide and every message that would tell the guest how to get in wait for
  the check-in, and go out the moment the last answer is saved. The guest sees that the code exists,
  from when, and what is missing. The team can let one guest in without it, with their name in the
  log. A guest who arrived the day before yesterday or earlier is never locked out by it, so
  switching it on does nobody harm who is already there.
- **CHK-6 The host's lists name questions, never answers.** The board, the card on the reservation,
  the conversation, the API and the assistant tools say *Hugo: passport number, date of birth*.
  The answers themselves are in the file, on the sheets and in the table of names; those need
  `booking:read_pii`, and every download is in the audit log.
- **CHK-7 Kept as long as the law says, then deleted by itself.** Portugal one year, Spain three,
  France six months, Italy until the file was marked as sent, names no law asks for 30 days after
  the stay, and everything at once when the booking is cancelled before anybody was reported. The
  day of the report, the number of people and the file's number stay, the answers go. The nightly
  purge does it (`forgetAnswers`).
- **CHK-8 The channel's rules come first.** For bookings made since 20 November 2026 a host on
  Airbnb may ask for personal data only where a law or the rules of the building require it, and
  for a contract only then, for a stay of 28 nights or more or for something optional (help article
  4169, read in December 2026). For a booking from there the names, the rules and the waiting door
  code are left out unless the law of the country or the length of the stay allows them, and the
  reservation says what was left out and why. Airbnb wants the listing to announce such questions
  before anybody books, so the settings hold that text, ready to copy.
- **CHK-9 It starts on a day.** Registration counts for arrivals from the day it was switched on,
  or another day the host picks, so a new account does not open with forty stays marked late.

**For the guest** the page of the stay opens with *Check in online* and how many steps are left. The
steps are the hour (or *I don't know yet*, which counts as an answer and can be changed), a list of
the guests with one page for each, and the rules as the host wrote them, with the guest's own dates
and names filled in. Signing is a tick and the name, or a signature drawn with a finger where the
host wants one; the text, its fingerprint, the time and the address of the device are kept, and the
signed agreement can be read and printed on both sides.

**For the host** there is *Reservations → Online check-in*:

- *Guests to report* comes first, one card for each unit that has a number at the authority: which
  stays are ready, late, changed since the file was sent, or waiting for a guest's answer, and until
  when. *Download the file*, a link to the authority's own page, *Mark as sent*, with an undo. A stay
  the upload would refuse (Italy takes arrivals of today and yesterday only) says so and opens the
  answers to type them in; in France the card prints the forms.
- *Arrivals* shows the next seven days and who is in the house: how far each guest is, what is
  missing, the balance and the door code. *Send the link* writes to one guest, or to everyone who is
  not done, in their language, with the message shown before it goes out. Whoever got the link within
  the last 20 hours is left out.
- *Ask by itself*: two switches write the same to every guest, a week and a day before arrival, only
  while something is missing ([09 §9.5](./09-messaging-and-inbox.md#95-automation)).
- The numbers an authority gave a listing are entered once and checked as they are typed; whatever
  the listing already knows, such as its address and phone number, is filled in.
- The reservation and the conversation carry the same state for one stay.

**The rules.** A host starts from a text of ours, in English, French, Spanish, Portuguese and
Arabic, and changes it; variables such as the guest's name, the dates and the price of the stay fill
in from the booking. The preview is a real coming stay. A variable with no value leaves a line, as
on paper, never a raw name in braces.

API and assistant tools: `get_check_in`, `send_check_in_link`, `let_guest_in`,
`list_registrations`, `mark_registration_sent` ([04 §4.7a](./04-architecture.md)). The file itself
is `GET /api/v1/registrations/file` and the table of names
`GET /api/v1/reservations/registrations`, both for people signed in to the console with
`booking:read_pii`.

**Where the rules come from.** The formats and deadlines were read from the authorities' own pages
in December 2026: SIBA's questions and file format, *Real Decreto* 933/2021 with the Ministry's
template for uploads and its questions of August 2026, the Italian decree of 7 January 2013 with the
portal's manual, and service-public.fr for France. The links are in
[the research note](../research/2026-12-competitor-landscape.md#guest-registration). Another country
is a row in `countries.ts`, its questions in `people.ts` and its format in `core/check-in/files`.

**Storage** (migration `0036_online_check_in`): `check_in_settings` (one row for all listings, one
per listing with its own), `registration_establishment` (what the authority calls a listing),
`stay_person` (one row per guest, sealed with the organisation's key), `stay_agreement` (the text as
it was signed), `registration_filing` (what was reported, without the answers) and new columns on
`pre_checkin`.

*Not in this version:* sending to an authority directly; Spain's separate report of each booking
within 24 hours of its being made, which the settings point out; countries other than these four;
and reading a passport with the camera.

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
  claim the hold under the confirm button's idempotency key and make sure that it still owns its
  room (`keepHold`), talk to the `PaymentProvider`,
  then apply the booking on the one revision path (`applyDirectRevision`, shared with staff
  bookings). A second confirm with the same key returns the same booking; a decline keeps the
  hold and hands the guest a new attempt key. Everything the guest typed (names, email, phone,
  requests, the marketing opt-in) comes back filled in, and the reason shows next to the confirm
  button in the guest's language (an engine code never reaches the screen; an unknown one reads
  "We couldn't complete your booking and you haven't been charged").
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
  giving the room back, converts a paid one at the price it quoted, keeps one still being
  paid for 30 minutes past its expiry, and goes on asking about it for a week
  (`booking_hold.payment_check_at`).
  *Deferred:* card-on-file vaulting through a SetupIntent (the guarantee is accepted, no
  instrument is stored in v0.6); multi-room bookings in one transaction (BE-3, one room type
  per hold today).
- **Confirmation (BE-7).** Mail template `booking_confirmation` in the guest's locale with an
  `.ics` (`icsFor`) and the portal link. **Audit (BE-8):** hold, confirm, portal messages and
  cancellations are `actor_type = guest` audit entries on the org chain.
- **Storefront and embed (§10.3).** `/book` is the portfolio page (dates, guests, attribute
  filters, towns), `/book/<property>` the property
  page with deep links (`stayCalendar` for the two taps, `freeInstead` for the nearest free stays, both
  over `departureDays`, `arrivalDays` and `nearestStays` in `core/booking-engine/search.ts`, which ask
  the same `searchOffers` a search asks), `/widget.js` (under 1 kB) the embed: an iframe plus `postMessage`
  resizing; `/book/*` sends `frame-ancestors *`, everything else `SAMEORIGIN`. Theming is a
  per-property colour in v0.6; fonts and custom CSS are deferred. BE-9 is checked in e2e as a
  navigation-timing budget on the storefront; BE-10 by a keyboard-only run of the funnel (an
  axe audit is on the M8 list, the tool is not vendored yet).
- **Direct-only tools (§10.5).** Promo codes (`promo_code`, percent or amount, validity, caps,
  single use), extras posted to the folio at confirm and from the portal, abandonment mails
  (`holds.abandoned`, hourly, consent and per-property opt-in required, one mail per checkout,
  `recovery_mailed_at`). Best-rate messaging against OTA parity is deferred.
- **Guest portal (§10.6).** `guest_session` tokens from the confirmation mail, cookie `pms_guest`,
  the `withGuestSession` action wrapper (recognised by the handler build check). The online
  check-in (§10.6a) keeps its progress in `pre_checkin`; the door code is revealed
  `access_reveal_hours` before `valid_from`, unless it waits for the check-in (CHK-5);
  messages land as inbound entries on the booking's `direct` thread; cancellation (`guestCancel`,
  the same `cancelStay` the team uses) follows the property policy with the fee and the refund shown
  first, and the cards are refunded through the provider.
  *Deferred:* invoice download, the review link. *Decided against:* uploading a copy of an ID
  (CHK-1).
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

