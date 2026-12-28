# The competition at the end of 2026, and what we take from it

Written from 23 to 28 December 2026 for "version B", one of three independent attempts at the same
brief: look at every competitor, then build the strongest product and the best experience of all of
them. It follows [what hosts praise and resent](./2026-09-competitors.md) (September) and
[what they say on Reddit and X](./2026-11-social-listening.md) (November); this note is about
products, prices, rules and what to build.

**How to read it.** About ninety pages were read: release notes, help centres, price pages, review
sites, laws and the pages of authorities (listed at the end). Many were read through stored copies
of the last weeks. Release notes and help centres say what a product does; vendor blogs and
comparison pages say what a vendor would like to be true. Nobody signed up for an account, so
nothing here was tried by hand. "Not found" means not found in what was read, never that a product
lacks it.

**One assumption.** The brief names "slombuu". No product of that name turned up; the note takes it
to be **Smoobu**, the closest name among vacation-rental software. The other names given were
Repull, Guesty, Rentals United and Beds24; the rest were added.

## The field at a glance

| Product                                 | For whom                               | Price as published                                                                                                                                                                          | What stands out                                                                                                            | What its users resent                                                                                                                                                                                                             |
| --------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Repull**                              | Developers, AI products, PMS builders  | "Free to start"; price page not read                                                                                                                                                        | One API for 5 booking sites and 16 PMSs, hosted sign-in, webhooks, an MCP server, a move from any PMS with a cutover check | No reviews looked for                                                                                                                                                                                                             |
| **Guesty**                              | Managers with many units; Lite for few | None                                                                                                                                                                                        | Breadth: pricing engine, trust accounting, owners' app, 60+ channels                                                       | Hybrid pricing, onboarding of $1,500 to $4,000, slow support, automation rules that confuse                                                                                                                                       |
| **Rentals United** ("a Guesty company") | Agencies that need reach               | None                                                                                                                                                                                        | API and sync, 60 to 90+ channels (its own counts differ), a quality checker for listings, markups per channel              | "The interface is unnecessarily complex and cluttered", "tens of thousands in double bookings", being held to the contract, card charges after notice. Capterra 3.9 (138), G2 4.0 (5)                                             |
| **Beds24**                              | Small hotels, technical hosts          | €14.90 a month + €3 per room + €0.65 per channel link; SMS €0.10; no commission                                                                                                             | Depth: shared and dependent rooms, linked prices, gap fillers, yield optimizer, Auto Actions, Google Hotel Ads, vouchers   | Not read                                                                                                                                                                                                                          |
| **Smoobu**                              | 1 to 20 units                          | Flex €29 + 0.9% of bookings; Prepaid €28 (list €35); Teams Pro+ €44 (list €55); pricing €7.99 to €12.99 per listing; further log-ins €15; locks €4                                          | Simplicity, website builder, guest guide                                                                                   | "Too many bugs", "Double bookings occur", declining support, price rises, no text messages, no full Vrbo connection, no team management, discounts that apply to all dates, bulk changes by hand. Capterra 4.4 (198), G2 3.8 (15) |
| **Hostaway**                            | 5 units and more                       | None, no trial                                                                                                                                                                              | AI replies per topic, recommendations "performed in one click", own pricing, 24/7 phone line                               | "too expensive for the functionality and features it provides", confusing fees, "There is a lot to set up", "some guests find the check-in form overwhelming". Software Advice 4.8 (1,658)                                        |
| **Hospitable**                          | 1 to 30 units                          | Essentials free (10% of upsells); Host $29 for one; Professional from $59 with two, then $15 each; Mogul from $99 with three, then $30 each; direct bookings cost 1%, or 7% with protection | Messaging, weekly releases, its Opportunity Center, tasks by text message without an account. G2 4.8, Capterra 4.7         | Few channels; the AI in the inbox, owners and payouts only in the top plan; "slow as dirt" (November note)                                                                                                                        |
| **OwnerRez**                            | Hosts who want control, mostly US      | Per unit; Rezzy AI $9 per property on top                                                                                                                                                   | Reliability, QuickBooks, triggers, history of every price, agreement and signature on one page                             | Complex to set up, statement formats "not very robust"                                                                                                                                                                            |
| **Lodgify**                             | Hosts who start with a website         | Not on the pages read                                                                                                                                                                       | Website builder, orphan nights in one view, task photos, registration with local authorities                               | 1.9% on lower tiers, felt as hidden; tasks and registration only in the top plan                                                                                                                                                  |
| **Hostex**                              | 1 to 20 units                          | $4.90, $7.00 or $10.50 per listing, billed yearly (sources differ); no commission                                                                                                           | Price, support, parent and child listings, markups. Capterra 4.9                                                           | "Currently no text message option", "The check-in guide is in English only", "Can't copy prices between properties", "The statistics are off", automations only in Pro                                                            |
| **Hostfully**                           | Agencies                               | None                                                                                                                                                                                        | Guidebooks, booking pipeline, an AI teammate with coverage hours per property                                              | Not read                                                                                                                                                                                                                          |
| **Boom, Jurny**                         | "AI-native" operators                  | Boom Host $30 per listing for 1 to 19                                                                                                                                                       | Agents that move from co-pilot to autopilot; "An audit trail for every BAM action" (Enterprise)                            | Only their own pages were read                                                                                                                                                                                                    |
| **Cloudbeds, Mews, Little Hotelier, …** | Hotels                                 | eviivo from $50, $125 with several properties; Little Hotelier $39 + 1% or $179; RoomRaccoon $207 to $542 (all from eviivo's page); Mews, Cloudbeds, Amenitiz on request                    | Groups, kiosk, metasearch, room status on the phone, passport scans                                                        | Cloudbeds "Needs to improve forecast reports"; Little Hotelier "Lacking Transparency and Support"; Mews 3.3 on Trustpilot against 4.6 on HotelTechReport                                                                          |
| **QloApps, FewohBee, HotelDruid**       | Those who host software themselves     | Free, open source                                                                                                                                                                           | Theirs to change; QloApps has 100+ add-ons                                                                                 | QloApps: paid add-ons for basics, weak on phones                                                                                                                                                                                  |

## What 2026 made normal

1. **Answers without a person.** Hostaway sends replies by itself per topic, Hospitable says why its
   Auto Reply did _not_ answer, Boom and Jurny sell a ladder from drafts to autopilot. The best
   question is on Jurny's own list for demos: "Show what happens when AI is wrong."
2. **A pricing engine of one's own.** Guesty, Hostaway, Hospitable, Lodgify (top plans) and Smoobu
   (add-on) have one. What PriceLabs' users complain about has not gone away: overlapping rules
   cause "confusing calendar behaviour".
3. **The product looks for money by itself.** Hospitable's Opportunity Center (August), Hostaway's
   AI CoHost, Guesty's revenue centre, Lodgify's view of orphan nights, OwnerRez's Quality Center.
4. **The assistant outside.** Hospitable, Lodgify (beta), Jurny and Repull have MCP servers. A host
   asks Claude or ChatGPT and expects the calendar to change.
5. **Guest registration moves into the check-in.** Lodgify sends it to "local authorities", Hostaway
   reports to Spain, Hostex through a partner; Smoobu writes guides about it.
6. **Airbnb decides more.** It gives hosts with six and more listings a bulk calendar and its own
   dynamic prices, sells groceries, transfers and luggage storage itself, and narrowed what a host
   may ask a guest from 20 November on ([below](#guest-registration)).

## What everybody gets wrong

The same complaints come back from product to product. Each became a rule for version B.

| What hosts say                                                                                                         | The rule                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "confusing calendar behaviour": prices nobody can explain                                                              | **Show the sum.** Every price, discount, message and answer can say how it came to be. The established tools keep their working in a tooltip; here it is the page |
| Automation that stays silent, or acts behind one's back                                                                | **Say why not.** What did not happen has a reason one can read, and the next step                                                                                 |
| "Double bookings occur - not usable as channel manager" (Smoobu), the same at Rentals United and Lodgify               | **Never sell twice, and when it happens say it first**, with a way out and the letter to the guest                                                                |
| "you change a reservation amount but the scheduled payment does not automatically update" (Guesty)                     | **One definition of what is owed**, used by every page, message, link and report                                                                                  |
| "some guests find the check-in form overwhelming" (Hostaway)                                                           | **Ask less.** Only what the law of that country wants from that person, with the reason beside it                                                                 |
| Bulk changes by hand, and bulk changes that go wrong                                                                   | **Undo rather than warn.** What changes many nights at once is taken back in one click                                                                            |
| "There is a lot to set up, and it takes time to get through it all" (Hostaway)                                         | **Start from what is there.** Ready-made texts from the guide, prices from the calendar, a cleaner in a minute                                                    |
| An AI that makes things up                                                                                             | **The host's own words.** The autopilot quotes the guide and the calendar or keeps quiet; what a language model writes is a draft                                 |
| "Some advanced automation features require the Pro plan" (Hostex), as with Lodgify's tasks and Hospitable's AI replies | **Every feature in every plan, and the source can be read.** No product with booking sites on this page was found to offer both                                   |

## Who has what

● found in what was read · ◐ in part, in beta, as an add-on or only in the top plan · ? not found in
what was read · – not offered. "Before" is OTAbridge as it was on 27 December 2026.

| Feature                                                        | Before | Version B  | Guesty | Hostaway | Hospitable | OwnerRez | Lodgify | Smoobu | Beds24 | Hostex |
| -------------------------------------------------------------- | :----: | :--------: | :----: | :------: | :--------: | :------: | :-----: | :----: | :----: | :----: |
| Prices that move by themselves                                 |   ◐    |     ●      |   ●    |    ●     |     ●      |    ?     |    ◐    |   ◐    |   ●    |   ?    |
| The sum behind every price on the page                         |   –    |     ●      |   ?    |    ?     |     ?      |    ?     |    ?    |   ?    |   ?    |   ?    |
| Who or what changed a price, and one press to put it back      |   –    |     ●      |   ?    |    ?     |     ?      |    ◐     |    ?    |   ?    |   ?    |   ?    |
| Finds lost money and proposes the fix                          |   –    |     ●      |   ◐    |    ●     |     ●      |    ◐     |    ◐    |   ?    |   ?    |   ?    |
| The fix in one click, and an undo                              |   –    |     ●      |   ?    |    ◐     |     ?      |    ?     |    ◐    |   ?    |   ?    |   ?    |
| Answers guests by itself                                       |   –    |     ●      |   ◐    |    ●     |     ◐      |    ◐     |    ◐    |   ?    |   ?    |   ◐    |
| Says why it did not answer                                     |   –    |     ●      |   ?    |    ?     |     ◐      |    ?     |    ?    |   ?    |   ?    |   ?    |
| Early check-in, late check-out, more nights, as the day allows |   –    |     ●      |   ●    |    ●     |     ●      |    ?     |    ?    |   ?    |   ◐    |   ?    |
| Online check-in                                                |   –    |     ●      |   ?    |    ●     |     ●      |    ◐     |    ●    |   ●    |   ◐    |   ●    |
| A signature in it                                              |   –    |     ●      |   ?    |    ?     |     ◐      |    ●     |    ●    |   ?    |   ?    |   ?    |
| Files or reports for the authorities                           |   –    | ● PT ES IT |   ?    |   ◐ ES   |     ?      |    ?     |    ◐    |   ?    |   ◐    |  ◐ ES  |
| Markup per channel, worked out from its fee                    |   –    |     ●      |   ?    |    ?     |     ?      |    ?     |    ?    |   ?    |   ◐    |   ◐    |
| Combined listings (a house and its floors)                     |   –    |     ●      |   ◐    |    ?     |     ?      |    ?     |    ?    |   ?    |   ●    |   ◐    |
| Double bookings reported at once, with a way out               |   –    |     ●      |   ?    |    ?     |     ◐      |    ?     |    ?    |   ?    |   ?    |   ?    |
| Quotes that keep the dates                                     |   –    |     ●      |   ●    |    ?     |     ◐      |    ●     |    ?    |   ?    |   ?    |   ?    |
| Payment links that follow the balance                          |   –    |     ●      |   ◐    |    ◐     |     ◐      |    ◐     |    ?    |   ◐    |   ◐    |   ?    |
| Cleaners without an account                                    |   –    |     ●      |   ?    |    ?     |     ●      |    ?     |    ?    |   ?    |   ?    |   ?    |
| Photos as proof of a clean                                     |   –    |     ●      |   ◐    |    ?     |     ?      |    ?     |    ◐    |   ?    |   ?    |   ?    |
| One e-mail in the morning with what the day needs              |   –    |     ●      |   ◐    |    ?     |     ◐      |    –     |    ?    |   ?    |   ?    |   ?    |
| Rings on the phone                                             |   –    |     ●      |   ●    |    ◐     |     ●      |    ●     |    ●    |   ●    |   ◐    |   ?    |
| Quiet at night, and for what is answered already               |   –    |     ●      |   ?    |    ?     |     ?      |    ?     |    ?    |   ?    |   ?    |   ?    |
| Owner statements and portal                                    |   ●    |     ●      |   ●    |    ●     |     ◐      |    ●     |    ◐    |   ?    |   ◐    |   ◐    |
| An assistant can work with it (MCP)                            |   ●    |     ●      |   ?    |    ?     |     ●      |    ?     |    ◐    |   ?    |   ?    |   ?    |
| Prices published                                               |   ●    |     ●      |   –    |    –     |     ●      |    ?     |    ?    |   ●    |   ●    |   ●    |
| No fee on direct bookings                                      |   ●    |     ●      |   ?    |    –     |     –      |    ?     |    –    |   ◐    |   ●    |   ●    |
| Can be hosted by oneself                                       |   ●    |     ●      |   –    |    –     |     –      |    –     |    –    |   –    |   –    |   –    |

Notes. Guesty's own answers are known from a title and from a competitor's page only. In OwnerRez's
September notes an MCP server is named in the title; the note itself was not read. The photos in
Guesty are the ones an owner may see in the portal. Before version B our cleaner app asked for
photos and kept none, and payment rules were shown but collected nothing. Rentals United is a
channel manager with an inbox, quality checks and Airbnb reviews, and has no column of its own;
Repull is an interface for building such products.

## What version B adds, and how it differs

- **Smart pricing** (spec 06 §6.5). The defaults are the ones the pricing tools use: a gradual
  last-minute discount, orphan nights, weekends, seasons, occupancy, a floor. Of several discounts
  only the largest counts, as in PriceLabs. The sum of every night stands on the page, and it starts
  by suggesting, not by changing.
- **Price history** (spec 06 CAL-8). Who or what changed a night, what it was, whether the channels
  have it, and one press to put it back. OwnerRez has a history with a trend line as well; putting an
  old price back was not found there.
- **Morning brief** (spec 11 §11.2a). One e-mail with what waits for somebody, who comes and goes, the
  cleaning and what is new, at the hour and in the language each person chooses, and none on a quiet
  day. Hospitable's digest lists the arrivals and departures of the week with guests' names, "every day
  at 8 AM"; Guesty mails reports one builds; OwnerRez users have asked for one since 2023.
- **On the phone** (spec 09 §9.13). The web app goes on the Home Screen and rings there: for bookings,
  changes, requests with the hour until which the channel waits, and guests who wait. It stays silent
  for a "thank you", for what the autopilot has answered and at night, unless a guest is in the home,
  and lists what stayed silent and why. The others have apps from the stores, which ours is not.
  [Lodgify](https://www.lodgify.com/mobile-app/) rings for bookings and messages;
  [Smoobu](https://www.smoobu.com/en/blog/7-booking-notifications-every-host-should-configure/) for
  bookings and changes ("The settings apply to your whole account."), but "doesn't send its own alerts
  for Airbnb and Booking.com messages";
  [Guesty](https://help.guesty.com/hc/en-gb/articles/10133503690781-Mobile-app-Enabling-notifications)
  lets one choose the events and leaves silence to the phone;
  [Hospitable](https://help.hospitable.com/en/articles/9029324-push-notifications) rings for messages
  and requests, and its users ask to be spared a
  ["Thanks"](https://feedback.hospitable.com/p/filter-push-notifications-by-message-type-with-custom-alert-tones).
  [OwnerRez](https://www.ownerrez.com/support/articles/my-account-alerts-overview) does it with a web
  app, as we do. Quiet hours were found in none of them.
- **Opportunities** (spec 11 §11.8). What to fix today, what each thing is worth, the fix in one
  click and an undo.
- **Autopilot** (spec 09 §9.11). No model decides: it reads word lists, answers in the host's own
  words from the guide and the calendar, and says why it did or did not. Off, drafts, or on its own.
- **Extras around a stay** (spec 10 §10.5a). Offered only when the calendar and the cleaning allow
  it, with the reason when they do not. No share of the price is taken.
- **Online check-in** (spec 10 §10.6a) and [guest registration](#guest-registration).
- **Prices per channel** (spec 07). The markup that keeps the host's share: a fee of 15.5% needs
  +18.35%, because the fee is taken from the raised price. Really sent to the channel, and checked.
- **Nothing sold twice** (spec 06 §6.7a and §6.7b, spec 08 §8.11a). Calendars of other sites,
  combined listings, and an alarm with a way out.
- **Payment links and quotes** (spec 10 §10.4c and §10.5b), see
  [below](#quotes-and-payment-links).
- **Ready-made messages** (spec 09 §9.5a). Eight texts in five languages with a switch each.
- **Cleaners without an account** (spec 08 §8.7a). A link in a chat, five languages, photos, and it
  works in a cellar without a signal.

## Guest registration

Who has to be reported, to whom and until when. Read in the texts of the authorities; the files our
check-in writes follow their published formats.

- **Portugal.** Every guest without Portuguese nationality, arrival and departure, within three
  working days, through SIBA; fines from €100 to €2,000 (Lei 23/2007, art. 203); the record is kept
  for one year ([SIBA, questions](https://siba.ssi.gov.pt/ajuda/perguntas-frequentes/),
  [ways to send](https://siba.ssi.gov.pt/ajuda/modos-de-envio/)).
- **Spain.** Real Decreto 933/2021: everyone over fourteen signs, an adult gives the data of the
  younger ones (art. 4.2); booking and arrival are reported at once and within 24 hours at the latest
  (art. 6.3); kept for three years (art. 5.3)
  ([BOE](https://boe.es/buscar/pdf/2021/BOE-A-2021-17461-consolidado.pdf),
  [questions and answers of the ministry, August 2026](https://www.interior.gob.es/opencms/pdf/servicios-al-ciudadano/Hospedajes-y-Alquiler-de-Vehiculos/Preguntas_frecuentes_hospedajes_alquiler_vehiculos_10_08_2026.pdf),
  [upload template 1.1.1](https://seshospedajes.es/wp-content/uploads/2024/12/Instrucciones-v1.1.1.pdf)).
  The data protection agency says not to ask for a copy of the identity card
  ([AEPD, June 2025](https://www.aepd.es/guias/nota-aepd-registro-hospedajes.pdf)).
- **Italy.** Alloggiati Web: within 24 hours of arrival, within six for stays of up to 24 hours; the
  upload takes arrivals of today and yesterday; the data go once the receipt is there, the receipt
  stays for five years
  ([decree of 7 January 2013](https://alloggiatiweb.poliziadistato.it/PortaleAlloggiati/Download/Normativa/2013_DM.pdf)).
  The Garante wrote in April 2026 that photos of documents are not to be taken
  ([note](https://www.leggioggi.it/wp-content/uploads/2026/05/Documenti-didentita-in-hotel-nota-garante-privacy.pdf)).
- **France.** Every guest who is not French signs a police form; children under 15 may stand on an
  adult's; kept for six months and shown when asked for
  ([service-public](https://www.service-public.gouv.fr/particuliers/vosdroits/R41514)).

Airbnb narrowed what a host may ask for bookings made from 20 November 2026: "hosts may not solicit
personal data at any point during the booking process or stay", except "where necessary to: Comply
with applicable law or a documented community association rule", and "the host must clearly disclose
what information is required of guests, and why"
([Airbnb](https://www.airbnb.com/help/article/4169)). That is why our form asks an Airbnb guest only
what the law of the country needs from that person, and says which law it is.

What others do: Lodgify sends the registration to "local authorities" (top plan); Hostaway has a
connection to SES.HOSPEDAJES, by the title of a support article; Hostex uses Registro Parte
Viajeros; Beds24 prints the forms; Smoobu explains the duty
([guide](https://www.smoobu.com/es/guides/registro-de-viajeros-2/ses-hospedajes/)); Chekin, Civitfun
and [ScanStay](https://scanstay.app/es/blog/fichero-xml-ses-hospedajes) sell it as a service of its
own. Ours writes the file and shows the deadline; a person sends it. Nothing goes to an authority by
itself.

## Quotes and payment links

| Product                                                                                                                                                                                                                     | Quote                                                                                                                                                                            | Payment link                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Guesty** ([quotes](https://help.guesty.com/hc/en-gb/articles/9358926644765-Sending-a-quote-offer-to-a-guest), [links](https://help.guesty.com/hc/en-gb/articles/35869936837661-Beta-Creating-and-managing-payment-links)) | "You can't edit a quote after sending it."; dates kept "from 1 hour up to 6 weeks" or for ever; "This timeframe can't be extended."                                              | Beta; ends "three days after it's created"; "three payment attempts"; "If you create a payment link and later increase the reservation balance, the existing payment link's amount won't change." |
| **Hospitable** ([quotes](https://help.hospitable.com/en/articles/8845963-custom-quotes))                                                                                                                                    | Dates always kept, for "24, 48, 72 hours or 1 week"; "Pending bookings/quotes cannot be edited, cancel and rebook if you need to update"; a discount is typed as a negative line | With the quote; the guest portal has a button for what is due                                                                                                                                     |
| **Smoobu** ([payment link](https://support.smoobu.com/hc/en-us/articles/5639435150354-How-do-I-send-a-Stripe-Payment-Link-to-my-guests))                                                                                    | Not found                                                                                                                                                                        | "Each generated link is a one-time link for what was unpaid at the moment the message went out."; "Smoobu doesn't charge remaining balances on a schedule."                                       |
| **OwnerRez** ([blog, 2021](https://ownerrez.com/blog/refundable-security-deposits-quotes-can-hold-dates-batch-update-for-qb-sync))                                                                                          | Keeping the dates is a choice; "If the quote expires, the block is automatically removed."                                                                                       | Has links; how the sum behaves was not read                                                                                                                                                       |

The established tools freeze the sum when the link is made, and the quote when it is sent. Ours
follow: the link asks for what is open at the moment it is paid, and price, dates and time of a
quote can change under the same address. Keeping the dates is a choice, being opened is shown, the
homes that are still free are offered when the dates are gone, and instalments ask for themselves
and remind once.

## Facts behind the texts in the product

- **How often a site reads a calendar link.** Airbnb: "every 3 hours", or by hand with _Refresh_
  ([help](https://www.airbnb.com/help/article/99)). Vrbo: "up to 20 minutes" on the web, "every 30
  minutes" in the app, five calendars per listing
  ([help](https://help.vrbo.com/articles/How-do-I-import-my-iCal-or-Google-calendar)). Booking.com:
  "should update every couple of hours", in the words of
  [PriceLabs](https://help.pricelabs.co/portal/en/kb/articles/how-to-sync-your-airbnb-and-booking-com-calendars).
  OwnerRez warns against a calendar link next to a real connection
  ([article](https://www.ownerrez.com/support/articles/channel-management-calendar-import-export-bdc)).
- **Extras on Airbnb.** One article allows optional fees offline "if the guest agrees"
  ([2799](https://www.airbnb.com/help/article/2799)), another says "Hosts must collect payment for
  optional fees using the Resolution Center" ([2827](https://www.airbnb.com/help/article/2827)). Ours
  follows the stricter one and links to it; a request is possible up to 60 days after check-out
  ([767](https://www.airbnb.com/help/article/767)), which is also why photos of a clean are kept for
  90 days.
- **When extras are read.** Early check-in three to five days before arrival, late check-out the day
  before departure (vendors: Enso Connect, Duve, Guesty).
- **Pricing defaults.** PriceLabs: 30% gradually over the last 15 days, 20% on gaps of one or two
  nights, Friday and Saturday as the weekend, and only the largest of several discounts
  ([customizations](https://help.pricelabs.co/portal/en/kb/articles/pricing-customizations)).

## Still open, in this order

1. **Text messages and WhatsApp** as channels of the inbox. Resented as missing at Smoobu and Hostex,
   sold by Beds24, Hostaway and OwnerRez. Needs a provider and a price per message.
2. **Several rooms in one booking** on the booking site (BE-3), which hotels need first.
3. **Google Hotel Ads and metasearch.** Beds24, Hostaway, Cloudbeds and Hostex have a form of it,
   OwnerRez announced it.
4. **Translation in the inbox** (Hospitable, Hostaway), and an adapter for a language model behind
   the port that exists.
5. **Bulk mapping** of many listings at once, and a rate parity table by date.
6. **Recurring tasks** (boiler, filters; OwnerRez has recurring triggers) and stock of supplies.
7. **Photo upload** for listings; they come from the channel today.
8. **A tax report per municipality** (Guesty has one per month), and XLSX exports.
9. **Rental agreements** with terms of one's own. The house rules can be signed; a contract on Airbnb
   is only allowed in few cases ([465](https://www.airbnb.com/help/article/465),
   [2824](https://www.airbnb.com/help/article/2824)).
10. **Damage protection and guest screening**, sold by nearly all of them through partners.
11. **Groups, kiosk, minibar** for hotels: only when hotels become the market.

## Sources

- **Repull**: [site](https://repull.dev/), [demo](https://repull-sdk.vercel.app/).
- **Guesty**: [releases 2026](https://help.guesty.com/hc/en-gb/articles/33113206043165-New-releases-2026)
  (the copy read ends in April),
  [upselling](https://www.guesty.com/blog/short-term-rental-upselling-the-untapped-potential-of-your-properties/),
  [reports by e-mail](https://help.guesty.com/hc/en-gb/articles/9371502512285-Setting-the-frequency-for-the-sending-of-custom-reports).
- **Rentals United**: [Capterra](https://www.capterra.com/p/139850/Rentals-United/),
  [G2](https://www.g2.com/products/rentals-united/reviews),
  [its blog](https://www.rentalsunited.com/blog/best-channel-manager/).
- **Beds24**: [site](https://beds24.com/), [features](https://admin.beds24.com/features.html),
  [prices](https://beds24.com/en/pricing/pricing).
- **Smoobu**: [site](https://www.smoobu.com/en/reservation-system-pms/),
  [prices](https://www.smoobu.com/en/pricing/),
  [Capterra](https://capterra.com/p/160106/Smoobu/reviews/),
  [G2](https://www.g2.com/products/Smoobu/reviews).
- **Hostaway**: [AI](https://www.hostaway.com/features/hostaway-ai/),
  [Software Advice](https://www.softwareadvice.com/short-term-rental/hostaway-profile/),
  [Airbnb's autumn update](https://www.hostaway.com/blog/airbnb-2026-fall-update-what-it-means-for-hosts/),
  [Airbnb's fee and registration](https://support.hostaway.com/hc/en-us/articles/37010617324827-Airbnb-Fee-and-Registration-Requirements).
- **Hospitable**: [overview and prices](https://hospitable.com/llms.txt),
  [Opportunity Center](https://community.hospitable.com/hospitable-changelog-3/introducing-the-opportunity-center-and-many-new-integrations-august-7-2026-2104),
  [portal and MCP](https://community.hospitable.com/hospitable-changelog-3/exciting-updates-to-the-guest-portal-and-mcp-functionality-august-14-2026-2140),
  [inbox AI](https://community.hospitable.com/hospitable-changelog-3/more-advanced-settings-for-dynamic-pricing-and-inbox-ai-are-here-january-16-2026-1090),
  [free plan](https://community.hospitable.com/hospitable-changelog-3/introducing-the-essentials-plan-and-hospitable-mcp-april-3-2026-1434),
  [daily digest](https://help.hospitable.com/en/articles/18442256-daily-digest-email).
- **Phones**: what a web app may do on an iPhone, by WebKit
  ([Home Screen apps](https://webkit.org/?p=13878), [declarative push](https://webkit.org/?p=16535)) and
  [firt.dev](https://firt.dev/notes/pwa-ios/);
  [Hostaway's app](https://stayfi.com/vrm-insider/2025/10/28/hostaway-app-review/) in a review;
  [Beds24](https://beds24.com/en/apple-notifications) through Make.
- **OwnerRez**: updates of
  [January](https://www.ownerrez.com/blog/january-product-update-rezzy-ai-task-management-wide-releases-template-trigger-library-rate-change-history-more),
  [March](https://www.ownerrez.com/blog/march-product-update-quality-center-expanded-booking-com-channel-integration-pm-owner-dashboard-revenue-payout-filters),
  [April](https://www.ownerrez.com/blog/april-product-update-recurring-triggers-tasks-for-teams-expansion-ask-rezzy-in-app-rental-agreement-guest-form-redesign-more),
  [July](https://www.ownerrez.com/support/articles/update-2026-07-22),
  [August](https://www.ownerrez.com/support/articles/update-2026-08-26) and
  [September](https://www.ownerrez.com/support/articles/update-2026-09-09);
  [scheduled reports](https://www.ownerrez.com/forums/general-help/scheduled-reports) in its forum (last
  answer read: August 2025).
- **Lodgify**: [what's new](https://whatsnew.lodgify.com/),
  [AI CoHost](https://www.lodgify.com/ai-cohost/),
  [all features](https://www.lodgify.com/all-features/?afmc=szg).
- **Hostex**: [Capterra](https://www.capterra.com/p/254972/Hostex/),
  [Software Advice](https://www.softwareadvice.com/vacation-rental/hostex-profile/),
  [blog](https://hostex.io/blog/).
- **Hostfully**: [Assist](https://www.hostfully.com/assist/),
  [AI tools](https://www.hostfully.com/blog/ai-tools-for-airbnb-hosts/),
  [calendars](https://www.hostfully.com/blog/sync-booking-com-airbnb-calendars/).
- **Boom and Jurny** (their own pages): [Boom](https://boomnow.com/),
  [Jurny's guide](https://blog.jurny.com/best-pms-short-term-rentals-2026).
- **Upsell tools** (vendors): [Enso Connect](https://ensoconnect.com/features/upsells),
  [Duve](https://www.duve.com/upsells),
  [Vacarya](https://intercom.help/vacarya/en/articles/12961754-boost-airbnb-income-with-upsells).
- **PriceLabs**: [customizations](https://help.pricelabs.co/portal/en/kb/articles/pricing-customizations),
  [for managers](https://hello.pricelabs.co/blog/pricelabs-customizations-for-property-managers/).
- **Hotels**: [eviivo's comparison](https://eviivo.com/trade-secrets/best-cloudbeds-alternatives/) and
  [Cloudbeds' own](https://www.cloudbeds.com/compare/mews) (vendors),
  [G2](https://www.g2.com/compare/cloudbeds-vs-little-hotelier),
  [HotelTechReport](https://hoteltechreport.com/compare/little-hotelier-vs-mews-vs-cloudbeds-hms).
- **Open source**: [QloApps on Capterra](https://www.capterra.com/p/152712/QloApps/),
  [AlternativeTo](https://alternativeto.net/software/qloapps/about).
- **Airbnb**: articles [4169](https://www.airbnb.com/help/article/4169),
  [3591](https://www.airbnb.com/help/article/3591) and those named above, read through copies stored
  in late October 2026.
