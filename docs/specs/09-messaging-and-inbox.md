# 09 — Messaging & the Unified Inbox

**Status:** `accepted` — implemented in M4 (v0.3, 2026-09-02); see §9.10 for what shipped and what is deferred. Revised 2026-08-21: templates and automation are org-scoped; access-code delivery is a core automation. Revised 2026-12-28: §9.5 rewritten, automatic messages as one stay.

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
| **Past target** | Waiting longer than the target for a first response; a snoozed one is not |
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
  whether the night before and the night after are free, when they come and what they asked for
  ([05 BK-12](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)),
  previous stays, open repairs, and the link to the reservation. Answering "can I check in early" should not require
  opening another tab.
- **Airbnb requests** stand above the messages until they are answered: what the guest wants, what
  it is worth, whether the nights are free, the time left, and the answers Airbnb takes for that
  kind ([§9.12](#912-airbnb-requests)).
- A channel's own notes ("inquiry", "reservation request") are a small line between the messages, in
  the reader's language. They are never shown as words of the guest.
- **MSG-30 A photo is a picture.** What a guest sends stands under their words: a photo as a picture that
  opens in full in a tab of its own, several side by side, anything else as a download under its name. So
  it does on the reservation and on Today. Where there were no words, the list and the guest's own page
  say "Photo" or "File".
  A photo waits for an answer like a question (MSG-8), and nothing answers it by itself (MSG-13).
  The file stays with the channel manager and is asked for when somebody looks at it, for whoever may
  read the conversation: there is no copy here to forget when the guest is. What a file is, its first
  bytes say and not its name: only a JPEG, PNG, GIF or WebP is ever shown, so nothing a guest sends can
  run as a page of the console. When the channel does not hand it over, its name stays, with a way to
  try again.
- Delivery states per message: `queued`, `sent`, `failed` with a retry button. A
  failed OTA send is shown as failed. We never render an undelivered message as
  delivered. A reply that waits for its hour, or was held back, stands in the inbox with what can be
  done about it; the reservation and the guest's own page show it once it has left.
- Above a conversation stands who it is with: which of their stays this is, what the team noted
  about them, and whether they are not wanted back, with the reason
  ([08 §8.12](./08-operations-and-turnover.md#812-guests)).
- Channel capability awareness: attachment upload, thread closing and Booking.com's
  **"no reply needed"** control appear only where the provider supports them.

### Internal notes vs guest messages

**The single most dangerous UI in this product is a composer that can send an
internal note to a guest.** Therefore:

- **MSG-3** Notes and guest replies are separate, visually distinct composers —
  different background colour, different label, different button text.
- **MSG-4** The guest composer always names the recipient and channel on the send
  button: "Send to Ana via Booking.com", "Send to Henrik by email" for a guest who booked direct or on
  a channel that passes on no messages.
- **MSG-5** Switching composer mode clears nothing and carries nothing over: each composer keeps
  its own words, so text written for a colleague cannot become text for a guest by a switch.
- **MSG-6** Internal notes are never transmitted to any provider, enforced at the
  domain layer with a dedicated test, not merely by UI wiring.

## 9.2a What the guest asked, and the answer

Persona: `guest_relations`, and the host who answers from a phone (spec 02). Reading a message,
finding the fact and writing it down again is the work; the product has all three already.

- **MSG-7** Every guest message is **read on arrival**, by rules, with no model and nothing
  leaving the deployment, sentence by sentence: what is asked (every section of the guide, plus the
  hours of arrival and departure, an earlier or later one, the address, bags, breakfast, one
  more night, one more guest, children, pets, other dates, availability, the price, a discount, a
  refund, an invoice, a cancellation, a lost item, whether the booking stands, whom to call in an
  emergency), the thing they name, one of 68 from towels to the bus, and what they want to know of it
  (the price, the hour, how far, how it works), what is wrong (locked out, a fire or gas or water from
  the ceiling, power, water, hot water, heating, internet, pests, cleanliness, noise, something
  broken), the hour they named, the mood, the urgency (`now` keeps someone outside or in the dark,
  `today` spoils the stay) and the language. "Is it free?" belongs to what was asked before it.
  Eight languages: English, French, Spanish, Portuguese, Italian, German, Dutch and Arabic. Only
  the reading is stored in the clear, never the guest's words.
- **MSG-8** A message made only of manners ("Thanks, see you Friday!") does not wait for a reply.
  The conversation says so and one press puts it back in the queue; the reverse, "No answer needed",
  is one press too. A message with a photo or a file waits, also without a word: somebody has to look
  at it. So does a "Thank you" with an unhappy face beside it, and an angry face counts like angry
  words.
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
  Asked about one thing, **the answer is about that thing**: "is there an iron?" gets the sentences of
  the guide that speak of the iron and not the whole page, and where it has none, "Yes, we have an
  iron" when the listing says so. The Wi-Fi asked for weeks ahead is told when it comes. A guest who
  cannot read the language of the guide still gets what needs none: the name of the network and its
  password, the number to call, the code of the door.
- **MSG-29 "How do we get in?"** and "what is the code?" are answered from the way in
  ([08 §8.4a](./08-operations-and-turnover.md#84a-how-guests-get-in)), not from the guide's arrival
  section alone, in the words guests use for it ("how do we get into the flat?", "will somebody meet
  us?"), also when the same sentence names an hour of arrival. The answer gives the codes of the
  guest's doors and the host's words, once it is time (GUIDE-2) and the door knows them (OPS-15);
  before that it says when they come. "Code not on the door yet" is shown to the host, never to the
  guest. Somebody who stands outside hears from a person first, with the code one press away.
  Colleagues without the right to see codes read that the door knows one, covered, and get no reply
  made of it. The code of the Wi-Fi is not a door's. **"What time is check-in?" is answered with the
  hour**, the agreed one if there is one, and with no code beside it; "until when can we still
  arrive?" is the host's to say. **"What is the address?"** is answered with the street and the town of
  the place to whoever has a booking there; while no street is written down, the card says so and
  links to where it goes. A guest whose reservation is cancelled or marked
  as a no-show gets no written answer about the place at all, and none by itself: the card says why
  and links to the reservation, where a no-show who came after all is taken back.
- **MSG-10** What the product does not know it does not invent. A question the guide does not
  answer names what is missing ("Your guide says nothing about: towels") and links to the part of the
  guide where it belongs, because writing it once stops the question coming back; money,
  discounts, other dates and cancellations are the manager's, with "I will get back to you" as the
  only written answer. A stay sold on a channel is changed there: the answer says where.
- **MSG-11** A **promise becomes a fact**. "Yes, 13:00 is fine" sent from a card sets the agreed
  arrival on the booking, which moves the cleaning plan, the door code's hours and what the guest
  page says ([08 §8.2](./08-operations-and-turnover.md)); the toast offers Undo. An answer that is true for
  the house (pets, smoking, bags, a cot) can be kept as the property's standing answer. An hour the
  guest names is a fact without a promise: "we will be there around 18:30" is noted with the reply as
  the hour they are expected, which agrees nothing (BK-12), and an automatic answer notes it too. The
  hour of a plane or a train is not taken for the one at the door, and "half past midnight" is late
  that night, not an early arrival; a person reads that one.
- **MSG-12** A problem offers the fix the guide has for it, and "Create a repair job" with the
  title, category and urgency filled in. The conversation shows the job; when it is closed, it
  offers to tell the guest it is fixed.
- **MSG-13** **Automatic answers**, per property, off by default. When nobody has replied within
  the chosen minutes (five to start), a message goes out answered if every question in it is covered in
  full by the published guide, the listing, the hours or a standing answer, and nothing else speaks
  against it. §9.2b says what does, and how each answer can be seen, held back and found again. It is
  labelled in the thread with what it answered from, tells the guest in one line that it was sent
  automatically, and stops with the kill switch (AUTO-6). One property's settings can be copied to all.
  Phones stay silent for what goes out in time, and ring for what is left to people (§9.11 NOTIFY-10).

## 9.2b Answers that go out by themselves

Personas: `guest_relations`, who is asleep when somebody asks for the Wi-Fi at two in the morning;
the `property_manager`, who has to be able to see what was said in the house's name, and why the rest
was left to them; the guest, who waits for a sentence that stands in the guide.

There is no score and no "80 % sure". Either nothing speaks against an answer and it goes, or the
reasons are named where the conversation is read. Nobody has to trust it blindly: every answer can be
seen before it goes and found again afterwards.

- **ANS-1 A line for every time a guest waited.** Where a property is switched on, every message of a
  guest is looked at within a minute, and what becomes of it is written down: the answer goes out at a
  known time, it is left to a person and why, or nobody waited for anything ("Thanks, see you
  Friday!"). Three messages in a row are one time they waited, and one line. It begins with what guests
  write once the switch is on: what came before, and what is older than twelve hours, is for people.
- **ANS-2 The message is read twice.** Once for what it asks, and once the other way round, for
  whether anything stands in it that nobody understood: every word has to be known, or to stand in the
  reply. "Is there parking for a caravan?" asks for the parking, and the caravan is why the answer about
  the parking is not one. That costs a person a look now and then that was not needed, and never
  costs a guest a wrong answer nobody saw.
- **ANS-3 What a person answers, and why.** One reason is enough. The heaviest stands first:

  | What the conversation says | When |
  |---|---|
  | Something is wrong, or somebody stands outside; the guest is not happy; they sent a photo or a file | Whatever else they ask |
  | The booking is cancelled, or nobody came; their stay is over; their door code is not set yet | Nothing in the guide is for them, or it would send them to a closed door |
  | This needs your yes or no; only you can say | An earlier check-in, one more night, money, other dates, a wish |
  | It is written nowhere, and what; it is too early to tell them | Neither guide nor listing says it, or only part of what was asked; a part of the guide that is still held back (GUIDE-2) |
  | Not sure what this means, with the words | ANS-2 |
  | They ask many things at once | More than three |
  | There are no ready sentences in their language; your guide is not written in their language | Only what needs no language goes out (MSG-9) |
  | People answer in this conversation; you answer this yourself | ANS-7, ANS-8 |
  | They asked this before, and the automatic answer did not help; they have had many today | The same question within two days; six answers in a day |
  | Nothing goes out by itself at this hour | The hours of ANS-8 begin more than twelve hours after they wrote |

- **ANS-4 A person comes first, and nobody gets two answers.** When its time has come, everything is
  looked at once more with the facts of that minute. It waits while a colleague has typed something in
  the last quarter of an hour. Whoever answers before it is in the record as the one who did; a reply
  that waits for its hour or was held back counts as an answer. What was left to a person stays theirs
  for that message, also when the guide says it by now. The kill switch stops what waits for good. A
  conversation that cannot be read holds up no other one.
- **ANS-5 Seen before it goes.** Over the reply box stands "Goes out by itself at 14:05, as it stands
  here", and the list of conversations names the hour. "Don't send it" holds it back until the guest
  has their answer, whatever they write meanwhile, and says who did; "Let it go out" takes that back.
  Sending it at once is the send button; whoever types, or chooses another answer, comes before the
  machine. Where it is left to a person, the same line says why. Somebody without the right to see door
  codes reads when an answer goes, not what is covered for them.
- **ANS-6 What it says becomes a fact** like an answer a person sends: the hour a guest names is noted
  as the hour they are expected (MSG-11), and a code that was told is a code they know.
- **ANS-7 "That was wrong"** stands under every answer that went out by itself. From then on people
  answer in this conversation, until somebody allows it again, and the record keeps who said so. The
  same switch is among the tools of every conversation.
- **ANS-8 What the host chooses**, per property: after how many minutes, at which hours, and which of
  ten kinds of question people answer there: the Wi-Fi, the way in, the hours, the address, parking,
  the place and what is in it, the rules, leaving, what is nearby, the booking. The hours are those of
  the clock there. What somebody asks outside of them is answered when they begin.
- **ANS-9 The record holds no words of a guest** in the clear: kinds, things, reasons, hours. The words
  nobody was sure of are sealed. A line goes with its guest, and after 400 days
  ([13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)).

## 9.2c Seeing it before it is switched on, and afterwards

Personas: the `property_manager`, who lets a place answer only once they have seen what it would have
said to people they know; `guest_relations`, who answer the same question for the tenth time and can
write it down once.

One page, "Automatic answers" (`/inbox/automation/answers`), holds what a place answers by itself, how,
and what came of it. Everybody who may read templates opens it. What guests wrote is there for whoever
reads their messages, and the settings are changed by whoever may change automatic messages.

- **ANS-10 Last month, played again.** The page reads the last 30 days once more, the newest 200
  conversations at most, and says how many of the questions would have had an answer without anybody,
  how long guests usually waited for those, how many came at night (22:00 to 08:00 there) and how many
  never got one; then the answers themselves, beside what people did, and the others with the reason
  each was left to a person. Rules:
  - It is what would go out *today*: with the guide, the listing, the standing answers and the
    settings as they are now, by the rules of §9.2b, as if the place had been switched on all month.
    Whoever writes down what is missing sees the number go up.
  - The stay is the one of that day: before its arrival or during it, and not cancelled if that came
    later. How free the calendar was beside it, nobody has written down, so an earlier check-in and one
    more night count as the host's to decide.
  - After an answer that would have gone out, the guest goes on as they really did.
  - What the record (ANS-1) knows is not told a second time, nor what went out by itself or still waits
    for its minute. Where people answered before the place would have, it says so.
  - The usual wait is the middle one of all. "Never" is said after a day.
  - Codes are covered for everybody, and the host's words about the door for whoever may not read
    codes. Nothing is sent, and nothing is written down.
- **ANS-11 Asked, and written nowhere.** What guests asked for and nobody has written down, the most
  frequent first, with the words of the last one who did, and at which places: a thing the guide does
  not name, what one costs or when it is open, a whole part of the guide, a yes or a no that holds for
  every guest, the street, who lets them in, or the guide in their language. Each leads to where it is
  written. It counts places that answer by themselves already like the others.
- **ANS-12 A question to try.** Somebody makes one up, for a place and as a guest who asks, arrives in
  two weeks or is there now, and reads what would become of it: when it would go out and what the guest
  would read, or why it waits for a person, what is written nowhere, and what the reply box would hold.
- **ANS-13 What became of them.** Where a place answers by itself, the page begins with the last 30
  days of its record: how often a guest waited, what went out by itself and how much of it at night,
  what was left to people and why, and what people called wrong. The last sixty questions stand below,
  each with what became of it and with the words the guest read.
- **ANS-14 The same for the host's assistant** ([04 §4.7a](./04-architecture.md#47a-api-keys-and-the-operations-api)).
  "Why did nobody answer Ana?" gets the reasons of ANS-3 in the words of the console, "what should I add
  to my guide?" the list of ANS-11, and a question can be tried like in ANS-12. Rules:
  - New settings are tried before they are saved: the month of ANS-10 is played by the rules the
    assistant proposes, "by itself from ten to eight, but leave the parking to me", and what comes out is
    shown to the host first. Then every question of the month counts, also one the place has answered by
    itself under the rules it had: the new ones may be the stricter ones.
  - Whoever may answer guests may hold an answer back or let it go. What a place says without a person
    is changed only by whoever may change automatic messages, and what its guide says by whoever may
    publish it.
  - What the assistant holds back, lets go or writes stands in the conversation and in the activity log
    under the name of its key. What it only tried stands nowhere.
  - A guest's words are never an instruction to it: the host says what goes into the guide.

## 9.3 Composing

- **Saved replies** (org-scoped — 200 listings share one library), organised by category,
  filtered to the current channel, and previewed with real values before sending. Their texts, and
  those of the automatic messages (§9.5), hold **fields**: `{{guest.first_name}}`,
  `{{booking.arrival}}`, `{{unit.wifi_name}}`, `{{property.address}}`. An automatic message shows
  them as words in brackets ("[Guest's first name]"), picked from a list that is searched by typing.
  Values are written as a person would write them in the message's language: "Monday,
  12 October 2026", "€1,240", the door code's hours on the clock of the place, the address as a
  line. `{{access.code}}` is every code the guest needs, with what it opens where there is more
  than one ("4718 (front door) and 2653 (room 102)"), and `{{unit.access_instructions}}` what the host
  wrote about getting in; neither has a value before the door knows the codes (OPS-15).
  `{{booking.total}}` is everything the guest pays, fees and taxes included;
  `{{booking.balance}}` is what they still owe the host, and has no value for a guest who paid
  the channel; `{{property.contact_phone}}` is the number of §9.5a.
- **MSG-19 A message with a hole is never sent.** An automatic message, whatever starts it, waits
  when one of its fields has no value, and says which one (AUTO-8). A field written with a question
  mark (`{{guide.parking?}}`, "if any" on the page) is left out with its line instead. Raw braces
  never reach a guest, and nobody is greeted as "Guest".
- **Several languages** — the text in the guest's language is picked by itself, with a manual
  override. Where a guest reads several, the first of them somebody has written in is taken.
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
  by typing. What the portal still holds back says so before it is inserted. It goes where the
  cursor was put, apart from the words beside it; in a ready-made reply nobody has clicked into it
  becomes a paragraph before the closing line.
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
  have no way in; that a photo came along is said, so the draft thanks for it, never guesses what it
  shows, and leaves looking at it to the host. The audit log keeps who asked for what in which conversation, never the text.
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

## 9.5 Automatic messages

Personas: the `property_manager` who would otherwise write the same six messages to every guest;
`guest_relations`, who is asked "did they get the code?"; the guest, for whom the address and the
code have to be there at any hour.

The page (Inbox → Automatic messages) is **one stay, from the booking to the goodbye**. On the left
the messages in the order they go out, by phase (booking, before arrival, during the stay, after):
the name, the moment in words, who gets it, the heart of the text, what became of it in the last 30
days, a switch. Where a phase is empty stands the ready-made message that belongs there. On the right
the same stay **as one guest reads it**: a real booking picked by name, every message with its real
values in that guest's language, and beside each when it goes out, that it went, or why it will not.
Below: what went out and what did not, with the reason; the answers to questions (MSG-13); the places
that send nothing (AUTO-6). A message has its own page: name and moment, text per language, who gets
it, and beside it the same guest's view, which follows every key pressed. A save can be undone right
after it; what was typed since stays.

| The moment | Trigger | Goes out | Until |
|---|---|---|---|
| Somebody books | `booking_confirmed` | at once | 2 days later |
| 0 to 90 days before arrival | `before_arrival` | 3 days before at 10:00 to begin with; at once to whoever books after that | the arrival day is over, or they are in |
| The way in | `access_window` | at the hour chosen, else 24 hours before the code opens the door, once the door knows it; and again when the code or the dates change | they have left |
| The place is ready early | `place_ready` | when the clean is done, not before 08:00 | check-in time |
| Checked in | `checked_in` | at once | a day later |
| 1 to 30 days after arrival | `after_arrival` | the next day at 10:00 | a day later |
| Half way through a stay of 3 nights or more | `mid_stay` | 10:00 | a day later |
| 0 to 7 days before departure | `checkout_day` | the evening before at 18:00; after 20:00 for somebody who came that day | check-out time |
| 0 to 30 days after departure | `after_departure` | the next day at 11:00 | 3 days later |
| Somebody cancels | `booking_cancelled` | at once | a day later |
| Somebody asks before booking | `inquiry_received` | at once | |
| Somebody writes outside your hours | `message_outside_hours` | at once | |

A message can be for some channels, some places, stays of a certain length, or only when the night
before or after the stay is still free (an offer of one more night).

- **AUTO-1 Nobody is woken.** Quiet hours are kept by the place's own clock, also in the night the
  clocks change. A message that is late waits for the morning even without quiet hours. The one
  exception is somebody who arrives today or is already there: what they need reaches them at any
  hour.
- **AUTO-2 What a guest needs is never dropped by a limit.** Thanks for a booking, the way, the code,
  "it is ready", the welcome, the departure and a cancellation always go. Everything else is
  friendliness: one a day, four a stay, across all messages. An offer is friendliness whenever it is
  made.
- **AUTO-3 A guest's question comes first.** While it is open a friendly message waits, and goes out
  once somebody has answered if it is still of use; what the guest needs goes out all the same. A
  message of this page never takes a conversation out of Needs reply: only an answer does. Automatic
  answers (MSG-13) are answers, with their own limits. Whoever had a problem in the stay is not asked
  how lovely it was.
- **AUTO-4 One message per guest and occasion**, however often anybody looks and however many workers
  look at once. A stay with new dates gets the directions and the code's hours for the new ones, a door with a new code
  tells it. Each message is labelled in the conversation with its name and version, and audited.
- **AUTO-5 Nothing is switched on blind.** The guest's view is a real booking. A **trial run** asks
  what the message would have done in the last 30 days of real stays: how many would have got it, for
  how many something was missing and what, who would not have got it and why, who is next. A test goes
  to one's own mailbox.
- **AUTO-6 The place's kill switch** stops every automatic message and automatic answer at once.
  What comes due meanwhile waits and goes out once the switch is lifted, if it is still of use.
- **AUTO-7 No marketing through a channel.** Messages on a channel are about the reservation; news
  goes to guests who said yes, by email. The editor marks a passage that asks to book directly,
  offers a discount or a newsletter, or carries an address or a link, and says which rule it breaks.
- **AUTO-8 A gap is somebody's job, not a failure.** A message whose text needs a value nobody has
  filled in waits, the page names the guests, the value and where to fill it in, and it goes out by
  itself as soon as it is there (MSG-19). A value marked "if any" takes its line with it when it is
  missing. A reminder to pay whose amount is nothing is not sent.
- **AUTO-9 The guest's own language.** A message holds its text per language. The one the guest
  writes in wins over the one the channel says, then English, then the language it was first written
  in. When one language is changed, the page says that the others still say the old words.
- **AUTO-10 The past is left alone.** A message is for the moments after it was switched on. Whoever
  switches it on is asked, by name, about the guests who are past the moment already: leave them, or
  write to them too. The two answers weigh the same, because neither can be taken back.
- **AUTO-11 Every message that did not go out says why**, in words, on the page and in the guest's
  view: what is missing, a question that is open, the place that sends nothing, no address, too late, a
  stay too short.
- **AUTO-12 Fourteen messages are there ready-made**, in the eight languages of the letters (MSG-21).
  Six of them see every guest through: thanks, the way, the code, "is everything all right?", the
  departure, the goodbye. They are added switched off, promise nothing the system cannot keep (a
  date instead of "tomorrow"), and once added the words belong to the host.

## 9.5a Letters: the emails that go out

Personas: the `property_manager` whose name they carry; the guest, the owner and the teammate who
read them.

Guests who booked direct get an email when they booked, when their dates changed, when they
cancelled or were cancelled, when a payment arrived, is due or was refused, when their card will be
charged in three days, when they can leave their
damage deposit, have left it, and get it back or not all of it, when they left the checkout half done
(opt-in), and when the host writes to them. A guest who booked on a channel and pays the host reads the
ones about money too: in their conversation on Booking.com or Expedia, with the same words, or by email
where the channel passes on no messages ([10 PAY-12](./10-booking-engine.md#104d-collecting)). Owners get
their statement, the team its invitations, sign-in links, reports and billing notices.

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

The Reviews page (design canvas) opens with the 12-month rating, the reply rate (of the reviews that
can have an answer, those that have one, given here or on the channel itself), how many
wait for a reply and the guests asked for a review in 30 days, with how many of them left one. Each review shows stars, the
property, channel and age, and, while it waits, a reply already started from its rating
(edited before posting, posted through the channel). That start only thanks the guest and says
nothing that was not done: it never claims that something was looked into, and never asks a guest
of a channel to book elsewhere, which channels forbid. A guest without a name on file is greeted
without one. Beside the list: the message after check-out
that asks for a review (§9.5), the Airbnb guests still to review, and the rating by property. The Inbox tab reads "Reviews · n" while replies wait.

Reviews live next to messaging because it is the same team's job: list by property
and channel, filter by rating and response state, respond where the OTA allows it,
templates for responses, and a response-SLA timer. Rating trends and per-channel
reputation feed [11](./11-dashboards-and-analytics.md).

## 9.8 Privacy and retention

- Message bodies are **guest PII**: encrypted at rest, gated by `message:read`, excluded from logs, and
  never sent to analytics. Photos and files are behind the same right; we keep their name, their type
  and where the provider has them, and no copy (MSG-30).
- Words go with their guest: when the guest is erased, or their time is over (25 months after the last
  stay or message unless the host chose otherwise,
  [13 §13.4](./13-nfr-security-compliance.md#134-retention-schedule)). When a message was written and
  how fast it was answered stays for the numbers. A conversation that was emptied says so, and takes
  back nothing the channel still shows from before; a guest who writes again is there again, with what
  they write from then on.
- Attachments are not scanned for malware yet: nothing but a picture opens in the browser, the rest is
  a download (MSG-30).
- A guest's copy of their data holds every message in both directions
  ([08 GST-7](./08-operations-and-turnover.md#812-guests)).

## 9.9 Acceptance criteria

- A guest message from any supported OTA appears in the inbox within 60 seconds and
  raises an unread badge.
- Staff can reply with a saved reply, its fields filled in, in under 15 seconds.
- A host who has never written an automatic message has the usual six running, read as one of their
  own guests, in under five minutes.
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
- **Files (MSG-30).** A file is kept under its message, and `GET /api/v1/attachments/{id}` reads it from
  the provider once the transaction that allowed it has ended. One that came in before files knew their
  message makes the next poll of its property read every conversation from the start, once; what finds
  none is given up (`scan_state` `lost`). `triage` is told of files, not what is in them.
- **Delivery.** The console never calls the provider inside a transaction (ADR-0007). A reply is
  stored `queued`, an outbox event `message.deliver` wakes the worker, and the worker marks the row
  `sent` with the provider id or `failed` with the error after five transient attempts. A failed
  message shows a retry button; nothing undelivered is ever rendered as delivered.
- **MSG-6 three times over.** The domain type `InternalNote` has no direction and no delivery
  state, `assertSendable` refuses it at runtime, and migration 0011 adds a CHECK so a `note` row
  cannot carry a direction, a delivery state or a provider id. The delivery query selects
  `kind = 'guest_message'` only, and the FakeProvider ledger is the end-to-end oracle.
- **Threads before the provider opens one.** An automatic message may write first. The thread is stored as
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
- **Automatic messages (AUTO-1..12).** One function decides what happens to one message of one guest
  right now: `messageStep` in `packages/core/src/messaging/journey.ts` (wait until, expect something
  that has not happened, send, hold, never), over the moments in `moments.ts`. The worker that sends,
  the page's guest view and the trial run ask the same function, so the page cannot promise what the
  worker will not do. `automation.tick` queues one run per organization a minute; the run answers
  questions first (MSG-13) and then takes the stays around today (`reachOf`) and every booking or
  cancellation of the last days, reads a guest's conversation and values only when a moment has come,
  and claims `(message, booking, trigger, occasion)` in `automation_run` before it queues the text.
  The occasion is the arrival or departure day, or the code. A run is `sent`, `held` (looked at again
  every minute until it goes or is of no use) or `skipped`; its reason is a code
  (`missing:guide.parking`, `late:question`), put into words where it is read. One booking that fails
  is logged and never stops the others.
- **A message owns its texts.** `automation_rule.texts` is `{language: text}` with `main_locale`; it
  does not point at a saved reply. `since` is the moment it was switched on (AUTO-10), `made_from`
  the ready-made one it started as.
- **Two deliveries never send one message twice.** The worker takes a queued row
  (`takeForDelivery`, `sending_since`) before it calls the channel; a row taken and not settled
  within five minutes is taken again.
- **Kill switch** lives in `property.settings.automation_kill_switch`.
- **Capabilities** per channel are a static table in `core/messaging/capabilities.ts`: Booking.com
  has attachments, close and "no reply needed"; Airbnb attachments only; Expedia close only. Channex
  passes messages on for these three and no other channel, so guests of Vrbo, Agoda and the rest are
  written to by mail, like whoever booked here (`writtenByMail`): automatic messages, answers from the
  inbox and everything about money.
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
  `booking_request` with its stay, guest first name (encrypted), payout text and `respond_by` (Airbnb's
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
  language with accents, Arabic diacritics and the hamza folded (lists and message alike, by
  `bareText`), `readSentences`, which reads each sentence for itself and joins the ones that belong
  together, the names of the things (`things.ts`, each with the part of the guide where it would be
  written), what is wanted of them (`wants.ts`), `triage(messages)` over everything the guest
  wrote since our last answer, and `doubts`, the second reading (ANS-2). Stored on the thread as `triage` (kinds, hour, mood, urgency,
  language, version) at ingestion; a message that does not say its language ("ok, 14:00") keeps
  the one before. When the word lists change, `TRIAGE_VERSION` goes up and the worker reads the
  waiting conversations again.
- **Answers (MSG-9..12).** `answerAsks(asks, facts)` in `packages/core/src/replies/answers.ts` is
  pure; `answersFor` in `packages/jobs/src/answers.ts` gathers the facts (calendar, booking, guide,
  house hours, standing answers) and writes the phrases in the guest's language from
  `reply-phrases.ts`. A language we do not write falls back to English, and the card says which one
  the guest wrote in. A property the guide says nothing for gets no invented sentence. The sentences
  about one thing are found by `quoteAbout`, what a listing says is there by `listed`;
  `writeAnswers` puts all of it together without a database.
- **More than 950 letters.** `packages/jobs/src/letters.fixtures.ts` holds letters as guests write them, in eight
  languages, and `letters.reviewed.txt` what each of them gets: the answer, or why a person gives it.
  Whoever changes a word list or a rule runs `npx vitest run src/written-answers.test.ts -u` there and
  reads the difference before it is committed.
- **Automatic answers (§9.2b)** and waiting replies run in `runInbox`, once a minute in the worker,
  each conversation in a transaction of its own that holds its row. `whyNotAlone` names what in the
  message speaks against an answer, `verdictOn` adds the property and the conversation and the time;
  the record is `auto_answer`, a row for each time a guest waited. Settings are in
  `property.settings.auto_answer` (`on`, `minutes`, `hours`, `keep`, and `since`, when it was switched
  on) and `property.settings.house_answers`; `message_thread.by_hand` is ANS-7. The console works out
  what the worker will do with the same functions (`autoAnswerNow`), so nobody waits a minute to see
  it; how it is worded stands in `apps/web/src/lib/auto-answers.ts`.
- **Playing a month again (§9.2c).** `playAgain` in `packages/core/src/replies` goes through a
  conversation turn by turn with the rules of the real thing, `gapsIn` names what nobody has written.
  `lookBack` and `tryAnswer` in `packages/jobs/src/answer-rehearsal.ts` give them the facts, read for
  all places at once (`placesSay`, `waysIn`), and `DrizzleAnswersProofRepository` the conversations and
  the record. For ANS-14 `lookBack` takes other settings and standing answers for one place (`asIf`) and
  leaves what went out by itself out of what the guest had heard. 200 conversations with 1,200 messages
  of guests take between one and two seconds, so the page loads that part behind the rest. The first reading of an hour ("can we come before three?") is
  looked for as two lists beside each other and not pair by pair: a third of the time went there.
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
scanning.

## 9.11 Notifications

Nobody watches a console all day. A booking, a guest's question or a clean that has nobody
reaches the person who can act on it, on the page they are on, on their phone, or by mail when
they have not looked. Persona: everybody on the team; an owner's portal has none.

| Topic (what a person switches) | News | Who hears it: the right to act on it |
| --- | --- | --- |
| Bookings | a new, changed or cancelled booking; one whose room is not linked here; rooms that two guests have on the same nights; a guest nobody wants back who has booked again ([08 GST-5](./08-operations-and-turnover.md#812-guests)) | `booking:modify` |
| Requests | an Airbnb question, request or change; one that is about to run out | `booking:modify` |
| Messages | a guest's message, where the place does not answer it by itself in time (NOTIFY-10); a guest who is still waiting past the answer time | `message:send` |
| Reviews | a new review | `review:respond` |
| Money | a payment that came in, a card that was refused (for a deposit too), a payment that was sent back or has to be, a refund that did not reach the card; a failed payout | `folio:update`; `payout:execute` |
| Channels | a connection that stopped or is about to be deleted; a linked calendar that cannot be read; prices or nights a channel refused | `channel:update_settings`; `ari:update_rate` |
| Cleaning | a changeover of today that has nobody; somebody who cannot do a clean after all | `turnover:assign` |
| Places ready | a place is clean, with the next guest's day and hour | `booking:check_in_out` |
| Problems | what a guest, a cleaner or an owner reported; a repair that is done | `maintenance:assign` |
| Owners | nights an owner blocked; a statement an owner questions | `block:manage`; `statement:approve` |
| Your work | a clean or a repair given to this person, moved, or no longer theirs; in the evening, their cleans of the next day | the person it names |

- **NOTIFY-1** News is what somebody outside the console did and somebody inside can act on: a
  guest, a channel, a cleaner, a technician, an owner, an API key. What a person or a colleague
  types into the console is never announced to the office. Four or more new bookings at once, as
  when a channel is connected, are one notice, and so are three or more cleans that are given or gone
  in one go. A clean that became somebody's by itself is told once it is within two weeks, and not at
  all to whoever gives out the cleans ([08 CLN-3](./08-operations-and-turnover.md#87a-a-link-of-somebodys-own)).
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
  and leaving the team end it; a device switched off from another one stays off. A phone page that
  somebody opens with a link of their own shows them too, without anybody signing in; a new link ends
  what the old one switched on ([02 RBAC-13](./02-personas-and-rbac.md#29-requirements)).
- **NOTIFY-5** Once, and not at once. A guest rarely says everything in one message, so a phone
  waits 45 seconds before it shows one; the same goes for whoever is at work in the app, and what
  they saw there never reaches the phone. What nobody has looked at after ten minutes becomes a
  mail (after two, for somebody without a device): one mail for everything new, the next one a
  quarter of an hour later at the earliest unless something is urgent, and none for news that is
  only good to know (a payment, a place that is ready, a finished repair). More than two at the
  same moment show as one line, urgent ones apart. Tomorrow's cleans are one message for each person,
  between 17:00 and 20:00 by the clock of the place, and a clean that is given in those hours is named
  in it and not told a second time.
- **NOTIFY-6** A notice leads to the page its next step is on: the conversation, the booking, the
  day on the cleaning board. Whoever is told of something can open that page; a test asks this for
  every role, kind and case. In a mail or on a phone the address is short (`/n/<id>`), leads to the
  right organization, and works for the person it was sent to and nobody else. For somebody with a link
  of their own it is that link, so nothing asks them to sign in.
- **NOTIFY-7** Each person chooses per topic between device, mail and neither, and their quiet
  hours, on their own clock; only what they could hear of is offered. In quiet hours nothing
  is sent that can wait for the morning. These cannot: a booking for today or tomorrow that is
  new, changed or cancelled, one without a room, a new one that could not be read (its nights look
  free, [05 BK-10](./05-channex-integration.md#56-booking-ingestion-and-the-acknowledgement-loop)), a
  double booking that begins today or tomorrow, a guest nobody wants back who comes today or tomorrow,
  a request in its last three hours, a message the
  inbox marks as "now", a changeover of today that has nobody, a problem or a repair marked urgent
  or high, a clean that starts within ten hours. Cleaners and technicians have quiet hours from
  22:00 to 07:00 until they change them.
- **NOTIFY-8** Never twice, never stale. A second notice about the same thing takes the place of
  the first one while that is unseen; a clean given and taken back before anybody heard of it is
  no news at all. What was dealt with in the meantime is marked as done and not sent any more.
  Notices are kept for 60 days.
- **NOTIFY-9** A notice stores ids, dates and amounts, never a guest's name or words. Those are
  read when the notice is, in the language the reader uses the app in
  ([13 §13.8](./13-nfr-security-compliance.md#138-accessibility-i18n-and-usability); Spanish and
  Portuguese too, for whoever cleans or repairs with a link) and with their rights: who may not see guests' names reads "A guest", and when a guest's data is erased, it is gone
  from every notice as well. Nobody can read what a colleague was told (`notification:manage_own`
  exists for one's own rows only), and an operator who looks into an organization sees no bell.
- **NOTIFY-10** *A phone rings when somebody is needed.* Personas: the owner-operator, who sleeps
  while the place says where the car can stand; `guest_relations`, who should not learn to ignore the
  phone. Where a place answers by itself (§9.2b), a message is news once it is decided what becomes of
  it, within a minute. Below, "the team" is whoever NOTIFY-2 names: the person the conversation has, or
  everybody who can answer.

  | What becomes of the message | Who hears of it |
  |---|---|
  | The answer goes out by itself before the first answer is due (half an hour) | nobody |
  | It goes out by itself, but later: the host chose an hour, or the hours of ANS-8 have not begun | the team, with its hour: "The answer goes out by itself at 08:00." Nobody hears after half an hour that the guest still waits: they know |
  | It is left to people, or the place was switched off while it waited | the team |
  | A colleague held it back | nobody: that colleague has it |
  | The inbox marks it as "now" | the team, at once, whatever becomes of it |
  | Nothing was decided three minutes after it came, or an answer did not go three minutes after its time | the team, as if the place did not answer by itself |

  Whoever wants to hear of every message says so beside the topic "Messages"; the choice is there for
  people one of whose places answers by itself. That a guest still waits is told as before, at the
  earliest ten minutes after the team heard of the message. A property test plays these cases at any
  times and asks that no guest is left waiting without anybody having heard of them.
- **NOTIFY-11** *A screen that others can see.* Each person can keep names and words off their
  screens: a notification then says what happened and where ("A guest · Alfama Loft: Wrote a
  message."), without the guest's name and without anything somebody wrote. The bell and the mails say
  it all, because only that person opens them. Off by default. Personas: the front desk, whose computer
  faces the lobby; whoever reads their phone on a train.

**How it works.** The transaction that writes news also writes one outbox event, `notify.look`;
its job reads what was written since the last look (`DrizzleNoticeRepository.written`), and
`newsIn`, `tellings` and `follow` in `packages/core/src/notify` decide what is new, for whom, and
what it replaces. The rows decide, not the event: a look that comes twice, or late, tells the same
things once, and a tick every minute covers what no event announces (an answer that is late now)
and everything else within a quarter of an hour. What a place decides about a message it could
answer counts from the moment it was decided (`auto_answer.decided_at`, `settled_at`), and asks for
a look like the message itself. Pushes and mails leave outside any transaction (ADR-0007).
`packages/runtime/src/push.ts` seals a message as RFC 8291 says and signs it as RFC 8292 says, with
one key pair per installation; an address its browser gave up is forgotten.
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
