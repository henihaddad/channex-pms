# 06 — Inventory, Rates & the Calendar

**Status:** `accepted` (2026-09-02) — implemented in M2: property wizard with `kind`, templates, clone and CSV import; derived plans recomputed in the same transaction as the parent edit; the portfolio grid (virtualised rows and columns, keyboard editing, range toolbar, `expected_version` conflicts, server-backed undo, SSE cell states); bulk update with mandatory dry run and inverse-operation undo; rolling 730-day horizon. The year view, seasons and the Pricing & availability page shipped in November 2026 (CAL-10, CAL-11, §6.6). The same rooms under several names (§6.2a) and double bookings with a way out (§6.2b) shipped in December 2026, and the price history (CAL-8) with them. Not yet built: presence avatars (CAL-6), yield rules (§6.5) and promotions (§6.6), which M6/M7 pick up. The mobile day view (CAL-9) and rate import (§6.5b) shipped after v1.0.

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
people who have to use them. An amount taken off is one in the property's currency, and a modifier
that would make a night free is refused.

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
| Availability (room type row) | rooms guests can book, derived; red when overbooked; "+1" for a free room the booking rules keep (CAL-15) | computed; only `count_of_rooms`, blocks and the booking rules (§6.4) are editable |
| Rate (rate plan row) | price in property currency | `ari:update_rate` |
| Restrictions | compact badges: `MIN3` `CTA` `CTD` `STOP` `MAX7` | `ari:update_restriction` |
| Sync state | a shape as well as a colour: green dot sent · grey ring pending · blue `↑` in-flight · red `!` failed · amber `?` drift | — |

**Interaction requirements**

- **CAL-1** Full keyboard control: arrows to move, type to edit, `Tab`/`Enter` to
  commit, `Esc` to cancel, `Shift`+arrows to range-select, `Cmd/Ctrl+C/V` to copy
  and paste blocks, `Cmd/Ctrl+Z` to undo. A revenue manager should never need the
  mouse.
- **CAL-2** Click a night or drag across nights (Shift-click extends, ⌘/Ctrl-click adds
  another range, even on another listing) → a panel docked beside the strip (a sheet on a
  narrow screen; the strip scrolls so the chosen nights stay in sight) for the selection,
  named after the listing and the nights it will change ("Alfama Loft · 16–18 Nov, 3 nights ·
  Mon, Tue, Wed"): price per night with what the old price was and what each connected OTA
  shows after its markup, Open/Block, the channels the nights are open on, minimum and maximum
  nights, the weekdays a guest may check in on (an unticked weekday writes `closedToArrival`
  on those nights), a private note, and where to apply it (the selection, every base plan of
  these listings, or every listing on screen). One "Save N nights" press writes only what was
  touched, as one undo entry; "More settings" keeps check-out closure and a percentage change
  that previews before it applies (BULK-1). No dialogs. A right-click on a night opens the same
  verbs as a menu (set price, block, open, minimum stay, private note, new reservation on
  these dates, copy price, paste to selection), and one key each does the same: `P`, `B`, `O`,
  `M`, `N`, `R`, `⌘C`, `⌘V`; `T` jumps to tonight; with no night focused `←`/`→` move the
  strip a week, `1`–`4` pick 14/30/60/90 nights and `Y` opens the year. These keys act only
  while the strip has focus, never from the window (WCAG 2.1.4); `↓` enters the strip on
  tonight, `Shift+F10` or the menu key opens the menu with its first verb focused, and a click
  on a day header selects that night on every listing. The strip is an ARIA grid: each night is
  named in full ("Sea View · Standard · Tue 24 Dec · €120 · Sent · Note: …") and its sync state
  is a shape as well as a colour. The night card also shows beside the night the keyboard is
  on, and stays while the pointer is over it (WCAG 1.4.13). Hovering a night shows
  a card: your price, what the guest sees on each connected OTA (with the markup that channel
  confirmed, §6.6), the direct price, the minimum stay, any closure, the sync state and the private
  note. The toolbar carries Strip/Month/Year, the range, a property and group filter, Today,
  the price tips, the gear to Base prices and `?`; a "Tricks that save you clicks"
  card lists every one of these, and a toast after each save names the nights and the
  channels told, with Undo and ⌘Z.
- **CAL-2a** Rows follow the portfolio shape: a listing with one room type and one base
  plan is one row carrying its cover photo (first library photo, else the photo an import
  brought), its title and a subtitle (city · plan · rooms); its derived plans fold under a
  "+N" button. A row of several rooms shows "N left" under each price. Bookings are bars
  across their nights, coloured by channel (Airbnb, Booking.com, Vrbo, Expedia, Direct) and
  labelled with the guest and the channel; a bar opens the reservation. Owner and maintenance
  blocks and stop-sold nights are hatched with the reason. Hotels keep property → room type →
  rate plan rows, and under them a row per room (CAL-12). Bars need `booking:read`; without it
  the strip still shows prices.
- **CAL-2c** Nights that are gone because the place was sold under another name (§6.2a) carry a
  dashed bar that says through what and for whom ("The whole house · Clara Costa") and opens that
  reservation. Two guests who want the same nights lie one above the other, both ringed in red
  (§6.2b), never one hidden behind the other, on the strip and in the month.
- **CAL-2d** A stay can be dragged onto another listing or another type of room, too (CAL-12 has the
  rooms of one type). While it is held, the label says whether the place is free on all its nights;
  letting go opens the "Move" page with that place chosen
  ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)), because there is more to a move
  than a line on a calendar: dragging alone never moves anybody to another place. "Move the stay" on
  the stay's card does the same without a mouse.
- **CAL-2e** A guest of a site that only shares its calendar (§6.7a) is known by the nights and no
  more: a bar in outline, in the colour of the site ("Guest from Vrbo"), on the strip and in the
  month. A type with several rooms gives such guests lines of their own, because nobody knows in
  which room they sleep. A press says what is known and leads on: to the linked calendar, or to a new
  reservation with these nights filled in.
- **CAL-2b** Private notes on nights are kept with the property, keyed by plan and night,
  seen by the team and never sent to a channel; an empty note removes it.
- **CAL-3** Optimistic rendering: edits appear immediately, marked `pending`, with
  a per-cell state that resolves over the realtime channel.
- **CAL-4** Undo/redo is server-backed (an inverse operation, not a UI trick), so
  it survives a page reload and works on bulk operations. Only the undo of an opportunity, which is
  offered for weeks, leaves the nights alone that somebody has decided about since
  ([11 OPP-5](./11-dashboards-and-analytics.md#118-opportunities)).
- **CAL-5** Conflict handling: a cell edited by someone else since load prompts
  with both values (`expected_version` mismatch). Never a silent last-write-wins: whoever writes a
  night holds it, and the same night of the rates that follow, until it is written, so of two people
  at the same moment the second one sees what the first has made of it.
- **CAL-6** Live presence: avatars show who else is viewing/editing the property
  calendar, and their selection is faintly visible.
- **CAL-7** Performance targets: first paint < 1 s for 30 days × 40 rows;
  scroll and edit at 60 fps; virtualised rows and columns; the 90-day, 200-listing
  portfolio view must not exceed a 2 s load.
- **CAL-8** Every night remembers its prices (personas: the `revenue_manager`, and the owner-operator
  who wonders why a price moved). "What changed" in the night's panel lists every change of its price,
  of a stay rule and of open or blocked, newest first: what it was and what it became, who or what did
  it (a person or an API key by name, smart pricing, an import, the rate it follows), when, on the
  clock of the listing, and how many other nights the same change moved. The key `H` and the
  right-click menu lead there, a phone has it at the end of the sheet, and whoever works with it finds
  it open the next time.
  - It has a record of its own, `rate_change`, written where every price is written
    (`applyRateCells`), so nothing that changes a price can forget it: one row for each rate plan of
    one write, with the nights that really moved. A rule nobody set and a rule that says nothing are
    the same. What the undo records knew from before was taken over (migration 0064).
  - A change can be **put back**, for this night or as a whole. One night goes back whatever has been
    done to it since; of the whole change only the nights that still say what it made of them, and the
    answer says how many stay. It is an ordinary edit: sent to every channel, written down, undone with
    ⌘Z, and a price by hand, which smart pricing leaves alone. Where somebody else has changed the
    night since it was read, nothing is written (CAL-5).
  - It is not offered for nights that are over, nor on a rate that follows another, which names the
    one where the price is put back. Whoever may change prices but not stay rules puts back prices.
  - Changes are kept for thirteen months ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)).
  - `GET /api/v1/ari/night` returns the same; scripts and assistants have `explain_price` and
    `put_prices_back` ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).
- **CAL-9** Mobile: a phone opens one listing's month, not the strip: a tile per night with
  its price ("€80"), booked nights dark, the selection teal. Tap a night and tap or swipe to
  another to select the nights between; a bottom sheet sets price, Open/Block, minimum stay
  and a note and saves them in one press through the same ARI path, undo and push. A booked
  night opens the stay's card. Guests are bars with their names, a tile carries its price, a
  mark when a smart price waits, a dot on a public holiday and "3 free" where a type has
  several rooms; a listing with several room types picks one above the month. Whole-month
  verbs sit under it: use the smart prices, open the gaps. The single-day close-out list (every listing's price, rooms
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
- **CAL-11** Price tips come from our own smart pricing (§6.5c) or from a pricing engine the
  host already pays for (§6.5b), never both on one listing. A night whose smart price waits
  carries a mark; its card says the price, every reason with its effect, and offers to use or
  dismiss it; "Use all" above the strip takes every tip on screen, as one undoable step. An
  engine's proposals that wait for a yes are counted and linked to their review.
- **CAL-12** Rooms (persona: the `front_desk` of a small hotel or guesthouse). A type with
  several rooms unfolds into a row per room, with the stays that have no room yet above them
  and "Assign" to place them all. A stay is dragged to another room: a free one takes it, a
  stay that fills the same nights trades places with it, and anything else says why not
  before the button is let go (a guest in house, a locked room, a blocked room, two guests in
  the way). Dragging an end changes the dates of a stay sold here, after a dialog with the old
  and new price; a channel's booking says that its dates are changed on the channel. Dragging
  over free nights of a room offers a new reservation in that room, or keeps it off sale with
  a reason and a note. A press on a bar opens the stay's card (dates, guests, money, room,
  lock, door code, conversation). Every change has an undo, and the rules are the server's
  ([08 §8.4](./08-operations-and-turnover.md)); the screen only repeats them. The same is
  done without a mouse from the card.
- **CAL-13** Nights nobody can book. Free nights between two stays that are fewer than the
  minimum stay are marked on the strip and the month, counted above them, and "Open them" sets
  the minimum to the length of the gap, as one undoable step. Those of every place and of the next
  180 nights stand on [Opportunities](./11-dashboards-and-analytics.md#118-opportunities).
- **CAL-14** Public holidays of the listings' countries stand above the days, computed, never
  fetched (§6.5c), with the countries that keep them when the listings are in several.
- **CAL-15** The number of rooms on a night is what guests can book, never "3 left" on a night
  nobody can. A free room the booking rules (§6.4) keep stands beside it ("+1"), and a night
  offered to nobody says why in a word: too late, later, kept free. Its card says it in a sentence,
  that the host can still book it, and leads to the rules.

### 6.2a The same rooms under several names

Personas: the `property_manager`, the owner-operator. A villa is sold whole and as two flats; a
guesthouse is sold by the room and as one house for a wedding. Every channel sees separate
listings, and none of them knows of the others.

A room type can be **made of** others (`room_type_part`: whole, part, how many of the part one
whole takes), in the same property or across listings. From then on:

- **SHR-1 One sale closes everything it uses, both ways.** Selling the whole takes each part;
  selling a part closes the whole. A whole can itself be a part (villa → floor → room). The rule is
  one pure function (`sharedAvailability` in core): a type can be sold as long as it, and everything
  it is made of, exists often enough, whichever way those were sold. Rooms next to each other do not
  close each other. The booking rules (§6.4) hold back on top of it, for each listing by its own.
- **SHR-2 Nights know why they are gone.** `availability_day.taken` is how many more would be for
  sale had nothing it shares rooms with been sold; the calendar names the stay behind it (CAL-2c).
- **SHR-3 What cannot work is refused with the reason**: a unit that is part of itself, a circle, a
  part named twice, a whole that needs more of something than there is.
- **SHR-4 You see it before you save it.** "Combined listings" (under Properties) shows, while you
  tick the parts, which nights would close or open on which listing and every guest who would then
  be booked twice, worked out by doing it and rolling it back. Listings at one address that nobody
  has combined are pointed out.
- **SHR-5 Cleaning follows the rooms.** A guest leaving a flat and a party arriving for the villa
  the same day is a same-day changeover ([08 OPS-1](./08-operations-and-turnover.md#86-the-turnover-board)).
- **SHR-6 It is counted again every night** (`availability.recount`): each place from today to the
  end of its calendar, one transaction for each, writing only nights that turn out different. It
  should find nothing and logs a warning when it does.

In figures a house made only of rooms of its own property is another way to sell rooms that are
counted already: a night in it counts as the seven rooms it is, so occupancy never passes 100 % and
the average price stays the price of a room. A whole with a part that is listed elsewhere is a
listing of its own and counts as itself ([11 §11.1](./11-dashboards-and-analytics.md#111-kpi-dictionary)).

### 6.2b Double bookings

Personas: the `property_manager`, the `reservations_agent`. Two channels can sell the same night
within seconds of each other. Nobody can prevent it, so it is said at once and the way out is short.

- **DBL-1 Known the moment it happens.** Whatever changes availability (a booking, a block, a unit
  out of order, a combination) looks for double bookings in the same transaction and raises
  `double_booking` (sold more often than there are rooms) or `booked_while_closed` (sold, and the
  room is out of use). It stands first on Today ([11 §11.2a](./11-dashboards-and-analytics.md#112a-today-the-page-that-fixes-itself))
  and reaches the phones of whoever may change bookings there ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)).
  The alert closes by itself when it is solved, or when the last of its nights is over at the property.
- **DBL-2 One problem, not one per night.** Shortages that have a stay in common are one double
  booking, with its nights and everybody who wants the rooms, through whichever listing they booked.
- **DBL-3 The host chooses whom to move.** Today proposes who booked last, and where to. The page
  shows the guests side by side with who booked first and on which channel, and says for each
  whether moving that one alone solves it (worked out with everybody who is around on those nights).
- **DBL-4 One press leads to the way out**: the "Move" page of
  [08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay) with the free places, the likely
  one first. Or "It is fine, leave it" (two families who share a house): the alert is acknowledged,
  the reservation says that the team accepted it, and it speaks up again only if the stays change.
- **DBL-5** A guest at the checkout whose room is only held is not a double booking, and neither are
  the nights of a guest who never came.
- **DBL-6** A guest of a site that only shares its calendar (§6.7a) is one of the guests like any
  other, named after the site. Only that site can let them go, so they are never the one to move;
  when everybody involved is elsewhere, Today leads to the linked calendar. "Same guest as Ana" says
  that the two are one, for a stay in the very listing the calendar belongs to.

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

## 6.4 Restrictions and booking rules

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

**Booking rules** (personas: the owner-operator who cleans their own flat, and the
`property_manager`) say how guests may book a place. They have one page for all places,
Calendar → Booking rules (`/calendar/rules`):

| Rule | Stored | What it does |
|---|---|---|
| Latest booking | `notice_days` 0–90, `notice_until` an hour or none | The first night on offer is today plus the notice, and one more once the hour has passed: "1 day before arrival, until 18:00" |
| How far ahead | `window_months` 1–24 or none | The last night on offer is the same day that many months ahead, or the last day of that month |
| Nights between stays | `gap_nights` 0–7 | So many nights stay free after a stay and before the next one, to clean or to rest |
| Rooms for direct guests | `keep_rooms` 0–50, `release_days` 0–365 or none | So many rooms of each type are offered on the host's own site only, until that many days before the night |

- **RULE-1 They limit guests, never the host.** A night that is kept is still free: staff can book it,
  after a remark that names the rule ([08 §8.11](./08-operations-and-turnover.md)). Bookings that
  exist are never touched.
- **RULE-2 Computed here.** Channex has `cut_off_time`, `cut_off_days` and `max_day_advance` on a
  property and an Availability Rules collection. They are not used: they would close a night there
  that our calendar shows open and our own site sells. We work out what is on offer and send that
  number, so every channel, the booking site, the iCal feed and the calendar say the same
  ([05 §5.4.2](./05-channex-integration.md)).
- **RULE-3 On the clock of the place.** "Today" and "18:00" are the property's own. A worker round
  every five minutes finds the places whose first night, last night or release day has moved, and
  writes and sends only those nights. A worker that was away catches up.
- **RULE-4 Exact with several rooms.** A house of three rooms with a night between stays is closed
  only on nights when no room could have been free in time. Nights blocked by the host count as
  preparation time: a flat can be cleaned while it waits for the plumber.
- **RULE-5 A type always leaves one room to the channels.** A listing that shows nothing loses its
  place in the search results there; a home rented whole is therefore never "direct only".
- **RULE-6 Seen before saved.** Beside every choice stand the next six weeks of that very calendar as
  guests will find them, with the nights that change marked, and in words what closes, what opens and
  what the nights kept for preparation are priced at.
- **RULE-7 One save for many places.** "Use for other places" copies the ticked rules and shows what
  each place has now. What each had is kept in the answer, and Undo puts it back. The first twelve
  calendars are counted in the request, the rest by the worker at once.
- **RULE-8 Nobody meets a mystery.** The night card (CAL-15), the new-reservation form, the inbox's
  answers ([09 §9.2a](./09-messaging-and-inbox.md)), the booking site ([10](./10-booking-engine.md),
  BE-17) and `get_calendar` all name the rule that keeps a night.

Days without check-in and the shortest and longest stay belong to nights: they are set on the
calendar, and for every night at once under Base prices (§6.6). API and assistants:
`get_booking_rules` and `set_booking_rules`, which first says what a change would do
([04 §4.7a](./04-architecture.md)). Needs `yield_rule:read` and `yield_rule:update`.

## 6.5 Yield rules (rule-based revenue management)

Deterministic and inspectable — not a black box.

```yaml
name: "Weekend crunch"
priority: 10
scope: { room_types: [double, twin], rate_plans: [flexible] }
window: { days_ahead: 0..21 }
when:
  all:
    - occupancy_pct: { gte: 80 }
    - day_of_week: [fr, sa]
then:
  - adjust_rate: { percent: +15 }
  - set_restriction: { min_stay: 2 }
guard_rails: { rate_floor: 90.00, rate_ceiling: 400.00, max_daily_change_pct: 25 }
```

- **YR-1** Rules evaluate on a schedule and on relevant events (booking,
  cancellation, availability change); the winning rule per cell is decided by
  priority, and the calendar shows *which* rule set a value.
- **YR-2** Guard rails are absolute — a rule may never breach floor, ceiling or
  max daily change. Breaches are logged and alerted, not clamped silently.
- **YR-3** **Simulation mode**: run against the last 90 days and report what would
  have changed and the estimated revenue delta. Nobody should enable automation
  blind.
- **YR-4** **Shadow mode**: compute and record recommendations without pushing,
  with a one-click "apply".
- **YR-5** Manual edits win for a configurable "hold" period (default 48 h) so
  automation does not fight a human mid-decision.
- **YR-6** A single global kill switch stops all automation per property, instantly.
- **YR-7** Every automated change is audited with the rule id and version, and
  appears in the cell history as an `automation` actor.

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
  date, not a price, not a number of nights, or a night that was there already. Money is read in
  **the property's currency** by the one reader of typed amounts (`parseAmount`,
  [14 §14.8](./14-tech-stack.md#148-engineering-standards)): "1.200,00" and "1,200.00" are the same
  price, 12000 is twelve thousand yen, and 120.500 is a hundred and twenty dinars and a half.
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
  fight itself. A person who uploads a file may say that it replaces them, and sees first how many
  nights that is about.
- **RI-5 Shadow mode is the default (YR-4).** A scheduled pull records what it would change
  and raises one `rate_import_pending` alert linking to the page; a human applies it. Only
  an explicit "apply without review" writes straight through.
- **RI-6 Nothing is unrecoverable.** An applied import is one reversible operation: the
  plan's inverse restores every night exactly, and the import is pushed to channels by the
  ordinary ARI queue, marked `source = rate_import` so the calendar says where the price
  came from. An undo gives back who had written the night too: taking an import back is not a price
  somebody set by hand, so the corrected file finds the nights as they were.

**The page** leads with where prices come from and when (source, last import and how many
nights it changed, nights set by hand that imports leave alone, the next nightly pull at
02:40 UTC, shown in the property's time zone), then the price limits (minimum / maximum) per rate
plan, named by its room where there are several, with today's price and its source, the future nights
priced outside the rails, the file, and the import settings (engine, floor and ceiling in the property
currency, largest move, hold; listing ID, schedule and apply without review only for an engine that is
asked every night). An engine this installation has no connection for is said to be so.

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

## 6.5c Smart pricing

**Persona:** the owner-operator who prices by hand and has no time for it; the
`revenue_manager` who wants to see the reasoning ([spec 02](./02-personas-and-rbac.md)).

The price of every future night, worked out from the host's own bookings, free and built in.
Not a black box: a chain of named steps from the price of an average night to tonight's, each
with its effect, and the final number is exactly their product.

- **SP-1 Reasons.** Season (a named season's own percentage, else what the month sold for in
  the past), weekday, public holidays and the nights they stretch, pace (how full the host's
  places are around the night against how full they usually are by now), rooms left in the
  type, time to arrival, and one to three nights stuck between two stays. Each can be switched
  off. All arithmetic is integer minor units moved by basis points.
- **SP-2 It learns from the host.** Demand by month, weekday and lead time is learned from the
  type's own stays, then from the host's other places in the same city (or everywhere, when a
  city has fewer than three), and from modest defaults until there is a history. The screen
  says which it used. No market data is bought and none is claimed.
- **SP-3 Limits are absolute (YR-2).** A lowest and a highest price, and the largest move in a
  day under autopilot. A limit that holds a price back is a step of its own ("your lowest price
  keeps it at €90"), never a silent clamp. Autopilot needs a lowest price; the screen offers one.
- **SP-4 Modes.** *Off*, *Suggest* (tips on the calendar, one press to use, dismissible per
  night) and *Autopilot* (applied by the worker after every booking, cancellation or
  availability change and once a night). Three strategies lean the same reasons differently:
  fill nights, balanced, earn more per night.
- **SP-5 Hand prices win (YR-5).** A night a person priced is left alone, for good unless the
  host chooses a time, and can be handed back in one press. A move under 2 % is not worth a
  push to every channel and is not proposed.
- **SP-6 Nobody switches it on blind (YR-3).** The page replays the last 180 nights with only
  what was known when each was booked and answers with a range and its assumptions: careful
  (a price 10 % higher loses 10 % of the bookings) to hopeful (every guest still books).
- **SP-7 What it earned.** Counted from nights that sold at a smart price, against the price
  they replaced; nothing is estimated.
- **SP-8 Everything can be undone.** Applying is one bulk operation with its inverse, pushed by
  the ordinary ARI queue with `rate_day.source = smart_pricing`. Switching off asks whether to
  keep the prices or put back the ones from before.
- **SP-9 One driver per listing.** Autopilot is refused on a property whose outside engine
  applies its prices without review (§6.5b), and says which one to switch off.
- **SP-10** Settings are copied from one place to others; prices never are.

Holidays are computed for the countries we hold (fixed dates, Western and Orthodox Easter,
"first Monday of", and the Islamic feasts by the Umm al-Qura calendar, which a local moon
sighting can move by a day). `packages/core/src/pricing/smart` is pure; the job reads and
writes. Tables: `smart_pricing` (what the host decided) and `price_suggestion` (what each night
should cost and why), migration 0032.

## 6.6 Promotions and pricing tools

**Persona:** the `revenue_manager` and the owner-operator who prices by hand (spec 02).

- **Seasons** — named night ranges (inclusive of both ends, never overlapping inside one
  season) on a listing or the whole organization. **Shipped:** added and removed from the
  year view, which outlines their nights and shows what each actually charges, read from the
  nights themselves: the median weeknight and Friday–Saturday price and the most common
  minimum stay. Not stored next to the season, so they never disagree with the calendar. A
  season may carry what the host says it is worth ("+35 %"); smart pricing then uses that
  instead of what it learned, and prices the listing again at once.
- **Base prices** (the calendar's gear) — one page per base rate plan:
  base and weekend price, minimum and maximum nights, each applied to every future night
  through a dry run, as one reversible bulk operation (BULK-1/2); whether smart pricing is
  off, suggesting or on autopilot, with the way there (§6.5c), and where an outside engine is
  connected its own mode, floor and ceiling (§6.5b); how suggested prices are rounded (to the
  nearest unit or the nearest five); derived plans; check-in and check-out days read from the
  nights; channel connections; promo codes. Booking rules (§6.4), fees, discounts, taxes and channel
  markups are shown with the way to their own page.
- **Fees, discounts and taxes** of a stay have one page for every place, "Fees & discounts"
  ([10 §10.2b](./10-booking-engine.md)): direct bookings are priced with them, and a listing on
  Airbnb can carry the same ones ([07 §7.4b](./07-channels-and-mapping.md)).
- **Channel markup** (persona: the owner-operator and the `revenue_manager`, who want the same
  money from every channel) — what Airbnb, Booking.com, Vrbo and Expedia each add to the
  calendar's price for their own guests, in basis points in `property.settings.pricing.markupBps`,
  set on the same page.
  - **MARKUP-1** The percentage is exact and never rounded: the channel does the arithmetic, and
    a price rounded here would be another one there.
  - **MARKUP-2** The page says what a guest pays there and what is left of it, and offers the
    figure that covers the channel's own share in one press. That figure is not the commission:
    +15 % does not cover 15 %, +17.65 % does (`breakEvenMarkup`, rounded up). The share is read
    from the commissions the channel reported on the bookings of the last twelve months, of this
    place from three bookings on, else of all places together, else not claimed
    (`keptShare`).
  - **MARKUP-3** A markup is a rule on the channel's mapping, sent by the job `channel.markup`
    ([07 §7.4b](./07-channels-and-mapping.md)), and `channel_markup` keeps what the channel was
    asked for apart from what it took. The page shows which of the two is true: "gets this when
    you save", on its way, in force, or refused with the channel's reason, what it adds meanwhile
    and "Send again".
  - **MARKUP-4** The night card, the booking site's comparison with the channels and the price
    panel count only what a live channel confirmed, so nobody is shown a price that no guest pays.
  - **MARKUP-5** A markup saved before it could be sent (before migration 0043 it was only drawn on
    the calendar) stays unsent until the host asks, because some raised their prices on the
    channel by hand and guests would pay both. The page says which places are waiting and sends
    them after one look.
- **Rounding** belongs to suggested prices alone (§6.5c); a price somebody typed stays as typed.
- **Rate templates** — saved value patterns ("Summer weekday", "Christmas") that
  can be applied to any range. Not built.
- **Rate parity view** — a per-channel table of the effective price after
  connection-level and mapping-level `derived_option` modifiers, so a manager can
  see what each OTA will actually display. Parity mistakes are expensive; they
  deserve a screen. The night card (CAL-2) and "Prices on each channel" (above) are its first
  pieces; a table over many nights is not built.

## 6.7 Import, export and the rolling horizon

- CSV/XLSX import of rates and restrictions with column mapping, validation report,
  and dry run before commit. Realistically, most properties arrive with a
  spreadsheet. **Shipped for rates in §6.5b** (what a file may hold: RI-1); restrictions beyond
  minimum stay, and XLSX,
  are still to come.
- Export of any calendar view, plus an iCal feed per property for owners. The calendars of sites that
  have no connection are read and answered: §6.7a.
- **Rolling horizon job** extends the seeded date range daily so the far edge never
  runs out; new dates inherit from the same weekday pattern of the prior year, or a
  configured default, and are pushed like any other change.

## 6.7a Linked calendars: sites without a connection

Personas: the owner-operator who also sells on a site Channex does not cover, or who keeps a family
calendar in Google, and the `reservations_agent` who answers for every double booking
([02 §2.2](./02-personas-and-rbac.md#22-personas-and-system-roles)).

Many sites share a calendar (iCal) and nothing else. *Channels → Linked calendars*
(`/channels/calendars`) reads theirs and gives them ours. Such a calendar is slow and says little: which
nights are gone, sometimes who has them, never since when. So it is judged, not copied, and the page
of a link says what every range of nights means here:

| Outcome | When | What happens |
|---|---|---|
| *adds* | Nobody here has these nights. | They close here: a `UnitBlock` with the reason `calendar_link`, on every channel like any other closed night. |
| *same* | It is what we have already: the guest the host typed in, a stay that came through the channel's own connection, or our own closed nights coming back. | Nothing to open or close, except nights which that guest has only over there. |
| *clash* | A guest there and a guest here want the same room. | Both count, and it is a double booking like any other (§6.2b). |
| *left* | Nights the host closed on the site, and chose not to take over. | They stay open here. |

- **LINK-1 Every ten minutes.** Each calendar is asked every ten minutes (`calendar.sweep` looks every
  two whose turn it is), with `ETag` and `If-Modified-Since`, so a site with nothing new answers in a
  few bytes. No transaction is open while it takes its time. Nights close as soon as they show up and
  open when the calendar no longer has them; a stay whose dates moved never leaves its nights open in
  between. Nobody opens them by hand: they would close again ten minutes later. The page of blocked
  nights lists what a site keeps closed with the site's name and the way to its calendar.
- **LINK-2 The address is typed by a person and fetched by our server**, so it is checked twice: for
  what it says (http or https on the public internet, no user name or password, no port, no private
  name, not the page guests see), and for where every connection really leads, redirects included
  (`isPublicAddress`). Ten seconds, two megabytes unpacked, four redirects. Whoever has the address
  can read the stays, so it is sealed, kept out of the activity log, and only its host is shown.
- **LINK-3 Never open a night in silence.** Only whole calendars count: a file that stops in the
  middle, an error page or a sign-in page changes nothing. A calendar that had stays and suddenly has
  none is far more often a site with a problem than a host whose guests all cancelled in the same ten
  minutes, so its nights stay closed for an hour; the page says so and offers "That's right, open the
  nights". With a new address the known nights stay closed until it has been read. What a reading
  leaves out (an entry without a night in it, dates that make no sense, a repeating entry, more than
  2,000) is counted on the page.
- **LINK-4 One count of the rooms, and judged again with it.** What a range means depends on what is
  here: the stay a host types in is the guest over there, and a booking that was cancelled was the
  reason why the site had closed the nights. So whatever counts the rooms of a listing (a booking, a
  block, a rule, a combination) judges its calendars first, under the same lock and without asking
  the site. Their nights are part of that one count: a guest on Vrbo closes the villa the flat belongs
  to (§6.2a) and keeps the nights to prepare the place free (§6.4). Nights a site keeps closed, or does
  not explain, take a room as long as one is left and are never one too many.
- **LINK-5 Nothing goes round in circles.** Each linked site gets an address of its own for our
  calendar, and the nights that site has taken itself are left out of it, with the nights kept free
  around them. Events we wrote are recognised by their id. A site that writes our closed nights into
  its own calendar shows them for hours after a cancellation here, so such a range closes nothing for
  48 hours, and longer when the site has not come for our calendar since; only then does it count as
  closed for a reason of its own. The far end of a calendar moves by a day every day: a range that
  grows with it is still ours.
- **LINK-6 A calendar that cannot be read is a danger, not a detail.** The nights we know of stay
  closed. The page says in words what is wrong and what to do ("Vrbo has no calendar at this address.
  Copy it again, it may have changed"), the site is asked less and less often (every ten minutes for an
  hour, every 30 for a day, then every two hours), and an alert and a notice (`calendar_unreadable`)
  tell whoever looks after the channels: after an hour when the problem will not go away by itself,
  after three otherwise.
- **LINK-7 Say what the site does not say.** Airbnb and Vrbo have one word for a guest and another for a
  night the host closed; there the host can choose whether closed nights are taken over. Booking.com
  uses the same words for both, and most calendars say only that somebody is busy. Such a range is
  called *taken*, never a guest, and is held against the stays here by its nights and by when it first
  showed up.
- **LINK-8 A link has two directions and both are shown.** The page of a link says when we last read
  their calendar and when the site last came for ours: "Vrbo hasn't read your calendar yet. Until it
  does, nights that are taken here can still be sold there." Until it has, our address stands first,
  with where to paste it in the words of Airbnb, Booking.com and Vrbo, and how often each of them reads
  (every three hours at Airbnb, about every half hour at Vrbo, every couple of hours at Booking.com, by
  their help pages in December 2026). Google, Outlook and iCloud are calendars of the host's own, where
  nobody books: there this half is an offer and no step. An address ends with its link, and all of them
  when the property's webhook token is changed.
- **LINK-9 Somebody sleeps there.** A guest of a linked site leaves a flat to clean, is on the calendar
  (CAL-2e), in the year view, on the front desk and in the owner's portal, counts as a sold night for
  smart pricing, and their nights are no empty ones in the reports
  ([11 §11.1](./11-dashboards-and-analytics.md#111-kpi-dictionary)). What the site wrote may be a
  guest's name: it is sealed, shown to whoever may see guests, kept out of events and notices, and
  deleted 90 days after the stay.
- **LINK-10 The guest can be typed in.** A reservation made here for exactly the nights of such a guest
  is taken to be theirs, and the form says so
  ([08 §8.11](./08-operations-and-turnover.md#811-direct-and-staff-bookings)): the nights they closed
  are no obstacle, the host's own rules (§6.4) do not bind somebody who has booked already, and the
  nights stay closed when the reservation is cancelled here. Where the dates differ, "Same guest as
  Ana" on the page of the link says it, for that stay and as long as it is there: the next guest on
  those nights is somebody else.

**Seen before it is saved.** "See what's in it" reads the calendar and says how many stays close their
nights, what is on the calendar already, and which guests want nights that are taken here. It is worked
out by linking the calendar and taking that back (`onlyLooking`, as in SHR-4), so it is what happens.
A listing that is connected to the same channel for real is told that it needs no link. Linking needs
`channel:create`, changing a link `channel:update_settings`, removing one `channel:delete`; "Same guest"
is a change of the booking (`booking:modify`).

**For the assistant and scripts:** `list_calendar_links` and `add_calendar_link`, which first says what
the calendar would do ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).

*Admitted:* a range the site does not explain raises no alarm next to a guest of another listing of the
same rooms, because it may be our own nights coming back. With several rooms of a type, one calendar
stands for the whole type. No clean is planned where a site does not say that it is a guest. The other
site is not told to keep nights free after its own guests: it is their calendar.

## 6.8 Acceptance criteria

- A revenue manager can change a weekend price for 3 rate plans across 12 weeks in
  under 30 seconds, see a dry run first, and undo it in one click.
- Availability visibly and automatically decrements within seconds of a booking
  arriving, with no manual step.
- A derived plan can never be edited directly, and always reflects its parent.
- Every cell can answer "who set this, when, and is it live?" without leaving the
  calendar.
- A guest who shows up in the calendar of a site without a connection closes the nights here, on every
  channel, within twelve minutes, and nothing that goes wrong on that site opens a night.
