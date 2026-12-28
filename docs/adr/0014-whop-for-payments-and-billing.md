# ADR-0014: Whop takes guest payments and billing on the hosted service

**Status:** accepted (2026-12-03)

## Context

Payments, billing and owner payouts sit behind three ports (`PaymentProvider`, `BillingProvider`,
`PayoutProvider`; spec 10 §10.4, spec 12 §12.5, spec 17 §17.4) with Stripe as the reference
adapter. When the web app moved to Cloudflare (ADR-0013) the Stripe secret could not follow: it
was stored write-only on Vercel. Both apps then fell back to the in-memory fakes, which accept
any token: a guest could confirm a prepaid booking without paying and a card "token" typed on
the billing page counted as a card. The operator chose Whop as the processor and put its company
key in the Cloudflare Secrets Store.

Whop's REST API (`https://api.whop.com/api/v1`, vendored in `docs/vendor/whop/openapi.json`)
offers hosted checkouts with an inline price and metadata, a setup mode that saves a card, an
off-session charge of a saved card for a member, payment status and refunds. Its transfers and
payouts only reach Whop accounts or payout methods set up on Whop; there is no transfer to a bank
account an owner simply holds.

## Decision

1. **Selection.** `selectMoneyProviders` (`packages/connectivity`) picks Whop when its key is
   there, then Stripe, and the fakes only outside production. In production with neither, the
   `Unconfigured…` providers decline payments, refuse cards and fail automatic payouts, so nothing
   is ever reported paid without money moving. The web app and both workers use it, the
   self-hosted one since 2026-12-28 (`workerWiring`): until then it knew Stripe only.
2. **The key.** `WHOP_API_KEY` is a Secrets Store binding in both `wrangler.jsonc` files; the
   adapter resolves it per call (`whopKeyFrom` takes the binding's `get()` or a plain variable).
   The company id comes from `GET /accounts/me`, once per isolate.
3. **Guest payments** are a redirect checkout (`PaymentProvider.checkout = "redirect"`): a one-time
   checkout for exactly the amount due, with its own price; the guest pays on Whop's page and is
   sent back to the checkout, which confirms again; the outcome is read from the checkout's
   payments. The hold sweep reads the payment of an expired hold before releasing it, so a guest
   who paid and never came back still gets the booking.
4. **Billing**: the card is saved on Whop's setup checkout tagged with the organization; on the
   way back the succeeded setup gives the member (the new customer reference) and the saved
   method; each period's invoice is our own draft (BILL-2) charged off-session to that method,
   idempotent per invoice. A customer reference from another processor is replaced, and its card
   dropped, the first time the tenant sets a card up.
5. **Owner payouts** stay on Stripe Connect when it is configured; otherwise they are recorded
   bank transfers.

## Consequences

- No webhook is needed: outcomes are read when the guest or host comes back, by the hold sweep
  and by dunning. A payment made after the 30-minute grace on an expired hold would not be
  matched; a `payment.succeeded` webhook is the follow-up if that ever happens.
- Hosts with a Stripe card on file (two, at the switch) are asked for a card again: Whop cannot
  charge a Stripe card. Their open invoices stay open, and dunning reminds them.
- Amounts cross the wire as decimal numbers in major units; `toWhopAmount` / `fromWhopAmount` are
  the only conversions, from and to integer minor units.
- Card data never reaches OTAbridge with either processor (PCI-1, PCI-2).
