# 06 — Inventory, Rates & the Calendar

**Status:** `accepted` (2026-09-02) — implemented in M2: property wizard with `kind`, templates, clone and CSV import; derived plans recomputed in the same transaction as the parent edit; the portfolio grid (virtualised rows and columns, keyboard editing, range toolbar, `expected_version` conflicts, server-backed undo, SSE cell states); bulk update with mandatory dry run and inverse-operation undo; rolling 730-day horizon. The year view, seasons and the Pricing & availability page shipped in November 2026 (CAL-10, CAL-11, §6.6). Price rules with a live preview and "why this price" on every night (§6.5), the same rooms under several names (§6.2a) and double bookings with a way out (§6.2b) shipped in December 2026. Not yet built: presence avatars (CAL-6), history popover UI (the audit-backed endpoint exists) and promotions sent to the channels (§6.6). The mobile day view (CAL-9) and rate import (§6.5b) shipped after v1.0.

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
  another range, even on another listing) → a panel beside the strip for the selection, always
  in view with the nights it changes and named after them ("Alfama Loft · 16–18 Nov, 3 nights ·
  Mon, Tue, Wed"). It opens when the mouse lets go, so no night moves under a drag, and the
  strip scrolls to keep the selection visible. In sight: price per night with what the old
  price was and what each connected OTA shows after its markup, why the price rules set it and
  "Keep my price" (§6.5), Open/Block, minimum and maximum nights and a private note. Under
  "More settings": where to apply it (the selection, every base plan of these listings, or
  every listing on screen), the weekdays a guest may check in on (an unticked weekday writes
  `closedToArrival` on those nights), check-out closure and a percentage change that previews
  before it applies (BULK-1). One "Save N nights" press, always in reach at the foot of the
  panel, writes only what was touched, as one undo entry. No dialogs. On a phone the panel is a
  sheet. A right-click on a night opens the same verbs as a menu (set price, block, open,
  minimum stay, keep this price, private note, new reservation on these dates, copy price,
  paste to selection), and one key each does the same: `P`, `B`, `O`, `M`, `K`, `N`, `R`,
  `⌘C`, `⌘V`; `T` jumps to tonight; with no night focused `←`/`→` move the
  strip a week, `1`–`4` pick 14/30/60/90 nights and `Y` opens the year. These keys act only
  while the strip has focus, never from the window (WCAG 2.1.4); `↓` enters the strip on
  tonight, `Shift+F10` or the menu key opens the menu with its first verb focused, and a click
  on a day header selects that night on every listing. The strip is an ARIA grid: each night is
  named in full ("Sea View · Standard · Tue 24 Dec · €120 · raised by price rules · Sent ·
  Note: …") and its sync state is a shape as well as a colour. The night card also shows beside
  the night the keyboard is on, and stays while the pointer is over it (WCAG 1.4.13). Hovering
  a night shows a card: your price and, when the price rules had a say, the price before them
  and what each rule did; what guests see on each connected OTA (markup and rounding from §6.6)
  and direct; the minimum stay and the rule behind it, any closure, the sync state and the
  private note. The toolbar carries Timeline/Month/Year, the range, a property and group
  filter, Today, the price tips, the gear to Pricing & availability and `?`; a "Tricks that
  save you clicks" card lists every one of these, and a toast after each save names the nights
  and the channels told, with Undo and ⌘Z. Undo is offered only for what it can take back.
- **CAL-2a** Rows follow the portfolio shape: a listing with one room type and one base
  plan is one row carrying its cover photo (first library photo, else the photo an import
  brought), its title and a subtitle (city · plan · rooms); its derived plans fold under a
  "+N" button. A row of several rooms shows "N left" under each price. Bookings are bars
  across their nights, coloured by channel (Airbnb, Booking.com, Vrbo, Expedia, Direct) and
  labelled with the guest and the channel; a bar opens the reservation, and its name stays in view
  while a long stay scrolls. Owner and maintenance blocks and stop-sold nights are hatched with the
  reason. Hotels keep property → room type → rate plan rows. Bars need `booking:read`; without it
  the strip still shows prices.
- **CAL-2c** Nights that are gone because the place was sold under another name (§6.2a) carry a
  dashed bar that says through what and for whom ("The whole house · Clara Costa") and opens that
  reservation. Two guests who want the same nights lie one above the other, both ringed in red
  (§6.2b), never one hidden behind the other. A free run between two stays that is shorter than its
  minimum stay is marked as a gap nobody can book; the free time before the first stay on screen
  is only a gap when that stay is really preceded by another.
- **CAL-2d** A stay can be dragged onto another listing with a mouse or a pen. While it is held,
  its nights are drawn where they would go, green on a place that is free and red on one that is
  not, and Escape puts it down again. Letting go opens the "Move" page with that place chosen
  ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)): dragging never moves anybody by
  itself. The keyboard and a finger have the same through "Move the stay" in the night's menu.
- **CAL-2e** In a language written from right to left the strip, the month, the year and the day
  view run from right to left too: tonight is at the right, `←` goes on in time, and the arrows on
  the buttons point the way the calendar moves.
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
- **CAL-8** Every cell exposes a history popover: value, actor, surface, timestamp,
  and the sync result — sourced from the audit log.
- **CAL-9** Mobile: a phone opens one listing's month, not the strip: a tile per night with
  its price ("€80"), booked nights dark, the selection teal. Tap a night and tap or swipe to
  another to select the nights between; a bottom sheet sets price, Open/Block, minimum stay
  and a note and saves them in one press through the same ARI path, undo and push. A booked
  night opens its reservation. A listing with several kinds of room shows one of them at a time,
  chosen above the month: each night says how many are left, a night is "booked" only when the
  last one is, and the sheet of a night lists who sleeps there. The single-day close-out list (every listing's price, rooms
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
- **CAL-11** Price tips are what is proposed and not applied: the changes the price rules
  suggest on listings that only take suggestions (§6.5) and what a pricing engine sent (open
  `rate_import_pending` alerts from §6.5b). The calendar counts them and links to the review;
  with none it says so and links to the page where price rules are set up.

### 6.2a The same rooms under several names

Personas: `property_manager`, the owner-operator. A villa is sold whole and as two flats; a
guesthouse is sold by the room and as one house for a wedding. Every channel sees separate
listings, and none of them knows the others.

A room type can be **made of** others (`room_type_part`: whole, part, how many of the part one
whole takes), in the same property or across listings. From then on:

- **SHR-1 One sale closes everything it uses, both ways.** Selling the whole takes each part;
  selling a part closes the whole. A whole can itself be a part (villa → floor → room), up to
  every level at once. The rule is one pure function (`sharedAvailability` in core): a type can be
  sold as long as it, and everything it is made of, exists often enough, whichever way those were
  sold. Rooms next to each other do not close each other.
- **SHR-2 Nights know why they are gone.** `availability_day.taken` is how many more would be for
  sale had nothing it shares rooms with been sold; the calendar names the stay behind it (CAL-2c). A
  night is gone while its reservation stands and its guests are expected: one that nobody came for
  is for sale again ([08 §8.4c](./08-operations-and-turnover.md#84c-a-guest-who-never-came)).
- **SHR-3 What cannot work is refused with the reason**: a unit that is part of itself, a circle, a
  part named twice, a whole that needs more of something than there is.
- **SHR-4 You see it before you save it.** "Combined listings" (under Properties) shows, while you
  tick the parts, which nights would close or open on which listing in the next 90 days and every
  guest who would then be booked twice, computed by doing it and rolling it back. Listings at one
  address that are not combined are pointed out.
- **SHR-5 Cleaning follows the rooms.** A guest leaving a flat and a party arriving for the villa
  the same day is a same-day changeover ([08 OPS-1](./08-operations-and-turnover.md#86-the-turnover-board)).
- **SHR-6 It is counted again every night** (`availability.recount`): each place from today to the
  end of its calendar, one transaction per place, writing only nights that turn out different. It
  should find nothing and logs a warning when it does.

In numbers a house made only of rooms of its own property is another way to sell rooms that are
counted already: a night in it counts as the seven rooms it is, so occupancy never passes 100% and
the average price stays the price of a room. A whole with a part that is listed elsewhere is a
listing of its own and counts as itself ([11 §11.1](./11-dashboards-and-analytics.md#111-kpi-dictionary)).

### 6.2b Double bookings

Personas: `property_manager`, `reservations_agent`. Two channels can sell the same night within
seconds of each other. We cannot prevent it, so we say it at once and make the way out short.

- **DBL-1 Known the moment it happens.** Whatever changes availability (a booking, a block, a unit
  out of order, a combination) looks for double bookings in the same transaction and raises
  `double_booking` (sold more often than there are rooms) or `booked_while_closed` (sold, and the
  room is out of use). The alert closes by itself when it is solved
  ([11 §11.4](./11-dashboards-and-analytics.md#114-alerts-and-anomalies)).
- **DBL-2 One problem, not one per night.** Shortages that have a stay in common are one double
  booking, with its nights and everybody who wants the rooms, through whichever listing they booked.
- **DBL-3 The host chooses whom to move.** The page shows the guests side by side with who booked
  first and on which channel, and says for each whether moving that one alone solves it
  (`solvedBy`, worked out with everybody who is around on those nights).
- **DBL-4 One press leads to the way out**: the "Move" page of
  [08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay) with the free places, the likely
  one first. Or "It is fine, leave it" (two families who share a house): the alert is acknowledged,
  the reservation says that the team accepted it, and it speaks up again only if the stays change.
- **DBL-5** A guest at the checkout whose room is only held is not a double booking.

The API and AI tools are `list_double_bookings`, `find_other_places`, `move_reservation` and
`combine_listings` ([04 §4.7a](./04-architecture.md)).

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

**Taking a restriction away is a value, not a gap.** Channex keeps what it is not told
about and refuses `null`, so "no maximum stay" is stored and sent as `max_stay: 0`, and "no
minimum" as `1` (`NO_RESTRICTION`, `stated`). That holds for an edit on the calendar, for a bulk
change, for the API (where `null` is accepted and means the same) and for undoing a first
maximum. A night on which nobody ever set a maximum holds no value at all: then the nightly
comparison has no opinion about one that exists on the channel.

Plus native **availability rules** mirroring the Channex collection: keep-N-back,
cut-off days, release windows. Each rule has a plain-language summary
("Hold 1 room back per type inside 3 days of arrival") because opaque rules are
how properties end up with mystery inventory.

## 6.5 Price rules (yield rules)

**Personas:** the owner-operator who prices by hand today, and the `revenue_manager` of
[spec 02](./02-personas-and-rbac.md). Called "Price rules" on screen, `yield_rule` in the code,
the permissions and the audit log.

Deterministic and inspectable, not a black box. Every tool that raises and lowers prices gets the
same complaint: a price changed and nobody can say why
([research](../research/2026-12-competitors-version-a.md) §4). So a rule is one sentence, a price
is a sum anybody can check, and a person's price is never quietly replaced.

**A rule** is a name, one condition, one action and the listings it applies to (all of them, or
chosen ones):

| Condition | Says | Ready-made rule |
|---|---|---|
| `dates` | nights from one date to another, every year or once | High season: +25%, at least 3 nights |
| `weekday` | certain nights of the week | Weekends: Friday and Saturday +12% |
| `lead_time` | nights at least or at most N days away | Last minute: −15% within 5 days, 1 night accepted. Far ahead: +8% from 120 days |
| `occupancy` | how full: this property that night, this property the week around it, or every listing in the same city | Filling up: +10% from 75%. Quiet weeks: −10% under 30% |
| `gap` | free nights stuck between two bookings, at most N | Gaps between bookings: −5%, any stay that fits the gap |

Every condition but `dates` can be limited to a stretch of the year. The action is a percentage
(−90% to +300%), and optionally a minimum stay: at least N nights, or down to N nights.

**One rule of each kind counts on a night, the most precise one.** A rule for chosen listings
wins over one for all of them; then the narrower condition wins ("within 3 days" over "within 14
days", two weeks of August over the summer). There are no priority numbers to keep in order.
Different kinds add up in one fixed order: dates, weekday, lead time, occupancy, gap.

**A price is always computed from the night's own price**, never from the price a rule set
before, so running the rules twice changes nothing. `rate_day.rules` keeps the night's own price
and minimum stay, one step per rule, and the limit that stopped them. The editor says when another
rule counts instead of the one being written.

- **YR-1** The rules run on their own: `yield.evaluate` looks every five minutes for listings
  where something they read has changed (a booking, a cancellation, a block, a price, a rule) and
  once for every listing when its day turns. A listing whose neighbours in the same city fill up
  is due as well when a rule looks at the city. Saving a rule, a mode or a limit runs them at once.
- **YR-2** Limits are absolute: a lowest and a highest price per rate plan, and the largest
  change from the night's own price that the listing allows. A rule stops there and the night says
  so. A limit stops a move, it never causes one: a night already below the lowest price is not
  raised by a discount.
- **YR-3** **Looking back.** A listing's page prices its last 90 days as the rules would have,
  each sold night with what was known when it was booked, and shows the difference in money. It
  assumes the same guests would have booked and says so; empty nights are counted, never priced.
- **YR-4** **Suggestions first.** Each listing is Off, Suggest or Automatic. Suggest is where the
  switch starts: the rules work out every change and write none. The listing's page sums them up
  per reason ("Weekends +12% · 44 nights · €130 to €152"), with a chart of the year, and one button
  puts them on sale; "Keep mine" takes a stretch of nights out. The rule editor draws the same
  chart while the rule is being written, on a listing of the host's choice.
- **YR-5** **A person's price wins.** A price set by hand becomes the night's own price and is left
  alone for the hold (48 hours by default, a setting; never changed is an option). "Keep my price"
  on the calendar, in the panel, the menu or with `K`, keeps it for good, from the rules and from
  an imported price list, until somebody lets the rules back in.
- **YR-6** The switch: a listing set to Off can get every night's own price back in one press, or
  keep the prices on sale as its own.
- **YR-7** Every run is one reversible operation through the ordinary path (local cells, derived
  plans, push, inverse) and an audit entry naming the rules and their versions, with an
  `automation` actor when nobody pressed the button. The page lists the latest runs, each with
  Undo; undoing a run puts that listing on Suggest, or the next run would only do it again.

**On the calendar** every night the rules changed carries an arrow up or down, every kept night a
lock, and the night card reads the sum aloud: "Your price €136. Before price rules €121. Weekends
+12%." Permissions: `yield_rule:read|create|update|delete` for the rules and the limits,
`yield_rule:execute` to switch a listing, put suggestions on sale or undo a run, and
`ari:update_rate` to keep a price.

Acceptance: a rule from a ready-made card to a live preview takes one press and to a saved rule two;
a booking that leaves two free nights between stays lowers them within five minutes and accepts two
nights; a price typed by hand is still there after the next run; undoing a run restores every night
exactly, derived plans included.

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
  alias (a rate plan's name serves as the listing), commas, semicolons and tabs separate them, and
  every unusable line is reported with its number and what is wrong with it: no date, no price, not a
  date, not a price, not a number of nights, or a night that was there already.
  Money is read in **the property's currency** by the one reader of typed amounts
  (`parseAmount`, [14 §14.8](./14-tech-stack.md#148-engineering-standards)): "1.200,00" and "1,200.00" are the same price, 12000 is twelve
  thousand yen, and 120.500 is a hundred and twenty dinars and a half.
- **RI-2 The engine's listings are mapped, never guessed.** A listing reference the
  property has no rate plan for is reported as unmapped, and a dry run is where the manager
  discovers and fixes it. Only what cannot be mistaken is matched without asking: the match a person
  made before, the only plan with that id, name or room ("Double room / Standard"), or the only plan
  there is for a file about one listing. Matching changes nothing else of the settings.
- **RI-3 Guard rails are absolute (YR-2).** Floor, ceiling and largest allowed move are
  per property. A recommendation outside them is refused **with its reason**, never clamped
  into something plausible; applying it anyway is an explicit override, recorded as a
  warning on the operation. A price the night has already is not a change, whatever the limits say.
- **RI-4 Hand edits win (YR-5).** A night a person priced is left alone for the configured
  hold (default 48 h). Every `rate_day.source` that is not one of ours counts as a hand
  edit, so a new automated writer must be added to `AUTOMATED_RATE_SOURCES` or it will
  fight itself. A person who uploads a file may say that it replaces them, and sees how many nights
  that is about first. An undo gives back who wrote the night too: taking an import back is not a
  price of its own, so the corrected file finds the nights as they were.
- **RI-5 Shadow mode is the default (YR-4).** A scheduled pull records what it would change
  and raises one `rate_import_pending` alert linking to the page; a human applies it. Only
  an explicit "apply without review" writes straight through.
- **RI-6 Nothing is unrecoverable.** An applied import is one reversible operation: the
  plan's inverse restores every night exactly, and the import is pushed to channels by the
  ordinary ARI queue, marked `source = rate_import` so the calendar says where the price
  came from.

**The page** leads with where prices come from and when (source, last import and how many
nights it changed, nights set by hand that imports leave alone, the next nightly pull at
02:40 UTC, shown in the property's time zone), then the price limits (minimum / maximum) per rate plan,
named by its room where there are several, with today's price and its source, the future nights
priced outside the rails, the file, and the import settings (engine, default floor and ceiling in the
property currency, largest move, hold; listing ID, schedule and apply without review only for an
engine that is asked every night). An engine nobody has installed a connection for is said to be so.

**The file** is chosen or pasted, and nothing is written that was not shown first: the columns that
were read, the lines that were not and why, each night's price now and next, the prices outside the
limits with the limit they break, the nights that keep a price set by hand, and the nights beyond the
calendar. Touching the file or an answer starts again. What was written can be undone there.

It is read as its spreadsheet wrote it. Cells are separated by whatever separates the first row
(comma, semicolon or tab; `sep=;` on top is understood), so in a file with semicolons "210,50" is one
price. The columns may be named in English, French, Spanish, Portuguese, Italian, German, Dutch or
Arabic. A night is written 2026-10-26, 26.10.2026, or 26/10/2026 and 10/26/2026 once one night of the
file goes past the twelfth and so shows which number is the day; when none does, each line is named
with the two days it could mean.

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
- **Channel markup and rounding** — basis points per OTA (Airbnb, Booking.com, Vrbo,
  Expedia), kept in `property.settings.pricing`, and how a marked-up price is rounded (up to
  the next unit, the next five, or not at all; up so a guest never sees less than the local
  price). The calendar shows what each guest sees. Pushing the markup to the channel as the
  mapping's `derived_option` is not built yet; the page says so.
- **Length-of-stay and early-bird / last-minute discounts** — stored with the property in
  basis points. Sending them as each channel's own discount type, or as derived plans, is not
  built yet; today they change no price, and the page says so.
- **Rate templates** — saved value patterns ("Summer weekday", "Christmas") that
  can be applied to any range. Not built.
- **Rate parity view** — a per-channel table of the effective price after
  connection-level and mapping-level `derived_option` modifiers, so a manager can
  see what each OTA will actually display. Parity mistakes are expensive; they
  deserve a screen. The night card (CAL-2) is its first piece.

## 6.7 Import, export and the rolling horizon

- CSV/XLSX import of rates and restrictions with column mapping, validation report,
  and dry run before commit. Realistically, most properties arrive with a
  spreadsheet. **Shipped for rates in §6.5b** (what a file may hold: RI-1); restrictions beyond minimum stay, and XLSX,
  are still to come.
- Export of any calendar view, plus an iCal feed per room type for owners.
- **Rolling horizon job** extends the seeded date range daily so the far edge never
  runs out; new dates inherit from the same weekday pattern of the prior year, or a
  configured default, and are pushed like any other change.

## 6.8 Acceptance criteria

- A revenue manager can change a weekend price for 3 rate plans across 12 weeks in
  under 30 seconds, see a dry run first, and undo it in one click.
- Availability visibly and automatically decrements within seconds of a booking
  arriving, with no manual step.
- A derived plan can never be edited directly, and always reflects its parent.
- Every cell can answer "who set this, when, and is it live?" without leaving the
  calendar.
