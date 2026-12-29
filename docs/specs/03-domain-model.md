# 03 — Domain Model

**Status:** `review` — revised 2026-08-21 for the short-term-rental segment.

## 3.1 Design rules

1. **We keep our own copy of everything.** Channex IDs are stored as foreign
   references (`channex_id`), never as primary keys. The platform must be readable,
   reportable and auditable when Channex is unreachable.
2. **Our ARI state is authoritative; Channex state is a mirror we verify.** Every
   ARI row carries both a desired value and its last-confirmed synced value
   ([05](./05-channex-integration.md)).
3. **`Property.kind` shapes the UI, never the schema.** One model serves a villa, a
   six-flat building and a 40-room hotel; the *screens* adapt. Forking the schema
   per segment would double every future change.
4. **Physical units are ours alone.** Channex models sellable `room_types`; it has
   no concept of "Apartment 3B" or "room 214". `Unit` is native and never leaves for
   the connectivity layer.
5. **Bookings are append-only.** A `Booking` is a projection of its ordered
   `BookingRevision`s. We never overwrite revision history; the one thing that can be taken out of it
   is the person it names ([13 §13.3](./13-nfr-security-compliance.md#133-privacy-gdpr-and-equivalents)).
6. **UUIDv7 primary keys** — time-sortable, safe to expose, no cross-tenant
   sequence contention.
7. **Money is integer minor units + ISO-4217 currency.** No floats, ever. We always
   send Channex minor units.
8. **Dates are `date` in property-local time.** A night is a calendar date, not an
   instant. Timestamps are `timestamptz` in UTC.
9. **Soft delete (`archived_at`)** for anything a report or statement may reference;
   hard delete only via the GDPR erasure job.

## 3.2 Tenancy, properties and identity

```mermaid
erDiagram
  ORGANIZATION ||--o{ PROPERTY_GROUP : owns
  ORGANIZATION ||--o{ PROPERTY : owns
  ORGANIZATION ||--o{ GRANT : scopes
  ORGANIZATION ||--o{ OWNER : contracts_with
  ORGANIZATION ||--o{ SERVICE_ACCOUNT : owns
  ORGANIZATION ||--o{ CUSTOM_ROLE : defines
  PROPERTY_GROUP }o--o{ PROPERTY : contains
  OWNER ||--o{ OWNER_AGREEMENT : holds
  OWNER_AGREEMENT }o--|| PROPERTY : covers
  USER ||--o{ GRANT : holds
  OWNER }o--o| USER : "portal login"
  SERVICE_ACCOUNT ||--o{ API_KEY : has
  CUSTOM_ROLE ||--o{ GRANT : referenced_by
  INVITATION }o--|| ORGANIZATION : into
```

| Entity | Key fields | Notes |
|---|---|---|
| `Organization` | `name`, `slug`, `country`, `default_currency`, `locale`, `settings`, `channex_account_ref`, `plan_id` | The tenant boundary. Every row is reachable from exactly one org. |
| `PropertyGroup` | `org_id`, `name`, `kind`, `channex_group_id` | Mirrors a Channex group. `kind`: `portfolio` \| `building` \| `city` \| `owner` \| `brand`. A building of six flats and a city cluster are both groups — this is how STR managers actually think, and it is also the RBAC scope. |
| `Property` | `org_id`, `channex_property_id`, `moved_here_at`, `kind`, `title`, `currency`, `timezone`, `address`, `lat/lng`, `settings`, `state`, `content` | **`kind`: `single_unit` \| `multi_unit` \| `hotel`.** `state`: `draft` → `syncing` → `live` → `suspended` → `archived`. One Channex property belongs to at most one listing of the whole installation (the `property_remote_once` trigger). `moved_here_at`: when a property that already lived on Channex was moved here ([05 §5.3](./05-channex-integration.md#53-provisioning-a-property)). |
| `PropertyTemplate` | `org_id`, `name`, `payload` | A saved property/room-type/rate-plan/policy/mapping bundle. **The mechanism that makes listing #40 take three minutes.** |
| `Owner` | `org_id`, `type` (`individual`\|`company`), `name`, `contact`, `tax_id`, `payout_details_ref`, `user_id?`, `locale` | Owners are contacts first; a portal login is optional. Payout bank details are held as a provider token or encrypted reference, never plain. |
| `User` | `email?`, `password_hash`, `name`, `locale`, `totp_secret`, `last_login_at` | Global identity; may hold grants across orgs. Without an address: somebody who works with a link of their own. |
| `PersonalLink` | `user_id`, `org_id`, `token_hash`, `token_enc`, `phone?`, `email?`, `seen_at?`, `created_by` | The one link of somebody who cleans or repairs without an account ([02 RBAC-13](./02-personas-and-rbac.md#29-requirements), [08 §8.7a](./08-operations-and-turnover.md#87a-a-link-of-somebodys-own)). `email` is where mails go, never what anybody signs in with. |
| `Grant` | `subject_type/id`, `role_key`\|`custom_role_id`, `scope_type/id`, `overrides`, `expires_at` | See [02](./02-personas-and-rbac.md). |
| `Invitation` | `email`, `org_id`, `intended_grant`, `token_hash`, `expires_at` | Mirrors Channex's invite-by-email flow. |
| `ServiceAccount` / `ApiKey` | `permissions[]`, `key_hash`, `prefix`, `ip_allowlist`, `last_used_at` | Keys shown once. |

### What `Property.kind` changes

| | `single_unit` | `multi_unit` | `hotel` |
|---|---|---|---|
| Typical | One villa or apartment | A building of 6 flats | A 40-room hotel |
| Room types | Exactly one, `count_of_rooms = 1`, **created and maintained automatically** | One per flat type | Many |
| Units | Exactly one, implicit | One per flat, named | One per room, numbered |
| UI | Room-type layer **hidden entirely** — the property *is* the listing | Unit list visible | Full room-type + room rack |
| Calendar rows | The property itself | Room types, expandable to units | Room types |
| Operations | Turnover + access codes | Turnover + access codes | Front desk + housekeeping |
| Assignment | None (one unit) | Automatic, overridable | Full room assignment |

**MODEL-1** A `single_unit` property's room type and unit are system-managed. The UI
must never ask a manager with 200 villas to create 200 room types by hand — that is
the mistake that makes existing tools unusable at this scale.

### 3.2a The portfolio view

Persona: the property manager (spec 02 `property_manager`) who runs several listings and
wants the one that needs them to say so. The Properties section has four tabs: **Properties**
(the cards), **Rooms & units** (every room type with its units), **Rate plans** (every plan
with tonight's rate, minimum stay and the channels it is mapped on) and **Amenities**.

Each property card shows its place and unit count, the channels it sells on (live
connections, plus Direct when the booking site is on), and **Occupancy 30 d**: nights sold
over sellable nights (sum of room-type counts × 30) for the coming 30 nights, as booked
(`occupancyBps`). The chip on the card is the one thing that needs a human, most urgent
first (`propertyAttention`): bookings without a room (the mapping queue), a failed setup on
a property that is not live, calendar nights the channel manager refused, suspension.
Otherwise it says when Channex last confirmed a calendar cell ("Synced 2 min ago"). Pills
filter by kind (Apartments = `single_unit`, Multi-unit, Guest houses = `hotel`) and pull out
**Needs attention**.

**Content completeness** counts, across the portfolio, properties with at least
`MIN_LISTING_PHOTOS` (5) photos, a published guest guide (any locale), a written house-rules
section of the guide, and price guard rails with both a floor and a ceiling (spec 06 §6.5b),
and names the ones still missing.

**Amenities** are a list on the property's content (`settings.content.amenities`), filled by
an Airbnb import and ticked on the Amenities tab from one list, grouped by where things are
(`AMENITY_GROUPS`), with room for the host's own words (`normaliseAmenities`: trimmed, de-duplicated
ignoring case, at most 200). It is a plain list of English names, not a mapped
vocabulary: channels that need their own amenity codes are mapped when that channel's content
push is built. Common ones are recognised however they are written ("Wifi", "Wireless Internet",
"WLAN" are one; `amenityKey`), so the booking site names them in the guest's language, groups the
same thing written twice, and knows which of them tell one place from the next. Anything else is
shown as typed.

**One property** has its own tabs: Overview, Rooms & rates, Guide, Pricing, Photos, Rules &
policies and Settings (rooms, photos, rules and settings are sections of the overview; the
guide and pricing are pages). The overview shows four numbers over the coming 30 nights in
the property's time zone: occupancy (with nights booked of sellable), ADR (`averageDailyRateMinor`:
room revenue per sold night, with tonight's base rate beside it), the next arrival (guest
and channel) and sync (OK, Sending, or the attention reason). Beside them: content status
(guide published and how many sections, house rules written, photo count, price import
schedule, booking page on or off), channels (each connection's state, Direct, and Connect
for Airbnb and Booking.com when absent), the owner on the agreement in force with its split
and statement frequency, and who cleans it most (last 60 days) with the turnovers ahead. The
Details form edits the name, street, postcode and city, and the check-in and check-out times
of the first policy (creating "Standard" when there is none); these are local fields and are
not pushed to Channex. The property type is shown read-only: changing `kind` after creation
would change MODEL-1's system-managed room type and is not offered. Photos are shown from the
property's library or the content an import carried; uploading photos is not built yet.

**Add a property** is one form beside a step rail (Basics, Rooms & rates, then Photos and
Channels on the property's page) and an "Already on Airbnb?" shortcut to the import. Basics:
name, property type (the MODEL-1 choice — one rental, several units, guest house or hotel —
with how Channex bills each), country, city, street, postcode, currency, time zone. Then the
first room or unit: for a single rental only how many it sleeps (`PropertyInput.sleeps`, the
system-managed room type's occupancy, 1–50, default 2), the base rate per night and the
minimum stay; for several units or a hotel also the room name and unit count, with more room
types added on the same form, each with a Standard plan at its base rate. A cleaning fee is
not asked for yet: the booking engine has no mandatory per-stay fee to carry it.

Templates, the CSV import and adopting an existing Channex property stay on the Properties
tab under "Other ways to add properties"; the CSV import lives at `/properties/import/csv`,
and `/properties/import` is the Airbnb import.

A price nobody can read is said at its field and creates nothing. Where none is given, a new rate plan
starts at a round one of its currency (`startingPrice`: 100, or 10,000 of a currency without decimals),
never at nothing. A copied listing starts with the prices and minimum stays of the one it was copied
from, without its closed nights.

A file of listings may separate its columns with commas, semicolons or tabs; its prices are in each
row's own currency. What a row leaves empty comes from the chosen template: its kind, its rooms and
the price of each room's rate plans, as long as the row is in the template's currency. What the row
does say counts for every room. A row that cannot be read is left out by its line and its reason, and
the others are imported.

## 3.3 Inventory, rates and content

```mermaid
erDiagram
  PROPERTY ||--o{ ROOM_TYPE : has
  PROPERTY ||--o{ RATE_PLAN : has
  PROPERTY ||--o{ UNIT : has
  PROPERTY ||--o{ TAX_SET : has
  PROPERTY ||--o{ POLICY : has
  PROPERTY ||--o{ PHOTO : has
  PROPERTY ||--o{ SEASON : has
  ROOM_TYPE ||--o{ UNIT : "physical units of"
  ROOM_TYPE ||--o{ RATE_PLAN : "sold via"
  ROOM_TYPE ||--o{ ROOM_TYPE_PART : "made of"
  ROOM_TYPE ||--o{ AVAILABILITY_DAY : "inventory per date"
  ROOM_TYPE ||--o{ CALENDAR_LINK : "shares a calendar"
  CALENDAR_LINK ||--o{ CALENDAR_LINK_ENTRY : "read from"
  RATE_PLAN ||--o{ RATE_DAY : "price+restrictions per date"
  RATE_PLAN ||--o{ OCCUPANCY_PRICE : "per-occupancy pricing"
  RATE_PLAN }o--|| RATE_PLAN : "derived from (parent)"
  RATE_PLAN }o--o| TAX_SET : taxed_by
  RATE_PLAN }o--o| POLICY : governed_by
  YIELD_RULE }o--|| PROPERTY : applies_to
  BOOKING_RULES |o--|| PROPERTY : limits
```

| Entity | Key fields | Notes |
|---|---|---|
| `RoomType` | `channex_room_type_id`, `title`, `count_of_rooms`, `occ_adults/children/infants`, `max_occupancy`, `default_occupancy`, `facilities[]`, `content`, `is_system_managed` | The sellable bucket. `is_system_managed` is true for `single_unit` properties. |
| `Unit` | `room_type_id`, `name`, `floor`, `attributes` (accessible, connecting, pets, view, wifi_name), `status`, `owner_agreement_id?` (`access` is no longer read: `WayIn` has taken its place; the column goes in a later migration, because during an update old instances still read it) | **Native.** Drives turnover, access codes, and owner attribution. For STR this is where the apartment's real-world detail lives. |
| `WayIn` | `property_id`, `unit_id?` (none: the place itself), `way` (`fixed`\|`per_guest`\|`met`), `opens` (`door`\|`key_box`), `code_enc?`, `digits`, `setter` (`office`\|`cleaner`), `notes` per language, `staff_note_enc?`, `since` | **Native, STR-critical.** How guests get into a place, and on top of it into one of its rooms: said once by the host ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)). |
| `RatePlan` | `channex_rate_plan_id`, `room_type_id`, `title`, `currency`, `sell_mode` (`per_room`\|`per_person`), `parent_rate_plan_id`, `derived_option`, `meal_plan`, `tax_set_id`, `policy_id` | Derived plans store their modifier and are *computed*, never hand-edited. |
| `OccupancyPrice` | `rate_plan_id`, `occupancy`, `base_offset` | Supports Channex's multi-occupancy `rates[]` payload. |
| `RoomTypePart` | `whole_id`, `part_id`, `units` | One place sold in more than one way ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)): one of the whole takes `units` of the part. Both are ordinary room types, in one property or in two. |
| `AvailabilityDay` | `property_id`, `room_type_id`, `date`, `available`, `kept`, `kept_why`, `kept_direct`, `open_direct`, `open_channels`, `taken`, `overbooked`, `synced_available`, `sync_state`, `updated_by`, `updated_at` | One row per room type per date. `available` is the rooms really free; `kept` and `kept_direct` are what the booking rules hold back ([06 §6.4](./06-inventory-and-rates.md)). `open_direct` and `open_channels` are generated from them: what the booking site offers and what Channex is sent. `synced_available` is what Channex confirmed. `taken` is how many are gone because the rooms were sold under another name, `overbooked` how many were sold beyond what exists. |
| `RateDay` | `rate_plan_id`, `date`, `rate`, `rates_by_occupancy`, `min_stay`, `min_stay_arrival`, `min_stay_through`, `max_stay`, `closed_to_arrival`, `closed_to_departure`, `stop_sell`, `synced_*`, `sync_state`, `source` | One row per rate plan per date. `source` is what wrote it last: `manual`, `bulk`, `undo`, `put_back`, `smart_pricing`, `derived`, an import… |
| `RateChange` | `rate_plan_id`, `source`, `changed_by?`, `changed_at`, `first_night`, `last_night`, `night_count`, `nights` | What one write changed on one rate plan: for each night that moved, every value with what it was and what it became ([06 CAL-8](./06-inventory-and-rates.md)). Never changed afterwards, kept for thirteen months. |
| `BookingRules` | `property_id` (key), `notice_days`, `notice_until`, `window_months`, `gap_nights`, `keep_rooms`, `release_days`, `applied` | How guests may book one place ([06 §6.4](./06-inventory-and-rates.md)); no row is no limit. `applied` holds the first and last night its calendar was last counted with, empty until a save has been counted. |
| `CalendarLink` | `room_type_id`, `name`, `site`, `url_enc` (with `url_host` and `url_hash`), `take_closed`, `state` (`active`\|`paused`\|`removed`), `next_read_at`, `read_at`, `failing_since`, `problem`, `empty_since`, `left_out`, `fetched_at` | A site that only shares its calendar, linked with one listing, both ways ([06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)). `fetched_at` is when that site last came for ours. |
| `CalendarLinkEntry` | `link_id`, `date_from/to`, `kind` (`stay`\|`closed`\|`taken`), `summary_enc`, `outcome` (`adds`\|`same`\|`clash`\|`left`), `booking_id?`, `block_id?`, `first_seen_at`, `alone_since`, `settled_at/by`, `gone_at` | One range of nights in that calendar and what it means here. Recognised by its nights, never by the site's own id: some sites make up new ones for every reading. |
| `YieldRule` | `scope`, `priority`, `trigger`, `action`, `guard_rails`, `enabled` | Deterministic, auditable, dry-runnable ([06](./06-inventory-and-rates.md)). |
| `Season` | `name`, `date_ranges[]`, `colour` | Calendar readability and bulk-edit targeting. |
| `TaxSet` / `Tax` | `logic`, `rate`, `applies_to`, `is_inclusive` | Mirrors Channex taxes and tax sets. Tourist tax per jurisdiction lives here. |
| `Policy` | `check_in/out_times`, `cancellation` | One per property: its house times, which Channex gets as the hotel policy, and what cancelling a direct booking costs ([10 BE-18](./10-booking-engine.md)), which stays here: Channex has no field for it, and every channel has its own terms. |
| `Photo` | `url`, `position`, `kind`, `room_type_id?`, `channex_photo_id` | Content push where channels support it. |

### Why two ARI tables

Channex separates availability (a property of the **room type** — real, unmodified
inventory) from rates and restrictions (a property of the **rate plan**). We mirror
that split exactly. Collapsing them makes derived rate plans and multi-occupancy
pricing impossible to model later.

**Volume at STR scale:** 200 single-unit properties × 1 room type × 730 days ≈ 146k
availability rows; × 4 rate plans ≈ 584k rate rows. Trivial for Postgres with
`(property_id, date)` range partitioning and a covering index on
`(rate_plan_id, date)`. The pressure at this scale is **not** row count — it is the
number of *provider calls and webhook registrations*, one set per property
([05](./05-channex-integration.md)).

## 3.4 Channels and connectivity

```mermaid
erDiagram
  PROPERTY ||--o{ CHANNEL_CONNECTION : has
  CHANNEL_CONNECTION ||--o{ CHANNEL_MAPPING : contains
  CHANNEL_MAPPING }o--|| RATE_PLAN : maps
  CHANNEL_CONNECTION ||--o{ CHANNEL_EVENT : logs
  CHANNEL_CONNECTION ||--o{ BOOKING : sources
  ORGANIZATION ||--o{ CHANNEL_ACCOUNT : holds
  CHANNEL_ACCOUNT ||--o{ CHANNEL_CONNECTION : "shared credentials"
  PROPERTY ||--o{ SYNC_OPERATION : queues
  PROPERTY ||--o{ INBOUND_WEBHOOK : receives
```

| Entity | Key fields | Notes |
|---|---|---|
| `ChannelAccount` | `org_id`, `adapter_code`, `credentials` (encrypted), `oauth_tokens`, `state` | **New for STR.** An Airbnb or Booking.com account spanning many properties. Connecting 200 listings must not mean entering credentials 200 times. |
| `ChannelConnection` | `property_id`, `channel_account_id?`, `channex_channel_id`, `adapter_code`, `settings`, `state`, `readiness`, `last_error`, `derived_option`, `is_active` | `state`: `draft` → `testing` → `mapped` → `active` → `paused` → `error` → `removed`. |
| `ChannelMapping` | `connection_id`, `rate_plan_id`, `ota_room_code`, `ota_rate_code`, `occupancy`, `rate_type`, `derived_option`, `status` | One row per mapped pair, mirroring the Channex mapping item. |
| `ChannelEvent` | `connection_id`, `type`, `severity`, `payload`, `acknowledged_at` | Feeds the health board from `sync_error`, `rate_error`, `disconnect_channel`, etc. |
| `SyncOperation` | `property_id`, `kind`, `payload_hash`, `date_range`, `state`, `attempts`, `dedupe_key` | The outbound ARI unit of work, coalescable. |
| `InboundWebhook` | `event`, `channex_property_id`, `payload`, `received_at`, `processed_at`, `dedupe_key`, `state` | Persist first, process second. Always. `payload` is what says where to look (event, time, ids), not the words of a guest ([05 HOOK-1](./05-channex-integration.md#552-handling-contract)). |

## 3.5 Reservations

```mermaid
erDiagram
  BOOKING ||--o{ BOOKING_REVISION : "history of"
  BOOKING ||--o{ BOOKING_ROOM : contains
  BOOKING_ROOM ||--o{ BOOKING_ROOM_DAY : "nightly price"
  BOOKING_ROOM }o--o| UNIT : assigned_to
  BOOKING }o--|| GUEST : for
  BOOKING }o--o| CHANNEL_CONNECTION : arrived_via
  BOOKING ||--o| FOLIO : bills_to
  BOOKING ||--o{ ACCESS_CREDENTIAL : grants
  FOLIO ||--o{ FOLIO_LINE : contains
  FOLIO ||--o{ PAYMENT : settled_by
  BOOKING ||--o{ BOOKING_SERVICE : extras
  BOOKING ||--o{ BOOKING_TAX : taxes
  BOOKING ||--o| PAYMENT_INSTRUMENT : guaranteed_by
```

| Entity | Key fields | Notes |
|---|---|---|
| `Booking` | `property_id`, `channex_booking_id`, `ota_reservation_code`, `channel_connection_id`, `status` (`new`\|`modified`\|`cancelled`), `arrival_date`, `departure_date`, `currency`, `total_amount`, `ota_commission`, `guest_id`, `mapping_state`, `acked_at`, `arrival_hour?`, `wishes_enc?`, `address_enc?` | The current projection. `mapping_state`: `mapped`\|`unmapped_room`\|`unmapped_rate`. Who has arrived, left or not come is noted per room (`stay_state`), never on the booking. The last three are when the guests come, what they asked for and where they live, the words and the address encrypted ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)). They belong to the booking, not to the guest: the next stay may be for another company. |
| `BookingRevision` | `booking_id`, `channex_revision_id`, `system_id`, `revision_type`, `raw_sealed`, `normalised`, `inserted_at`, `acked_at`, `diff_from_previous` | Append-only, held by a trigger. `system_id` is Channex's idempotency key. `raw_sealed` is what the channel sent, encrypted and without the card, kept for disputes; `normalised` is what we read in it (rooms, nights, prices, taxes) without the guest. |
| `BookingRoom` | `booking_id`, `room_type_id?`, `rate_plan_id?`, `checkin_date`, `checkout_date`, `occupancy` (adults/children/infants + `ages[]`), `guest_names`, `amount`, `assigned_unit_id?`, `placement?`, `here_since?` | Nullable inventory refs — Channex sends `null` when unmapped. `placement` is what the channel sold when a person put the guest somewhere else; `here_since` the first night there of a guest who was moved in the middle of a stay ([05 BK-9](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)). |
| `BookingRoomDay` | `booking_room_id`, `date`, `property_id`, `room_type_id`, `amount` | The nightly breakdown; the basis for revenue reports **and owner statements**. Each night names where it was slept, which need not be where the guest is now. |
| `StayMove` | `booking_id`, `booking_room_id`, `from_room_type_id`, `from_rate_plan_id?`, `from_unit_id?`, `to_room_type_id`, `block_id?`, `moved_by`, `moved_at` | Each time a person moved a stay ([08 §8.4b](./08-operations-and-turnover.md#84b-moving-a-stay)); what "Move back" restores. `block_id` is the block that keeps the old place closed. |
| `Guest` | `property_id`, `name`, `surname`, `email`, `phone`, `country`, `language`, `same_as?`, `email_key?`, `phone_key?`, `name_key?`, `keys_version`, `email_lent`, `phone_lent`, `news_at?`, `no_news_at?`, `barred_at?`, `barred_by?`, `barred_why_enc?`, `erased_at?` | Who booked one stay, as it was said then (§3.5a). PII: encrypted, access-logged, erasable. `same_as` names the row that stands for the person. The keys are fingerprints to find them by; `_lent` says that the address or the number belongs to the channel. `language` follows the latest booking that names one: it is the language we write to them in. |
| `GuestApart` | `guest_id`, `other_id`, `said_by?`, `said_at` | Two rows a person said are two people, whatever their name and address say. |
| `AccessCredential` | `booking_id`, `unit_id?` (none: the door of the whole place), `opens`, `made_by` (`fixed`: the place's own code; `guest`: made for this stay; `hand`: typed for this stay), `value_encrypted`, `valid_from`, `valid_to`, `issued_at`, `set_at?` (since when the door knows it), `set_from?`/`set_to?` (the hours the lock has with it), `set_by?`, `removed_at?`, `revoked_at?`, `revoke_reason?`, `delivery_state` | **STR-critical.** One per door a stay passes, time-boxed, gone with the stay, told once the door knows it (OPS-15). Never logged. |
| `PaymentInstrument` | `booking_id`, `type`, `card_type`, `masked_number`, `expiry`, `vcc_balance`, `vcc_effective_from/to`, `provider_token_ref` | **Never a raw PAN.** Metadata plus a provider token reference. |
| `BookingService` / `BookingTax` | `name`, `amount`, `is_inclusive`, `withheld_by_ota` | Channex distinguishes taxes from *collected* (OTA-withheld) taxes; the flag changes both payout and statement maths. |
| `Folio` / `FolioLine` / `Invoice` | see [08](./08-operations-and-turnover.md) | Native. Channex has no billing concept. |
| `Payment` | `folio_id`, `method`, `amount_minor` (below nought: money back), `state` (`captured`\|`refunding`\|`refunded`\|`failed`), `refund_of?` (the payment it returns), `provider_ref?`, `reason?`, `received_at`, `asked_at?` (when the processor was last asked to send it back), `last_error?`, `created_by?` | What came in and what went back, each an entry of its own ([10 PAY-9](./10-booking-engine.md#104b-money-that-follows-the-booking)). A refund on its way counts as gone, a refused one for nothing. |
| `PaymentSchedule` | `booking_id`, `kind` (`rule`\|`request`), `due_on`, `amount_minor`, `state` (`scheduled`\|`paid`\|`cancelled`), `attempts` (refusals of the kept card), `last_error`, `tried_at`, `link_token_hash/enc`, `asks`, `asked_at`, `told_for?`/`told_minor?` (the charge the guest was told about) | What a guest is still to pay and when, worked out again when the stay changes ([10 PAY-6](./10-booking-engine.md#104b-money-that-follows-the-booking)); what happens next with it is worked out, never stored ([10 PAY-11](./10-booking-engine.md#104d-collecting)). |
| `Deposit` | `booking_id`, `amount_minor`, `currency`, `opens_days_before`, `return_days_after`, `return_on?` (another day than the agreed one), `state` (`asked`\|`held`\|`settling`\|`returned`\|`kept`\|`part_kept`\|`waived`\|`lapsed`), `how?` (`hold`\|`charge`\|`hand`), `method?`, `provider_ref?`, `held_at?`, `holds_until?`, `damage_minor`, `kept_minor`, `reason?`, `payment_id?` (what was kept of it), `refund_ref?` (what went back), `last_error?`, `link_token_hash/enc`, `asks`, `asked_at`, `created_by?` (none: it came with the payment plan) | A guest's money against damage, beside the payments and never among them ([08 §8.9b](./08-operations-and-turnover.md#89b-damage-deposits)). At most one is `asked` for a booking. |
| `PaymentAttempt` | `hold_id`, `schedule_id` or `deposit_id`, `booking_id?`, `amount_minor` (nought: a card is only kept), `currency`, `provider`, `intent_ref?`, `state` (`open`\|`left`\|`paid`\|`failed`\|`dropped`\|`returning`\|`returned`), `failure?`, `source` (`guest`\|`auto`\|`staff`), `payment_id?`, `refund_ref?`, `created_by?`, `settled_at?` | One try to pay, written down before the processor is asked ([10 PAY-10](./10-booking-engine.md#104d-collecting)). At most one is `open` for a checkout, an amount and a deposit. Holds no name, address or card. |

### Booking projection rule

On each revision: append the revision, recompute the projection, emit a domain
event describing the *diff*. Consumers — availability recalculation, turnover
tasks, access credentials, notifications, statements, reports — subscribe to the
diff. Late or out-of-order revisions are ordered by `(inserted_at, system_id)`; a
stale revision updates history without regressing the projection.

### 3.5a Who a guest is

A booking says who booked it, and says it again differently next time: another spelling, an address
the channel lends for one stay, a number and no address. So every booking has a `Guest` row of its
own that keeps what was said then, and the rows of one person point at one of them (`same_as`, one
step, never a chain). The **person** is that row and all that point at it. Whatever is known about
somebody is read across their rows, so joining and taking apart are one column and lose nothing.

- **By the rules.** Rows are one person when they share `email_key` or `phone_key` and the names can
  be one person's ([08 GST-1](./08-operations-and-turnover.md#812-guests)). `email_key` is made of the
  address in lower case, without a "+tag" and, at Gmail, without dots; `phone_key` of the last eight
  digits; `name_key` of the first given name and the first surname, in whichever order they came. They
  are HMAC-SHA256 under a key derived from the master key and hold the organization: nobody can try
  addresses against a copy of the database, and one guest has other keys at another host's.
  `keys_version` says by which rules they were made; the night job makes older ones again, also for
  the rows from before there were keys, where one row could stand for several bookings.
- **By a person.** "Same person" joins, "Two people" writes a `GuestApart`, and a stay that is taken
  out of a person leaves with one against everything that stays. The rules never join two rows that a
  person set apart, and never take apart what a person joined.
- **When two write at once.** Two bookings of one new guest in the same second make two people; the
  night job joins them. Whoever writes about several takes the bookings first, then the guests, then
  the conversations.
- **When they are gone.** An erased guest keeps the row with `erased_at`, the country and nothing
  else, because the booking still points at it, and each row stands for itself again: that several
  stays were one person's says who it was. A row that no booking, no conversation and no note names
  is deleted at night.

## 3.6 Operations: turnover, cleaning, maintenance

For STR this replaces the front desk. A missed same-day changeover is a one-star
review and a refund.

| Entity | Key fields | Notes |
|---|---|---|
| `Unit.status` | `clean`\|`dirty`\|`in_progress`\|`inspected`\|`out_of_order`\|`out_of_service` | `out_of_order` reduces sellable availability; `out_of_service` does not. |
| `TurnoverTask` | `unit_id`, `date`, `type` (`changeover`\|`departure`\|`mid_stay`\|`deep`\|`inspection`\|`linen`\|`extra`), `window_from/to`, `is_same_day`, `assignee_id?`, `assigned_by?`, `crew_id?`, `added_by?`, `skipped_by?`, `declined[]`, `state`, `checklist[]`, `notes`, `duration_actual` | Generated from booking diffs, or added by hand (`added_by`). `assigned_by` is the person or the API key who gave it to somebody; empty when it is theirs by itself, as whoever cleans there regularly ([08 CLN-2](./08-operations-and-turnover.md#87a-a-link-of-somebodys-own)). `declined`: who said that they cannot, when, and why (CLN-5). `is_same_day` (departure and arrival on one date) drives priority and the hard time window. One open task per unit, date and type; cancelled ones stay for the record. `skipped_by` marks a clean somebody said is not needed ([08 OPS-12](./08-operations-and-turnover.md)). |
| `CleanPhoto` | `task_id`, `item_key?`, `issue_id?`, `bytes`, `size`, `sha256`, `taken_by`, `taken_at` | A photo taken at a clean, made small on the phone: of a step of its list, of a problem, or of the home when it names neither ([08 OPS-8](./08-operations-and-turnover.md#87-the-phone-page-of-cleaners-and-technicians)). The same photo sent twice is one. |
| `Crew` | `org_id`, `name`, `members[]`, `service_area`, `skills` | Cleaners and companies serving many properties. |
| `TaskAssignment` | `task_id`, `assignee_id`, `sequence`, `travel_minutes_estimate`, `accepted_at` | Ordered day route per cleaner — units are spread across a city, not a corridor. |
| `MaintenanceIssue` | `unit_id`, `reported_by`, `severity`, `category`, `description`, `state`, `blocks_availability`, `vendor_id?`, `cost` | Raised from a turnover; may create a `UnitBlock` and become an owner-billable expense. |
| `UnitBlock` | `unit_id`\|`room_type_id`, `date_range`, `reason` (`maintenance`\|`owner_stay`\|`staff`\|`renovation`\|`closed_before`, which came along with a listing, 05 MOVE-3\|`calendar_link`, nights a linked site has closed, [06 §6.7a](./06-inventory-and-rates.md#67a-linked-calendars-sites-without-a-connection)), `reduces_availability`, `calendar_link_id?` | Owner stays are a defining STR case and feed the statement. |
| `Checklist` | `org_id`, `task_type`, `property_id?`, `items[]` (each with `requires_photo`) | One per kind of clean for all places, and one per kind for what a single place needs besides; completion is evidence for owners and for disputes. |
| `SupplyItem` / `SupplyCount` | `unit_id`, `item`, `par_level`, `counted` | Linen and consumables. v2. |
| `Note` | `subject_type/id`, `body`, `pinned`, `visibility` (`staff`\|`cleaners`), `author_id` | Attachable to booking, guest, unit, property or owner; today to a booking or to a guest, as a person: it stands on every stay of theirs. `cleaners` is read by those who clean before the stay and after it as well ([08 OPS-19](./08-operations-and-turnover.md#86-the-turnover-board)). |

**How places are cleaned** is a setting, not a table: `settings.cleaning` of the organization for all
of them and of a property where it differs, with how long a clean takes, every how many nights a long
stay gets one, and `who`, whose cleans the new ones are ([08 OPS-13](./08-operations-and-turnover.md#86-the-turnover-board)).

## 3.7 Messaging

```mermaid
erDiagram
  PROPERTY ||--o{ MESSAGE_THREAD : has
  MESSAGE_THREAD ||--o{ MESSAGE : contains
  MESSAGE ||--o{ ATTACHMENT : has
  MESSAGE_THREAD }o--o| BOOKING : about
  MESSAGE_THREAD }o--o| GUEST : with
  MESSAGE_THREAD ||--o{ THREAD_ASSIGNMENT : assigned
  MESSAGE_THREAD ||--o{ AUTO_ANSWER : "answered by itself, or why not"
  ORGANIZATION ||--o{ MESSAGE_TEMPLATE : owns
  ORGANIZATION ||--o{ AUTOMATION_RULE : owns
```

| Entity | Key fields | Notes |
|---|---|---|
| `MessageThread` | `channex_thread_id`, `provider` (`booking_com`\|`airbnb`\|`expedia`\|`direct`), `booking_id?`, `guest_id?`, `state` (`open`\|`closed`\|`no_reply_needed`), `unread_count`, `last_message_at`, `first_response_due_at`, `kind` (`booking`\|`inquiry`), `by_hand` | Airbnb inquiries arrive as threads with **no booking** — the model must allow it. `by_hand`: only people answer in it ([09 ANS-7](./09-messaging-and-inbox.md#92b-answers-that-go-out-by-themselves)). |
| `Message` | `thread_id`, `direction`, `author_type` (`guest`\|`staff`\|`system`\|`automation`), `author_id?`, `body`, `sent_at`, `provider_message_id`, `delivery_state`, `template_id?` | `delivery_state`: `queued`\|`sent`\|`failed`. OTA sends do fail. |
| `MessageTemplate` | `name`, `locale`, `channel_scope`, `body`, `category` | A saved reply: all rows with one name are the same reply in several languages. **Org-scoped**, not property-scoped: 200 listings cannot each own a copy. Fields resolve per property/unit/booking. |
| `AutomationRule` | `name`, `trigger`, `offset_days`, `at_local_time`, `texts` (`{language: text}`), `main_locale`, `conditions` (channels, places, length of stay, free night), `quiet_hours`, `enabled`, `since`, `version` | An automatic message: it owns its words. Org-scoped; it can be for some places only ([09 §9.5](./09-messaging-and-inbox.md)). |
| `AutomationRun` | `rule_id`, `booking_id?`, `thread_id?`, `dedupe_key`, `state` (`sent`\|`held`\|`skipped`), `reason`, `message_id?` | What became of one message of one guest; one per guest and occasion (AUTO-4). |
| `AutoAnswer` | `thread_id`, `message_id`, `state` (`waiting`\|`sent`\|`left`\|`closed`\|`passed`\|`stopped`), `reasons`, `asks`, `due_at?`, `sent_message_id?`, `wrong_at?`, `settled_by?` | One time a guest waited, where the property answers by itself: what became of it, and why ([09 §9.2b](./09-messaging-and-inbox.md#92b-answers-that-go-out-by-themselves)). |
| `Attachment` | `message_id`, `filename`, `content_type`, `provider_ref`, `scan_state` | The file stays with the provider and is read through `provider_ref` when somebody looks ([09 MSG-30](./09-messaging-and-inbox.md#92-conversation-view)). |

## 3.8 Owner management

The module no competitor does well, and the reason an STR manager switches.

```mermaid
erDiagram
  OWNER ||--o{ OWNER_AGREEMENT : signs
  OWNER_AGREEMENT }o--|| PROPERTY : covers
  OWNER_AGREEMENT ||--o{ OWNER_STATEMENT : produces
  OWNER_STATEMENT ||--o{ OWNER_STATEMENT_LINE : contains
  OWNER_STATEMENT ||--o| OWNER_PAYOUT : settled_by
  OWNER_EXPENSE }o--|| PROPERTY : incurred_at
  OWNER_EXPENSE }o--o| OWNER_STATEMENT : billed_on
  MAINTENANCE_ISSUE }o--o| OWNER_EXPENSE : produces
  BOOKING_ROOM_DAY }o--o| OWNER_STATEMENT_LINE : "revenue basis"
```

| Entity | Key fields | Notes |
|---|---|---|
| `OwnerAgreement` | `owner_id`, `property_id`, `unit_ids[]?`, `model` (`commission_pct`\|`fixed_fee`\|`tiered`\|`guaranteed_rent`), `rate`, `commission_basis` (`gross`\|`net_of_ota_commission`\|`net_of_tax`), `deductibles[]`, `payout_schedule`, `payout_day`, `currency`, `vat_treatment`, `effective_from/to`, `document_ref` | `commission_basis` is the field every spreadsheet gets wrong and every dispute is about. It is explicit, versioned, and shown on the statement. |
| `OwnerStatement` | `agreement_id`, `period_from/to`, `state` (`draft`\|`approved`\|`sent`\|`paid`\|`disputed`), `gross_revenue`, `ota_commission`, `withheld_tax`, `management_fee`, `expenses_total`, `adjustments`, `net_due`, `currency`, `pdf_ref`, `approved_by`, `sent_at` | Immutable once `sent`; corrections are credit-note-style adjustments on the next period, never edits. |
| `OwnerStatementLine` | `statement_id`, `kind` (`booking_revenue`\|`ota_commission`\|`management_fee`\|`cleaning`\|`expense`\|`tax`\|`owner_stay`\|`adjustment`), `booking_id?`, `expense_id?`, `date`, `description`, `amount` | Every line traces to a booking night or an expense. No unexplained totals. |
| `OwnerExpense` | `property_id`, `unit_id?`, `date`, `category`, `vendor`, `amount`, `receipt_ref`, `rebillable`, `approved_by`, `statement_id?` | Photographed receipts from the field; approval before it reaches a statement. |
| `OwnerPayout` | `statement_id`, `amount`, `method`, `provider_ref`, `state`, `paid_at`, `failure_reason` | Via a `PayoutProvider` port. Manual/bank-transfer recording is fully supported. |
| `OwnerDocument` | `owner_id`, `kind`, `file_ref`, `expires_at` | Contracts, insurance, tax forms. |

**OWN-1** Statement arithmetic is pure, deterministic and property-based tested. It
is recomputable from source data at any time, and a regenerated draft for the same
period must be byte-identical.
**OWN-2** A cancellation or modification landing after a statement is sent creates
an adjustment line on the next statement, with a link to the original.
**OWN-3** Owners see their own properties only, ever, enforced by scope and proven
by test.

## 3.9 Reviews, insight and platform

| Entity | Notes |
|---|---|
| `Review` / `ReviewResponse` | Mirrors the Channex reviews collection; responds where the OTA allows. |
| `AuditLog` | `org_id`, `actor`, `action`, `subject`, `before`, `after`, `surface`, `ip`, `request_id`, `occurred_at`. Append-only, hash-chained per org: the hash is of the entry as the database gives it back. |
| `OutboxEvent` | Transactional outbox: domain events written in the same transaction as the state change, then published. How "no silently lost booking" is guaranteed. |
| `Notification` | One row per person and piece of news: kind, place, what it is about (ids, dates, amounts, never a name or a guest's words), when it was seen, read, sent and dealt with ([09 §9.11](./09-messaging-and-inbox.md#911-notifications)). |
| `NotificationSettings` / `PushDevice` | What each person wants on their devices and by mail, their quiet hours; the browsers they allowed, sealed. Slack is a plugin ([12 §12.7](./12-platform-admin-and-billing.md)). |
| `SavedView` | A list view somebody keeps under a name. |
| `Budget` | `property_id`, `month`, `room_revenue_minor`: what a property is meant to earn in the nights of a month ([11 §11.2b](./11-dashboards-and-analytics.md#112b-the-reports-overview)). |
| `OpportunityDecision` | `press_id`, `property_id`, `room_type_id?`, `booking_id?`, `kind`, `key`, `nights[]`, `decision` (`done`\|`hidden`), `hidden_until?`, `operation_id?`, `message_id?`, `decided_by?`, `decided_at`: what somebody did about an opportunity, or that they do not want to hear about it. The opportunities themselves are never stored ([11 §11.8](./11-dashboards-and-analytics.md#118-opportunities) OPP-4). |
| `ReportSchedule` | `report_key`, `filters` (`propertyId?`), `cadence` (`daily`\|`weekly`\|`monthly`), `format`, `language`, `recipients[]`, `enabled`, `created_by`, `last_sent_at?`: a report that goes out by email. It can do no more than `created_by` ([11 §11.3](./11-dashboards-and-analytics.md#113-report-catalogue) REP-6). |
| `PluginInstallation` | `plugin_id`, `version`, `scope`, `config`, `granted_permissions[]`, `state`. |
| `Plan` / `Subscription` / `UsageRecord` | Billing, in v1 ([12](./12-platform-admin-and-billing.md)). |

## 3.10 Invariants

Each gets a database constraint where possible, and an integration test always.

- **INV-1** Every `Property` belongs to exactly one `Organization` and at least one
  `PropertyGroup` (Channex requires group membership).
- **INV-2** `AvailabilityDay.available` ≥ 0 and ≤ `RoomType.count_of_rooms` minus
  blocking `UnitBlock`s for that date, and never more than what is left of everything the
  room type is made of ([06 §6.2a](./06-inventory-and-rates.md#62a-the-same-rooms-under-several-names)).
- **INV-3** Unique `(room_type_id, date)` on `AvailabilityDay`; unique
  `(rate_plan_id, date)` on `RateDay`.
- **INV-4** `BookingRevision.system_id` is globally unique — the duplicate-delivery
  guard.
- **INV-5** A `Booking` has ≥1 `BookingRoom`, and `arrival_date` < `departure_date`
  unless it is a same-day cancellation.
- **INV-6** A derived `RatePlan` cannot be its own ancestor; derivation depth ≤ 3.
- **INV-7** No `PaymentInstrument` or `AccessCredential` row may contain a
  PAN-shaped value — enforced by a check constraint *and* a pre-commit scanner.
- **INV-8** `ChannelMapping` may not reference a `RatePlan` from a different
  property than its connection.
- **INV-9** Deleting a `RoomType` or `RatePlan` referenced by an active
  `ChannelMapping` is refused; unmap first.
- **INV-10** Every tenant-data table has a non-null `org_id` (or a parent chain to
  one) and is protected by row-level security.
- **INV-11** A `single_unit` property has exactly one `RoomType`
  (`count_of_rooms = 1`) and exactly one `Unit`, both system-managed.
- **INV-12** Overlapping `OwnerAgreement`s for the same property and date range are
  refused — otherwise a booking night could be paid out twice.
- **INV-13** A `sent` `OwnerStatement` is immutable; its lines may not be inserted,
  updated or deleted. One word of a line can change: the name of a guest who was forgotten
  becomes "Guest" ([08 GST-6](./08-operations-and-turnover.md#812-guests)). The trigger lets
  nothing else of the line through, no amount and no day.
- **INV-14** A stay has exactly the `AccessCredential`s of the doors it passes, within one minute
  of the revision applying: none after a cancellation or a no-show, that of the new room after a
  move, and the hours of the new dates when they move (the code itself stays, its guest knows it).
