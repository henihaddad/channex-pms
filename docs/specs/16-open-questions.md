# 16 — Open Questions & Decision Log

**Status:** `review` — the big four were decided on 2026-08-21; each will get an
ADR when the repo scaffolding lands. Remaining open items are at the bottom.

## Decided

### ✅ D1 — Segment: **vacation rentals / short-term rental managers first**
*(was Q1, decided 2026-08-21)*

The model is optimised for STR managers operating 5–300 units for owners. Hotels
and guesthouses remain fully supported via `property.kind = hotel`; hostels
(bed-level inventory) are deferred post-v1. Consequences propagated:
portfolio-first UX, `single_unit` auto-managed inventory (MODEL-1), property
templates/clone/bulk import, turnover operations replacing the front desk
([08](./08-operations-and-turnover.md)), owner management as a core module
([17](./17-owner-management.md)), Airbnb OAuth as a first-class path, access
credentials in the domain model.

### ✅ D2 — v1 scope: **the full platform, booking engine included**
*(was Q2, decided 2026-08-21)*

Everything through M8 ships before `v1.0`: channel manager, operations, messaging,
owners, dashboards, booking engine, billing. Mitigation for the long runway
(9–11 months): every milestone from M2 onward is an independently usable release,
and design partners ride them while later milestones are built
([15](./15-roadmap.md)).

### ✅ D3 — Stack: **full-stack Next.js + separate Node worker; no NestJS**
*(was Q3, decided 2026-08-21)*

TypeScript throughout; Next.js App Router for console + booking engine + portals +
API routes; a plain Node BullMQ worker for the sync engine; `packages/core` holds
all domain logic, framework-free. The three conditions and the calendar's
deliberate idiom break are normative in [14](./14-tech-stack.md).

### ✅ D4 — Business model: **open source + hosted SaaS from launch**
*(was Q4, decided 2026-08-21)*

Billing, quotas, dunning and the operator console are in v1 (M8). The parity
guarantee holds: the self-hosted build is never crippled, feature flags are never
paywalls, open-core is rejected. This choice is what led to D5 below.

### ✅ D5 — Licence and contributor agreement: **fair-code (Sustainable Use License) + CLA**
*(was Q5, decided 2026-09-02)*

The n8n model. The platform is licensed under the
[Sustainable Use License 1.0](../../LICENSE.md); files marked `.ee.` need the
[Enterprise License](../../LICENSE_EE.md); the SDK, plugin interfaces and booking
widget stay Apache-2.0. Contributors sign the four-sentence
[CLA](../../CONTRIBUTOR_LICENSE_AGREEMENT.md) via a bot on their first PR. DCO was
rejected because D4 makes relicensing rights necessary. Consequence for wording:
where older text in these specs says "open source", read "source-available,
fair-code". Rationale in [01 §1.10](./01-vision-and-scope.md#110-licence-and-governance).

### ✅ D6 — The AI layer: **API keys and an MCP server; writes execute directly while in test**
*(decided 2026-11-10)*

The founder's goal is the first AI-driven channel manager: a host connects Claude to
OTAbridge and runs the business by talking to it. Keys are service accounts with an access
level ([02 §2.8](./02-personas-and-rbac.md#28-service-accounts)); the operations API and the
MCP server share one operation table
([04 §4.7a/b](./04-architecture.md#47a-api-keys-and-the-operations-api)). While the product
is in test, what the assistant calls executes immediately, with no preview or confirm step,
but always through `withPermission` and the audit log. Step-up never applies to a key, and
everything that would need it is kept off keys. Revisit before general availability: a
preview mode, per-key rate limits.

*Update (2026-11-10): "Sign in with OTAbridge".* claude.ai (and any MCP client) connects by
OAuth 2.1 with PKCE, dynamic client registration and protected resource metadata, as the MCP
authorization spec asks ([04 §4.7b](./04-architecture.md#47b-mcp-server-for-ai-assistants)).
Approving a client creates the same thing an API key does, a service account with an access
level's explicit grant, so the permission engine, the audit log and the never-on-a-key list
apply unchanged; the access token is an hour-long row in `api_key`. A connection is listed and
disconnected on Settings → Connect Claude & API. The key-in-URL form stays as a fallback only.

## Open

### Q6 — Commercial relationship with Channex

To settle with Channex early, because D4 makes us a reseller-shaped partner:

1. Pricing for an OSS integrator and for our hosted tenants — per property, per
   account, revenue share?
2. Can the hosted service hold one Channex master account with per-tenant
   sub-accounts (groups), or must each tenant bring their own Channex account?
   **This decides the SaaS onboarding flow and the margin structure**, and it is
   the most urgent open item on this list.
3. White-label / reseller terms for self-hosters, so they get connectivity without
   a separate negotiation.
4. Long-lived staging access for CI; certification process and timeline.
5. Publishable rate limits, so the adaptive limiter can be tuned rather than
   guessing.
6. Roadmap alignment: HMAC webhook signing, more messaging channels, bulk ARI read.
7. Public support: an open-source PMS is a distribution channel for them — a
   plausible ask, not a favour.

### Q7 — Adopt-existing-Channex-property import

**Recommended yes, scheduled in M2** ([15](./15-roadmap.md)): most prospects
already run Channex, and adopting their properties, mappings and webhook endpoints
without dropping a booking during cutover is the strongest adoption lever we have.
**Shipped in M2** (2026-09-02): `importProperty` on the connectivity port, the
"Adopt an existing Channex property" action, provisioning resumes at the webhook step.

### Q8 — Tenancy isolation

Assumed **shared tables + Postgres RLS** (fine to hundreds of tenants, simplest
operations). Schema-per-tenant and database-per-tenant rejected for migration cost.
Confirm.

### Q9 — Name and brand

`channex-pms` couples the project to one provider and borrows a trademark. Needed
before the public launch: a name, domain, GitHub org, one-line pitch. Blocking
nothing technical, but blocking the public repo.

### Q10 — Launch locales

Suggested: English, French, Arabic (early RTL test), Spanish, Portuguese. Confirm,
and flag any launch market whose guest-registration or e-invoicing obligations
([13 §13.9](./13-nfr-security-compliance.md#139-sector-specific-compliance)) must be
v1 rather than a plugin. Tunisia/France specifics worth an early check given likely
first markets.

*Guest registration, December 2026:* Portugal, Spain, Italy and France are in the product now, as
files and forms the host sends or keeps ([10 §10.6a](./10-booking-engine.md#106a-online-check-in)).
Still open: whether a design partner in one of them wants the report sent without a click, which
needs their own access to the authority's web service, and what Tunisia asks for.

### Q11 — Design partners

Who is portfolio #1? Ideally one STR manager (20–60 units) and one small hotel.
A real portfolio on `v0.1` at M2 matters more than anything else on this page.

### Q12 — AI features

Spec stance: opt-in reply drafting behind an `LlmProvider` port, human always
sends, off by default, self-hostable models supported. Confirm or extend
(review responses? pricing suggestions?).

**Partly answered by shipping it** (2026-10-26): the port exists with
`NoLlmProvider` as the default, and reply drafting works without any model at all because
the guest guide ([10 §10.6b](./10-booking-engine.md)) is the answer. What is left to confirm
is which concrete adapter ships as the reference plugin, and whether review responses and
pricing suggestions go the same way.

**Extended** (2026-12-27): "human always sends" holds for text a model wrote. The inbox autopilot
([09 §9.11](./09-messaging-and-inbox.md#911-inbox-autopilot)) may send the host's own words by
itself, once the host has switched that on; it understands a message only when every word in it is
accounted for, and uses no model.

### Q13 — Mobile

PWA-only for v1 (assumed), including the cleaner app. Native shells post-v1 if
offline/push limits bite. Confirm.

Since 2026-12-28 the web app can be installed and rings on Android, on computers and, from the Home
Screen, on iPhones ([09 §9.13](./09-messaging-and-inbox.md#913-on-the-phone)). What only a native app
could add: being found in a store, answering from the notification, and a sound of its own.

### Q14 — Small technical items

- ✅ On-the-books snapshots start at **M0** (decided with D2 — cannot be backfilled).
- Direct booking engine: purely local (assumed) vs also registered as a Channex
  Open Channel. Revisit at M7.
- Availability keep-back default for new properties: **off** for `single_unit`
  (you cannot hold back your only unit), suggested `1` for hotel kinds. Confirm.
- Reporting horizon before archival: suggested 3 years hot, then parquet export.
