# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) for the public API and plugin interfaces.

## [Unreleased]

### Added

- **Your phone rings when you are needed** (spec 09 §9.11, NOTIFY-10 and NOTIFY-11; personas: the
  owner-operator, `guest_relations`, the front desk).
  - Where a place answers by itself, the phone stays silent for an answer that goes out within half an
    hour, and rings for what is left to you, within a minute of the guest writing it. If the answer goes
    out later, because it is two in the morning and yours begin at eight, the notification names the hour.
  - An answer that did not go out, or a message nothing has looked at, reaches you after three minutes.
  - Whoever wants to hear of every message chooses it in the notification settings.
  - "Names and messages on the screen" can be switched off: a notification then says "A guest · Alfama
    Loft: Wrote a message."
- **Ask your assistant why an answer waited, and tell it what to write down** (spec 09 ANS-14, spec 04
  §4.7a; personas: the owner-operator, the `property_manager`, `guest_relations`).
  - "What do guests ask that my guide does not say?" `get_automatic_answers` names it, the most frequent
    first, says why the others waited for you, and how the last 30 days went.
  - "The iron is in the hall cupboard." `write_in_guide` shows how the part of the guide would read, and
    saves it when you agree. The next guest who asks has the answer.
  - "From ten to eight you may answer by yourself, but leave the parking to me." `set_automatic_answers`
    first plays the last 30 days by these rules, with examples, and changes nothing before your yes.
  - `try_automatic_answer` says what a guest would get, `hold_automatic_answer` keeps one back or lets it
    go, and `read_conversation` says whether an answer is on its way or why it is yours. In the SDK:
    `client.answers`, `client.conversations.automaticAnswer` and `client.properties.writeInGuide`.
- **What a place would have answered, before you let it** (spec 09 §9.2c, ANS-10 to ANS-13; personas:
  the `property_manager`, `guest_relations`).
  - A page for the automatic answers. It plays the last 30 days again: how many questions would have had
    their answer without anybody, how long guests waited for those, and the answers themselves, beside
    what you wrote.
  - "Asked, and written nowhere": what guests asked and neither your guide nor your listing says, the
    most frequent first, with a link to where it is written.
  - Try a question of your own, as somebody who asks, who arrives in two weeks or who is there now.
    Nothing is sent.
  - Where a place answers by itself: its last 30 days in numbers, and the last questions one by one, with
    what became of each and what the guest read.
  - You choose at which hours a place may answer by itself, for example only from 22:00 to 08:00, and
    which kinds of questions always wait for you.
- **Ask your assistant who still owes you money** (spec 10 PAY-13, spec 04 §4.7a; personas: the
  owner-operator, `finance`).
  - `list_money_due` says which guests should have paid by now and what happens next: their card is
    charged, they are asked, or it is your turn and why. It also says who has money to come back.
  - `ask_guest_to_pay` writes to one of them: one letter about all that is due, with one page to pay on.
    Nobody is asked twice on one day that way, and where a guest can't be asked it says why.
  - `get_reservation` says what came in, what is still to come and when, and how the damage deposit
    stands. Taking, writing down and giving back money stays with people. In the SDK:
    `client.moneyDue` and `client.reservations.askToPay`.
- **Automatic answers you can see before they go** (spec 09 §9.2b, ANS-1 to ANS-9; personas:
  `guest_relations`, the `property_manager`, the guest).
  - Over the reply box stands when the answer in it goes out by itself, with one press that holds it back.
    Where a person has to answer, it says why: "It is written nowhere: iron." The list of conversations
    names the hour.
  - Under an answer that went out by itself: "That was wrong". From then on people answer in that
    conversation, until somebody allows it again. The same switch is among its tools.
  - "Is there an iron?" is answered with your sentence about the iron, not with the whole page of the
    guide; "Is there a hairdryer?" with what the listing says it has, before anybody has written a guide;
    "Is our booking confirmed?" and "Whom do we call in an emergency?" have answers of their own. Guests
    who cannot read the language of your guide get the Wi-Fi, its password and the door code.
  - A message is read twice, once for what it asks and once for whether something in it was not
    understood. "Is there parking for a caravan?" waits for a person now. How that works out is held
    against more than 950 letters in eight languages.
  - Up to six answers a day for a guest instead of two. An answer that did not help is not given again.
  - Switched on, it begins with what guests write from then on.
  - A card names what your guide says nothing about, and links to the part where it belongs.
    Migration 0074.
- **Transactions you can search, add up and hand to the accountant** (spec 11 §11.5b FIN-9; personas:
  `finance`, the owner-operator).
  - Every payment, refund, expense and owner payout reads like a bank statement: by day, who first, then
    what and where, with a word only where something is still open. Narrow it to a kind, a stretch of
    time, a property or a way of paying, or look for a name, a booking code or the amount on your bank
    statement. What came in and went out is added up for all of it, each currency by itself.
  - The same list as an Excel or CSV file, in and out in columns of their own.
  - A new report, *Money in and out*, brings it by email on the 1st of every month to whoever keeps your
    books, without an account.
- **Guests who booked on Booking.com, Expedia or another channel and pay you are asked like your own**
  (spec 10 PAY-4 and PAY-12, spec 08 DEP-3; personas: the owner-operator, `finance`, the guest who pays
  the host).
  - Your payment plan holds for them from the moment they book: the amounts, the days, the damage
    deposit. They are asked, reminded and thanked in the conversation they have with you on that channel,
    in their language and with a link to pay; on channels that pass on no messages by email.
  - The reservation says where they read it, and a switch decides for one guest. Nothing goes out by
    itself where the channel took the money or does not say who does, or to guests who came along with a
    newly connected channel. Guests of Airbnb can be asked for nothing, by nobody.
  - Payment plans tell you which address to approve at Booking.com, so that it lets your links through,
    and to write the deposit into your listing on every channel. A message that does not get through is
    your turn, with the reason.
    Migration 0072.
- **Opportunities: what would earn more, and the button that does it** (spec 11 §11.8, OPP-1 to OPP-7;
  personas: the owner-operator, the `property_manager`, the `revenue_manager`).
  - A page under Calendar finds, in your own calendar and bookings, free nights nobody can book because
    your minimum stay is longer than the gap, nights that ask for more than guests who book late stay,
    nights somebody closed without noting why, guests who leave while the nights after are free, and
    channels your other places earn on. Each says what it can bring at most. Better prices stay where
    they are: the page says how many wait there, and repeats none of them.
  - One press accepts a shorter stay or opens the nights, on those nights only and on every channel;
    "Do all" does up to 25. It never changes a price. What has changed since you looked is left alone and
    counted. Undo is there for as long as one of the nights is ahead, and keeps what somebody has decided
    about a night since. "Not now" means it.
  - The question to a guest who could stay longer is written in their language. You read it and send it,
    and have half a minute to call it back. Nobody is asked twice.
  - "What you did, and what came of it" counts the nights that sold afterwards, and for how much. Today
    shows the best three beside the week.
  - Three tools for the API and AI assistants: `list_opportunities`, `take_opportunity` and
    `undo_change`, which takes back any change of prices or stay rules by the undo id it returned. The SDK
    has `client.opportunities`. Migration 0073.
- **Whose turn it is with money** (spec 10 §10.4d PAY-8 and PAY-11, spec 11 §11.5b FIN-1 and FIN-8;
  personas: `finance`, the owner-operator, the `front_desk`, the guest who still pays).
  - Every amount a guest still owes says what happens next and on which day: their card is charged, it is
    tried again, they get an email. Or it says "Your turn", and why: asked three times and nothing came,
    no address, you chose not to write to them, they left without paying.
  - The Financials page opens with what waits on you: guests who should have paid by now, money to give
    back, statements, payouts and expenses. What is empty is named in one sentence instead of standing
    there as an empty table. A guest whose payment only you can still bring in is a line on Today.
  - Guests hear three days before that the card they left will be charged, how much and when, with a way
    to pay differently, and once more when the day or the amount changes.
    Migration 0068.
- **A page for whoever cleans, opened by a link** (spec 08 §8.7a, CLN-1 to CLN-6; personas: the
  `cleaner` and the `maintenance_tech`, the owner-operator, the `ops_coordinator`).
  - Crews & checklists → **Add somebody**: a name, a language and a telephone number. The link goes by
    WhatsApp or SMS from your own phone, by email, copied or as a code to scan, with a message that is
    written already. No account and no password. A new link ends the old one at once; the list says who
    has opened theirs.
  - The phone page is complete in English, French, Spanish, Portuguese and Arabic, works without a
    signal, and shows what is coming in the next two months. "I can't do it" gives a clean back at once
    and tells you who cannot and why; one button says yes to all new ones; a clean marked finished by
    mistake can be opened again.
  - **Somebody cleans there regularly**: say it once for all places, or for one, and new cleans are
    theirs without anybody giving them out.
  - One message in the evening has everything for tomorrow, in order. From "By cleaner" you can send
    somebody the same list in a chat.
  - Their cleans in the calendar of their own phone, which follows changes by itself.
  - What a link opens is the work of its person in your organization and nothing else (spec 02 RBAC-13).
  - `pnpm sample` prints such a link to try on a telephone.
- **Photos of a clean, and a page for each one** (spec 08 OPS-8 and OPS-20; personas: the
  `ops_coordinator`, the `cleaner`, the `maintenance_tech`).
  - Photos a phone takes are kept and shown now: of the steps that ask for one, of the home as it was
    left, and of what is broken, also when they were taken without a signal. Kept for 90 days, those of
    a problem until a month after the repair.
  - Every clean has a page: who does it and what they answered, the list as it is being ticked, the
    photos, what was found broken, when each thing was said. "Ask" writes the question for a chat, in
    their language.
  - Two tools for the API and AI assistants: `get_clean` ("is the loft ready?") and
    `set_regular_cleaner`. The SDK has `client.cleans.get` and `client.cleans.setRegular`. A clean added
    without a cleaner goes to whoever cleans there regularly. Migration 0071.
- **Money back goes from the right payment, and what does not arrive is seen to** (spec 08 §8.9 BILL-4
  and BILL-5, spec 10 PAY-9, spec 11 FIN-7; personas: `finance`, the `front_desk`, the owner-operator,
  the guest who has money to come).
  - Say an amount once: it goes back from the payments it came with, cards first, then what you hand
    over yourself. The form says how much goes which way and what the bill comes to afterwards.
  - When a card processor or a bank refuses, you hear so with the reason in words (not enough money in
    your account there, a closed card, a dispute), in the bell and as an alert. "Try again now" or "I
    have given it back myself" settles it. What can pass is asked for again by itself, once a day for a
    week. With Stripe that includes refunds a bank sends back weeks later.
  - Nobody gets their money twice: while no answer comes the same request is repeated, and after most of
    a day only a person goes on, who has looked in the processor's own office whether it went.
  - **Money to give back** on the Financials page lists what guests have to come from you: refunds that
    did not arrive, deposits you took in cash whose day has come, and what was paid too much.
    Migration 0067.
- **Everybody who books has a page, and can be forgotten** (spec 08 §8.12, GST-1 to GST-7; personas: the
  `property_manager`, the `reservations_agent`, `guest_relations`, and the `org_owner` who answers for the
  data).
  - Somebody who came through Booking.com and books again through Expedia, or directly, is recognised by
    their address or number when the name does not say otherwise, and all their stays, wishes, reviews,
    conversations and your notes stand together. Where only the name is the same, the list shows the two
    side by side and asks; every answer can be undone. An address or a number that a channel lends for one
    stay is marked, and never offered for the next booking.
  - **Do not host again**, with the reason, for the whole team. A booking of theirs on any channel raises an
    alert and a notice at once, your own booking page does not take them, a colleague who books for them is
    stopped once and told why, and the page says how to keep them away on Airbnb and Booking.com, which sell
    a night without asking you. The same name alone turns nobody away.
  - A copy of everything on file about a guest who asks for it, in their language, on paper, as a PDF or as
    a file.
  - **Erase their data**, for an owner or an admin of the organization. One page says before what goes, what
    stays and why, and who else has it. The money, the dates and the statements of owners stay as they are,
    without a name, and a channel that repeats itself does not bring the name back.
  - Guests are forgotten by themselves some time after their last stay: 13, 25, 37, 61 or 121 months, or
    never, in Settings › Organization › Guest data, where each choice says how many guests it would forget
    tonight. New accounts start with 25 months.
  - Notes about a guest, not only about one stay: they stand on every reservation of theirs, above their
    conversation and in ⌘K, which finds guests now and opens their page or books for them again.
  - Five tools for the API and AI assistants: `find_guests`, `get_guest`, `get_guest_contact`,
    `add_guest_note` and `set_do_not_host_again`. `get_reservation` says who the guest is here, and
    `create_reservation` takes a `guestId`. The SDK has `client.guests`.
  *After upgrading:* an account from before keeps everybody until somebody chooses in the settings. The night
  job sorts the guests of before, 50,000 a night. Migration 0069.
- **Damage deposits that come and go by themselves** (spec 08 §8.9b, DEP-1 to DEP-8; personas: the
  owner-operator, the guest, and whoever looks at the place after them).
  - A payment plan can ask for a deposit: how much, from how many days before arrival, and how many days
    after departure it goes back. Whether the card is only blocked or charged and given back is decided
    from how long a bank keeps a block, and the editor says up to how many nights it stays a block.
  - Guests read it beside the price before they book. Who let their card be kept has nothing to do: it
    is blocked just before they arrive. Everybody else gets a link, on the first day and the day before
    they arrive, and finds it on their page.
  - It goes back by itself in the evening of its day. To keep some of it takes an amount and a reason,
    which the guest reads; the damage goes on the bill, and what the deposit does not cover is never
    taken from a card without somebody deciding so.
  - On a reservation: ask this one guest, change it, "Not needed", write down cash that was handed over,
    take it from the card, or wait with it because nobody knows yet what the damage costs.
  - It is the guest's money the whole time: in no price, no balance and no figure of revenue. Airbnb
    guests are never asked for one. Payments that were written down as held move here. Migration 0065.
- **What a guest asked for reaches the people who prepare for them** (spec 05 BK-12, spec 08 OPS-19;
  personas: the `reservations_agent`, the `ops_coordinator`, the `cleaner`, `guest_relations`, the
  owner-operator).
  - When they come, what they ask for, the meals, the promotion they booked with, what cancelling
    costs them on the channel, their address and their company stand on the reservation, as the channel
    sent them or the guest wrote them. The hour and the wishes stand on Today, on the check-in board, in
    the calendar, beside the conversation and in the arrivals report too, and arrivals are in the order
    they come.
  - Anybody who answers the telephone can note the hour. Written in a message ("we will be there around
    18:30"), it is noted with the reply, or with an automatic answer. "Half past midnight" is late that
    night, not early that morning.
  - **Tell the cleaners** passes a wish on, as it is or in other words. It stands on the clean before the
    guests come and on the one after they leave, on the board and on the cleaner's phone, where a clean
    also says when the next guests are expected.
  - Notes of a reservation say who wrote them and when, and one that is removed comes back with Undo.
  - Two tools for the API and AI assistants: `set_arrival_time` and `tell_cleaners`. `get_reservation`
    and `list_cleans` say when the guests come and what they asked for or the cleaner was told, and
    `create_reservation` takes both. The SDK has `client.reservations.expectAt` and
    `client.reservations.tellCleaners`.
  - What guests say about themselves is encrypted, and a card number typed among it is masked.
    Migration 0066.

- **A night says who changed its price, and one press puts the old one back** (spec 06 CAL-8; personas:
  the `revenue_manager`, the owner-operator who wonders why a price moved). "What changed" stands in the
  panel of a night, behind the key H, in the right-click menu and at the end of the sheet on a phone.
  - Every change of the price, of a stay rule and of open or blocked, for thirteen months: what it was and
    what it became, who or what did it (a person, an API key, smart pricing, an import, the rate it
    follows), when, and how many other nights went with it.
  - Put it back for that night, or for the whole change: nights that somebody has decided about since stay
    as they are, and you are told how many. It reaches every channel like any other change, and ⌘Z undoes
    it.
  - Whatever writes a price writes this down, so nothing is missing from the list. What the undo records
    knew from before is in it too.
  - For the API and AI assistants: `explain_price` lists the changes, and the new tool `put_prices_back`
    takes one back, or says first what that would do. Migration 0064.

- **Sites that only share a calendar close nights too** (spec 06 §6.7a, LINK-1 to LINK-10; personas: the
  owner-operator who also sells on a site Channex does not cover, or keeps a family calendar in Google,
  and the `reservations_agent`). Channels › Linked calendars: paste the address of a site's calendar and
  see what it would do here before anything is saved, then give the site yours.
  - A guest over there closes the nights here on every channel within minutes, also for every listing of
    the same rooms, and opens them again when they cancel. Trouble on that site opens nothing: when its
    calendar cannot be read or is suddenly empty, the nights stay closed and the team is told.
  - A guest over there who wants the nights of a guest here is a double booking like any other: first on
    Today and on the phone, with the place the guest here can move to. Two entries for one guest are
    settled with "Same guest as Ana".
  - Such guests are on the calendar ("Guest from Vrbo") and can be typed in from there with a name and a
    price; the nights then count once. Cleans are planned after them, and smart pricing and the reports
    know that the nights are sold.
  - The page of a link says what each range of nights means here, when each side last read the other, and
    where to paste the address, in the words of Airbnb, Booking.com and Vrbo.
  - Two tools for the API and AI assistants: `list_calendar_links` and `add_calendar_link`, which says
    what it would do unless told to do it. Migration 0060.

- **Reports that say how they count** (spec 11 §11.2b and §11.3; personas: the `portfolio_manager`, the
  `revenue_manager`, `finance`, the `reservations_agent`).
  - Twenty-four reports, each with a page and an address of its own: any period, any property, totals
    per currency, sorting, and one paragraph that says what is counted and what is left out. New are
    Month by month beside last year and the budget, Room types compared, City tax to declare, Payments
    by method, Cancellations and Guests by country.
  - They come as a real Excel file, as CSV or on paper, in English, French or Arabic, and bring
    themselves by email every morning, every Monday or on the 1st. You are told beforehand what the
    first letter holds and when it leaves. A letter has the table in it and the file with it, and can do
    no more than the person who set it up.
  - The front page says how it is going against the days before, what is booked for the next three
    months against the same day last year, and which properties are behind. The comparison with last
    year no longer has to be collected for a year first: where no night was counted it is worked out
    from the days reservations were made and cancelled (spec 11 §11.5).
  - Budgets for the twelve months of a year stand on one page, beside what each month earned the year
    before.
  - Two tools for the API and AI assistants, `list_reports` and `run_report`, give the rows, the totals
    and the unit of every column. The SDK has `client.reports`.
  *After upgrading:* reports that go out by mail already go on, in the language of the organization.
  Migration 0062.

- **Nothing sold twice** (spec 06 §6.2a and §6.2b, spec 08 §8.4b; personas: the `property_manager`, the
  `reservations_agent`, the owner-operator).
  - Say that the villa and its two flats, or the guesthouse and its rooms, are the same rooms
    (Properties › Combined listings): one sale closes everything it uses on every channel, both ways,
    in one property or across listings. While you tick the parts, the page shows every night that would
    close and every guest who would then be booked twice, before anything is saved.
  - When two channels sell the same night, it stands first on Today and on the phone of whoever may
    change bookings there, the moment the second booking arrives: who is involved, who booked first,
    whom to move so that it is solved, and which free place suits them best.
  - "Move" lists every place that is free on those nights, the best match first, and says what will
    change. Dates, price, bill and conversation stay with the guest; cleaning and the way in follow;
    the message to the guest is written in their language, and "Move back" undoes it. It works in the
    middle of a stay too, and the channel's next change is applied where the guest is now.
  - On the calendar, drag a stay onto another listing, see the nights that were sold under another
    name and for whom, and two guests who want the same night one above the other.
  - Five tools for the API and AI assistants: `list_double_bookings`, `find_other_places`,
    `move_reservation`, `combine_listings` (which shows what it would do unless told otherwise) and
    `start_conversation`. `get_reservation` says where a stay was moved from, `get_today` how many
    rooms are booked twice, and the SDK has a method for each. Giving a guest another room of the same
    type is `assign_room` (`reservations.assignRoom` in the SDK).
  Migration 0053.

- **What cancelling costs is yours to say, and a guest keeps what they accepted** (spec 10 BE-14 and
  BE-18; personas: the owner-operator, the guest). In the settings of a place's booking site: free
  until so many days before arrival and then a share of the stay, the first night, or everything. The
  page of the place and the checkout say it with the date. The terms are written down with the booking,
  so a guest who cancels, or never comes, pays what they agreed to, whatever the place asks since. On
  their page they see the fee and what goes back before they press, and are asked again when either
  has changed since the page was opened. Migration 0056.

- **An account can be closed, and kept after all** (spec 12 §12.3; persona: the `org_owner`). Settings ›
  Billing says beforehand what follows from closing it and on which day everything is deleted. In the
  30 days before that, a night sold on one channel still closes on the others, bookings still come in,
  and guests who booked keep their page and their door code; prices stay as they are on the channels,
  the booking site takes no new bookings, and nothing is charged. Every owner of the account gets a
  letter. "Keep the account" gives everything back as it was. At the end the hosted service takes the
  account's channels and properties down at Channex as well, so that nothing goes on taking bookings
  that nobody reads.

- **One payment plan for each listing and channel** (spec 10 §10.4c, PAY-1 to PAY-5; personas: the
  owner-operator, `finance`, the guest). Financials › Payment plans says what guests pay and when: up
  to six payments (a share, an amount, the rest) when they book, before they arrive, on the day or
  after it, for the listings and channels you choose. An example stay beside it shows the days, the
  amounts and the sentences the guest will read, from the very code that asks for the money.
  - It works without a card processor. You write how guests pay you, and they read it at the checkout,
    on the confirmation, on their own page and in the letter on the day a payment falls due.
  - "Write to guests by itself" can be switched off, and one press on the reservation still asks.
  - The reservation, the settings of the booking site and the activity log say a plan in words.
  *After upgrading:* payment rules with the same reach, and the guarantee of a listing they stood
  behind, are one plan now, and who has booked keeps what was agreed. The old addresses redirect.
  Migration 0059.

- **How guests get in** (spec 08 §8.4a, OPS-15 to OPS-18; personas: the `property_manager`, the guest,
  the `cleaner`, the `ops_coordinator`). Properties → Getting in says for every place, on one page, how
  guests come through the door: the same code for everybody, a new code for each guest, or somebody
  who lets them in. With it go your words about it in every language your guests read, a code of its
  own for a room behind the front door, and a note only your own people see.
  - Nobody is told a code before the door knows it: not on their page, not by the automatic message,
    not in the inbox. What still has to go on a door is a list, the next guest first, on that page and
    on Today, and so are old codes that still open one. It works with any lock, because it is you, or
    whoever cleans, who puts the code there.
  - Where a keypad or a key box knows one code at a time, the clean before the guest shows the next one
    on the cleaner's phone, without a signal too, and is not done without it.
  - Codes follow the stay: a cancellation or a no-show ends them, another room has another one, new
    dates change the hours, and the guest is told again. One guest can have a code of their own.
  - Cleaners and technicians see how they get into the places of their own open work.
  - "How do we get into the flat?" is understood in eight languages and answered with the code and your
    words once it is time. Somebody who stands outside is yours first, with the code one press away.
  *After upgrading:* codes are no longer made up (see Fixed), so Today asks how guests get into each
  place somebody comes to within two days. Migration 0051.

- **See it with a company in it** (spec 12 §12.3b, SMP-1 to SMP-6; personas: whoever tries the
  product, and contributors): after `pnpm install`, `pnpm sample` starts the product with ten places in
  Portugal and prints who can sign in. It needs no Docker, no database and no keys
  ([install.md](docs/install.md#try-it-with-a-sample-portfolio)).
  - A year of business and what is booked for the next months: 1,500 stays, some of guests who come
    again, two hundred conversations with what was answered by itself, a hundred reviews, guests' money in
    every state, owners with their statements, expenses, budgets, smart prices and an activity log.
  - The day is as far as the clock is: who has left, how far each cleaner is, who has arrived.
  - Oversights included, so that you see what the product finds.

- **Automatic messages, read as one stay** (spec 09 §9.5 AUTO-1 to AUTO-12; personas: the
  `property_manager` who writes them, the guest who reads them). The page shows the messages from the
  booking to the goodbye on the left, and on the right the same stay as one of your own guests reads
  it: real values, in their language, with when each goes out, that it went, or why it will not.
  - Fourteen messages are ready-made in eight languages. Six see every guest through; they are added
    switched off and the words are yours to change.
  - What a guest needs (the way, the code, the departure) is never dropped by a limit and never waits
    behind a question. Friendly messages come once a day and four times a stay at most, wait while a
    question is open, and are not sent to somebody who had a problem.
  - A message that lacks something waits and says what and for whom, with a link to where it is filled
    in, and goes out by itself once it is there. New dates get new directions, a new code is told.
  - A trial run says what a message would have done for the guests of the last 30 days. A test goes to
    your own mailbox. Switching a message on asks by name about guests who are past the moment.
  - New moments: the place is ready early, some days into the stay, the evening before leaving, and an
    offer of the night before or after only when it is free.
  *After upgrading:* existing rules keep their words, moments, channels and places, and become
  messages of this page. The words are copied from their template, which stays as a saved reply.
  Migrations 0049 and 0050.

- **Direct bookings charge the whole price** (spec 10 §10.2b, §10.4b, BE-12 to BE-14, PAY-6 to PAY-9;
  personas: the guest and the owner-operator, spec 02). Fees (cleaning, linen, pets, extra guests and
  your own), stay discounts (a week, a month, early, late; the largest one counts) and taxes are
  worked out once and are the same on the booking site, by phone, in the inbox and on the bill. The
  site shows the total from the first card on.
  - Payments follow the booking: a longer stay, an extra, cash at the desk or a refund changes what is
    asked next. Every amount has a page of its own to pay on, mailed when it falls due or copied by
    you, and a card can be kept at the processor for the rest.
  - "Fees & discounts" is one page for all places, with a worked example, "Use for other places" and
    undo, and can keep the listing on Airbnb the same. An imported listing brings its fees along.
    Weekly and other discounts moved there from "Prices & rules", VAT and city tax from the booking
    site's settings.
  - The staff form prices a stay as the website does and lets you leave a charge off, agree a total
    (everything the guest pays) and say when it is paid.
  - Dates of a stay sold here change with everything the guest pays side by side: keep the old total,
    take the new one or agree another, see what is due when, and mail the guest. All undoable (RES-8).
  - API and assistants: `quote_stay`, `get_fees`, `set_fees`; `create_reservation` and
    `cancel_reservation` say what the guest pays and gets back; `change_reservation_dates` answers
    every part of the price before and after, takes `totalMinor` as everything the guest pays and
    `sendConfirmation`.
  Migrations 0040 and 0042.

- **A booking's money on one card** (spec 08 §8.9 BILL-1 to BILL-3, persona `front_desk`): what the
  stay costs and why, what was paid, what is still to come, and what can be done about it, with the
  password asked over the page only when money moves.

- **No-shows by your policy, and Booking.com told** (spec 08 RES-10, RES-12): a guest who never came
  owes what the policy says, their nights go back on sale at once, and Booking.com can be told of the
  no-show or of a card that does not work. Its answer is kept. Migration 0041.

- **Channel markups reach the channel** (spec 06 §6.6 MARKUP-1..5, spec 07 §7.4b CH-10; personas:
  the owner-operator and the revenue manager, spec 02). What Airbnb, Booking.com, Vrbo and Expedia
  add to the calendar's price is set on "Fees & discounts", per place or for many at once, and sent
  as a rule on the channel's own mapping. The page says what a guest pays there and what is left of
  it, offers the exact figure that covers what the channel keeps (read from the commissions on your
  own bookings), and shows whether the channel has it, is getting it or refused it and why. The
  calendar's night card and the booking site's comparison count only what a channel confirmed.
  *After upgrading:* a markup saved before was only ever drawn on the calendar. It is not sent by
  itself; "Fees & discounts" lists the places it waits for. Markups are exact now, without
  rounding. API and assistants: `get_fees` answers what each channel adds, keeps and needs, and
  `set_fees` takes `channelMarkups`. Migration 0043.

- **Emails worth getting** (spec 09 §9.5a MSG-19 to MSG-24; personas: the `property_manager` whose
  name they carry, the guest, the owner). Booking, changed dates, cancellation, payment received, due
  or refused, and a message from the host arrive as designed letters in the guest's language (en, fr,
  es, pt, it, de, nl, ar) with the host's name, colour, phone and a photo of the place. Owners'
  statements, invitations, sign-in links, reports and billing notices come in the account's language.
  - Settings → Guest emails shows every letter as it will arrive, follows what you type, and sends
    you a copy.
  - `MAIL_TRANSPORT=smtp` sends through your own mail server (`SMTP_URL`).
  - The calendar file follows the booking: new dates move the guest's entry, a cancellation removes it.
  - Cancelling a stay sold here can tell the guest, with what comes back to them. API:
    `sendConfirmation` on `cancel_reservation`.

- **The booking site is the host's own** (spec 10 §10.3 BE-15, BE-16, §10.6; persona: the guest).
  Your colour on every button, link and letter, always readable; all photos to swipe through;
  amenities in the guest's language; filters that work before dates are chosen, and by town; the price
  and the way to book always in reach on a phone; the promo code asked for only by those who have one.
  - Taken dates are not a dead end: the nearest free stays, each with its whole price, one press away.
  - Directions on the guest page lead to the exact spot (paste a Google Maps link or two numbers), and
    a button calls the host.

- **Booking rules** (spec 06 §6.4, RULE-1 to RULE-8, CAL-15; personas: the owner-operator and the
  `property_manager`, spec 02). Calendar → Booking rules says, for every place on one page, how late
  guests can book (and until what hour), how far ahead, how many nights stay free between two stays
  and which rooms are for direct guests only. All channels and the booking site follow at once; you
  can still book any free night yourself.
  - Every choice shows the next six weeks of that calendar as guests will find them, and what the
    nights kept for preparation are worth, before you save. "Use for other places" and Undo.
  - The calendar's room count is what guests can book, and a night kept from them says why. So do the
    booking site ("These dates open for booking on 3 Feb 2027"), the inbox and the reservation form.
  - API and assistants: `get_booking_rules`, `set_booking_rules` (says what would change first);
    `get_calendar` answers what guests can book in `available`, and `heldBack` with the reason.
  Migration 0044.

- **Everybody sees what their work needs, and nothing else** (spec 02 §2.2, RBAC-10, RBAC-11;
  personas: every role of spec 02). Signing in opens the page your work is on: Today, your own places
  for an owner, your day on the phone for cleaners and technicians. The menu, the search, the
  shortcuts and the phone's bar offer only what opens for you.
  - Settings → Team & roles says in words what each role can do, changes a role in place, sends an
    invitation again or takes it back, and chooses its language. When somebody leaves, their open
    cleans, repairs and conversations go back to nobody instead of staying with a person who cannot
    sign in.
  - An invitation says who invites, to which team and as what. Cleaners and technicians need no
    password: they sign in with a link. Whoever has an account joins with it.
  - One login for several companies: a button for each in the account menu and the owner portal.

- **Repairs, from the report to the owner's statement** (spec 08 §8.8, OPS-10, spec 17 §17.3;
  personas `ops_coordinator`, `maintenance_tech` and `owner`). One page for what is to be repaired and
  what was: who repairs it (chosen on the line, with undo), who is in the room and until when, what it
  cost and whether the owner pays, as their agreement says. The cost becomes an expense that waits
  for an approval and then stands on the statement. A room kept free for a repair goes back on sale
  when it is done, or says that it is still off sale.

- **One phone page for cleaners and technicians** (spec 08 §8.7, OPS-6; personas `cleaner` and
  `maintenance_tech`). Their cleans in the best order and the repairs given to them, with when the
  guests leave and when the next ones really come. Everything works without a signal and goes out
  when it is back, also after signing in again.

- **Notifications that reach somebody** (spec 09 §9.11, NOTIFY-1 to NOTIFY-9; personas: everybody on
  the team, spec 02). A booking, a guest's question, a refused card, a channel that stopped, a
  changeover nobody has: whoever can act on it hears of it on the page they are on, else on their
  phone or computer, and by mail when nobody looked for ten minutes. One press opens the
  conversation, the booking or the day it is about.
  - What you saw on the screen never rings your phone, three messages of one guest are one notice,
    and what a colleague took care of is marked as done.
  - Settings → Notifications: each topic on your devices, by mail or not at all, and quiet hours that
    only let through what cannot wait for the morning.
  - Cleaners and technicians hear of a clean or a repair that was given to them, moved or taken back.
  - The console and the phone page can be put on a Home Screen. On your own server there is nothing
    to configure beyond HTTPS ([install.md](docs/install.md#notifications)).
  Migration 0045.

- **Cleans the way you do them** (spec 08 §8.6, OPS-11 to OPS-14; personas `ops_coordinator` and
  `cleaner`). "+ Add a clean" puts a clean, a deep clean, an inspection or fresh linen on any day: it
  says who is in the room, proposes the hours, and the note reaches the cleaner's phone. "No clean
  needed" takes one off. Whatever you decided, the planner leaves alone.
  - "Crews & checklists" is one page: everybody who cleans, the towns of each crew, how long a clean
    takes and how often a long stay gets one (for all places, and only where it differs for one), and
    a checklist for each kind of clean with a ready-made one to start from, plus what only one place
    needs. All of it saves itself, with undo.
  - API and assistants: `list_cleans` (with who suits each clean, and why), `assign_clean`,
    `add_clean`, `skip_clean`, `list_repairs`, `open_repair`, `update_repair`.
  Migration 0046. *After upgrading:* where several checklists existed for one kind of clean, the
  oldest one, which was the one in use, is kept.

- **Airbnb guests who ask first** (spec 09 §9.12, MSG-25 to MSG-28; personas: the owner-operator and
  the `reservations_agent`). Airbnb waits 24 hours for an answer. An inquiry, a request to book or a
  change of dates now stands on top of Today, above the messages of its conversation and on a page
  of its own, with what it is worth beside your own price, whether the nights are free and who has
  them if not, and the time left. Accepting free nights is one press; when they are taken the page
  asks first and "Decline" stands out.
  - What is on record is what Airbnb answered. An answer it would not take brings the request back
    and says why.
  - API and assistants: `list_booking_requests`, `answer_booking_request` (answers the guest only
    with `confirm`).

- **How fast guests are answered** (spec 09 §9.10; persona `guest_relations`). Inbox → Reply times
  shows the median, the share answered within an hour and within a day beside what Airbnb asks of
  Superhosts, and who still waits, by place, person and channel, over 7, 30 or 90 days.

- **An activity log to read** (spec 02 §2.8; personas `org_owner` and `org_admin`). Settings →
  Activity log says who did what in sentences, with names, days and a link to the booking or place,
  and can be narrowed to a person or an area. One press checks that no entry was altered.

- **Blocks and rooms on one page** (spec 08 §8.8; persona `ops_coordinator`). Nights kept free of
  guests by first and last night, put back on sale with undo, and the state of every room. A room
  out of order says how many coming stays are still in it.

- **Amenities from a list** (spec 03; persona `property_manager`): tick what a place has, grouped by
  where it is, and add what is special about it in your own words.

- **The console on a phone.** Tables turn into cards with the name, the amount and the state first,
  and the settings, plans, plugin and channel pages say things in words instead of codes, in
  English, French and Arabic.

### Changed

- **Prices from a file** (spec 06 §6.5b, RI-1 to RI-6; personas: the `revenue_manager`, the
  owner-operator).
  - Choose the file or paste it. Before anything is written you see which columns were read, which lines
    were not and why, and what every night costs now and next. Prices outside your limits and nights you
    priced yourself are named and left alone, unless you say otherwise.
  - Files from a spreadsheet are read the way it wrote them: commas, semicolons or tabs between the
    columns, 210,50 or 210.50, column names in eight languages, and days written 26/10/2026 as soon as the
    file itself shows which number is the day.
  - The rate plans of a guesthouse are told apart by their rooms, a match is remembered, and what was
    written can be undone there.
  - The settings show only what the chosen source needs, and say so when this installation has no
    connection for an engine.
- A list of properties as a file is read by the same reader, takes what a row leaves empty from the chosen
  template, and names a row it cannot read by its line and its column (persona: the owner-operator;
  spec 03 §3.2).
- An amount is read the same in every field: with a decimal comma or a point, thousands set apart, the
  currency's sign or name, and Arabic digits. "1.234" is one thousand two hundred and thirty-four euros,
  and one dinar and 234 millimes (personas: everybody who types an amount; spec 14 §14.8).
- Guests of Vrbo, Agoda and every other channel that passes on no messages are written to by email:
  automatic messages, your answers from the inbox and everything about money. Without an address the
  message waits for one (personas: `guest_relations`, the guest; spec 09 §9.5a and §9.10).
- A refused card is tried six times in about two weeks, on days further and further apart, and not again
  when the bank's reason says that it will never work. Guests are asked to pay three times instead of
  twice: on the day, three days later and four days after that (personas: `finance`, the guest;
  spec 10 PAY-8, §10.4d).
- Cards are charged, and damage deposits blocked, between nine and eight in the evening where the stay
  is, like the emails about them (persona: the guest; spec 10 §10.4d, 08 DEP-3).
- The guest list is about people instead of bookings: who came back, who books direct now, who wants news,
  whom you do not want back; by the latest booking, the most stays or the most nights, and with a search
  that finds part of an address or a number for whoever may read them. Its export needs `export:execute`
  like every other list, and holds how to reach the guests for whoever may read that (spec 08 GST-4;
  personas: the `property_manager`, the `reservations_agent`, the `revenue_manager`).
- Where no name is on file, pages say "Guest without a name", and the API and the SDK give an empty name
  instead of a word that looks like one.
- The first steps ask to "Add whoever cleans for you" instead of a cleaning crew: one person who cleans
  needs none (persona: the owner-operator; spec 12 §12.3).
- On the day of a clean nobody has to say yes before they say that they are there (persona: the
  `cleaner`; spec 08 §8.7).
- The coordinators hear at once when somebody cannot do a clean, and whoever said so is not suggested
  for it again (persona: the `ops_coordinator`; spec 08 CLN-5).
- **A number in a report is the number everywhere** (spec 11 §11.1, spec 17; personas: the
  `portfolio_manager`, `finance`, the property owner). The pages, the files, the letters and the owner
  statements count the same way:
  - rooms one by one. Of a booking for two rooms whose guests came to one, that room counts, in the
    figures and on the owner's statement, and the other does not;
  - VAT, city tax and deposits are no revenue; what a guest who never came still owes is;
  - amounts in two currencies are never one sum;
  - a month that a property joined in, or that has only begun, is not compared with a whole one.
- Reports by mail leave at six in the morning where the property is, for all properties where most of
  them are; the worker looks every hour. Arrivals, departures and guests in the house hold what is to
  come. One whose author left, or may no longer read it, waits on the Reports page for somebody who may
  start it again (spec 11 REP-6).
- `GET /api/v1/ari/history` is gone. It put a history together from the undo records and missed what an
  import or a followed rate had changed; `GET /api/v1/pricing/explain` has the whole one (spec 06 CAL-8).
- **Alerts say what is really unusual** (spec 11 ALRT-3, ALRT-4; persona: the `portfolio_manager`).
  - "The next 7 nights" are seven, and only nights that a guest could still book count: not the owner's
    own stay, not a repair, not the floors of a villa that was sold as a whole. A place with one room is
    told when most of its week is free, and which nights are.
  - A channel is called quiet after five times its usual wait between two bookings, and after two weeks
    at the earliest. The alert says how often it used to bring one.
  - One cancelled stay, one bad review and prices that are on their way to the channels raise none.
- The password typed to sign in counts for five minutes, and is asked for again only where something
  cannot be taken back: money that moves, a secret that is shown, an account that is closed. Finance
  opens the list of payouts without it. Wrong ones count toward the lock of the account wherever they
  are typed (spec 02 §2.6; personas: `finance`, the `org_owner`).

- A reservation's total is everything the stay costs the guest, fees, extras and taxes inside, whoever
  collects it: in the list and its export, on the calendar's card, beside a conversation, on Today and
  in the API (`totalMinor` of `list_reservations` and `get_reservation`, which also has `balanceMinor`
  now). It was the nights alone, beside a "to collect" that had the cleaning fee and the city tax in it.

- `ops_coordinator` may see door codes and put them on doors, and `guest_relations` may see them
  (spec 02 §2.4). Settings → Integrations calls "Smart locks" what they are here: door codes, for any
  lock, with none steered directly yet.

- "Past target" in the inbox, the number beside it in the menu and the alert that goes with it count
  guests who have waited longer than the target. They counted everybody who waits.

- The guest's page and the guide speak the language the guest's own device asks for, also one the
  product itself does not speak when you have written in it. Letters stay in the language of the
  booking.

- Counting days costs next to nothing now. A `LocalDate` is a whole number of days instead of a
  Temporal date; the number of nights between two days took thirty microseconds and is asked for all
  over the calendar, prices and rules. Its answers are the same, and tests hold them against Temporal's.

- "Prices & rules" is called "Base prices": the rules have a page of their own. Its "availability
  window" showed how far the calendar goes; it now shows which nights guests can book.

- The reservation list, its export and `list_reservations` start with who is here and who comes next.
  They started with the stays furthest away. "Balance due" means owed today: a guest owes the whole
  stay from the day they arrive, or a fee after a cancellation.

- Where a channel does not report its commission, the estimate is what channels keep now: Airbnb
  15.5 % (was 3 %), Vrbo 12 % and 5 % for a stay booked before 29 October 2026 (it was counted as
  Expedia at 18 %). Nothing is taken off for a channel whose rate is unknown. *After upgrading:* the
  next nightly run restates the last 45 days; days before that keep the old estimate.

- A report as a file or by mail needs `export:execute` as well as the report's own permission, and names
  guests only to whoever may see their names (spec 11 REP-4). The last day chosen for a report is part
  of it.

- Settings → "Audit log" is called "Activity log".

- In the inbox, "Automation" is called "Automatic messages" and "Templates" "Saved replies". An
  automatic message holds its own words now; changing a saved reply no longer changes it. The daily
  limit and the limit per stay count friendly messages only.

- Values in message templates read like a person wrote them: "Monday, 12 October 2026" instead of
  `2026-10-12`, amounts with their currency, the door code's hours on the clock of the place.
  `{{booking.total}}` is the whole price; it used to be the nights of a direct booking. An
  automation never sends a message with a value missing (MSG-19).

- The booking site's map (dots on an empty box) is gone; a row of towns replaces it. Latitude and
  longitude became one field, "Exact spot". Links with `?attributes=` still work.

- A total typed by staff, and `totalMinor` in the API, mean everything the guest pays: nights, fees
  and taxes. It used to mean the nights alone.

- Recording a payment that came another way needs `folio:update` and no password; it needed
  `payment:capture`. Taking, holding and refunding card money ask for the password in place.

- A guest who has checked in cannot be cancelled any more (409 `already_arrived`): shorten the stay
  or check them out. A reduction given on nights that are then cancelled ends with them.

- *After upgrading:* the next statement of an owner whose period was already sent carries corrections,
  because statements had left out cleaning fees and the taxes channels withheld. Look at it before you
  send it. Owner payouts approved before were never carried out (see Fixed) and are not sent by
  themselves now: they show as failed, "never sent", and can be ordered again. Those paid by hand
  show as paid.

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

### Security

- **Who a guest is stands encrypted, in one place, and is forgotten on time** (spec 13 PRIV-1, PCI-3 and
  §13.4; personas: the guest, the `platform_operator`).
  - What a channel sends about a booking is kept encrypted and without the card, for a dispute. The
    history of a booking holds rooms, nights and money, and names nobody. The name on a booking request
    is encrypted, the activity log says that somebody searched for a returning guest and not for whom,
    and whose card it is is not stored at all.
  - Every night, notices from the channel manager go that are older than 90 days, events that went out
    more than 30 days ago, and what somebody typed who began to book and did not finish.
  - What was stored before is converted by the same night job, up to 50,000 rows a night. Migration 0063.

- An account's export holds everything the host made or received: 69 lists instead of 16, payments,
  reviews, owners, guides and tasks among them. It is stored encrypted and deleted after 30 days, and
  Settings › Billing says until when it can be downloaded (spec 12 §12.3; persona: the `org_owner`).

- A key for the API, or an app connected by sign-in, gets a permission only where its author holds it
  for the whole organization and for every row (spec 02 §2.8). What somebody may do for their own rows
  alone is no longer given on.

- Libraries are past their known holes: Next.js 16.5.3 (critical ones in 16.3), Vite, the MCP SDK,
  `ws`, zod, BullMQ, Wrangler and what they bring along (`cross-spawn`, `proxy-addr`, `body-parser`,
  `hono` …). `pnpm audit` named 6 critical and 23 high ones; no critical or high one is left.

- A login that may see its own work only sees its own work only. The right "own rows only", which
  cleaners, technicians and owners have in many places, was handed to the pages and read by none of
  them, so a cleaner's login could open every reservation, the guest list and every property by
  typing the address or asking the API. Such a right is refused now unless the page says that it
  filters by the person, the build lists the pages that say so, and a browser test asks for every
  page and address as each role.

- Nobody can give, change or take away a role that can do more than their own. An `org_admin` could
  invite somebody, or themselves under another address, as the organization's owner, and remove an
  owner.

- An invitation opened by somebody who already has an account asks for their second factor. It signed
  them in without it.

- The cleaner page's service worker keeps nothing but that page. It kept a copy of every console page
  opened on the same browser, after signing out too.

- Two organizations with a property of the same name can no longer share one Channex property
  (spec 05 PROV-3). An installation uses one Channex account, and provisioning adopted any
  property there with the same title, so the second "Sea View" was linked to the first one's:
  each saw the other's messages and wrote over its prices. A property is now adopted only when
  nothing here is linked to it, adopting one by its ID refuses an ID already in use, and the
  database refuses a second link even when both are set up in the same moment. To check
  an existing database: `select channex_property_id, count(*) from property where
  channex_property_id is not null group by 1 having count(*) > 1`.

### Fixed

- **"Still waiting" is told also after an outage.** When our worker was down for more than half an hour,
  a guest who wrote in that time was told of once, and nobody heard any more that they were still waiting.
- What an assistant or another program wrote to a guest stands under the name of its key in the
  conversation, no longer as if you had written it (persona: `guest_relations`; spec 09 ANS-14).
- "Arrivals today" and "Departures today" no longer count guests who have cancelled, on Today, in the
  list of reservations and for an assistant (personas: the `reservations_agent`, the `ops_coordinator`;
  spec 08 §8.1).
- The reply rate on the Reviews page counts the answers you gave on the channel itself, and no longer
  one that the channel refused (persona: `guest_relations`; spec 09 §9.7).
- "By when do we have to leave the room?" is understood in eight languages, as "the flat" was: guests of
  a guest house get the hour from the guide (personas: the guest, `guest_relations`; spec 09 §9.2b).
- The first figures of a new account with a year of bookings are there in about a second instead of 23,
  and the night's figures of 200 places in three instead of nine (personas: the owner-operator, the
  `revenue_manager`; spec 11 §11.7).
- Smart prices of an account that has just brought its bookings along are worked out in a tenth of a
  second instead of minutes (persona: the `revenue_manager`; spec 06 §6.5c).
- A link to a place's guide opens the guide that is written. A host who writes in French landed in an empty
  English one. Guides can be written in Italian, German and Dutch too: guests who write in these languages
  are answered in them.
- Amounts are right in every currency, also in those without decimals or with three (personas: `finance`,
  the owner-operator, the property owner; spec 14 §14.8): in price files, new properties, plans that
  follow another, the price limits, the price a channel sends, the balance of a virtual card and
  everything an assistant or the API is told.
- A price or a limit nobody can read is said at its field, in your language, with what you typed still
  there (personas: the owner-operator, the `revenue_manager`; spec 14 §14.8). It is never taken for an
  empty field. Over the API and for assistants `null` and "" are no zero: they are refused, or mean the
  same as leaving the field out.
- The bill of a reservation names every service and tax the channel sent by its name, says which taxes
  the price holds and which the guest pays on top or has paid to the channel, and says so when the
  channel's figures do not add up (personas: `finance`, the `front_desk`; spec 05 BK-8).
- Taking a price import back is not counted as pricing by hand, so the corrected file is written at once
  (persona: the `revenue_manager`; spec 06 RI-6).
- Matching a listing of a price file changes nothing else of the import settings (persona: the
  `revenue_manager`; spec 06 RI-2).
- A plan that follows another never makes a night free, and a copied listing starts with the prices of the
  one it was copied from (personas: the owner-operator, the `revenue_manager`; spec 06 §6.1, 03 §3.2).
- What a guest wrote is read more exactly (spec 09 MSG-7 and MSG-8; personas: `guest_relations`, the
  guest). "Viele Grüße" at the end of a letter no longer keeps it waiting; "Yes, please" to
  something we asked, a single "Stop" or an unhappy smiley no longer close it, and an angry one
  counts like angry words. "Is it free?" after a question about the parking asks what it costs. "We
  can't open the door" is a problem and no question about a door, and a fire, gas or water from the
  ceiling comes before everything else. An answer to "we come before three" no longer agrees to
  three.
- One conversation that cannot be read holds up no other automatic answer of the organization (spec 09
  ANS-4; persona: `guest_relations`).
- Automatic messages about a new booking go to whoever has just booked, not to guests who were there
  before their place was, or who came along with a channel (personas: the guest, the owner-operator;
  spec 09 AUTO-10).
- Nobody is asked to pay by a day that has gone by (persona: the guest; spec 10 PAY-7).
- A long link in a message stays inside its bubble, and in Arabic an empty field shows its example from
  right to left (personas: everybody who answers guests; spec 09 §9.2).
- The calendar's list of one day closes a night again, and its Undo undoes it (spec 06 CAL-9 and BULK-2;
  personas: the owner-operator with a phone, the `property_manager`). "Block this night on every channel"
  always failed, and Undo said that it was done without having done it. For the API: `horizonEnd` of
  `POST /api/v1/ari/bulk` may be left out.
- Money you write down by hand settles what the guest was asked for: exactly the amount you asked for
  settles that request, and anything else goes to what was to come first (personas: the `front_desk`,
  `finance`; spec 10 PAY-6).
- **A photo or a document a guest sends is shown** (spec 09 MSG-30, spec 05 CXMSG-3; personas:
  `guest_relations`, the `reservations_agent`, the owner-operator). It came in without its message, so the
  conversation showed an empty bubble. A photo stands under the guest's words now, in the inbox, on Today and
  on the reservation, and opens in full; anything else is a download. The list says "Photo" when there were
  no words.
  - A guest who sends nothing but a photo waits for an answer. Without words they counted as answered.
    No automatic answer goes out beside a photo that nobody has looked at, and the AI writing says so
    instead of guessing what it shows.
  - The API and the SDK name the files of a message; `GET /api/v1/attachments/{id}` hands them over.
  - A file with a percent sign in its name ("100%.jpg") comes in like any other, and so do the messages of its
    property.
  *After upgrading:* what came in earlier appears with the first poll. Migration 0070.
- The guest's own page and the reservation show a reply once it has left. One written for later stood there
  at once, with the hour it was meant for still to come (personas: the guest, the `reservations_agent`; spec 09
  §9.2).
- What the office could not accept from the phone of whoever cleans stays on their page, with the
  reason, until it was read, and what was ticked stays ticked (persona: the `cleaner`; spec 08 OPS-6).
- An invitation names the role in the language of whoever it goes to, not of whoever sent it (persona:
  everybody who joins a team; spec 02 §2.6).
- The calendar of a property's nights can be read by strict calendars also when a name in it is long
  and has accents or Arabic letters: its lines are folded by their bytes (persona: the owner-operator;
  spec 06 §6.7a).
- What somebody is told of is named in the language they have just chosen on the same page (persona:
  the `cleaner`; spec 09 §9.11).
- With Whop, a second refund of a part of the same payment is written down like the first (persona:
  `finance`; spec 10 PAY-9).
- "Tourist tax" on the Financials page opens the report it comes from (persona: `finance`; spec 11 FIN-5).
- A guest who is booked for again keeps the name and the address of each stay. One row held the latest of
  everything before (spec 03 §3.5a).
- Searching reservations for a whole name found nothing: "Ana Silva" is found now, in any order, and so are
  whoever booked when somebody else stays, and a booking from years ago (persona: the `reservations_agent`;
  spec 08 §8.1).
- The reminder to fill in the arrival form comes in the language of the guest instead of that of whoever
  pressed the button (persona: the guest; spec 10 §10.6).
- A guest whose name is not on file is greeted without one in the reminder about the arrival form and in the
  reply suggested for a review, instead of as "Guest" or as nobody (persona: the guest).
- The activity log opens again once somebody has given, changed or finished a repair: it looked for a
  title a repair does not have, and the whole page failed. A repair stands there by its place and its
  room, and leads to it (personas: the `org_owner`, the `ops_coordinator`).
- Whoever books directly after the last day to cancel for free reads what cancelling costs, on the page
  of the place and at the checkout, instead of a date that has passed (persona: a direct guest; spec 10
  §10.4).
- The day of arrival and of departure stand in full on a reservation, also with a long name for the day
  (persona: the `reservations_agent`; spec 08 §8.2).
- "We will arrive at 00:30" was read as an early arrival, and the answer ready to send would have agreed
  half past midnight of that very day, with the cleaning and the door code. It is a late arrival now
  (spec 09 MSG-11; persona: `guest_relations`).
- A clean says when the next guests come also in a place with one room that nobody numbers and in a room
  that is sold in parts; it said that nobody is booked after (spec 08 §8.6; personas: the `cleaner`, the
  `ops_coordinator`).
- Only what was said last stands at the bottom of a page. Two parts of a reservation could speak at once,
  one message over the other, and "Undo" then belonged to the one underneath (persona: the
  `reservations_agent`).
- **Nobody pays twice, and a late payment is not lost** (spec 10 §10.4d, PAY-10; personas: the guest,
  `finance`, the `reservations_agent`). Every try to pay is written down before the processor is asked,
  so a second press, a second tab, a closed page or an answer that never arrives ends in one payment
  and one booking. As long as nobody knows what became of it, the guest's page says so, asks them not
  to pay again and looks again by itself, and the reservation shows that a payment is under way. A
  guest whose room had gone when their payment came, or who paid the same checkout twice, gets the
  money back by itself; they hear so on the page and by mail, and the team in the bell. Where the
  processor will not send it back, the notice says that a person has to. Migration 0061.
- A refused card is told in words a guest can act on, in their language: not enough money, expired,
  wrong details, the bank could not confirm that it was them, or nobody answered. While their bank
  asks, they can go back and take another card. A checkout opened again after paying leads to the
  booking. The reservation names the card that will be charged (spec 10 §10.4). Persona: the guest.
- Two people who change the same night at the same moment come one after the other, and the second is
  told. Until now both could read the night before either had written it, and the later one wrote over
  the other without a word (spec 06 CAL-5). Persona: the `revenue_manager`.
- Prices and minimum stays taken over from an Airbnb listing onto a place that is here already can be
  undone, stand in the history of their nights, and the rates that follow move with them. Nights that
  say the same on both sides are no longer written (spec 07 CH-5). Persona: the `property_manager`.
- The confirmation of a booking names every payment still to come with its day, and not only the next
  one. The button "Show the guest's card" stands where a channel sent a card: behind a card that the
  payment provider keeps there is nothing to show. Personas: the guest, the `reservations_agent`.
- An assistant that only asked is no longer on record as having done it: asked what a change of dates,
  an answer to an Airbnb request, new booking rules or a combined listing would do, it changed nothing,
  and the activity log said that it had (spec 04 §4.7a). Persona: the host who runs the business
  through Claude.
- The lists of guests, reservations and registrations open in Excel as they were written: accents and
  Arabic are right, a text is a text, and an amount has the decimals of its currency (spec 13 §13.8;
  personas: `finance`, the `reservations_agent`). They and every report go through one CSV writer.
- The activity log says "Report by mail set up" and names the report, instead of "Report or list
  downloaded", and shows who changed a budget (spec 02 §2.8; persona: the `org_admin`).
- A crew made with the first form for crews is offered cleans again. That form came filled in with the
  middle of Lisbon, whatever the city, so a crew elsewhere without ticked towns counted as too far
  from every place, and no page showed why. Migration 0058 takes that starting point out.
- Sync health said "Every night matches" in green before anything had been compared with a channel.
  It says now that the first comparison is still to come.
- A guest's country and language are written out in the guest list, on a reservation and where a
  returning guest is picked ("Brazil, speaks Portuguese" instead of "BR, speaks pt"). The guest
  list's search, "Name or country", finds a country by its name as well; it knew only "PT". A
  property's card names its country too.
- A home for ten can be booked for eight on the booking site: adults and children are picked one by
  one, as many as the place sleeps and also without JavaScript. The list was fixed and ended at six
  adults. A link with more guests than fit is told how many do, instead of "nothing is available
  for those dates" (spec 10 BE-17). Persona: the guest who books direct.
- Paying an owner asks for the password over the page, and then the payout goes out with the bank
  reference that was typed. It led to a page for the password and back to a statement that looked as
  before, and only a second press paid anybody. Whoever started a payout that needs a second person
  is told so, instead of being offered a button that led to an error page (spec 02 §2.6, spec 17
  PAY-1). Persona: finance.
- **A guest of Airbnb owes nothing for the nights** (spec 08 §8.1; personas: the `reservations_agent`, the
  `property_manager`, `finance`, the guest). Channex leaves open who collects the money of an Airbnb booking,
  and that was read as "the property does". The list, *Balance due*, Financials and the guest's own page asked
  every one of them for the whole stay again. Bookings that are in already are put right by the migration.
- **A property's guide, prices and booking site say "nothing here for you"** to somebody whose role does not
  open them, and lead to the sign-in when the session is over (spec 02 §2.4, RBAC-10; persona: everybody on
  the team). The three pages answered with "something went wrong".
- **The list of reservations knows who has left** (spec 08 §8.1; personas: the `reservations_agent`, the
  `property_manager`). It read "in house" beside a guest who had checked out early or never came, and
  "leaves today" beside one who had gone in the morning. A guest who is still here reads "leaves today"
  on their last day, instead of "in house".
- **What owners are to be paid is one sum** (spec 17, STMT-9; persona: `finance`). For an owner with two
  homes, and in the tile above the list, the Owners page showed the amount of every statement side by
  side. It shows one sum per currency now.
- **A cleaner who takes two photos right after each other keeps both** (spec 08 §8.7, OPS-6; persona: the
  `cleaner`). Reading a photo takes a moment. What was ticked or added in that moment was gone when the
  photo was in, and "Mark clean" stayed off until somebody noticed which one was missing.
- **"Today" is the day where the listings are** (spec 11 §11.5; personas: everybody who works in the
  console, the property owner, the guest). Much of the app went by the day in London, and the rest by
  the clock of the oldest place. In New York tomorrow began at seven in the evening: a night booked
  twice was no longer reported on its last evening, a promo code ended before its own day was over, and
  the owner's month was closed while it was still going on. In Tokyo the new day began at nine in the
  morning. What is about one listing goes by the day there now. Pages about several go by the day at
  most of them, and Today says when some are on another one. Bookings, cancellations and payments count
  on the day they happened at the listing, and a calendar that stays open turns to the new day by itself.
- *Cancelled this week* lists what was cancelled in the last seven days (spec 08 §8.1; persona: the
  `reservations_agent`). It listed the cancelled stays that had been booked in the last seven days.
- **The weekly load test measures the app** (persona: whoever works on OTAbridge, CONTRIBUTING, spec 13
  §13.7). Its tenant was refused, its session was never sent, its listing took no bookings and its dates
  had passed, so what it measured was how fast the app says no.
- **OTAbridge runs on the Postgres of a hosting provider** whose database role is not a superuser, such
  as RDS or Cloud SQL (persona: whoever runs OTAbridge themselves, spec 02 and docs/install.md). Nobody
  could sign up there: the role was not allowed to take on `pms_app`, and the policies that keep
  organizations apart held it back as well. The migrate step gives it the rights it needs.
- **A restored backup is a database that the app can work with** (persona: whoever runs OTAbridge
  themselves, spec 02 and 12 §12.8, NFR-6). A backup carries no rights, so on a new server every page
  ended at a role that did not exist. `scripts/restore.sh` gives the rights back, takes archives read by
  newer Postgres clients, and leaves nothing behind when an archive is damaged. Without `DATABASE_URL`,
  it and `scripts/backup.sh` work on the Compose installation, whose database cannot be reached from
  outside.
- **The installation starts again** (persona: whoever runs OTAbridge themselves, spec 02, 04 §4.8 and
  12 §12.4). `docker compose up` and `pnpm infra:up` pulled MinIO, which is no longer published where
  they looked, and stopped there. Nothing ever stored a file in it, so it is gone. Compose says which
  key is missing instead of starting an app that answers every page with an error, `/api/health` is
  only well when the app is set up and its database answers, and a checkout that somebody has worked in
  can be built as an image too.
- **A guest who changes a stay after the owner's statement went out is news, not an alarm** (persona:
  finance). The daily check of owner statements against the revenue report raised a critical alert
  for every difference, also for the ordinary one that the next statement puts right by itself. That
  one is information now, and the owner statement register says "On the next statement". The check
  also compares the days that the agreement covered, so an agreement that begins in the middle of a
  month no longer looks wrong for the days before it (spec 11 §11.7).
- The figures behind the reports keep up during the day (personas: the owner-operator, the revenue
  manager; spec 11 §11.5). A booking of this morning was in them the next day; it is there within a
  quarter of an hour now, and so are a no-show, an extra on the bill and a room that is closed. Stays
  that came along with a new channel count for three years back, not for 45 days. A place is no empty
  home in the months before it was added, and an archived one keeps what it earned: the last 45 days
  of it were lost. The night's figures of 200 places take two seconds instead of ten.
- **A booking site with many places opens as fast as one with a few** (spec 10 §10.9; persona: the guest).
  The search asked the database six questions for each place, one after the other; now it asks ten in all,
  for two hundred places as well.
- **The first of a month in French** is "1er janvier" (spec 13 §13.8; personas: the guest, the property
  owner, everybody who reads the console in French) on every page, in every letter, notification and
  message; it said "1 janvier". The command "block … 24 dec" in the search names its day in the language
  of the console.
- **An address that was cut off in a mail or typed by hand** says that the page doesn't exist (spec 13
  §13.8; personas: the guest, everybody who works in the console) instead of "something went wrong". On the
  booking site it asks the guest to open the link in their message again, and leads nobody to the console's
  sign-in.
- **A page that refuses somebody or doesn't exist has one main part** (spec 13 §13.8; persona: whoever works
  in the console or reads the owner portal with a screen reader). It had two in there, one inside of the
  other, and a screen reader offered both.
- **`/book` shows the places of the manager its address names** (spec 10 §10.3; persona: the guest, spec
  02), by the short name or the id. Without one it opens only on an installation with a single booking site,
  and answers "not found" elsewhere. "Booked" is no longer said of a booking that does not exist.
- **Every way in asks for the second factor** of whoever has switched one on, an owner's link as well, and
  leads to where they were going (spec 02 §2.6, RBAC-12; personas: the property owner who also works for a
  manager, everybody of the team).
- **A sign-in link for the console that was used or ran out** leads to the page that sends another one, not
  to the property owners' sign-in (spec 02 §2.6; persona: everybody who works in the console).
- **Mails and notices to the team come in the language they read the console in** (spec 13 §13.8, 09
  NOTIFY-9; persona: everybody of the team, spec 02). The account keeps the language somebody signs up or
  signs in with, and the one they pick in the header later; until now sign-up set English and the choice
  stayed in the browser. An owner's language stays the one their manager chose, because statements come
  in it. A refusal ("those nights are taken") and an invitation read like the page they come from as well,
  also when the browser decides the language.
- **Bookings from Booking.com count for its connection** (persona: the `property_manager`). Channex
  writes that channel as "Booking.com" on a booking and as "BookingCom" on a connection, and the two were
  compared letter by letter with the dot. Channels showed no booking of the last 7 and 30 days for it and
  none that waits for a room, and nobody was told when it had gone quiet. The same holds for "A-Expedia".
- **The booking site is no broken channel** (spec 07 §7.1, spec 11 §11.4; persona: the `property_manager`).
  Channels showed it as "Other · Needs attention · Assign rooms" and counted its rooms as not assigned,
  the public API listed it among the channels, a property listed "Direct" twice, and "no booking for 14
  days, usually a connectivity failure" was said about it. It has its own card and column and is in none
  of these any more. A connected Expedia or Vrbo says what it does instead of how to connect it.
- **A longest stay can be taken away again** (spec 06 §6.4; persona: the `property_manager`). Emptying
  the field on the calendar, clearing it for many nights at once, or undoing the first maximum a night
  ever had now says "no maximum" to the channels (`max_stay: 0`), which keep what they are not told
  about and refuse an empty value for the whole night. The same holds for the shortest stay ("1"), for
  the API, where `null` is accepted and means the same, and for undoing a price file or a suggested
  price. Nights that hold an empty value from before are sent with the right one.
- **Nights that are over no longer count as refused by the channels.** (Whoever watches the channels; spec 05 §5.4.1, §5.4.5.)
  A channel that was switched on or resumed, a new rate plan or "Send everything again" queued the whole calendar, the nights
  behind us with it. No channel takes those, so they stayed on Today, Sync health and the alerts for good, and a listing whose
  first push came after midnight never went live. They are left alone now, and the ones that count today are settled with the
  next push of their listing. Setting a listing up again no longer stops because its calendar was sent before.
- **Only a tax that a channel takes out of the price comes off an owner's money.** (Owner, manager.) A city tax that
  Booking.com collects on top and pays itself was taken off the statement, the net figures of the reports and the expected
  payout, though it was never in them. The reservation says such a tax, and the one inside the price, in a sentence each.
  A tax that Airbnb withheld is gone from what Airbnb pays out already and is not taken off a second time (spec 05 BK-8).
  The next statement of a period that was sent carries the difference as a restatement.
- The checkout (spec 10 BE-5, BE-6; persona: the guest who books on the host's own site).
  - A card was charged before anybody looked whether the room of a hold that had run out was still
    free. It is looked at first now: a room that is gone is said to be gone and nothing is charged, and
    a guest who is only slow keeps theirs while nobody else has it.
  - The minute's sweep no longer gives a room back while its guest is paying.
  - On the hosted service a booking made on the host's own site reaches the channels at once, not with
    the next tick.
- A self-hosted installation closed its own console fourteen days after sign-up (spec 12 "Parity
  guarantee"; persona: whoever runs OTAbridge themselves): "Your trial has ended. Choose a plan to
  continue", on an installation that has no plans, so there was no way back in. Trials count and end on
  the hosted service only, and an installation that is closed already opens again with the update. On
  the hosted service a closed console leads to the billing page instead of "You don't have access to
  this page".
- The self-hosted worker (docs/operate.md; persona: the operator): a job of the night that failed is
  tried again for half an hour, where it used to be lost until the next night. Jobs that are over no
  longer pile up in Redis, some twenty thousand a day. An installation that has run for months is
  cleared when it starts, and a job that is no longer on the timetable leaves it.
- Trouble at one organization holds up nobody else, in every one of the worker's jobs (spec 04 §4.5;
  persona: the operator). One listing with a time zone that does not exist kept the calendars, the
  night audit and the picture of the day from everybody whose turn came after it. Where something goes
  wrong it is tried once more at the end, then logged with the organization. A hold that cannot be
  settled keeps no other guest from their booking, and what is purged at night is purged kind by kind,
  by the operator's button too.
- Door codes are codes a door knows (spec 08 §8.4a; persona: the guest at the door). Whoever booked on
  the host's own site was told a number made up by a stand-in for a lock that was only meant for tests,
  also for a place without a keypad, and "Issue code" on a reservation made one up as well: whoever
  relied on it stood outside. Guests of a channel got none by themselves.
  - The Wi-Fi password was never given to guests of a place without a door code, and the guest's page
    still promised a code after the stay.
  - A guest whose reservation is cancelled, or marked as a no-show, reads nothing of the guide and the
    house manual any more, on their page or in an answer to a message. Both stayed open, and with them
    the code of a key box wherever the host had written it down.
  - Hours on the reservation page, the check-in board and the guest's page are those of the place.
- What a guest asks is read more exactly (spec 09 MSG-7, MSG-29; persona: `guest_relations`).
  - "What time is check-in?" and "when do we have to leave?" were answered with the arrival or the
    departure section of the guide, or not understood at all. They are answered with the hour, the
    agreed one if there is one. "What is the address?" was not understood in any language.
  - In Arabic, a word with a hamza (cancel, where, extra, internet) was cut in two and never found, so
    a cancellation could be missed, and a question for the Wi-Fi code was taken for the door's.
  - German "um wie viel Uhr?" was taken for a question about the price.
- What a guest owes is right in the export and in the API before and after the stay. It counted only
  the nights the daily close had posted, so a guest who pays on arrival owed nothing until then, and one
  whose channel had taken the money owed the whole stay afterwards. Today says for each arrival what is
  still to be paid.
- The inbox's list "In house" shows the guests who are staying: it was always empty. "Arriving" leaves
  out who cancelled or did not come, and the reports of arrivals, departures and guests in the house
  say who has checked in, left or not come instead of "Expected" for everybody.
- Every panel that opens from the side can be closed on a phone without saving: it has a cross now.
- The button to answer a guest who booked direct says that it goes out by email; in Arabic, arrows
  between dates point the way one reads and lists of places are in order.
- A guest who booked with one name only, or who sent a photo without a word, opens like any other
  guest in the reservations, at the front desk and in the inbox (personas: the reservations agent, the
  property manager; spec 13 PRIV-1).
- When the database refuses something, the log says what it said, its code and the statement, without
  the values (persona: the platform operator; spec 13 PRIV-2).
- An organization that left is erased whole when its time is up, its history included (persona: the
  owner-operator; spec 12 §12.3, spec 13). Migration 0052.
- A reply whose confirmation got lost on the way reaches the guest once: the conversation is read
  before it is sent a second time (persona: guest relations; spec 05 §5.8).
- What was saved on a page that ends on another one is kept, a card on the payment provider's page
  among it (`goTo` in `with-permission.ts`; persona: the host paying for OTAbridge, spec 02).
- A change from the channel leaves the room, the lock, the check-in and the cleaning of a reservation
  as they are, and never writes over what somebody was changing at the same time (persona: the front
  desk; spec 05 BK-9). A booking that goes from two rooms to one gives the second one back.
- A card a channel passes on stands on the reservation once, with the balance and the dates of a
  virtual card as the channel last said them. A guarantee without a card number is taken in like any
  other (persona: finance; spec 05 BK-7).
- A room taken out of use closes its nights to the end of the calendar, bookings beyond the calendar
  are counted when their days open, and every place is counted again each night (persona: the property
  manager; spec 05 §5.4.2).
- A listing's street and postcode reach the channel manager (persona: the property manager; spec 05
  §5.3).
- Every reservation is taken in on its own. One that cannot be read holds up no other: it stands at
  the top of Today, in Alerts and in the notifications, with the channel, the code and the nights, and
  is tried again every minute (personas: the owner-operator, the reservations agent; spec 05 BK-10).
- Reservations that another program on the same listing took first are found by comparing with the
  channel manager's own list: every night, every hour in the week after a listing moved here, and with
  "Verify now". The host is told that another program is still connected (persona: the owner-operator;
  spec 05 BK-11). Migration 0054.
- A new listing gets a property of its own at the channel manager. One of the same name is taken up
  only when an earlier request for this listing got no answer, and then only an empty one nobody has.
  Two room types of a property, or two rates of a room, cannot have the same name (personas: the
  owner-operator, the property manager; spec 05 PROV-3).
- A listing that is still being set up sends nothing before its calendar is complete (spec 05 PROV-6).
- A listing that moves here comes as it is (personas: the owner-operator, the property manager; spec 05
  §5.3a). From Channex: its rooms and rates, every price and stay, the closed nights, its reservations
  and its channels with what they add to the price. From Airbnb: the prices, stays and closed nights
  of the coming year. No price is made up, no night goes on sale because the listing moved, and what
  is there already is not sent again. A night that looked closed because a guest had it is on sale
  again if they cancel. Where a calendar had stopped, an alert says from which day the nights are
  closed. How late and how far ahead guests could book becomes the listing's booking rules.
- The preview of an Airbnb import writes its figures out in every language, and leaves prices in
  another currency than the property's where they are (persona: the property manager; spec 07 CH-5).
- The nightly check against the channel manager counts only nights that really differ, in its own
  terms, and corrects them. It waits when the channel manager is busy and asks again (personas: the
  property manager, the revenue manager; spec 05 §5.4.6).
- A price or a room that somebody changes at the channel manager is yours again within minutes. The
  notices about our own pushes start no check any more (spec 05 §5.4.6).
- Channel updates go on by themselves once the channel manager answers again, also when the request
  that was to find that out never reported back (persona: the owner-operator; spec 05 §5.4.4).
- A booking whose event got lost on the way to the worker closes its nights a quarter of an hour
  later, and gets its clean and its code (persona: the owner-operator; spec 04 §4.5).
- A channel that was switched off and on again counts as on, also when the notice about it got lost,
  and a notice that comes late is recorded with its own time (persona: the property manager; spec 05
  §5.5.3).
- Of a notice from the channel manager only the record it is about is kept, never what a guest wrote
  (persona: the guest; spec 05 §5.5.1, spec 13).
- Plugins get every event, also one that was held up on the way, and each once (persona: the
  developer; spec 12 §12.7).
- A guest who came through a channel is told on their page to cancel with the channel, by its name:
  only the channel can take the booking back and return their money (persona: the guest; spec 10
  BE-18).
- The rules of a property are one set, its house times and what cancelling costs. A second policy
  could be added on its page and had no effect (persona: the property manager; spec 03).
- Two guests who have a surname in common, and neither an address nor a number, are two people in the
  guest list and on a new booking (persona: the `reservations_agent`; spec 03 §3.5).
- A server of your own takes payments in the background jobs through the processor whose key it has,
  Whop first, as its pages do. With no key nothing is collected, and nothing is reported as paid
  (persona: the owner-operator with a server of their own; ADR-0014).
- What somebody types or picks before a slow page is awake is still there once it is (every persona,
  on a phone; spec 14 §14.4).
- Signing up says at once which web address cannot be one, instead of after the form was sent
  (persona: whoever signs up; spec 02 §2.6).
- An alert that was over and is true again opens again on the same day (spec 11 ALRT-1).
- Forms keep what you filled in when something is wrong with it, choices and ticks as well (every
  persona; spec 14 §14.4).

- Automatic messages reach the guests they are for (spec 09 §9.5; persona: the guest at the door).
  - The limit of one message a day dropped the **door code** of whoever booked on the day or the day
    before, and the limit of four a stay dropped the message about leaving.
  - While a question was open, every message that came due was dropped for good, the door code too.
  - "Thank you for booking" and "cancelled" never went out for a stay more than 14 days ahead, "after
    departure" never more than two days after it, and a guest who booked after "3 days before arrival"
    never got the directions.
  - A message whose value was missing stayed failed after it had been filled in, and nobody was told.
  - One booking that failed stopped every message of the organization, every minute. Two workers at the
    same moment could send a message twice.
  - Guests without a name were greeted "Hi Guest", in every language; hours around a clock change were
    an hour off; a guest who never came was asked how the stay had been.
- Going live on Booking.com or Expedia brings in the reservations already made there (spec 07 CH-11;
  persona: the property manager who connects a place that is already selling). Only Airbnb was asked
  for them: on the others the nights of guests who had long booked looked free here and were offered on
  every other channel. A channel is also asked when it is resumed after a pause, and when a connection
  made on Channex's own screens appears here. The connection page says what became of it, with "Ask
  again"; a channel that never hands them over (Agoda and most others) is named, so that those nights
  can be blocked by hand. Also for Claude and the API: `load_earlier_reservations`.
- A listing matched on an Airbnb connection that was already live is linked at Airbnb, and one taken
  off is unlinked (spec 07 MAP-4). It was only written down here before: the listing got no prices and
  its bookings never arrived.
- A change always reaches the channels (spec 05 §5.4.1; persona: whoever would have to turn a guest
  away). Changes at one place were bundled by the clock, three seconds at a time, so one made just
  after a push had left was sent only with the next change, hours or days later: a room sold on the
  booking site could stay open on Airbnb and Booking.com. Changes share a push only while it waits
  now. Webhooks were bundled the same way.
  - The nightly check noticed when a channel showed another price or count than the calendar, and did
    nothing about it. It sends those nights again. It no longer takes nights that are still on their
    way, or that the channel refused, for a difference, which wiped the reason of the refusal.
  - Nights whose push got lost are found every five minutes and sent again (`ari.sweep`).

- An Airbnb request nobody answered stayed open for ever, one Airbnb would not take an answer for
  showed "Sending" for ever, and when somebody had decided on Airbnb first, our record claimed our own
  answer had won. On a change of dates, the button "Cancel booking" really withdrew the host's own
  proposal; it says so now.

- A rate plan at 10 % off another was shown as "−1000%" on two pages. Its price was right.

- The blocks page took nights off sale while a guest was in the room, and a room set "out of order"
  only left the sale for the next 120 days.

- The finance page said nobody owed anything while the reservation list showed money due.

- Vrbo bookings were counted as Expedia in every figure. The report "Sync health history" was always
  empty, a daily "Arrivals list" by mail told of yesterday's, several reports ignored the chosen
  place, and a budget in yen or dinar was a hundred times too high or ten times too low.

- Reply times counted only the messages that got an answer, so a guest nobody answered did not show.

- The reply prepared for a review told guests of Airbnb and Booking.com, in public, to book directly,
  and claimed that a complaint had been looked into. It only thanks them now.

- Every console page read the prices of all customers of the installation to answer a question about
  one, and "Sync health" and Today did so several times over: with two million nights in the
  database that cost each page 0.4 to 2 seconds, and more with every new customer. They go through the
  organization's own places now, and the questions asked most (the hours and the first photo of a
  place, who arrives, the stays of one guest) have an index.

- `GET /api/v1/ari/history` answers 400 instead of 500 when a parameter is missing.

- In Arabic the minus sign stood behind the figure, and 58 sentences with a number had the wrong
  plural.

- On a self-hosted installation most events never reached the background worker: the queue refused
  every one whose name did not have exactly three parts, and nobody was told. A booking did
  not close the other channels, and after a hundred refused events nothing else got through. Events
  are tried several times now (they had one try), a refused one is logged and no longer holds up the
  others, and a lost connection to the database no longer ends the process.
  *After upgrading:* the worker works through what has piled up. An order to pay an owner that is
  older than two days is not carried out: the payout says it was never sent (spec 17 PAY-4).

- The nightly figures, the alerts, the check of the statements and the scheduled reports ran only
  when a test asked for them. They run by themselves now, one customer after the other, and a failure
  for one stops nobody else's.

- A repair's cost reaches the owner. "Rebill to owner" did nothing; saving a repair without typing
  its cost again deleted the cost; in yen or dinar it was a hundred times too high or ten times too
  low.

- An owner who is still signed in sees their places after closing the browser. The portal answered
  "no access" until they asked for a new sign-in link.

- Finance, revenue managers and coordinators open the properties page, and finance and viewers the
  repairs: both pages also loaded something those roles may not read, and refused altogether.

- The cleaner page shows the day of the places instead of the day in London, says when the next guest
  arrives only when one does, and keeps an update that meets a lapsed sign-in instead of dropping it.

- The menu names the company you are in. With several, it could show the name and role of another one.

- An address asked for without what it needs answers 400 and says what is missing; several answered
  500 (`/api/v1/ari/grid`, `/ari/night`, `/ari/rates`, `/ari/restrictions`, `/ari/bulk`, `/properties`).

- A payout that failed is no longer asked about after another one has paid the statement, and a
  statement whose transfer is on its way is no longer listed as unpaid.

- Typing the password again, or signing in after a while, brings you back to the page you asked for.
  It left you on Today, so the payouts page took two attempts.

- The menu highlights the section you are in: payouts and expenses lit up Owners instead of
  Financials, and repairs, reviews and alerts nothing at all.

- An owner who blocks nights, questions a statement or reports a problem in their portal is heard.
  The portal wrote a note for the manager that nothing ever delivered.

- Somebody invited as a cleaner can be given a clean right away. They could not until their e-mail
  address had been typed into a crew as well.

- Every departure has its clean. After a cancelled booking, or a same-day arrival that came and went,
  the next guest's departure in that room on that day had none at all, and nobody was told. A
  same-day turnover that became a check-out clean, or the other way round, also lost its cleaner.
  All places are planned again every night, so bookings more than 400 days ahead get theirs in time.

- An owner's own stay, and a stay of your team, is followed by a clean. It never was.

- A check-out clean shows the checklist when the only one there is was written for same-day
  turnovers. It showed an empty list, and could be finished without a photo.

- A room that is out of order stays off sale when a guest is checked out of it or a clean in it is
  finished. Either put it back on sale without a word.

- The warning about cleans nobody has names the place, and no longer speaks of days that are over.

- Pages with a table no longer slide sideways as a whole on a phone.

- Two guests who pressed "Book" at the same moment, or a guest and you on the phone, could both get
  the last room. Everything that takes a room now waits for its turn at that place.

- Changing how many rooms a type has no longer puts a room on sale that does not exist on nights that
  were already overbooked.

- Automations started by a guest's message no longer send raw `{{…}}` when a value is missing, and
  `{{booking.balance}}` and `{{property.contact_phone}}` have values. Totals in Japanese yen and
  Tunisian dinar were a hundred times too small or ten times too large in messages.

- `MAIL_TRANSPORT=smtp` was documented and sent nothing. A mail server that did not answer once made
  a guest's message "failed"; it is tried again. Statements, billing and operator mails leave after
  the change is saved, and one address that bounces no longer stops everybody else's scheduled report.

- Addresses are written in the order people write them. They came out in the order the database keeps
  their parts ("Lisboa, 1100-012, PT, Rua…").

- Amenities and descriptions imported from Airbnb reach the booking site. Choosing one filter no
  longer hides the others.

- A booking link with a date nobody can read opened an error page, and a stay whose arrival day was
  over could be searched and held.

- Approved owner payouts are carried out. The event that starts one was read by nothing but the test
  hook, so a payout stayed "pending" for ever.

- "Refund" on the reservation page returns the money. It wrote the refund down and never told the card
  processor.

- Owner statements carry cleaning fees and the taxes a channel withheld. Refunds count the same in the
  bill, the reports and the statements; three places counted them in three ways.

- Instalments due after the booking are collected. The amounts were written down and never charged.

- A no-show frees its nights and costs what the policy says. It kept them closed on every channel and
  owed every night plus a fee.

- The price of a night already on the bill follows a new total. After another total was agreed during
  a stay, or a guest left early, the bill kept what the nights had cost before.

- A price reduction no longer survives a cancellation, which paid guests back more than they had paid.

- A mail server that is down no longer undoes a booking the guest has paid for.

- Saving "Prices & rules" no longer deletes a place's fees, and saving the booking site's settings no
  longer forgets that VAT is inside the prices.

- Prices imported from Airbnb follow the currency's own decimals: yen came out a hundred times too
  high.

- A guest's payment link opens for a guest; `/booking-engine` asks for a sign-in like every console
  page.

- "Rooms sold", occupancy and revenue per night count rooms. A booking of several rooms counted
  as one room in the nightly rollup, so a guesthouse read emptier than it was. The next nightly
  run corrects the last weeks; `rollup` over a longer range corrects the rest.

- Alerts are written in the reader's language, and an open alert keeps up with the facts instead
  of naming last week's nights.

- "Suggest routing" thought every place was in Lisbon, because it read positions from a field
  nothing fills in. Order and travel times now use the position of the place, and a crew's area is
  a list of towns to tick instead of a latitude and a longitude to type.

- Door codes work during the hours the property really has. They were always valid from 15:00 to
  11:00, whatever the check-in and check-out times said; so were the hours in message templates,
  on the turnover board and in the same-day squeeze.

- A thank-you no longer sits in "Needs reply", and an automatic "we got your message" no longer
  takes a question out of it.

- Dates and names typed into the new-reservation form while the page was still loading are kept.

- A booking changed on a channel keeps its room, its lock and its check-in (RES-9). Every
  revision used to rebuild the stay without them, so a guest who added a night lost the room
  they were promised and showed as not arrived. Door codes now follow a guest who changes rooms.

- Availability after a booking or a cancellation again counts blocked, out-of-order and held
  rooms (rule 6). The recalculation that follows a booking ignored them, so a room under repair
  could go back on sale on every channel.

- Moving a direct booking reopens the nights it left at once, not when the worker next runs.
  Assigning a room on the reservation page checks that the room is free.

- In Arabic the calendar strip starts on today and scrolls the right way. Pressing a night no
  longer scrolls the page under the pointer. The reservation page no longer fails to format the
  "revealed for" line.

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

### Added

- Today fixes things instead of listing them (spec 11 §11.2a, personas `property_manager`,
  `front_desk` and `ops_coordinator`, spec 02). Each matter is one line with its fix beside it:
  give the cleans to people who suit them, give the stays a room, lower the price of the week's
  empty nights, answer the guests who wait with the reply already written, give a repair to
  somebody, send refused nights again, put a stray booking where it belongs. Look first and change
  any piece, or settle the safe ones together. Every fix says what it did and can be undone.
  "Arrived" and "Left" are on the guest's line.

- The cleaning plan knows who should clean what (spec 08 OPS-2, OPS-9, persona `ops_coordinator`):
  a person for every open clean, with the reason (they usually clean there, they are there that
  day, they are near, they are free), never more than fits in their day and only in the towns
  their crew works in. Choosing somebody on a card saves itself, with an undo. "By cleaner" and
  the cleaner's phone show the day in the best order, with the minutes on the way.

- The inbox reads the message and writes the answer (spec 09 §9.2a, MSG-7 to MSG-13, persona
  `guest_relations`, spec 02). Every guest message is read on arrival by rules in eight languages,
  with no AI key and nothing leaving the deployment: what they ask, what is broken, how urgent it
  is. Under it stands the fact that decides each question (is the room free the night before, who
  arrives that day, what one more night costs, what the guide says) with the answers as buttons,
  and the reply is already written in the guest's language. The most urgent conversation is first.

- What is promised in a reply happens: "yes, 13:00 is fine" sets the hour on the booking, and the
  cleaning plan, the door code and the guest page follow, with Undo. A reported problem becomes a
  repair job in one press, and closing it offers to tell the guest.

- Automatic answers per property, off by default: after the minutes you choose, only questions
  your guide, your hours or your standing answers cover in full. Never money, dates, problems or
  an unhappy guest, twice a day at most, labelled in the thread and stopped by the kill switch.

- Send a reply later (this evening, tomorrow morning, Monday or any hour, in the property's time
  zone); it is held back if the guest writes first. Insert any part of the guide with "/". Unsent
  replies are saved as you type, and colleagues see who is writing.

- Help with the words, with your own Claude key (spec 09 §9.3a, MSG-14 to MSG-18, personas
  `guest_relations` and `org_owner`): in the reply box a model writes a reply from your calendar and
  guide, writes out your notes, changes the tone or translates. It lands in the box with a way back
  and marks every number your facts do not contain; it cannot send. Settings → AI writing checks the
  key, says what leaves (never names, contacts, codes or payments) and records who agreed. A
  self-hosted installation can use its own model server instead.

- Guests' messages in your language, under the original (MSG-18): translated by Chrome or Edge on
  your own computer when they can, so nothing leaves and no key is needed, otherwise by the
  connected model on a click. A reply you had translated keeps your own words beside it, and a draft
  in a language you do not read says what it means.

- Claude and the API know what the inbox knows (spec 04 §4.7a): `read_conversation` gives each open
  question with its fact, the possible answers and the reply already written; `send_message` takes
  a time and is taken back with `cancel_message`; `agree_hours` and `report_problem` keep what a
  reply promises. `@channex-pms/sdk` now has a method for every operation (15 were missing), and a
  refusal (409) is thrown as an error instead of returned as data.

- The stay beside the conversation: hours, who leaves before and arrives after, whether the
  nights around it are free, repairs. The reservation page shows and changes the agreed hours.

- Smart pricing (spec 06 §6.5c, personas `property_manager` and `revenue_manager`, spec 02): a
  price for every future night worked out from the host's own bookings, built in and free. Every
  price explains itself, reason by reason and to the cent (season, weekday, public holiday, pace,
  rooms left, time to arrival, a gap between two stays, the host's own limits). Suggest or
  autopilot, three strategies, a lowest and highest price, a daily limit; hand-set prices are left
  alone; a replay of the last six months as an honest range before anyone switches it on; what it
  earned, counted from bookings; one press to use, one to undo. `/calendar/pricing`.

- The calendar shows what to do (CAL-11 to CAL-14, persona: the host pricing by hand): waiting
  smart prices, public holidays of each listing's country, and nights nobody can book because the
  minimum stay is longer than the gap, each fixed in one press. A night's card lists every price
  it ever had, who set it and when.

- Rooms on the calendar (CAL-12, persona `front_desk`): a row per room, stays that wait for one,
  "Assign" for all of them, drag a guest to a free room or onto another guest to trade, drag an
  end to change the dates of a stay sold here with the old and the new price side by side, keep a
  room off sale with a reason, book straight into a room, lock a room for a guest who asked for
  it. Each with an undo and a reason when it is refused. The month on a phone shows guests, prices
  and tips, for every room type.

- Six more tools for Claude and the API (spec 04 §4.7a): `get_price_suggestions`,
  `explain_price`, `apply_price_suggestions`, `set_smart_pricing`, `assign_room` and
  `change_reservation_dates`, which quotes first and changes only with `confirm`.

- A season can say what it is worth ("+35 %"), and smart pricing uses it at once.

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
  coming back. Nothing is sent: the draft fills the box and a human presses send.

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
