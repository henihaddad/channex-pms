# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) for the public API and plugin interfaces.

## [Unreleased]

### Changed

- Repairs (personas: the operations coordinator and the maintenance technician, spec 02 and 08 §8.8): one is
  given to somebody of the team, who gets a mail about it, or to a company, or to both. Every repair says
  when nobody sleeps in the home, a technician finds their own ones with the address, and a whole house can
  be taken off sale and put back on sale from the same page.

- The console shows each role its own part (personas: everybody who works in it without owning the business,
  spec 02 §2.4a). The menu, the tabs, the settings and the search list the pages that open for whoever is signed
  in, a cleaner starts on the day's cleans and a technician on the repairs, Today and the morning brief list what
  the reader can put right, and no link and no button ends at a refusal. Settings that a role can read and not
  change say so first and read like a page. Where something is closed all the same, the page says that the role
  does not include it and who can change that.

- An invitation says in one sentence what the role sees (persona: the owner-operator, spec 02 §2.2).

- The month calendar shows stays as bars with the guest's name, in the colour of their channel, says why
  a night is closed, and lists who stays below the month (persona: the owner-operator on a phone, spec 02
  and 06 CAL-9). A listing with several room types has a button for each, and a night with rooms left
  stays on sale and says how many. A finger that moves up or down scrolls the page again.

- A conversation opens at its newest message and has the whole screen of a phone, with the name leading
  to the reservation and an open Airbnb request above the messages (persona: guest relations, spec 02 and
  09 §9.1).

- The booking site (persona: the guest, spec 02 and 10 §10.2, §10.3): the storefront's map without streets or
  names gave way to towns as buttons, amenities are in the guest's language, and "See the area on a map"
  opens OpenStreetMap about a kilometre around the place, without a marker.

- Alerts put the way to the fix first, a property's booking site has a tab of its own, and closed nights,
  crews, check-ins and extras say what they are about in fewer words (persona: every console user, spec 02).

- `pnpm showcase` fills the database with every feature at work (persona: whoever tries OTAbridge or
  works on a screen, CONTRIBUTING): ten listings, two weeks of automatic messages and
  autopilot answers behind them, quotes and payment links waiting, online check-ins, cleans with
  photos, owner statements, a double booking to solve. It prints the pages worth opening.

- A quote that was never sent says so in the list, instead of "waiting for the guest" (persona: the
  reservations agent, spec 02).

- Closed nights on the calendar say why, once per stretch instead of in every night, and nights
  closed by a block are hatched in the month view instead of looking booked (persona: every console
  user, spec 02). The list of blocks fits on a phone. The Channels page leads to calendar links for
  every site it cannot connect.

- Messages to guests write "Monday 12 October at 14:00", "€412.50" and a postal address, in the
  language of the template, where they used to show `2026-10-12T14:00:00Z`, `412.5` and a list of
  words (personas: the guest, and guest relations who wrote the template). A reply that still holds
  a `{{variable}}` cannot be sent, and the template picker says when a text has to wait for the
  online check-in.

- Automatic messages (persona: guest relations, spec 02): up to two a day and twelve a stay instead
  of one and four, counting only what a rule sent; a message that says how to get in is never held
  back by those limits; a guest who books late still gets the messages that were due before they
  booked.

- The country of a property can be chosen in its details; it decides whose guests an authority
  wants to hear of (persona: the owner-operator, spec 02).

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

- Updated Next.js (16.4.6), Vite, ws, zod, wrangler and what they bring along to versions without a known
  serious hole; `pnpm audit --audit-level high` finds nothing (persona: the self-hoster, spec 02 and 13 §13.5).

### Fixed

- A cleaner without a signal can say yes to all new cleans at once, and change the language of their page
  (persona: the cleaner, spec 02 and 08 CLN-4). Both ended on an error page. They count on the screen at once now
  and are sent when the signal is back, like everything else there, and a yes to all is a yes to the cleans that
  were on the page and not to one that came later.

- `/book` shows the places of the manager its address names (persona: the guest, spec 02 and 10 §10.3), by the
  short name or the id. Without one it opens only on an installation with a single booking site.

- The tax a channel withholds and the cleaning fee a guest pays reach the owner's statement and the reports
  (personas: the property owner and finance, spec 02 and 17 §17.2). Both were looked up under the wrong number
  and never found, so an owner paid for no tax and an owner who gets the cleaning fee never got it. The next
  draft carries the difference as correction lines, each with its stay. A city tax that the channel collects on
  top and pays itself comes off nothing, on the reservation page either: it was never in the price.

- Prices in currencies without cents or with three places (persona: the owner-operator in Japan or Tunisia,
  spec 02 and 05 BK-9). Adding a listing by hand, from a file or from Airbnb, a price plan that adds a fixed
  amount and the amounts in automatic messages all counted in hundredths: 250 dinars became 25, and 18,000 yen
  1,800,000. Every amount is read in its currency's own places now, a price that cannot be read says so on the
  form instead of becoming 0, and a booking with more places than its currency has is no longer refused.

- The figures behind the reports, the alerts, the reports by e-mail and the check of owner statements against
  the revenue report run by themselves (personas: the owner-operator, the revenue manager and finance, spec 02
  and 11 §11.5). The worker knew how, and its timetable listed none of the four: figures were only as new as the
  last press on *Refresh now*, and no scheduled report was ever sent. They follow within a quarter of an hour
  now and are worked out several times faster, back to the first stay of the last three years. A test fails when
  a job is left off the timetable again, and trouble at one organization holds up none of the others.

- Trouble at one organization holds up nobody else, in every one of the worker's jobs (persona: the operator,
  spec 02 and 04 §4.5). One listing with a time zone that does not exist kept the calendars, the night audit and
  the picture of the day from everybody whose turn came after it. Where something goes wrong it is tried once
  more at the end, then logged with the organization. A hold that cannot be settled keeps no other guest from
  their booking, and what is purged at night is purged kind by kind.

- OTAbridge runs on the Postgres of a hosting provider whose database role is not a superuser, such as RDS or
  Cloud SQL (persona: the operator, spec 02 and docs/install.md). Nobody could sign up there: the role was not
  allowed to take on `pms_app`, and the policies that keep organizations apart held it back as well. The migrate
  step gives it the rights it needs. The database tests pass on such a server.

- A query that fails is written into the log with its statement, code and constraint, and without the values it
  was given (persona: the operator, spec 02 and 13 PRIV-2).

- The self-hosted worker (persona: the operator, spec 02 and docs/operate.md): a job of the night that failed is
  tried again for half an hour, where it used to be lost until the next night. Jobs that are over no longer pile
  up in Redis, some twenty thousand a day. An installation that has run for months is cleared when it starts,
  and a job that is no longer on the timetable leaves it.

- Alerts weigh what is usual (persona: the owner-operator, spec 02 and 11 ALRT-4). A villa with a booking a month
  is no longer told after two weeks that its channel is broken, one cancelled stay is no spike, one bad review no
  trend, and a push that is under way no fault. An owner statement and the report no longer differ because the
  agreement began in the middle of the month, and a stay that changed after its statement went out is a piece of
  news, since the next statement puts it right.

- Pages that look up a guest's stays, reviews or conversations, a listing's photos or its terms no longer read
  the whole table for each of them (migration 0054).

- "Today" is the day where the listings are (personas: everybody who works in the console, the owner and the
  guest, spec 02 and 11 §11.5). Much of the app went by the day in London. In New York tomorrow began at seven
  in the evening: the front page turned to the next day, tonight got no suggested price any more, a night booked
  twice was no longer reported on its last evening and a promo code ended before its own was over. In Tokyo the
  new day began at nine in the morning. What is about one listing goes by the day there now. Pages about several
  go by the day at most of them, and the front page says when some are on another one. Bookings, cancellations
  and payments count on the day they happened at the listing, and the bookings that come along with a newly
  connected channel on the day they were made.

- *Cancelled this week* lists what was cancelled in the last seven days (persona: the reservations agent,
  spec 02 and 08 §8.1). It listed the cancelled stays that had been booked in the last seven days.

- The installation starts again (persona: whoever runs OTAbridge themselves, spec 02, 04 §4.8 and 12 §12.4).
  `docker compose up` and `pnpm infra:up` pulled MinIO, which is no longer published where they looked, and
  stopped there. Nothing ever stored a file in it, so it is gone. Compose says which key is missing instead of
  starting an app that answers every page with an error, `/api/health` is only well when the app is set up and
  its database answers, and a checkout that somebody has worked in can be built as an image too.

- A restored backup is a database that the app can work with (persona: whoever runs OTAbridge themselves,
  spec 02 and 12 §12.8, NFR-6). A backup carries no rights, so on a new server every page ended at a role that
  did not exist. `scripts/restore.sh` gives the rights back, takes archives read by newer Postgres clients, and
  leaves nothing behind when an archive is damaged. Without `DATABASE_URL`, it and `scripts/backup.sh` work on
  the Compose installation, whose database cannot be reached from outside.

- The weekly load test measures the app (persona: whoever works on OTAbridge, CONTRIBUTING, spec 13 §13.7).
  Its tenant was refused, its session was never sent, its listing took no bookings and its dates had passed, so
  what it measured was how fast the app says no.

- The booking site of a manager with many listings opens several times faster (persona: the guest, spec 02 and
  10 §10.3): it asked the database six questions for every listing, and asks seven for all of them now. Days
  between two dates, the day at a place and amounts of money are computed faster everywhere.

- The inbox no longer says that automation is paused on a conversation whose answer from the autopilot is
  about to leave (persona: guest relations, spec 02 and 09 AP-5).

- A click on a night of the calendar could take the same night of the listings below it as well, because the
  page scrolled to the grid under the pointer, and a price typed then was set for all of them (personas: the
  owner-operator and the revenue manager, spec 02 and 06 CAL-2). A click takes one night of one listing.

- The price history of a night follows the calendar while it is open (persona: the revenue manager, spec 02
  and 06 CAL-8). Opened right after a save it could miss a part of that save.

- A restart of the database stopped the worker of a self-hosted installation, and with it every sync and
  every mail until somebody started it again (persona: whoever runs OTAbridge themselves, spec 02 and
  13 §13.6). It goes on now with new connections.

- A console page that refuses somebody or doesn't exist had two main parts, one inside of the other, and a
  screen reader offered both (persona: whoever works in the console with a screen reader, spec 13 §13.8).
  There is one now.

- Five links on *Pricing & availability* looked like plain text (persona: the owner-operator, spec 02 and 06).

- One mistyped code at the second step ended the sign-in, with a message that it had taken too long (persona:
  everybody who signs in, spec 02 §2.6). The next code can be typed now, and five wrong ones in a row close the
  second step for a quarter of an hour. The entry in the authenticator app is called OTAbridge.

- A repair that was to be billed to the owner never reached a statement, although their portal said so
  (personas: finance and the property owner, spec 02 and 08 §8.8). Ticking the box before the repair was done
  made no expense, and neither did ticking it afterwards. The cost disappeared with the next save, and was
  read with two decimals whatever the currency. The cost stays now, and once the repair is done it becomes
  one expense that waits for approval, where the agreement lets the owner pay for repairs.

- The repairs page refused the technician it was made for, and no screen could give a repair to anybody
  (persona: the maintenance technician, spec 02 and 08 §8.8).

- A right to one's own rows opens only what narrows to them (personas: the cleaner, the maintenance
  technician, the viewer and the property owner, spec 02 §2.4, RBAC-10). Handlers that never applied that
  filter answered it like a full right; they refuse it now, and those made for it (the cleaner's day, the
  calendar, the portal) say so where they declare their permission. A report that lists bookings or
  statements takes the right to read those, a schedule the right to export, and closing an alert for everybody
  more than looking at the numbers (spec 11 §11.3, §11.4).

- Somebody who works for two organizations was kept in the first: "Switch organization" led to a page
  without a choice (persona: the reservations agent of two houses, spec 02 §2.4a). The account menu lists the
  organizations now, and a cleaner finds the other hosts at the foot of their page.

- Every way in asks for the second factor of whoever has switched one on, and leads to where they were
  going (personas: the owner-operator, the property owner, spec 02 §2.6, RBAC-12). An invitation says who it
  is from, for which address and as what, and one that is over says so at once. Somebody who has an account
  accepts it and signs in as always, instead of being asked for a password that was then ignored, and the
  console opens in the organization they joined.

- A sign-in link for the console that had run out led to the property owners' sign-in page (persona:
  everybody who works in the console, spec 02 §2.6). It leads to the page that sends a new one.

- An `org_admin` could make and remove owners of the organization, which the spec keeps for its owners
  (persona: the owner-operator, spec 02 §2.2, RBAC-11). The role "Property owner" is no longer offered on
  the team page: given there it opened nothing. A property owner gets access on their own page.

- A budget was saved with two decimals whatever the currency of the listing, so a budget in Tunisian dinars
  was ten times too small and one in yen a hundred times too large (persona: the portfolio manager, spec 02
  and 11 §11.2).

- A self-hosted installation closed its own console fourteen days after sign-up (persona: whoever runs
  OTAbridge themselves, spec 02 and 12 "Parity guarantee"): "Your trial has ended. Choose a plan to
  continue", on an installation that has no plans, so there was no way back in. Trials count and end on
  the hosted service only, and an installation that is closed already opens again with the update. On the
  hosted service a closed console leads to the billing page instead of "You don't have access to this
  page".

- Nobody could leave the platform (persona: the owner-operator, spec 02 §2.4 and 12 §12.3): no role held
  the right to press the button, so it ended in an error for everybody, and what it announced was not
  built. The console would have stayed open, the channels would have gone on selling, and there was no
  way to "come back" before everything was deleted. The owner of the organization can leave now.
  Everything keeps working for thirty days, every page says until when, the export is made at once,
  *Settings → Billing* names the channels that are still connected, and "Stay with OTAbridge" takes it
  back until the last day.

- The self-hosted worker knew no processor but Stripe (personas: finance and whoever runs OTAbridge
  themselves, spec 02, ADR-0014). With Whop, or with none, it worked with the stand-in of development,
  which says yes to everything: refunds, instalments and invoices were written down as paid, and owner
  payouts as on their way, with nobody having sent anything. It follows the same keys as the app now, and
  without a processor it says that no money can be moved.

- The quick start never reached the database it had just started (persona: whoever tries OTAbridge or
  works on a screen, CONTRIBUTING). Nothing read the `.env` it asks for, Turborepo kept the settings of the
  shell from the app and the worker as well, and no step made the tables: each of the two ran on an
  empty database of its own, and the worker failed at everything. `pnpm dev`, `pnpm db:migrate` and
  `pnpm showcase` read `.env` now. In development every page of the console reported an error of its
  frame, and *More channels* showed an error page where Channex's own screen opens.

- A reservations list with a view that does not exist shows everything, instead of the name of a missing
  text (persona: the reservations agent, spec 02).

- Nights that are over no longer count as refused by the channels (persona: the operator who reads Sync
  health, spec 02 and 05 §5.4.1, §5.4.5). A channel that was activated or resumed, a new rate plan or a
  forced resync queued the whole calendar, the nights behind us with it. No channel takes those, so they
  stayed on Today, Sync health and the alerts for good, and a listing whose first push came after
  midnight never went live. They are left alone now, and the ones that count today are settled with the next
  push of their listing. Setting a listing up again no longer stops because its calendar was sent before.

- Owner statements took too much, too little or nothing at all when something came in late (personas: the
  property owner and finance, spec 02 and 17 §17.2, §17.4):
  - a night that was cancelled or changed in price after its statement had gone out was taken back at its
    full price, so the owner paid for the channel's fee and the manager's commission on it, and a second
    change of the same night was dropped without a word;
  - a guaranteed rent came out too low by what the channel had kept;
  - an amount below the minimum payout was "carried forward" and never reached another statement, and
    neither did a statement that ended below zero;
  - an expense approved after the statement of its month was never billed, and a stay that came in late for
    a month that was closed was never paid to the owner.

  The next draft puts all of it right, also for statements that have gone out already: look at it before
  you approve it. Each correction is one line for each stay, with its reason. Migration
  `0051_owner_adjustments`.

- An owner who questioned a statement was never answered: the box to write in was switched off (personas:
  the property owner and the portfolio manager, spec 02 and 17 PORT-2). The answer goes out by mail now and stands on
  the statement's page, for both.

- In the portal an owner of a whole house *and* of one flat in a building saw the stays in every flat of that
  building; closed nights, issues and reviews were never narrowed to their flat; and a former owner went
  on seeing the stays of a home that had changed hands (persona: the property owner, spec 02 and 17 PORT-1). What is
  theirs is decided in one place now, agreement by agreement and day by day. Reviews that Airbnb still
  hides are not shown before Airbnb shows them.

- Nights an owner kept for themselves closed the first flat of the building, whoever it belonged to, and
  were refused as soon as any flat was booked on them (persona: the property owner, spec 02 and 17 PORT-3).

- When approved statements go out by themselves at night, one refused mail no longer holds back every
  statement after it (persona: finance, spec 02 and 17 STMT-5).

- "Suggest routing" placed every home and every crew in the middle of Lisbon, whatever their address, and gave
  cleans that were somebody's to somebody else (persona: the operations coordinator, spec 02 and 08 OPS-2). It
  goes by each home's place on the map now, plans with cleaners who have only a link, asks nobody again
  for a clean they declined, and shows the order on the board and to the cleaner. Migration
  `0052_crew_start` takes the prefilled Lisbon coordinates off the crews.

- The booking site (persona: the guest, spec 02 and 10 §10.2): a house for ten could not be booked there for
  eight, because the page offered six adults at most; a press on a free night often led to "nothing is
  available", because of a minimum stay nobody had mentioned; a phone showed only the first photo of a
  place; and a mistyped date in the address ended on an error page.

- The file of a report asks for the right to read that report as well as for the right to export, as the
  spec always said (persona: `org_admin`, spec 02 and 11 §11.3). None of the built-in roles could export
  what it may not read, so nobody loses anything.

- Opening *Payouts* or the Airbnb import asked for the password and then led somewhere else instead of to the
  page (persona: finance, spec 02 §2.6). Channels and Sync health no longer say that every night matches
  before anything was compared (persona: the operator who reads Sync health, spec 05 CX-8).

- French dates say "1er janvier", French texts use one word for a listing instead of four, 28 Arabic
  counts have their plural forms, and numbers, phone numbers and texts typed on an Arabic screen no longer read
  backwards (persona: everybody who reads French or Arabic, spec 13 §13.8). The billing page writes its
  dates out.

- A guest's question left *Needs reply*, and its response clock stopped, as soon as an automatic message
  went out after it, even "we have your message" (persona: guest relations, spec 02 and 09 AUTO-3c).
  Nobody was asked to answer any more. What a rule sends at its hour is no answer now: the conversation
  waits, the list shows the guest's words instead of ours, and the phone rings. The number beside *Inbox*
  counts the guests who wait; it counted unread messages. Migration `0050_conversations_closed_at`
  brings back the questions of the last two days that had been hidden this way.

- An Airbnb request to book showed the day of arrival as its deadline, often weeks away, although Airbnb
  drops it after 24 hours (persona: the reservations agent, spec 02 and 09 §9.2). Requests now say until
  when they can be answered on the home's own clock, whether the nights are free, what the host would
  receive with its currency, what the guest wrote, and what each answer does. No reason for declining is
  picked in advance: "Dates not available" makes Airbnb keep those nights closed. "Cancel booking" on a
  change is called what it is, withdrawing the change. A pre-approval can keep the nights off Instant Book.

- The alert about empty nights counted eight nights as "the next 7" and warned about nights nobody could
  book: the owner's stay, a night closed by another calendar, the floors of a villa sold as a whole
  (persona: the revenue manager, spec 02 and 11 ALRT-3).

- On a phone the language could not be changed, because its menu is only in the header of the desktop
  (persona: everybody who works from a phone, spec 02); it is in the account menu now. The logo in the
  phone's menu is painted again. The cleaner app could not be installed as an app: no page named its
  manifest, and it had no icons (persona: the cleaner, spec 02).

- The receipt of an owner's expense was never kept, only its file name, although the owner was told
  "receipt attached" (personas: finance and the property owner, spec 02 and 17 §17.3). It is kept now,
  a photo or a PDF, can be added later, and the owner opens it beside the line of their statement.
  A new expense that differs from the agreement says so in the form instead of failing, and its
  amount follows the currency of the property.

- On a phone, seven pages were wider than the screen (Financials, Payment rules, Expenses, Reports,
  Guests, Team & roles, Blocks), card buttons covered the title beside them, and short tables showed
  two of their columns (persona: everybody who works from a phone, spec 02 and 13 §13.8). Rows are
  small cards there now.

- An address that was cut off or mistyped answered with a server error instead of "this page doesn't
  exist", and the booking site said "You are booked" for a booking that does not exist (personas: the
  guest and the team, spec 02). The booking site can be linked by the organization's own name
  (`/book?org=casa-atlantico`).

- Alerts were always in English, and an open one kept the text of the day it was raised: on Monday it
  still spoke of last week's empty nights (persona: the property manager, spec 02 and 11 §11.4). Every
  reader now gets them in their language, and they say how things are today.

- The hours of a door code and the timeline of a reservation were shown in UTC instead of on the clock
  of the home: a code that opens at 15:00 in Paris read "from 14:00" (personas: guest relations and the
  front desk, spec 02 and 08 §8.2).

- Searching the reservations by e-mail address never found anything (persona: the reservations agent,
  spec 02 and 08 §8.1). The search now takes a part of a guest's name, or a whole e-mail address or
  phone number, whatever the channel wrote on the booking.

- Exports: a guest's name that begins like a formula is no longer run by Excel, and amounts in
  currencies with no or three decimals are written right (persona: finance, spec 02 and 08 §8.1).

- What owners are to be paid was listed statement by statement instead of added up (persona: finance,
  spec 02). In Arabic, arrows between two dates point the way the line runs.

- Mails to the team always came in English, whatever language somebody read the console in (personas:
  everybody of the team, spec 02 and 13 §13.8): the language chosen in the header stayed in the browser,
  sign-up did not keep it and an invitation set English. The account now keeps the language somebody
  signs up, accepts an invitation or signs in with, and the one they choose later. Invitations and
  refusals ("those nights are taken") come in the language on the screen as well when the browser
  decides it, not only once it was picked in the header.

- The menu shows which section a page belongs to also where the page has an address of its own, such
  as Reviews in the Inbox (persona: every console user, spec 02). The alert about a channel without
  bookings no longer names the host's own booking site, which has no connection that could break. On the
  Today page in Arabic, lines that begin with a Latin name read in the right order.

- The nightly comparison with the channels called every night different, because Channex also
  answers with the rules nobody set (`max_stay: 0`) and with two minimum stays for our one (personas:
  the revenue manager and the operator who reads Sync health, spec 02 and 05 §5.4.6). Sync health
  showed a whole calendar of drifted nights, the alert about it was raised for every listing, and the
  next change of one price sent them all again. Only real differences count now, and they are sent
  again at once instead of waiting for the next change.

- A maximum stay could never be taken away again (persona: the revenue manager, spec 02 and 06 §6.4):
  the calendar ignored the emptied field, the form for future nights announced the change and made
  none, and the API stored nothing for the `null` it promised to read as "clear". Undoing the first
  minimum or maximum stay of a night left an empty value, which Channex refuses, so that night was
  stuck from then on. A cleared rule is now stored and sent as what it means. Importing an Airbnb
  listing onto an existing property moves the rate plans that follow its base plan too.

- A clean that somebody had accepted or started could not be given to anybody else, and nobody told a
  cleaner that a clean was theirs, only when it moved or was cancelled (personas: the operations
  coordinator and the cleaner, spec 02 and 08 §8.6). Both people hear about it now. The mail about a
  moved clean no longer says "to 23:59" when nobody arrives that day.

- The photos of the cleaner app were never sent: only their file name and size were kept. They are
  uploaded now, wait on the phone while there is no signal, and stand on the page of the clean and
  with the issue they belong to (personas: the cleaner and the operations coordinator, 08 §8.7,
  OPS-8). Two quick taps no longer undo each other, and the app shows how to get in, as the spec
  always said.

- Once somebody had opened the cleaner app, the phone went on keeping a copy of every page of the
  console it showed (persona: every console user, spec 02). Only the cleaners' own pages are kept
  now, and the old copies are thrown away.

- "Thank you for booking" went only to guests who arrive within two weeks, nobody was told that their
  booking for next month was cancelled, and a message set for a month before arrival or a week after
  check-out never went out (personas: guest relations and the guest, spec 02 and 09 §9.5). Rules
  reach as far as they say now.

- A template that was archived kept its name for good, so a new text of that name could not be saved;
  giving one language of a message a new name cut the other languages off from the rule that sends
  them; and archiving the text of a rule made it fail for every guest without a word (persona: guest
  relations, spec 02 and 09 §9.3; migration `0043_template_names`). A phone number in an Arabic
  message is the right way round.

- The checkout of the booking site (personas: the guest who books direct, and finance; spec 10 §10.2
  and §10.4). Two guests who pressed at the same moment could both get the last room; a card was
  charged before anybody looked whether the room of an expired hold was still free; the booking took
  the night's prices from the calendar of that moment instead of the ones the guest had agreed to;
  and money that arrived on a payment page half an hour late, or while the booking failed, was
  taken without a booking and without a word. The guest who is second is told so now, nobody pays
  for a room that is gone, the price is the one that was shown, and late money becomes the booking
  or, when the nights are taken, a notice to finance.

- A booking made on the site reached the channels only with the worker's next round, up to a minute
  later, on the hosted service (persona: the owner-operator, spec 02). It goes out at once now. The
  confirmation mail is right in currencies without cents, and what is due now is in the guest's
  language.

- Payment rules never collected anything (personas: finance and the owner-operator, spec 10 §10.4b).
  The daily run stopped with an error at the first instalment that was due, so no balance was ever
  charged; one refused card gave an instalment up although six tries were promised; an instalment
  whose day had already passed when the guest booked was dropped, and so was the part of a rule at
  booking that the checkout did not take. Instalments are collected every day now, and follow the
  bill and the dates of the stay.

- Money that goes back to a guest (personas: finance, the owner-operator and the guest, spec 02 and
  08 §8.9). A refund by the team sent nothing: it only marked the payment, and what the guest owed
  went up by twice the sum. It goes back through the payment service now, whole or in part, or is
  written down when somebody gave it back by hand. A guest who cancelled got only their first card
  payment back, extras and city tax stayed on the bill, and a refund that failed was silent. All
  their cards are refunded, the bill is put right, and finance hears of what is left to do by hand.
  The team's cancellation charges the fee of the home's own policy instead of a fixed one, says what
  goes back before the button is pressed, and can leave the fee out.

- A new payment rule was lost when "Save" asked for the password; it is asked before the form opens
  now, and fixed amounts are right in currencies without cents or with three decimals (persona:
  finance, spec 02). On a direct stay what was charged on top is part of the total.

- What a guest owes was worked out in six ways that disagreed (personas: everybody who asks a guest
  for money, and the guest). Airbnb stays looked unpaid, because Channex leaves open who collected
  them; the guest's page asked again for nights that the channel had already taken; Financials
  missed stays to come and counted nights a channel had been paid for. There is one rule now, in
  every list, report, message and page, and a guest who is owed something is shown as such.

- A guest who had booked on a channel could "cancel" on our page for them. Only our copy of the
  booking went and its nights opened again, while the channel still expected the guest. The page
  sends them to the channel now (persona: the property manager, spec 02).

- Whoever books on the booking site is written to in their own language (persona: the guest). Every
  online booking was filed as English, whatever the page or the browser said.

- After "Confirm it is you" the page says that nothing has been done yet and the button has to be
  pressed again; it looked as if the refund or the payout had gone out (persona: finance).

- A rate plan 10% under its parent was shown as "−1000%" on the pricing page and in the calendar
  settings, and in Arabic the minus stood behind the number (persona: the property manager,
  spec 02).

- A change of a price or a free night could stay here and never reach the channels (persona: the
  owner-operator, spec 02). When two changes of a listing fell within the same three seconds and the
  first was already on its way, nothing told the worker about the second: a booked night could stay
  open on the other channels until the next change or the nightly check. Every change is told by
  itself now, and a sweep looks every five minutes for anything that still waits. The same rule kept
  the second booking of a minute from pricing its listing again.

- A self-hosted worker did not take most of what the application asked of it (persona: the operator
  who hosts it, spec 02). BullMQ refuses a job id unless it holds no colon or two of them, most kinds
  of events had one or more than two, and the refusal was swallowed: a booking from one channel did
  not close its nights on the others or plan its clean, webhooks were not read, answers to booking
  requests did not reach Airbnb. Refusals are logged now, and an event that is refused again and
  again no longer holds up the others. The hosted service was not affected. After the update such a
  worker first catches up on everything that waited; notices older than two days are not mailed.

- "Pay the owner" was never carried out (persona: finance, spec 02): the worker did not know the
  event, so payouts and recorded bank transfers stayed "pending". They run within seconds, and an
  hourly sweep finds the ones that were missed: transfers somebody recorded are marked paid on the day
  they were recorded, and an automatic one that was asked for more than two days ago is not sent but
  handed back. Finance gets a mail when a payout fails, and the reason is in their language.

- A booking a channel sent for a room that is not assigned here is told to the team by mail at once
  (persona: the property manager, spec 02). Its nights stay open for other guests until it has a
  room, and only the Today page said so.

- A clean could be gone for good (persona: the operations coordinator, spec 02). When somebody booked
  the day the guests leave and cancelled again, the clean after those guests did not come back,
  because the cancelled task stood in its way. A unit has one clean a day now: it stays the same task
  with the same person when the next arrival comes or goes, and they are told of the new deadline.
  Every home is also planned again once a night (migration `0039_live_cleans`).

- Moving one stay to another room set the start of every clean of the house to 10:00, whatever its
  check-out time (persona: the operations coordinator, spec 02).

- A card added on the payment processor's own page was not saved: going back to the billing page undid
  it (persona: the owner-operator, spec 02).

- Channels showed the booking site as a broken channel, "Other · Needs attention · Assign rooms", and
  counted its rooms as not assigned; a property listed "Direct" twice (persona: the property manager,
  spec 02). A connected Expedia or Vrbo says what it does instead of how to connect it.

- Availability is worked out in one place now. Until December 2026 a cancelled booking could open a
  night the owner stays in, or one that was closed for maintenance, on every channel (persona: the
  owner-operator, spec 02).

- Dates in Arabic read "from ← to" in the direction of the text, and names in Latin letters no
  longer jump to the other side of a line (persona: every console user, spec 02).

- The booking site compared itself with channel prices that were only planned. It now compares with
  what the channel was really sent, says so in words instead of a struck price, and claims nothing
  for a week or more, where a channel may give a discount of its own (persona: the guest, spec 02).

- French texts no longer break a line before a colon, a question mark or a closing guillemet
  (persona: every console user, spec 02).

- Guests without an email address and a phone number were merged with every other guest of the same
  surname, so one guest's name and language could appear on somebody else's booking (persona: the
  reservations agent, spec 02). They are recognised within one booking only now.

- Automation (persona: guest relations, spec 02): an automatic answer to an inquiry or to a message
  outside office hours could reach the guest with a raw `{{variable}}` in it when that variable had
  no value. It is not sent any more, and the run says which one was missing. Reasons in the run list
  are in the reader's language.

- Suggested replies read Arabic questions with a hamza as two words and missed them (persona: guest
  relations, spec 02).

- Date fields have the height of the other fields and show their hint and their error; on a phone the
  open tab of a section is scrolled into view (persona: every console user, spec 02).

- Inbox (persona: guest relations, spec 02): a conversation marked "no reply needed" opens again
  when the guest writes; our own messages no longer appear twice when the channel sends them back;
  photos and files a guest attached are listed with the message; the note that the automation
  stepped aside appears only when there was an automatic message; the first conversation opens by
  itself on a computer; in Arabic, a guest's English sentence reads in its own direction.

- Messages that the console recorded for a colleague (a changed cleaning job, a disputed
  statement, an owner's stay) were written to a queue nobody read. They are delivered now.

- The set-up card on the front page, the Airbnb import page and the note about who has seen a
  guest's contact details showed the name of a label instead of its text ("onboarding.progress"). A test
  now fails when a label that needs a number is read without one, or is missing in French or Arabic
  (persona: every console user, spec 02).

- The front page no longer says the same thing twice (persona: every console user, spec 02): low
  occupancy alerts that Opportunities covers, and alerts about a row already under "Needs you",
  are left out, and Activity lists bookings and changes only. Channels read "Airbnb" and
  "Booking.com" everywhere instead of the provider's codes. On a phone, a section's front page
  has no empty strip above its tabs.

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

- **Your account** (account menu; personas: everybody who signs in, spec 02 §2.6a). A new password, two-step
  sign-in with an authenticator app and eight recovery codes, and the list of the devices one is signed in on,
  each of which can be signed out from there. Every change that matters sends a mail. "Forgot?" sends a link
  that leads to choosing a new password, and the team page says who has two-step sign-in.

- Month end for owners (personas: finance and the portfolio manager, spec 02 and 17 §17.1, §17.2): approve
  every draft without a flag in one press and send them all in a second one; a statement as a proper PDF in
  the owner's language (English or French), attached to the mail; a line written by hand, on a draft or for
  the next statement; and an agreement form that shows only the fields that matter, starts from the terms in
  force and says what a month would leave the owner while the terms are typed.

- The owner portal (persona: the property owner, spec 02 and 17 §17.5): a month calendar for each home on
  which two taps keep nights for themselves, and one press gives them back; their agreement in plain
  sentences; and the same statement as the manager's, down to the receipt.

- The booking site (persona: the guest, spec 02 and 10 §10.2, §10.3): all photos to swipe through; a calendar of
  prices on which two taps pick a stay, out of days that can really be booked; the nearest free dates
  when the wished ones are gone; and on a phone the price at the bottom of the page and the total above the
  payment form. On the page of their stay guests copy the Wi-Fi password, call the emergency number and see
  what is still to pay with one press.

- *Transactions* can be narrowed to a month, a listing and a kind, adds up what came in and went out, and
  exports the same rows (persona: finance, spec 02 and 11 FIN-6). Financials names guests, owners and homes
  instead of reservation codes.

- An open Airbnb request stands near the top of *Today* and of the morning brief, with the hour until which
  it can be answered (personas: the reservations agent and the owner-operator, spec 02 and 11 §11.2).

- **OTAbridge on the phone** (Today → On your phone, spec 09 §9.13; personas: the owner-operator, the
  property manager, guest relations, the operations coordinator, and the cleaner). The console, the
  cleaner app and each cleaner's page can be put on the Home Screen, and ring there: for new bookings,
  changes and cancellations, guests who wait, Airbnb requests with the hour until which they can be
  answered, and everything the team gets a mail about. Until now nobody was told about a booking or a
  guest's message at all. It rings only when somebody is needed: not for a "thank you", not for what
  the autopilot has answered or a colleague takes care of, and not in quiet hours unless a guest is in
  the home or arrives today. Each person chooses what rings and whether names may stand on a locked
  screen, and sees what stayed silent and why. What is sent is encrypted for that one browser. A code
  to scan hands the console, or their link, to a phone. Nothing to configure (`VAPID_PRIVATE_KEY` is
  optional). Migration `0049_phones`.

- **Morning brief** (personas: the owner-operator, the property manager and the operations coordinator,
  spec 02 and 11 §11.2a): one e-mail a day with what waits for you, who comes and goes, the cleaning, the
  new bookings and what was done without you, at the hour and on the days each person chooses, in their
  language. It comes only when there is something to say, shows only what its reader may see in the
  console, and never names a guest. *Today → Morning brief* shows this morning's before you start
  it. The Today page also lists cleans of today and tomorrow that nobody is down for.

- **Price history on the calendar** (spec 06 CAL-8; personas: the revenue manager, and the
  owner-operator who wonders why a price moved). For every night: who or what changed it, when, what
  it was and what it became, whether the channels have the price it holds now, the last prices as a
  line, and one press to put an old price back. From the panel, the menu, the key `H` and the phone.
  Smart pricing, bulk changes, undo, price imports and plans that follow another are in it too;
  before, only an endpoint existed and it missed all of those. API and assistant tool
  `get_price_history` (`GET /api/v1/ari/history`, which answers in this new form and needs
  `ari:read` instead of `audit:read`), SDK `pricing.history`. Kept for thirteen months. Migration
  `0045_price_history`.

- **Cleaners without an account** (Operations → Cleaners, spec 08 §8.7a; personas: the cleaner, and
  the owner-operator or operations coordinator who hands out the work). Whoever cleans gets a
  personal link by WhatsApp, SMS or e-mail, with no app and no password: their jobs, how to get in
  from the day before, *I'll do it* or *I can't*, the list with photos, what is running out and what
  is broken, in English, French, Spanish, Portuguese or Arabic. It goes on working without a signal
  and sends everything later. *Who cleans what* names the regular cleaner of each home, so new cleans
  are theirs by themselves; one mail in the evening lists tomorrow, and a calendar feed puts the jobs
  into their phone. Every clean has a page of its own for the team, with the photos, who said no and
  why, and a note for the cleaner. API and assistant tools: `list_cleans`, `assign_clean`,
  `list_cleaners`; the SDK has `cleans.list`, `cleans.assign` and `cleans.cleaners`. Migration
  `0044_cleaning_links`.

- Ready-made messages (personas: the owner-operator and guest relations, spec 02; spec 09 §9.5a): the
  eight messages nearly every host ends up writing, from "thank you for booking" to the goodbye, in
  five languages and with a switch each or one for all. Each is shown as the guest of a listing would
  read it, and the page names what is not written down yet, at which listing, with a link to write it.
  A rule can be set for the morning after arrival.

- The template page (persona: guest relations, spec 02; spec 09 §9.3) lists a message once with all
  its languages and what sends it, and shows what a guest will read while the text is typed. Values
  are put in by a button, texts can be edited at last, and words between `[[` and `]]` are left out
  where what they mention is not known.

- Quotes (personas: the owner-operator, reservations and the guest, spec 02 and 10 §10.5b). Give one
  guest a price for their stay, by mail or by a link you pass on yourself. The form starts from your
  own direct price, says which of your rules the stay breaks without standing in the way, and names
  the homes that are free when the one you picked is not. The dates can be kept free until the offer
  ends, on every channel and with the guest's name on your calendar. Price, dates and time can
  still be changed after it was sent, under the same link, and the guest books in the ordinary
  checkout, also when the listing has no booking site. You see when it was opened, the guest is
  reminded once, and what ends today is on the front page. In the API and for assistants:
  `list_quotes`, `create_quote`, `update_quote`.

- Payment links (personas: reservations, finance, the owner-operator and the guest, spec 02 and
  10 §10.4c). Ask a guest for everything that is open, a part of it, or something new that goes on
  the bill, and see the message in their language before it goes. The link asks for what is open at
  the moment it is paid, shows when it was sent, opened and paid, reminds once and then tells you.
  A guest who has it open on two tabs pays once, and both say so.
  Instalments of the payment rules ask for themselves the same way, also for reservations your team
  makes, and guests can pay what is open from their own page, where they see what comes next.
  `{{stay.pay}}` puts the link into your own messages, which then only go to guests who still owe
  something. In the API and for assistants: `list_payment_requests`, `request_payment`, and `askByRules` when a
  reservation is made.

- **Calendar links** (spec 06 §6.7a; personas: the owner-operator who also sells on a site without
  a connection, and the reservations agent). *Channels → Calendar links* reads the calendar of any
  site that shares one, every ten minutes, and gives that site a calendar of ours without its own
  nights in it. Before anything is saved the page says what would happen: how many stays close
  their nights, how many are on the calendar already, and who wants nights that are taken. A
  calendar that cannot be read, arrives incomplete or is suddenly empty never opens a night; the
  team hears of it, and the page says what is wrong and what to do on that site. Guests who booked
  there are on the portfolio calendar and leave a flat to clean. New API operations and MCP tools:
  `list_calendar_links`, `add_calendar_link`.

- **Combined listings** (spec 06 §6.7b; personas: the owner-operator who rents out a house whole and
  by the floor, and the property manager of a guesthouse with a family suite). A stay in the whole
  closes its parts and a stay in any part closes the whole, on every channel. The page says which
  nights would close, and which double bookings nobody could see until now, before it is saved.
  New API operations and MCP tools: `list_combined_listings`, `set_combined_listing`.

- **Double bookings and a way out** (spec 08 §8.11a; personas: the owner-operator on the worst
  morning of their year, and the reservations agent). Two stays in one bed are looked for after
  every booking and every calendar reading, across channels, linked calendars, closed nights and
  combined listings, and the team hears of each once. *Reservations → Double bookings* says who came
  last and which of the host's other homes are free on all of their nights, keeps one free while
  they decide, opens the conversation with a letter in the guest's language, makes the booking there
  at the price they agreed to, and ends the stay here without a fee. Nothing is sent by itself. New
  API operation and MCP tool: `list_double_bookings`.

- **Prices on each channel** (spec 06 §6.6a; personas: the owner-operator and the revenue manager).
  *Channels → Prices* shows what every channel keeps, measured on the account's own bookings, what
  is added there, and who gets which part of a typical night. One button adds exactly enough to
  keep the host's price: 15.5 % of a raised price takes 18.35 %, not 15.5 %. The percentage is now
  really sent to the channel; the page says "On Airbnb since 18 Dec" only once the channel has it,
  shows a refusal in the channel's own words, and has an undo. A markup typed before it could be
  sent is never sent by itself, because it may already stand in the channel's extranet. New API
  operations and MCP tools: `get_channel_prices`, `set_channel_markup`.

- **Discounts for guests who book direct** (spec 10 BE-12; personas: the owner-operator and the
  guest). A week or more, a month or more, early bird and last minute count on the booking site now;
  they used to be saved and change nothing. A stay gets the largest one it earns, never the sum, and
  a promo code worth less is not used up. The card, the booking panel, checkout and the
  confirmation name the discount and show the price before it.

- **Online check-in** (spec 10 §10.6a; personas: the owner-operator who does the paperwork, the
  reservations agent and the guest). Guests say when they arrive, who comes and what the country of
  the listing wants to know, and sign the house rules, on the page of their stay: one question set
  for each person, checked like the authority checks it, nothing lost when they stop halfway.
  Portugal (SIBA), Spain (SES.Hospedajes) and Italy (Alloggiati Web) give the host the authority's
  own file to upload, France the police form to sign. *Reservations → Online check-in* shows first
  what has to be reported and until when, then who arrives and what is missing; the link goes out
  with one click or by itself, a week and a day before. The door code, and every message that says
  how to get in, can wait until the guest is done and goes out the moment they are. The answers are
  deleted when the law says so, a copy of a passport is never asked for, and of guests from Airbnb
  only what its rules since November 2026 allow. New API operations and MCP tools: `get_check_in`,
  `send_check_in_link`, `let_guest_in`, `list_registrations`, `mark_registration_sent`; `get_today`
  counts the stays to report; new template variable `{{stay.check_in}}`.

- **Extras around a stay** (spec 10 §10.5a; personas: the owner-operator, the property manager and
  the guest). An earlier check-in, a later check-out and extra nights, offered only when they can be
  kept: worked out from the calendar, the other guests' hours and the time a clean takes, with the
  price including taxes, and with the reason when it is not possible. Each is off, asks the host
  first, or is agreed right away. A yes moves the clean and tells the cleaner, gives the door code its
  new hours, puts the price on the bill, takes a night off sale that could no longer be cleaned for,
  and writes to the guest in their language. *Reservations → Extras* has the settings with a preview
  of the next guests, the open requests checked against the calendar, and two switches that tell
  guests before they arrive and before they leave. The team can give any of it from the reservation
  or the conversation, at another price or for free. The autopilot answers "can we check in early?"
  with the hours that are really free. The host's own extras can be changed, described and set to
  "Ask me first". New API operations and MCP tools: `get_stay_extras`, `add_stay_extra`,
  `list_extra_requests`, `answer_extra_request`; new template variables `{{stay.offers}}` and
  `{{stay.page}}` and the automation trigger *Before departure*.

- **Inbox autopilot** (spec 09 §9.11; personas: guest relations, the property manager, and the
  owner-operator who is asleep). It answers what the guest guide already answers (Wi-Fi, parking,
  times, the way in, house rules and ten more topics, in English, French, Spanish, Portuguese and
  Arabic), only when it understands every word of the message, and leaves the rest to the team with
  the reason in one sentence. Three steps: off, writes drafts, answers on its own. *Inbox →
  Autopilot* shows what it would have done with last month's real messages, reads any sentence the
  host tries, and lists what guests asked that is written nowhere. In a conversation, an answer
  waits a few minutes with *Send now*, *Change it* and *Don't send*; "That was wrong" keeps it out.
  A reported problem opens a maintenance issue and tells the guest at once; "we just left" shows
  *Guests left* on the turnover board and in the cleaner's app. No language model is involved. New
  API operations and MCP tools: `get_autopilot`, `set_autopilot`; `read_conversation` returns its
  draft or its reason.

- **Notices to the team by mail** (spec 09 §9.12; personas: the cleaner, the operations coordinator,
  the property manager, finance). A changed or cancelled cleaning job, a changeover without a
  cleaner, guests who left, a problem a guest or an owner reported, an owner's stay and a disputed
  statement reach the one person concerned, in their language, with a link to the right page.
  Mails are designed now, in the guest's language with the property's name on them, with a link to
  the guest's page and the calendar file attached.

- **Opportunities** (spec 11 §11.8; personas: the owner-operator with ten minutes a day, the
  revenue manager and the portfolio manager). One list of what is worth fixing today, the
  biggest and most urgent first, each with what it is worth at the prices already in the
  calendar: free nights between two stays that nobody can book, nights left closed, smart prices
  waiting, listings behind the others, balances due before arrival, nights without a price,
  reviews to answer, a missing channel, a missing guest guide. Calendar fixes take one button for
  every listing at once, go out to the channels as an ordinary bulk change and can be undone;
  "What you fixed" counts the bookings that came in afterwards on the nights it opened. The front
  page shows the first three. New API operations and MCP tools: `list_opportunities`,
  `apply_opportunities`, `dismiss_opportunities`.

- **Smart pricing** (spec 06 §6.5; personas: the revenue manager and the owner-operator who
  prices by hand). A price for every open night, worked out from the account's own bookings,
  with the working shown: base price, month, weekday, event, demand, lead time and gap, each
  with its amount, and the amounts add up to the price. *Calendar → Smart pricing* sets up every
  listing in one step, as suggestions; the studio recalculates the year while a number moves,
  looks back over the last 90 nights, and applies or undoes the changes. Automatic mode runs
  every night and after every booking, keeps prices typed by hand, shortens the minimum stay
  when a gap could not be booked otherwise, and never crosses the property's price limits. The
  calendar's night panel answers "Why this price?". New API operations and MCP tools:
  `list_price_suggestions`, `explain_price`, `apply_price_suggestions`, `set_smart_pricing`; a
  "Prices & availability" key can now change smart pricing settings.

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
