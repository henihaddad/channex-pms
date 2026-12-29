# Against the competition, December 2026 ("version C")

This is the analysis behind the `version C` branch and the list of what the branch does about it.
Three versions were built independently from one brief: make this product better than every
competitor in features and in use. The last two sections are for whoever compares them.

Method: the product pages, change logs and help centres of 18 products (42 pages) were read on
2026-12-27 (list at the end), next to the two earlier rounds in this folder: review sites
([September](./2026-09-competitors.md)) and what hosts say to each other
([November](./2026-11-social-listening.md)). Vendors describe themselves kindly. A claim below is
theirs unless it says otherwise, and nobody's product was used for this round.

"Slombuu" in the brief was taken to be **Smoobu**.

## 1. Where each one wins, and where it leaves room

| Product            | Wins with                                                                                                                                                              | Leaves room                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Repull**         | One API over Airbnb, Booking.com, Vrbo and 16 PMSs; signed webhooks with replay; a migration tool with a cutover check; free to 3 listings, then 99 USD a month for 10 | It is a layer for builders. No calendar, inbox, owners or booking site for a host            |
| **Guesty**         | The widest product: inbox autopilot with confidence limits, combinable units, owner portal, bank reconciliation, rent schedules, 100+ releases this year               | Price, onboarding fee, support, "patchwork of acquired products" (reviews)                   |
| **Rentals United** | 90+ channels beside any PMS; no-show and invalid-card reports to Booking.com                                                                                           | Distribution only                                                                            |
| **Beds24**         | Depth: linked prices, gap fillers, dependent availability, yield rules, 17.90 EUR a month                                                                              | A console from another decade; every rule is a form                                          |
| **Smoobu**         | Simplicity; a price chart where every price says why; AI replies and translation in 21 languages                                                                       | Thin on teams, cleaning, owners and money                                                    |
| **Hostaway**       | Dynamic pricing with "every price explained"; a guest portal that follows Airbnb's new rules; an assistant that prepares bookings as cards to approve                  | No public price; commission on direct bookings (hosts); owners and accounting through others |
| **Hostex**         | The best automation builder (141 triggers, tested against 30 days of real bookings), free price suggestions, 4.80 to 9.50 USD a property                               | No owner statements, light on hotels                                                         |
| **Hospitable**     | The inbox; dynamic pricing included; an MCP server; a guest portal per reservation                                                                                     | Few channels; money and owners through others                                                |
| **OwnerRez**       | Honest depth in money, agreements and owner statements; read and write MCP; cleaning with approve or send back                                                         | Hard to set up; looks it                                                                     |
| **Uplisting**      | Included e-signature, payment plans, markup per channel                                                                                                                | Entry price, reporting                                                                       |
| **Hostfully**      | Guidebooks, a pipeline for direct leads, DAC7 report                                                                                                                   | Pricing and operations through others                                                        |
| **Lodgify**        | Website builder; dynamic pricing "explains every change"                                                                                                               | Booking fee on lower tiers; Vrbo sync complaints                                             |
| **iGMS**           | Many Airbnb accounts at once; paid per booked night                                                                                                                    | Direct bookings, owners                                                                      |
| **Avantio**        | Agencies: owner area, contracts, mid-term rentals, AI agents                                                                                                           | Built for the office, not the phone                                                          |
| **Zeevou**         | A free tier, many brands in one account, a migration manager                                                                                                           | Breadth over finish                                                                          |
| **Cloudbeds**      | Hotels: kiosk, digital check-in, 450+ integrations, forecasting                                                                                                        | Wrong shape and price for apartments                                                         |
| **Mews**           | The hotel operating system: 1,000+ integrations, payments, automation                                                                                                  | Same                                                                                         |
| **PriceLabs**      | The pricing engine others are measured by: minimum stays, pacing against the market, comparable sets                                                                   | About 20 USD a listing on top of a PMS                                                       |

## 2. What the market agrees on this year

1. **A price nobody can explain is not trusted.** Smoobu, Hostaway, Hostex, Lodgify and Hospitable all
   shipped "why this price" in 2026, and included the engine in the plan.
2. **AI answers, people decide.** Every product drafts replies. The ones hosts keep are careful: they
   say what they are based on, hand over when unsure, and send alone only what was allowed.
3. **Assistants outside the product count.** OwnerRez, Hospitable, Hostaway and Repull offer MCP.
4. **All-in prices.** Channels must show them; hosts want one place for fees that every channel follows.
5. **Airbnb closed the side doors on 20 November 2026**: no identity, contact details, agreement or
   review link outside Airbnb except where law or the listing says so
   ([Uplisting's guide](https://www.uplisting.io/blog/airbnb-new-rules-20-november-2026)). A guest
   journey must know which channel a guest came from.
6. **Switching is the fear.** The most told horror story is an import that changed bedrooms, minimum
   stays or calendars without saying so. Repull, Hostex, Hostfully and Zeevou sell a switch, not a PMS.
7. **What nobody does well**: payments that follow a changed booking, one honest total everywhere,
   owners told when a payout fails, filings for the police and the tax office, Vrbo.

## 3. What version C does about it

Every line is in the product, tested, in English, French and Arabic, and usable by Claude and the API
([spec 04 §4.7a](../specs/04-architecture.md)). The specification says how each works.

| Theme              | The best of them                                                           | Version C                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Smart pricing      | "Every price explained" (Hostaway, Smoobu)                                 | Suggestions from your own demand, season, holidays, weekday and gaps, each with its reasons in a sentence and what it would do to the night; apply, undo, autopilot inside a floor and a ceiling; hand-set nights are never touched; free (06 §6.5c)                                                                                                               |
| Calendar           | Guesty's drag with the money difference                                    | A row per room, drag to move with the price difference and undo, holidays and price tips on the nights, the history of a price, change dates with the whole price side by side (06, 08 RES-8)                                                                                                                                                                      |
| Booking rules      | A form per listing (Beds24, Guesty)                                        | Notice, window, nights between stays and rooms for direct guests for all places on one page; each choice shows the next six weeks and what it costs before saving; exact with several rooms; the site, the inbox and the calendar say why a night is not on offer (06 §6.4)                                                                                        |
| Inbox              | Guesty ReplyAI, Hospitable                                                 | Reads each message in 8 languages without any AI account and answers from the calendar, the booking and the guide, with the fact shown; "yes, 13:00 is fine" changes the booking; "one more night?" is answered with the whole price; automatic answers only to questions you allowed (09 §9.2a)                                                                   |
| Automatic messages | A workflow builder tried on 30 days of bookings (Hostex)                   | One stay from the booking to the goodbye, read as one of your own guests reads it; 14 messages ready in 8 languages; a trial on the last 30 days that says who would have got it and what was missing; the code and the way always arrive, friendly ones wait while a question is open; a gap names the guest and where to fill it (09 §9.5)                       |
| Getting in         | Locks steered directly, brand by brand (Guesty, Hostex, Lodgify, OwnerRez) | Any lock, also a keypad or a key box without an app: one code for all, a new one per guest, or somebody who meets them, a room's own code on top; nobody is told a code before the door knows it, the list says which door needs which code next, the clean before the guest can put it there, and cleaners get in too; no lock is steered directly yet (08 §8.4a) |
| Your own AI        | Hostaway CoHost                                                            | Bring your own Claude key: drafts, tone, translation, with a list of exactly what leaves and nothing sent alone (09 §9.3a)                                                                                                                                                                                                                                         |
| Today              | A task list everywhere                                                     | What needs somebody, each with the button that fixes it, and undo (11 §11.2a)                                                                                                                                                                                                                                                                                      |
| Cleaning           | OwnerRez, Turno                                                            | Who should take which clean and why, everyone's day in the best order, late arrivals and early departures seen before they hurt; extra cleans, "no clean needed", how long each place takes and a checklist per kind plus what one place needs, each saved with undo and never overruled by the planner (08 OPS-2, OPS-9, OPS-11 to 14)                            |
| Airbnb requests    | A list with accept and decline                                             | On top of Today until answered, with what it is worth beside your own price, whether the nights are free and who has them, and the time left; one press when it is safe, a question first when it is not; what Airbnb answered is what is on record (09 §9.12)                                                                                                     |
| Repairs            | Task lists (Avantio, OwnerRez)                                             | From a guest's message or a cleaner's phone to the owner's statement on one line: who repairs it, who is in the room and until when, what it cost, and whether the agreement lets the owner pay (08 §8.8)                                                                                                                                                          |
| In the stairwell   | A cleaning app                                                             | Cleans in the best order and repairs on one phone page that works without a signal, in the person's language, with no password to remember (08 §8.7)                                                                                                                                                                                                               |
| Being told         | A notification centre (Guesty), phone apps                                 | Whoever can act on it hears of it: on the page they are on, else on the phone, else by mail, once, and never for what a colleague already did; quiet hours that still let the urgent through; one tap opens the conversation, booking or day; no app to install and nothing to configure on an own server (09 §9.11)                                               |
| Reply times        | An average per person                                                      | The median, the share within an hour and a day beside what Airbnb asks of Superhosts, and the guests who still wait, by place, person and channel; a waiting guest cannot hide behind a good average (09 §9.10)                                                                                                                                                    |
| Who did what       | A log for support                                                          | Sentences with names, days and links, by person or area, and one press that proves no entry was altered (02 §2.8)                                                                                                                                                                                                                                                  |
| Team               | Fine-grained permissions (Avantio, Guesty)                                 | Every role explained in words; each person's menu, search and first page show only what opens for them; tested page by page and address by address for every role; work goes back to the team when somebody leaves (02 §2.2)                                                                                                                                       |
| Fees and discounts | A page per listing                                                         | One page for all places with a worked example, the same fees kept on Airbnb, taxes inside every total (10 §10.2b)                                                                                                                                                                                                                                                  |
| Channel markup     | A percentage (Uplisting, Hostaway)                                         | The exact figure that covers what each channel really kept on your bookings, sent, confirmed and shown per night (06 §6.6)                                                                                                                                                                                                                                         |
| Direct bookings    | Lodgify, Hostfully                                                         | The host's own colour, all-in price from the first card, nearest free dates instead of a dead end, a card kept for the balance, payments that follow every change, refunds to the card (10)                                                                                                                                                                        |
| Letters            | Branded mail (Guesty)                                                      | Every mail in the host's name, 8 languages, seen live while you set it up, through any mail server (09 §9.5a)                                                                                                                                                                                                                                                      |
| No-shows           | Rentals United                                                             | Charged by your policy, nights back on sale at once, Booking.com told (08 RES-10, RES-12)                                                                                                                                                                                                                                                                          |
| Assistants         | MCP (OwnerRez, Hospitable)                                                 | 48 tools for Claude over the same permissions, limits and audit as the console (04 §4.7a)                                                                                                                                                                                                                                                                          |

## 4. What it does not do

Combinable units; blocks for one channel only; identity check and document upload; a signed rental
agreement; importing from another PMS; filings with authorities; steering a lock directly (somebody puts
each code on the door, and the product knows whether they did); an app in the stores (the console and
the phone page go on the Home Screen instead); accounting exports to QuickBooks or Xero; forecasts
against the market (no market data is bought). Channel markups and Airbnb fees were written from
Channex's documentation and tested against recorded answers, **not yet on a live or staging
connection**. Push notifications were tested in a real Chromium, from switching them on to the tap;
the messages follow the standards Apple, Mozilla and Google name, but no message has gone through
their services or to an iPhone yet.

## 5. For whoever compares the versions

**Faults found in the code all three started from** (`6a9dccf`), repaired here with tests. Whatever is
merged, these should come along:

- Two customers with a property of the same name could end up sharing one Channex property. A change
  for `main` alone is ready on its own branch.
- The last room could be sold twice when two people booked in the same moment, and a changed number of
  rooms put a room on sale on nights that were already overbooked.
- **A change made within three seconds of an earlier one at the same place could stay off every
  channel**, for example a room just sold on the booking site. The nightly check saw such differences
  and never repaired them. Found by a browser test that failed one time in many.
- **Going live on Booking.com or Expedia never asked for the reservations already made there**, so
  their nights stayed free on every other channel. Channels that do not hand them over said nothing.
- **Rooms matched on an Airbnb connection that was already live never reached Airbnb**: a new listing
  got no prices and its bookings never arrived, one taken off kept selling.
- The libraries of `6a9dccf` have 6 critical and 23 high holes that are public, some of them in
  Next.js itself. Whatever is merged, take the versions from here.
- Approved owner payouts were never carried out in production: only the test hook read the event.
- "Refund" wrote the refund down and never told the card processor. Instalments due after the booking
  were never collected.
- A no-show kept its nights closed on every channel and owed the whole stay plus a fee.
- Saving "Prices & rules" (now "Base prices") deleted the property's fees; saving the booking site's settings forgot whether
  prices include VAT.
- Owner statements left out cleaning fees and the taxes channels withheld.
- Prices imported from Airbnb were a hundred times too high in yen.
- A booking changed on a channel lost its room, its lock and its check-in.
- Door codes were valid from 15:00 to 11:00 whatever hours the property had.
- `MAIL_TRANSPORT=smtp` was documented and sent nothing; automatic messages could leave with raw
  `{{…}}`; addresses were printed in the order the database keeps their parts.
- `/booking-engine` opened without signing in as far as the router was concerned, because its name
  starts like `/book`.
- **A cleaner's, technician's or owner's login could read everything.** The right "own rows only" was
  worked out and read by nothing. This matters for `main` whatever is merged.
- An `org_admin` could make somebody the organization's owner, or remove one. An invitation signed
  somebody with an account in without their second factor.
- On a self-hosted installation the queue refused most events and the error was swallowed: bookings
  did not close the other channels. The hosted service is not affected.
- Nightly figures, alerts, the statement check and the scheduled reports were never scheduled.
- A repair's cost never reached the owner, and saving a repair wiped it.
- Cleaners, technicians and owners landed on a page they may not open; the owner portal lost its owner
  when the browser closed.
- A payout whose order was lost waited for ever; with the queue repaired, an old order would have paid
  an owner days or months late. It fails after two days instead.
- What owners do in their portal was written down as news for the manager, and nothing delivered it.
- An invited cleaner could not be given a clean until somebody typed their address into a crew.
- **After a cancelled booking the next departure on that day had no clean at all**, and nobody was
  told; a turnover that changed its kind lost its cleaner; an owner's own stay was never followed by a
  clean; a check-out clean showed an empty checklist and could be finished without a photo.
- Checking a guest out of a room that is out of order, or finishing a clean in it, put it back on sale.
- Confirming the password, or signing in again, led to Today instead of the page asked for; the menu
  lit up the wrong section; cards with a table widened the whole page on phones.
- An Airbnb request nobody answered stayed open for ever and appeared nowhere on Today; an answer
  Airbnb would not take showed "Sending" for ever; when somebody had decided on Airbnb first, the
  record said our own answer had won.
- The blocks page took nights off sale while a guest was in the room; a room out of order left the sale
  for the next 120 days only.
- Commissions a channel does not report were estimated at 3 % for Airbnb, which keeps 15.5 % now, and
  Vrbo was counted as Expedia everywhere.
- The finance page said nobody owed anything while the reservation list showed money due.
- The report "Sync health history" was always empty; the daily "Arrivals list" by mail told of
  yesterday; several reports ignored the chosen place; anybody who could read a report could mail it out.
- The reply prepared for a review told guests of Airbnb and Booking.com, in public, to book directly.
- A rate plan at 10 % off was shown as "−1000%" on two pages.
- Every console page read the prices of all customers of the installation, up to two seconds a page at
  two million nights, and a guest's page read the bookings of all of them.
- **The door code did not reach the guests who needed it most.** One automatic message a day was the
  limit for everything, so whoever booked on the day got the thanks and never the code; an open
  question dropped it for good. A thank-you never went out for a stay more than 14 days ahead, and one
  booking that failed stopped all messages of the customer.
- **Every door code was invented**: production used the lock made for tests, so guests were told a number
  no door knows. The place says how guests get in now, and a code is told once the door knows it.
- What a guest owes was counted from the nights the daily close had posted: in the export and the API a
  guest who pays on arrival owed nothing before, and one whose channel took the money owed the whole stay
  after. The total beside it was the nights alone, without the cleaning fee and the taxes.
- The inbox's list "In house" was always empty, and the reports of arrivals, departures and guests in
  the house said "Expected" for everybody: both read a column nothing ever writes.
- A guest who had cancelled still read the whole guide and the house manual on their page, and with
  them the code of a key box wherever the host had written it down.
- **In Arabic, a word with a hamza was cut in two before anybody looked for it**, so "I want to cancel",
  "where is" and "extra night" were never understood. "What time is check-in?" was answered with the
  arrival section of the guide, and "what is the address?" with nothing.

**Seeing it.** `pnpm install && pnpm sample` starts the product with a whole company in it: ten places
in Portugal, a year of stays and what is booked for the next months, conversations in several languages,
guests' money, owners, crews and repairs, and prints a login for the host, everybody on the team and an
owner. It needs no Docker, no database and no keys, and says when it is
ready, after two to three minutes ([install.md](../install.md#try-it-with-a-sample-portfolio)).

**Merging.** With this version as the base its migrations 0032 to 0051 stay as they are: databases have
run them, and `check:migrations` compares them with the schema. What the other versions add to the schema
is merged there and gets new migrations from 0052. The pieces are separate folders and can be read one
by one. In `packages/core/src`: `pricing/smart`, `messaging`, `replies`, `triage`, `assistant`, `mail`, `notify`,
`booking-engine` (`stay-price`, `stay-lines`, `payment-rules`, `other-dates`, `listing-fees`) and
`operations` (`rooms`, `routing`, `cleaners`, `cleaning-habits`, `checklists`, `repairs`, `stay-change`,
`way-in`). In `apps/web/src`:
`components/smart-pricing`, `components/automatic`, `components/calendar`, `components/rules`, `components/today`,
`components/fees`, `components/guest-emails`, `components/notices`, `components/way-in`, `components/doors`,
`app/cleaner` and `server/agent`.
Two things run through every page: tables that turn into cards on a phone (`Table` in
`components/ui`, the utility `table-cards` in `globals.css`) and figures, dates and signs written for
the reader's language (`lib/format.ts`, `packages/core/src/shared/typography.ts`).
Who may see what sits in `server/{with-permission,rights,my-rights,closed,home}.ts` and in
`scripts/check-handlers.ts`, which fails the build for a page that forgets it. The booking rules touch
the most shared code: the count of free rooms (`packages/core/src/inventory/booking-rules.ts`,
`packages/jobs/src/availability.ts`) is one function now, and three older ones are gone.

## 6. Sources

Read on 2026-12-27: [Repull](https://repull.dev) ([compare](https://repull.dev/compare),
[operators](https://repull.dev/for/operators), [alongside a PMS](https://repull.dev/docs/alongside-your-pms)),
[Guesty releases](https://www.guesty.com/product-releases/),
[Rentals United](https://rentalsunited.com/), [Beds24](https://beds24.com/en),
[Smoobu updates](https://www.smoobu.com/en/blog/smoobu-updates/),
[Hostaway](https://www.hostaway.com/) ([change log](https://changelog.hostaway.com),
[CoHost](https://www.hostaway.com/features/ai-cohost/)), [Hostex](https://hostex.io)
([change log](https://hostex.io/changelog), [workflows](https://hostex.io/workflows),
[pricing](https://hostex.io/smart-pricing), [switch](https://hostex.io/switch),
[guest portal](https://hostex.io/guest-portal)), [Hospitable](https://hospitable.com/)
([pricing](https://hospitable.com/features/dynamic-pricing), [MCP](https://hospitable.com/features/mcp),
[portal](https://hospitable.com/features/guest-portal)), [OwnerRez](https://www.ownerrez.com/)
([Rezzy](https://www.ownerrez.com/rezzy), [MCP](https://www.ownerrez.com/mcp),
[updates](https://www.ownerrez.com/support/latestupdates)), [Uplisting](https://www.uplisting.io),
[Hostfully](https://www.hostfully.com/) ([updates](https://updates.hostfully.com)),
[Lodgify](https://www.lodgify.com/), [iGMS](https://www.igms.com/), [Avantio](https://www.avantio.com/),
[Zeevou](https://zeevou.com/), [Cloudbeds](https://www.cloudbeds.com), [Mews](https://www.mews.com/en),
[PriceLabs](https://hello.pricelabs.co/).
