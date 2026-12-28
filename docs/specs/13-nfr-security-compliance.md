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
| Addresses a host types (calendars of other sites) | Our server made to fetch from a private network, or an answer without an end | Checked for what the address says and for where every connection leads, redirects included; ten seconds, two megabytes; sealed ([06 §6.7a](./06-inventory-and-rates.md#67a-calendar-links-with-sites-that-have-no-connection), LINK-2) |
| Tenant isolation | One customer reading another's data | RLS + tenant-scoped repositories + CI cross-tenant tests + prefixed storage keys |
| Availability of service | DoS, provider outage, queue saturation | Rate limits, circuit breakers, priority lanes, graceful degradation |

## 13.2 Payment data (PCI DSS)

**Target posture: SAQ-A.** Card data must never touch our infrastructure.

- **PCI-1** No raw PAN, CVV, or full magnetic-stripe data is stored, logged,
  cached, or transmitted through our servers — ever, in any environment.
- **PCI-2** Card entry uses provider-hosted fields (Stripe Elements or equivalent);
  we receive tokens only.
- **PCI-3** OTA-supplied card metadata is stored as masked digits + type + expiry +
  cardholder only. Enforced by an `INV-7` check constraint and a repository-level
  PAN-shaped-string scanner that raises rather than writes.
- **PCI-4** Card metadata is purged on the Channex-mandated retention schedule; the
  purge job is monitored and its failure is a P1.
- **PCI-5** Every read of payment metadata is audited with actor, reason, IP, and
  is rate-limited per subject. Bulk export of payment metadata is not possible
  through any interface.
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
| Right of access | One-click guest data export (bookings, messages, invoices) as JSON + PDF. |
| Right to erasure | An erasure job pseudonymises the guest, deletes message bodies, attachments and ID documents, and retains only non-personal aggregates. Financial records are kept where law requires and the reason is recorded. |
| Retention | Enforced schedule (§13.4), automatic, auditable. |
| Breach notification | Documented 72-hour process with templates and a decision tree (`runbooks/security-incident`). |
| Data residency | Deployment-region configurable; EU-only deployment supported and documented. |
| Sub-processors | Channex, the payment provider, email/SMS transport, object storage, and any operator-enabled LLM provider — listed, versioned, and change-notified. |
| DPIA | A template covering guest messaging and any AI-assisted features. |

- **PRIV-1** PII is encrypted at rest with per-tenant keys; keys are managed by a
  KMS in SaaS mode and by an operator-supplied master key when self-hosted.
- **PRIV-2** PII never appears in logs, traces, error reports, or analytics
  payloads. A CI check greps log/telemetry calls for known-sensitive field names. An error of the
  database keeps the statement, the code and the constraint, and loses the values that were given
  to it before it leaves `packages/db`.
- **PRIV-3** Non-production environments use synthetic data. Copying production
  data into staging is prohibited by policy and by tooling.
- **PRIV-4** Any AI feature is opt-in per property, discloses where data is sent,
  and defaults to off. A self-hoster can run it fully locally or not at all.

## 13.4 Retention schedule

| Data | Default retention | Notes |
|---|---|---|
| Booking + revisions (financial core) | 7 years | Usually a legal minimum for tax. |
| Guest PII on bookings | 25 months after departure, then pseudonymised | Configurable per jurisdiction. |
| Message bodies + attachments | 25 months after departure | Metadata retained for aggregates. |
| Answers of the online check-in (identity, address, contact) | What the country's law sets: Portugal 1 year, Spain 3 years, France 6 months, Italy until the file was sent; else 30 days after departure | Asked only where required ([10 §10.6a](./10-booking-engine.md#106a-online-check-in)); never a copy of a document. The day, the number of people and the file number of the report stay. |
| Photos of a clean | 90 days; those of an open problem until it is solved | Made smaller on the phone, without place or camera ([08 §8.7](./08-operations-and-turnover.md#87-the-cleaner-app), OPS-8). Longer than any site gives a guest or a host to complain. |
| Receipts of owner expenses | 7 years, with the statement they belong to | The paper behind a line of a statement ([17 §17.3](./17-owner-management.md#173-expenses), EXP-3). |
| Signed house rules (text, name, signature, time, address of the device) | With the booking they belong to | The proof of what was agreed; sealed like guest PII. |
| Payment instrument metadata | Per Channex/OTA window, typically days | Purged aggressively. |
| Audit log | 2 years (7 for financial and security events) | Append-only. |
| ARI history (`rate_change`, the price history of a night) | 13 months | Enough for YoY comparison. |
| What a phone rang for (`phone_notice`), and browsers that were signed out | 30 days | Ids, never a guest's name or words ([09 §9.13](./09-messaging-and-inbox.md#913-on-the-phone), RING-7). |
| Inbound webhook payloads | 90 days | Debugging window. |
| Provider call logs (redacted) | 30 days | |
| Backups | 35 days PITR | Erasure requests are re-applied after any restore, tracked as a task. |

## 13.5 Application security

- OWASP ASVS L2 as the baseline; the OWASP Top 10 covered by explicit tests.
- Argon2id password hashing, TOTP 2FA with recovery codes that are stored as hashes
  ([02 §2.6a](./02-personas-and-rbac.md#26a-your-account)), breached-password checks, account lockout
  with backoff, secure session cookies (`HttpOnly`, `Secure`, `SameSite=Lax`).
- Strict CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, subresource
  integrity on the widget; CSRF protection on cookie-authenticated routes.
- Input validation on every boundary via a shared schema library; output encoding by
  default in the view layer. Text that somebody typed or pasted is read in time proportional
  to its length: no regular expression that goes back over it.
- Parameterised queries only; no string-built SQL, enforced by lint.
- File uploads: type and size limits, malware scanning, stored off the app domain,
  served via short-lived signed URLs, never executed.
- Secrets in environment or a secret manager — never in the repo. Pre-commit and CI
  secret scanning. Documented rotation for every credential type. A value that only looks like
  a secret (the Wi-Fi password of a made-up home, the example of an RFC) is listed in
  `.gitleaks.toml` with what it is.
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
| Restart of the database | The web app and the worker keep running: a lost connection fails the transaction that was using it, and the next query opens another |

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

## 13.8 Accessibility, i18n and usability

- **WCAG 2.2 AA** across the staff console, booking engine and guest portal; audited
  with automated checks in CI plus manual keyboard and screen-reader passes on the
  calendar, inbox and booking funnel.
- Full keyboard operability — a hard requirement for the calendar
  ([06 §6.2](./06-inventory-and-rates.md#62-the-calendar-grid)).
- i18n from day one: externalised strings, ICU pluralisation, locale-aware dates,
  numbers and currencies, RTL layout support, and per-user locale independent of
  property locale: a browser starts in its own language, the header changes it, and the account
  keeps the one somebody signed in with or chose last, because mails to the team come in it
  ([09 §9.12](./09-messaging-and-inbox.md#912-team-notices-and-emails)). An interface language is offered only once its catalogue is complete:
  today English, French and Arabic; Spanish and Portuguese stay as drafts (2026-11-23).
  Single-key shortcuts can be switched off per device (WCAG 2.1.4). French typography (the space
  that must not break before a colon, a question mark or a closing guillemet) is added when the
  catalogue is loaded, so translators write plain spaces.
  - A date inside a sentence is written out ("Friday 14 November"), because a French short form ends
    in a full stop; the first of a month is "1er" in French, in mails, papers and pages alike.
  - A listing is one word in each language ("logement", "الوحدة"); an amenity a host typed is shown in
    the guest's language when it is one of the usual ones, otherwise as it was typed.
  - Arabic counts have all their forms (one, two, few, many). Amounts, hours, phone numbers and
    addresses keep their own direction inside an Arabic line, fields for them are typed left to right,
    and a text area follows the language that is written in it.
- Messages to guests write days, hours, amounts and addresses the way a person would in the language
  of the message ("lundi 12 octobre à 15:00", "412,50 €"), never as stored.
- Housekeeping and front-desk surfaces are usable one-handed on a phone, with large
  touch targets and offline tolerance.
- No page is wider than a phone. A table with a few columns shows each row as a small card there
  (`DataTable stack`); one with many numbers scrolls sideways inside its frame.
- Every page has one `<main>`, a page that refuses somebody or doesn't exist too: a screen reader jumps
  to the main part of a page, and finds one.
- An address that is cut off or mistyped answers "this page doesn't exist" (404), never an error;
  a guest's page does not send them to the console's sign-in.
- Every error message states what happened, why, and what to do next, and carries a
  trace ID.

## 13.9 Sector-specific compliance

Not glamorous, and a genuine reason properties abandon software:

- **Guest registration / police reporting**: Portugal (SIBA), Spain (SES.Hospedajes), Italy
  (Alloggiati Web) and France (the police form) are built in: guests answer online, the host gets
  the authority's file or the sheet to sign ([10 §10.6a](./10-booking-engine.md#106a-online-check-in)).
  The host uploads the file; sending it directly needs the host's own access to the authority's web
  service and stays a **plugin** behind a `GuestRegistrationProvider` port, as do further countries
  such as Greece and Croatia (eVisitor).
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

