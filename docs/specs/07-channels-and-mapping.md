# 07 — Channels & Mapping

**Status:** `accepted` (2026-09-02). Reconciled with Channex's Channel API examples on 2026-09-17: `POST /channels` carries `group_id` (required, the property's group) and the mapping structure under `rate_plans`, each with `room_type_code`, `rate_plan_code`, `occupancy`, `pricing_type` (from `mapping_details`), `primary_occ` (one per room + rate pair) and `readonly`; verified against the shared Booking.com test hotel on staging. — implemented in M2: descriptor-driven wizard (CH-1..CH-4, CH-6), org-level `ChannelAccount` with Airbnb OAuth and bulk listing import with match-or-create (CH-5), mapping screen with confidence-scored suggestions, coverage warnings, cross-property and derived-plan validation, diff-before-save on live connections and targeted re-push (MAP-1..MAP-4, MAP-6), health board sorted worst-first with plain-language alerts (CH-7) and one-click reversible pause (CH-8), five-minute readiness poll. Not yet built: pattern/CSV bulk mapping and copy-from-property (MAP-5), per-channel revenue share (needs M6 rollups). Added 2026-09-03: Airbnb authorises through Channex, the approved Airbnb partner: `POST /meta/airbnb/connection_link` returns Airbnb's OAuth URL for the portfolio's live properties, the host returns to `/api/v1/channels/oauth/airbnb/callback` with the new `channel_id`, one inactive `ChannelConnection` per property points at it, the host's listings (`GET /channels/{id}/action/listings`) map to rate plans on the connection page, and activation pushes the listing mappings (`POST /channels/{id}/mappings`), activates and imports future reservations. The Channex channel iframe is embedded at `/channels/connect` for the remaining provider-only channels, with a pull that mirrors Channex's connections into `ChannelConnection` rows. Added 2026-11-09: choosing Airbnb in the connection wizard starts the same Airbnb sign-in for the chosen property (no settings step); the host is never sent to Channex's screen for Airbnb. The embedded screen, labelled "More channels", says it shows only the chosen property (the one-time token is issued for that property, per the channel-iframe docs), and no longer offers to open Channex in a new tab. Channel accounts are a step-up permission: the console re-authenticates before OAuth. Reconciled with Channex's Airbnb guide on 2026-09-05: an Airbnb account holds one provider channel shared by the portfolio, so a second authorisation passes the existing `channel_id` (re-connect); a listing mapping is confirmed by Airbnb asynchronously (about thirty seconds), so activation creates the missing mappings, skips the ones the connection already holds (Channex rejects a listing mapped twice) and waits for them to appear before activating; future reservations are loaded per listing (`{listing_id}` body); pausing or removing one property un-maps its listings (`DELETE /channels/{id}/mappings/{mapping_id}`) instead of deactivating the shared channel, which is deactivated only when no connection of the organisation uses it any more. Added 2026-09-06, from the competitor research (`docs/research/2026-09-competitors.md`): the CH-5 listing import now runs on the Channex connection: `GET /channels/{id}/action/listings` lists the host's listings not yet mapped, `GET /channels/{id}/action/listing_details` and `GET /channels/{id}/action/get_listing_calendar` supply title, place, capacity, photos, description and the host's per-day prices and minimum stays for the coming year; an unmatched listing becomes a `single_unit` property (Standard plan at the median price, calendar days written from Airbnb, content kept in `settings.content`), a matched one gets a mapped connection on the chosen property. Availability is not copied: Airbnb's blocks are its own bookings, loaded on activation. Added 2026-11-11: one listing links to one property. Channex rejects a listing mapped twice ("mapping the same listing twice is rejected", reported as `mapping: rate plan already exists`), and a listing mapped on a second property through the mapping screen left that connection stuck in draft with that error. Saving a mapping or importing now refuses a listing any other connection of the same Airbnb account claims, naming the property that holds it; activating or resuming refuses one that a connection the channel manager holds (active or paused) already maps, so two drafts of the same listing do not lock each other out. The import is shared by the console and the assistant's `import_airbnb_listing` (spec 04 §4.7a).

**Primary personas:** `property_manager`, `portfolio_manager`, `revenue_manager`.

Mapping is where channel managers earn their support tickets. The Channex Channel
API is descriptor-driven — `GET /channels/adapter?code=…` returns the fields and
mapping requirements for each of 20+ adapters — so our UI must be **generated from
the descriptor**, never hard-coded per OTA. Hard-coding is how you end up shipping
a release every time an OTA adds a field.

## 7.1 Channel catalogue

A browsable grid of available adapters with, per channel: logo, name, region,
capabilities (rates, availability, restrictions, content, messaging, reviews,
virtual cards), what credentials are needed, expected setup time, and a link to
the channel-specific guide. Filter by "already connected", region, or capability.

The booking site is stored as a connection too (`adapter_code` `direct`, [10 §10.1](./10-booking-engine.md#101-architectural-stance))
so that channel mix and prices need no special case. On screen it is no channel to look after: it has
a card and a column of its own, and is in none of the numbers of connections, health or rooms still
to assign, nor in `GET /api/v1/channels`.

## 7.2 Connection wizard

Mirrors the documented Channex connection flow, one screen per step, resumable,
with state persisted so a manager can stop and come back:

```mermaid
flowchart TD
  S1[1. Pick channel] --> S2[2. Enter settings<br/>form generated from adapter descriptor]
  S2 --> S3[3. Test connection<br/>POST /channels/test_connection]
  S3 -->|fail| S2
  S3 -->|ok| S4[4. Load both sides<br/>channel rooms/rates + our inventory]
  S4 --> S5[5. Build mapping]
  S5 --> S6[6. Create connection<br/>starts inactive]
  S6 --> S7[7. Check readiness]
  S7 -->|not ready| S5
  S7 -->|ready| S8[8. Activate + initial full ARI push]
  S8 --> S9[Health monitoring]
```

On screen the host sees six steps, numbered as they reach them: Channel, Settings, Test
(which also loads both sides), Match rooms (which also creates the connection), Go live
(readiness, then activation) and Done. Every step after the first has Back; going back from
Go live to Match rooms saves the rooms onto the connection already created instead of
creating a second one. The wizard's copy is in the host's language and names the channel,
never a requirement code. Credential inputs are not autofilled or spellchecked. A link can fill in the
first step (`/channels/new?propertyId=…&channel=booking_com`), as Opportunities does
([11 §11.8](./11-dashboards-and-analytics.md#118-opportunities)).

Requirements:

- **CH-1** Every settings form field, label, type, validation and help text comes
  from the adapter descriptor. Unknown field types degrade to a text input with a
  warning rather than blocking the flow.
- **CH-2** Credentials are encrypted on write and never returned to the client
  once saved (write-only fields show `••••` with a replace action).
- **CH-3** `test_connection` runs before creation, with the provider's error shown
  verbatim *and* translated into a likely cause and remedy.
- **CH-4** Connections are created inactive and only activated after readiness
  passes — matching Channex's own sequencing, so we never half-connect a channel.
  Readiness means "no gaps reported by the provider"; the provider's own
  `is_active` flag is not a gap before activation (Channex creates every channel
  switched off and activation is our call), and travels separately as
  `Readiness.inactive`, which the health poll treats as a regression once the
  connection is active. A failed activation always shows a reason on the console,
  even when the provider named none (fixed 2026-09-08: a fresh Channex channel was
  reported "not ready" with an empty list, could never activate, and the button
  still said "Active").
- **CH-5** **Airbnb is a primary path, not a branch**: OAuth authorise once at
  org level (`ChannelAccount`), import listings in bulk, and offer per-listing
  match-or-create against our properties. Inquiries, reservation requests and
  alteration requests from Airbnb are actionable tasks with deadlines
  ([05 §5.5.3](./05-channex-integration.md#553-event-catalogue-and-our-response)). Where an adapter is only supported through the
  **Channex channel iframe**, we embed it, clearly labelled, rather than faking a
  native flow we cannot support.
  **One listing, field by field (`/properties/import`, November 2026).** Persona: the
  property manager moving a listing over, who has seen other tools overwrite good content.
  Step 1 connects Airbnb (Channels); step 2 previews one unmapped listing against the
  property it goes into (the closest by name, another the manager picks, or a new one):
  name, city, country, bedrooms, sleeps, description, amenities, photos, nightly prices
  (median and Friday/Saturday median over the coming year), minimum stay, the rate plan, and
  bookings and blocked nights. Each row shows Airbnb's value, what OTAbridge will hold, and
  Same / Will change / Will be added / Not on Airbnb / Other currency / At activation
  (`listingImportPreview`). Prices in another currency than the property's are not taken: 100 USD
  are not written down as 100 EUR. Nothing is written until "Import exactly this"; step 3 reads
  Airbnb again and writes only the ticked rows that change or add something
  (`fieldsToApply`) — a new property cannot drop its name or plan, a field Airbnb does not
  report is never written — then maps the listing to the base plan so it is not offered
  again. Reservations come in at step 4, activation. The bulk import on the connection page
  stays for many listings at once.
  **A new property gets the calendar the listing has** ([05 §5.3a](./05-channex-integration.md#53a-a-listing-that-lived-elsewhere-before)),
  in the preview as in the bulk import and for an assistant: the prices, stays and closed nights of
  the coming year, how late and how far ahead it can be booked, and nothing made up. A night without
  a price, and every night when prices are left out, stays closed until somebody sets one. A property
  that is here already keeps its own calendar; the page says that its open nights will open on Airbnb.
  Where its prices or minimum stays are ticked, only the nights that are other on Airbnb are written, as
  an edit of the calendar like any other: with its undo, in the history of those nights
  ([06 CAL-8](./06-inventory-and-rates.md)), and with the rates that follow.
- **CH-6** Activation triggers a full ARI push for the configured horizon, with
  visible progress and an ETA.
- **CH-11** *The reservations a channel already has.* Nobody sends the stays that were booked there
  before the connection went live, or while it was paused. Until they are here their nights look
  free and are offered on every other channel, which is a double booking waiting to happen. So the
  channel is asked for them as soon as it goes live, when it is resumed, when a connection made on
  Channex's own screens appears here already live, and on Airbnb for each newly mapped listing
  (`channel.earlier`, `execute/load_future_reservations`). They arrive in the booking feed like any
  other reservation.
  - Which channels hand them over is read from the connection itself (`actions`): Booking.com and
    Expedia list the action, Airbnb documents it per listing, the others have none. For those the
    connection page and a P2 event say that such nights must be blocked by hand; not for Google,
    where nobody books.
  - Out of reach (429, 5xx): tried again for half an hour. Refused, or still out of reach: a P1
    event and the reason on the connection page, with "Ask again". The warning goes by itself once
    the channel has taken the request.
  - What became of it stays with the connection (`earlier_state`, `earlier_at`, `earlier_error`):
    a booking that arrives right after it was asked for was not made just now, and is not treated
    as if it were ([09 §9.5](./09-messaging-and-inbox.md#95-automatic-messages)).

## 7.3 The mapping screen

Two panes: **our inventory** (room types → rate plans, with occupancy) and **the
channel's** rooms and rates (from `POST /channels/mapping_details`). A mapping row
links one of ours to one of theirs.

Per row: our rate plan · channel room code · channel rate code · occupancy ·
rate type. The optional `derived_option` holds the channel's markup, which is set per property
and channel and not per row (§7.4b).

- **MAP-1** **Auto-suggest** with confidence scores from name similarity,
  occupancy match, price proximity and previously accepted mappings. Suggestions
  are always reviewable; nothing is auto-applied above the user's head.
- **MAP-2** **Coverage warnings before save**: unmapped room types, unmapped rate
  plans, a channel room with no mapping, occupancy levels the channel expects but
  we do not sell, and duplicate targets. Unmapped inventory is the direct cause of
  unmapped bookings ([05 §5.7](./05-channex-integration.md#57-unmapped-bookings)),
  so this list is loud. A warning is a code with its values (`CoverageWarning`), written in the
  reader's language and with the consequence: "if a guest books it, the reservation arrives without
  a room". A room with nothing matched is named once, not once per rate.
- **MAP-3** Validation blocks cross-property references (INV-8) and mapping a
  derived plan where the channel expects a base rate.
- **MAP-4** A **diff view** before saving changes to a live connection: what will
  start selling, what will stop. Changing mappings on a live channel is a
  high-consequence act and is treated as one. Airbnb maps listing by listing: on a live connection
  a save links the new listings, links again one that moved to another rate plan and unlinks those
  taken off. What the channel refuses is said in its own words and nothing is saved.
- **MAP-5** Bulk mapping for large properties (pattern match, CSV import) plus
  **copy mapping from another property** for portfolios with identical setups.
- **MAP-6** Mapping changes are audited with before/after and trigger a targeted
  re-push of the affected rate plans.

## 7.4 Channel health board

One card per connection, sorted worst-first, because the only thing a manager
wants on this page is "what is broken":

- state (`active`, `paused`, `error`, `disconnected`) and readiness
- last successful ARI push, per data type
- pending / failed cells attributable to this channel
- recent `sync_error`, `sync_warning`, `rate_error` events, in plain language
- bookings received (7/30 days), revenue, and share of channel mix
- unmapped bookings originating here
- credential expiry and OAuth token status, with days remaining

Alert handling:

| Signal | Severity | Presentation |
|---|---|---|
| `disconnect_channel`, `disconnect_listing` | **P1** | Banner + email + push: "You are not selling on X." One-click reconnect. |
| `channel_removal_warning`, `property_removal_warning` | **P1** | Deadline countdown and the exact required action. |
| Credentials invalid / expired | **P1** | Reconnect flow, queue paused for that channel. |
| Repeated `rate_error` | **P2** | Grouped by cause with a suggested fix (e.g. rate below the OTA's minimum). |
| Readiness regression | **P2** | Mapping gaps listed with jump links. |
| Elevated drift | **P2** | Force-resync action offered. |

- **CH-7** Every alert names the property, the channel, the business consequence
  and the next action. "Sync error 4092" alone is a bug in this spec. What a channel reports is
  stored as it came and told in our words and the reader's language (`channels/words.ts`), with the
  channel's own message beside it; the reasons why a connection is not ready are stored as codes for
  the same reason.
- **CH-8** Pausing a channel is one click, reversible, and clearly explains that
  inventory stops updating (not that it stops selling).

## 7.4b What a channel charges on top of our prices

**Personas:** the owner-operator who types the same cleaning fee into three sites, and the
`revenue_manager` who wants every channel to bring in the same (spec 02).

Two things go to a channel besides the nightly prices, each set on "Fees & discounts" and each
sent by a job of its own, because a channel may be away or say no after the page has closed:

| | Fees and stay discounts | Markup |
|---|---|---|
| For | Airbnb listings connected here, when the host switches "the same on Airbnb" on | every connected channel |
| Written to | the mapping's pricing settings (`PUT /channels/{id}/mappings/{mapping_id}/pricing_settings`) | `derived_option.rate` in the settings of each mapping (`PUT /channels/{id}`) |
| Port | `setListingPricing` | `setMarkup`; `createChannel` and `mapListing` carry it along |
| Event and table | `listing.fees`, `listing_fees` | `channel.markup`, `channel_markup` |

- **CH-9** *The same fees on Airbnb.* Cleaning fee (one more for stays of one or two nights),
  extra guests, pets, linen, management and community fees, and the weekly, monthly, early-bird and
  last-minute discounts. What Airbnb has no field for (a fee with a name of the host's own, a
  fee per person) is named on the page as staying behind, and what the listing charges beyond
  ours is kept. What Airbnb answers is compared with what was sent, so "the same" is what
  Airbnb says and not what we hope. A listing imported from Airbnb brings its fees and
  discounts along.
- **CH-10** *The markup.* A rule belongs to a mapping and never to the connection as a whole,
  because one Airbnb connection serves the listings of many properties. The channel applies it
  when a mapping is created or updated, so it goes along when a listing is switched on or mapped
  again: the first prices a channel shows already carry it.
  - A change is one `PUT` of the whole mapping set, read a moment before and sent back as it was
    but for the changed rules. Taking a mapping away and creating it again would leave a live
    listing unmapped in between.
  - `PUT` replaces the set as a whole, so a mapping that somebody adds between the read and the
    write would be dropped. One change runs at a time per connection (a lease), every property
    waiting on that connection goes in the same request, and after the write each listing we sell
    is looked for: one that went missing is mapped again at once.
  - A pause takes an Airbnb listing's mapping away; the markup returns with the mapping when the
    listing is resumed.
  - Refused by the channel (400, 404, 422): kept with the reason, never retried by itself. Out of
    reach (429, 5xx): tried again for about half an hour, then reported.
  - Updating a live connection makes Channex send that connection's whole calendar again by itself,
    so no price push is queued for it.
  - *Written from the vendored documentation and its examples and tested against the simulator;
    not yet run against a live Airbnb or Booking.com connection.*

## 7.5 Multi-property channel operations

**Primary, not auxiliary, for the STR segment.** An org-level `ChannelAccount`
holds shared credentials/OAuth tokens; connecting the same OTA across N listings
is one flow: pick the account, pick the listings, auto-map `single_unit`
properties (one room type, one rate plan — mapping is nearly deterministic),
review the exceptions, activate in bulk with a progress view. Plus a matrix view
of channel × property state and bulk pause/resume. This is the difference between
usable and unusable at 50 listings.

## 7.6 Acceptance criteria

- A manager can connect and map a Booking.com property in under 15 minutes, and
  connect 20 existing Airbnb listings in under 30, with no external documentation.
- Adding a new Channex adapter requires **zero** code changes in our repo.
- No connection can be activated while a mapping gap that would cause unmapped
  bookings exists, unless explicitly overridden and logged.
- A disconnected channel is visible within 60 seconds and communicated in language
  a hotelier understands.
