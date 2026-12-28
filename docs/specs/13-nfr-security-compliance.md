# 13 — Non-Functional Requirements, Security & Compliance

**Status:** `accepted` — the automated controls of this document are in place as of v1.0 (2026-09-02); the independent penetration test and DAST against a staging deployment remain open items tracked in §13.11.

We hold guest identity data, OTA credentials, and the integrity of what a property
sells. A breach or a systemic overbooking would end the project's credibility
permanently, so this spec is a gate, not a wish list.

## 13.1 Assets and threat model

| Asset | Threat | Primary controls |
|---|---|---|
| Guest PII (name, contact, ID documents, messages) | Exfiltration, cross-tenant leakage, insider browsing | Per-tenant encryption, RLS, `booking:read_pii` gating, access logging, retention purge |
| Payment instrument metadata | Card fraud, PCI scope creep | No PAN ever stored, tokenisation, step-up auth, per-view audit, PAN-shaped-data check constraint + scanner |
| OTA / Channex credentials | Account takeover, malicious inventory changes | Envelope encryption, write-only fields, `channel:read_credentials` gating, rotation |
| **Guest access credentials** (door codes, lock tokens) | Physical intrusion into homes | Encrypted at rest, never logged, time-boxed validity, auto-revocation on cancellation (INV-14), masked display, per-read audit |
| Owner data isolation | One owner reading another's revenue or bookings | `⊙` row-filtered permissions in SQL, RBAC-9 test suite, portal scoping |
| ARI integrity | Malicious or accidental mass rate change; overbooking | Guard rails, blast-radius limits, optional four-eyes, full audit, reversible bulk ops |
| Availability integrity | Overbooking via race conditions | Per-property serialised pushes, keep-back buffers, holds during checkout, overbooking alerts |
| Audit log | Tampering to hide an action | Append-only, per-org hash chain, no update/delete grants |
| Webhook endpoint | Forged bookings, replay, DoS | Path token + secret header, IP allowlist, size limits, pull-authoritative-state, dedupe |
| Tenant isolation | One customer reading another's data | RLS + tenant-scoped repositories + CI cross-tenant tests + prefixed storage keys |
| Availability of service | DoS, provider outage, queue saturation | Rate limits, circuit breakers, priority lanes, graceful degradation |

## 13.2 Payment data (PCI DSS)

**Target posture: SAQ-A.** Card data must never touch our infrastructure.

- **PCI-1** No raw PAN, CVV, or full magnetic-stripe data is stored, logged,
  cached, or transmitted through our servers — ever, in any environment.
- **PCI-2** Card entry uses provider-hosted fields (Stripe Elements or equivalent);
  we receive tokens only.
- **PCI-3** OTA-supplied card metadata is stored as masked digits + type + expiry only,
  in one place: the message the card came in is kept without it. Enforced by an `INV-7` check constraint and a repository-level
  PAN-shaped-string scanner that raises rather than writes.
- **PCI-4** Card metadata is purged on the Channex-mandated retention schedule; the
  purge job is monitored and its failure is a P1.
- **PCI-5** Every read of payment metadata is audited with actor, reason, IP, and
  is rate-limited per subject. Bulk export of payment metadata is not possible
  through any interface.
- **PCI-7** A card is kept only after the guest agreed to a sentence that names what it will pay and
  when. We keep the processor's reference, the brand, the last four digits, the expiry and the moment
  of the yes. The guest can take it back on their own page at any time, and the retention job forgets
  it like every other card.
- **PCI-6** CI blocks merges on secret-scanning and PAN-pattern hits in fixtures,
  seeds and tests.

## 13.3 Privacy (GDPR and equivalents)

Roles: the **property is the controller**, the platform operator is a **processor**
(a self-hoster is both). We ship the artefacts a processor needs: a DPA template, a
sub-processor list, records-of-processing documentation, and a data-flow diagram.

| Obligation | Implementation |
|---|---|
| Lawful basis | Contract for reservation data; consent for marketing; documented per data category. |
| Data minimisation | We store what the OTA sends and what operations require. ID documents are optional per property and off unless legally required. |
| Right of access | "Copy of their data" on the guest's page: a page in the guest's language to print or save as a PDF, and a file (JSON). It holds what Article 15 asks for beside the data: where it comes from, who else has it, until when it is kept ([08 GST-7](./08-operations-and-turnover.md#812-guests)). Making one is recorded. |
| Right to erasure | "Erase their data" on the guest's page (`guest:erase`, step-up), and by itself when their time is over (§13.4). The page says before what goes, what stays and for which reason, and who else has it ([08 GST-6](./08-operations-and-turnover.md#812-guests)). Dates, prices, payments and invoices stay without a name; account exports that hold the guest are withdrawn. |
| Retention | Enforced schedule (§13.4), automatic, auditable. |
| Breach notification | Documented 72-hour process with templates and a decision tree (`runbooks/security-incident`). |
| Data residency | Deployment-region configurable; EU-only deployment supported and documented. |
| Sub-processors | Channex, the payment provider, email/SMS transport, object storage, and any operator-enabled LLM provider — listed, versioned, and change-notified. |
| DPIA | A template covering guest messaging and any AI-assisted features. |

- **PRIV-1** PII is encrypted at rest, before it reaches the database, and stands in one place, so
  that it can be forgotten there. Today one operator-supplied master key (`PMS_MASTER_KEY`,
  AES-256-GCM) seals it for every tenant; the target is a key per tenant, managed by a KMS in SaaS
  mode. A sealed value names its version (`v1.`), so both can live side by side while it changes over.
  An empty text (a guest with one name, a photo sent without a word) is sealed like any other and
  opens as an empty text.

  | What | Where | How |
  |---|---|---|
  | Name, e-mail, phone | `guest` | Encrypted. A returning guest is found by keyed fingerprints of the address, the number and the name ([03 §3.5a](./03-domain-model.md#35a-who-a-guest-is)). |
  | Why somebody is not wanted back | `guest.barred_why_enc` | Encrypted; read by whoever works with bookings, and part of the guest's own copy. |
  | What the channel sent about a booking | `booking_revision.raw_sealed` | Encrypted, without the card. What we read in it (`normalised`) holds rooms, nights and money and no guest. |
  | Messages and who wrote them, requests, who wrote a review | `message.body_enc`, `guest_name_enc` | Encrypted. |
  | What a guest asks for, where they live, their company | `booking.wishes_enc`, `booking.address_enc`, `pre_checkin.preferences_enc` | Encrypted. A card number typed among the words is masked before that (`maskCardNumbers`), in messages too. |
  | What somebody typed who began to book | `booking_hold.guest_enc` | Encrypted, emptied 30 days after the hold ended. |
  | Notices from the channel | `inbound_webhook` | Only which record they are about ([05 HOOK-1](./05-channex-integration.md#552-handling-contract)). |
  | The account export | `data_export.bundle` | Encrypted, deleted after 30 days. |
  | A search for returning guests | `audit_log` | That somebody searched, not for whom. Entries from before that change may hold the e-mail address or phone number that was searched for: the chain cannot be rewritten, and they leave with it. |
  | **Readable:** names of the people who stay | `booking_room.guest_names`, `pre_checkin` | The calendar, the search and the owner's page work with them. Names only, no e-mail address, phone number or document. |
  | **Readable:** when somebody comes | `booking.arrival_hour` | An hour of a day; the boards sort by it. |
  | **Readable:** what the team writes about a stay or a guest | `note.body` | Our own words. The arrival form and the wishes are encrypted; what somebody copies into a note for the cleaners is not. |
  | **Readable:** the text of a review | `review.body` | It is public on the channel. |

  A test follows a booking from its first notice to its cancellation, then looks for the guest in every
  column of every table (`at-rest.int.test.ts`, `retention.int.test.ts`); three more do the same after
  a stay on the booking site, its payments and a conversation. What was stored before the migrations
  `0040_guests_at_rest` and `0041_what_guests_ask` is converted by the night job, 50,000 rows a night.
  Another test fills every table with one guest, forgets them and looks for their words in every
  column again (`guest-erasure.int.test.ts`): whoever adds a column that holds a guest hears of it
  there.
- **PRIV-2** PII never appears in logs, traces, error reports, or analytics
  payloads. A CI check greps log/telemetry calls for known-sensitive field names.
  An error of the database would carry them there by itself: the query builder writes the values
  of a statement into the error's text, and Postgres adds the row it refused. Both are taken out
  where every query and transaction ends (`withoutValues` in `packages/db`), so what is logged says
  what the database said, its code, the constraint and the statement with its placeholders.
- **PRIV-3** Non-production environments use synthetic data. Copying production
  data into staging is prohibited by policy and by tooling.
- **PRIV-4** Any AI feature is opt-in per property, discloses where data is sent,
  and defaults to off. A self-hoster can run it fully locally or not at all.

## 13.4 Retention schedule

| Data | Default retention | Notes |
|---|---|---|
| Booking + revisions (financial core) | 7 years | Usually a legal minimum for tax. |
| Guest PII on bookings, notes about them, the words of their reviews | 25 months after the last departure or the last message, whichever is later | 13, 25, 37, 61 or 121 months, or "as long as nobody erases them", in Settings › Organization › Guest data. Counted for the person, so a regular guest stays. Not while a deposit of theirs is held. A guest who is not wanted back is kept until somebody says otherwise. |
| Message bodies + attachments | With the guest; of somebody who asked and never booked, the same time after the last message | When a message was written, by which side and how fast it was answered stays for the numbers. |
| ID / registration documents | Statutory minimum for the jurisdiction, else 30 days | Off unless required. |
| Payment instrument metadata | 30 days after departure | Per Channex/OTA window. When a guest agreed to a kept card stays on record. |
| Audit log | 2 years (7 for financial and security events) | Append-only. |
| ARI history | 13 months | Enough for YoY comparison. |
| Inbound webhook payloads | 90 days | Debugging window. The list of an `ari` notice goes once it was read. |
| Our own events (`outbox_event`) and who has followed them | 30 days after they went out | An event a plugin still waits for stays. |
| What was typed into a booking that was not finished | 30 days after the hold ended | |
| Account exports | 30 days | |
| Provider call logs (redacted) | 30 days | |
| Backups | 35 days PITR | Erasure requests are re-applied after any restore, tracked as a task ([runbook](../runbooks/gdpr-erasure-request.md)). |

One job does it, `retention.purge` (`purgeWhatIsOver`), every night at 04:40 UTC and from the
operator's Jobs page; it deletes in parts, so that no table is held for long, and forgets at most
5,000 guests of an organization in one night.

**RET-1 Nobody loses their guests to an update.** New accounts start with 25 months. An account from
before keeps every guest until its host has chosen, and the card in Settings says so, with how many
guests each choice would forget tonight: whoever is responsible for the data decides, and sees what
they decide. Every night that forgets somebody writes one entry to the activity log, how many and
nothing about whom.

A tenant's purge (spec 12 §12.3) also removes append-only history: the guards on booking revisions,
invoiced folio lines and sent statements yield to that job for that one organization and to nothing
else, so "we erased it" is true and "nobody can rewrite it" stays true.

## 13.5 Application security

- OWASP ASVS L2 as the baseline; the OWASP Top 10 covered by explicit tests.
- Argon2id password hashing, TOTP 2FA, breached-password checks, account lockout
  with backoff, secure session cookies (`HttpOnly`, `Secure`, `SameSite=Lax`).
- Strict CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, subresource
  integrity on the widget; CSRF protection on cookie-authenticated routes.
- Input validation on every boundary via a shared schema library; output encoding by
  default in the view layer.
- Parameterised queries only; no string-built SQL, enforced by lint.
- A spreadsheet export never carries a formula: a cell that begins with `=`, `+`, `-`, `@`, a tab or a
  carriage return and is no plain number is written with an apostrophe in front, because a guest chooses
  their own name. Every CSV goes through one function (core `csvText`).
- File uploads: type and size limits, malware scanning, stored off the app domain,
  served via short-lived signed URLs, never executed.
- Secrets in environment or a secret manager — never in the repo. Pre-commit and CI
  secret scanning. Documented rotation for every credential type.
- Dependencies: lockfiles, automated update PRs, CVE gating in CI, an SBOM
  published per release, and signed release artefacts.
- SAST on every PR; DAST against staging on a schedule.
- A published `SECURITY.md` with a disclosure policy and response targets, and an
  **independent penetration test before the v1 tag** — non-negotiable, given the
  data we hold.

## 13.6 Reliability

| Target | Value |
|---|---|
| API availability (SaaS) | 99.9% monthly |
| Webhook endpoint availability | 99.95% — a missed webhook window costs bookings |
| RPO | ≤ 5 minutes (PITR) |
| RTO | ≤ 1 hour |
| Booking loss | **Zero tolerance.** Any confirmed loss is a P0 with a public post-mortem. |
| Degraded-mode behaviour | Local edits and check-ins continue during a provider outage; queues drain on recovery |

Backups nightly plus continuous WAL; restores tested quarterly and documented for
self-hosters. Failure injection for provider outages and Redis loss is part of CI
([04 §4.11](./04-architecture.md#411-testing-strategy)).

## 13.7 Performance budgets

| Surface | Target |
|---|---|
| Calendar first paint (30 days × 40 rows) | < 1 s p95 |
| Calendar cell edit → optimistic render | < 100 ms |
| ARI change → live on channel | < 60 s p95 |
| Booking webhook → visible in UI | < 30 s p95 |
| Reservation list (10k rows, filtered) | < 500 ms p95 |
| Inbox thread open | < 300 ms p95 |
| Dashboard widget load | < 2 s p95 |
| Booking engine LCP (mobile 4G) | < 2.0 s |
| API read p95 / write p95 | < 200 ms / < 400 ms |

Load reference: 200 properties, 40 room types each, 3 years of history, 500
bookings/day, 2k messages/day on commodity hardware (4 vCPU API, 4 vCPU worker,
managed Postgres).

- **PERF-1 A read does not depend on the database having counted an organization.** The
  tenant rule on every table asks which organization this is in a select of its own (`USING
  (org_id = (SELECT app_org_id()))`, a test holds every table to it): once per query, and as
  a value Postgres cannot look up while it plans. So it expects an organization of average
  size. Looked up, an organization it has not counted yet is one row of everything, and a
  query that joins two sets reads one of them again for every row of the other; on an
  installation with many organizations that lasts for weeks after a new one has moved in,
  because its rows are few among all of them. Where a read picks a page out of many rows, it
  picks the page first and looks up the rest for each line of it by its key. Measured on 201
  listings with 20,000 reservations, 15,000 guests and 10,000 conversations of an
  organization the database had never counted: every page and report reads in less than half
  a second. Before, the inbox took nine seconds, the reservations 23, the guests who come
  again 39.

## 13.8 Accessibility, i18n and usability

- **WCAG 2.2 AA** across the staff console, booking engine and guest portal; audited
  with automated checks in CI plus manual keyboard and screen-reader passes on the
  calendar, inbox and booking funnel.
- Full keyboard operability — a hard requirement for the calendar
  ([06 §6.2](./06-inventory-and-rates.md#62-the-calendar-grid)).
- i18n from day one: externalised strings, ICU pluralisation, locale-aware dates,
  numbers and currencies, RTL layout support, and per-user locale independent of
  property locale. An interface language is offered only once its catalogue is complete:
  today English, French and Arabic; Spanish and Portuguese stay as drafts (2026-11-23).
  A test reads all three: no text is missing or left over, every one can be put together,
  Arabic has its own word for two of something, and in French the signs that stand apart
  from a word (`: ; ? ! » %` and `«`) hold on to it with a no-break space.
  What somebody typed (a message, a note, the guide, a review) keeps the direction it was
  written in, whatever the language of the page around it.
  Single-key shortcuts can be switched off per device (WCAG 2.1.4).
- Housekeeping and front-desk surfaces are usable one-handed on a phone, with large
  touch targets and offline tolerance.
- Every error message states what happened, why, and what to do next, and carries a
  trace ID.

## 13.9 Sector-specific compliance

Not glamorous, and a genuine reason properties abandon software:

- **Guest registration / police reporting** — several countries (Italy Alloggiati,
  Spain SES/Hospedajes, Portugal SEF/AIMA, Greece, Croatia eVisitor) require guest
  data submission on arrival. Modelled as **plugins** implementing a
  `GuestRegistrationProvider` port so jurisdictions can be added without touching
  core.
- **Tourist / city tax** — per-jurisdiction rules (per person per night, age
  exemptions, seasonal caps) as configurable tax logic.
- **Fiscal invoicing** — gapless sequential numbering, credit notes, and hooks for
  country e-invoicing regimes (Italy SDI, Spain TicketBAI/Verifactu, Portugal SAF-T)
  as plugins.
- **Consumer price display** — jurisdictions requiring tax-inclusive display are
  handled by the tax-set configuration and honoured by the booking engine.

## 13.10 Requirements summary

- **NFR-1** No confirmed booking may be lost under any single-component failure.
- **NFR-2** No cross-tenant data access is possible, proven by automated tests.
- **NFR-3** No PAN in any store, log, or backup.
- **NFR-4** Every state change is attributable and reversible or compensable.
- **NFR-5** The platform degrades gracefully when Channex is unavailable and
  self-heals on recovery.
- **NFR-6** A self-hoster can back up, restore, upgrade and roll back using only
  published documentation.

## 13.11 Implementation notes (M8)

Automated: RLS on every tenant table with the INV-10 registry test; cross-tenant and owner
isolation suites; the PII-in-logs check and the PAN scan (PCI-6) in CI; secret scanning, `pnpm
audit`, an SBOM artefact and CodeQL on every push; the append-only audit chain verified weekly;
retention purge of card metadata; backup and restore, upgrade and rollback rehearsed in CI
(NFR-6); k6 scenarios for the §13.7 budgets with thresholds (the booking-engine LCP budget is
checked in the M7 e2e). Strict CSP on the console and `frame-ancestors` on the funnel are set;
SRI on the widget is not applicable (it is served first-party).

Open before the hosted service takes paying tenants: the **independent penetration test** (a
vendor engagement, not something this repository can run), DAST against a staging deployment,
breached-password checks (needs an external list), and a KMS-backed master key for the hosted
mode (the self-hosted master key is in place).

