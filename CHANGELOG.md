# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) for the public API and plugin interfaces.

## [Unreleased]

### Added

- Price rules (personas: the owner-operator who prices by hand and the revenue manager, spec 02;
  spec 06 §6.5). Weekends, last minute, seasons, busy and quiet weeks and gaps between bookings,
  each a sentence you can read, with a year-long preview on your own listing while you write it.
  Every listing is off, only gets suggestions, or prices itself every five minutes within your
  lowest and highest price. Every night on the calendar says why it costs what it costs, a price
  you set by hand is left alone, `K` keeps it for good, and every run can be undone.
- Opportunities (personas: the owner-operator, the property manager and the revenue manager, spec 02;
  spec 11 §11.8). One page lists what would make money on your own calendar and has the button that
  does it: gaps nobody can book because of the minimum stay, nights closed and forgotten, this
  week's free nights at full price, prices under last year's, the last free nights of a busy week,
  guests who could stay on, a channel that is off or missing, money a guest still owes. Every amount
  is the most a thing can bring, next to how such nights sold here before. "Do all" does up to 25,
  one press undoes them, and the page counts what sold afterwards. The message asking a guest to
  stay longer is written in their language (eight of them) and sent only when you press Send.
- Three tools for the API and AI assistants (spec 04 §4.7a): `list_opportunities`,
  `take_opportunity` and `undo_change`, which takes back any calendar change by its id. The SDK has
  `client.opportunities`.
- Combined listings (personas: the property manager and the owner-operator, spec 02; spec 06 §6.2a).
  Say that the villa and its two flats, or the guesthouse and its rooms, are the same rooms: one sale
  closes everything it uses on every channel, both ways, in one property or across listings. While
  you tick the parts, the page shows every night that would close and every guest who would then be
  booked twice, before anything is saved.
- Double bookings with a way out (personas: the property manager and the reservations agent; spec 06
  §6.2b). When two channels sell the same night, you hear it the moment the second booking arrives:
  who is involved, who booked first, and whom to move so that it is solved.
- Move a stay to another listing (personas: the property manager and the reservations agent; spec 08
  §8.4b). One page lists every place that is free on those nights, the best match first, and says
  what will change. Dates, price, bill and conversation stay with the guest; cleaning and door code
  follow at once; the message to the guest is written in their language, and "Move back" undoes it.
  It works in the middle of a stay too, and the channel's next change no longer puts the guest back.
- On the calendar, drag a stay onto another listing, see nights that were sold under another name and
  for whom, two guests who want the same night side by side, and gaps nobody can book (spec 06
  CAL-2c, CAL-2d).
- Five more tools for the API and AI assistants: `list_double_bookings`, `find_other_places`,
  `move_reservation`, `combine_listings` (which shows what it would do unless told otherwise) and
  `start_conversation`. `get_reservation` says where a stay was moved from. The SDK has a method for
  each.
- Payment plans that collect by themselves (personas: the owner-operator, finance and the guest, spec
  02; spec 10 §10.4c, §10.4d). One plan says what a guest pays and when: all at once, part now and
  the rest before arrival, some at the door, with a damage deposit if you like. The guest reads every
  day and amount before booking and, with one yes, lets the card be kept for the rest. A kept card is
  charged on its day after a notice three days before, a refused one is tried again five times and
  the guest is asked for another; guests without a card get a message with a link, twice more, and
  then it is said to be your turn. When the stay changes, what is due changes with it. Bookings from
  Booking.com, Vrbo and Expedia follow a plan where the guest pays you; Airbnb guests are never asked.
- The guest's own payment page: what the stay costs, what came in, what is due and when, a card for
  what is due or for all of it, the deposit, the card we keep and a way to take it back. In the
  guest's language, and the messages that lead there are written in eight.
- Refunds that reach the card (personas: finance, the front desk; spec 08 §8.9 FOL-3). Giving money
  back has a page that says how much can go back, which payments it is from, what the bank does by
  itself and what somebody has to hand over. Cancelling and no-shows charge the fee of the policy,
  which you can change or waive, and show what goes back before you confirm.
- Damage deposits (personas: the owner-operator, the guest; spec 08 §8.9b). Blocked on the card for a
  short stay, charged and given back for a long one, in cash if you prefer. It opens and goes back by
  itself, is never counted as revenue, and one that has to be handed back is never forgotten.
- The money of a reservation on one card: what the stay is made of, every payment with its day, and
  one box that says what happens next and whose turn it is.
- Transactions: every payment, refund, expense and owner payout with a search, a filter by kind,
  listing and month, sums per currency for exactly what you see, and a CSV of the same rows (spec 11
  FIN-8). Financials lists who should have paid by now, how often they were asked and what happens
  next, and who gets money back and why.
- Two more tools for the API and AI assistants (spec 04 §4.7a): `list_money_due` and
  `ask_guest_to_pay`; `get_reservation` says what is paid, what is due and when. Taking, recording and
  giving back money stays with people. The SDK has `client.moneyDue` and
  `client.reservations.askToPay`.
- Reports, rebuilt (personas: the portfolio manager, the revenue manager, finance and the front desk,
  spec 02; spec 11 §11.2b, §11.3). Twenty-three reports, each with a page of its own: any period, any
  property, totals per currency, sorting, and one paragraph that says how it was counted. New are
  Month by month next to last year and the budget, Room types compared, City tax to declare, Guests by
  country and Commission per reservation. They come as a real Excel file, CSV, PDF or on paper, in
  English, French or Arabic, and bring themselves by email every morning, every Monday or on the 1st:
  you are told beforehand what the first one holds and when it leaves.
- The front page of Reports says how it is going against the days before, what is booked for the next
  three months against the same day last year, and which properties are behind. The comparison with
  last year no longer has to be collected for a year first: it is worked out from the days
  reservations were made and cancelled (spec 11 §11.5).
- Budgets for the twelve months of a year on one page, next to what each month earned the year before
  (personas: the portfolio manager, finance; spec 11 §11.2b).
- Two more tools for the API and AI assistants (spec 04 §4.7a): `list_reports` and `run_report`,
  which gives the rows, the totals and the unit of every column. The SDK has `client.reports`.
- What the guest asked for (personas: the reservations agent, the operations coordinator, the
  owner-operator, the cleaner; spec 05 BK-12, spec 08 OPS-9). "A quiet room, we arrive at 22:00" came
  with the booking and was thrown away here, and what a guest wrote on the arrival form was shown
  nowhere. Now the hour, the wishes, the meals, the promotion they booked with, what cancelling costs
  them, their address and their company stand on the reservation; hour and wishes on the check-in
  board, on Today, in the inbox and in the arrivals report too. Anybody who answers the telephone can
  note the hour. One press passes a wish on to the cleaners, who read it on the clean before the
  guests come. The words and the address are encrypted, and a card number somebody types among them
  is masked.
- Two more tools for the API and AI assistants (spec 04 §4.7a): `set_arrival_time` and
  `tell_cleaners`. `get_reservation` says when the guests come, what they asked for and on which terms
  they booked, and `create_reservation` takes the first two. The SDK has
  `client.reservations.expectAt` and `client.reservations.tellCleaners`.
- Notes of a reservation say who wrote them and when, and can be taken back (persona: the
  reservations agent; spec 08 §8.2).
- Booking.com hears of a guest who never came in the same press that marks them, and of a card that
  does not work (personas: the reservations agent, the owner-operator, finance; spec 05 BK-13, spec
  08 NS-9 and FOL-7). Without that you pay commission as if they had stayed. The dialog says what
  Booking.com does then and what it costs. For a bad card it asks the guest for another one; the
  reservation says until when they have time, whether one came, and afterwards has the button that
  cancels because of it. When Booking.com is busy or does not answer it is told again by itself, and
  an alert says what still needs somebody: a no-show marked in the evening and not reported by the
  next day, a report it refused, a guest whose time for another card is over. `get_reservation` and
  the SDK say what Booking.com knows (`channelKnows`); telling it stays with people.
- Explore with sample data (persona: the host deciding whether to move, spec 02). One press opens a
  separate workspace with eleven listings, their bookings, messages, owners and cleanings, where
  nothing reaches a channel, a guest or a bank.
- `pnpm demo` (persona: the host deciding whether to move, spec 02; spec 12 §12.3b): from a copy of the
  repository to the sample portfolio in one command, without Docker, a database or an account. It
  prints the address and a login. `pnpm sample` puts the same portfolio into your own database.
- Everybody who books has a page (personas: the property manager, the reservations agent; spec 08
  §8.12). Somebody who came through Booking.com and books again through Expedia, or directly, is
  recognised by their address or number when the name does not say otherwise, and all their stays,
  wishes, reviews, conversations and your notes stand together. Where only the name is the same, the
  list shows the two side by side and asks; every answer can be undone. An address or a number that
  a channel lends for one stay is marked, and never offered for the next booking.
- Do not host again (personas: the property manager, the reservations agent; spec 08 GST-5). With
  the reason, for the whole team. A booking of theirs on any channel raises an alert at once, your
  own booking page does not take them, a colleague who books for them is stopped once and told why,
  and the page says how to keep them away on Airbnb and Booking.com, which sell a night without
  asking you. The same name alone turns nobody away.
- A copy of everything on file about a guest who asks for it, in their language, on paper, as a PDF
  or as a file (persona: the property manager; spec 08 GST-7).
- Erase a guest's data (personas: the owner and the admin of the organization; spec 08 GST-6). One
  page says before what goes, what stays and why, and who else has it. The money, the dates and the
  statements of owners stay as they are, without a name, and a channel that repeats itself does not
  bring the name back.
- Guests are forgotten by themselves some time after their last stay: 13, 25, 37, 61 or 121 months,
  or never, in Settings › Organization, where each choice says how many guests it would forget
  tonight (persona: the owner of the organization; spec 13 §13.4). New accounts start with 25
  months. Accounts from before keep everybody until somebody chooses.
- Five more tools for the API and AI assistants (spec 04 §4.7a): `find_guests`, `get_guest`,
  `get_guest_contact`, `add_guest_note` and `set_do_not_host_again`. `get_reservation` says who the
  guest is here, and `create_reservation` takes a `guestId`. The SDK has `client.guests`.

### Changed

- An alert is three short lines: how bad it is and what happened, where and on which day, and what
  to do about it. On a phone the name of a listing no longer breaks into pieces, and which kinds of
  alert are noise is said once, under the list, not on every row (every persona; spec 11 §11.4).
- Today groups problems of one kind into one row, says who leaves and who cleans by when, shows the
  four most useful opportunities, and writes amounts of two currencies side by side instead of
  adding them (personas: the property manager and the owner-operator; spec 11 §11.7).
- The inbox opens with the first conversation beside the list, at its newest message, with the box to
  write in always on the screen, also on a phone (persona: guest relations; spec 09 §9.1). The number
  in the menu counts conversations that wait for a reply, the same as "Needs reply" (MSG-2).
- The list of reservations starts with the stays that are going on or come next instead of the last
  ones that left, says in words what is still to be paid and since when, and "Payments to follow up"
  is only what needs somebody today (persona: the reservations agent; spec 08 §8.1).
- What a guest owes is worked out in one place for every screen, message, export and the API. The
  room is owed from the moment of booking, a stay the channel collected owes only what was added, and
  a cancelled one its fee and the nights that were slept (spec 08 §8.1).
- Payment rules became payment plans; the old addresses lead to the new page (spec 10 §10.4b).
- The password is asked for over the page you are on, and only where something cannot be taken back:
  charging a kept card, giving money back, settling a deposit, paying an owner, changing the bank
  details guests pay to, showing card details, closing the organization. The form then goes out by
  itself with everything you typed. Asking a guest to pay, writing down cash, saving a payment plan
  and opening Payouts no longer ask, and neither does anything in the five minutes after you typed it
  to sign in (every persona who works in the console, finance most of all; spec 02 §2.6).
- Prices from a file (personas: the revenue manager and the owner-operator, spec 02; spec 06 §6.5b).
  Choose the file or paste it, see which columns were read, which lines were not and why, and what
  every night costs now and next. Prices outside your limits and nights you priced yourself are named
  and left alone, unless you say otherwise. A guesthouse's rate plans are told apart by their rooms,
  a match is remembered without touching your other settings, and what was written can be undone
  there. The settings show only what the chosen source needs, and say so when an engine has no
  connection on this installation.
- Expenses say in words what waits, who bears each and whether there is a receipt, and take cents
  (personas: finance, the owner; spec 17 §17.3). "Who bears it" follows the agreement unless you
  choose otherwise and say why.
- Every night, notices from Channex older than 90 days, events that went out more than 30 days ago
  and what somebody typed into a booking they did not finish are deleted, as the retention schedule
  says (persona: the platform operator; spec 13 §13.4).
- When a trial is over or an account is suspended, every page leads to the one that opens it again,
  not to "You don't have access to this page" (persona: the owner-operator; spec 12 §12.3).
- A clean that is in no hurry says which day the next guests come ("next guests Thu 31 Dec"), on the
  board and in the cleaner app; it used to say "next check-in from 15:00" on days when nobody comes
  (personas: the cleaner, the operations coordinator; spec 08 §8.6).
- Forms keep what you filled in when something is wrong with it (every persona; spec 14 §14.4).
  Before, a choice quietly jumped back to the first one, so an invitation could go out with the
  wrong role on the second try.
- On a phone, a listing with several kinds of room shows how many of each are left, night by night,
  and who sleeps there. In Arabic the whole calendar runs from right to left (spec 06 CAL-2e, CAL-9).
- Alerts are written in your language and keep their numbers current while the problem lasts. A
  channel counts as quiet by its own rhythm, not after a fixed fourteen days, and one cancelled
  booking is no longer a "spike" (spec 11 §11.4).
- `POST /api/v1/ari/bulk` works out how far ahead the calendar reaches by itself; `horizonEnd` is no
  longer needed and is ignored. A request body that cannot be read is answered 400 with what is
  wrong in it, on every route, instead of 500.
- The calendar's editing panel opens beside the nights it changes instead of far below them, keeps
  them in view and keeps Save in reach. The night card shows what each guest sees in one list, and
  Undo is offered only for what it can take back (spec 06, CAL-2).

- The hosted database moved to Neon in Frankfurt (AWS eu-central-1) with all its data, and both
  Workers (`otabridge-app` and `otabridge-jobs`) are placed there (`placement.region` =
  `aws:eu-central-1`, ADR-0012, ADR-0013; persona: the host, spec 02).

- Guest payments and billing run on Whop on the hosted service (ADR-0014; personas: the guest
  booking direct and the host paying for OTAbridge, spec 02). The booking checkout sends the guest
  to Whop's secure page for the amount due and confirms when they come back; a guest who paid and
  never came back still gets the booking when the hold expires. "Add a card" in Settings → Billing
  saves the card on Whop, and each month's invoice is charged to it. Refunds go back through Whop.
  Owner payouts are recorded bank transfers unless Stripe Connect is configured. Stripe remains
  supported; Whop is used when its key is present.

- The hosted web app runs on Cloudflare Workers again, built with vinext instead of OpenNext
  (ADR-0013, supersedes ADR-0009; persona: the host, spec 02, who gets one place that runs the
  whole service). `app.otabridge.com` is a Worker custom domain placed next to the database;
  `pnpm --filter @pms/web build:cf` is the vinext build (4 MB Worker instead of 34 MB) and the
  Cloudflare deploy workflow ships it from `main`. `next dev` and `next build` are unchanged for
  local work and tests. React is 19.3.1.
- The guest list is about people instead of bookings: who came back, who books direct now, who wants
  news, whom you do not want back; by the latest booking, the most stays or the most nights. ⌘K
  finds guests, and "Reply to …" opens the conversation (personas: the property manager, the
  reservations agent; spec 08 GST-4).
- A guest who is booked for again keeps the name and the address of each stay. One row held the
  latest of everything before, and everybody with one surname and no address was one guest (spec 03
  §3.5a). Migration `0044_guests`; the night job sorts the guests of before.

### Fixed

- A cleaner, a contractor or an owner opens only their own work (personas: `cleaner`,
  `maintenance_tech`, `owner`; spec 02 RBAC-10). A right to "own rows only" opened every page that
  asked for the same right: a cleaner's sign-in read every booking, every guest and every home, and
  an owner's the other owners. Such a right now opens only what says that it keeps to those rows.
  Signing in leads to the page a person's work is on, and the menu, the search and the shortcuts
  show what opens for them (RBAC-11). Properties open for finance, operations and revenue again, and
  the calendar for whoever takes bookings by phone.
- A repair can be given to somebody, and what it cost reaches the owner (personas: the operations
  coordinator, `maintenance_tech`, the owner; spec 08 OPS-10 and OPS-11). Contractors had no page of
  their own and the cost of a repair never became an expense. They now see their jobs, who is in the
  house and who comes next, and say what they did; a cost the owner pays waits as one expense for an
  approval. Taking a unit off sale needs the right to block nights.
- A photo or a document a guest sends is shown in the conversation. It came in without its message,
  so nobody ever saw it (personas: guest relations, the reservations agent; spec 09 MSG-7). A photo
  opens in full, anything else is a download, the list of conversations says "Photo" when there were
  no words, and a drafted reply answers what they wrote before it. What came in earlier appears with
  the first poll after the upgrade. The API and the SDK name the files of a message, and
  `GET /api/v1/attachments/{id}` hands them over.
- One file with a percent sign in its name ("100%.jpg") kept every message of that property from
  coming in (persona: guest relations; spec 05 CXMSG-3).
- The inbox leaves more room for the conversation on a laptop: the buttons stand beside the guest's
  name instead of under it, and the box to write in grows with the text (persona: guest relations;
  spec 09 §9.1).
- The quick start in the README works on a fresh copy of the repository. `pnpm dev` stopped because
  nothing had built the packages, nobody read the `.env` you had just made, an empty variable in it
  counted as a wrong one, and the step that makes the tables was missing (persona: whoever installs
  it).
- Searching reservations for a whole name found nothing: "Ana Silva" is found now, in any order, and
  so are the names of who comes along and a part of the reservation code (persona: the reservations
  agent; spec 08 §8.1).
- The reminder to fill in the arrival form came in the language of whoever pressed the button
  instead of the guest's (persona: the guest; spec 10 §10.6).
- A guest with a surname only was written to as "Hi ," (persona: the guest).
- The reply suggested for a good review no longer invites the guest to book elsewhere next time.
  Airbnb does not allow that in a review (persona: guest relations; spec 09 §9.7).
- A guest who booked with one name only, or who sent a photo without a word, no longer takes the
  page down that lists them: the reservations, the front desk and the conversation answered with an
  error page, because an empty text could be sealed but not opened again (personas: the reservations
  agent, the property manager; spec 13 PRIV-1).
- When nobody came, the nights stayed closed on every channel although the screen said they go back
  on sale. Marking a no-show now opens the nights that are left, cancels the cleaning after them,
  stops the door code and the automated messages, frees the unit and takes the nights off the bill,
  where the fee goes on. In a booking of several rooms the others count as sold and are paid out to
  the owner; the whole booking used to be left out. When the guest is at the door after all, one
  press puts everything back and says first what is in the way (personas: the reservations agent,
  the property manager, the owner; spec 08 §8.4c). The nights of earlier no-shows are opened by the
  first night job after the upgrade.
- A guest who had cancelled could still read how to get in on their own page during the days they
  had booked: the key safe and the Wi-Fi in the guide, the house manual. Neither they nor a guest
  who never came see it any more (personas: the guest, the property manager; spec 10 GUIDE-3).
- The fee of a no-show is for a person to collect, like the one of a cancellation: the instalments
  that were agreed for the stay would have been charged to the kept card on their days (persona:
  finance; spec 08 §8.4c).
- A new customer's pages are as fast as everybody else's (personas: everybody at the console; spec
  13 PERF-1). Until the database had counted their rows, which on an installation with many
  organizations takes weeks, it took each of their lists for empty and read them again and again:
  with 200 listings and 20,000 reservations the inbox needed nine seconds, the reservations 23, the
  guests who come again 39, and who stays where on the calendar more than a minute. None of
  what a page or a report reads takes half a second now, and nothing has to be counted first.
- VAT, city tax and the fee of a cancellation or a no-show stand on the bill in the language of
  whoever reads it (personas: the reservations agent, the guest; spec 08 FOL-5).
- French texts no longer begin a line with a colon, a question mark or a closing quotation mark, on
  screen and in the letters to guests. Arabic counts rooms, nights, photos and guests with the word
  that belongs to two, to three to ten and to eleven and more; some of these texts only knew one and
  many (every persona; spec 13 §13.8).
- A door code or a clean that begins on the day the clocks change begins at the right hour (persona:
  the operations coordinator; spec 08 §8.6).
- The self-hosted worker followed almost no event (personas: the self-hosting operator, the
  owner-operator; spec 04 §4.5). Its job queue refuses names with a colon, so a booking on one
  channel did not close its nights on the others, no cleaning was planned for it and no webhook was
  read, and once a hundred events had been refused nothing went to the channels at all. The queue
  takes the names now, and an event it refuses is logged and no longer stands in the way of the
  rest. The hosted service was not affected. When you upgrade, read "Upgrades" in the install guide.
- Without a payment processor, or with Whop, the self-hosted worker used the one that only pretends,
  so a payment or a payout could count as made although no money had moved. It now chooses the way
  the web app does (personas: finance, the self-hosting operator; ADR-0014).
- A change made a second or two after another one stayed here until something else changed on that
  listing: a night you had just closed could still be booked. Every change now goes out (personas:
  the owner-operator, the revenue manager; spec 05 §5.4.4). What a stopped worker or an emptied queue
  left undone is found within ten minutes for prices and rooms, and within half an hour for bookings.
- Every night we compare the calendar with Channex, but nearly every night of the year counted as
  different and nothing was put right. Now only real differences count, they are corrected at once,
  and a price or a room that somebody changes on Channex is yours again within minutes (personas: the
  property manager, the revenue manager; spec 05 §5.4.6). When Channex is busy the comparison waits
  and asks again.
- A maximum stay can be taken away again, and so can the Undo of one: the channels kept the old one
  (persona: the revenue manager; spec 06 §6.4).
- A channel that was switched off and on again counts as on, also when the notice about it got lost,
  and a notice that comes late is recorded with its own time (persona: the property manager; spec 05
  §5.5.3).
- Plugins get every event, also one that was held up on the way (persona: the developer; spec 12
  §12.7).
- Two listings with the same name shared one property on Channex, even when they belonged to two
  different accounts: a booking for one could land in the other, and each overwrote the other's
  prices. Every listing now gets its own, the database allows only one listing per Channex property,
  and two room types of a property or two rates of a room cannot have the same name any more
  (personas: the owner-operator, the property manager; spec 05 PROV-3). An installation where two
  listings already share one is told so when it upgrades.
- One reservation that could not be read, or that was for a room made on Channex's own screen,
  stopped every later reservation of that listing from coming in. Now each is taken in on its own;
  one that cannot be is said on Today and in Alerts at once, with the channel, the code and the
  nights, and is tried again every minute (personas: the owner-operator, the reservations agent;
  spec 05 BK-10).
- Reservations that another program on the same Channex property took first never appeared here. They
  are now found by comparing with Channex's own list, every night, every hour in the week after a
  listing moved here, and with "Verify now"; you are told that another program is still connected
  (persona: the owner-operator; spec 05 BK-11).
- A listing that is still being set up no longer sends prices to the channels before its calendar is
  complete (spec 05 PROV-6).
- When the database refused something, the log line carried the values of the statement: e-mail
  addresses, reservation codes, password hashes. They are taken out where every query ends
  (persona: the platform operator; spec 13 PRIV-2).
- Who a guest is stood readable in six places beside the encrypted one: the channel's messages about
  every booking, the notices it sends, the names on booking requests, account exports, searches in
  the activity log, and the holder of a card. Now a name, an e-mail address and a phone number are
  stored encrypted, once, and what was stored before is converted by the night job (personas: the
  guest, the platform operator; spec 13 PRIV-1). Migration `0040_guests_at_rest` takes under a second;
  converting 28,000 bookings took two.
- The masked number, expiry and holder of a card stayed in the channel's message for ever, although
  card details are to go 30 days after the stay. The message is kept without them (persona: the
  guest; spec 13 PCI-3).
- The account export holds everything the host made or received: 49 of its 65 lists were missing,
  among them payments, reviews, owners, expenses, guides and tasks. An export is encrypted and gone
  after 30 days; it used to stay in the database, readable, for as long as the account did (persona:
  the owner-operator; spec 12 §12.3).
- A notice from Channex over 256 KB was taken for a repetition of the first one of its kind, and
  dropped (spec 05 HOOK-2).
- Amounts in currencies that do not have two decimals (personas: finance, the owner, the
  owner-operator; spec 14 §14.8). Dinars came out wrong by a factor of ten and yen by a hundred in
  price files, new properties, listings read from Airbnb, billing mails and the guest's portal.
- Owner statements and reports carry the cleaning fee and the taxes the channel withheld again: both
  looked for the booking's last change under the wrong number and found nothing. Only a tax that is
  inside the price comes off the owner's revenue (personas: the owner, finance; spec 05 BK-8, spec 17
  §17.2).
- Fields for amounts take cents: expenses, agreements, repairs, monthly budgets, derived plans. An
  amount or percentage nobody can read is refused by name; a price limit typed as "8o" used to remove
  the limit (persona: the revenue manager; spec 14 §14.8).
- A reservation names every service and tax the channel sent, and says so when the channel's figures
  do not add up (persona: finance; spec 05 BK-8).
- "Suggest routing" left every clean without a cleaner as soon as a crew started from anywhere but
  Lisbon: every listing counted as standing there, because the place a host enters for it was not
  read. Somebody in three crews got three working days and stood three times in every list (personas:
  the operations coordinator, the cleaner; spec 08 OPS-2).
- An English message on an Arabic page, or an Arabic note on an English one, had its full stops and
  question marks on the wrong side. What somebody typed keeps the direction it was written in
  (personas: guest relations, the guest; spec 13 §13.8).
- "Explore with sample data" took a minute and a half on an installation with many reservations, and
  takes eight seconds. The daily figures of the reports are counted faster as well, also on a database
  that was filled a minute ago (personas: the host deciding whether to move, the portfolio manager;
  spec 11 §11.7).
- Taking a price import back is no longer counted as pricing by hand, so the corrected file is not
  held up for two days (persona: the revenue manager; spec 06 RI-4).
- Matching a listing of a price file no longer clears the price limits and the schedule, and saving
  the state of a repair no longer clears its cost.
- A price file from a spreadsheet that writes 210,50 is read right: such a file separates with
  semicolons, and a comma in it is part of the number. "210,50;2" used to become a price of 210 with
  a minimum stay of 50 nights. Days written 26/10/2026 are read once the file itself shows which
  number is the day, and named instead of guessed when it does not (persona: the revenue manager;
  spec 06 §6.7). Lists of properties are read by the same reader.
- A new property is not created with a price nobody can read; the field says so. Over the API and for
  assistants an amount left empty is refused: a price of `null` used to be a price of zero, and a
  cancellation fee of `null` waived the fee (personas: the owner-operator, the developer; spec 14
  §14.8).
- Reports say what they claim (personas: the portfolio manager, finance, the owner; spec 11). The last
  day of the period was left out. Amounts in two currencies were added up. Trouble with channels was
  always empty, and so was the comparison with last year. Extras counted VAT and city tax as revenue,
  and sums over 21 million were cut off. A reservation without a reported commission was estimated at
  3% for Airbnb and 18% for Vrbo, also on owner statements; it is 15.5% and 12% (5% for a Vrbo
  reservation made before 29 October 2026). Vrbo's reservations were counted as Expedia's. Months before a
  property joined counted as empty, and a month that had just begun was compared with a whole one.
- Whoever may export could read the money reports without the permission for them, and a report by
  email went on after its author had left. A report says who the guests are only to those who may see
  their names (personas: finance, the front desk; spec 02 §2.4, spec 11 REP-4, REP-6).
- Reports by email arrive at six in the morning where the property is, with the table in the letter
  and the file attached. They came as unreadable text, in English, at six in London, and one refused
  address kept them from everybody else.
- Reports fit on a phone and name the channels as they are called.
- An organization can be closed, also during the free trial, and kept after all for 30 days. The
  button in Settings › Billing never worked: the permission behind it was granted to nobody, and in a
  trial it did nothing without saying so (persona: the owner-operator; spec 12 §12.3).
- Wrong passwords typed to confirm a sensitive action count toward the same lock as at sign-in; they
  could be tried without limit (spec 02 §2.6).
- What you type before a slow page is ready is no longer lost. A date typed early was the worst: the
  field went back to the old one (every persona; spec 14 §14.4).
- The sign-up page checks the web address while you type again; browsers had stopped reading the rule.
- "In house" in the inbox shows the guests who are there; it never showed anybody (persona: guest
  relations; spec 09 §9.1).
- A guest who booked on Airbnb or another channel can no longer cancel only on our own page, which
  left the channel sending them anyway (persona: the guest; spec 08 RES-8).
- Guests who come back are written to in the language of their latest booking, not of their first
  (persona: the guest; spec 03 §3.5).
- A discount reason, an extra bought twice and a cancelled extra read as one line each on the bill,
  and the bill adds up (persona: the guest; spec 08 FOL-5).
- A spreadsheet opened from an export never runs a guest's name as a formula (spec 13 §13.5).
- Two guests who book the last room in the same second no longer both get it from us: whoever counts
  holds the rooms until the booking is written (personas: the guest booking direct and the property
  manager; spec 05 §5.4.2). A room taken out of use closes its nights to the end of the calendar, not
  for 120 days, bookings beyond the calendar are counted when their days open, and every place is
  counted again each night.
- A change from the channel no longer takes the room, the check-in and the cleaning away from a
  reservation, and no longer overwrites what somebody was changing at the same time (persona: the
  front desk; spec 05 BK-9). A booking that goes from two rooms to one gives the second one back.
- Virtual cards keep their balance and their dates, and a change no longer adds the card a second
  time. A guarantee without a card number no longer stops the booking (persona: finance; spec 05
  BK-7).
- Assigning a unit offers only units that are free on every night, and the door code and the cleaning
  follow it with the property's own hours. Door codes and the reservation's history are in the
  property's time, not UTC (personas: the front desk, the cleaner; spec 08 §8.4).
- A clean keeps its cleaner when the next guest books or cancels the same day, and comes back when it
  is needed again (persona: the operations coordinator; spec 08 OPS-3).
- Reports count two rooms on one booking as two, leave archived room types out, and pay each owner for
  the nights slept in their place (personas: finance, the owner; spec 11 §11.1, spec 17 STMT-10).
- An alert that was over and is true again opens again on the same day (spec 11 ALRT-1).
- A listing's street and postcode reach the channel manager (spec 05 §5.3).
- The "payment action needed" list respects the other filters, "Direct" is listed once on a property,
  and names that end in a full stop are readable in Arabic breadcrumbs.
- Closing a night for every channel from the calendar's day view works again, and so does its Undo:
  the first always failed, the second said "Undone" and changed nothing (persona: the property
  manager; spec 06, CAL-2). An Undo that is refused now says so, everywhere on the calendar.
- Cancelled bookings no longer show as arriving or leaving today (persona: the front desk, spec 02).
- A card saved on the payment provider's page is kept. Coming back from it undid the save,
  so Billing kept asking for a card. A build check now refuses the mistake behind it (`goTo` in
  `with-permission.ts`; persona: the host paying for OTAbridge, spec 02).

- A new booking no longer reopens nights that were blocked (persona: the host with a unit under
  repair, spec 02; spec 05 §5.4.2). The worker recomputed availability from bookings alone, so a
  booking anywhere in the room type put a blocked unit back on sale on every channel. Staff blocks,
  bookings, cancellations and inventory edits now go through one function, and overlapping blocks on
  the same unit count once.

- Alerts, analytics, statement checks and scheduled reports run on their own (spec 11 §11.7). Four
  jobs existed but were on no schedule: the numbers only moved when somebody pressed "Refresh now",
  and a scheduled report was never sent. A test now fails when a job has no schedule. Bookings of the
  last hour reach the reports within the hour (`rollups.changed`).

- An organization that leaves is really erased after 30 days (spec 12 §12.3, spec 13 §13.4). The
  triggers that protect booking history also stopped the purge, so it failed for every organization
  with at least one booking.

- "Switch organization" switches organization. It led to a settings page with no way to do it; the
  account menu now lists the organizations you belong to.

- Console pages are faster (persona: the host working in the console, spec 02). Links no longer
  prefetch: under vinext every prefetch of a console page was a full server render that the click
  did not reuse, so one dashboard view rendered 21 other pages in the background (about 500
  queries) and each click 6 to 12 more. A request now uses up to three database connections instead
  of one, so a page's layout and content reads run side by side; measured on the same build, clicks
  took half as long.

- Production never uses the demo payment provider: with no payment processor configured, a
  prepaid booking is declined ("online payment is not available"), no card can be added for
  billing, and owner payouts are never reported as sent. Since the move to Cloudflare the demo
  provider had been accepting any card token.

- A request's queued database transaction on Workers no longer loses its connection after
  300 ms: the idle close armed by the transaction before it was never cancelled, so the booking
  storefront failed with "Client was closed and is not queryable" when several organizations
  were searched at once.
- A reply to a guest whose confirmation got lost on the way was sent a second time, and stood twice
  in the conversation once the channel showed its copy. The copy was meant to be recognised by its
  words, which are sealed, and no two seals are alike.
- The cleaner app lost work (spec 08 OPS-6). Ticks lived in the page only, so closing it, or an
  answer of the server that came in after them, took them away and "Mark clean" could not be
  pressed. Photos of two items added quickly one after the other could cost the first its photo.
  Somebody who came back online after a quarter of an hour had "clean" refused and thrown away,
  because the session had lapsed. When "on site" did not get through and "clean" did, "clean" was
  taken for a repetition and dropped. And the reason for a refusal vanished as soon as it was shown.
  Every tick is now kept on the phone when it is made and sent when the cleaner pauses, updates keep
  their order, the session is renewed, and nothing leaves the phone before the office has answered.

### Added

- Explore with sample data (spec 12 §12.3b; personas: the host deciding whether to move here and the
  manager training a colleague, spec 02). One click on the first screen opens an invented business:
  11 listings, a year of bookings, conversations, cleaning, owners, statements and money. Every
  screen works, nothing in it reaches a channel, a guest or a bank, and it deletes itself after 60
  days. `pnpm --filter @pms/testkit seed:sample` puts the same business in a local database.

- Claude can run the Airbnb account end to end (spec 04 §4.7a, spec 07 CH-5, persona "the host
  who runs the business through Claude", spec 02). New tools and API routes:
  `connect_airbnb` (the link to approve OTAbridge on airbnb.com, the one step only the host
  can take), `list_airbnb_listings` (every listing on the account, linked or not, and which
  property holds it), `import_airbnb_listing` (link a listing to a new property built from it,
  or to an existing one), and `activate_channel`, `pause_channel`, `resume_channel`. The
  import is the console's own code, now shared.

- "Sign in with OTAbridge" for Claude (spec 04 §4.7b, persona "the host who runs the business
  through Claude", spec 02). On claude.ai, add `https://app.otabridge.com/api/mcp` as a custom
  connector, sign in, pick the organization and the access level (the four of API keys, never
  above your own), and approve: no key to copy. OTAbridge implements the MCP authorization spec
  (2025-06-18): protected resource metadata and a `WWW-Authenticate` pointer on the MCP
  server's 401, authorization server metadata, dynamic client registration, PKCE (S256),
  one-hour access tokens and rotating 60-day refresh tokens, and token revocation. A replayed
  code or refresh token ends the connection. Settings → API & AI lists connected apps with
  their access and last use, with Disconnect; the activity log reads "via Claude (claude.ai)".
  The connect instructions now lead with signing in; the key in the URL is kept as a fallback.
  Signing in from a link now returns to that page afterwards (`/login?next=`, same-site paths
  only). New tables `oauth_client`, `oauth_grant`, `oauth_code`, `oauth_refresh_token`
  (migration `0031_oauth`).

- An "Upgrade" pill in the console header: the days left in the trial, or the Starter plan's
  name, with a link to Billing. Hidden on Growth, Scale and complimentary plans.
- Claude can run the business (spec 04 §4.7a/b, persona "the host who runs the business
  through Claude", spec 02). Settings → API & AI creates API keys (`otab_…`, shown once,
  stored hashed) with an access level: Full access, Read only, Messages only, or Prices &
  availability only; the list shows when each was created and last used and by whom, and a
  key can be revoked. Every `/api/v1` route accepts `Authorization: Bearer otab_…` and
  checks it like a person's session, without step-up; the activity log reads "via API key
  ‘Claude’". New routes for what a host does every day: today's summary, the calendar for a
  range, nightly prices, open/close nights, minimum stay, reservations (list, search, read,
  create, cancel), conversations (list, read, reply to the guest, internal note), reviews
  (list, reply), channels and sync health; in the OpenAPI document and the SDK. A remote MCP
  server at `/api/mcp` (Streamable HTTP) serves the same eighteen operations as tools, with
  the same permissions and audit; the settings page shows how to connect Claude Code, Claude
  Desktop and claude.ai. While the product is in test, actions run immediately.

- `PMS_STEP_UP=off` skips the password re-check before sensitive actions (refunds, channel
  credentials, payouts…) for an install still in development. Permissions, scope and the
  audit log are unchanged; the default stays on.

- Reservations › Check-in (spec 10 §10.6): the online check-in board. Arrivals in the next seven
  days and guests in house with their check-in form, guests listed, ID, balance and door code;
  tiles for arrivals, forms done, reminders scheduled and registrations; "Send reminders" writes
  each unfinished arrival a message with a fresh portal link; "Export registrations" downloads
  the named guests (audited). The hotel front desk is linked from here instead of its own tab.

- Reservations › Guests (spec 08 §8.1): every guest once, with returning, direct-after-OTA and
  consent tiles, filters, lifetime value, what is happening now and how they booked, the
  win-back audience, and an audited export with contact details.

- ⌘K (Ctrl+K) opens a command palette from anywhere in the console: it searches guests and
  reservations by name, reference or property and properties by title on the server, lists the
  sections and their pages, and runs the common actions (new reservation, import from Airbnb,
  block nights, add a property). Clicking the header search opens the same palette; without
  JavaScript the form still submits to Reservations. "?" opens a sheet of every shortcut that
  works: "/" focuses the search, "N" starts a reservation, "G" then a letter goes to a section
  (Gmail-style). Nothing fires while typing in a field. No channel manager hosts compared in
  `docs/research/2026-11-social-listening.md` offers either.

### Changed

- The jobs Worker on Cloudflare runs next to the database (ADR-0012). It is pinned to AWS
  us-east-2, where Neon is, and the cron and queue handlers hand each job to its own placed fetch
  handler, because placement moves only fetch invocations. A job now takes 0.12 to 0.4 s instead of
  running in San Jose or Seattle at 2.4 to 4 s per invocation. Persona: every host, whose rate
  pushes, booking imports and messages go through these jobs (spec 02).

- The console was checked against the project's new and existing skills (Vercel React and
  Next.js practices, composition patterns, Core Web Vitals, web interface guidelines, UX
  heuristics, WCAG 2.2, writing guidelines, information architecture) and fixed where it fell
  short. Persona: every console user, the host first (spec 02). Highlights:
  - Faster: the console shell loads its context in one parallel round and shares it with the page
    (React `cache`); only the translations client components use reach the browser; the command
    palette loads on first use; the channel wizard no longer ships zod; calendar saves and undo
    read once per rate plan instead of once per night.
  - Correct for every locale: amounts use the locale's currency format and the currency's
    decimals (yen has none, French puts the euro after); times name or use their zone.
  - Accessible: control borders and focus outlines meet WCAG contrast, fields link their hints and
    errors, alerts only interrupt for errors, a skip link, a focus-managed phone menu, menus that
    close on Escape, 44px touch targets, page titles, and a switch for single-key shortcuts.
  - Recoverable: localized error, not-found and permission screens; submit buttons that
    show progress and block double submits; destructive actions confirm first.
  - Spanish and Portuguese are no longer offered until they are translated (about 6% today).

- Choosing Airbnb in "Connect a channel" now shows a "Connect Airbnb" button that starts
  Airbnb's own sign-in for that property, instead of a note sending the host to Channex. The
  embedded screen for other sites is called "More channels", says it shows only the chosen
  property, and no longer opens Channex in a new tab. The wizard's steps and fields are
  translated.

- Channels, Sync health, Operations and the cleaner app match the design canvas. Channels
  is a board of channel cards with tiles for what is connected, rooms assigned, changes
  waiting and the last check; a "Rooms per channel" tab lists each room's channel room, and
  each property now publishes an iCal feed of closed nights for sites we do not connect.
  Sync health says whether everything is healthy, lists the nights that differ from a
  channel, charts the changes sent per hour, and has "Verify now", which queues the nightly
  check for your properties. Operations shows four days of turnover cards with week tiles,
  List and By cleaner views and the open issues; the cleaner app has a header per task, big
  checklist rows, supplies to restock and "Mark clean". Today's "last sync" now reads when
  a channel last accepted a change.

- Sign-in, sign-up, the booking site, checkout, the guest portal and the owner portal match
  the design canvas. Sign-in has "Forgot?" and "Email me a sign-in link" (the link stands in
  for the password; TOTP still applies). Sign-up has its own panel (trial length and price
  read from the plan catalogue), country and currency dropdowns from ISO lists, the slug
  derived from the organization name, and "Start free". The booking site wears the
  manager's brand: hero, search pill, cards with badge, rating, who it sleeps and the
  nightly price struck against the OTA price when a channel markup makes it dearer there,
  and a "why book direct" band. The property page has a photo mosaic, a month of nightly
  prices from our own ARI, "good to know", and a booking card that prices the choice with
  the same quote the hold uses. Checkout is numbered sections with a required acceptance of
  the cancellation policy and "You save … vs Airbnb". The guest portal greets the guest,
  counts down to arrival, offers directions and an .ics, and lays out the guide, bill and
  messages as tiles. The owner portal leads with the month so far, occupancy, ADR, next
  payout, statements, the next 60 nights and blocking nights.

- Financials, payment rules, Owners, the owner statement, Reports, Settings → Integrations and
  the operator's Tenants page match the design canvas. Financials leads with this month's
  revenue, payments received, guest balances, expenses and owner payables, revenue by month
  stacked by channel, the latest transactions (a new Transactions tab lists them all), who owes
  what, the month's tourist tax and channel commission; the six to-do lists follow under
  "Waiting on you". Payment rules moved under Financials (the old address redirects) with
  30-day collected, failed, held and refunded tiles, the rules as a table edited in place, and
  what a change in a stay's total does to each instalment. Owners is a table with split, last
  month's payable, statement state and portal access, an explainer, and the statement schedule,
  where automatic sending after approval can now be turned off or on; "Generate <month>
  statements" runs the nightly sweep on demand. A statement reads per reservation with nights
  in the period, channel fee and net, then the other lines, totals to the manager's and owner's
  share, and the agreement's earlier statements. Reports opens with KPIs for a trailing window
  against the one before, occupancy by week and revenue by channel, then report cards. Settings
  has a sub-nav, and Integrations is a card grid grouped by Distribution, Money and Guest &
  operations with Connected / Available / Planned filters that reflect what this organisation
  actually uses. Tenants shows MRR, trials ending, live properties, billed units, filters,
  platform health and recent sign-ups. Every sum is kept per currency.
- Inbox, Automation and Reviews match the design canvas. The inbox is a list and a
  conversation: four views in front, rows that say how long the guest has waited, a
  one-line booking header, a chat, the time since the guest wrote against the target,
  and a composer with "Suggest a reply" and the guide-draft banner; J/K/R/S/E/A and ⌘↵
  work. Automation is the guest journey as a timeline with the rule and its message edited
  together, and 30-day numbers on top (a new repository query, tested). Reviews shows the
  rating, reply rate and requests, stars, a started reply per review, and the rating by
  property; the Inbox tab counts reviews waiting for a reply. The kill-switch label no
  longer shows its spec code.
- Properties matches the design canvas: tabs for Properties, Rooms & units, Rate plans and
  Amenities; filter pills by kind and "Needs attention"; each card shows place and units, the
  channels it sells on, occupancy over the coming 30 nights and one status chip (a booking
  that needs a room, a failed setup or push, or when Channex last confirmed the calendar); a
  dashed "Add a property" card; and Content completeness across the portfolio (photos, guide,
  house rules, price guard rails). Templates, the CSV import and adopting a Channex property
  moved under "Other ways to add properties". The CSV import moved to `/properties/import/csv`.
- A property's page matches the design canvas: its own tabs (Overview, Rooms & rates, Guide,
  Pricing, Photos, Rules & policies, Settings), a photo mosaic, occupancy, ADR, next arrival
  and sync over the coming 30 nights, a rooms-and-rate-plans table with tonight's rate,
  minimum stay and mapped channels, and cards for content status, channels, owner and team.
  A Details form edits the name, address and check-in/check-out times. "View booking page"
  opens the public page once the booking site is on.
- "Add a property" matches the design canvas: a step rail, an "Already on Airbnb?" shortcut,
  Basics (property name, property type with its billing hint, country, city, street,
  postcode, currency, timezone) and the first room or unit (sleeps, base rate per night,
  minimum stay; room name and units for several units or a hotel). A single rental now
  sleeps what the manager enters instead of always two. The name field is labelled
  "Property name" (was "Title").
- The guest guide matches the design canvas: sections listed with Written/Empty and a
  progress bar, one section edited and saved at a time, a guest preview and a publish card
  that says what guests see. Sections follow a stay — Arrival & access, Parking, Wi-Fi, House
  rules, Appliances, a new Heating & hot water section, Neighbourhood, Check-out, Emergencies
  — and the reply assistant answers heating and hot-water questions from the new section.
  Message templates accept `{guide.wifi_name}` as well as `{{guide.wifi_name}}`.
- "Import from Airbnb" (`/properties/import`) is a field-by-field preview per the design
  canvas: pick a listing and the property it goes into (or a new one), see Airbnb's value
  beside what OTAbridge will hold for name, place, bedrooms, sleeps, description, amenities,
  photos, nightly prices, minimum stay, rate plan and bookings, untick what to keep, and
  "Import exactly this" writes only the ticked rows and maps the listing. The table
  downloads as CSV. Before, the link went to Channels.

- Today matches the design canvas: every number and "Needs you" row says what is behind it
  (which booking needs a room, how long the oldest guest has waited, which owner's payout
  failed), arrivals show time, form, balance and door-code chips, Activity reads like sentences,
  and the week ends with which nights are soft. Before the first booking Today is a single
  first-run checklist with a picture of the calendar to come. Month KPIs and the league table
  moved to Reports. Low-occupancy alerts now name the nights ("8, 9 and 12 Nov") and their "Look"
  link opens the calendar at that property and night; before, the link's parameters were ignored.
- ⌘K shows each guest with their property, stay, channel, reference and what is open, offers
  "Reply to", "New reservation for" and "Block nights" for the first guest found, and understands
  three typed commands: "block <property> <dates>", "price <property>" and "> switch to <language>".
  "?" opens a Keyboard shortcuts page listing every key by where it works.
- On a phone the console has a bottom bar (Today, Inbox, Calendar, Bookings, More) and a header
  with the page's name, search and the alerts bell.
- The calendar matches the design canvas (spec 06 CAL-2, CAL-2a, CAL-9 to CAL-11). The strip
  shows bookings as bars in their channel's colour with the guest and the channel, listing
  rows with photo, city, plan and rooms ("N left" for several rooms), hatched owner and
  maintenance blocks, a night card on hover (your price, what each OTA's guest sees after
  markup, minimum stay, sync), and a panel that saves price, open or blocked, stay limits,
  check-in weekdays, a private note and where to apply it in one press. ⌘-click adds a range,
  ⌘C/⌘V copy a price, ←/→ move a week, 1–4 pick the range, Y opens the year, and a toast
  names the nights saved and the channels told, with Undo. A phone opens one listing's month
  with a bottom sheet; the one-night close-out stays a link away. A Year view shows twelve
  months of occupancy and average price with seasons, which can be added and removed. The
  gear opens Pricing & availability: base and weekend price and stay limits applied to future
  nights through a preview, price-tips mode, floor and ceiling, per-channel markup with
  rounding, discounts, promotions, availability, taxes and sync. Markup, rounding and
  discounts are stored per property; markup and discounts are not yet sent to channels, and
  the page says so. An organization with no property sees "No calendar yet" with Add a
  property. Older links with `property` and `date` open the same nights as `propertyId` and
  `from`.
- Pricing import leads with where prices come from: source, last import, nights set by hand
  and the next pull, then rails per rate plan, the future nights outside the rails, and the
  connector. Floor and ceiling are typed in the property currency, not minor units.
- New reservation (spec 08 §8.11) follows the design canvas: numbered sections, one Full name
  box, a live availability check, a Total that overrides the rate plan's price, whether the
  money is already in, an internal note and a summary with Create and Cancel that stays in
  view. Typing a name finds returning guests and fills their details; `?guest=` from the
  command palette prefills the name and selects an exact match.

- The reservation detail (spec 08 §8.2) follows the design canvas: a header card with status
  chips and four tiles (check-in, check-out, room, door code), a Money card with the folio
  operations behind "Record payment", the booking's conversation with a reply box, the guest
  with an audited contact reveal and "Open as the guest" (a fresh one-hour portal session), an
  Actions card, a timeline in words and the turnover. Direct bookings can change dates from the
  page. Single keys C (check in), D (change dates), $ (record a payment) and O (open the portal)
  press the same buttons.

- The reservation list (spec 08 §8.1) reads in words, per the design canvas: four filter pills
  with counts (Arriving this week, In house, Balance due, Cancelled), More filters and Export CSV
  on the same row, the guest's full name over "2 adults · reference", the stay as "Fri 14 → Mon
  17 Nov" over "3 nights · arrives in 11 days", the channel with its colour dot, one status word
  and the balance as "Paid by Airbnb", "Paid" or "€450 due". Bookings that need a room are
  highlighted in amber. 50 rows at a time with "Load more". The section's tabs are now All,
  Check-in, Guests, Requests and Needs a room, with counts; the hotel front desk is reached from
  Check-in. The "In stay" view no longer counts cancelled bookings.

- The console rail is near-black again, as the design canvas has it: Tailwind resolved the colour
  tokens once at the root, so the rail's dark scope never reached its utilities. The tokens now
  live in an inline theme block. The rail lists its ten destinations as text, its badges are
  amber, and the account line reads "Heni H. · Owner · Coastal Stays" with sign-out in a menu.
  A page's title, lead and actions now sit above its section tabs, and the first tab carries the
  design's name (Conversations, All, Turnovers, Connections, Overview). Money, percentages and
  dates have one formatter ("€1,640", "82%", "Fri 14 Nov"), covered by a property test.

- The calendar (spec 06 CAL-2) gained the tricks hosts know from Airbnb: a right-click menu on
  any night (set price, block, open, minimum stay, new reservation on these dates, which opens
  the staff booking form with the listing and nights filled in), one-letter keys for the same
  verbs (`P` `B` `O` `M` `R`, `T` for today), a Today button, a legend for the sync dots and the
  hatching, and a "Tips" sheet listing every gesture. The selection panel says what happens
  next: changes reach the channels within a minute and ⌘Z undoes.

- The inbox (spec 09 §9.1) is two panes under one bar instead of three columns: the views as
  pills with their counts, property and search beside them, the thread list and the
  conversation side by side, and the booking's facts in a strip above the messages. Close and
  "No reply needed" sit in the conversation header; assign, snooze and tag under the composer.
  "Breaching SLA" reads "Past target".

- Today (spec 11 §11.2) reads like the canvas: the day's four numbers including revenue today,
  "Needs you" as rows with the action that clears each one, who arrives today with their balance
  and room state, an activity feed of new bookings and alerts, and the week ahead. During the
  first run the programme sits beside two cards hosts asked for in the research: a named person
  who answers within a working day, and an import from Airbnb that shows every field before it
  writes. The month's KPIs and the league table follow unchanged.

- The console shell follows the November 2026 design canvas: a dark rail of ten destinations
  (Today, Inbox, Calendar, Reservations, Operations, Properties, Channels, Financials, Owners,
  Reports) with Settings and the signed-in person at its foot; a header with one search box that
  announces ⌘K, a Help menu, a language switch that sets the per-user locale (spec 13 §13.8), an
  alerts bell and the primary "New reservation" action. The booking site moved under Channels
  (direct is a channel), the front desk under Reservations, reviews under Inbox. "Dashboard" is
  now "Today", "Direct bookings" is "Booking site" and the mapping queue is "Needs a room":
  the words hosts use, not ours (research: `docs/research/2026-11-social-listening.md`).

- The console's component kit no longer sits on HeroUI (ADR-0011, superseding ADR-0010). Every
  control, surface and table in `apps/web/src/components/ui` is now the kit's own markup on the
  design tokens in `globals.css`, taken from the November 2026 design canvas: near-white ground,
  white surfaces, teal as the one accent, soft state colours, Bricolage Grotesque titles. Forms
  are native elements (`select`, `input type="date"`, checkboxes) that render on the server and
  need no hydration; the sidebar badge and the inbox SLA chip lost their library classes. The
  e2e helpers `pickOption` and `fillDate` keep their signatures and drive the native controls.
  `@heroui/react`, `react-aria`, `react-aria-components`, `@react-aria/*` and
  `@internationalized/date` leave the app; `clsx` and `tailwind-merge` arrive for `cn`. No
  screen changed its data or its actions in this step; the redesign of each screen follows.


### Fixed

- An Airbnb listing could be linked to a second property from the mapping screen; Channex
  refuses that ("rate plan already exists") and the connection stayed in draft. Saving a
  mapping, importing, activating and resuming now refuse a listing another property already
  holds, and say which property.

- Signed-in people were sent back to the login page every fifteen minutes: nothing used the
  30-day refresh token once the access token lapsed. Open tabs now renew it quietly, a page
  load after a pause refreshes and continues, and two tabs refreshing at the same moment both
  stay signed in (the replaced token works for one more minute). Migration
  `0029_session_refresh_grace` adds two nullable columns to `session`.

- Bookings taken by staff, by phone or on the booking site got a reference from the start of
  their id, which is a timestamp, so two bookings made within the same minute shared a code.
  New references come from the random end of the id. Existing codes are unchanged.
- "Mark clean" in the cleaner app waits until every item is ticked and every required photo
  is attached, as the server requires; before, a tap during a photo upload sent an update the
  server refused.
- The checkout says how long the room is held on the property's clock instead of in UTC; a
  freshly issued door code shows its validity as "14 Nov 15:00" instead of an ISO timestamp.
- Smaller fixes from the design re-audit: "Total ()" on a new reservation before a price is
  known, a second tab bar on a property's pricing page, the phone calendar's doubled title,
  "All channels in sync" on an account with no channel, empty-state samples that read as real
  data (now dashed and faded), long room names cut off on the reservation page.

- Messages for bookings taken by phone or walk-in (automations included) go to the guest by
  email like every other direct booking; they were sent to Channex, which does not know
  those bookings, and failed.
- The channel mapping selects, the alerts and the operations assignee carry their test hooks
  again, so the browser suite reaches the screens it checks.
- The guest guide editor opened without a language when the URL had none, so it read and
  showed an empty guide while saves went to English.

- A TOTP challenge token was accepted by the magic-link landing, which signed the holder
  in without the second factor. Challenge tokens are now refused there.

- The Cloudflare deploy workflow reported success while deploying nothing. Its "Check secrets"
  step exited 0 when `CLOUDFLARE_API_TOKEN` or `NEON_DIRECT_URL` was unset, and every step
  below it was conditioned on those secrets, so fifty runs between 2026-09-17 and 2026-10-26
  went green having skipped install, migrate, build and deploy. It now fails with an error
  naming the missing secrets. A deploy that cannot deploy must not look like one that did.

### Added

- Financials as its own console section (spec 11 §11.5b, item 5 of the Guesty Lite walk in
  `docs/research/2026-09-competitors.md`): folios belong to a stay and statements belong to
  an owner, which left nowhere to ask what money needs from you today. `/financials` is six
  action queues — statements to approve, approved but not sent, owners owed, expenses to
  approve, instalments due, stays that still owe — each row linking to the page that clears
  it. No second source of truth: a statement's net is its own `netDue` and a folio balance is
  charged minus received with the guest portal's arithmetic, and a mixed-currency portfolio
  gets a count rather than a sum, because adding EUR to GBP is the bug integer minor units
  exist to prevent. A statement the owner has seen with no payout row at all is listed as
  loudly as one that failed.

- An integrations directory (spec 12 §12.7b, item 6 of the same walk): every vendor and
  extension point with how far it is built — `built`, `partly built`, `interface only` or
  `planned` — and, for the ones needing configuration, whether this deployment has it.
  A port listed as a port costs a logo and buys the trust that the built ones are true. The
  list lives in core so the console, the site and the docs cannot drift apart.

- A console that works on a phone (gap 7 of `docs/research/2026-09-competitors.md`): the
  calendar gets the day view spec 06 promised in CAL-9 — one night, every listing's price,
  rooms left, minimum stay, restriction flags and sync state in a list, with "close this
  night" stop-selling a property's plans through the ordinary bulk path and the undo it
  returns. A phone gets it by default and either view is one press away on any screen,
  because closing a night out is useful at a desk too. The forms and filter bars that held
  two to six columns at any width — new reservation, blocks, maintenance, crews, the channel
  wizard, owner agreements, templates, automation, the response-time report and the CSV
  import — now stack on a phone and spread out when there is room. English, French and
  Arabic.

- Rate import from an external pricing engine (spec 06 §6.5b, gap 6 of
  `docs/research/2026-09-competitors.md`): prices computed in PriceLabs, Wheelhouse or a
  spreadsheet come in through one port and are treated as a proposal, not an instruction.
  `/properties/<id>/pricing` reads a pasted export — columns matched by alias, money as minor
  units in both European and Anglo notation, every unusable line reported with its number —
  dry runs it, and applies it as one reversible operation pushed by the ordinary ARI queue.
  Guard rails are per property and absolute: a price below the floor, above the ceiling or
  moving further than allowed is refused with its reason rather than quietly flattened into
  something plausible, and applying it anyway is an explicit override. A night someone priced
  by hand is left alone for 48 hours, so the morning pull does not overwrite last night's
  decision. A scheduled pull defaults to shadow mode — it records what it would change and
  raises one alert linking to the page — and does nothing at all until an operator installs
  an adapter, which it says rather than failing silently. English, French and Arabic.

- Suggested replies (spec 09 §9.3, gap 5 of `docs/research/2026-09-competitors.md`): "Suggest a
  reply" in the inbox drafts an answer to the last thing the guest asked, out of the property's
  guest guide — the manager's own words, in the guest's language. It needs no AI, because the
  guide is the answer; keyword intents in English, French, Arabic, Spanish and Portuguese decide
  which sections were asked about, with accents and Arabic diacritics folded first. The composer
  labels what the draft used and warns on the two things worth knowing: that it quotes a section
  the guest portal is still holding back, and that the guide does not answer a question we
  recognised — the second links to the guide, because writing the section once stops the question
  coming back. Nothing is sent: the draft fills the box and a human presses send. The
  `LlmProvider` port is there for an operator who wants a model, off by default
  (`NoLlmProvider`), and its input type carries the question, the guide text and dateless stay
  facts with no field for a name, a contact or the thread's history — so "no guest PII leaves the
  deployment" holds by construction rather than by review.

- Guest guide per property (spec 10 §10.6b, gap 4 of `docs/research/2026-09-competitors.md`):
  the eight questions every guest asks — the Wi-Fi, how to get in, parking, house rules, how
  the place works, local tips, checking out, who to call — answered once per property instead
  of once per guest, in each guest's language. `/properties/<id>/guide` leads with the
  questions the guide does *not* answer yet, because those are the ones the inbox still gets
  by hand. A guide reaches nobody until it is published (GUIDE-1), and the Wi-Fi follows the
  door code: a sensitive section appears only inside the access window, falling back to the
  stay's own window when there is no code to issue (GUIDE-2). Every section is a message
  variable — `{{guide.parking}}`, `{{guide.wifi_password}}` — so the pre-arrival message
  answers the question before it is asked, with the same words the portal shows; an unwritten
  section is reported as missing rather than sent as a blank line. English, French and Arabic.

- Complimentary plan (spec 12 §12.5): a zero-priced plan the operator grants from the tenants
  page with "Give free plan", for developers and design partners. The tenant becomes active
  from trial, expired, past-due or suspended, keeps unlimited quotas, needs no card, and its
  periods close as paid at zero. Self-service never lists it.
- Console navigation rebuilt from a UX audit (`docs/ux/2026-09-console-ux-audit.md`): sections
  with icons and their pages beneath them, a header search for guests and reservations, breadcrumbs on property pages. The
  dashboard opens with a Getting started card whose steps are the ones a manager does (add a
  property, property live, connect a channel) with one primary action. The property wizard is
  three plain sections with selects for country, time zone and currency and prices typed per
  night; the property page leads with its state in words and what to do next, refreshes itself
  during setup, and keeps identifiers behind "Technical details". Derived plans and amounts are
  typed as percent and money, not basis points and cents.
- Import from Airbnb (spec 07 CH-5, from `docs/research/2026-09-competitors.md`): on an Airbnb
  connection, "Show my Airbnb listings" lists the host's listings not yet in OTAbridge; each is
  imported as a new property with Airbnb's title, place, capacity, photos, description and this
  year's per-day prices and minimum stays, or attached to an existing property. The pricing page
  states the four promises hosts check first (no onboarding fee, no commission, cancel any time,
  data leaves with you); the console header has a Help link.
- Empty pages now show the feature working: Properties, Channels, Inbox, Owners, Reports and
  Operations each carry a preview sketch, a sentence saying what the page is for and the one
  action that fills it, in English, French and Arabic. From the Guesty walkthrough recorded in
  `docs/research/2026-09-competitors.md`, where every unconnected page sells its feature rather
  than reporting that nothing is there.
- Guesty-parity round (`docs/research/2026-09-competitors.md`): the getting-started programme is
  three tracks of steps with the minutes each takes, later tracks locked until the one before is
  done, shown on the dashboard and condensed into every page header; Properties is a grid of
  photo cards with per-channel badges and the state; and direct bookings can be collected in
  instalments through named payment rules (spec 10 §10.4b) with a daily collection job.
- Fixed against the Channex docs, read in full (spec 09): a thread's booking comes from
  `relationships.booking`, so booked-guest conversations show the stay and stop counting as
  inquiries; review replies are posted as `{reply: {reply}}`, the shape Channex accepts, so a reply
  from the Reviews page reaches the OTA; "No reply needed" calls its own endpoint and leaves the
  thread open, as Booking.com's response-time scoring expects, instead of closing it; attachments
  go up through `POST /attachments` and are sent one per message with no text next to them, which
  is the only way Channex delivers them. Reviews now show the date the guest wrote them, link to
  the stay by the OTA's reservation code when the booking id is missing, say when the reply window
  has closed (`expired`) instead of asking for a reply Airbnb will refuse, and flag reviews Airbnb
  hides until the host reviews the guest. Every one of these has a fixture recorded from the real
  response shape and a contract test.
- The Channex documentation is vendored under `docs/vendor/channex/` (122 pages as Channex's own
  Markdown, `node scripts/channex-docs-sync.mjs` refreshes them from `llms.txt`, `--check` says
  when they are stale). Every Channex call in the provider cites the page it was written from
  (`// docs: <page>`), and `pnpm check` fails on a call without one
  (`scripts/check-channex-docs-refs.mjs`). CLAUDE.md carries the rule.
- Fixed: reconnecting a property to a different hotel on the same channel proposed the previous
  hotel's room and rate codes (the remembered mapping), which Channex rejected with "Channel has
  no rate", and the wizard hid the reason behind a masked production error. A remembered mapping
  is suggested only while the channel still offers that room and rate, and the create step returns
  a mapping error to the wizard instead of throwing it.
- Fixed, from the first live Booking.com connection on Channex staging: a mapping's occupancy is
  capped at the OTA rate's `max_persons` (Channex logged `occupancy_exceeds_max_persons` for a
  single room mapped at 2); `sync_error` webhooks become P2 events naming the channel's reason;
  `deactivate_channel` / `activate_channel` webhooks move the connection to error and back, so a
  channel switched off in Channex no longer shows as active here; a channel the provider deleted
  (a shared test hotel reclaimed, a removal in Channex) is marked removed by the health poll with
  one P1 alert instead of an info event every five minutes, and removing such a connection here
  succeeds although the provider answers 404.
- Fixed: a provider refusal during activation ("channel with the same settings already exists",
  a rejected mapping) surfaced as a blank React error in production. Channex's `details` now
  travel in the error message, the activate action returns the reason as a readiness issue and
  stores it as the connection's last error, and the Activate button never swallows a failure.
- Fixed: connecting Booking.com (and every other non-Airbnb channel) never created the connection
  on Channex. `POST /channels` requires `group_id` and takes the mapping structure under
  `rate_plans`, each entry with `occupancy`, `pricing_type`, `primary_occ` and `readonly` (docs:
  Channel API examples › Booking.com); we sent no group and a `mappings` key, Channex refused, and
  the console had already reported "created inactive". The provider now reads the property's
  group, activation fills the mapping fields from `mapping_details` (the hotel's pricing model,
  the rate's readonly flag, one primary mapping per room + rate pair) and the create call has a
  fixture and a contract test. Found by connecting Channex's shared Booking.com test hotel on
  staging (spec 07).
- Channex payload and quota fixes from the docs sweep: bookings carry `payment_collect` and
  `payment_type`, the reservation page says whether the guest already paid the channel or we
  collect (and how), and payment rules never schedule an instalment on an OTA-collected booking;
  `channel_removal_warning` and `property_removal_warning` webhooks are recorded as P1 alerts with
  the date Channex will delete the connection or the property, the date is kept on the row and
  shown on the health board and the property page, and the health poll reads
  `expected_removal_date` from `GET /channels/{id}` so a deactivation made in Channex is announced
  without the webhook; properties are created with `settings.state_length` at our 730-day horizon
  (Channex defaults to 500, dropping the last 230 days we push) and existing ones were updated with
  `PUT /properties/{id}`; the ARI rate limiter is keyed per property and endpoint at Channex's
  documented 10 + 10 calls a minute instead of one bucket per organisation.
- Host reviews of Airbnb guests (spec 09 §9.7): every Airbnb review on the Reviews page carries a
  short form (cleanliness, house rules, communication out of 5, recommend, public text, private
  note) that the worker posts to `POST /api/v1/reviews/{id}/guest_review`, the only way a review
  Airbnb hides until the host writes theirs becomes visible. Delivered once, kept on the review
  with its state, covered by a fixture, a contract test, an integration test and the inbox e2e.
- Airbnb requests (spec 09 §9.1, §9.10): inquiries, reservation requests and alteration requests
  are read from the Channex live feed (`GET /api/v1/live_feed`), the only place they carry an
  event id, and land in a requests queue under Reservations and as a card on the guest's
  conversation, with the stay the guest asked for, the payout and Airbnb's deadline. The card
  offers the answers Airbnb takes for that kind: pre-approve or send a special offer, accept or
  decline with a reason and a message, accept, decline or cancel an alteration. The decision is
  recorded first and carried to Airbnb by the worker (`POST /api/v1/live_feed/{id}/resolve`), so
  a provider outage never loses it; a request answered on Airbnb itself closes here on the next
  sync. New table `booking_request`; `requests.sync` on the five request webhooks and a two-minute
  poll; FakeProvider live feed with a ledger of resolutions; fixtures and contract tests for the
  list and resolve calls. Before this, the inquiry card parsed the system message and had no
  buttons, and reservation requests were invisible until Airbnb declined them for silence.
- Fixed: Airbnb guest messages never reached the inbox. Channex hands back a thread with only
  its last message; the conversation lives at `GET /api/v1/message_threads/{id}/messages`, which
  we never called, so threads synced with no messages in them and the guest's name (Channex puts
  it in the thread's `title`) was missing. `ChannexProvider.listThreads` now reads each changed
  thread's messages, oldest first, and a thread with no messages no longer has `last_message_at`
  pushed to the poll time. Covered by fixtures and a contract test, whose absence let the shape
  mismatch through in the first place. A reply typed in the OTA's own app now counts as a reply:
  the pulled outbound message sets `last_outbound_at` and the first-response time, so the thread
  stops showing "needs reply" and stops breaching its SLA. An inbox view with no conversations in
  it now says so and offers all conversations, instead of showing the first-run pitch as though
  no guest had ever written.
- Real cards on the two payment surfaces (spec 10 §10.4): with
  `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` set, `CardField` mounts Stripe's hosted Card Element on the
  guest checkout and on Settings → Billing and exchanges it for a payment-method id on submit, so
  a card number never reaches our DOM or our servers, and `js.stripe.com` loads on those two pages
  only. A 3-D Secure challenge is answered in place (`CardChallenge` over the intent's client
  secret) and the form re-submits; `confirmIntent` reads the intent before confirming, so one the
  browser already carried through is not confirmed twice. Without a publishable key the field
  stays a token input, which is what the fake provider and the tests expect. On Settings →
  Billing the card is set up through a SetupIntent (`startCardSetup` on `BillingProvider`,
  `POST /api/v1/billing/card-setup`), so a European card answers its challenge once, at the
  desk, and the invoices that follow are charged off-session. A tenant that chose its plan while
  the fake provider was wired keeps a `cus_fake_…` customer no real provider knows; cards and
  invoices now create the customer for real and store the new reference instead of failing.
- The sidebar shows every section (Dashboard, Inbox, Calendar, Reservations, Front desk,
  Operations, Properties, Channels, Direct bookings, Owners, Reports, Settings) with its pages
  unfolding underneath: no "More" drawer, and a section opens when you are inside it or when you
  open it, remembered per browser. The Settings tabs are gone, since the sidebar now lists those
  pages.

- Airbnb through Channex (spec 07 CH-5): "Connect Airbnb" asks Channex, the approved Airbnb
  partner, for Airbnb's authorisation link (`POST /meta/airbnb/connection_link`) for the live
  properties; the host consents on airbnb.com and returns with the new channel, which becomes one
  inactive `ChannelConnection` per property. The connection page lists the host's listings
  (`GET /channels/{id}/action/listings`) to map to rate plans; activation pushes the mappings
  (`POST /channels/{id}/mappings`), activates and imports future reservations. Channex's staging
  Airbnb app accepts real hosts, so this works against the staging key. `/channels/connect` embeds
  Channex's channel screen for the remaining provider-only channels and pulls Channex's connections
  into `ChannelConnection` rows. `ConnectivityProvider` gains `createAirbnbConnectionLink`,
  `listChannelListings`, `mapListing`, `loadFutureReservations`, `createChannelSession` and
  `listChannels` (Channex with docs fixtures, Fake, id-map). The direct Airbnb OAuth adapter is gone:
  Airbnb issues those credentials to partners, not operators.
- Cloudflare deployment target (ADR-0008): `apps/web` builds for Workers with
  `@opennextjs/cloudflare` (`build:cf`, `deploy:cf`); `apps/worker-cf` runs the job runtime on
  Cloudflare Queues, a one-minute Cron Trigger scheduler and a Durable Object lease per property;
  `@pms/cloudflare` holds the queue bindings and the outbox publisher over Queues; the outbox is
  drained after every request chokepoint through `waitUntil`; `db:migrate:neon` migrates Neon over
  a WebSocket; `MAIL_TRANSPORT=resend`; deploy workflow `deploy-cloudflare.yml`.
- `@pms/runtime/shims/*`: pure-JS Argon2id (PHC-compatible with the native hashes), a console JSON
  logger with the same redaction list, PGlite and ioredis stubs, aliased into Workers bundles only.

- Channex certification suite run against staging: provisioning with natural-key reconciliation
  (PROV-3), ARI round trip, property import and adapter descriptors, with recorded fixtures;
  provider corrections for the flat property address, `min_stay` mode and descriptor shape.

- M1 connectivity core: `ConnectivityProvider` port with the spec 05 error taxonomy; `ChannexProvider`
  over fetch/record/replay transports with docs-sourced fixtures and a contract suite; `FakeProvider`
  with seeded fault injection (429, 5xx, timeouts, partial 422, duplicate/reordered/dropped webhooks,
  unmapped bookings) and a ledger; ARI batch builder (run-length, weekday, base-plus-override with
  FIFO-safe merging) proven by property tests; push pipeline with adaptive token bucket, circuit
  breaker, per-cell versions and sampled read-back; booking ingestion with the ack loop, out-of-order
  handling and the ack sweep; availability derivation from booking diffs; webhook receiver
  (token + secret, persist-first, dedupe); nightly reconcile; Sync Health page; worker processors on
  BullMQ; chaos runner asserting no booking lost and no cell permanently wrong (200/200 seeds).

- M0 foundations: `packages/authz` generated from spec 02 with the matrix and evaluator tests;
  `packages/db` with tenancy schema, forced row-level security on every org table, hash-chained
  append-only audit log, transactional outbox and a PGlite test harness; identity (sign-up, login
  with lockout, TOTP, invitations, magic links, rotating refresh sessions); `withPermission`
  chokepoint with the unwrapped-handler build check; console shell with next-intl (en, fr, ar);
  worker container with the outbox publisher and the nightly on-the-books snapshot job;
  Playwright onboarding e2e; ADR-0001 to ADR-0005.

- Monorepo scaffold: `apps/web` (Next.js), `apps/worker` (BullMQ), `packages/core`
  (framework-free domain layer) with pnpm workspaces and Turborepo.
- `packages/core` value objects `Money`, `LocalDate` and `DateRange` with property-based tests.
- Docker Compose for local Postgres, Redis and MinIO.
- CI: lint, typecheck, test and build on every push and pull request.
- Fair-code licensing (Sustainable Use License, Enterprise License, CLA), README, community
  files and the landing page in `website/`.

### Changed

- Console frame rebuilt for a first-time user: one flat list of twelve destinations that never
  folds, a section's own pages as tabs on the section, and below `lg` the list moves into a
  drawer behind a menu button, so a phone shows the work instead of the navigation. The
  onboarding progress that repeated in every page header is gone; the dashboard card is the one
  place it lives.
- Dashboard reordered around what a manager does: today's four numbers first, then "Needs you"
  (the queue, the messages waiting, the first five alerts and a link to the rest), then the
  month. The month leads with occupancy, ADR, RevPAR and revenue; the other eight metrics sit
  behind "All metrics" so a young account is not a wall of dashes. Empty sections are left out
  rather than drawn empty.
- Low-occupancy alerts are one per property for the whole near window ("3 of the next 7 nights
  under 40%"), not one per property per night: eight listings used to raise sixty rows and bury
  every other signal (spec 11 ALRT-1).
- Reservations keeps its saved views on one scrolling row and puts the date, channel and
  property filters behind "More filters", with the search and the CSV export always in reach.
  The inbox, before a single conversation exists, is one card with one action instead of an
  empty three-column workspace. Channels offers one place to connect and hides the cards that
  have nothing in them yet.
- Calendar rebuilt around a selection (spec 06 CAL-2, CAL-2a): click a night or drag across
  nights and a side panel opens with the price per night, Open/Blocked, the minimum stay and,
  under "More settings", check-in/check-out closures and a percentage change that previews
  before it applies. Single-unit listings with one rate plan are one row with the listing's cover
  photo and title; booked and blocked nights are hatched; today is marked in the header; the
  horizon is a 2 weeks / 1 month / 2 months / 3 months switch. The "Set rate…" prompt dialog and
  the toolbar of bulk buttons are gone; all labels are translated (en, fr, ar, es, pt).
- The web app's components are HeroUI v3 (React Aria + Tailwind v4) behind the kit in
  `apps/web/src/components/ui` (ADR-0010): buttons, fields, selects, date pickers, cards, chips,
  alerts and server-rendered tables that reuse HeroUI's table styles. HeroUI's default theme is
  kept; the brand contributes the accent, the two typefaces and the logo. Pages may only import
  the kit (lint rule). Console screens were reorganised on the kit (reports, dashboard,
  reservations, inbox, owner portal); French and Arabic gained the ~310 strings each that were
  still English; report names are localised.
- OTAbridge design system: the console, auth, owner portal, booking engine and guest surfaces
  carry the OTAbridge name and logo mark, Bricolage Grotesque display and Manrope body type
  (self-hosted), an ink sidebar with grouped navigation, and one palette (ink, mint, sky, amber,
  rose) defined as Tailwind tokens in `globals.css`; every page title reads `… · OTAbridge`.
- The queue processors, the `system` job table and the schedule moved from `apps/worker` into
  `packages/jobs/src/worker` (`handleQueueJob`, `runSystemJob`, `SCHEDULE`, `dueJobs`);
  `apps/worker` is now a BullMQ adapter around them. Processors take a `JobControl` instead of a
  BullMQ `Job`.
- `packages/db` connects with one client per transaction when `DATABASE_PER_REQUEST=1` and loads
  PGlite on demand; `MIGRATIONS_FOLDER` became `migrationsFolder()`. With a request `scope`
  (the web app on Workers passes its request context) every transaction and query of one request
  shares a single connection, serialised as on the development database, closed shortly after
  the last use. `withTenant` applies the role switch and all settings in one statement. Together
  these cut a console page from 6 to 7 connections and 36 to 58 statements to 1 connection and
  roughly half the statements.
- The hosted web app moved to Vercel as the plain Node build, pinned to Neon's region
  (ADR-0009); the jobs Worker, Queues, the fallback copy of the web app and the landing page stay
  on Cloudflare. After a write, a web app hosted off Cloudflare pokes the jobs Worker's new
  `POST /outbox/drain` (shared secret) through Next's `after()`. Smart Placement was tried and
  reverted; the jobs Worker's minute tick keeps one web instance warm.

### Fixed

- Calendar bulk edits (spec 06 BULK-1): "Set rate…" and "Adjust %" only ever produced the dry-run
  preview, and the preview told the operator to re-run the operation, which produced another
  preview; a price could never be changed from the toolbar. The preview now carries an "Apply to
  N cells" button that runs the previewed operation for real, and Cancel closes it.
- Mapping queue (spec 08 §8.5): the OTA room and rate codes of an unmapped Booking.com booking
  showed as "?" because Booking.com carries them in the room's `meta` (`room_type_code`,
  `rate_plan_code`), seen on the first live booking through the shared test hotel; the queue reads
  both places now.
- Channex request-side audit (`docs/audits/2026-09-17-channex-request-audit.md`): every call of
  the Channex client was checked against the vendored docs by one agent per area and a refuter per
  finding, the open questions were settled by probes on staging, and the confirmed findings were
  fixed with fixtures and tests. Provisioning: rate plan titles are unique per property on Channex
  (a duplicate is refused), so a property with several room types names its plans
  "Standard · Double Room" there and adoption strips the suffix; per-room plans carry the room's
  maximum occupancy; a derived plan is created with every `inherit_*` flag off; the parent comes
  from `/rate_plans/options`, which the list never carries. ARI: a rejection warning is matched to
  the sent entry by its echoed keys (Channex lists rejected entries only, no index: the good entry
  was marked failed and the bad one synced); cells before the property's today are failed locally
  instead of sent; read-back rates are parsed in each plan's currency, not a fixed two decimals;
  per-occupancy rates, which cannot be read back, no longer flag every verify as drift. Bookings:
  taxes, collected (withheld) taxes and services are read per room; the virtual card's balance and
  effective window are kept; `unique_id` is never used as a revision id; a Booking read by id is
  parsed by its own shape and a revision can be read by id; a backlog over one page is read whole
  although acking shrinks the feed. Channels: readiness comes from `POST /channels/{id}/check_readiness`
  (the channel resource has no readiness field, so every channel looked ready); `test_connection`
  reads `success` (a rejected hotel id answered 200 and passed the test); mapping edits reach
  Channex through `PUT /channels/{id}`; removal deactivates and then deletes, freeing the hotel id
  at once instead of 30 days later; `status` is read only on Google Hotel ARI connections, so
  imported Booking.com and Airbnb connections stop being marked not ready. Messaging and reviews:
  attachments are the relative links the docs describe; reviews are read page by page and
  filtered on `updated_at`, `updated_review` webhooks trigger a sync, and a reply Channex refuses
  (`reply_error`) is shown failed instead of sent; a special offer's price is a whole number.
  Webhooks: `disconnect_channel`, `disconnect_listing`, `sync_warning` and `rate_error` land as
  events (the first two as P1 with the connection in error); an oversized delivery is kept as its
  event name and answered 200, since Channex redelivers on 5xx only.
- Silent empty inbox (spec 05 CXMSG-1): Channex refuses the message threads list with 403 while
  the property has no Messages application installed, and the two-minute poll only logged it.
  The poll now records one open `messages_app_missing` event per property, the inbox shows a
  banner naming the property and the remedy (Applications → install Channex Messages), and the
  first successful sync clears it.
- Channel activation on real Channex (spec 07 CH-4): a freshly created channel is inactive by
  design, and the readiness check counted that as "not ready" with no reason, so activation
  bailed out before ever calling activate, stored an empty readiness ("Not ready: unknown" on
  the health board) and the button still said "Active". Readiness is now the provider's gaps
  only; the inactive flag travels on its own and is a regression only after activation. A failed
  activation always shows why, with a fallback message when the provider names nothing.
- ARI push: Channex's "Not found property for this change", answered to a push that lands right
  after provisioning created the objects, no longer burns every cell of the horizon as a
  permanent validation failure; those cells return to pending and the push retries (spec 05
  §5.10). A force resync now re-enters cells that failed validation, and the Airbnb button sends
  a person without a live property back to Channels with an explanation instead of raw JSON.
- Airbnb through Channex, reconciled with Channex's Airbnb guide: a second authorisation
  re-connects the account's existing channel instead of creating another; activation skips
  listing mappings the connection already holds and waits for Airbnb to confirm new ones before
  activating; future reservations load per listing; pausing or removing one property un-maps its
  listings rather than deactivating the account channel shared by the portfolio.
- A rate plan added after a property's setup finished was never created on Channex, and its
  calendar days made Channex refuse every push for the property. Setup now reopens for such
  plans (from the plan form and from "Retry setup"), the sweep also visits live properties whose
  setup was reopened, and a push skips plans the channel manager does not hold yet instead of
  blocking the others.
- ARI push on the hosted worker: cell states are now written in one statement per group
  instead of one per cell (a property's push touches thousands of cells and the worker is far
  from the database), so a push finishes in seconds instead of dying mid-way; cells a dead job
  left in flight re-enter the next push; the per-property lease lasts ten minutes.

- The console proxy no longer redirects the Channex webhook receiver (`/webhooks/*`) to the login
  page; the receiver authenticates by path token and secret.
- The cleaner app keeps not-yet-synced local updates when a day refresh lands, and syncs one queue
  at a time, so a fast accept → on-site sequence can no longer lose the second update.
- The storefront search keeps its organization scope across searches.
- Reservation saved views ("arrivals today" and friends) use the property-local date instead of
  UTC.
- The worker's per-property provider calls (ARI push, reconcile, booking pull, thread and review
  sync) now go out with the property's Channex ids and come back with local ones, as the
  test-hook drain always did; the queue path previously pushed local ids and Channex rejected
  every cell. ARI push jobs also read their ids from the outbox envelope.
- The Channex HTTP transport calls `fetch` on the global, which Cloudflare Workers require.

## [1.0.0] — 2026-09-02

### Added

- M8 hosted service and hardening: the `platform` module (launch plans with marginal tiers,
  peak-of-period metering, EU VAT with reverse charge and OSS, proration, the tenant lifecycle
  state machine, dunning schedule, quotas with the QUOTA-1 exemption, the `BillingProvider`
  port) with property tests; `StripeBillingProvider` over the transport port and
  `FakeBillingProvider`; subscription, usage, invoice, operator, flag, announcement,
  impersonation, support-access, plugin, delivery, export and job-request tables with RLS; jobs
  for metering, period close, dunning, trial expiry, signed plugin deliveries with breaker and
  backoff, exports, tenant purge and operator job requests; the worker schedulers; the `/ops`
  operator console behind the `withOperator` chokepoint with fleet health, tenants, sync
  inspector, dead letters, webhook explorer, flags, announcements, impersonation (approval or
  pre-granted access, 60-minute cap, read-only, PII closed, banner, transcript, break-glass with a
  second operator), jobs, operators and the operator audit; tenant settings for billing (plans,
  card, usage, invoices with explainer, cancel, export, leave), plugins (install with the
  permission grant, secret shown once, deliveries) and support (pre-granted access, approvals,
  diagnostics bundle); the onboarding checklist and state banners in the console shell; the
  suspended-tenant console gate that keeps sync running; extension-point interfaces and signing
  helpers in the Apache-2.0 SDK with two reference plugins; fifteen runbooks; install, operate,
  plugin and API docs; the security workflow (gitleaks, PAN scan, audit, SBOM, CodeQL), the
  drills workflow (backup → restore, upgrade → rollback, compose smoke) and k6 load scenarios;
  `es` and `pt` locales for the guest, owner and onboarding surfaces with English fallback.

### Changed

- Reports, exports and bulk operations check the plan quota in hosted mode; the PAN scan skips
  the negative tests that prove a card number is refused.

## [0.6.0] — 2026-09-02

### Added

- M7 direct booking engine: the direct channel as a `ChannelConnection` (`adapter_code = "direct"`);
  local search honouring every restriction with occupancy pricing (BE-2, BE-4) and a fast-check
  property that no offer violates a restriction or a held night; holds that count against
  availability on every channel and expire by a worker sweep (BE-5); a three-phase, idempotent
  confirm through the `PaymentProvider` port with `StripePaymentProvider` (PaymentIntents over
  REST, unit-tested) and `FakePaymentProvider` for tests and the demo, 3-D Secure round-trips and
  recoverable declines (BE-6); confirmation mail with `.ics` and the portal link (BE-7); guest
  audit entries from hold to cancellation (BE-8); the portfolio storefront with attribute filters
  and a dependency-free map, per-property pages with deep links, the `/widget.js` iframe embed
  with `postMessage` resizing, per-property colour theming, no third-party scripts (BE-9..11);
  promo codes, direct-only rate plans, extras to the folio, consent-gated abandonment mails;
  the guest portal (magic token, pre-check-in, access-code reveal at the configured window,
  house manual, extras, messaging into the direct thread, policy-driven cancellation with refund);
  console pages per property and a portfolio overview with the commission saved; every direct
  booking gets a door code at confirm and a line on the owner statement.

## [0.5.0] — 2026-09-02

### Added

- M6 dashboards and reporting: the KPI dictionary as code with property tests; nightly rollups
  into `fact_room_night`, `fact_booking` and `agg_daily_kpi` with cancellation restatement and
  labelled commission estimates; the live on-the-books snapshot source, pickup and pace (marked
  unavailable until a year of snapshots exists); realtime today deltas; role dashboards for
  portfolio, property, revenue, reservations, housekeeping, guest relations, finance and viewer
  with a league table, outlier flags, action queues, "vs previous period" and budgets; a
  seventeen-report catalogue with CSV and PDF export, basis printed on every file, saved
  schedules by email; hourly alerts with once-per-condition raising, auto-resolution and
  per-type action rates (ALRT-1); the daily statement-to-report reconciliation job; a read-only
  `reporting` schema for BI tools.

## [0.4.0] — 2026-09-02

### Added

- M5 owner management: owner records with documents and expiry flags, sealed payout
  destinations shown masked (PAY-1), portal access as a passwordless `owner` grant on the owner's
  group; versioned agreements for every model and commission basis with deductible, cleaning-fee,
  owner-stay, payout and VAT terms, overlap refusal (AGR-1, AGR-2, INV-12); expense capture with
  receipts, agreement-suggested rebill flag with override reason and approval with optional
  four-eyes (EXP-1, EXP-2); the pure statement engine with per-night attribution, per-version
  segments, labelled commission estimates, visible markup, owner-stay allowances, hold-back and
  minimum payout, property-based tests and byte-identical regeneration (STMT-1..3, OWN-1);
  restatement adjustments after send from the billed-night ledger (STMT-4, OWN-2); the
  draft → approved → sent → paid workflow with review flags, previous-period column, PDF and
  email, auto-send after N days (STMT-5); payouts through the `PayoutProvider` port with a fake
  and a Stripe Connect adapter, step-up and four-eyes (PAY-1..3); the owner portal (dashboard,
  calendar with self-service owner stays through ARI, statements with line drill-down, PDF and
  dispute threads, expenses, maintenance with raise, reviews, documents) scoped hard to the
  owner (PORT-1..3, OWN-3); worker schedulers `statements.sweep`, `statements.autosend`,
  `payouts.poll`.

## [0.3.0] — 2026-09-02

### Added

- M4 unified messaging: thread and message sync from the provider (webhook-triggered pull plus a
  2-minute poll, idempotent by provider message id, CXMSG-2/3), sealed bodies and guest names, a
  portfolio inbox with the spec's views, SLA chips and counts in the nav badge (MSG-1/2), a
  conversation view with booking sidebar, Airbnb inquiry cards, per-message delivery states with
  retry and capability-aware controls (close, Booking.com "no reply needed"); structurally
  separated guest and note composers, the send button naming guest and channel, re-confirmation
  on switching (MSG-3..5) and internal notes that cannot reach a provider at the type, runtime and
  database level (MSG-6); org-scoped templates with locale variants, real-value preview and
  promotional-pattern warnings (AUTO-7); the automation engine over the spec's triggers with
  property-local quiet hours, per-guest limits, guest-reply handover, rule-and-version labels,
  test-send with preview, a per-property kill switch and access-code delivery that waits for the
  window and resends on rotation (AUTO-1..6); reviews with responses and a response-SLA marker;
  a first-response KPI per property, channel and agent; worker consumers for `messages.sync` and
  `automation.run` and schedulers `messages.poll`, `automation.tick`, `reviews.sweep`; FakeProvider
  messaging and reviews with a ledger of everything it accepted.

## [0.2.0] — 2026-09-02

### Added

- M3 reservations and operations: reservation list with shipped and saved views, filters and CSV
  export; detail with human-readable revision timeline, acknowledgement badge, unit assignment and
  auto-assign, check-in/out and no-show, access credentials through the `LockProvider` port (sealed,
  masked, revoked and reissued within the revision's job, INV-14), audited guest PII and step-up
  gated payment instrument reveals; mapping resolution queue; turnover tasks generated and re-planned
  from booking diffs with same-day changeover windows, greedy routing, escalation, crews and
  checklists; the cleaner PWA with an offline queue, photo-required checklists and issue reporting;
  maintenance issues with availability blocks; unit blocks incl. owner stays; folios, charges,
  tourist tax, deposit holds, gapless invoices and credit-note-only corrections, idempotent daily
  close; front desk today board and room rack for hotel-kind properties; staff bookings and direct
  cancellations on the one booking-creation path; card-metadata retention purge (PCI-4).

## [0.1.0] — 2026-09-02

### Added

- M2 inventory, calendar and channels: property wizard with `kind` selection and system-managed
  room type and unit for `single_unit` listings (MODEL-1), templates, clone, CSV import and adoption
  of an existing Channex property; resumable idempotent provisioning (PROV-1..5) with webhook
  registration, provider-id translation and a rolling 730-day horizon job; derived rate plans
  recomputed with their parent (INV-6), room-type capacity changes flowing into availability,
  policies; the portfolio calendar (virtualised rows and columns, keyboard editing, range
  toolbar, `expected_version` conflicts with both values, server-backed undo, per-cell sync
  state over server-sent events); bulk update with mandatory dry run, guard rails and
  inverse-operation undo (BULK-1..4); channel accounts with Airbnb OAuth and bulk listing
  import (CH-5), descriptor-driven connection wizard (CH-1..4, CH-6), mapping with confidence-
  scored suggestions, coverage warnings, validation, diff-before-save and targeted re-push
  (MAP-1..4, MAP-6), health board with plain-language alerts and reversible pause (CH-7, CH-8),
  readiness polling; step-up re-authentication page for `!` permissions; `/api/v1` public
  endpoints with an OpenAPI 3.1 document and the Apache-2.0 `@channex-pms/sdk`; `packages/jobs`
  shared by the worker and the test hooks; `compose.selfhost.yml` with a multi-target Dockerfile.
