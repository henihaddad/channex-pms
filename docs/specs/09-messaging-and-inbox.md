# 09 — Messaging & the Unified Inbox

**Status:** `accepted` — implemented in M4 (v0.3, 2026-09-02); see §9.10 for what shipped and what is deferred. Revised 2026-08-21: templates and automation are org-scoped; access-code delivery is a core automation. Revised 2026-12-27: the inbox autopilot (§9.11) and team notices (§9.12). Revised 2026-12-28: notifications on the phone (§9.13).

**Primary personas:** `guest_relations`, `reservations_agent`, `property_manager`.

Channex unifies guest chat for **Booking.com, Expedia and Airbnb** (EPS/EAN
bookings excepted) behind one Messages API, and it requires the Messages
application to be installed on the property. That single API is what makes a
credible open-source unified inbox possible at all.

Booking.com scores properties on response time, and Airbnb inquiries convert or
expire within hours. So the inbox is not a nice-to-have — it is revenue.

## 9.1 Inbox layout

Two panes (design canvas, November 2026): the **thread list** with four views in
front as chips (Needs reply · n, Past target · n, Arriving, All; the other views
behind "⋯"), a search box and the property filter above the list, and the
**conversation** beside it; the first conversation opens by itself without being marked as read. A row shows the guest, how long they have waited (a chip in
words, "Overdue" or "20 min left", amber past the target), property ·
channel · where they are in the stay, and the last line ("You: …" when we wrote
last, "Automatic: …" when a rule or the autopilot did). While the guest waits, that line is their
question, also when a rule has sent something since. The conversation header carries the booking in one line (property, dates,
nights, channel) with Reservation and Assign; close, no-reply-needed, snooze and
tags sit behind "⋯". Messages read as a chat, and a pill says how long ago the guest
wrote against the reply target. Keys: J / K next and previous conversation, R reply,
S suggest a reply, E close, A assign, ⌘↵ send; the single letters work only while focus is in
the list or the conversation and never while typing, and a closed conversation shows Reopen
right under its header. The composer clears its text only once the send succeeded and is
disabled while it runs; a failed send keeps the text and says why. A conversation opens at its
newest message, like in any messenger, and older ones are above it. The guest's name leads to the
reservation, and an open Airbnb request (§9.2) stands above the messages with its buttons. On a phone
the list and the conversation are two screens, and the conversation has the whole of the second one:
who it is with stays on top, the box to write in stays at the bottom, and "‹" goes back to the list.

A question an owner asks about a statement is a conversation here too, with a card that leads to the
statement; the answer goes to them by mail and stands on the statement's page
([17 PORT-2](./17-owner-management.md#175-the-owner-portal)).

Thread list rows show: guest name, channel badge, last message preview, unread
count, stay dates, an **SLA chip** (time remaining to first response), assignee
avatar, and state (`open` / `closed` / `no reply needed`).

Filters and views:

| View | Definition |
|---|---|
| **Needs reply** *(default)* | Open, last message inbound, no answer since: neither a person's nor the autopilot's (AUTO-3c) |
| **Past target** | First-response due within 30 min, or already past the target |
| **Assigned to me** | — |
| **Unassigned** | Open with no assignee |
| **Inquiries** | Threads with no booking (Airbnb pre-booking) |
| **Arriving today / tomorrow** | Linked booking arrival window |
| **In house** | Guest currently staying |
| **Snoozed** | Hidden until a chosen time |
| **All / Closed** | — |

Additional filters: channel, property (portfolio inbox across properties),
language, tag, date range. Full-text search across message bodies, guest names and
OTA references.

- **MSG-1** Portfolio roles get a **cross-property inbox** with a property column;
  property roles see only theirs.
- **MSG-2** The nav badge counts the conversations in *Needs reply*, the number the Inbox opens with
  and the app's icon shows, and turns amber when one is past the target. It does not count unread
  messages: what the autopilot answered or somebody closed asks nothing of anybody.

## 9.2 Conversation view

- Chronological messages with clear authorship: **guest**, **staff** (named),
  **system** (OTA notices), **automation** (rule name shown).
- A **booking context sidebar**: dates, room, rate plan, total, balance, arrival
  status, special requests, previous stays, and quick actions (assign room, add
  note, view booking). Answering "can I check in early" should not require opening
  another tab.
- **Airbnb request cards**: an inquiry, a request to book or a change to a booking as a card with
  what a host has to know before they answer. The same cards form the requests queue under
  Reservations, oldest deadline first, there with the guest's own words.
  - Who asks, for which nights, with how many guests, children and pets; **what the host would
    receive**, as an amount; for a change, the booking as it is now.
  - **Whether the nights are free.** Looked up in our own calendar each time the card is shown, in
    the room type that was asked for. The guest's own nights count as free for a change. When they
    are taken, *yes* is no longer the button that stands out.
  - **Until when an answer counts**, on the home's clock, with the hours that are left; red in the
    last six. Airbnb gives the hour with an inquiry. A request to book comes without one: it lapses
    24 hours after it was made, however far away the stay is. A change can be answered until the
    stay begins.
  - **What each answer does**, in one line: a pre-approval is not a booking and holds nothing by
    itself (one tick keeps the nights off Instant Book meanwhile); a special offer is the price of
    the whole stay, and Airbnb takes its fee from it; *withdraw* takes back a change that came from
    the host's side and does not cancel the booking.
  - Declining asks for the reason and picks none in advance: with "the dates are not available", and
    also when a request lapses, Airbnb closes those nights until the host opens them there.
- Attachments inline (images previewed, documents downloadable), stored in our
  object store and pushed to the provider.
- Delivery states per message: `queued`, `sent`, `failed` with a retry button. A
  failed OTA send is shown as failed. We never render an undelivered message as
  delivered.
- Channel capability awareness: attachment upload, thread closing and Booking.com's
  **"no reply needed"** control appear only where the provider supports them.

### Internal notes vs guest messages

**The single most dangerous UI in this product is a composer that can send an
internal note to a guest.** Therefore:

- **MSG-3** Notes and guest replies are separate, visually distinct composers —
  different background colour, different label, different button text.
- **MSG-4** The guest composer always names the recipient and channel on the send
  button: "Send to Ana via Booking.com".
- **MSG-5** Switching composer mode clears nothing but requires re-confirmation if
  text is present.
- **MSG-6** Internal notes are never transmitted to any provider, enforced at the
  domain layer with a dedicated test, not merely by UI wiring.

## 9.3 Composing

- **Templates** (org-scoped — 200 listings share one library) with variable
  interpolation (`{{guest.first_name}}`, `{{booking.arrival}}`,
  `{{unit.wifi_name}}`, `{{unit.access_instructions}}`, `{{property.address}}`), organised by
  category, filtered to the current channel, and previewed with real values before
  sending.
- **Multi-language templates** — a locale variant is auto-selected from the guest's
  language, with a manual override.
- **Guest guide variables** — every section of the property's guest guide
  ([10 §10.6b](./10-booking-engine.md)) is readable as `{{guide.<section>}}` and every
  structured field as `{{guide.<section>_<field>}}`, so a pre-arrival template answers the
  Wi-Fi and parking questions with the same words the portal shows. Only a published guide
  resolves (GUIDE-1), in the guest's language by the same rule as a locale variant; an
  unwritten section is reported as missing, never sent as a blank line.
- **What a stay can add** — `{{stay.offers}}` is written from the calendar when the message goes
  out: the hours and nights this guest can really have, with their prices, in the guest's language
  ([10 §10.5a](./10-booking-engine.md#105a-extras-around-a-stay)); `{{stay.page}}` is the link to
  the page of the stay. On a channel that forbids such links the page is left out. A text whose
  `stay.` variables have nothing to say is not sent at all, and the run is logged as held back.
- **What a guest still has to answer** — `{{stay.check_in}}` is the guest's own link to the online
  check-in ([10 §10.6a](./10-booking-engine.md#106a-online-check-in)), with nothing around it, and
  has a value only while something is missing and the channel allows the link.
- **What is still to pay** — `{{stay.pay}}` is the link that asks for everything open on the bill
  ([10 §10.4c](./10-booking-engine.md#104c-payment-links)). A text that needs it is not sent when
  nothing is open or the guest pays on their channel. Testing a rule only shows what the address
  looks like and makes no link.
- **Values are worded for people, in the language of the template.** `{{booking.arrival}}` reads
  "Monday 12 October", `{{access.valid_from}}` "Monday 12 October at 14:00" in the listing's time
  zone, `{{booking.total}}` "€412.50", and `{{property.address}}` is written as on an envelope, with
  the postcode where the country puts it.
- **The way in waits with the door code.** Where a listing holds the way in back until the online
  check-in is done (CHK-5), a text that uses the door code, the unit's access instructions or a
  sensitive section of the guide is not sent before; the template picker says which part waits.
- **No guest reads a placeholder.** A reply that still holds a variable is refused by the send
  button, which names it.
- **Words that depend on a value.** What stands between `[[` and `]]` is left out as a whole when
  a variable in it has no value for this stay, together with the gap it would leave:
  `[[Parking: {{guide.parking}}]]` is a line in one listing and nothing in the next. A text whose
  optional parts are the only ones with something missing is sent; outside of them a missing value
  still stops an automatic message, because half a sentence is worse than none.
- **One message, one name, a text per language.** The templates of one name are one message; each
  guest gets the one in their language. Giving it a new name renames every language of it, and a
  second text in the same language is refused with a link to the first. Archiving a text hands its
  rules to the message in another language; with the last one its rules are switched off, and the
  page says so before. An archived text does not keep its name to itself.
- **The editor shows what the guest will read** (guest relations): the page lists every message
  once, with its languages and what sends it, and beside it the text with a preview that follows
  the typing, for a made-up guest of a real listing. Values are put in by a button in the host's
  own words, so nobody has to know how a variable is spelled, and what is missing at which listing
  is named with a link to the page where it is written down.
- **Single braces are accepted** — `{guide.wifi_name}` interpolates exactly as
  `{{guide.wifi_name}}` (the guide editor shows the shorter form). A variable that does not
  resolve is left in the text as it was typed and reported as missing; braces around
  anything that is not `section.key` are left alone.
- **Snippets** for `/`-triggered quick insertion.
- **Translation** — inbound messages can be translated for staff and outbound
  drafts translated to the guest's language, always showing both versions before
  send. Never send a translation the sender has not seen.
- **Suggested replies** — "Suggest a reply" drafts an answer to the last thing the guest
  asked, from the property's guest guide ([10 §10.6b](./10-booking-engine.md)). Keywords in
  the launch locales decide which sections were asked about; the draft is the manager's own
  words, in the guest's language, and the composer labels what it used. Two things the
  manager needs to know travel with it: that the draft quotes a section the portal is still
  holding back (GUIDE-2), and that the guide does not answer a question we recognised — the
  second links to the guide, because writing the section once stops the question coming back.
  Nothing is sent: the draft fills the box and a human presses send.
- **AI-assisted drafts** — **optional, opt-in, off by default**, implemented as a
  plugin behind the `LlmProvider` port so a self-hoster can point it at a local
  model or nothing at all. A generated draft is always clearly labelled and always
  requires a human to press send (the autopilot of §9.11 sends the host's own words, never a
  model's). No guest PII leaves the deployment unless the
  operator explicitly configures an external provider and accepts it in writing: the port's
  input type carries the question, the guide text and dateless stay facts, and has no field
  for a name, a contact or the thread's history, so this holds by construction. With no
  provider configured the guide alone answers, which is the useful default.
- **Scheduled send** with quiet hours (§9.5).

## 9.4 Assignment, collision and SLA

- Manual and rule-based assignment (by channel, language, property, round-robin).
- **Collision detection**: presence indicators show who is viewing or typing in a
  thread, plus a warning when someone else has an unsent draft. Two staff answering
  the same guest is a visible embarrassment worth engineering against.
- **SLA timers** per channel with configurable targets (default: first response
  30 min, resolution 24 h), business hours awareness, escalation notifications, and
  a breach report.
- **"No reply needed"** on Booking.com threads is a first-class action, because it
  protects the response-time score without a fake reply.
- **Snooze**, **tag**, **close** and **reopen**, with reasons recorded. Snooze offers
  "Tomorrow, 09:00" and the coming Monday at 09:00, or a typed time, all in the property's
  time zone (as is an Airbnb request's respond-by deadline).

## 9.5 Automation

The Automation page reads as the guest journey (design canvas): rules grouped by
phase (Booking, Before arrival, During the stay, After check-out), each one row with
its moment, name, channels and properties, an On/Off switch and Edit; the selected
rule's editor sits beside the timeline and edits the rule's message together with the
rule (a changed body updates its template). Above it: messages sent, held back by the
guards, review requests sent and reviews received over 30 days, and the number of rules
switched off.

Rules over triggers, with conditions and quiet hours:

| Trigger | Typical automation |
|---|---|
| Booking confirmed | Thank-you + directions + check-in instructions |
| T-3 days before arrival | Pre-arrival details, upsell, early check-in offer |
| T-1 day | Arrival-day logistics, door code where applicable |
| Access window opens (configurable, e.g. T-1 day 17:00) | **Door code / lockbox delivery** — the STR-critical automation; pulls from `AccessCredential`, never sends before the window, resends on rotation |
| Check-in completed | Wi-Fi, amenities, house manual, contact details |
| After arrival (the next morning unless changed; never on the day they leave) | "Is everything all right?", while it can still be put right |
| Mid-stay (stay ≥ 3 nights) | Satisfaction check |
| Before departure (the evening before unless changed; never before the arrival day) | Departure info, late-checkout offer |
| Check-out day | Departure info |
| T+1 after departure | Thank-you + review request |
| Inquiry received (Airbnb) | Immediate acknowledgement + availability answer |
| Message received outside business hours | Auto-acknowledge with response window |
| Booking cancelled | Cancellation confirmation |

A rule reaches as far as it says. Every stay that was booked, changed or cancelled since the last
run is looked at however far away it is, and around the calendar the furthest rule decides: thirty
days before arrival and three weeks after departure both work. (Until December 2026 only arrivals
within two weeks and departures of the last two days were looked at, so most guests were never
thanked for booking.)

Requirements:

- **AUTO-1** Quiet hours in **property-local** time; nothing sends at 03:00.
- **AUTO-2** Rate limits per guest (default max 2 automated messages per day, 12 per
  stay) — automation must never feel like spam. Only messages a rule sent are counted, not the
  autopilot's answers or a colleague's. (Until December 2026 it was 1 and 4, which a door code and a
  departure note already used up. Twelve, because a guest of a host who has switched on every
  ready-made message hears eleven, and the goodbye must not be the one that is held back.)
- **AUTO-3** Automation pauses on a thread the moment a guest replies, handing over
  to a human, until a human closes the loop.
- **AUTO-3a The way in always goes out.** A message that says how to get in, or links to the online
  check-in the door code waits for, is not stopped by AUTO-2 or AUTO-3: without it nobody opens the
  door, whatever else was written that day. Quiet hours and the kill switch still apply.
- **AUTO-3b Nobody is asked twice.** A rule can carry the condition *only while the online check-in
  is not done*. It then goes to those guests only, and waits when one of them got the link in the
  last 20 hours, from whichever rule or colleague.
- **AUTO-3c A message at its hour is no answer.** The door code goes out on the day before arrival
  whatever the guest has just asked, and "we have your message" goes out at night. Neither takes the
  question off *Needs reply*, stops the response clock, keeps the autopilot from reading it or the
  phone from ringing. An answer is what a person wrote, here or in the channel's app, or a full
  answer of the autopilot. (Until December 2026 any outbound message counted, so a question that
  came in just before a scheduled message was gone from the list with nobody having read it.)
- **AUTO-4** Every automated message is labelled in the thread with its rule and
  version, and is fully audited.
- **AUTO-5** Test-send to a staff address before enabling, plus a preview against a
  real upcoming booking.
- **AUTO-6** A per-property kill switch stops all automated messaging instantly.
- **AUTO-7** **No marketing content through OTA channels.** OTA messaging is for
  the reservation; direct-marketing consent lives with the guest's own contact
  details and email channel, never inside a Booking.com thread. The template
  editor warns on obvious promotional patterns.

## 9.5a Ready-made messages

*Personas: the owner-operator, who writes to every guest alone; guest relations, who answers for the
tone.* A new account has no messages, and writing them is an evening of work that most hosts put
off. The page **Ready-made messages** has the eight that nearly every host ends up writing, in
English, French, Spanish, Portuguese and Arabic, in the order a guest gets them:

| Message | Goes out |
|---|---|
| Thank you for booking | At once |
| Before you arrive | 3 days before arrival, 10:00 |
| Your way in | When the door code starts to work, or when the online check-in is done (CHK-5) |
| Is everything all right? | The morning after arrival, 10:00 |
| Halfway through a long stay | In the middle, 11:00, from seven nights |
| Before you leave | The evening before, 17:00 |
| Thank you, and a review | The day after check-out, 11:00 |
| Your booking is cancelled | At once |

- **READY-1 One switch each, and one for all.** Switching a message on makes ordinary templates, one
  for each language, and an ordinary rule: from then on the host changes the words and the moment
  where they change everything else. Switching it off keeps both. Our texts never replace or rename
  one of the host's.
- **READY-2 A job is done once.** A rule the host already has for the same moment is that message on
  this page: it shows their words, their moment and its switch, and no second message is offered
  beside it. The online check-in and the extras keep their own pages (10 §10.5a, §10.6a) and are
  listed below with their state.
- **READY-3 Shown as a guest would read it.** Every message is filled in for a listing and a
  language of the host's choice. The listing is real; the guest is made up, so that no name and no
  door code is shown to whoever writes messages, and a new account sees them before its first
  booking. What changes from guest to guest is tinted.
- **READY-4 Nothing is held back for want of a detail.** What not every listing has is an optional
  part (§9.3). The page says at which listings a part is left out, and at which a message of the
  host's own is not sent at all, each with a link to the place where the missing thing is written.
- **READY-5 They sell nothing and beg for nothing.** Most guests read them on a channel (AUTO-7). The
  goodbye asks for a review, never for a good one, and the cancellation makes no promise about
  money.

## 9.6 Beyond OTA channels (v2)

The thread model is provider-agnostic, so later additions do not need a new inbox:
direct email (via our own transport, threaded by reference), WhatsApp Business,
SMS, and a website chat widget tied to the booking engine. Each arrives as a
`provider` value with declared capabilities.

## 9.7 Reviews

The Reviews page (design canvas) opens with the 12-month rating, the reply rate, how many
wait for a reply and the review requests sent in 30 days. Each review shows stars, the
property, channel and age, and, while it waits, a reply already started from its rating
(edited before posting, posted through the channel). Beside the list: the after-check-out
rule that sends review requests, the Airbnb guests still to review, and the rating by
property. The Inbox tab reads "Reviews · n" while replies wait.

Reviews live next to messaging because it is the same team's job: list by property
and channel, filter by rating and response state, respond where the OTA allows it,
templates for responses, and a response-SLA timer. Rating trends and per-channel
reputation feed [11](./11-dashboards-and-analytics.md).

## 9.8 Privacy and retention

- Message bodies and attachments are **guest PII**: encrypted at rest, gated by
  `message:read`, excluded from logs, and never sent to analytics.
- Configurable retention (default: 25 months after departure) with automatic
  purge; a GDPR erasure request removes bodies while retaining the non-personal
  metadata needed for aggregate reporting.
- Attachment scanning for malware before staff download.
- An exportable per-guest conversation transcript for data-subject access requests.

## 9.9 Acceptance criteria

- A guest message from any supported OTA appears in the inbox within 60 seconds and
  raises an unread badge.
- Staff can reply with an interpolated template in under 15 seconds.
- It is structurally impossible to send an internal note to a guest.
- Median first response time is visible per property, per channel, per agent.
- Airbnb inquiries with no booking are fully usable, not a broken edge case.

## 9.10 Implementation notes (M4, v0.3)

What the code does, where it refines the text above:

- **Sync.** A `message` webhook queues `message.sync` for the property; a 2-minute poll
  (`messages.poll`) asks the provider for every thread changed since our cursor (five minutes of
  slack) and upserts by provider message id, so duplicates and re-pulls add nothing (CXMSG-2/3).
  Channex answers a thread list with the thread's last message only, so the provider reads each
  changed thread's conversation from `GET /api/v1/message_threads/{id}/messages` (newest first,
  paginated) and hands it over oldest first; an Airbnb thread's `title` is the guest's name and
  its booking, when there is one, sits under `relationships.booking` (an inquiry has none).
  Guest names and bodies are sealed with the org key; the thread row keeps only counts and
  timestamps in the clear.
- **Delivery.** The console never calls the provider inside a transaction (ADR-0007). A reply is
  stored `queued`, an outbox event `message.deliver` wakes the worker, and the worker marks the row
  `sent` with the provider id or `failed` with the error after five transient attempts. A failed
  message shows a retry button; nothing undelivered is ever rendered as delivered.
- **MSG-6 three times over.** The domain type `InternalNote` has no direction and no delivery
  state, `assertSendable` refuses it at runtime, and migration 0011 adds a CHECK so a `note` row
  cannot carry a direction, a delivery state or a provider id. The delivery query selects
  `kind = 'guest_message'` only, and the FakeProvider ledger is the end-to-end oracle.
- **Threads before the provider opens one.** An automation may write first. The thread is stored as
  `booking:<channex booking id>`; the Channex adapter posts to the booking's messages endpoint, and
  the next sync adopts the provider's thread id. This endpoint is not yet exercised by the
  certification suite.
- **`direct` threads** (staff bookings, later the booking engine) deliver over the `Mailer` port,
  not the connectivity provider.
- **Views** are evaluated in code from the thread's timestamps (`slaState`, `matchesView`) over the
  org's open threads; full-text search covers guest name, preview, property and tags. Body search
  across sealed messages is deferred.
- **SLA** defaults: first response 30 min, resolution 24 h; the deadline stops at the first answer
  (AUTO-3c) or at "no reply needed" and restarts on the next inbound. `message_thread.last_outbound_at`
  is the last answer, not the last message. The KPI page reports the median
  per property, channel and agent over (inbound, first staff reply) pairs.
- **Automation anchors.** Event triggers use the provider timestamps of the first (`booking_confirmed`)
  and latest (`booking_cancelled`) revision and the check-in time; scheduled triggers use
  property-local times. A trigger fires only if its anchor lies within the last 24 hours, so
  enabling a rule never blasts history. A *before arrival* rule reaches a guest who booked after its
  moment had passed at the time of the booking, so nobody who books late misses the directions. A
  text that waits for the online check-in is tried on every tick and goes out within a minute of the
  last answer; no run is recorded while it waits. The
  `(rule, booking, trigger[, credential])` run record is
  the idempotency key; a rotated credential is a new key, hence "resends on rotation". Quiet hours
  delay a send to the next allowed instant; the daily and per-stay limits, the guest-reply handover
  and the kill switch record a `skipped` run with the reason (AUTO-4), which the page shows in the
  reader's language. A text with a variable that has no value is never sent, whatever triggered it:
  the run is `failed` and names the variables. Acknowledgements of an
  inquiry or of an out-of-hours message are the one case where quiet hours do not apply: the guest
  just wrote.
- **Kill switch** lives in `property.settings.automation_kill_switch`.
- **Capabilities** per channel are a static table in `core/messaging/capabilities.ts`: Booking.com
  has attachments, close and "no reply needed"; Airbnb attachments only; Expedia close only.
  On Channex these are three different calls: `POST /message_threads/{id}/close` (no payload),
  `POST /message_threads/{id}/no_reply_needed` (Booking.com only; the thread stays open and the
  message stops counting against the response time), and for attachments `POST /attachments`
  (base64 `file`, `file_name`, `file_type`) followed by one message per attachment carrying
  `attachment_id` and no `message` field, since Channex ignores an attachment sent next to text.
  Open (audit 2026-09-17, finding 18): the parts go out as separate calls but are retried as one
  unit, so a transient failure on an attachment part re-sends the text; the fix is a per-part
  delivery record on the outbound row so a retry resumes from the first unsent part.
- **Airbnb requests** come from the Channex live feed (`GET /api/v1/live_feed?filter[property_id]`),
  not from the conversation: the thread's system message is a courtesy copy without the event id.
  `requests.sync` runs on the `inquiry`, `reservation_request`, `alteration_request`,
  `accepted_reservation` and `declined_reservation` webhooks and every two minutes, reads from the
  newest event we hold (or the oldest still open) minus slack, and mirrors each event into
  `booking_request` with its stay, guest first name, payout text and `respond_by` (`answerBy` in
  core: Airbnb's `non_response_at` for an inquiry, 24 hours after the request was made for a request
  to book, the end of the arrival day for a change). An inquiry comes with a day of arrival and a
  number of nights, without a day of departure; the adapter works it out. A decision taken on Airbnb closes the open
  row with the OTA's own word (`accepted`, `declined`, `expired`, `resolved_elsewhere`); a row we
  decided keeps our record and who made it. The console records a decision as `deciding` and
  queues `request.resolve`; the worker posts `POST /api/v1/live_feed/{id}/resolve` with the
  resolution Airbnb expects for that kind (`{accept}` with reason and messages for a reservation
  request, `{type: "preapproval"|"special_offer"}` for an inquiry, `{accept: "accept"|"decline"|"cancel"}`
  for an alteration), then settles the row. A decision is final on Airbnb: resolving twice returns
  the event unchanged, and the worker treats an already-resolved row as done.
- **Reviews** sync hourly and on the `review` webhook; a response is queued and delivered by the
  same worker step (`POST /reviews/{id}/reply` with `{reply: {reply}}`). A review carries two
  dates: `inserted_at`, when Channex took it in (the sync cursor), and `received_at`, when the
  guest wrote it (the date shown). The OTA's reply window (`expired_at`, `is_expired`) closes
  `can_respond` and puts the review in `expired`; the response is due at the earlier of our
  48-hour SLA and that window. The stay is found by `relationships.booking`, else by
  `ota_reservation_id`. Airbnb's `is_hidden` marks a review the guest cannot see until the host
  reviews the guest; the Reviews page asks for that review on every Airbnb stay (cleanliness,
  house rules and communication out of 5, a recommendation, public text and an optional private
  note), queues it on the review row and the worker posts `POST /reviews/{id}/guest_review`
  (`{review: {scores, public_review, private_review, is_reviewee_recommended, tags}}`), after
  which the guest's review is shown as revealed. It goes out once; a transient failure stays
  queued for the next delivery pass.

- **Suggested replies (§9.3).** `packages/core/src/replies` holds the keyword intents (English,
  French, Arabic, Spanish and Portuguese, with accents and Arabic diacritics folded before
  matching), the draft composition and the `LlmProvider` port with `NoLlmProvider` as the
  default. `suggestThreadReply` in `packages/jobs` reads the thread's last inbound message, the
  property's published guides and the same access window the portal uses, and returns text for
  the composer. Glue phrases are passed in from the web layer's i18n, so core holds no copy.
  *Deferred:* a concrete model adapter (it is a plugin, per the bullet above), ranking by past
  replies, and drafting for a thread with no inbound message.

Deferred beyond v0.3: translation, presence and unsent-draft
collision warnings, rule-based assignment, attachment upload from the console and malware
scanning, retention purge and the per-guest transcript export. Airbnb requests (inquiries, reservation and
alteration requests) shipped after v1.0 through the Channex live feed, see above.

## 9.11 Inbox autopilot

*Personas: `guest_relations` with a hundred messages a day, the `property_manager` who sets the
rules, and the owner-operator who is asleep when the Wi-Fi question comes in.*

Half of what guests ask is written in the guest guide already: the Wi-Fi password, where to park,
when check-in starts, how to get in. The autopilot (*Inbox → Autopilot*) answers those messages from
the host's own words, leaves everything else to a person, and says in one sentence why it did one or
the other. It needs no language model and no external service; guest text never leaves the
deployment.

- **AP-1 Only the host's words, and only when it is sure.** A message is read sentence by
  sentence in English, French, Spanish, Portuguese and Arabic. A sentence counts as understood
  only when **every word** in it is an ordinary word, a word of the topic it was matched to, or a
  word the host used in the text that would answer it. One other word, and the message goes to a
  person with that word named. "Is the parking free?" is answered with the parking section; "can I
  park my camper van?" is not, unless the host wrote about camper vans. It answers 17 topics:
  check-in and check-out times, getting in and the door code, the address, parking, Wi-Fi,
  amenities, heating, house rules, local tips, what to do before leaving, the arrival time, whom to
  call, the dates of the stay, a greeting, and an earlier check-in or later check-out (AP-10). It
  never answers 15 others, whatever is written about them: an emergency, being locked out,
  something broken, a complaint, a refund, a cancellation, luggage, a change of dates or guests, a
  lost item, extra services, availability, payments, prices, or a wish to talk. Text from a language model
  (§9.3) is never sent on its own; the autopilot does not use one.
- **AP-2 A ladder with three steps.** *Off* (the default), *Writes drafts*, *Answers on its own*,
  for all listings and, where one needs to go slower or faster, for a single listing. Moving to the
  last step asks once and says what will happen. When people send its drafts unchanged (at least
  eight in ten), the page says so with the numbers and offers the next step.
- **AP-3 Proof before trust.** The page answers the guests' real messages of the last 30 days
  again, with the guide and the rules as they are today: how many it would have answered, how long
  those guests really waited, what it would have left and why. *Try it* takes a sentence the host
  makes up and shows how each part was read. Both run the same pure function as the worker.
- **AP-4 The host's rules.** Which topics it may answer; at any time or only between two times of
  day, in the property's time zone; how long an answer waits before it goes out (2 minutes unless
  changed, at most 60); whether it says that a problem was passed on; whether it opens a
  maintenance issue; whether it may answer in the guide's language when the guest writes in
  another; a last line of the host's own. Independent of the rules it gives at most six answers to
  a guest in a day, answers a repeated question only once, keeps door codes to the window of
  GUIDE-2, and reads nothing older than 24 hours.
- **AP-5 In the conversation.** An answer that waits stands where it will be sent, with its time
  running down and three buttons: *Send now*, *Change it*, *Don't send*. It ends the pause of the
  automatic messages when it goes out, so the note about that pause isn't shown meanwhile. A ready
  draft fills the empty reply box, never one somebody typed in. A message it left alone says why
  above the box, and offers the part it could have answered. Just before sending, it decides again
  with the facts of that minute: a guide section corrected meanwhile goes out corrected, and an
  answer that may no longer go out by itself (the booking was cancelled, the hours are over, the
  rule was switched off) stays as a draft.
- **AP-6 It steps back.** As soon as anyone of the team writes, the waiting answer is dropped, and
  for two hours the conversation is theirs. "That was wrong" under one of its answers records the
  objection, links to the section it came from, and keeps it out of that conversation for 14 days.
  It can be paused in one conversation for a day or a week, and the listing's kill switch (AUTO-6)
  stops it too.
- **AP-7 Something is broken.** A guest who reports a leak, a dead router or a cold radiator gets a
  person, and the work starts before that person looks: one maintenance issue per kind of problem
  and conversation, with the guest's sentence as its description, and a mail to the colleague
  closest to the property (§9.12). Copying that sentence is deliberate and is the one place where a
  guest's words leave the sealed conversation: whoever repairs the shower has to read it, and it is
  cut at 500 characters. A family emergency is not an emergency in the building.
- **AP-8 "We have passed this on."** For a problem, the guest hears at once that people know, with
  the emergency number when it is urgent. This holding message answers nothing: the conversation
  stays in *Needs reply* and the response clock keeps running.
- **AP-9 Coming and going.** "We land at nine tonight" fills in the arrival time. "We just left, the
  keys are in the box" tells the assigned cleaner that the home is free and shows *Guests left* with
  the time on the turnover board, in the cleaner's app and in the reservation's timeline; nobody is
  checked out by it. "Thank you!" closes the conversation without an answer. What was closed that
  way, by it or by a person, is not dug up again with the guest's next question
  (`message_thread.closed_at`); opening the conversation again brings it back.

- **AP-10 Hours from the calendar.** "Can we come at noon?" is answered with the hours that are
  really free that day and their prices, or with the reason there are none
  ([10 §10.5a](./10-booking-engine.md#105a-extras-around-a-stay)). The two topics go out by
  themselves only where the host offers those hours; otherwise a person decides, as before. The
  answer is worked out again just before sending. It names what can be had and never agrees to
  anything: the guest picks on the page of the stay. On Airbnb, where the price is asked for on
  Airbnb, it stays a draft.
- **AP-11 "What is the door code?" before the check-in.** Where the way in waits for the online
  check-in (CHK-5), the answer says so and gives the guest their link, instead of a code that is not
  theirs yet or a silence that brings the next message.

Every message it reads leaves one row in the log with what became of it, the reasons and the
sources (`autopilot_decision`, sealed like the conversation). Questions with no answer in the guide
are counted per listing under *Asked, but written nowhere*, each with a link to the section to
write. API and MCP tools: `get_autopilot`, `set_autopilot`, and the `autopilot` field of
`read_conversation` ([04 §4.7a](./04-architecture.md)).

**Where it runs.** `packages/core/src/autopilot` holds the word lists, the reader and
`decide(facts, settings, phrases)`, all pure; a corpus of guest sentences with the expected reading,
and a reviewed file with every answer they get, guard changes to the word lists. `runAutopilot` in
`packages/jobs` runs with the automation tick: it records one decision per message, then sends what
is due through the ordinary delivery queue.

*Not in this version:* photos (a message with a file always goes to a person), answers in a language
nobody wrote a guide in, and learning from what people change in its drafts.

## 9.12 Team notices and emails

*Personas: `cleaner`, `maintenance_tech`, `ops_coordinator`, `property_manager`, `finance`.*

Whatever the worker wants a colleague to know goes through one function, `notifyTeam`, as an outbox
event `notify.<kind>` in the same transaction as the thing it tells about; the worker mails it
(`deliverNotice`). The kinds are a problem a guest reported, guests who left, a cleaning job that is
new, moved, was cancelled or went to somebody else (OPS-3, CLN-3), what there is to clean tomorrow,
a cleaner who cannot come (CLN-5) or who found a problem, a repair somebody was given and a problem the desk
wrote down ([08 §8.8](./08-operations-and-turnover.md#88-maintenance), MNT-1), a changeover without a cleaner
(OPS-4), an owner's stay, an issue an owner reported, a disputed statement (PORT-2), a payout that failed (PAY-2), a booking a channel sent
for a room it does not know here ([05 §5.7](./05-channex-integration.md)), two stays in one bed
([08 §8.11a](./08-operations-and-turnover.md#811a-double-bookings-and-the-way-out), DBL-1) and a linked calendar that cannot
be read ([06 §6.7a](./06-inventory-and-rates.md#67a-calendar-links-with-sites-that-have-no-connection), LINK-6).

- A notice goes to the person it names (the assigned cleaner, the technician), or to the people closest to the
  property: its own managers and coordinators first, then portfolio managers, and the owner of the
  account only when there is nobody else. One leak does not wake ten people.
- Each person gets it once, in the language of their account (English, French, Arabic;
  [13 §13.8](./13-nfr-security-compliance.md#138-accessibility-i18n-and-usability)), with a
  button to the place in the console where they can act. A worker that was away for more than two days
  does not send what it finds out about late. A notice carries property names, dates and
  times, and the guest's sentence for a reported problem; never a guest's contact details.
- The morning brief ([11 §11.2a](./11-dashboards-and-analytics.md#112a-the-morning-brief)) goes the
  same way (`notify.morning_brief`), only to who asked for it, and is dropped after six hours.
- **Mails to cleaners without an account** ([08 §8.7a](./08-operations-and-turnover.md#87a-a-cleaner-without-an-account))
  come from the host's name, in the cleaner's language (English, French, Spanish, Portuguese,
  Arabic), and their button opens the cleaner's own page. Who has no address gets no mail and sees
  the same on the page.
- **Mails to guests** (confirmations, automations and replies on direct bookings) are written in the
  guest's language (English, French, Spanish, Portuguese, Arabic) under the property's name, with a
  link to their own page, and an answer goes to the property's address
  (`settings.content.email`). Every mail has a plain-text version, and an idempotency key so that a
  retry does not send it twice.

## 9.13 On the phone

*Personas: `owner_operator`, `property_manager`, `guest_relations`, `ops_coordinator`, and the
`cleaner` with or without an account.*

OTAbridge can be put on the Home Screen of a phone and opens there like any other app; there is
nothing to fetch from a store. A manifest for the console, one for the cleaner app and one for each
cleaner's own page name the app in the reader's language and open it where they work. Without a
signal it says so and offers to try again. **Today → On your phone** switches notifications on for
the browser somebody holds, and shows a code to scan for the phone beside the computer.

A phone that rings for everything is soon switched off, so the rules are about silence:

- **RING-1 Each person chooses.** New bookings; changes and cancellations; guests who wait for an
  answer; everything else the product writes to them about (§9.12, the morning brief included). They
  also choose whether names and words may stand on a locked screen. Nobody hears of what they did
  themselves, of a booking older than a day by the channel's own time, or of anything from before
  the phone was switched on. Whoever switches one on hears a first message at once, or reads why
  not.
- **RING-2 A guest rings only when a person is needed.** Not when the autopilot has answered, is
  about to answer, or saw that "Thank you!" asks for nothing (§9.11). Where it is on, it has the first
  word, for three minutes at most; where it holds a message back, or has only a draft, the phone
  rings and says so. Somebody answered in the meantime: silence. A conversation that is assigned rings
  for the one it is assigned to. An Airbnb request to
  book or to change (§9.2) rings with the hour until which the channel waits.
- **RING-3 Quiet hours**, 22:00 to 07:00 unless changed, on the clock of whoever switched the first
  phone on. What comes in then is told when they end, if it still matters. Five things ring all the
  same: a guest who is in the home or arrives today, a booking that arrives today, a request that
  would lapse before morning, an urgent problem, and the morning brief, whose hour somebody chose.
- **RING-4 Never a storm.** More than three at once for one person become one sentence with numbers
  ("5 new bookings, 2 guests waiting").
- **RING-5 One thing, one notification.** Something new about the same page takes the place of what
  stood there, and rings again after two minutes at the earliest.
- **RING-6 Rights are asked again at every ring**, as for the brief: `booking:read` for a stay,
  `folio:read` for its amount, `message:read` for a guest's words. A role that was taken away an hour
  ago hears nothing.
- **RING-7 Nobody in between can read it.** The text is worded when it leaves and encrypted for that
  one browser (RFC 8291), so the push services of Google, Apple, Mozilla and Microsoft see that
  something came, not what. No queue, table or log holds a guest's name or words: `phone_notice` has
  ids, and for a notice what its mail has. Signing out makes that browser silent, also when it is done
  from another device or by a new password ([02 §2.6a](./02-personas-and-rbac.md#26a-your-account)), and
  so does somebody else who signs in on it; an address that is gone is taken off; a new link for a cleaner
  (CLN-1) ends the notifications of the old one.
- **RING-8 It says why it was silent.** The page lists what the phone was asked about last: what rang
  and when, what waits and until when, and what stayed silent, with the reason.

A cleaner has one switch and no settings: a clean that is new, changed, called off or given to
somebody else, in the language of their page (CLN-3).

*How it is built.* Web push without a library (`packages/runtime/src/web-push.ts`): the key that
names our server (RFC 8292) is worked out from `PMS_MASTER_KEY`, so there is nothing to configure;
`VAPID_PRIVATE_KEY` replaces it for who moves from another installation. `phone_notice` is a list of
what to ring for, `push_device` of the browsers (addresses sealed; at most ten for one person), and
`phone.ring` works through the list after every event and once a minute. Only addresses at the four
push services are ever called. The message has the fields of declarative web push, which newer
versions of Safari show without a script. On an iPhone or iPad only an app on the Home Screen can ring (iOS 16.4
and later), and the page says how to put it there.

*Not in this version:* answering from the notification, a sound for each kind, and apps in the
stores ([16 Q13](./16-open-questions.md#q13--mobile)).
