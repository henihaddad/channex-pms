# 06 — Inventory, Rates & the Calendar

**Status:** `accepted` (2026-09-02) — implemented in M2: property wizard with `kind`, templates, clone and CSV import; derived plans recomputed in the same transaction as the parent edit; the portfolio grid (virtualised rows and columns, keyboard editing, range toolbar, `expected_version` conflicts, server-backed undo, SSE cell states); bulk update with mandatory dry run and inverse-operation undo; rolling 730-day horizon. The year view, seasons and the Pricing & availability page shipped in November 2026 (CAL-10, CAL-11, §6.6). Smart pricing (§6.5), prices on each channel (§6.6a), calendar links (§6.7a), combined listings (§6.7b) and the price history (CAL-8) shipped in December 2026. Not yet built: presence avatars (CAL-6) and the rest of the promotions (§6.6). The mobile day view (CAL-9) and rate import (§6.5b) shipped after v1.0.

**Primary personas:** `revenue_manager`, `property_manager`, `portfolio_manager`.

The calendar is the screen a revenue manager keeps open all day. If it is fast,
keyboard-driven and honest about sync state, the product is good. If it is slow or
lies, nothing else matters.

## 6.1 Inventory setup

**Room types** — title, description, `count_of_rooms`, occupancy limits (adults,
children, infants, max, default), bed configuration, size, facilities, photos.
Content pushes to Channex and onward to channels that accept it.

**Units** — native to us ([03](./03-domain-model.md#33-inventory-rates-and-content)).
Names, floors, attributes (accessible, connecting, pets, view), access
configuration. For `single_unit` properties the unit and its room type are
system-managed and invisible (MODEL-1); for `multi_unit` and `hotel` they are
explicit. A property may also run in "bucket mode" (channel-manager-only usage);
operations modules then hide themselves rather than showing empty screens.

**Rate plans** — title, currency, sell mode (per-room / per-person), meal plan,
occupancy pricing, tax set, policy, and optionally a **parent** with a derived
modifier.

### Derived rate plans

A derived plan (`parent + modifier`) is computed, never hand-edited. The editor
shows a live preview: "Non-refundable = Flexible − 10%, so 20 Mar is €135". Cells
belonging to a derived plan are read-only in the calendar with a link to the
parent, and changing the parent re-derives and re-pushes children in the same job.
Depth is capped at 3 (INV-6) because deeper chains become unexplainable to the
people who have to use them.

### Occupancy pricing

Channex accepts either a single `rate` or a `rates[]` array with per-occupancy
prices. The editor offers three modes:

1. **Flat** — one price regardless of occupancy.
2. **Per-occupancy table** — explicit price per occupancy level.
3. **Base + delta** — base occupancy price plus per-extra-adult / per-child
   amounts, expanded into the `rates[]` payload at push time.

## 6.2 The calendar grid

One screen, three data layers, 400+ visible cells, expected to feel instant.

**Layout — portfolio-first.** The default view is *all listings*: for
`single_unit` properties each listing is **one row** (its availability is 0/1 and
its primary rate inline), expandable to its rate plans; `multi_unit` and `hotel`
properties expand to room-type rows. A 200-listing portfolio is a 200-row grid,
grouped by `PropertyGroup`, filterable, and virtualised.

- Rows: property → room type (availability) → its rate plans (rate +
  restrictions), collapsible at every level. Pinned first column.
- Columns: dates. Views: 14 / 30 / 60 / 90 days, plus a **year heatmap** for
  spotting seasonal gaps.
- Header: weekday, date, season colour band, public holidays (per country),
  local events (optional data source), and an occupancy bar.
- Group/city filter and saved row-sets replace the single-property switcher; a single-property focus mode exists for hotel-kind properties.

**Cell content**

| Layer | Shows | Editable by |
|---|---|---|
| Availability (room type row) | units left, derived; red when overbooked | computed; only `count_of_rooms`, blocks and keep-back are editable |
| Rate (rate plan row) | price in property currency | `ari:update_rate` |
| Restrictions | compact badges: `MIN3` `CTA` `CTD` `STOP` `MAX7` | `ari:update_restriction` |
| Sync state | a shape as well as a colour: green dot sent · grey ring pending · blue `↑` in-flight · red `!` failed · amber `?` drift | — |

**Interaction requirements**

- **CAL-1** Full keyboard control: arrows to move, type to edit, `Tab`/`Enter` to
  commit, `Esc` to cancel, `Shift`+arrows to range-select, `Cmd/Ctrl+C/V` to copy
  and paste blocks, `Cmd/Ctrl+Z` to undo. A revenue manager should never need the
  mouse.
- **CAL-2** Click a night or drag across nights (Shift-click extends, ⌘/Ctrl-click adds
  another range, even on another listing) → a panel under the strip for the selection,
  named after the listing and the nights it will change ("Alfama Loft · 16–18 Nov, 3 nights ·
  Mon, Tue, Wed"): price per night with what the old price was and what each connected OTA
  shows after its markup, Open/Block, the channels the nights are open on, minimum and maximum
  nights, the weekdays a guest may check in on (an unticked weekday writes `closedToArrival`
  on those nights), a private note, and where to apply it (the selection, every base plan of
  these listings, or every listing on screen). One "Save N nights" press writes only what was
  touched, as one undo entry; "More settings" keeps check-out closure and a percentage change
  that previews before it applies (BULK-1). No dialogs. A right-click on a night opens the same
  verbs as a menu (set price, block, open, minimum stay, private note, price history, new
  reservation or new quote on these dates, copy price, paste to selection), and one key each does
  the same: `P`, `B`, `O`, `M`, `N`, `H`, `R`, `Q`, `⌘C`, `⌘V`; `T` jumps to tonight; with no night focused `←`/`→`
  move the strip a week, `1`–`4` pick 14/30/60/90 nights and `Y` opens the year. These keys act only
  while the strip has focus, never from the window (WCAG 2.1.4); `↓` enters the strip on
  tonight, `Shift+F10` or the menu key opens the menu with its first verb focused, and a click
  on a day header selects that night on every listing. The strip is an ARIA grid: each night is
  named in full ("Sea View · Standard · Tue 24 Dec · €120 · Sent · Note: …") and its sync state
  is a shape as well as a colour. The night card also shows beside the night the keyboard is
  on, and stays while the pointer is over it (WCAG 1.4.13). Hovering a night shows
  a card: your price, what the guest sees on each connected OTA (with the markup that was
  sent there, §6.6a), the direct price, the minimum stay, any closure, the sync state and the private
  note. The toolbar carries Strip/Month/Year, the range, a property and group filter, Today,
  the price tips, the gear to Pricing & availability and `?`; a "Tricks that save you clicks"
  card lists every one of these, and a toast after each save names the nights and the
  channels told, with Undo and ⌘Z.
- **CAL-2a** Rows follow the portfolio shape: a listing with one room type and one base
  plan is one row carrying its cover photo (first library photo, else the photo an import
  brought), its title and a subtitle (city · plan · rooms); its derived plans fold under a
  "+N" button. A row of several rooms shows "N left" under each price. Bookings are bars
  across their nights, coloured by channel (Airbnb, Booking.com, Vrbo, Expedia, Direct) and
  labelled with the guest and the channel; a bar opens the reservation. Owner and maintenance
  blocks and stop-sold nights are hatched with the reason. Hotels keep property → room type →
  rate plan rows. Bars need `booking:read`; without it the strip still shows prices.
- **CAL-2b** Private notes on nights are kept with the property, keyed by plan and night,
  seen by the team and never sent to a channel; an empty note removes it.
- **CAL-3** Optimistic rendering: edits appear immediately, marked `pending`, with
  a per-cell state that resolves over the realtime channel.
- **CAL-4** Undo/redo is server-backed (an inverse operation, not a UI trick), so
  it survives a page reload and works on bulk operations.
- **CAL-5** Conflict handling: a cell edited by someone else since load prompts
  with both values (`expected_version` mismatch). Never a silent last-write-wins.
- **CAL-6** Live presence: avatars show who else is viewing/editing the property
  calendar, and their selection is faintly visible.
- **CAL-7** Performance targets: first paint < 1 s for 30 days × 40 rows;
  scroll and edit at 60 fps; virtualised rows and columns; the 90-day, 200-listing
  portfolio view must not exceed a 2 s load.
- **CAL-8** Every night has a **price history** (personas: the revenue manager, and the
  owner-operator who wonders why a price moved): who or what changed it, when, what it was and
  what it became, whether the channels have the price it holds now, and one press to put an old
  price back. It opens from the panel, the menu, the key `H` and the phone's sheet, and while it is
  open it follows the calendar: a change that is saved or comes in is in the list.
  - It has a record of its own, `rate_change`, written where every price is written
    (`applyRateCells`): by hand, in bulk, by undo, put-back, smart pricing, an opportunity, a price
    import, the import of an Airbnb listing, and for the plans that follow another. The audit log
    names the action, not the nights, so it cannot answer. One write is one row a plan with the
    nights that really changed; a rule nobody set and a rule that says nothing are the same, so
    writing one for the other is no change. Changes made before the record existed show only the
    last one, with its author.
  - Putting back is an ordinary edit of that night: it is sent, recorded, undone with ⌘Z, and it
    counts as a price typed by hand, which smart pricing leaves alone (the panel says so). It is
    not offered for nights gone by, for a plan that follows another (its prices are changed at the
    plan it follows), or when the night already says the same.
  - An owner who may see the prices of their own home sees what changed, not which member of the
    team did it.
  - Changes are kept for thirteen months ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)).
- **CAL-9** Mobile: a phone opens one listing's month, not the strip: a tile per night with
  its price ("€80"), the selection teal. Tap a night and tap or swipe across to another to
  select the nights between, while a finger that moves up or down scrolls the page; a bottom
  sheet sets price, Open/Block, minimum stay and a note and saves them in one press through the
  same ARI path, undo and push.
  - Stays are bars across their nights with the guest's name, in the colour of the channel, from
    the middle of the day of arrival to the middle of the day of departure; a bar opens the
    reservation. Nights closed by hand, by an owner or by another site's calendar are hatched with
    the reason. Below the month stands who stays, with dates and channel: the next eight, then all.
  - A listing with several room types has a button for each. A room type with several rooms keeps
    a night on sale, and editable, until the last room is gone, and its tile says how many are
    left. (Before, one sold room of six turned the night into that one booking.)
  - The single-day close-out list (every listing's price, rooms
  left, minimum stay and sync state for one night, and "close this night" through the bulk
  path, confirmed in a dialog that names the night) stays one link away, and on a desktop the
  month is the "Month" view. Enter or Space on a night does what a tap does. With no view in
  the link the page shows a placeholder shaped by the device's user agent until the browser
  reports its width, and only then mounts the strip or the month, so no view loads nights it
  will not show.
- **CAL-10** Year view: twelve months of one listing from the current month, each night
  booked, part-booked, open or closed, each month with its occupancy on the books and its
  average price; nights in a season carry the season's colour. Tiles for occupancy over the
  next twelve months, revenue on the books, nights blocked by reason, seasons and price tips;
  a month opens the strip at that month.
- **CAL-11** Price tips are price changes waiting for a yes: the suggestions of smart pricing
  (§6.5) and what a pricing engine proposed through the rate import (open
  `rate_import_pending` alerts from §6.5b). The calendar counts them and links to the review;
  with none it says so and says where they would come from.

## 6.3 Bulk update

The workhorse for seasonal work, reachable from the calendar toolbar.

Inputs: date range · weekday filter (`mo`–`su`, mapping directly to the Channex
`days` parameter) · room types / rate plans (with "all", "derived included"
toggles) · operations.

Operations: set rate · adjust by % or amount (with rounding rules) · set/clear
min-stay family · set/clear CTA/CTD · stop-sell / open · set availability offset ·
apply a saved template.

Requirements:

- **BULK-1** Mandatory **dry-run preview**: affected cell count, before/after
  samples, and a warning when the blast radius exceeds a threshold.
- **BULK-2** Every bulk operation is one atomic, reversible, audited job with a
  single-click "undo this operation".
- **BULK-3** Progress is streamed; partial failures are itemised and retryable.
- **BULK-4** Guard rails block obviously wrong input (price 100× the 90-day
  median, negative rate, range beyond the horizon) with an explicit override that
  is logged.
- **BULK-5** Optional four-eyes approval above a configurable blast radius
  ([02 §2.6](./02-personas-and-rbac.md#26-authentication-and-step-up)).

## 6.4 Restrictions and availability rules

Full coverage of what Channex accepts: `min_stay`, `min_stay_arrival`,
`min_stay_through`, `max_stay`, `closed_to_arrival`, `closed_to_departure`,
`stop_sell`. Read-only fields (`availability_offset`, `max_availability`) are
displayed but never editable.

**Taking a rule away is a value, not a blank.** Channex refuses an empty value and reads a maximum
stay of 0 as no maximum, so a cleared rule is stored and sent as what it means: minimum stay 1,
maximum stay 0, not closed. A cleared minimum for arriving or for staying through follows the
minimum stay again. A night that merely forgot its rule would keep it on every channel. The panel,
the bulk update, the undo and the API (`null` clears) all go through the same place.

Plus native **availability rules** mirroring the Channex collection: keep-N-back,
cut-off days, release windows. Each rule has a plain-language summary
("Hold 1 room back per type inside 3 days of arrival") because opaque rules are
how properties end up with mystery inventory.

## 6.5 Smart pricing (rule-based revenue management)

**Personas:** the `revenue_manager` of [spec 02](./02-personas-and-rbac.md), and the
owner-operator who prices by hand.

Deterministic and inspectable, not a black box. A price is a sum the manager can read: the
base price, then a short list of steps, each with its percentage and its amount, and the
amounts always add up to the price. The established tools keep their working in a tooltip,
and overlapping rules are what their users call confusing
([research](../research/2026-12-competitor-landscape.md)); here the sum is the page.

It uses the account's own bookings and calendar. It has no market data and never says it
does; an engine that has some comes in through the rate import (§6.5b).

**The sum**, in this order (`packages/core/src/smart-pricing`):

| Step | What it does | Default ("balanced") |
|---|---|---|
| Base | The price of a normal weeknight | read from the listing's own bookings |
| Month, weekday | How much more or less than the base | read from the listing's own bookings |
| Event | A named range of nights (a festival, a long weekend), with its own minimum stay | none |
| Demand | Nights around this one are booked more or less than usual this far ahead | up to +25 % / −12 % |
| Far out | Nights far away hold a little extra | +5 % after 180 days |
| Last minute | Comes down a little more each day | up to −25 % in the last 14 days |
| Gap | A short hole between two bookings (only where the room type has one room) | −15 %, up to 2 nights |
| Rounding | Whole units, fives, or a price ending in 9 | whole units |
| Minimum / maximum | The price never leaves the limits, and says so when a limit decided it | read from bookings |

- Premiums add up. Of the discounts (last minute, gap, slow demand) **only the largest is
  taken**, the convention PriceLabs users already know; the others are listed as not used.
- "Usual" is this listing's own booking pace: the share of rooms booked at each lead time over
  the last year. Under 60 past nights it is the account's, and with less than that the demand
  step is left out rather than guessed.
- A gap shorter than the minimum stay can never be booked, so the minimum stay is shortened to
  fit it. The engine remembers the usual one and puts it back when the gap is gone.
- A goal (fill more nights, balanced, hold my price) fills in the numbers in one step; every
  number stays visible and can be changed.

**Modes.** *Off* leaves the calendar alone. *Suggest* (the default) lists every change and
writes nothing. *Automatic* writes them at once, every night at 02:50 UTC, and after every
booking, change or cancellation.

- **YR-1** Prices are worked out on a schedule and after every booking revision
  (`smart_pricing.nightly`, `smart_pricing.property`), for the next 365 nights. The calendar's
  night panel links to the sum ("Why this price?"), and the sum used for a written price is
  kept (`smart_price_night`).
- **YR-2** Guard rails are absolute. The listing's own minimum and maximum are part of the sum.
  The property's price limits (§6.5b RI-3) are a second fence: a price outside them is refused
  with its reason, never bent.
- **YR-3** **Looking back**: the last 90 nights next to what these rules would have asked. What
  sold and what stayed empty is what happened; the rules' price is what they would have asked.
  The page never turns this into a revenue promise.
- **YR-4** **Suggest first**: suggestions are applied one by one, by ticked nights, or all at
  once, for one listing or many.
- **YR-5** A price typed by hand after automatic took over is kept until it is handed back
  ("Use the smart price again"). So is a night put back by an undo.
- **YR-6** The property's automation switch stops it. It also stands down while the property's
  rate import applies by itself: two engines on the same nights undo each other.
- **YR-7** Every automatic run is one reversible bulk operation (BULK-1/2) and one audit entry
  by the actor `automation: smart_pricing` with the version of the settings it used.

**Pages.** *Calendar → Smart pricing* lists every listing with its mode, limits, the next 30
nights now and with the rules, and the nights waiting for a yes; ticked listings are applied or
switched together, and "Set up" reads first numbers for every listing from its own prices, as
suggestions. The *studio* of a listing recalculates in the browser while a number moves: the
chart of the calendar's price against the smart one, the sum for the selected night, the
changes, the look back, and the rules as sentences with the numbers in them. Rules can be
copied to other listings; prices, limits and the mode stay each one's own.

**API and assistant.** `list_price_suggestions`, `explain_price`, `apply_price_suggestions`
and `set_smart_pricing` ([04 §4.7a](./04-architecture.md)) return the same sentences as the
console, so an assistant repeats the reasons instead of inventing some.

Acceptance: a listing with a year of bookings is set up in one step without typing a number;
the lines of any price add up to it exactly; applying and undoing 300 nights leaves the
calendar as it was; a hand-typed New Year price is still there after the nightly run; a night
between two bookings can be booked without anybody touching the minimum stay.

Not built: conditions a manager writes themselves ("if occupancy is over 80 % and it is a
Friday"), and occupancy targets per month.

## 6.5b Rate import (an external pricing engine)

**Persona:** the `revenue_manager` of [spec 02](./02-personas-and-rbac.md); the
`property_manager` of a small portfolio.

PriceLabs and Wheelhouse are the integrations hosts ask for most
([research](../research/2026-09-competitors.md), gap 6). Rather than reimplement anyone's
revenue model, prices computed elsewhere come in through one port and are treated as a
**proposal**, not an instruction: local state stays authoritative (rule 6), and an import
goes through the same guard rails, dry run, undo and push path as a bulk edit.

- **RI-1 One port.** `RateImportProvider.fetchRates({ propertyRef, from, to })` returns a
  price (and optionally a minimum stay) per night per listing. A vendor's HTTP client is a
  plugin; the CSV reader needs no vendor at all and is what most properties actually use,
  since every engine exports one and §6.7 already promised it. Column names are matched by
  alias, money is read as minor units (rule 4) in both European and Anglo notation, and
  every unusable line is reported with its number instead of being skipped quietly.
- **RI-2 The engine's listings are mapped, never guessed.** A listing reference the
  property has no rate plan for is reported as unmapped, and a dry run is where the manager
  discovers and fixes it.
- **RI-3 Guard rails are absolute (YR-2).** Floor, ceiling and largest allowed move are
  per property. A recommendation outside them is refused **with its reason**, never clamped
  into something plausible; applying it anyway is an explicit override, recorded as a
  warning on the operation.
- **RI-4 Hand edits win (YR-5).** A night a person priced is left alone for the configured
  hold (default 48 h). Every `rate_day.source` that is not one of ours counts as a hand
  edit, so a new automated writer must be added to `AUTOMATED_RATE_SOURCES` or it will
  fight itself.
- **RI-5 Shadow mode is the default (YR-4).** A scheduled pull records what it would change
  and raises one `rate_import_pending` alert linking to the page; a human applies it. Only
  an explicit "apply without review" writes straight through.
- **RI-6 Nothing is unrecoverable.** An applied import is one reversible operation: the
  plan's inverse restores every night exactly, and the import is pushed to channels by the
  ordinary ARI queue, marked `source = rate_import` so the calendar says where the price
  came from.

**The page** leads with where prices come from and when (source, last import and how many
nights it changed, nights set by hand that imports leave alone, the next nightly pull at
02:40 UTC, shown in the property's time zone), then the price limits (minimum / maximum) per rate plan with today's price and its source, the future nights
priced outside the rails, the CSV import, and the connector (engine, listing ID, schedule,
default floor and ceiling in the property currency, largest move, hold, apply without review).

Acceptance: a PriceLabs CSV moves 90 nights in one dry run and one apply; a price below the
floor is named and refused rather than sold; last night's hand-typed New Year price is still
there after the morning pull.

## 6.6 Promotions and pricing tools

**Persona:** the `revenue_manager` and the owner-operator who prices by hand (spec 02).

- **Seasons** — named night ranges (inclusive of both ends, never overlapping inside one
  season) on a listing or the whole organization. **Shipped:** added and removed from the
  year view, which outlines their nights and shows what each actually charges, read from the
  nights themselves: the median weeknight and Friday–Saturday price and the most common
  minimum stay. Not stored next to the season, so they never disagree with the calendar.
- **Pricing & availability** (the calendar's gear) — one page per base rate plan:
  base and weekend price, minimum and maximum nights, each applied to every future night
  through a dry run, as one reversible bulk operation (BULK-1/2); the price-tips mode
  (suggest / apply within the rails / off) and the floor and ceiling, which are the rate
  import's own settings (§6.5b); derived plans; check-in and check-out days and the
  availability rules read from the nights; taxes; channel connections; promo codes.
- **Channel markup** — what is added on one channel so that its fee does not come out of the
  host's price. §6.6a.
- **Length-of-stay and early-bird / last-minute discounts** — kept with the property in basis
  points and counted on the host's own booking site ([10 BE-12](./10-booking-engine.md#105-direct-only-commercial-tools)).
  Channels have discounts of their own, with rules of their own; those stay on the channel, and
  the page says so.
- **Rate templates** — saved value patterns ("Summer weekday", "Christmas") that
  can be applied to any range. Not built.
- **Rate parity view** — a per-channel table of the effective price after
  connection-level and mapping-level `derived_option` modifiers, so a manager can
  see what each OTA will actually display. Parity mistakes are expensive; they
  deserve a screen. The night card (CAL-2) and the table of §6.6a, which shows a typical
  night per listing and channel, are its first pieces; a table by date is not built.

## 6.6a Prices on each channel

**Personas:** the owner-operator who wants the same money for a night wherever it is booked, and
the `revenue_manager` who has to explain the numbers (spec 02).

A channel keeps a part of what the guest pays. *Channels → Prices* (`/channels/prices`) shows for
every connected channel what it keeps, what the host adds there, and for one typical night who gets
which part; below it a table with every listing, its own percentage per channel, what its guest
pays and what is left.

- **The fee is a part of the raised price.** Adding 15.5 % does not cover a fee of 15.5 %: the
  channel takes it from the raised price. `markupToKeep(fee)` = fee ÷ (1 − fee), rounded up, so
  15.5 % needs 18.35 %. The page says it in one sentence and offers it as one button, "Add 18.35 %
  and keep your price".
- **What a channel keeps is measured**, on the commissions of the account's own bookings of the
  last 180 days, with the number of bookings beside it. Without any the host types it; a typed fee
  counts instead of the measured one and can be taken back (`organization.settings.channel_fee_bps`).
- **What stands on the channel is what was sent, never the wish.** `property.settings.pricing.markupBps`
  is what the host wants; `channel_connection.sent_markup_bps` is what the provider confirmed. The
  two are a desired/synced pair like an ARI cell (rule 6). Every place that shows "what the guest
  sees on Airbnb" (the night card, the night panel, the booking site's comparison) reads what was
  sent. A cell reads *On Airbnb since 18 Dec*, *Sending*, *Refused by Airbnb: <its words>* with
  *Try again*, *Sent once the listing sells there*, or *Saved, never sent*.
- **Sending.** `channel.prices` in the outbox and a sweep every ten minutes run
  `pushChannelPrices`: the provider's channel is read, only the `derived_option.rate` rule of our
  own mappings is changed, and the whole `rate_plans` set goes back in one update, because Channex
  replaces it as a whole. One account channel (Airbnb) that serves several listings gets one update.
  A mapping the channel does not hold is not counted as sent. A refusal is kept with the
  channel's words and is not repeated until the number changes or the host asks; an outage is
  retried by the sweep. A refusal also opens the P2 event `markup_refused` on the health board.
  Channex applies the rule itself with the exact percentage, so the prices shown here are to the
  cent, without any rounding of our own. Activating, resuming and re-mapping a connection carry the
  markup in the same call. The request follows the vendored Channex pages and is held by contract
  tests; it has not run against a live Channex account yet.
- **A number saved before this existed is never sent by itself.** Until December 2026 the page
  asked hosts to type the same markup into the channel's extranet. `sent_markup_bps = null` marks
  such a connection; sending its number would add the fee twice, so it stands as *Saved, never sent*
  with a note above the page, until the host saves or confirms it.
- **Bookings already made keep their price**, and so do the calendar and the host's own site. Prices
  read back from Airbnb by the import are written without the markup the property adds there.
- **For the assistant and scripts:** `get_channel_prices`, `set_channel_markup`
  ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).

Not built: another markup per season or weekday, a fixed amount instead of a percentage, and
changing the discounts a channel gives itself.

## 6.7 Import, export and the rolling horizon

- CSV/XLSX import of rates and restrictions with column mapping, validation report,
  and dry run before commit. Realistically, most properties arrive with a
  spreadsheet. **Shipped for rates in §6.5b**; restrictions beyond minimum stay, and XLSX,
  are still to come.
- Export of any calendar view, plus an iCal feed of the closed nights of each property. Reading other
  sites' calendars, and the address each of them gets, are §6.7a.
- **Rolling horizon job** extends the seeded date range daily so the far edge never
  runs out; new dates inherit from the same weekday pattern of the prior year, or a
  configured default, and are pushed like any other change.

## 6.7a Calendar links with sites that have no connection

*Personas: the owner-operator who also sells on a site Channex does not cover, or who keeps a
family calendar in Google, and the `reservations_agent` who answers for every double booking
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)). Status: shipped, 2026-12.*

Many sites share a calendar and nothing else. *Channels → Calendar links* (`/channels/calendars`)
reads theirs and gives them ours. A calendar is a slow and wordless thing: it says which nights are
gone, sometimes who has them, and never when that happened. So a link is judged, not copied, and
the page says what each entry means here.

**What one range of nights means** (pure, `planCalendar` in `core/calendar-links`):

| Outcome | When | What happens |
|---|---|---|
| *adds* | Nobody had these nights here. | They close here: a `UnitBlock` with the reason `calendar_link`, pushed to every channel like any other closed night. |
| *same* | It is the stay we already have: one the host typed in by hand, one that came through the channel's own connection, or our own closed nights coming back. | Nothing to open or close. |
| *clash* | A guest there and a guest here want the same nights. | Both count, and the alarm of [08 §8.11a](./08-operations-and-turnover.md#811a-double-bookings-and-the-way-out) goes off. |
| *left* | Nights the host closed on the site, when the host chose not to take those over. | They stay open here. |

- **LINK-1 Every ten minutes, and one direction at a time.** Each calendar is asked every ten
  minutes (`calendar.sweep` every two, for whoever's turn it is), with `ETag` and
  `If-Modified-Since`, so a site that has nothing new answers in a few bytes. Nights close as soon
  as they show up and open when the site's calendar no longer has them. Nobody opens them by hand
  here: they would close again ten minutes later. The *Blocks* page leaves them out and says where
  they come from.
- **LINK-2 The address is typed by a person and fetched by our server**, so it is checked twice:
  for what it says (http or https on the public internet, no user name or password, no port, no
  private name, not the page guests see), and for where every connection really leads, redirects
  included (`isPublicAddress`). Ten seconds, two megabytes, four redirects. Whoever has the address
  can read the stays, so it is sealed; only its host is shown.
- **LINK-3 Never open a night in silence.** Only whole calendars count: a file that stops in the
  middle, an error page or a sign-in page changes nothing. A calendar that had stays and suddenly
  has none is far more often a site with a problem than a host whose guests all cancelled in the
  same ten minutes, so its nights stay closed for an hour; the page says so and offers *That's
  right, open the nights*. When the address changes, the known nights stay closed until the new
  one has been read. What a reading leaves out (an entry without a night in it, dates that make no
  sense, a repeating entry) is counted on the page.
- **LINK-4 Judged again when a stay here changes.** The same entry can add nights today and be the
  same stay tomorrow, once the host has typed it in. Every `booking.revision_applied` judges the
  listing's calendars again without asking the site.
- **LINK-5 Nothing goes round in circles.** Each linked site gets an address of its own for our
  calendar, and the nights that site has taken itself are left out of it. Events we wrote are
  recognised by their id and ignored. A site that writes our closed nights into its own calendar
  shows them for hours after a cancellation here, so for 48 hours such a range closes nothing; only
  then does it count as closed for a reason of its own.
- **LINK-6 A calendar that cannot be read is a danger, not a detail.** The nights we know of stay
  closed. The page says what is wrong in words (*Vrbo has no calendar at this address. Copy it
  again, it may have changed*), the site is asked less and less often (every 10 minutes for an
  hour, every 30 for a day, then every two hours), and the team gets one notice: after an hour when
  the problem will not go away by itself, after three otherwise.
- **LINK-7 Say what the site does not say.** Airbnb and Vrbo have one word for a guest and another
  for a night the host closed; there the host can choose whether closed nights are taken over.
  Booking.com uses the same words for both, and most calendars say only *busy*. Such a range is
  called *taken*, never a guest, and it is held against the stays here by its dates and by when it
  first showed up.
- **LINK-8 A link has two directions and both are shown.** The page of a link says when we last
  read their calendar and when the site last fetched ours. *Vrbo hasn't read your calendar yet.
  Until it does, nights that are taken here can still be sold there.* Where to find and where to
  paste the addresses is written for Airbnb, Booking.com, Vrbo and Google in their own words, with
  how often each of them reads (every 3 hours at Airbnb, about every half hour at Vrbo, every
  couple of hours at Booking.com, by their help pages in December 2026).
- **LINK-9 Somebody sleeps there.** A guest from a linked calendar leaves a flat to clean, is on the
  portfolio calendar with the site's name and colour, and closes the hours around the stay for
  other guests' extras ([10 §10.5a](./10-booking-engine.md#105a-extras-around-a-stay)). What the site
  wrote may be a guest's name, so it is sealed, kept out of events and notices, and deleted 90 days
  after the stay, or after it disappeared from the calendar.

**Seen before it is saved.** *See what's in it* reads the calendar and says what would happen with
the same rules the reading runs: how many stays close their nights, how many are on the calendar
already, and which guests want nights that are taken here. Nothing is stored until the host saves.
A listing that is connected to the same channel for real is told that it needs no link.

**For the assistant and scripts:** `list_calendar_links`, `add_calendar_link`
([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).

*Admitted:* a calendar carries no price, no contact and no number of guests, so these nights count
as closed and not as sold in the reports ([11](./11-dashboards-and-analytics.md)). A listing with
several rooms can link a calendar per room type, not per room. Other sites read our calendar in
their own time, so a link makes double bookings rare and never impossible: that is what the alarm
is for.

## 6.7b Combined listings

*Personas: the owner-operator who rents out a whole house and its floors, and the
`property_manager` of a guesthouse with a family suite made of two rooms. Status: shipped, 2026-12.*

One house can be sold in more than one way. *Properties → Combined listings*
(`/properties/combined`) says which listing is the whole place and what it is made of
(`room_type_part`), and from then on no bed can be sold twice through two of them.

- **COMB-1** A stay in the whole takes its parts, and a stay in any part takes the whole. A part
  with several rooms gives as many as the whole needs. This is INV-2 with more to count
  (`availableOn`, pure, property-tested); it runs in the one function that writes availability, so a
  booking, a closed night, a hold at the checkout and a calendar link all behave the same, on every
  channel.
- **COMB-2** One level only: a listing that has parts cannot be a part. Two wholes can share a part.
- **COMB-3 Seen before it is saved.** The page says which nights close, which open again, and which
  double bookings come to light: two stays that were on the calendar all along, where nobody could
  see that they want the same bed. Saving with one of those leads straight to the way out
  ([08 §8.11a](./08-operations-and-turnover.md#811a-double-bookings-and-the-way-out)). Prices stay as
  they are; each listing keeps its own.
- **COMB-4** The calendar says why a night is closed (*Cliff Villa, Ground Floor is taken*) instead
  of leaving a gap, and the clean after a stay is planned to be ready for whoever comes next under
  any listing of the same house.
- **COMB-5** Taking a combination apart opens the nights that were closed because of the other
  listings, and no others.

**For the assistant and scripts:** `list_combined_listings`, `set_combined_listing` (it can be asked
what would change without changing it).

*Admitted:* the reports count every listing as a room of its own, so the occupancy of a house that is
sold both ways reads lower than it is, and the price of the whole is not worked out from its parts.

## 6.8 Acceptance criteria

- A revenue manager can change a weekend price for 3 rate plans across 12 weeks in
  under 30 seconds, see a dry run first, and undo it in one click.
- Availability visibly and automatically decrements within seconds of a booking
  arriving, with no manual step.
- A derived plan can never be edited directly, and always reflects its parent.
- Every cell can answer "who set this, when, and is it live?" without leaving the
  calendar.
- A night booked on a site that only shares a calendar is closed on every channel within ten
  minutes, and a site that answers with an error never opens one.
- A house sold whole and by the floor cannot be booked twice through two of its listings.
