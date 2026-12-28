# 09 — Messaging & the Unified Inbox

**Status:** `accepted` — implemented in M4 (v0.3, 2026-09-02); see §9.10 for what shipped and what is deferred. Revised 2026-08-21: templates and automation are org-scoped; access-code delivery is a core automation.

**Primary personas:** `guest_relations`, `reservations_agent`, `property_manager`.

Channex unifies guest chat for **Booking.com, Expedia and Airbnb** (EPS/EAN
bookings excepted) behind one Messages API, and it requires the Messages
application to be installed on the property. That single API is what makes a
credible open-source unified inbox possible at all.

Booking.com scores properties on response time, and Airbnb inquiries convert or
expire within hours. So the inbox is not a nice-to-have — it is revenue.

## 9.1 Inbox layout

Three panes on a wide screen (design canvas November 2026, third pane December 2026): the
**thread list** with four views in front as chips (Needs reply · n, Past target · n, Arriving,
All; the other views behind "⋯"), a search box and the property filter above the list, the
**conversation**, and the **stay** beside it (§9.2). Below 85rem the stay opens as a side sheet
from "Stay" in the header. The list is in the order to work through it: problems and people
locked out first, then who waited longest against the target. A row shows the guest, how long
they have waited (a chip in words, "Overdue" or "20 min left", amber past the target), property ·
channel · where they are in the stay, the last line ("You: …" when we wrote last), what they
asked as chips (§9.2a), whose unsent draft is there, and the language they write in when it is
not ours. Before a conversation is picked, the middle pane says how many guests wait and opens
the first. The conversation header carries the booking in one line (property, dates,
nights, channel) and Assign; close, no-reply-needed, snooze and
tags sit behind "⋯". Messages read as a chat, opened at the guest's last message, and a pill says
how long ago the guest wrote against the reply target, with "No answer needed" beside it. Keys: J / K next and previous conversation, R reply,
S suggest a reply, E close, A assign, ⌘↵ send; the single letters work only while focus is in
the list or the conversation and never while typing, and a closed conversation shows Reopen
right under its header. The composer clears its text only once the send succeeded and is
disabled while it runs; a failed send keeps the text and says why. On a phone the list and the
conversation are two screens.

Thread list rows show: guest name, channel badge, last message preview, unread
count, stay dates, an **SLA chip** (time remaining to first response), assignee
avatar, and state (`open` / `closed` / `no reply needed`).

Filters and views:

| View | Definition |
|---|---|
| **Needs reply** *(default)* | Open, last message inbound, no staff reply since |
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
- **MSG-2** Unread and SLA counts appear in the global nav badge and are pushed in
  realtime.

## 9.2 Conversation view

- Chronological messages with clear authorship: **guest**, **staff** (named),
  **system** (OTA notices), **automation** (rule name shown).
- A **booking context sidebar**: dates, room, total and balance, arrival and departure hours
  (agreed or the house's, editable in place), who leaves the room before and who comes after,
  whether the night before and the night after are free, special requests, previous stays, open
  repairs, and the link to the reservation. Answering "can I check in early" should not require
  opening another tab.
- **Airbnb requests** stand above the messages until they are answered: what the guest wants, what
  it is worth, whether the nights are free, the time left, and the answers Airbnb takes for that
  kind ([§9.12](#912-airbnb-requests)).
- A channel's own notes ("inquiry", "reservation request") are a small line between the messages, in
  the reader's language. They are never shown as words of the guest.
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
- **MSG-5** Switching composer mode clears nothing and carries nothing over: each composer keeps
  its own words, so text written for a colleague cannot become text for a guest by a switch.
- **MSG-6** Internal notes are never transmitted to any provider, enforced at the
  domain layer with a dedicated test, not merely by UI wiring.

## 9.2a What the guest asked, and the answer

Persona: `guest_relations`, and the host who answers from a phone (spec 02). Reading a message,
finding the fact and writing it down again is the work; the product has all three already.

- **MSG-7** Every guest message is **read on arrival**, by rules, with no model and nothing
  leaving the deployment: what is asked (every section of the guide, plus an earlier or later hour, bags, breakfast, one
  more night, one more guest, children, pets, other dates, availability, the price, a discount, a
  refund, an invoice, a cancellation, a lost item), what is wrong (locked out, power, water, hot
  water, heating, internet, pests, cleanliness, noise, something broken), the hour they named, the
  mood, the urgency (`now` keeps someone outside or in the dark, `today` spoils the stay) and the language.
  Eight languages: English, French, Spanish, Portuguese, Italian, German, Dutch and Arabic. Only
  the reading is stored in the clear, never the guest's words.
- **MSG-8** A message made only of manners ("Thanks, see you Friday!") does not wait for a reply.
  The conversation says so and one press puts it back in the queue; the reverse, "No answer
  needed", is one press too.
- **MSG-9** Under the guest's last message, one line per thing they asked with **the fact that
  decides it** and the possible answers as buttons: whether the room is free the night before
  (an early arrival), who comes in that day (a late check-out), whether the next night is free
  (their own stay does not count, the night kept to prepare for the next guest does,
  [06 §6.4](./06-inventory-and-rates.md)) and
  what it adds to everything a guest who booked here pays, fees and taxes inside
  ([08 §8.4](./08-operations-and-turnover.md#84-actions), RES-8), how many the place sleeps, what the guide says, what the manager answered before.
  The recommended answers are already written in the reply box as one message, in the guest's
  language, with a greeting; pressing another answer rewrites that paragraph only. Once a person
  has typed, their words are never replaced: a chosen answer is added below them.
- **MSG-10** What the product does not know it does not invent. A question the guide does not
  answer links to the guide, because writing it once stops the question coming back; money,
  discounts, other dates and cancellations are the manager's, with "I will get back to you" as the
  only written answer. A stay sold on a channel is changed there: the answer says where.
- **MSG-11** A **promise becomes a fact**. "Yes, 13:00 is fine" sent from a card sets the agreed
  arrival on the booking, which moves the cleaning plan, the door code's hours and what the guest
  page says ([08 §8.2](./08-operations-and-turnover.md)); the toast offers Undo. An answer that is true for
  the house (pets, smoking, bags, a cot) can be kept as the property's standing answer.
- **MSG-12** A problem offers the fix the guide has for it, and "Create a repair job" with the
  title, category and urgency filled in. The conversation shows the job; when it is closed, it
  offers to tell the guest it is fixed.
- **MSG-13** **Automatic answers**, per property, off by default. When nobody has replied within
  the chosen minutes (five to start), a message is answered only if every question in it
  is covered in full by the published guide, the house hours or a standing answer. Never when the
  guest is upset, something is broken or urgent, money or dates are involved, a section is still
  held back (GUIDE-2), a colleague is writing, the same question was answered automatically
  before, or two automatic answers went out that day. It is labelled in the thread with what it
  answered from, tells the guest in one line that it was sent automatically, and stops with the
  kill switch (AUTO-6). One property's settings can be copied to all.

## 9.3 Composing

- **Templates** (org-scoped — 200 listings share one library) with variable
  interpolation (`{{guest.first_name}}`, `{{booking.arrival}}`,
  `{{unit.wifi_name}}`, `{{unit.access_instructions}}`, `{{property.address}}`), organised by
  category, filtered to the current channel, and previewed with real values before
  sending. Values are written as a person would write them in the message's language: "Monday,
  12 October 2026", "€1,240", the door code's hours on the clock of the place, the address as a
  line. `{{booking.total}}` is everything the guest pays, fees and taxes included;
  `{{booking.balance}}` is what they still owe the host, and has no value for a guest who paid
  the channel; `{{property.contact_phone}}` is the number of §9.5a.
- **MSG-19 A message with a hole is never sent.** An automation, whatever starts it, holds a
  message back when one of its variables has no value, and says which one. Raw braces never reach
  a guest.
- **Multi-language templates** — a locale variant is auto-selected from the guest's
  language, with a manual override.
- **Guest guide variables** — every section of the property's guest guide
  ([10 §10.6b](./10-booking-engine.md)) is readable as `{{guide.<section>}}` and every
  structured field as `{{guide.<section>_<field>}}`, so a pre-arrival template answers the
  Wi-Fi and parking questions with the same words the portal shows. Only a published guide
  resolves (GUIDE-1), in the guest's language by the same rule as a locale variant; an
  unwritten section is reported as missing, never sent as a blank line.
- **Single braces are accepted** — `{guide.wifi_name}` interpolates exactly as
  `{{guide.wifi_name}}` (the guide editor shows the shorter form). A variable that does not
  resolve is left in the text as it was typed and reported as missing; braces around
  anything that is not `section.key` are left alone.
- **Insert** (`/` in an empty box, or the button): every section of the property's guide in the
  guest's language, the arrival and departure hours, the guest page link, and the templates, found
  by typing. What the portal still holds back says so before it is inserted.
- **Translation** — a guest's message in the reader's language and a reply in the guest's, always
  with both versions in view (§9.3a). Never send a translation the sender has not seen.
- **Suggested replies** — the reply is written before it is asked for (§9.2a). "Suggest a
  reply" (S) brings it back after the box was emptied. Guide sections are the manager's own
  words, in the guest's language; a draft that quotes a section the portal is still holding back
  says so (GUIDE-2). Nothing is sent: a human presses send, except under MSG-13.
- **Send later** — this evening, tomorrow morning, Monday, or a typed time, in the property's
  time zone; at night the composer offers the morning. A waiting reply stands in the conversation
  with its time, Edit (the words come back to the box), Send now and Take back. If the guest
  writes first it is **held** and asks for a decision, unless the sender said to send it anyway.

## 9.3a Help with the words

Personas: `guest_relations`, who answers thirty people in five languages; `org_owner`, who decides
whether a guest's words may go to a model and pays for it (spec 02). Everything in §9.2a works
without any of this.

- **MSG-14** **No model until somebody connects one.** Settings → AI writing takes the organization's
  own key: the key is checked first, then the page lists what leaves and what never does, and a
  person with `org:update` agrees to it. Their name and the date stay on the page. Claude is offered
  everywhere. A self-hosted installation may name its own server instead, any that speaks the usual
  chat interface (Ollama, LM Studio, vLLM); a server shared by many organizations may not, because
  it would be asked to open whatever address a customer types. Models are listed from the key, never
  hard-coded. "Hear how it sounds" writes to an invented guest about an invented place.
- **MSG-15** **It works on request, and it cannot send.** The menu beside the reply box writes a
  reply from the facts and the answers chosen above it, writes out somebody's notes, makes a text
  friendlier, shorter or more formal, corrects it, or puts it into the guest's language. The result
  lands in the box, "Back to my text" undoes it, and an answer that arrives while somebody types
  waits beside their words. Nothing asks a model by itself: not the inbox, not automatic answers
  (MSG-13), not the worker. Writing, changing and translating can each be switched off.
- **MSG-16** **What leaves is a short list.** What the guest wrote since the last answer and that
  answer; dates, hours, how many guests, whether one more night is free; the published guide as far
  as this guest may see it; the notes and the chosen answers. Names, email addresses, phone numbers,
  links, door codes, passwords, passport and booking numbers are replaced by placeholders before the
  request and put back afterwards, here. Payments, attachments, other guests and other conversations
  have no way in. The audit log keeps who asked for what in which conversation, never the text.
- **MSG-17** **Doubt is shown, not hidden.** Under the box: a number that none of the facts say; a
  number or a detail that a rewrite changed or lost, until it is right again; what the facts did not
  settle, as a list of things to find out; the sender's own words beside their translation. A reply
  in a language the reader does not read says what it means: from our own phrases without any model,
  otherwise on request.
- **MSG-18** **Translation starts at home.** Chrome and Edge on a computer can translate by
  themselves; when the browser has the language, a guest's message is translated there and nothing
  leaves. "Always translate for me" does it unasked, on that computer. Otherwise the connected model
  translates it on a click, and the result is kept, sealed, with the message, for every colleague
  who reads that language. A reply goes to the model first, because a guest will read it, and to the
  browser when there is none. The thread keeps both versions of what was sent.

## 9.4 Assignment, collision and SLA

- Manual and rule-based assignment (by channel, language, property, round-robin).
- **Collision detection**: an unsent reply is saved per person as it is typed. The conversation
  says who is writing now and whose unsent draft is there, and the list shows it on the row. Two
  staff answering the same guest is a visible embarrassment worth engineering against.
- **SLA timers** per channel with configurable targets (default: first response
  30 min, resolution 24 h), business hours awareness, a notification to everybody who
  can answer once the time is over (§9.11), and a breach report.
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
| Mid-stay (stay ≥ 3 nights) | Satisfaction check |
| Check-out day | Departure info, late-checkout offer |
| T+1 after departure | Thank-you + review request |
| Inquiry received (Airbnb) | Immediate acknowledgement + availability answer |
| Message received outside business hours | Auto-acknowledge with response window |
| Booking cancelled | Cancellation confirmation |

Requirements:

- **AUTO-1** Quiet hours in **property-local** time; nothing sends at 03:00.
- **AUTO-2** Rate limits per guest (default max 1 automated message per day, 4 per
  stay) — automation must never feel like spam.
- **AUTO-3** Automation pauses on a thread the moment a guest replies, handing over
  to a human, until a human closes the loop. A rule's message ("we got your message") never takes
  a conversation out of Needs reply: only an answer does. Automatic answers (MSG-13) are answers,
  with their own limits.
- **AUTO-4** Every automated message is labelled in the thread with its rule and
  version, and is fully audited.
- **AUTO-5** Test-send to a staff address before enabling, plus a preview against a
  real upcoming booking.
- **AUTO-6** A per-property kill switch stops all automated messaging instantly, automatic
  answers included.
- **AUTO-7** **No marketing content through OTA channels.** OTA messaging is for
  the reservation; direct-marketing consent lives with the guest's own contact
  details and email channel, never inside a Booking.com thread. The template
  editor warns on obvious promotional patterns.

## 9.5a Letters: the emails that go out

Personas: the `property_manager` whose name they carry; the guest, the owner and the teammate who
read them.

Guests who booked direct get an email when they booked, when their dates changed, when they
cancelled or were cancelled, when a payment arrived, is due or was refused, when they left the
checkout half done (opt-in), and when the host writes to them. Owners get their statement, the team
its invitations, sign-in links, reports and billing notices.

- **MSG-20 A letter is the host's.** It carries the host's name, colour, photo of the place, phone
  number and signature, and never the product's. Answers go to the host's address. Without an
  address the letter points to the guest page, where a message reaches the inbox. One contact serves
  all places; a place has its own colour (the booking site's).
- **MSG-21 It is written for its reader**: guests in eight languages (en, fr, es, pt, it, de, nl,
  ar), accounts in three (en, fr, ar); dates, amounts and addresses the way that language writes
  them; Arabic right to left. One question, one button. It reads the same with pictures blocked, in
  dark mode, on a phone and as plain text.
- **MSG-22 Asked for with the change, written after it.** The letter is an outbox event in the
  transaction that caused it. It is written after commit from what the booking is by then, so two
  quick changes tell one truth, and a rolled-back change sends nothing. A mail service that does not
  answer is asked again for about half an hour; an address it refuses is not. One recipient who
  cannot be reached never stops the others.
- **MSG-23 The host sees what goes out before a guest does.** Settings → Guest emails shows every
  letter as it will arrive, with a place, a language and a phone or computer to look at it with. It
  follows the contact and the signature while they are typed, and "Send me this one" sends it to the
  reader's own address. `property:update` over the organization; the page says when this server has
  no mail service yet.
- **MSG-24 Any mail server.** `MAIL_TRANSPORT` is `resend` (over HTTPS, also on Cloudflare), `smtp`
  (`SMTP_URL`, self-hosted) or `console`, which only writes to the log.

How it is made: `packages/core/src/mail` holds the words and one layout (`writeMail` turns a
template name, a language and plain values into subject, HTML, text and files; pure, tested over
every letter and language). `packages/runtime` sends. `packages/jobs/src/guest-mail.ts` and
`account-mail.ts` gather the values. Sign-in links and invitations are the exception to MSG-22:
their token must not be stored in the outbox, so they are sent in place.
Not built: a letter's own words cannot be rewritten (templates and automations are for that), and
no letter carries an attachment besides the calendar file and the scheduled report.

## 9.6 Beyond OTA channels (v2)

The thread model is provider-agnostic, so later additions do not need a new inbox:
direct email (via our own transport, threaded by reference), WhatsApp Business,
SMS, and a website chat widget tied to the booking engine. Each arrives as a
`provider` value with declared capabilities.

## 9.7 Reviews

The Reviews page (design canvas) opens with the 12-month rating, the reply rate, how many
wait for a reply and the review requests sent in 30 days. Each review shows stars, the
property, channel and age, and, while it waits, a reply already started from its rating
(edited before posting, posted through the channel). That start only thanks the guest and says
nothing that was not done: it never claims that something was looked into, and never asks a guest
of a channel to book elsewhere, which channels forbid. Beside the list: the after-check-out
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
- Median first response time is visible per property, per channel, per agent (Inbox → Reply times,
  [§9.10](#910-implementation-notes-m4-v03)), over 7, 30 or 90 days.
- Airbnb inquiries with no booking are fully usable, not a broken edge case.
- Somebody who is not at the console hears of a guest's message within a minute, on a device or by
  mail, and one tap opens the conversation.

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
- **SLA** defaults: first response 30 min, resolution 24 h; the deadline stops at the first staff
  reply or at "no reply needed" and restarts on the next inbound. The KPI page reports the median
  per property, channel and agent over (inbound, first staff reply) pairs.
- **Automation anchors.** Event triggers use the provider timestamps of the first (`booking_confirmed`)
  and latest (`booking_cancelled`) revision and the check-in time; scheduled triggers use
  property-local times. A trigger fires only if its anchor lies within the last 24 hours, so
  enabling a rule never blasts history. The `(rule, booking, trigger[, credential])` run record is
  the idempotency key; a rotated credential is a new key, hence "resends on rotation". Quiet hours
  delay a send to the next allowed instant; the daily and per-stay limits, the guest-reply handover
  and the kill switch record a `skipped` run with the reason (AUTO-4). Acknowledgements of an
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
  `booking_request` with its stay, guest first name, payout text and `respond_by` (Airbnb's
  `non_response_at`; else a day after the guest asked, which is what Airbnb gives; for a change of
  a stay the end of the arrival day). A decision taken on Airbnb closes the open row with the OTA's
  own word (`accepted`, `declined`, `expired`, `resolved_elsewhere`). A request nobody answered is
  `expired` ten minutes after its time. The console records a decision as `deciding` and
  queues `request.resolve`; the worker posts `POST /api/v1/live_feed/{id}/resolve` with the
  resolution Airbnb expects for that kind (`{accept}` with reason and messages for a reservation
  request, `{type: "preapproval"|"special_offer"}` for an inquiry, `{accept: "accept"|"decline"|"cancel"}`
  for an alteration), then settles the row with what Airbnb answers: resolving twice returns the
  event unchanged, so a colleague who was quicker on Airbnb is the one who decided. An answer
  Airbnb refuses puts the request back to `open` with the reason; one that has not arrived after ten
  minutes is sent again.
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

- **Reading a message (MSG-7).** `packages/core/src/triage`: `detectLanguage` (common words,
  letters and scripts of each language, contractions and elisions split), the phrase tables per
  language with accents and Arabic diacritics folded, `triage(messages)` over everything the guest
  wrote since our last answer. Stored on the thread as `triage` (kinds, hour, mood, urgency,
  language, version) at ingestion; a message that does not say its language ("ok, 14:00") keeps
  the one before. When the word lists change, `TRIAGE_VERSION` goes up and the worker reads the
  waiting conversations again.
- **Answers (MSG-9..12).** `answerAsks(asks, facts)` in `packages/core/src/replies/answers.ts` is
  pure; `answersFor` in `packages/jobs/src/answers.ts` gathers the facts (calendar, booking, guide,
  house hours, standing answers) and writes the phrases in the guest's language from
  `reply-phrases.ts`. A language we do not write falls back to English, and the card says which one
  the guest wrote in. A property the guide says nothing for gets no invented sentence.
- **Automatic answers (MSG-13)** and waiting replies run in `runInbox`, once a minute in the
  worker; `mayAnswerAlone` is the whole decision and one doubt is enough. Settings are in
  `property.settings.auto_answer` and `property.settings.house_answers`.
- **Waiting and held replies** are `message` rows with `delivery_state` `scheduled` or `held` and
  `scheduled_for`; an inbound message turns the ones with `hold_if_reply` into `held` in the same
  transaction. The delivery query selects `queued` only.
- **Drafts and presence.** `message_draft (thread_id, user_id, body_enc)`, sealed like a message; the
  open conversation asks every few seconds who else wrote in it during the last two minutes and
  refreshes when anything in the inbox moved.

- **Help with the words (MSG-14..18).** `packages/core/src/assistant` holds the requests, the
  placeholders (`mask.ts`), the comparison of numbers (`figures.ts`) and the `AssistantPort`;
  `packages/connectivity/src/assistant` the two adapters (Claude through the official SDK, and the
  chat interface other servers share), loaded only when somebody asks. The connection is one row per
  organization, `assistant_connection`, with the key sealed and only its last four characters in the
  clear. What a request needs is read in the tenant transaction and the request runs after it
  (`withPermission.outside`, [14 §14.3](./14-tech-stack.md)). A translation sits on its message
  (`translation_enc`, `translation_lang`) and goes with it. A failure has a reason a person can act
  on (key refused, no credit, model gone, busy, unreachable, declined), shown under the box with
  "Try again" where that can help, and the last one stays on the settings page.

- **Reply times** (`firstResponseKpi` in `packages/jobs/src/messaging.ts`, `answeredWithin` in
  core). A conversation counts from the guest's first message after our last answer to that answer.
  An answer the guide gave by itself counts, a rule's own message does not, and one written in the
  channel's app counts as "in the channel's own app". Somebody who still waits counts against
  "within an hour" and "within a day" once that time is over, so a page of good averages cannot hide
  the guests nobody answered. The share within a day stands beside what Airbnb asks of Superhosts
  (90 %).

Deferred: rule-based assignment, attachment upload from the console and malware
scanning, retention purge and the per-guest transcript export.

## 9.11 Notifications

Nobody watches a console all day. A booking, a guest's question or a clean that has nobody
reaches the person who can act on it, on the page they are on, on their phone, or by mail when
they have not looked. Persona: everybody on the team; an owner's portal has none.

| Topic (what a person switches) | News | Who hears it: the right to act on it |
| --- | --- | --- |
| Bookings | a new, changed or cancelled booking; one whose room is not linked here | `booking:modify` |
| Requests | an Airbnb question, request or change; one that is about to run out | `booking:modify` |
| Messages | a guest's message; a guest who is still waiting past the answer time | `message:send` |
| Reviews | a new review | `review:respond` |
| Money | a payment that came in, a card that was refused; a failed payout | `folio:update`; `payout:execute` |
| Channels | a connection that stopped or is about to be deleted; prices or nights a channel refused | `channel:update_settings`; `ari:update_rate` |
| Cleaning | a changeover of today that has nobody | `turnover:assign` |
| Places ready | a place is clean, with the next guest's day and hour | `booking:check_in_out` |
| Problems | what a guest, a cleaner or an owner reported; a repair that is done | `maintenance:assign` |
| Owners | nights an owner blocked; a statement an owner questions | `block:manage`; `statement:approve` |
| Your work | a clean or a repair given to this person, moved, or no longer theirs | the person it names |

- **NOTIFY-1** News is what somebody outside the console did and somebody inside can act on: a
  guest, a channel, a cleaner, a technician, an owner, an API key. What a person or a colleague
  types into the console is never announced to the office. Four or more new bookings at once, as
  when a channel is connected, are one notice, and so are three or more cleans given in one go.
- **NOTIFY-2** Who hears it follows from the rights for that place ([02 §2.4](./02-personas-and-rbac.md)),
  not from a list somebody keeps. A conversation that has a person tells that person, and
  everybody once the answer is late; a changeover that nobody has goes to the coordinators first,
  then to everybody who gives cleans (OPS-4). Whoever caused the news does not hear it.
- **NOTIFY-3** The bell in the console and on the phone page shows how many are new and lists
  what this person was told, the latest first. Opening it is having seen them; a line stays bold
  until it was opened or marked as read, and says "Done" when somebody dealt with it. While a
  page is open, what comes in shows on that page, and only what came in since it was opened.
- **NOTIFY-4** Phones and computers. The list offers "Show them on this device"; one click asks
  the browser and sends a first notification, so nobody has to guess whether it works. Where the
  browser needs something first (on an iPhone the Home Screen, a permission that was refused), the
  page says what. Console and phone page can each be put on a Home Screen, under a name in the
  person's language, with the count on the icon. A message is sealed for that one browser: the
  push service that carries it reads neither the words nor a name. Signing out, a changed password
  and leaving the team end it; a device switched off from another one stays off.
- **NOTIFY-5** Once, and not at once. A guest rarely says everything in one message, so a phone
  waits 45 seconds before it shows one; the same goes for whoever is at work in the app, and what
  they saw there never reaches the phone. What nobody has looked at after ten minutes becomes a
  mail (after two, for somebody without a device): one mail for everything new, the next one a
  quarter of an hour later at the earliest unless something is urgent, and none for news that is
  only good to know (a payment, a place that is ready, a finished repair). More than two at the
  same moment show as one line, urgent ones apart.
- **NOTIFY-6** A notice leads to the page its next step is on: the conversation, the booking, the
  day on the cleaning board. Whoever is told of something can open that page; a test asks this for
  every role, kind and case. In a mail or on a phone the address is short (`/n/<id>`), leads to the
  right organization, and works for the person it was sent to and nobody else.
- **NOTIFY-7** Each person chooses per topic between device, mail and neither, and their quiet
  hours, on their own clock; only topics they could hear of are offered. In quiet hours nothing
  is sent that can wait for the morning. These cannot: a booking for today or tomorrow that is
  new, changed or cancelled, one without a room, a request in its last three hours, a message the
  inbox marks as "now", a changeover of today that has nobody, a problem or a repair marked urgent
  or high, a clean that starts within ten hours. Cleaners and technicians have quiet hours from
  22:00 to 07:00 until they change them.
- **NOTIFY-8** Never twice, never stale. A second notice about the same thing takes the place of
  the first one while that is unseen; a clean given and taken back before anybody heard of it is
  no news at all. What was dealt with in the meantime is marked as done and not sent any more.
  Notices are kept for 60 days.
- **NOTIFY-9** A notice stores ids, dates and amounts, never a guest's name or words. Those are
  read when the notice is, in the language the reader uses the app in and with their rights:
  who may not see guests' names reads "A guest", and when a guest's data is erased, it is gone
  from every notice as well. Nobody can read what a colleague was told (`notification:manage_own`
  exists for one's own rows only), and an operator who looks into an organization sees no bell.

**How it works.** The transaction that writes news also writes one outbox event, `notify.look`;
its job reads what was written since the last look (`DrizzleNoticeRepository.written`), and
`newsIn`, `tellings` and `follow` in `packages/core/src/notify` decide what is new, for whom, and
what it replaces. The rows decide, not the event: a look that comes twice, or late, tells the same
things once, and a tick every minute covers what no event announces (an answer that is late now)
and everything else within a quarter of an hour. Pushes and mails leave outside any transaction
(ADR-0007). `packages/runtime/src/push.ts` seals a message as RFC 8291 says and signs it as RFC
8292 says, with one key pair per installation; an address its browser gave up is forgotten.
`push-sw.js` shows the message and opens its page; it keeps no page and answers no request. The
message is also a declarative one (W3C Push API §3.3), so a Safari that no longer runs the worker
still shows it. Self-hosted installs need HTTPS and the outgoing addresses in
[install.md](../install.md#notifications).

## 9.12 Airbnb requests

A guest on Airbnb can ask before they book (an inquiry), ask to book (a request) or ask to change
a stay. Airbnb waits 24 hours. Saying nothing costs the booking and counts against the host.
Persona: the owner-operator and the `reservations_agent`.

- **MSG-25** *Nobody has to look for it.* A waiting request is the first line on Today, in the
  conversation, under Reservations → Requests with the one that ends first on top, and a
  notification (NOTIFY topic "Requests"), again three hours before the end. It shows on Today
  while the account is still being set up, too, and only for people who may answer
  (`booking:modify`).
- **MSG-26** *The facts beside the answer.* The card says in one sentence what the guest wants, then
  what it is worth (what the host gets for an inquiry, the price of the stay otherwise) beside the
  calendar's own price for the nights, whether the nights are free exactly as the calendar and the
  booking rules count them and who has them if not, the guest's words, and the time left, which is
  never rounded up. For a change it shows the stay as it is and as it would be.
- **MSG-27** *One press where it is safe.* Pre-approving and accepting free nights take one press.
  When the nights are taken, accepting asks first and "Decline" is the button that stands out.
  Declining asks for a reason Airbnb knows and lets the host write to the guest; an offer asks for
  the total. There is no undo, because Airbnb has none, and the card says so.
- **MSG-28** *What Airbnb says is what happened.* The outcome on record is Airbnb's reply, not our
  wish. An answer it would not take brings the request back with the reason, on Today and in the
  count of the menu. A request that ran out says so.
- API and assistants: `list_booking_requests` and `answer_booking_request`, which only answers the
  guest with `confirm` and says before that what would be sent and what speaks against it.

Acceptance: a host who opens the app in the morning sees the request first, knows whether the nights
are free and what they are worth without opening the calendar, and answers with one press.
